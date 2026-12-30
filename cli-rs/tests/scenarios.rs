//! Exercise the standalone executable with no Node installation on PATH.
use serde_json::{json, Value};
use std::{
    fs,
    path::Path,
    process::{Command, Output},
};

fn run(home: &Path, args: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_mqttx"))
        .current_dir(home)
        .args(args)
        .env("HOME", home)
        .env("USERPROFILE", home)
        .env("PATH", "")
        .output()
        .unwrap()
}

fn json_output(home: &Path, args: &[&str]) -> Value {
    let result = run(home, args);
    assert!(
        result.status.success(),
        "{args:?}: {}",
        String::from_utf8_lossy(&result.stderr)
    );
    serde_json::from_slice(&result.stdout).unwrap()
}

#[test]
fn catalog_and_native_scenarios_are_reproducible() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    let items = json_output(home, &["ls", "-sc", "--json"]);
    assert_eq!(items.as_array().unwrap().len(), 4);
    for entry in items.as_array().unwrap() {
        let name = entry["name"].as_str().unwrap();
        assert_eq!(
            &json_output(home, &["simulate", "-sc", name, "--describe", "--json"]),
            entry
        );
        let args = [
            "simulate",
            "-sc",
            name,
            "--seed",
            "42",
            "-I",
            "x",
            "--start-time",
            "2026-01-01T00:00:00Z",
            "--preview",
            "3",
            "--json",
            "-im",
            "1.5",
        ];
        let result = json_output(home, &args);
        assert_eq!(result, json_output(home, &args));
        assert_eq!(result.as_array().unwrap().len(), 3);
        assert_eq!(result[2]["now"], 1767225600003_i64);
        assert_eq!(result[1]["topic"], format!("mqttx/simulate/{name}/x"));
        let field = match name {
            "weather" => "station_id",
            "smart_home" => "home_id",
            "tesla" => "car_id",
            "IEM" => "factory_id",
            _ => panic!("unexpected scenario"),
        };
        assert!(result[0]["message"][field].is_string());
        assert_eq!(result[0]["message"][field], result[2]["message"][field]);
    }
}

#[test]
fn config_round_trips_params_for_a_builtin() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    fs::write(
        home.join("options.yaml"),
        "simulate:\n  params:\n    min: 22\n    max: 22\n",
    )
    .unwrap();
    let output = json_output(
        home,
        &[
            "simulate",
            "-lo",
            "options.yaml",
            "-sc",
            "weather",
            "--preview",
            "--json",
            "-so",
            "saved.json",
        ],
    );
    assert_eq!(output[0]["message"]["current"]["temp_c"], json!(22.0));
    let saved: Value = serde_json::from_slice(&fs::read(home.join("saved.json")).unwrap()).unwrap();
    assert_eq!(saved["simulate"]["params"], json!({"min":22,"max":22}));
    assert_eq!(saved["simulate"]["count"], 1);
    for key in ["json", "preview", "file", "describe"] {
        assert!(saved["simulate"].get(key).is_none());
    }
    let output = json_output(
        home,
        &[
            "simulate",
            "-lo",
            "saved.json",
            "--params",
            r#"{"min":31,"max":31}"#,
            "--preview",
            "--json",
        ],
    );
    assert_eq!(output[0]["message"]["current"]["temp_c"], json!(31.0));
}
