// Commander 9 consumes required option arguments even if they start with '-'. Translate
// its tokens to unambiguous --long=value arguments and let clap construct the typed commands.
use crate::{cli::Cli, help, spec};
use clap::{Command, CommandFactory, FromArgMatches};
use serde_json::Value;
use std::collections::VecDeque;

fn fail(message: &str) -> ! {
    eprintln!("{message}");
    std::process::exit(1)
}

fn node_only(path: &str, what: &str) -> ! {
    eprintln!("error: {what} is only available in the Node edition of MQTTX CLI.");
    eprintln!("Run it with: npx mqttx-cli {path} ...  (or install with: npm install -g mqttx-cli)");
    std::process::exit(2)
}

fn number(value: &str) -> Option<f64> {
    let text = value.trim();
    if text.is_empty() {
        return Some(0.0);
    }
    for (prefix, radix) in [("0x", 16), ("0o", 8), ("0b", 2)] {
        if text
            .get(..2)
            .is_some_and(|p| p.eq_ignore_ascii_case(prefix))
        {
            let digits = &text[2..];
            if digits.is_empty() {
                return None;
            }
            return digits.chars().try_fold(0.0, |sum, c| {
                Some(sum * radix as f64 + c.to_digit(radix)? as f64)
            });
        }
    }
    if text.contains(|c: char| c.is_ascii_alphabetic() && !matches!(c, 'e' | 'E'))
        && !matches!(text, "Infinity" | "-Infinity" | "+Infinity")
    {
        return None;
    }
    text.parse::<f64>().ok().filter(|n| !n.is_nan())
}

fn invalid(option: &Value, value: &str) -> String {
    format!(
        "error: option '{}' argument '{value}' is invalid.",
        option["flags"].as_str().unwrap()
    )
}

fn numeric(option: &Value, value: &str) -> Result<String, String> {
    let n = number(value).ok_or_else(|| format!("✖ {value} is not a number."))?;
    let long = option["long"].as_str().unwrap();
    let range = match long {
        "--count" => Some(("client count", u32::MAX)),
        "--max-inflight" => Some(("max inflight", u16::MAX as u32)),
        _ => None,
    };
    if let Some((name, max)) = range {
        if n.fract() != 0.0 || n < 1.0 || n > max as f64 {
            let n = match n {
                f64::INFINITY => "Infinity".into(),
                f64::NEG_INFINITY => "-Infinity".into(),
                _ => n.to_string(),
            };
            return Err(format!(
                "✖ Invalid {name}: {n}. Expected an integer between 1 and {max}."
            ));
        }
    }
    if long == "--maximum-reconnect-times" {
        return Ok(n.to_string());
    }
    if matches!(
        long,
        "--reconnect-period" | "--interval" | "--message-interval" | "--limit"
    ) && n < 0.0
    {
        // Node's timers use their minimum delay, and a negative publish limit never stops the run.
        return Ok("0".into());
    }
    // Node's socket/packet writers can throw on out-of-range wire numbers. Report the
    // offending CLI argument, including its original spelling, before trying to connect.
    let max = match long {
        "--port" | "--keepalive" | "--receive-maximum" | "--topic-alias-maximum" => u16::MAX as f64,
        "--subscription-identifier" => 268_435_455.0,
        "--reconnect-period" | "--message-interval" | "--interval" | "--limit" => u64::MAX as f64,
        _ => u32::MAX as f64,
    };
    if !n.is_finite() || n < 0.0 || n > max || (long == "--port" && n.fract() != 0.0) {
        return Err(invalid(option, value));
    }
    Ok((n as u64).to_string())
}

fn validate(option: &Value, value: &str) -> Result<String, String> {
    let error = match option["parser"].as_str().unwrap_or("") {
        "parseNumber" if number(value).is_none() => Some(format!("{value} is not a number.")),
        "parseQoS" | "parseQoSValue" => {
            if !value.trim().is_empty() {
                if let Some(n @ (0.0 | 1.0 | 2.0)) = number(value) {
                    return Ok((n as u8).to_string());
                }
            }
            Some(format!("{value} is not a valid QoS."))
        }
        "parseMQTTVersion" => {
            if matches!(value.trim(), "5" | "5.0" | "3.1.1" | "3.1") {
                return Ok(value.trim().to_owned());
            }
            Some("Not a valid MQTT version.".into())
        }
        "parseKeyValues" => crate::client::key_value(value).err(),
        "parsePubTopic" if value.contains(['#', '+']) => Some(
            "You cannot publish the message to a Topic that contains wildcards characters #, +"
                .into(),
        ),
        "parseProtocol" if !matches!(value, "mqtt" | "mqtts" | "ws" | "wss") => {
            Some("Only mqtt, mqtts, ws and wss are supported.".into())
        }
        "parseFormat" if !crate::payload::FORMATS.contains(&value) => {
            Some("Not a valid format type.".into())
        }
        "parseOutputMode" if !matches!(value, "default" | "clean") => {
            Some("Not a valid output mode.".into())
        }
        "parseVariadicOfBooleanType" if !matches!(value, "true" | "false") => {
            Some(format!("{value} is not a boolean."))
        }
        _ => None,
    };
    match error {
        Some(e) => Err(format!("✖ {e}")),
        None => Ok(value.into()),
    }
}

// Optimal string alignment distance, including the adjacent transposition Commander suggests for typos.
fn distance(a: &str, b: &str) -> usize {
    let a: Vec<_> = a.encode_utf16().collect();
    let b: Vec<_> = b.encode_utf16().collect();
    if a.len().abs_diff(b.len()) > 3 {
        return usize::MAX;
    }
    let mut prev: Vec<_> = (0..=b.len()).collect();
    let mut older = prev.clone();
    for (i, left) in a.iter().enumerate() {
        let mut row = vec![i + 1];
        for (j, right) in b.iter().enumerate() {
            let mut cost = (row[j] + 1)
                .min(prev[j + 1] + 1)
                .min(prev[j] + usize::from(left != right));
            if i > 0 && j > 0 && left == &b[j - 1] && right == &a[i - 1] {
                cost = cost.min(older[j - 1] + 1);
            }
            row.push(cost);
        }
        older = std::mem::replace(&mut prev, row);
    }
    prev[b.len()]
}

fn suggestion<'a>(word: &str, candidates: impl Iterator<Item = &'a str>) -> String {
    let needle = word.trim_start_matches("--");
    let mut best = 3;
    let mut matches = Vec::new();
    for candidate in candidates {
        let name = candidate.trim_start_matches("--");
        let length = name.len().max(needle.len());
        if name.len() <= 1 || name.len().abs_diff(needle.len()) > best {
            continue;
        }
        let d = distance(name, needle);
        if d > best || d * 5 >= length * 3 {
            continue;
        }
        if d < best {
            matches.clear();
            best = d;
        }
        matches.push(candidate);
    }
    matches.sort_unstable();
    matches.dedup();
    match &matches[..] {
        [] => String::new(),
        [only] => format!("\n(Did you mean {only}?)"),
        many => format!("\n(Did you mean one of {}?)", many.join(", ")),
    }
}

fn lookup(path: &str, flag: &str) -> Option<&'static Value> {
    spec::options(path)
        .iter()
        .find(|o| o["long"] == flag || o["short"] == flag)
}

fn is_flag(arg: &str) -> bool {
    arg.len() > 1 && arg.starts_with('-')
}

fn missing_topic(option: &Value) -> ! {
    println!(
        "error: required option '{}' not specified",
        option["flags"].as_str().unwrap()
    );
    std::process::exit(1)
}

fn command_args(cmd: &Command, path: &str, mut args: VecDeque<String>) -> Vec<String> {
    let meta = help::metadata(path);
    let help_flags = meta["helpFlag"]
        .as_str()
        .unwrap()
        .split(", ")
        .collect::<Vec<_>>();
    let commands = meta["commands"].as_array().unwrap();
    let mut normalized = Vec::new();
    let mut unknown = None;
    let mut unknown_command = None;
    let mut help_requested = false;
    let mut topic = None;
    let mut numbers = Vec::new();
    let mut protocol = None;
    let mut ws_headers = false;
    let mut operands_only = false;
    while let Some(arg) = args.pop_front() {
        if !operands_only && arg == "--" {
            operands_only = true;
            continue;
        }
        if operands_only || !is_flag(&arg) {
            if commands.is_empty() {
                continue;
            } // Commander 9 allows excess operands.
            if unknown.is_none() && unknown_command.is_none() && !help_requested {
                if arg == "help" {
                    if let Some(child) = args.front() {
                        if let Some(sub) = cmd.find_subcommand(child) {
                            help::print(sub, format!("{path} {child}").trim_start(), false);
                        }
                        help::print(cmd, path, true);
                    }
                    help::print(cmd, path, false);
                }
                let child_path = format!("{path} {arg}").trim_start().to_owned();
                if let Some(sub) = cmd.find_subcommand(arg.as_str()) {
                    let mut normalized = vec![arg];
                    if child_path != "__spec" {
                        if operands_only {
                            args.push_front("--".into());
                        }
                        normalized.extend(command_args(sub, &child_path, args));
                    }
                    return normalized;
                }
                if !help::metadata(&child_path).is_null() {
                    node_only(&child_path, &format!("`mqttx {child_path}`"));
                }
                unknown_command = Some(arg);
            }
            continue;
        }
        if help_flags.contains(&arg.as_str()) {
            help_requested = true;
            continue;
        }
        let mut inline = None;
        let option = lookup(path, &arg).or_else(|| {
            if arg.starts_with("--") {
                let (flag, value) = arg.split_once('=')?;
                let opt = lookup(path, flag)?;
                if !opt["flags"].as_str()?.contains(['<', '[']) {
                    return None;
                }
                inline = Some(value);
                Some(opt)
            } else {
                let short = arg.get(..2)?;
                let rest = arg.get(2..).filter(|s| !s.is_empty())?;
                let opt = lookup(path, short)?;
                if opt["flags"].as_str()?.contains(['<', '[']) {
                    inline = Some(rest);
                } else {
                    args.push_front(format!("-{rest}"));
                }
                Some(opt)
            }
        });
        let Some(option) = option else {
            unknown.get_or_insert(arg);
            continue;
        };
        let long = option["long"].as_str().unwrap();
        if long == "--version" {
            let version = env!("MQTTX_CLI_VERSION");
            println!("{version}\nhttps://mqttx.app/changelogs/v{version}");
            std::process::exit(0);
        }
        if !help::supports(cmd, option) {
            let spelling = if arg.len() == 2 { &arg } else { long };
            node_only(path, &format!("`{spelling}` for `mqttx {path}`"));
        }
        let flags = option["flags"].as_str().unwrap();
        let first = if let Some(text) = inline {
            Some(text.to_owned())
        } else if flags.contains('<') {
            Some(
                args.pop_front()
                    .unwrap_or_else(|| fail(&format!("error: option '{flags}' argument missing"))),
            )
        } else if flags.contains('[') && args.front().is_some_and(|s| !is_flag(s)) {
            args.pop_front()
        } else {
            None
        };
        if let Some(first) = first {
            let mut values = vec![first];
            if inline.is_none() && (flags.ends_with("...>") || flags.ends_with("...]")) {
                while args.front().is_some_and(|s| !is_flag(s)) {
                    values.push(args.pop_front().unwrap());
                }
            }
            for value in values {
                let value = validate(option, &value).unwrap_or_else(|message| fail(&message));
                match long {
                    "--topic" => topic = Some(!value.is_empty() || flags.contains("...")),
                    "--ws-headers" => ws_headers = true,
                    "--protocol" => protocol = Some(value.clone()),
                    _ => {}
                }
                if option["parser"] == "parseNumber" {
                    numbers.retain(|(prev, _)| *prev != option);
                    numbers.push((option, value));
                } else {
                    normalized.push(format!("{long}={value}"));
                }
            }
        } else {
            normalized.push(long.into());
        }
    }
    if help_requested {
        help::print(cmd, path, false);
    }
    if let Some(name) = unknown_command {
        let hint = suggestion(&name, commands.iter().filter_map(|c| c["name"].as_str()));
        fail(&format!("error: unknown command '{name}'{hint}"));
    }
    if let Some(flag) = unknown {
        let hint = if flag.starts_with("--") {
            suggestion(
                &flag,
                spec::options(path)
                    .iter()
                    .filter_map(|o| o["long"].as_str())
                    .chain(["--help"]),
            )
        } else {
            String::new()
        };
        fail(&format!("error: unknown option '{flag}'{hint}"));
    }
    if !commands.is_empty() {
        help::print(cmd, path, true);
    }
    // Range checks in the action handlers happen after syntactic validation and help.
    // Bench validates count, then max-inflight, before checking that a topic exists.
    numbers.sort_by_key(|(opt, _)| match opt["long"].as_str() {
        Some("--count") => 0,
        Some("--max-inflight") => 1,
        _ => 2,
    });
    let mut numbers = numbers.into_iter().peekable();
    while numbers
        .peek()
        .is_some_and(|(o, _)| matches!(o["long"].as_str(), Some("--count" | "--max-inflight")))
    {
        let (opt, raw) = numbers.next().unwrap();
        let n = numeric(opt, &raw).unwrap_or_else(|e| fail(&e));
        normalized.push(format!("{}={n}", opt["long"].as_str().unwrap()));
    }
    if let Some(opt) = lookup(path, "--topic") {
        if topic != Some(true) {
            missing_topic(opt);
        }
    }
    if normalized
        .iter()
        .rev()
        .find(|arg| arg.starts_with("--mqtt-version="))
        .is_some_and(|arg| arg == "--mqtt-version=3.1")
    {
        node_only(path, "MQTT 3.1");
    }
    // parseConnectOptions opens these paths before selecting the transport, even for MQTT/TCP.
    // Keep the same option order when more than one file is unreadable.
    for flag in ["--key", "--cert", "--ca"] {
        let effective = normalized
            .iter()
            .rev()
            .filter_map(|arg| arg.split_once('='))
            .find(|(long, _)| *long == flag)
            .map(|(_, path)| path);
        if let Some(filename) = effective.filter(|path| !path.is_empty()) {
            let file = std::fs::File::open(filename).and_then(|f| f.metadata());
            if !file.is_ok_and(|meta| !meta.is_dir()) {
                fail(&invalid(lookup(path, flag).unwrap(), filename));
            }
        }
    }
    if ws_headers
        && !matches!(
            protocol
                .unwrap_or_else(|| crate::config::load().protocol)
                .as_str(),
            "ws" | "wss"
        )
    {
        fail("✖ WebSocket headers are only supported with WebSocket connections (ws or wss).");
    }
    for (opt, raw) in numbers {
        let n = numeric(opt, &raw).unwrap_or_else(|e| fail(&e));
        normalized.push(format!("{}={n}", opt["long"].as_str().unwrap()));
    }
    normalized
}

pub fn parse() -> Cli {
    let command = Cli::command().version(env!("MQTTX_CLI_VERSION"));
    let args = command_args(&command, "", std::env::args().skip(1).collect());
    let matches = command
        .try_get_matches_from(std::iter::once("mqttx".into()).chain(args))
        .unwrap_or_else(|e| e.exit());
    Cli::from_arg_matches(&matches).unwrap_or_else(|e| e.exit())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn js_number_syntax_and_qos() {
        let qos = lookup("pub", "-q").unwrap();
        assert_eq!(validate(qos, " 0x2 ").unwrap(), "2");
        assert_eq!(validate(qos, "3").unwrap_err(), "✖ 3 is not a valid QoS.");
        assert!(validate(qos, "").is_err());
        assert_eq!(number("1e2"), Some(100.0));
        assert_eq!(number("0b11"), Some(3.0));
        assert_eq!(number("inf"), None);
    }

    #[test]
    fn matches_commander_spelling_suggestions() {
        assert_eq!(
            suggestion("con", ["conn", "pub"].into_iter()),
            "\n(Did you mean conn?)"
        );
        assert_eq!(
            suggestion("--nope", ["--hostname", "--help"].into_iter()),
            ""
        );
    }
}
