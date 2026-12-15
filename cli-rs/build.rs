// Embed the release version and a compact copy of the Node command metadata.
use std::{env, fs, path::Path};

fn read_json(path: &str) -> serde_json::Value {
    println!("cargo:rerun-if-changed={path}");
    serde_json::from_slice(&fs::read(path).unwrap()).unwrap()
}

fn main() {
    let package = read_json("../cli/package.json");
    println!(
        "cargo:rustc-env=MQTTX_CLI_VERSION={}",
        package["version"].as_str().unwrap()
    );
    let spec = read_json("node-spec.json");
    let out = env::var("OUT_DIR").unwrap();
    fs::write(Path::new(&out).join("node-spec.json"), spec.to_string()).unwrap();
}
