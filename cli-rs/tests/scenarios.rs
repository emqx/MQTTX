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
fn config_round_trips_params_and_can_switch_from_file_to_builtin() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    fs::write(
        home.join("options.yaml"),
        "simulate:\n  file: unused.js\n  params:\n    min: 22\n    max: 22\n",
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

#[test]
fn state_and_randomness_are_device_local_even_when_count_changes() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    fs::write(home.join("room.js"),r#"
      // Old scripts used module.exports here.
      export const defaults = { min: 20, max: 30 }
      export const shared = { building: { name: "A" } }
      export function generator(faker, { clientId, params, state, now, seq, shared, password }) {
        if (!Object.isFrozen(shared.building) || !Object.isFrozen(params) || password) throw Error("invalid context")
        state.n = (state.n || 0) + 1
        if (seq === 2) return null
        return [
          { topic: clientId + '/temperature', message: { temp: faker.number.int(params), n: state.n, now, uuid: faker.string.uuid(), recent: faker.date.recent() } },
          { message: new Uint8Array([0, 255, seq]), qos: 1, retain: true }
        ]
      }
    "#).unwrap();
    let preview = |count: &str, id: &str, seed: &str| {
        json_output(
            home,
            &[
                "simulate",
                "-f",
                "room.js",
                "--params",
                r#"{"min":28}"#,
                "--seed",
                seed,
                "--start-time",
                "0",
                "-c",
                count,
                "-I",
                id,
                "--preview",
                "3",
                "--json",
                "-P",
                "sentinel",
            ],
        )
    };
    let many = preview("2", "d-%i", "101");
    let one = preview("1", "d-2", "101");
    assert_eq!(many.as_array().unwrap().len(), 8);
    for i in 0..4 {
        assert_eq!(one[i]["message"], many[i + 4]["message"]);
        assert_eq!(one[i]["topic"], many[i + 4]["topic"]);
    }
    assert_eq!(one[0]["message"]["n"], 1);
    assert_eq!(one[2]["message"]["n"], 3);
    assert_eq!(one[2]["message"]["now"], 2000);
    assert_eq!(one[3]["encoding"], "base64");
    assert_eq!(one[3]["message"], "AP8D");
    assert_ne!(many[0]["message"]["uuid"], one[0]["message"]["uuid"]);
    assert_ne!(
        one[0]["message"]["uuid"],
        preview("1", "d-2", "102")[0]["message"]["uuid"]
    );
}

#[test]
fn modules_resolve_from_the_importer_and_use_local_package_exports() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    let pkg = home.join("node_modules/sensor");
    fs::create_dir_all(&pkg).unwrap();
    fs::create_dir(home.join("scenarios")).unwrap();
    fs::write(
        pkg.join("package.json"),
        r#"{"exports":{"import":"./sample.mjs","require":"./sample.cjs"}}"#,
    )
    .unwrap();
    fs::write(pkg.join("sample.mjs"), "export const offset=4").unwrap();
    fs::write(pkg.join("sample.cjs"), "module.exports = 5").unwrap();
    fs::write(home.join("scenarios/raw.bin"), [0, 0xff, 42]).unwrap();
    fs::write(home.join("scenarios/fields.json"), r#"{"value":"reading"}"#).unwrap();
    fs::write(
        home.join("scenarios/common.cjs"),
        r#"
      const fs = require('fs'), path = require('node:path')
      const filename = path.resolve(__dirname, 'raw.bin')
      module.exports = { value: require('sensor'), hex: fs.readFileSync(filename).toString('hex') }
    "#,
    )
    .unwrap();
    fs::write(home.join("scenarios/scenario.mjs"),r#"
      import { offset } from 'sensor'
      import helper from './common.cjs'
      import { readFileSync } from 'node:fs'
      import path from 'path'
      const k = JSON.parse(readFileSync(path.join(import.meta.dirname,'fields.json'),'utf8')).value
      export const name = "factory"
      export const defaults = { gain: 3 }
      export const generator = (faker, o) => ({message:[k, helper.hex, offset+helper.value, o.params.gain]})
    "#).unwrap();
    let result = json_output(
        home,
        &[
            "simulate",
            "-f",
            "scenarios/scenario.mjs",
            "--preview",
            "--json",
        ],
    );
    assert_eq!(result[0]["message"], json!(["reading", "00ff2a", 9, 3]));
}

#[test]
fn buffer_ranges_and_literal_topics_survive_preview() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    fs::write(
        home.join("range.mjs"),
        r#"
      import { Buffer } from 'node:buffer'
      const data = Uint8Array.of(0xa1, 0x32, 0xb2).buffer
      export function generator(f, {topic}) {
        const bytes = Buffer.from(data, 1)
        return [
          {message: Buffer.from(data, 1, 1)},
          {message: bytes.toString('hex', 0, 1), topic},
          {message: bytes.toString('hex', 1, 9), topic:'literal/%c2%b0/%sc/%i/%u'},
          {message: Buffer.from(data, 3, 0)},
          {message: bytes.toString('hex', 2, 1)}
        ]
      }
    "#,
    )
    .unwrap();
    let rows = json_output(
        home,
        &[
            "simulate",
            "-f",
            "range.mjs",
            "-t",
            "%sc/%c/%i/%u",
            "-u",
            "user-%i",
            "-I",
            "room",
            "--preview",
            "--json",
        ],
    );
    assert_eq!(rows[0]["message"], "Mg==");
    assert_eq!(rows[0]["topic"], "range/room/1/user-%i");
    assert_eq!(rows[1]["topic"], rows[0]["topic"]);
    assert_eq!(rows[1]["message"], "32");
    assert_eq!(rows[2]["topic"], "literal/%c2%b0/%sc/%i/%u");
    assert_eq!(rows[2]["message"], "b2");
    assert_eq!(rows[3]["message"], "");
    assert_eq!(rows[4]["message"], "");
}

#[test]
fn shared_data_must_be_immutable_json_at_load_time() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    let file = home.join("site.js");
    for value in [
        "new Map()",
        "new Set()",
        "new Date()",
        "new Uint8Array(1)",
        "NaN",
        "undefined",
        "(() => {const x = {}; x.self = x; return x})()",
        "{get id(){return Math.random()}}",
    ] {
        fs::write(
            &file,
            format!("exports.shared = {{data: [{value}]}}; exports.generator = () => null"),
        )
        .unwrap();
        let result = run(home, &["simulate", "-f", "site.js", "--describe", "--json"]);
        let err = String::from_utf8_lossy(&result.stderr);
        assert_eq!(result.status.code(), Some(1), "{value}: {err}");
        assert!(err.contains("shared"), "{value}: {err}");
        assert!(result.stdout.is_empty());
    }
    fs::write(&file, r#"
      const info = {label: 'HQ'}
      export const shared = {sites: [info, info], legacy: null}
      export function generator(f, {shared}) {
        if (!Object.isFrozen(shared) || !Object.isFrozen(shared.sites) || !Object.isFrozen(shared.sites[0])) throw Error("mutable")
        return {message: shared.sites[1].label}
      }
    "#).unwrap();
    let rows = json_output(home, &["simulate", "-f", "site.js", "--preview", "--json"]);
    assert_eq!(rows[0]["message"], "HQ");
}

#[test]
fn describe_never_calls_generator_and_invalid_samples_are_rejected() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    let file = home.join("test.js");
    fs::write(&file, "exports ['generator'] = () => {throw Error('boom')}").unwrap();
    let info = json_output(home, &["simulate", "-f", "test.js", "--describe", "--json"]);
    assert_eq!(info["name"], "test");
    for (code, expected) in [
        ("() => {throw Error('boom')}", "boom"),
        ("async () => null", "synchronous"),
        (
            "() => [{message:'ok'},{topic:'invalid/+',message:'bad'}]",
            "topic",
        ),
        ("() => ({message:'ok',qos:3})", "qos"),
        ("() => ({message:'x',qos:NaN})", "qos"),
        ("() => ({message:'x',retain:null})", "retain"),
        ("() => ({message:'x',topic:null})", "topic"),
        (
            "() => ({message:'x',properties:{messageExpiryInterval:Infinity}})",
            "messageExpiryInterval",
        ),
        (
            "() => ({message:'x',properties:{contentType:null}})",
            "contentType",
        ),
        ("() => ({message:new ArrayBuffer(4)})", "Uint8Array"),
        (
            "() => ({message:new DataView(new ArrayBuffer(4))})",
            "Uint8Array",
        ),
        (
            "() => ({message:Buffer.from(new ArrayBuffer(3), 1, 3)})",
            "invalid length",
        ),
        ("() => ({topic:'bad'})", "message"),
        ("() => ({message:'x',properties:{unknown:true}})", "unknown"),
        (
            "() => ({message:Buffer.from([255]),properties:{payloadFormatIndicator:true}})",
            "UTF-8",
        ),
        ("() => {while(true) {}}", "interrupted"),
    ] {
        fs::write(&file, format!("module.exports = {{generator: {code}}}")).unwrap();
        let result = run(home, &["simulate", "-f", "test.js", "--preview", "--json"]);
        let err = String::from_utf8_lossy(&result.stderr);
        assert_eq!(result.status.code(), Some(1), "{err}");
        assert!(err.contains(expected), "{code} {err}");
        assert!(result.stdout.is_empty());
    }
}

#[test]
fn preview_checks_every_sample_and_keeps_script_logs_off_stdout() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    fs::write(home.join("sensor.mjs"), r#"
      console.log("sensor ready")
      export const defaults = { limit: 8 }
      export function generator(faker, {seq, now}) {
        if (seq > 1) throw Error("sensor offline")
        return {message: {now, nativeTime: Date.now(), temp: faker.number.float({min:10, max:20, precision:0.5})}}
      }
    "#).unwrap();
    let preview = |steps, mode| {
        run(
            home,
            &[
                "simulate",
                "-f",
                "sensor.mjs",
                "--time-mode",
                mode,
                "--preview",
                steps,
                "--json",
            ],
        )
    };
    let real = preview("1", "real");
    assert!(String::from_utf8_lossy(&real.stderr).contains("sensor ready"));
    let rows: Value = serde_json::from_slice(&real.stdout).unwrap();
    let message = &rows[0]["message"];
    assert!(
        message["now"]
            .as_i64()
            .unwrap()
            .abs_diff(message["nativeTime"].as_i64().unwrap())
            < 5_000
    );
    assert_eq!(message["temp"].as_f64().unwrap() % 0.5, 0.);
    let fixed = json_output(
        home,
        &[
            "simulate",
            "-f",
            "sensor.mjs",
            "--start-time",
            "0",
            "--preview",
            "--json",
        ],
    );
    assert_eq!(fixed[0]["message"]["now"], 0);
    assert_ne!(fixed[0]["message"]["nativeTime"], 0);
    let result = preview("2", "fixed");
    assert_eq!(result.status.code(), Some(1));
    assert!(result.stdout.is_empty());
    let error = String::from_utf8_lossy(&result.stderr);
    assert!(
        error.contains("sample 2") && error.contains("sensor offline"),
        "{error}"
    );
}
