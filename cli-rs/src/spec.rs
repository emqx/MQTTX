// The Rust edition's option spec in node-spec.json's shape, plus the parity test against it.
use crate::cli::Cli;
use clap::CommandFactory;
use serde_json::{json, Map, Value};

#[cfg(test)]
/// Rust flags whose default comes from ~/.mqttx-cli/config or is random in both editions.
const RUNTIME_DEFAULTS: [&str; 6] = ["--hostname", "--port", "--protocol", "--maximum-reconnect-times", "--client-id", "--username"];

pub fn node() -> &'static Value {
    static NODE: std::sync::OnceLock<Value> = std::sync::OnceLock::new();
    NODE.get_or_init(|| serde_json::from_str(include_str!(concat!(env!("OUT_DIR"), "/node-spec.json"))).unwrap())
}

pub fn options(path: &str) -> &'static [Value] {
    node()[path].as_array().map(Vec::as_slice).unwrap_or_default()
}

fn multi_short(path: &str, long: &str) -> Option<&'static str> {
    options(path).iter().find(|opt| opt["long"] == long)?.get("short")?.as_str().filter(|s| s.len() > 2)
}

fn walk(cmd: &clap::Command, path: &str, out: &mut Map<String, Value>) {
    if !path.is_empty() && cmd.get_subcommands().next().is_none() {
        let opts: Vec<Value> = cmd
            .get_arguments()
            .filter(|a| !matches!(a.get_id().as_str(), "help" | "version"))
            .map(|a| {
                let long = a.get_long().map(|l| format!("--{l}"));
                let short = a.get_short().map(|s| format!("-{s}")).or_else(|| {
                    long.as_deref().and_then(|l| multi_short(path, l)).map(str::to_string)
                });
                let default = a.get_default_values().first().map(|v| v.to_string_lossy().into_owned());
                json!({
                    "long": long,
                    "short": short,
                    "value_name": a.get_action().takes_values().then(|| a.get_value_names()).flatten().and_then(|v| v.first()).map(|v| v.to_string()),
                    "description": a.get_help().map(|h| h.to_string()),
                    "default": default,
                })
            })
            .collect();
        out.insert(path.to_string(), Value::Array(opts));
    }
    for sub in cmd.get_subcommands().filter(|s| !s.is_hide_set()) {
        let p = [path, sub.get_name()].iter().filter(|s| !s.is_empty()).cloned().collect::<Vec<_>>().join(" ");
        walk(sub, &p, out);
    }
}

pub fn rust() -> Value {
    let mut out = Map::new();
    walk(&Cli::command(), "", &mut out);
    Value::Object(out)
}

#[cfg(test)]
/// Differences between this edition and node-spec.json. Empty means aligned.
pub fn parity(node: &Value) -> (Vec<String>, Vec<String>) {
    let mut errors = vec![];
    let mut node_only = vec![];
    let rust = rust();
    for (path, opts) in rust.as_object().unwrap() {
        let Some(node_opts) = node[path].as_array() else {
            errors.push(format!("{path}: command does not exist in the Node edition"));
            continue;
        };
        let find = |long: &str| node_opts.iter().find(|o| o["long"] == long);
        for o in opts.as_array().unwrap() {
            let long = o["long"].as_str().unwrap();
            let Some(n) = find(long) else {
                errors.push(format!("{path} {long}: not a Node edition flag"));
                continue;
            };
            if o["short"] != n["short"] {
                errors.push(format!("{path} {long}: short flag {} vs Node {}", o["short"], n["short"]));
            }
            if o["description"] != n["description"] {
                errors.push(format!("{path} {long}: help text differs:\n  Rust: {}\n  node:   {}", o["description"], n["description"]));
            }
            let node_flags = n["flags"].as_str().unwrap_or_default();
            if let Some(v) = o["value_name"].as_str() {
                if !node_flags.contains(&format!("<{v}")) && !node_flags.contains(&format!("[{v}")) {
                    errors.push(format!("{path} {long}: value name <{v}> vs Node `{node_flags}`"));
                }
            }
            let node_default = match &n["default"] {
                Value::Null => None,
                Value::String(s) => Some(s.clone()),
                v => Some(v.to_string()),
            };
            let rust_default = o["default"].as_str().map(str::to_string);
            let bool_flag = node_default.as_deref() == Some("false") || node_default.as_deref() == Some("true");
            if !RUNTIME_DEFAULTS.contains(&long) && !bool_flag && rust_default != node_default {
                errors.push(format!("{path} {long}: default {rust_default:?} vs Node {node_default:?}"));
            }
        }
        for n in node_opts {
            let long = n["long"].as_str().unwrap_or_default();
            if !opts.as_array().unwrap().iter().any(|o| o["long"] == long) {
                node_only.push(format!("{path} {long}"));
            }
        }
    }
    (errors, node_only)
}

#[cfg(test)]
mod tests {
    #[test]
    fn flags_match_node_edition() {
        let node: serde_json::Value = serde_json::from_str(include_str!("../node-spec.json")).unwrap();
        let (errors, node_only) = super::parity(&node);
        println!("Node-only flags ({}):\n  {}", node_only.len(), node_only.join("\n  "));
        assert!(errors.is_empty(), "{} parity errors:\n{}", errors.len(), errors.join("\n"));
    }
}
