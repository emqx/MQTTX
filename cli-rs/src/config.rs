// Reads ~/.mqttx-cli/config (ini), the same file the Node edition uses for defaults.
use crate::cli::Common;

struct Defaults {
    host: String,
    port: u16,
    protocol: String,
    max_reconnect_times: u32,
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
        host: "localhost".into(),
        port: 1883,
        protocol: "mqtt".into(),
        max_reconnect_times: 10,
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
            "port" => d.port = v.parse().unwrap_or(d.port),
            "protocol" => d.protocol = v,
            "max_reconnect_times" => {
                d.max_reconnect_times = v.parse().unwrap_or(d.max_reconnect_times)
            }
            "username" => d.username = Some(v),
            "password" => d.password = Some(v),
            _ => {}
        }
    }
    Ok(d)
}

/// Fills options the user did not pass from the config file.
pub fn apply(common: &mut Common) -> Result<(), String> {
    let d = read()?;
    common.hostname.get_or_insert(d.host);
    common.port.get_or_insert(d.port);
    common.protocol.get_or_insert(d.protocol);
    common
        .maximum_reconnect_times
        .get_or_insert(f64::from(d.max_reconnect_times));
    common.username = common.username.take().or(d.username);
    common.password = common.password.take().or(d.password);
    Ok(())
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
