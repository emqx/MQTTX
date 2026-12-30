//! Node-compatible command sections. Parse twice only when loading a file:
//! first identify explicit CLI fields, then validate the combined command
//! through the same clap definition used for interactive input.
use crate::cli::{Cli, Common};
use clap::{parser::ValueSource, Arg, ArgAction, ArgMatches, Command, CommandFactory};
use serde_json::{json, Map, Value};
use std::{any::TypeId, fs, io, path::Path, sync::OnceLock};

type Fields = Map<String, Value>;

fn yaml(file: &Path) -> bool {
    matches!(
        file.extension().and_then(|s| s.to_str()),
        Some("yaml" | "yml")
    )
}

fn read(file: &Path) -> Result<Fields, String> {
    let text = fs::read_to_string(file)
        .map_err(|e| format!("Cannot read options file {}: {e}", file.display()))?;
    let text = text.trim_start_matches('\u{feff}');
    // Never forward a parser's input excerpt. It can include broker credentials.
    if yaml(file) {
        yaml_serde::from_str(text).map_err(|_| "Invalid YAML options file".into())
    } else {
        serde_json::from_str(text).map_err(|_| "Invalid JSON options file".into())
    }
}

fn field_name(arg: &Arg) -> String {
    // Commander removes "no-" for negated options, and preserves underscores.
    let long = arg.get_long().unwrap();
    let mut words = long.strip_prefix("no-").unwrap_or(long).split('-');
    let mut key = words.next().unwrap().to_owned();
    for word in words {
        let mut letters = word.chars();
        if let Some(first) = letters.next() {
            key.push(first.to_ascii_uppercase());
            key.push_str(letters.as_str());
        }
    }
    key
}

fn section<'a>(
    cmd: &'a Command,
    matches: &'a ArgMatches,
) -> Option<(&'static str, &'a Command, &'a ArgMatches)> {
    let (first, sub) = matches.subcommand()?;
    let cmd = cmd.find_subcommand(first)?;
    let (leaf, cmd, sub) = if first == "bench" {
        let (leaf, inner) = sub.subcommand()?;
        (leaf, cmd.find_subcommand(leaf)?, inner)
    } else {
        (first, cmd, sub)
    };
    let key = match (first, leaf) {
        ("bench", "conn") => "benchConn",
        ("bench", "pub") => "benchPub",
        ("bench", "sub") => "benchSub",
        ("simulate", _) => "simulate",
        ("conn", _) => "conn",
        ("pub", _) => "pub",
        ("sub", _) => "sub",
        _ => return None,
    };
    Some((key, cmd, sub))
}

fn relaxed(cmd: Command) -> Command {
    cmd.mut_args(|a| a.required(false).requires(clap::builder::Resettable::Reset))
        .mut_subcommands(relaxed)
}

fn values(value: &Value) -> &[Value] {
    value
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or(std::slice::from_ref(value))
}

fn tokens(arg: &Arg, value: &Value, args: &mut Vec<String>) -> Result<(), String> {
    let long = arg.get_long().unwrap();
    let invalid = || format!("Invalid value for --{long} in options file");
    if matches!(arg.get_action(), ArgAction::SetTrue | ArgAction::SetFalse) {
        if value.as_bool().ok_or_else(invalid)? == matches!(arg.get_action(), ArgAction::SetTrue) {
            args.push(format!("--{long}"));
        }
        return Ok(());
    }
    if long == "params" {
        if !value.is_object() {
            return Err(invalid());
        }
        args.push(format!("--params={value}"));
        return Ok(());
    }
    if long.ends_with("user-properties") {
        for (key, entries) in value.as_object().ok_or_else(invalid)? {
            for entry in values(entries) {
                let s = entry.as_str().ok_or_else(invalid)?;
                if key.is_empty() || key.contains(": ") || s.is_empty() {
                    return Err(invalid());
                }
                args.push(format!("--{long}={key}: {s}"));
            }
        }
        return Ok(());
    }
    if matches!(long, "no_local" | "retain-as-published") && value == true {
        args.push(format!("--{long}"));
        return Ok(());
    }
    if value
        .as_array()
        .is_some_and(|items| items.is_empty() || !matches!(arg.get_action(), ArgAction::Append))
    {
        return Err(invalid());
    }
    for item in values(value) {
        let s = match (long, item) {
            ("mqtt-version", _) if item == 4 || item == "4" => "3.1.1".to_owned(),
            ("mqtt-version", _) if item == 3 || item == "3" => "3.1".to_owned(),
            ("split", Value::Bool(true)) => "\n".to_owned(),
            ("delimiter" | "no_local" | "retain-as-published", Value::Bool(b)) => b.to_string(),
            (_, Value::String(v)) => v.clone(),
            (_, Value::Number(v)) if long == "mqtt-version" || numeric(arg) => v.to_string(),
            _ => return Err(invalid()),
        };
        // Keep loaded values opaque, including strings resembling CLI options.
        args.push(format!("--{long}={s}"));
    }
    Ok(())
}

fn defaults(
    name: &str,
    cmd: &Command,
    cli: &ArgMatches,
    path: &Path,
) -> Result<Vec<String>, String> {
    let doc = read(path)?;
    let data = doc
        .get(name)
        .and_then(Value::as_object)
        .filter(|o| !o.is_empty())
        .ok_or_else(|| format!("No configuration for {name} found in {}", path.display()))?;
    let changed = |key: &str| {
        cli.get_raw(key)
            .and_then(|mut it| it.next())
            .is_some_and(|raw| match data.get(key) {
                Some(Value::String(s)) => raw != s.as_str(),
                Some(Value::Number(n)) => raw != n.to_string().as_str(),
                _ => true,
            })
    };
    let same_broker = ["hostname", "port", "protocol"]
        .into_iter()
        .all(|key| data.get(key).is_some_and(|v| !v.is_null()) && !changed(key));
    let same_account = same_broker && !changed("username");
    let mut args = Vec::new();
    for (key, value) in data {
        if value.is_null()
            || (!same_account && matches!(key.as_str(), "username" | "password"))
            || (!same_broker && matches!(key.as_str(), "insecure" | "ca" | "cert" | "key"))
        {
            continue;
        }
        let field = cmd
            .get_arguments()
            .find(|arg| arg.get_long().is_some() && field_name(arg) == *key);
        let Some(arg) = field else {
            // Node writes its default WebSocket path even on TCP connections.
            if (key == "path" && value == "/mqtt") || (key == "dup" && value == false) {
                continue;
            }
            return Err(format!("Unsupported field {key:?} in {name} options"));
        };
        if matches!(
            key.as_str(),
            "saveOptions" | "loadOptions" | "help" | "version"
        ) {
            return Err(format!("Invalid field in {name} options"));
        }
        if name == "simulate"
            && matches!(
                (
                    key.as_str(),
                    cli.value_source("scenario"),
                    cli.value_source("file")
                ),
                ("file", Some(ValueSource::CommandLine), _)
                    | ("scenario", _, Some(ValueSource::CommandLine))
            )
        {
            continue;
        }
        if cli.value_source(arg.get_id().as_str()) != Some(ValueSource::CommandLine) {
            tokens(arg, value, &mut args)?;
        }
    }
    Ok(args)
}

pub fn parse(cmd: &mut Command, mut args: Vec<String>) -> clap::error::Result<ArgMatches> {
    if !args
        .iter()
        .any(|v| v == "--load-options" || v.starts_with("--load-options="))
    {
        return cmd.try_get_matches_from_mut(args);
    }
    let probe = relaxed(Cli::command()).try_get_matches_from(&args)?;
    let Some((key, leaf, cli)) = section(cmd, &probe) else {
        return cmd.try_get_matches_from_mut(args);
    };
    let Some(path) = cli.get_one::<std::path::PathBuf>("load_options") else {
        return cmd.try_get_matches_from_mut(args);
    };
    let invalid = |reason: String| {
        clap::Error::raw(
            clap::error::ErrorKind::ValueValidation,
            format!("{reason}\n"),
        )
    };
    let loaded = defaults(key, leaf, cli, path).map_err(invalid)?;
    let index = if key.starts_with("bench") { 3 } else { 2 };
    args.splice(index..index, loaded);
    cmd.try_get_matches_from_mut(args).map_err(|e| {
        // A clap diagnostic normally echoes the offending value. File input
        // can contain secrets, even in a field whose type was incorrect.
        let field = e
            .get(clap::error::ContextKind::InvalidArg)
            .map(|s| format!(" ({s})"))
            .unwrap_or_default();
        invalid(format!("Invalid {key} options{field}"))
    })
}

fn numeric(arg: &Arg) -> bool {
    let t = arg.get_value_parser().type_id();
    t == TypeId::of::<u8>()
        || t == TypeId::of::<u16>()
        || t == TypeId::of::<u32>()
        || t == TypeId::of::<u64>()
        || t == TypeId::of::<usize>()
        || t == TypeId::of::<f64>()
}

fn encode(arg: &Arg, mut raw: Vec<String>, batch: bool) -> Result<Value, String> {
    let long = arg.get_long().unwrap();
    if long.ends_with("user-properties") {
        let mut fields = Fields::new();
        for s in raw {
            let (key, val) =
                crate::client::key_value(&s).map_err(|_| format!("Invalid --{long}"))?;
            let item = fields.entry(key).or_insert(Value::Null);
            match item {
                Value::Null => *item = val.into(),
                Value::Array(items) => items.push(val.into()),
                _ => *item = Value::Array(vec![item.take(), val.into()]),
            }
        }
        return Ok(Value::Object(fields));
    }
    if long == "params" {
        return serde_json::from_str(&raw[0]).map_err(|_| "Invalid --params JSON object".into());
    }
    if long == "mqtt-version" {
        return Ok(json!(if raw[0] == "3.1.1" { 4 } else { 5 }));
    }
    if long == "message" && (!batch || raw.len() == 1) {
        return Ok(raw.pop().unwrap_or_default().into());
    }
    if long == "split" && raw.first().is_some_and(|s| s == "\n") {
        return Ok(true.into());
    }
    if raw.is_empty() {
        return Ok(true.into()); // bare -nl or -rap
    }
    let mut values = Vec::new();
    for v in raw {
        values.push(
            if matches!(arg.get_action(), ArgAction::SetTrue | ArgAction::SetFalse)
                || matches!(long, "no_local" | "retain-as-published")
            {
                Value::Bool(v == "true")
            } else if numeric(arg) {
                if let Ok(n) = v.parse::<u64>() {
                    Value::from(n)
                } else {
                    let n = v.parse::<f64>().map_err(|_| format!("Invalid --{long}"))?;
                    if !n.is_finite() {
                        return Err(format!("Cannot save non-finite --{long}"));
                    }
                    Value::from(n)
                }
            } else {
                Value::String(v)
            },
        );
    }
    Ok(if matches!(arg.get_action(), ArgAction::Append) {
        Value::Array(values)
    } else {
        values.pop().unwrap()
    })
}

#[derive(Debug)]
pub struct Snapshot {
    name: &'static str,
    fields: Fields,
    saved: OnceLock<Result<(), String>>,
}

pub fn snapshot(cmd: &Command, parsed: &ArgMatches, id: &str) -> Result<Snapshot, String> {
    let (key, leaf, matches) = section(cmd, parsed).expect("network command");
    let batch = matches.try_get_one::<bool>("batch").ok().flatten() == Some(&true);
    let mut fields = Fields::new();
    for arg in leaf.get_arguments() {
        if matches!(
            arg.get_long(),
            None | Some(
                "load-options"
                    | "save-options"
                    | "help"
                    | "version"
                    | "preview"
                    | "describe"
                    | "json"
            )
        ) {
            continue;
        }
        if let Some(raw) = matches.get_raw(arg.get_id().as_str()) {
            let strings = raw.map(|v| v.to_string_lossy().into_owned()).collect();
            fields.insert(field_name(arg), encode(arg, strings, batch)?);
        }
    }
    fields.insert("clientId".into(), id.into());
    Ok(Snapshot {
        name: key,
        fields,
        saved: OnceLock::new(),
    })
}

// Invoked after the command and MQTT client options have passed validation.
// A benchmark has many clients but exactly one configuration write.
pub fn save(common: &Common) -> Result<(), String> {
    let (Some(path), Some(snapshot)) = (&common.save_options, &common.snapshot) else {
        return Ok(());
    };
    snapshot
        .saved
        .get_or_init(|| {
            let mut fields = snapshot.fields.clone();
            fields.insert("hostname".into(), json!(common.hostname));
            fields.insert("protocol".into(), json!(common.protocol));
            fields.insert("port".into(), json!(common.port));
            if let Some(max) = common.maximum_reconnect_times {
                if !max.is_finite() {
                    return Err("Cannot save non-finite maximum reconnect times".into());
                }
                fields.insert("maximumReconnectTimes".into(), json!(max));
            }
            for (k, v) in [
                ("username", &common.username),
                ("password", &common.password),
            ] {
                if let Some(v) = v {
                    fields.insert(k.into(), v.as_str().into());
                }
            }
            // The options file itself is replaced on each save. Lock a stable
            // sibling across the whole read/merge/persist transaction.
            let _guard = lock_options(path)
                .map_err(|e| format!("Cannot lock options file {}: {e}", path.display()))?;
            let mut doc = if regular_destination(path)
                .map_err(|e| format!("Cannot save options to {}: {e}", path.display()))?
            {
                read(path)?
            } else {
                Fields::new()
            };
            doc.insert(snapshot.name.into(), Value::Object(fields));
            let content = if yaml(path) {
                // serde_json uses a private number representation with arbitrary_precision.
                // Parse the JSON subset of YAML before rendering ordinary YAML numbers.
                let yaml: yaml_serde::Value = yaml_serde::from_str(&Value::Object(doc).to_string())
                    .map_err(|_| "Cannot encode YAML options")?;
                yaml_serde::to_string(&yaml).map_err(|_| "Cannot encode YAML options")?
            } else {
                serde_json::to_string_pretty(&doc).map_err(|_| "Cannot encode JSON options")?
            };
            write_private(path, &content)
                .map_err(|e| format!("Cannot save options to {}: {e}", path.display()))?;
            crate::log::success(&format!("Configurations saved to {}", path.display()));
            Ok(())
        })
        .clone()
}

fn lock_options(path: &Path) -> io::Result<fs::File> {
    let mut name = std::ffi::OsString::from(".");
    name.push(
        path.file_name()
            .ok_or_else(|| io::Error::other("Expected a file name"))?,
    );
    name.push(".mqttx-lock");
    let lock = path.with_file_name(name);
    regular_destination(&lock)?;
    let file = fs::File::options()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(lock)?;
    file.lock()?;
    Ok(file)
}

// Check before reading too. A FIFO would otherwise block a save indefinitely.
fn regular_destination(path: &Path) -> io::Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_file() => Ok(true),
        Ok(_) => Err(io::Error::other("Expected a regular configuration file")),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e),
    }
}

/// Write in the destination directory using restrictive permissions and
/// publish only complete contents. Don't replace symlinks or special files.
pub fn write_private(path: &Path, content: &str) -> io::Result<()> {
    regular_destination(path)?;
    use std::io::Write;
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let mut file = tempfile::NamedTempFile::new_in(parent)?;
    file.write_all(content.as_bytes())?;
    file.persist(path).map_err(|e| e.error)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse_args(cmd: &mut Command, args: &[&str]) -> ArgMatches {
        cmd.build();
        parse(cmd, args.iter().map(|s| s.to_string()).collect()).unwrap()
    }

    #[test]
    fn saved_tls_settings_belong_to_one_broker() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("options.json");
        fs::write(
            &path,
            r#"{"conn":{"hostname":"a","port":8883,"protocol":"mqtts",
            "insecure":true,"ca":"old-ca","cert":"old-cert","key":"old-key"}}"#,
        )
        .unwrap();
        let load = |flags: &[&str]| {
            let mut args = vec!["mqttx", "conn", "--load-options", path.to_str().unwrap()];
            args.extend_from_slice(flags);
            parse_args(&mut Cli::command(), &args)
                .remove_subcommand()
                .unwrap()
                .1
        };
        for flags in [
            &[][..],
            &["-h", "a", "-p", "8883", "-l", "mqtts"],
            &["-u", "another-account"],
        ] {
            let args = load(flags);
            assert!(args.get_flag("insecure"));
            for field in ["ca", "cert", "key"] {
                assert_eq!(
                    args.get_one::<String>(field).unwrap(),
                    &format!("old-{field}")
                );
            }
        }
        for flags in [["-h", "b"], ["-p", "8884"], ["-l", "mqtt"]] {
            let args = load(&flags);
            assert!(!args.get_flag("insecure"));
            for field in ["ca", "cert", "key"] {
                assert!(!args.contains_id(field));
            }
        }
        assert!(load(&["-h", "b", "--insecure"]).get_flag("insecure"));
        let args = load(&[
            "-h", "b", "--ca", "new-ca", "--cert", "new-cert", "--key", "new-key",
        ]);
        assert!(!args.get_flag("insecure"));
        for field in ["ca", "cert", "key"] {
            assert_eq!(
                args.get_one::<String>(field).unwrap(),
                &format!("new-{field}")
            );
        }
    }

    #[test]
    fn json_and_yaml_roundtrip_all_command_sections() {
        let dir = tempfile::tempdir().unwrap();
        for ext in ["json", "yaml", "yml"] {
            let file = dir.path().join(format!("defaults.{ext}"));
            let path = file.to_str().unwrap();
            fs::write(
                &file,
                r#"{"simulate":{"file":"old.js"},"other":{"count":17}}"#,
            )
            .unwrap();
            for (name, entry, args) in [
                (
                    "conn",
                    "conn",
                    vec!["--user-properties", "source: one", "source: two"],
                ),
                (
                    "pub",
                    "pub",
                    vec!["--topic", "data", "--message=--debug", "--qos", "2"],
                ),
                (
                    "sub",
                    "sub",
                    vec![
                        "--topic",
                        "a",
                        "b",
                        "--qos",
                        "1",
                        "2",
                        "--no_local",
                        "true",
                        "false",
                        "--retain-as-published",
                    ],
                ),
                ("conn", "benchConn", vec!["--count", "2"]),
                (
                    "pub",
                    "benchPub",
                    vec![
                        "--topic",
                        "x/%i",
                        "--message-interval",
                        "0.25",
                        "--max-inflight",
                        "42",
                    ],
                ),
                (
                    "sub",
                    "benchSub",
                    vec!["--topic", "a", "--subscription-identifier", "23"],
                ),
            ] {
                use clap::FromArgMatches;
                let mut cmd = Cli::command();
                let mut base = vec!["mqttx"];
                if entry.starts_with("bench") {
                    base.push("bench");
                }
                base.push(name);
                let mut argv = base.clone();
                argv.extend(args);
                argv.extend([
                    "--no-clean",
                    "--mqtt-version",
                    "3.1.1",
                    "--username",
                    "user",
                    "--password",
                    " # quoted: 123 ",
                    "--save-options",
                    path,
                ]);
                let matches = parse_args(&mut cmd, &argv);
                let mut cli = Cli::from_arg_matches(&matches).unwrap();
                let (c, _) = crate::arguments::network(&mut cli.cmd).unwrap();
                c.snapshot = Some(snapshot(&cmd, &matches, "device-%i").unwrap().into());
                c.hostname = Some("localhost".into());
                c.port = Some(1883);
                c.protocol = Some("mqtt".into());
                c.maximum_reconnect_times = Some(0.0);
                save(c).unwrap();
                let saved = read(&file).unwrap();
                assert_eq!(saved[entry]["mqttVersion"], 4);
                assert_eq!(saved[entry]["password"], " # quoted: 123 ");
                assert_eq!(saved[entry]["clean"], false);
                assert!(!saved[entry]
                    .as_object()
                    .unwrap()
                    .contains_key("saveOptions"));
                base.extend(["--load-options", path]);
                let matches = parse_args(&mut cmd, &base);
                let replay = snapshot(&cmd, &matches, "device-%i").unwrap();
                assert_eq!(replay.name, entry);
                assert_eq!(Value::Object(replay.fields), saved[entry]);
            }
            let doc = read(&file).unwrap();
            assert_eq!(doc.len(), 8);
            assert_eq!(doc["simulate"]["file"], "old.js");
            assert_eq!(doc["other"]["count"], 17);
            assert_eq!(
                doc["conn"]["userProperties"]["source"],
                json!(["one", "two"])
            );
            assert_eq!(doc["benchPub"]["messageInterval"], json!(0.25));
            assert_eq!(doc["sub"]["qos"], json!([1, 2]));
        }
    }

    #[test]
    fn concurrent_commands_merge_their_own_sections() {
        use clap::FromArgMatches;
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("shared.json");
        fs::write(&file, r#"{"other":{"kept":true}}"#).unwrap();
        let start = std::sync::Barrier::new(2);
        std::thread::scope(|scope| {
            for name in ["pub", "sub"] {
                let mut cmd = Cli::command();
                let matches = parse_args(
                    &mut cmd,
                    &[
                        "mqttx",
                        name,
                        "--topic",
                        name,
                        "--save-options",
                        file.to_str().unwrap(),
                    ],
                );
                let mut cli = Cli::from_arg_matches(&matches).unwrap();
                let (common, _) = crate::arguments::network(&mut cli.cmd).unwrap();
                common.snapshot = Some(snapshot(&cmd, &matches, name).unwrap().into());
                let common = common.clone();
                let start = &start;
                scope.spawn(move || {
                    start.wait();
                    save(&common).unwrap();
                });
            }
        });
        let doc = read(&file).unwrap();
        assert_eq!(doc["pub"]["clientId"], "pub");
        assert_eq!(doc["sub"]["clientId"], "sub");
        assert_eq!(doc["other"]["kept"], true);
    }

    #[test]
    fn repeated_batch_messages_preserve_every_item_including_empty_ones() {
        let message = Arg::new("message")
            .long("message")
            .action(ArgAction::Append);
        let raw = vec![" A ".to_string(), "".to_string(), "B".to_string()];
        let data = encode(&message, raw.clone(), true).unwrap();
        assert_eq!(data, json!(raw));
        let mut args = Vec::new();
        tokens(&message, &data, &mut args).unwrap();
        assert_eq!(args, ["--message= A ", "--message=", "--message=B"]);
        assert_eq!(encode(&message, raw, false).unwrap(), "B");
        assert_eq!(encode(&message, vec!["A".to_string()], true).unwrap(), "A");
    }
}
