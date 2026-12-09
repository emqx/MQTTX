// Commander 9.3, lib/help.js: measure the full Node command before hiding unsupported rows.
use crate::{config, log, spec};
use clap::Command;
use serde_json::Value;
use std::fmt::Write;
use std::io::IsTerminal;

pub fn supports(cmd: &Command, option: &Value) -> bool {
    let long = option["long"].as_str().and_then(|s| s.strip_prefix("--"));
    long.is_some() && cmd.get_arguments().any(|a| a.get_long() == long)
}

pub fn metadata(path: &str) -> &'static Value {
    &spec::node()["$help"][path]
}

#[cfg(unix)]
fn terminal_width(stderr: bool) -> Option<usize> {
    use std::os::fd::{AsFd, OwnedFd};
    use std::process::{Command, Stdio};
    let fd: OwnedFd = if stderr {
        std::io::stderr().as_fd().try_clone_to_owned().ok()?
    } else {
        std::io::stdout().as_fd().try_clone_to_owned().ok()?
    };
    let output = Command::new("stty")
        .arg("size")
        .stdin(Stdio::from(fd))
        .output()
        .ok()?;
    std::str::from_utf8(&output.stdout)
        .ok()?
        .split_whitespace()
        .nth(1)?
        .parse()
        .ok()
}

#[cfg(windows)]
fn terminal_width(stderr: bool) -> Option<usize> {
    use std::ffi::c_void;
    #[repr(C)]
    #[derive(Default)]
    struct ConsoleInfo {
        size: [i16; 2],
        cursor: [i16; 2],
        attributes: u16,
        window: [i16; 4],
        max_window: [i16; 2],
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GetStdHandle(handle: u32) -> *mut c_void;
        fn GetConsoleScreenBufferInfo(handle: *mut c_void, info: *mut ConsoleInfo) -> i32;
    }
    let mut info = ConsoleInfo::default();
    // Both functions use the inherited console handle, which remains owned by the process.
    unsafe {
        let handle = GetStdHandle(if stderr { -12i32 } else { -11i32 } as u32);
        (GetConsoleScreenBufferInfo(handle, &mut info) != 0)
            .then(|| (info.window[2] - info.window[0] + 1) as usize)
    }
}

pub fn print(cmd: &Command, path: &str, stderr: bool) -> ! {
    let is_tty = if stderr {
        std::io::stderr().is_terminal()
    } else {
        std::io::stdout().is_terminal()
    };
    let width = is_tty
        .then(|| terminal_width(stderr))
        .flatten()
        .filter(|n| *n > 0)
        .unwrap_or(80);
    let help = render(cmd, path, width);
    if stderr {
        eprint!("{help}")
    } else {
        print!("{help}")
    }
    std::process::exit(i32::from(stderr))
}

fn len(s: &str) -> usize {
    s.encode_utf16().count()
}

fn wrap(mut text: &str, width: usize, indent: usize) -> String {
    // Commander leaves manually indented text and columns narrower than 40 characters alone.
    if width < 40
        || text
            .split('\n')
            .skip(1)
            .any(|line| line.starts_with(char::is_whitespace))
    {
        return text.to_string();
    }
    let mut lines = Vec::new();
    while !text.is_empty() {
        let mut units = 0;
        let mut last_break = None;
        for (index, ch) in text.char_indices() {
            units += ch.len_utf16();
            let separator = ch.is_whitespace() || ch == '\u{200b}';
            if separator && index != 0 {
                if units <= width || last_break.is_none() {
                    last_break = Some(index + ch.len_utf8());
                }
                if ch == '\n' || units >= width {
                    break;
                }
            }
            if units >= width && last_break.is_some() {
                break;
            }
        }
        let cut = if units < width && !text.contains('\n') {
            text.len()
        } else {
            last_break.unwrap_or(text.len())
        };
        lines.push(text[..cut].trim_end());
        text = &text[cut..];
    }
    lines.join(&format!("\n{}", " ".repeat(indent)))
}

fn row(out: &mut String, term: &str, desc: &str, pad: usize, width: usize) {
    if desc.is_empty() {
        writeln!(out, "  {term}").unwrap();
    } else {
        let indent = pad + 4;
        let description = wrap(desc, width.saturating_sub(indent), indent);
        writeln!(
            out,
            "  {term}{}{description}",
            " ".repeat(pad + 2 - len(term))
        )
        .unwrap();
    }
}

fn default_value(option: &Value, config: &config::Defaults) -> Option<Value> {
    let long = option["long"].as_str()?;
    let value = match long {
        "--client-id" => Value::from(log::client_id()),
        "--hostname" => Value::from(config.host.clone()),
        "--port" => Value::from(config.port),
        "--protocol" => Value::from(config.protocol.clone()),
        "--username" => Value::from(config.username.clone()),
        "--password" => Value::from(config.password.clone()),
        "--maximum-reconnect-times" => Value::from(config.max_reconnect_times),
        _ => {
            let value = &option["default"];
            if value.is_null() && option["nullDefault"] != true {
                return None;
            }
            value.clone()
        }
    };
    let flags = option["flags"].as_str()?;
    (flags.contains(['<', '[']) || (value.is_boolean() && !long.starts_with("--no-")))
        .then_some(value)
}

pub fn render(cmd: &Command, path: &str, width: usize) -> String {
    let meta = metadata(path);
    let options = spec::options(path);
    let children = meta["commands"].as_array().unwrap();
    let help = meta["helpFlag"].as_str().unwrap();
    let pad = options
        .iter()
        .map(|o| len(o["flags"].as_str().unwrap()))
        .chain(children.iter().map(|c| len(c["term"].as_str().unwrap())))
        .chain([len(help)])
        .max()
        .unwrap();
    let mut out = format!(
        "Usage: {}\n\n{}\n\nOptions:\n",
        meta["usage"].as_str().unwrap(),
        meta["description"].as_str().unwrap()
    );
    let defaults = config::load();
    for opt in options.iter().filter(|o| supports(cmd, o)) {
        let mut desc = opt["description"].as_str().unwrap().to_owned();
        if let Some(default) = default_value(opt, &defaults) {
            write!(desc, " (default: {default})").unwrap();
        }
        row(&mut out, opt["flags"].as_str().unwrap(), &desc, pad, width);
    }
    row(
        &mut out,
        help,
        meta["helpDescription"].as_str().unwrap(),
        pad,
        width,
    );
    if !children.is_empty() {
        out.push_str("\nCommands:\n");
        for child in children {
            let name = child["name"].as_str().unwrap();
            if name == "help" || cmd.find_subcommand(name).is_some() {
                row(
                    &mut out,
                    child["term"].as_str().unwrap(),
                    child["description"].as_str().unwrap(),
                    pad,
                    width,
                );
            }
        }
    }
    out.push_str(meta["after"].as_str().unwrap_or(""));
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cli::Cli;
    use clap::CommandFactory;

    #[test]
    fn wrap_respects_minimum_width_and_manual_indent() {
        let words =
            "Create a custom number of connections then subscribe to one or multiple topics.";
        assert_eq!(wrap(words, 39, 2), words);
        assert_eq!(wrap("first\n  second", 40, 2), "first\n  second");
        assert_eq!(
            wrap(words, 64, 4),
            "Create a custom number of connections then subscribe to one or\n    multiple topics."
        );
    }

    #[test]
    fn filtered_help_keeps_original_command_padding() {
        let cli = Cli::command();
        let root = render(&cli, "", 80);
        assert!(root.contains("  pub [options]       Publish a message to a topic.\n"));
        assert!(!root.contains("simulate [options]"));
        assert!(root.contains("\nLearn more:\n"));
        let sub = render(cli.find_subcommand("sub").unwrap(), "sub", 80);
        assert!(sub.contains("Usage: mqttx sub [options]\n"));
        assert!(sub.contains("  -h, --hostname <HOST>"));
        assert!(!sub.contains("--file-save"));
    }
}
