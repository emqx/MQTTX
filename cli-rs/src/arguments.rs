//! Keep script spellings which clap cannot express as single-character flags.
//! The command tree, value validation and help belong to the Rust CLI.
use crate::cli::{BenchCmd, Cli, Cmd, Common};
use clap::{CommandFactory, FromArgMatches};

pub fn retry_limit(value: &str) -> Result<f64, String> {
    value
        .parse::<f64>()
        .ok()
        .filter(|n| *n >= 0.0)
        .ok_or_else(|| "expected a non-negative retry limit".to_owned())
}

pub fn publish_topic(value: &str) -> Result<String, String> {
    if value.is_empty() || value.contains(['#', '+']) {
        Err("expected a non-empty topic without wildcards".into())
    } else {
        Ok(value.into())
    }
}

fn alias(flag: &str) -> &str {
    match flag {
        "-lo" => "--load-options",
        "-so" => "--save-options",
        "-rp" => "--reconnect-period",
        "-se" => "--session-expiry-interval",
        "-up" => "--user-properties",
        "-Cup" => "--conn-user-properties",
        "-Wt" => "--will-topic",
        "-Wm" => "--will-message",
        "-Wq" => "--will-qos",
        "-Wr" => "--will-retain",
        "-Wd" => "--will-delay-interval",
        "-Wpf" => "--will-payload-format-indicator",
        "-We" => "--will-message-expiry-interval",
        "-Wct" => "--will-content-type",
        "-Wrt" => "--will-response-topic",
        "-Wcd" => "--will-correlation-data",
        "-Wup" => "--will-user-properties",
        "-im" => "--message-interval",
        "-pf" => "--payload-format-indicator",
        "-rt" => "--response-topic",
        "-cd" => "--correlation-data",
        "-ct" => "--content-type",
        "-nl" => "--no_local",
        "-rap" => "--retain-as-published",
        "-rh" => "--retain-handling",
        "-si" => "--subscription-identifier",
        _ => flag,
    }
}

pub fn unsupported(what: &str) -> ! {
    eprintln!(
        "{what} is not supported in the Rust preview. Use the Node edition: npx mqttx-cli ..."
    );
    std::process::exit(2)
}

fn node_option(flag: &str) -> bool {
    matches!(
        flag,
        "-wh"
            | "--ws-headers"
            | "--path"
            | "-am"
            | "--authentication-method"
            | "-b"
            | "--batch"
            | "-bi"
            | "--batch-items"
            | "--batch-negotiate"
            | "--batch-max-items"
            | "--batch-max-bytes"
            | "--file-save"
            | "--split"
            | "-lm"
            | "--line-mode"
            | "-ta"
            | "--topic-alias"
            | "-Pp"
            | "--protobuf-path"
            | "-Pmn"
            | "--protobuf-message-name"
            | "-Ap"
            | "--avsc-path"
    )
}

fn normalize(root: &clap::Command, args: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut args = args.into_iter().peekable();
    let mut cmd = root;
    let mut result = vec!["mqttx".to_owned()];
    while let Some(token) = args.next() {
        if token == "--" {
            result.push(token);
            result.extend(args);
            break;
        }
        if !token.starts_with('-') {
            if let Some(sub) = cmd.find_subcommand(&token) {
                cmd = sub;
            } else if cmd.get_name() == "mqttx" && matches!(token.as_str(), "simulate" | "ls") {
                unsupported(&token);
            }
            result.push(token);
            continue;
        }
        let (raw, inline) = match token.split_once('=') {
            Some((flag, value)) => (flag, Some(value)),
            None => (token.as_str(), None),
        };
        let flag = alias(raw);
        if cmd.get_name() == "pub" {
            match flag {
                "-d" | "--dup" => invalid(
                    "DUP is managed by MQTT retransmission. Remove --dup from new publishes."
                        .into(),
                ),
                "--subscription-identifier" => {
                    invalid("Set --subscription-identifier on sub, not on a client PUBLISH.".into())
                }
                _ => {}
            }
        }
        if node_option(flag) {
            unsupported(raw);
        }
        if flag == "-h"
            && matches!(
                cmd.get_name(),
                "mqttx" | "bench" | "init" | "check" | "update"
            )
        {
            result.push("--help".into());
            continue;
        }
        if let Some(value) = inline {
            result.push(format!("{flag}={value}"));
            continue;
        }
        let option = cmd.get_arguments().find(|a| {
            a.get_long() == flag.strip_prefix("--") && flag.starts_with("--")
                || flag.len() == 2 && a.get_short() == flag.chars().nth(1)
        });
        // Do not translate a message, password or other required value as a flag.
        if let Some(arg) = option.filter(|a| a.get_num_args().is_some_and(|n| n.min_values() > 0)) {
            if let Some(value) = args.next() {
                if value.starts_with('-') {
                    result.push(format!("--{}={value}", arg.get_long().unwrap()));
                } else {
                    result.extend([flag.to_owned(), value]);
                }
                continue;
            }
        }
        result.push(flag.to_owned());
    }
    result
}

pub(crate) fn network(cmd: &mut Cmd) -> Option<(&mut Common, &mut Option<String>)> {
    match cmd {
        Cmd::Conn(c) => Some((&mut c.common, &mut c.client_id)),
        Cmd::Pub(c) => Some((&mut c.common, &mut c.client_id)),
        Cmd::Sub(c) => Some((&mut c.common, &mut c.client_id)),
        Cmd::Bench(BenchCmd::Conn(c)) => Some((&mut c.common, &mut c.bench.client_id)),
        Cmd::Bench(BenchCmd::Pub(c)) => Some((&mut c.common, &mut c.bench.client_id)),
        Cmd::Bench(BenchCmd::Sub(c)) => Some((&mut c.common, &mut c.bench.client_id)),
        _ => None,
    }
}

fn invalid(error: String) -> ! {
    crate::log::fail(&error);
    std::process::exit(1)
}

pub fn parse() -> Cli {
    let mut command = Cli::command();
    command.build();
    let args = normalize(&command, std::env::args().skip(1));
    let matches = crate::options::parse(&mut command, args).unwrap_or_else(|err| {
        // The desktop installer and scripts parse the first line as a version.
        if err.kind() == clap::error::ErrorKind::DisplayVersion {
            if let Err(err) = crate::log::raw_line(env!("CARGO_PKG_VERSION")) {
                if err.kind() != std::io::ErrorKind::BrokenPipe {
                    crate::log::fail(&err.to_string());
                    std::process::exit(1);
                }
            }
            std::process::exit(0);
        }
        if !err.use_stderr() {
            err.exit();
        }
        let _ = err.print();
        std::process::exit(1)
    });
    let mut cli = Cli::from_arg_matches(&matches).unwrap_or_else(|err| err.exit());
    if let Some((common, client_id)) = network(&mut cli.cmd) {
        if common.mqtt_version == "3.1" {
            unsupported("MQTT 3.1");
        }
        if common.save_options.is_some() {
            let id = client_id.get_or_insert_with(crate::log::client_id);
            common.snapshot = Some(
                crate::options::snapshot(&command, &matches, id)
                    .unwrap_or_else(|e| invalid(e))
                    .into(),
            );
        }
    }
    cli
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse_args(args: &[&str]) -> Cli {
        let mut command = Cli::command();
        command.build();
        let argv = normalize(&command, args.iter().map(|s| s.to_string()));
        let matches = command.try_get_matches_from(argv).unwrap();
        Cli::from_arg_matches(&matches).unwrap()
    }

    #[test]
    fn flags_in_values_are_never_translated() {
        let cli = parse_args(&["pub", "-t", "test", "-P", "-wh", "-m", "-im", "-rp", "0"]);
        let Cmd::Pub(c) = cli.cmd else { panic!() };
        assert_eq!(c.common.password.as_deref(), Some("-wh"));
        assert_eq!(c.message, "-im");
        assert_eq!(c.common.reconnect_period, 0);
    }

    #[test]
    fn accepts_script_aliases_and_fractional_intervals() {
        let cli = parse_args(&[
            "bench", "pub", "-t", "x", "-im", "0.1", "-up", "a: b", "-Cup", "c: d",
        ]);
        let Cmd::Bench(BenchCmd::Pub(c)) = cli.cmd else {
            panic!()
        };
        assert_eq!(c.message_interval, 0.1);
        assert_eq!(c.props.user_properties, ["a: b"]);
        assert_eq!(c.conn_user_properties, ["c: d"]);
    }

    #[test]
    fn accepts_multiple_topics_and_qos() {
        let cli = parse_args(&["sub", "-t", "a", "b", "-q", "1", "2", "-nl", "-rh", "1"]);
        let Cmd::Sub(c) = cli.cmd else { panic!() };
        assert_eq!(c.topic, ["a", "b"]);
        assert_eq!(c.sub.qos, [1, 2]);
        assert!(c.sub.no_local.is_some());
    }
}
