// Reads ~/.mqttx-cli/config (ini), the same file the Node edition uses for defaults.
use crate::cli::Common;

pub struct Defaults {
    pub host: String,
    pub port: u16,
    pub protocol: String,
    pub max_reconnect_times: u32,
    pub username: Option<String>,
    pub password: Option<String>,
}

pub fn load() -> &'static Defaults {
    static DEFAULTS: std::sync::LazyLock<Defaults> = std::sync::LazyLock::new(read);
    &DEFAULTS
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

fn read() -> Defaults {
    let mut d = Defaults {
        host: "localhost".into(),
        port: 1883,
        protocol: "mqtt".into(),
        max_reconnect_times: 10,
        username: None,
        password: None,
    };
    let Some(home) = std::env::var_os("HOME") else {
        return d;
    };
    let Ok(text) = std::fs::read_to_string(std::path::Path::new(&home).join(".mqttx-cli/config"))
    else {
        return d;
    };
    let mut section = String::new();
    for line in text.lines().map(str::trim) {
        if line.starts_with('[') && line.ends_with(']') {
            section = line[1..line.len() - 1].trim().to_string();
            continue;
        }
        let Some((k, v)) = line.split_once('=') else {
            continue;
        };
        let (k, v) = (k.trim(), value(v));
        if section != "mqtt" || (v.is_empty() && k != "protocol") {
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
    d
}

/// Fills options the user did not pass from the config file.
pub fn apply(common: &mut Common) {
    let d = load();
    common.hostname.get_or_insert_with(|| d.host.clone());
    common.port.get_or_insert(d.port);
    common.protocol.get_or_insert_with(|| d.protocol.clone());
    common
        .maximum_reconnect_times
        .get_or_insert(f64::from(d.max_reconnect_times));
    if common.username.is_none() {
        common.username.clone_from(&d.username);
    }
    if common.password.is_none() {
        common.password.clone_from(&d.password);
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
}
