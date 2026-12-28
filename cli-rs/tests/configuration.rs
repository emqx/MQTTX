//! Exercise the real CLI with isolated profile and working directories.
use std::fs;
use std::io::Write;
use std::path::Path;
use std::process::{Command, Output, Stdio};

fn run(home: &Path, args: &[&str], stdin: &str) -> Output {
    let mut child = Command::new(env!("CARGO_BIN_EXE_mqttx"))
        .args(args)
        .current_dir(home)
        .env("HOME", home)
        .env("USERPROFILE", home)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(stdin.as_bytes())
        .unwrap();
    child.wait_with_output().unwrap()
}

fn no_secret(out: &Output) {
    for pipe in [&out.stdout, &out.stderr] {
        assert!(!String::from_utf8_lossy(pipe).contains("sentinel"));
    }
}

#[test]
fn init_validates_before_replacing_the_shared_profile() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join(".mqttx-cli/config");
    let out = run(
        dir.path(),
        &["init"],
        "log\nmqtts\nbroker\n\n0\nuser\nsentinel#;\\test\n",
    );
    assert!(out.status.success());
    no_secret(&out);
    let text = fs::read_to_string(&file).unwrap();
    assert!(text.contains("output = log"));
    assert!(text.contains("protocol = mqtts"));
    assert!(text.contains("port = 8883"));
    assert!(text.contains("max_reconnect_times = 0"));
    assert!(text.contains(r#"password = "sentinel#;\\test""#));
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(fs::metadata(&file).unwrap().permissions().mode() & 0o077, 0);
    }
    for answers in [
        "",
        "\n\nhost\n0\n",
        "\n\nhost\n65536\n",
        "\n\nhost\n1883\ninvalid\n",
    ] {
        let out = run(dir.path(), &["init"], answers);
        assert_eq!(out.status.code(), Some(1));
        assert_eq!(fs::read_to_string(&file).unwrap(), text);
        no_secret(&out);
    }
    for args in [
        &["--version"][..],
        &["pub", "--help", "-lo"],
        &["init", "--help"],
    ] {
        let out = run(dir.path(), args, "");
        assert!(out.status.success());
        assert!(out.stderr.is_empty());
        no_secret(&out);
        if args[0] == "--version" {
            assert_eq!(
                String::from_utf8(out.stdout).unwrap().trim(),
                env!("CARGO_PKG_VERSION")
            );
        }
    }
}

#[test]
fn rejects_broker_urls_without_disclosing_embedded_credentials() {
    let home = tempfile::tempdir().unwrap();
    let host = "mqtt://user:sentinel@localhost";
    let options = home.path().join("options.json");
    fs::write(
        &options,
        format!(r#"{{"pub":{{"hostname":"{host}","topic":"demo"}}}}"#),
    )
    .unwrap();
    for flags in [
        &["pub", "-h", host, "-t", "demo"][..],
        &["pub", "-lo", "options.json"],
    ] {
        let out = run(home.path(), flags, "");
        assert_eq!(out.status.code(), Some(1));
        no_secret(&out);
        assert!(String::from_utf8_lossy(&out.stderr).contains("hostname"));
    }
}

#[test]
fn empty_input_still_saves_validated_publish_options_offline() {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("empty"), "").unwrap();
    for (topic, flags) in [
        ("lines", &["-lm"][..]),
        ("batch", &["-b", "--file-read", "empty"][..]),
    ] {
        let mut args = vec![
            "pub",
            "-t",
            topic,
            "-h",
            "127.0.0.1",
            "-p",
            "1",
            "-rp",
            "0",
            "-so",
            "options.json",
        ];
        args.extend(flags);
        let output = run(dir.path(), &args, "");
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        let content = fs::read(dir.path().join("options.json")).unwrap();
        let doc: serde_json::Value = serde_json::from_slice(&content).unwrap();
        assert_eq!(doc["pub"]["topic"], topic);
        args.extend(["-l", "mqtts", "--cert", "missing.pem"]);
        assert_eq!(run(dir.path(), &args, "").status.code(), Some(1));
        assert_eq!(fs::read(dir.path().join("options.json")).unwrap(), content);
    }
}

#[test]
fn init_write_failure_is_an_error() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(".mqttx-cli");
    fs::write(&path, "unchanged").unwrap();
    let out = run(dir.path(), &["init"], "\n\n\n\n\n\nsentinel\n");
    assert_eq!(out.status.code(), Some(1));
    assert_eq!(fs::read_to_string(path).unwrap(), "unchanged");
    assert!(String::from_utf8_lossy(&out.stderr).contains("Unable to initialize"));
    no_secret(&out);
}

#[test]
fn invalid_subscription_filters_leave_saved_options_untouched() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("saved.json");
    let original = r#"{"sub":{"topic":["plant/#"]},"benchSub":{"topic":["plant/%i/#"]}}"#;
    fs::write(&path, original).unwrap();
    for command in [
        &["sub", "-t", "plant/+/ok", "plant/#/bad"][..],
        &["sub", "-t", "$share//plant/#"],
        &["bench", "sub", "-c", "2", "-t", "plant/%i/#/bad"],
        &["bench", "sub", "-c", "2", "-I", "bad+", "-t", "plant/%c"],
    ] {
        let mut args = command.to_vec();
        args.extend([
            "-h",
            "127.0.0.1",
            "-p",
            "1",
            "-rp",
            "0",
            "-so",
            "saved.json",
        ]);
        let out = run(dir.path(), &args, "");
        assert_eq!(out.status.code(), Some(1), "{command:?}");
        assert_eq!(fs::read_to_string(&path).unwrap(), original, "{command:?}");
        assert!(
            String::from_utf8_lossy(&out.stderr).contains("Invalid topic"),
            "{out:?}"
        );
    }
}

#[test]
fn unsupported_options_identify_the_field_without_echoing_its_value() {
    let dir = tempfile::tempdir().unwrap();
    for (name, content, field) in [
        (
            "pub.json",
            r#"{"pub":{"authenticationMethod":"sentinel"}}"#,
            "authenticationMethod",
        ),
        (
            "pub.yaml",
            "pub:\n  \"unknown\\nflag\": sentinel\n",
            r"unknown\nflag",
        ),
    ] {
        fs::write(dir.path().join(name), content).unwrap();
        let out = run(dir.path(), &["pub", "-lo", name], "");
        assert_eq!(out.status.code(), Some(1));
        no_secret(&out);
        let error = String::from_utf8_lossy(&out.stderr);
        assert!(
            error.contains(&format!("Unsupported field \"{field}\" in pub options")),
            "{error}"
        );
    }
}

#[test]
fn malformed_or_invalid_options_are_never_echoed_or_rewritten() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("mqttx-cli-options.json");
    for invalid in [
        r#"{"pub":{"password":"sentinel",}}"#,
        r#"{"pub":{"topic":"test","qos":"sentinel"}}"#,
        r#"{"pub":{"password":"sentinel"}}"#,
        r#"{"pub":{"password":"sentinel","topic":"bad/#"}}"#,
        r#"{"pub":{"password":"sentinel","topic":"test","otherFlag":true}}"#,
        r#"{"sub":{"password":"sentinel"}}"#,
    ] {
        fs::write(&file, invalid).unwrap();
        let out = run(dir.path(), &["pub", "-lo", "-so"], "");
        assert_eq!(out.status.code(), Some(1));
        no_secret(&out);
        assert_eq!(fs::read_to_string(&file).unwrap(), invalid);
    }
    let out = run(dir.path(), &["pub", "-so", "-P", "sentinel"], "");
    assert_eq!(out.status.code(), Some(1));
    no_secret(&out);
    assert_eq!(
        fs::read_to_string(file).unwrap(),
        r#"{"sub":{"password":"sentinel"}}"#
    );
    fs::write(dir.path().join("bad.yaml"), "pub:\n  password: [sentinel\n").unwrap();
    let out = run(
        dir.path(),
        &["pub", "--load-options=bad.yaml", "--save-options"],
        "",
    );
    assert_eq!(out.status.code(), Some(1));
    no_secret(&out);
}
