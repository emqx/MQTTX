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

use cli::Cmd;

#[tokio::main]
async fn main() {
    let cli = arguments::parse();
    let code = match cli.cmd {
        Cmd::Conn(c) => commands::conn(c).await,
        Cmd::Pub(c) => commands::publish(c).await,
        Cmd::Sub(c) => commands::subscribe(c).await,
        Cmd::Bench(c) => bench::run(c).await,
    };
    std::process::exit(code)
}
