mod arguments;
mod bench;
mod cli;
mod client;
mod commands;
mod config;
mod connection_error;
mod log;
mod packet;
mod payload;

use cli::{BenchCmd, Cmd};
use tokio::runtime::Builder;

fn main() {
    let cmd = arguments::parse().cmd;
    // Respect explicit Tokio tuning, including a one-worker pool.
    let local = std::env::var_os("TOKIO_WORKER_THREADS").is_none()
        && matches!(&cmd, Cmd::Bench(BenchCmd::Pub(c)) if bench::use_current_thread(c));
    let mut builder = if local {
        Builder::new_current_thread()
    } else {
        Builder::new_multi_thread()
    };
    let runtime = builder
        .enable_all()
        .build()
        .expect("Cannot start the MQTT runtime");
    std::process::exit(runtime.block_on(run(cmd)))
}

async fn run(cmd: Cmd) -> i32 {
    match cmd {
        Cmd::Conn(c) => commands::conn(c).await,
        Cmd::Pub(c) => commands::publish(c).await,
        Cmd::Sub(c) => commands::subscribe(c).await,
        Cmd::Bench(c) => bench::run(c).await,
    }
}
