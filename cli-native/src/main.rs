mod bench;
mod cli;
mod client;
mod commands;
mod config;
mod log;
mod payload;
mod spec;

use clap::{error::ErrorKind, CommandFactory, FromArgMatches};
use cli::{Cli, Cmd};

mod node_spec {
    include!(concat!(env!("OUT_DIR"), "/node_spec.rs"));
}

/// Exit code when a command or flag exists only in the Node edition.
const EXIT_NODE_ONLY: i32 = 2;

/// The command path ("pub", "bench pub", ...) named in argv.
fn command_path(args: &[String]) -> String {
    let words: Vec<&str> = args.iter().skip(1).take_while(|a| !a.starts_with('-')).map(String::as_str).collect();
    match words.as_slice() {
        ["bench", sub, ..] => format!("bench {sub}"),
        [cmd, ..] => cmd.to_string(),
        [] => String::new(),
    }
}

/// clap only knows one-letter short flags; rewrite Node's multi-letter ones (-Wt, -se, ...) to long.
fn normalize(args: Vec<String>) -> Vec<String> {
    let path = command_path(&args);
    args.into_iter()
        .map(|a| {
            node_spec::MULTI_SHORT
                .iter()
                .find(|(cmd, short, _)| *cmd == path && *short == a)
                .map(|(_, _, long)| long.to_string())
                .unwrap_or(a)
        })
        .collect()
}

fn node_only(path: &str, what: &str) -> ! {
    eprintln!("error: {what} is only available in the Node edition of MQTTX CLI.");
    eprintln!("Run it with: npx mqttx-cli {path} ...  (or install with: npm install -g mqttx-cli)");
    std::process::exit(EXIT_NODE_ONLY)
}

fn parse() -> Cli {
    let args = normalize(std::env::args().collect());
    let path = command_path(&args);
    let command = Cli::command().version(env!("CARGO_PKG_VERSION"));
    match command.try_get_matches_from(&args).and_then(|m| Cli::from_arg_matches(&m)) {
        Ok(cli) => cli,
        Err(err) => {
            if matches!(err.kind(), ErrorKind::InvalidSubcommand | ErrorKind::UnknownArgument) {
                let bad = err
                    .get(clap::error::ContextKind::InvalidSubcommand)
                    .or_else(|| err.get(clap::error::ContextKind::InvalidArg))
                    .map(|v| v.to_string())
                    .unwrap_or_default();
                let flag = bad.split(['=', ' ']).next().unwrap_or_default();
                // For an unknown subcommand, `path` already ends with it.
                let full = path.clone();
                let known_command = node_spec::NODE_FLAGS.iter().any(|(c, _)| *c == full)
                    || ["check", "update", "init", "simulate", "ls"].contains(&full.as_str());
                if err.kind() == ErrorKind::InvalidSubcommand && known_command {
                    node_only(&full, &format!("`mqttx {full}`"));
                }
                if node_spec::NODE_FLAGS.iter().any(|(c, f)| *c == path && *f == flag) {
                    node_only(&path, &format!("`{flag}` for `mqttx {path}`"));
                }
            }
            err.exit()
        }
    }
}

#[tokio::main]
async fn main() {
    let cli = parse();
    let code = match cli.cmd {
        Cmd::Conn(c) => commands::conn(c).await,
        Cmd::Pub(c) => commands::publish(c).await,
        Cmd::Sub(c) => commands::subscribe(c).await,
        Cmd::Bench(cli::BenchCmd::Conn(c)) => bench::conn(c).await,
        Cmd::Bench(cli::BenchCmd::Pub(c)) => bench::publish(c).await,
        Cmd::Bench(cli::BenchCmd::Sub(c)) => bench::subscribe(c).await,
        Cmd::Spec => {
            println!("{}", serde_json::to_string_pretty(&spec::native()).unwrap());
            0
        }
    };
    std::process::exit(code)
}
