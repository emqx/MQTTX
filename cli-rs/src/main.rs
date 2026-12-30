mod arguments;
mod batch;
mod bench;
mod cli;
mod client;
mod commands;
mod config;
mod connection_error;
mod log;
mod numbered_files;
mod options;
mod packet;
mod payload;
mod schema;
mod simulate;
mod subscription;
mod update;

use cli::{BenchCmd, Cmd};
use tokio::runtime::Builder;

fn main() {
    let runtime;
    let code = match arguments::parse().cmd {
        Cmd::Check => update::run(false),
        Cmd::Update => update::run(true),
        Cmd::Init => config::init(),
        Cmd::Conn(c) => {
            runtime = mqtt_runtime(false);
            runtime.block_on(commands::conn(c))
        }
        Cmd::Pub(c) => {
            runtime = mqtt_runtime(false);
            runtime.block_on(commands::publish(c))
        }
        Cmd::Sub(c) => {
            runtime = mqtt_runtime(false);
            runtime.block_on(commands::subscribe(c))
        }
        Cmd::Ls { json, .. } => simulate::list(json),
        Cmd::Simulate(c) => {
            runtime = mqtt_runtime(c.describe || c.preview.is_some());
            runtime
                .block_on(simulate::run(*c))
                .unwrap_or_else(|e| commands::exit_err(&e))
        }
        Cmd::Bench(c) => {
            let local = matches!(&c, BenchCmd::Pub(c) if bench::use_current_thread(c));
            runtime = mqtt_runtime(local);
            runtime.block_on(bench::run(c, None))
        }
    };
    std::process::exit(code)
}

fn mqtt_runtime(local: bool) -> tokio::runtime::Runtime {
    // Respect explicit Tokio tuning, including a one-worker pool.
    let mut builder = if local && std::env::var_os("TOKIO_WORKER_THREADS").is_none() {
        Builder::new_current_thread()
    } else {
        Builder::new_multi_thread()
    };
    builder
        .enable_all()
        .build()
        .expect("Cannot start the MQTT runtime")
}
