//! A scenario produces a finite set of messages on each due device tick.
//! Both preview and the benchmark scheduler consume the same validated output.
mod builtin;
mod message;

use crate::cli::{BenchCmd, BenchPubCmd, Clock, PublishProps, SimulateCmd};
use crate::client::PublishOptions;
use crate::{bench, commands, config, log, options, packet};
use fastrand::Rng;
use message::Message;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::Duration;
use time::{format_description::well_known::Rfc3339, OffsetDateTime};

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

pub(crate) struct Scenario(Arc<Settings>);

struct Settings {
    source: builtin::Kind,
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
    let defaults = commands::publish_options(&c.delivery, v5)?;
    message::validate_options(&defaults)?;
    let (description, source) = builtin::configure(&c.scenario, params)?;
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
        scenario.preview(&c, steps, &defaults)?;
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
    pub fn device(&self, index: u32, id: &str, username: Option<&str>) -> Box<Device> {
        // The same ID gets the same stream regardless of how other clients are scheduled.
        let seed = id.bytes().fold(self.0.seed ^ 0xcbf29ce484222325, |h, b| {
            (h ^ u64::from(b)).wrapping_mul(0x100000001b3)
        });
        Box::new(Device {
            config: self.0.clone(),
            topic: bench::topic_for(
                &self.0.topic.replace("%sc", &self.0.name),
                index,
                id,
                username,
            ),
            rng: Rng::with_seed(seed),
            native: None,
            seq: 0,
            now: 0,
        })
    }

    fn preview(
        &self,
        c: &SimulateCmd,
        steps: u32,
        defaults: &PublishOptions,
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
                let m = device.sample(defaults)?;
                let body: Value = serde_json::from_slice(&m.body).expect("serialized JSON message");
                if c.json {
                    let row = json!({
                        "clientId": id, "index": i, "seq": device.seq, "now": device.now,
                        "topic": m.topic, "message": body, "qos": m.options.qos,
                        "retain": m.options.retain,
                        "properties": packet::properties(&m.options.properties)
                    });
                    if published > 0 {
                        output.push(',');
                    }
                    output.push_str(&row.to_string());
                    if output.len() >= 32 << 20 {
                        return Err("JSON preview exceeds 32 MiB. Reduce --preview or -c".into());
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
        if c.json {
            output.push(']');
            write(output)?;
        }
        Ok(())
    }
}

pub(crate) struct Device {
    config: Arc<Settings>,
    topic: String,
    rng: Rng,
    native: Option<builtin::State>,
    seq: u64,
    now: i64,
}

impl Device {
    pub fn sample(&mut self, defaults: &PublishOptions) -> Result<Message, String> {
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
        let state = self
            .native
            .get_or_insert_with(|| settings.source.create(&mut self.rng));
        let value = state.generate(&mut self.rng, time, self.now)?;
        Message::json(&self.topic, value, defaults, settings.v5)
    }
}
