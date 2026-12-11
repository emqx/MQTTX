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

fn read() -> Defaults {
    let mut d = Defaults {
        host: "localhost".into(),
        port: 1883,
        protocol: "mqtt".into(),
        max_reconnect_times: 10,
        username: None,
        password: None,
    };
    let Some(home) = std::env::var_os("HOME") else { return d };
    let Ok(text) = std::fs::read_to_string(std::path::Path::new(&home).join(".mqttx-cli/config")) else {
        return d;
    };
    let mut section = String::new();
    for line in text.lines().map(str::trim) {
        if line.starts_with('[') && line.ends_with(']') {
            section = line[1..line.len() - 1].trim().to_string();
            continue;
        }
        let Some((k, v)) = line.split_once('=') else { continue };
        let (k, v) = (k.trim(), v.trim().trim_matches('"').to_string());
        if section != "mqtt" || v.is_empty() {
            continue;
        }
        match k {
            "host" => d.host = v,
            "port" => d.port = v.parse().unwrap_or(d.port),
            "protocol" => d.protocol = v,
            "max_reconnect_times" => d.max_reconnect_times = v.parse().unwrap_or(d.max_reconnect_times),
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
    common.maximum_reconnect_times.get_or_insert(f64::from(d.max_reconnect_times));
    if common.username.is_none() {
        common.username.clone_from(&d.username);
    }
    if common.password.is_none() {
        common.password.clone_from(&d.password);
    }
}
