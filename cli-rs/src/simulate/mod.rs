//! A scenario produces a finite set of messages on each due device tick.
//! Both preview and the benchmark scheduler consume the same validated output.
mod builtin;
mod message;
mod modules;
mod script;

use crate::cli::{BenchCmd, BenchPubCmd, Clock, PublishProps, SimulateCmd};
use crate::client::PublishOptions;
use crate::{bench, commands, config, log, options, packet};
use fastrand::Rng;
use message::{Generated, Message};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::sync::Arc;
use std::time::Duration;
use time::{format_description::well_known::Rfc3339, OffsetDateTime};
use tokio::{sync::oneshot, time::Interval};

#[derive(Serialize, Deserialize)]
struct Description {
    name: String,
    #[serde(default)]
    description: String,
    defaults: Value,
}

pub fn list(json: bool) -> i32 {
    let catalog = builtin::catalog();
    let output = if json {
        json!(catalog).to_string()
    } else {
        let mut s = String::from("Scenario Name    Description");
        for row in catalog {
            s.push_str(&format!("\n{:<16} {}", row.name, row.description));
        }
        s
    };
    log::raw_line(output).map_or_else(|e| commands::exit_err(&e.to_string()), |_| 0)
}

fn wall_time() -> i64 {
    (OffsetDateTime::now_utc().unix_timestamp_nanos() / 1_000_000) as i64
}

fn start_time(value: &str) -> Result<i64, String> {
    let millis = value
        .parse::<i64>()
        .or_else(|_| {
            OffsetDateTime::parse(value, &Rfc3339)
                .map(|t| (t.unix_timestamp_nanos() / 1_000_000) as i64)
        })
        .map_err(|_| "Expected --start-time as Unix milliseconds or an RFC 3339 timestamp")?;
    datetime(millis)?;
    Ok(millis)
}

fn datetime(ms: i64) -> Result<OffsetDateTime, String> {
    OffsetDateTime::from_unix_timestamp_nanos(i128::from(ms) * 1_000_000)
        .map_err(|_| "Simulation time out of range".into())
}

enum Source {
    Native(builtin::Kind),
    JavaScript(script::Worker),
}

pub(crate) struct Scenario(Arc<Settings>);

struct Settings {
    source: Source,
    topic: String,
    name: String,
    seed: u64,
    origin: i64,
    step: Duration,
    clock: Clock,
    v5: bool,
}

pub async fn run(mut c: SimulateCmd) -> Result<i32, String> {
    if c.json && !c.describe && c.preview.is_none() {
        return Err("--json requires --describe or --preview".into());
    }
    if c.time_mode == Clock::Real && c.start_time.is_some() {
        return Err("--start-time requires the fixed simulation clock".into());
    }
    let step = bench::publish_interval(c.schedule.message_interval)?;
    let seed = c.seed.unwrap_or_else(log::random_u64);
    let origin = c
        .start_time
        .as_deref()
        .map(start_time)
        .transpose()?
        .unwrap_or_else(wall_time);
    let params: serde_json::Map<String, Value> =
        serde_json::from_str(c.params.as_deref().unwrap_or("{}"))
            .map_err(|_| "Expected --params to be a JSON object")?;
    let v5 = c.schedule.common.mqtt_version.starts_with('5');
    let defaults = Arc::new(commands::publish_options(&c.delivery, v5)?);
    message::validate_options(&defaults)?;
    let (description, source) = match (&c.scenario, &c.file) {
        (Some(name), None) => {
            let (info, native) = builtin::configure(name, params)?;
            (info, Source::Native(native))
        }
        (None, Some(file)) => {
            let (info, worker) = script::load(file, &c, params)?;
            (info, Source::JavaScript(worker))
        }
        _ => return Err("Choose one scenario with -sc <name> or -f <script>".into()),
    };
    if c.describe {
        let output = if c.json {
            json!(description).to_string()
        } else {
            format!(
                "{}\n{}\nDefaults: {}",
                description.name, description.description, description.defaults
            )
        };
        log::raw_line(output).map_err(|e| e.to_string())?;
        return Ok(0);
    }
    let scenario = Scenario(Arc::new(Settings {
        source,
        name: description.name,
        topic: c.topic.clone(),
        seed,
        origin,
        clock: c.time_mode,
        step,
        v5,
    }));
    if let Some(steps) = c.preview {
        config::apply(&mut c.schedule.common)?;
        scenario.preview(&c, steps, &defaults).await?;
        options::save(&c.schedule.common)?;
        return Ok(0);
    }
    let command = BenchPubCmd {
        schedule: c.schedule,
        topic: c.topic,
        props: PublishProps {
            delivery: c.delivery,
            ..Default::default()
        },
        message: String::new(),
        batch_items: None,
    };
    Ok(bench::run(BenchCmd::Pub(command), Some(scenario)).await)
}

impl Scenario {
    pub async fn finish(&self) -> Result<(), String> {
        if let Source::JavaScript(worker) = &self.0.source {
            worker.finish().await?;
        }
        Ok(())
    }

    pub fn device(&self, index: u32, id: &str, username: Option<&str>) -> Box<Device> {
        // The same ID gets the same stream regardless of how other clients are scheduled.
        let seed = id.bytes().fold(self.0.seed ^ 0xcbf29ce484222325, |h, b| {
            (h ^ u64::from(b)).wrapping_mul(0x100000001b3)
        });
        Box::new(Device {
            config: self.0.clone(),
            index,
            id: id.to_owned(),
            topic: bench::topic_for(
                &self.0.topic.replace("%sc", &self.0.name),
                index,
                id,
                username,
            ),
            username: username.map(str::to_owned),
            rng: Rng::with_seed(seed),
            native: None,
            seq: 0,
            now: 0,
            alias_cleared: false,
            pending: None,
            ready: VecDeque::new(),
        })
    }

    async fn preview(
        &self,
        c: &SimulateCmd,
        steps: u32,
        defaults: &Arc<PublishOptions>,
    ) -> Result<(), String> {
        let count = c.schedule.bench.count;
        let base = c
            .schedule
            .bench
            .client_id
            .clone()
            .unwrap_or_else(log::client_id);
        let write = |line: String| log::raw_line(line).map_err(|e| e.to_string());
        let mut published = 0;
        // Keep stdout empty if a later sample fails validation.
        let mut output = String::from("[");
        'clients: for i in 1..=count {
            let id = bench::bench_client_id(&base, i, count);
            let mut device = self.device(i, &id, c.schedule.common.username.as_deref());
            for _ in 0..steps {
                device.sample(defaults).await?;
                while let Some(m) = device.ready.pop_front() {
                    let body = m.display();
                    if c.json {
                        let mut row = json!({
                            "clientId": id, "index": i, "seq": device.seq, "now": device.now,
                            "topic": m.topic, "message": body, "qos": m.options.qos,
                            "retain": m.options.retain,
                            "properties": packet::properties(&m.options.properties)
                        });
                        if m.binary {
                            row["encoding"] = json!("base64");
                        }
                        if published > 0 {
                            output.push(',');
                        }
                        output.push_str(&row.to_string());
                        if output.len() >= 32 << 20 {
                            return Err(
                                "JSON preview exceeds 32 MiB. Reduce --preview or -c".into()
                            );
                        }
                    } else {
                        write(format!(
                            "{} [QoS {}{}] {}",
                            m.topic,
                            m.options.qos,
                            if m.options.retain { ", retain" } else { "" },
                            body
                        ))?;
                    }
                    published += 1;
                    if published == c.schedule.limit {
                        break 'clients;
                    }
                }
            }
        }
        if c.json {
            output.push(']');
            write(output)?;
        }
        Ok(())
    }
}

pub(crate) struct Device {
    config: Arc<Settings>,
    id: String,
    topic: String,
    index: u32,
    username: Option<String>,
    rng: Rng,
    native: Option<builtin::State>,
    seq: u64,
    now: i64,
    alias_cleared: bool,
    pending: Option<oneshot::Receiver<VecDeque<Message>>>,
    ready: VecDeque<Message>,
}

impl Device {
    pub fn sampling(&self) -> bool {
        self.pending.is_some()
    }

    pub fn pop_message(&mut self) -> Option<Message> {
        let mut message = self.ready.pop_front()?;
        // A sample already running during reconnect still has the old defaults.
        if self.alias_cleared {
            message.options.clear_alias();
        }
        Some(message)
    }

    pub fn clear_alias(&mut self) {
        self.alias_cleared = true;
    }

    async fn sample(&mut self, defaults: &Arc<PublishOptions>) -> Result<(), String> {
        if self.pending.is_none() {
            let settings = &self.config;
            self.now = match settings.clock {
                Clock::Real => wall_time(),
                Clock::Fixed => {
                    let elapsed = settings
                        .step
                        .as_nanos()
                        .checked_mul(self.seq.into())
                        .and_then(|v| i64::try_from(v / 1_000_000).ok());
                    elapsed
                        .and_then(|v| settings.origin.checked_add(v))
                        .ok_or("Simulation time overflow")?
                }
            };
            self.seq += 1;
            let time = datetime(self.now)?;
            match &settings.source {
                Source::Native(kind) => {
                    let state = self
                        .native
                        .get_or_insert_with(|| kind.create(&mut self.rng));
                    let value = state.generate(&mut self.rng, time, self.now)?;
                    let message =
                        Generated::json(value).validate(&self.topic, defaults, settings.v5)?;
                    self.ready.push_back(message);
                    return Ok(());
                }
                Source::JavaScript(worker) => {
                    // A JavaScript number can represent 53 integer bits exactly.
                    let seed = self.rng.u64(0..1 << 53);
                    self.pending = Some(worker.request(self, seed, defaults));
                }
            }
        }
        // The select loop may poll a receipt or reconnect while JS is working.
        // Keep the receiver on the device so cancellation never loses a sample.
        let result = self.pending.as_mut().unwrap().await;
        self.pending = None;
        let Ok(messages) = result else {
            // A closed reply can also be normal shutdown at the global limit.
            let Source::JavaScript(worker) = &self.config.source else {
                unreachable!()
            };
            return worker.wait().await;
        };
        self.ready = messages;
        Ok(())
    }
}

/// Monitor the shared worker independently of individual MQTT connections.
pub(crate) async fn worker_failure(scenario: Option<&Scenario>) -> String {
    if let Some(Source::JavaScript(worker)) = scenario.map(|s| &s.0.source) {
        if let Err(error) = worker.wait().await {
            return error;
        }
    }
    std::future::pending().await
}

/// Never consume a queued message until the client is online with room to send.
pub(crate) async fn prepare(
    device: &mut Option<Box<Device>>,
    tick: &mut Interval,
    defaults: &Arc<PublishOptions>,
) -> Result<(), String> {
    let Some(device) = device else {
        tick.tick().await;
        return Ok(());
    };
    if device.ready.is_empty() {
        if !device.sampling() {
            tick.tick().await;
        }
        device.sample(defaults).await?;
    }
    Ok(())
}
