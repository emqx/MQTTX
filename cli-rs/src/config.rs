//! Shared ~/.mqttx-cli/config defaults and the interactive setup command.
use crate::cli::Common;
use std::io::{self, IsTerminal, Write};

struct Defaults {
    log: bool,
    host: String,
    port: Result<u16, String>,
    protocol: String,
    max_reconnect_times: Result<u32, String>,
    username: Option<String>,
    password: Option<String>,
}

// Recognize ini comments without truncating quoted or escaped credentials.
fn value(raw: &str) -> String {
    let raw = raw.trim();
    if let Some(quote @ ('"' | '\'')) = raw.chars().next() {
        let mut escape = false;
        for (i, c) in raw.char_indices().skip(1) {
            if c == quote && !escape {
                if quote == '"' {
                    if let Ok(parsed) = serde_json::from_str::<String>(&raw[..=i]) {
                        return parsed;
                    }
                }
                return raw[1..i].to_owned();
            }
            escape = c == '\\' && !escape;
        }
    }
    let mut out = String::new();
    let mut chars = raw.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            ';' | '#' => break,
            '\\' if matches!(chars.peek(), Some(';' | '#' | '\\')) => {
                out.push(chars.next().unwrap())
            }
            _ => out.push(c),
        }
    }
    out.trim_end().to_owned()
}

fn read() -> Result<Defaults, String> {
    // HOME is normally unset on Windows. home_dir uses the user profile there.
    let Some(home) = std::env::home_dir() else {
        return parse("");
    };
    let path = home.join(".mqttx-cli/config");
    match std::fs::read_to_string(path) {
        Ok(text) => parse(&text),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => parse(""),
        Err(e) => Err(format!("Cannot read ~/.mqttx-cli/config: {e}")),
    }
}

fn parse(text: &str) -> Result<Defaults, String> {
    let mut d = Defaults {
        log: false,
        host: "localhost".into(),
        port: Ok(1883),
        protocol: "mqtt".into(),
        max_reconnect_times: Ok(10),
        username: None,
        password: None,
    };
    let mut section = "";
    for (index, line) in text
        .trim_start_matches('\u{feff}')
        .lines()
        .map(str::trim)
        .enumerate()
    {
        // Never include raw config lines in diagnostics, even on malformed input.
        let invalid = || format!("Invalid ~/.mqttx-cli/config at line {}", index + 1);
        if line.is_empty() || line.starts_with([';', '#']) {
            continue;
        }
        if let Some(header) = line.strip_prefix('[') {
            let (name, suffix) = header.split_once(']').ok_or_else(invalid)?;
            if !suffix.trim().is_empty() && !suffix.trim_start().starts_with([';', '#']) {
                return Err(invalid());
            }
            section = name.trim();
            continue;
        }
        if section == "default" {
            let (k, v) = line.split_once('=').ok_or_else(invalid)?;
            if k.trim() == "output" {
                d.log = match value(v).as_str() {
                    "" | "text" => false,
                    "log" => true,
                    _ => return Err(format!("Invalid output mode at line {}", index + 1)),
                };
            }
            continue;
        }
        if section != "mqtt" {
            continue;
        }
        let (k, v) = line.split_once('=').ok_or_else(invalid)?;
        let (k, v) = (k.trim(), value(v));
        if v.is_empty() && k != "protocol" {
            continue;
        }
        match k {
            "host" => d.host = v,
            "port" => {
                d.port = v
                    .parse::<std::num::NonZeroU16>()
                    .map(std::num::NonZeroU16::get)
                    .map_err(|_| invalid())
            }
            "protocol" => d.protocol = v,
            "max_reconnect_times" => d.max_reconnect_times = v.parse().map_err(|_| invalid()),
            "username" => d.username = Some(v),
            "password" => d.password = Some(v),
            _ => {}
        }
    }
    Ok(d)
}

fn valid_host(host: &str) -> bool {
    // Credentials in a URL can otherwise surface in transport errors.
    !host.trim().is_empty() && !host.contains(['@', '/', '\r', '\n'])
}

/// Fills options the user did not pass from the config file.
pub fn apply(common: &mut Common) -> Result<(), String> {
    let d = read()?;
    crate::log::configure(d.log, common.debug);
    // Explicit credentials travel with the requested connection. Never
    // fill in a password from a different broker or another username.
    let inherit = common.load_options.is_none()
        && common.hostname.as_ref().is_none_or(|host| *host == d.host)
        && common
            .protocol
            .as_ref()
            .is_none_or(|protocol| *protocol == d.protocol)
        && common.port.is_none_or(|port| d.port.as_ref() == Ok(&port))
        && common
            .username
            .as_ref()
            .is_none_or(|user| Some(user) == d.username.as_ref());
    if !valid_host(common.hostname.get_or_insert(d.host)) {
        return Err(
            "Expected a broker hostname or IP address. Pass credentials with -u and -P.".into(),
        );
    }
    // An invalid unused default must not override an explicit flag. It also
    // cannot establish a match for inheriting the profile's credentials.
    if common.port.is_none() {
        common.port = Some(d.port?);
    }
    common.protocol.get_or_insert(d.protocol);
    if common.maximum_reconnect_times.is_none() {
        common.maximum_reconnect_times = Some(f64::from(d.max_reconnect_times?));
    }
    if inherit {
        common.username = common.username.take().or(d.username);
        common.password = common.password.take().or(d.password);
    }
    Ok(())
}

fn prompt(label: &str, default: &str) -> io::Result<String> {
    let mut out = io::stderr().lock();
    if default.is_empty() {
        write!(out, "{label}: ")?;
    } else {
        write!(out, "{label} [{default}]: ")?;
    }
    out.flush()?;
    let mut input = String::new();
    if io::stdin().read_line(&mut input)? == 0 {
        return Err(io::Error::new(
            io::ErrorKind::UnexpectedEof,
            "Input closed before setup completed",
        ));
    }
    let input = input.trim_end_matches(['\r', '\n']);
    Ok(if input.is_empty() { default } else { input }.to_owned())
}

fn setup() -> io::Result<()> {
    let path = std::env::home_dir()
        .ok_or_else(|| io::Error::other("Cannot locate home directory"))?
        .join(".mqttx-cli/config");
    let output = match prompt("Output mode (text/log)", "text")?.as_str() {
        "text" | "1" => "text",
        "log" | "2" => "log",
        _ => return Err(io::Error::other("Expected text or log")),
    };
    let (protocol, port) = match prompt("Protocol (mqtt/mqtts)", "mqtt")?.as_str() {
        "mqtt" | "1" => ("mqtt", "1883"),
        "mqtts" | "2" => ("mqtts", "8883"),
        _ => return Err(io::Error::other("Expected mqtt or mqtts")),
    };
    let host = prompt("Broker host", "localhost")?;
    if !valid_host(&host) {
        return Err(io::Error::other("Invalid broker host"));
    }
    let port = prompt("Port", port)?
        .parse::<std::num::NonZeroU16>()
        .map_err(|_| io::Error::other("Port must be between 1 and 65535"))?;
    let max = prompt("Maximum reconnect attempts", "10")?
        .parse::<u32>()
        .map_err(|_| io::Error::other("Expected a non-negative reconnect count"))?;
    let username = prompt("Username (optional)", "")?;
    let password = if io::stdin().is_terminal() {
        rpassword::prompt_password("Password (optional, stored in plaintext): ")?
    } else {
        prompt("Password (optional, stored in plaintext)", "")?
    };
    // JSON string literals also preserve INI comments, whitespace and escapes.
    let quoted = |s: &str| serde_json::Value::String(s.to_owned()).to_string();
    let mut text = format!(
        "[default]\noutput = {output}\n\n[mqtt]\nhost = {}\nport = {port}\nprotocol = {protocol}\nmax_reconnect_times = {max}\n",
        quoted(&host)
    );
    for (key, val) in [("username", username), ("password", password)] {
        if !val.is_empty() {
            text.push_str(&format!("{key} = {}\n", quoted(&val)));
        }
    }
    std::fs::create_dir_all(path.parent().unwrap())?;
    crate::options::write_private(&path, &text)?;
    crate::log::line(format_args!(
        "Configuration file created/updated at {}",
        path.display()
    ))
}

pub fn init() -> i32 {
    match setup() {
        Ok(()) => 0,
        Err(e) => {
            crate::commands::exit_err(&format!("Unable to initialize ~/.mqttx-cli/config: {e}"))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ini_comments_and_secrets() {
        assert_eq!(value("mqtts ; TLS"), "mqtts");
        assert_eq!(value("mqtts # TLS"), "mqtts");
        assert_eq!(value(r#""a;#b" ; comment"#), "a;#b");
        assert_eq!(value(r"a\;b\#c"), "a;b#c");
    }

    #[test]
    fn commented_headers_and_invalid_config_do_not_downgrade_tls() {
        let defaults = parse("\u{feff}[mqtt] ; transport\nprotocol = mqtts # secure").unwrap();
        assert_eq!(defaults.protocol, "mqtts");
        for text in [
            "[mqtt\nprotocol = mqtts",
            "[mqtt]\nprotocol mqtts",
            "[mqtt]oops\nprotocol = mqtts",
        ] {
            assert!(parse(text).is_err());
        }
        assert_eq!(
            parse("[mqtt]\npassword secret").err().unwrap(),
            "Invalid ~/.mqttx-cli/config at line 2"
        );
    }
}
