mod arguments;
mod bench;
mod cli;
mod client;
mod commands;
mod config;
mod connection_error;
mod help;
mod inspect;
mod log;
mod packet;
mod payload;
mod spec;

use cli::Cmd;

#[tokio::main]
async fn main() {
    let cli = arguments::parse();
    let code = match cli.cmd {
        Cmd::Conn(c) => commands::conn(c).await,
        Cmd::Pub(c) => commands::publish(c).await,
        Cmd::Sub(c) => commands::subscribe(c).await,
        Cmd::Bench(cli::BenchCmd::Conn(c)) => bench::conn(c).await,
        Cmd::Bench(cli::BenchCmd::Pub(c)) => bench::publish(c).await,
        Cmd::Bench(cli::BenchCmd::Sub(c)) => bench::subscribe(c).await,
        Cmd::Spec => {
            println!("{}", serde_json::to_string_pretty(&spec::rust()).unwrap());
            0
        }
    };
    std::process::exit(code)
}
