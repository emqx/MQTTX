// Generates tables from node-spec.json (dumped from the Node edition's Commander tree):
// - MULTI_SHORT: Node's multi-letter short flags (e.g. -Wt) mapped to their long names, because clap
//   only supports one-letter short flags.
// - NODE_FLAGS: every (command, flag) pair the Node edition accepts, used to tell users that a flag
//   exists but is only available in the Node edition.
use std::{env, fs, path::Path};

fn main() {
    println!("cargo:rerun-if-changed=node-spec.json");
    let spec: serde_json::Value = serde_json::from_str(&fs::read_to_string("node-spec.json").unwrap()).unwrap();
    let mut multi = std::collections::BTreeMap::new();
    let mut flags = Vec::new();
    for (cmd, opts) in spec.as_object().unwrap() {
        for o in opts.as_array().unwrap() {
            let long = o["long"].as_str();
            if let (Some(s), Some(l)) = (o["short"].as_str(), long) {
                if s.len() > 2 {
                    multi.insert((cmd.clone(), s.to_string()), l.to_string());
                }
                flags.push((cmd.clone(), s.to_string()));
            }
            if let Some(l) = long {
                flags.push((cmd.clone(), l.to_string()));
            }
        }
    }
    let mut out = String::from("pub static MULTI_SHORT: &[(&str, &str, &str)] = &[\n");
    for ((cmd, s), l) in &multi {
        out += &format!("    ({cmd:?}, {s:?}, {l:?}),\n");
    }
    out += "];\npub static NODE_FLAGS: &[(&str, &str)] = &[\n";
    for (cmd, f) in &flags {
        out += &format!("    ({cmd:?}, {f:?}),\n");
    }
    out += "];\n";
    fs::write(Path::new(&env::var("OUT_DIR").unwrap()).join("node_spec.rs"), out).unwrap();
}

