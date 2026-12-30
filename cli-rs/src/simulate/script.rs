//! QuickJS stays on one worker. Never execute user code in a Tokio MQTT task.
use super::{modules, Description, Device, Generated, Message};
use crate::{cli::SimulateCmd, client::PublishOptions};
use fastrand::Rng;
use futures_util::{future::Shared, FutureExt};
use rquickjs::{function::Func, CatchResultExt, Context, Ctx, Function, Module, Object, Runtime};
use serde_json::{json, Map, Value};
use std::{
    cell::{Cell, RefCell},
    collections::VecDeque,
    path::Path,
    rc::Rc,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc,
    },
    time::{Duration, Instant},
};
use tokio::sync::oneshot;

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct Sample {
    client_id: String,
    index: u32,
    seq: u64,
    now: i64,
    topic: String,
    username: Option<String>,
}

struct Request {
    context: Sample,
    seed: u64,
    defaults: Arc<PublishOptions>,
    v5: bool,
    reply: oneshot::Sender<VecDeque<Message>>,
}

pub(super) struct Worker {
    requests: mpsc::Sender<Option<Request>>,
    stopping: Arc<AtomicBool>,
    // A device can go offline and drop its reply before the generator throws.
    // The coordinator must still observe the worker's terminal result.
    done: Shared<oneshot::Receiver<Result<(), String>>>,
}

impl Worker {
    pub fn request(
        &self,
        device: &Device,
        seed: u64,
        defaults: &Arc<PublishOptions>,
    ) -> oneshot::Receiver<VecDeque<Message>> {
        let (reply, rx) = oneshot::channel();
        // If the worker exited, rx closes and its error is available via wait().
        let _ = self.requests.send(Some(Request {
            context: Sample {
                client_id: device.id.clone(),
                index: device.index,
                seq: device.seq,
                now: device.now,
                topic: device.topic.clone(),
                username: device.username.clone(),
            },
            seed,
            defaults: defaults.clone(),
            v5: device.config.v5,
            reply,
        }));
        rx
    }

    pub async fn wait(&self) -> Result<(), String> {
        self.done
            .clone()
            .await
            .map_err(|_| "Scenario worker stopped")?
    }

    pub async fn finish(&self) -> Result<(), String> {
        // At -L wait for the running invocation, but do not start queued work.
        self.stopping.store(true, Ordering::Release);
        let _ = self.requests.send(None);
        self.wait().await
    }
}

pub(super) fn load(
    path: &Path,
    c: &SimulateCmd,
    params: Map<String, Value>,
) -> Result<(Description, Worker), String> {
    if !matches!(
        path.extension().and_then(|s| s.to_str()),
        Some("js" | "mjs" | "cjs")
    ) {
        return Err("Expected a .js, .cjs or .mjs scenario file".into());
    }
    let file = std::path::absolute(path)
        .map_err(|e| e.to_string())?
        .into_os_string()
        .into_string()
        .map_err(|_| "Expected a UTF-8 scenario path")?;
    let config = json!({
        "params": params, "file": file, "count": c.schedule.bench.count,
        "interval": c.schedule.bench.interval, "messageInterval": c.schedule.message_interval,
        "maxInflight": c.schedule.max_inflight, "limit": c.schedule.limit,
        "mqttVersion": if c.schedule.common.mqtt_version.starts_with('5') { 5 } else { 4 },
        "qos": c.delivery.qos, "retain": c.delivery.retain,
    });
    // At most one request per device is outstanding, even if a broker stalls.
    let (tx, rx) = mpsc::channel();
    let (ready, description) = mpsc::sync_channel(1);
    let (exit, done) = oneshot::channel();
    let stopping = Arc::new(AtomicBool::new(false));
    let stop = stopping.clone();
    std::thread::Builder::new()
        .name("mqttx-scenario".into())
        .stack_size(8 << 20)
        .spawn(move || {
            let result = serve(&file, config, rx, &ready, &stop);
            if let Err(e) = &result {
                let _ = ready.send(Err(format!("Cannot load {file}: {e}")));
            }
            let _ = exit.send(result);
        })
        .map_err(|e| e.to_string())?;
    let info = description
        .recv()
        .map_err(|_| "Cannot initialize scenario worker")??;
    Ok((
        info,
        Worker {
            requests: tx,
            stopping,
            done: done.shared(),
        },
    ))
}

fn serve(
    file: &str,
    config: Value,
    rx: mpsc::Receiver<Option<Request>>,
    ready: &mpsc::SyncSender<Result<Description, String>>,
    stopping: &AtomicBool,
) -> Result<(), String> {
    let runtime = Runtime::new().map_err(|e| e.to_string())?;
    runtime.set_memory_limit(128 << 20);
    runtime.set_max_stack_size(1 << 20);
    let deadline = Rc::new(Cell::new(Instant::now() + Duration::from_secs(10)));
    let interrupt = deadline.clone();
    runtime.set_interrupt_handler(Some(Box::new(move || Instant::now() >= interrupt.get())));
    runtime.set_loader(modules::Modules::new(true), modules::Scripts);
    let context = Context::full(&runtime).map_err(|e| e.to_string())?;
    context.with(|ctx| {
        let engine = initialize(&ctx, file, config)
            .catch(&ctx)
            .map_err(|e| e.to_string())?;
        let data: String = engine
            .get("description")
            .catch(&ctx)
            .map_err(|e| e.to_string())?;
        let description: Description = serde_json::from_str(&data).map_err(|e| e.to_string())?;
        let sample: Function = engine.get("sample").map_err(|e| e.to_string())?;
        if ready.send(Ok(description)).is_err() {
            return Ok(());
        }
        while let Ok(Some(req)) = rx.recv() {
            if stopping.load(Ordering::Acquire) {
                break;
            }
            if req.reply.is_closed() {
                continue;
            }
            deadline.set(Instant::now() + Duration::from_secs(2));
            let input = serde_json::to_string(&req.context).map_err(|e| e.to_string())?;
            let data = sample
                .call::<_, String>((input, req.seed))
                .catch(&ctx)
                .map_err(|e| e.to_string())
                .and_then(|s| {
                    serde_json::from_str::<Vec<Generated>>(&s)
                        .map_err(|e| format!("Invalid generator result: {e}"))
                })
                // Finish validation before replying. At -L the coordinator waits
                // for this worker, but a disconnected device may never poll again.
                .and_then(|frames| {
                    frames
                        .into_iter()
                        .map(|m| m.validate(&req.context.topic, &req.defaults, req.v5))
                        .collect()
                })
                .map_err(|e| {
                    format!(
                        "Client ID: {}, sample {}: {file}: {e}",
                        req.context.client_id, req.context.seq
                    )
                })?;
            let _ = req.reply.send(data);
        }
        Ok(())
    })
}

fn initialize<'js>(ctx: &Ctx<'js>, file: &str, config: Value) -> rquickjs::Result<Object<'js>> {
    modules::install(ctx)?;
    let rng = Rc::new(RefCell::new(Rng::with_seed(0)));
    let r = rng.clone();
    ctx.globals().set(
        "__seed",
        Func::from(move |seed: f64| r.borrow_mut().seed(seed as u64)),
    )?;
    ctx.globals()
        .set("__random", Func::from(move || rng.borrow_mut().f64()))?;
    let source = miniz_oxide::inflate::decompress_to_vec_with_limit(
        include_bytes!("../../vendor/faker/en.js.deflate"),
        2 << 20,
    )
    .map_err(|_| rquickjs::Error::new_loading("embedded Faker"))?;
    ctx.eval::<(), _>(source)?;
    ctx.eval::<(), _>(include_str!("host.js"))?;
    let namespace = Module::import(ctx, file)?.finish::<Object>()?;
    let init: Function = ctx.globals().get("__scenario")?;
    init.call((namespace, file, config.to_string()))
}
