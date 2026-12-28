use super::*;
use std::sync::{Mutex, OnceLock};

// A parallel fork can inherit another test's writable staging descriptor
// until exec. Linux then rejects that test's candidate with ETXTBSY. Only
// serialize the fixtures that spawn processes, including the copied updater.
static EXECUTABLE_FIXTURE: Mutex<()> = Mutex::new(());

const START: &str = "0.0.0-preview-rs.0";
const OLD: &str = "0.1.0-preview-rs.9";
const NEW: &str = "0.1.0-preview-rs.10";
const FEED_BYTES: &[u8] = br#"{"success":true,"code":200,"data":["v1.14.1","v0.1.0-preview-rs.10","9.9.9-preview-node.2","0.1.0-preview-rs.9"]}"#;

fn candidate() -> &'static [u8] {
    static BINARY: OnceLock<Vec<u8>> = OnceLock::new();
    BINARY.get_or_init(|| {
        // Native packaging jobs use the actual release candidate as the upgrade.
        // Plain cargo test needs no prior release build.
        if let Some(path) = env::var_os("MQTTX_TEST_CANDIDATE") {
            return fs::read(path).unwrap();
        }
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("candidate.rs");
        let output = dir
            .path()
            .join(format!("candidate{}", env::consts::EXE_SUFFIX));
        fs::write(&source, format!("fn main() {{ println!(\"{CURRENT}\"); }}")).unwrap();
        let result = Command::new("rustc")
            .arg(source)
            .arg("-o")
            .arg(&output)
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
        fs::read(output).unwrap()
    })
}

// Fixtures supply only the expected, bounded requests. There is no runtime
// configuration or test endpoint in the shipped binary.
fn fixture(
    original: &str,
    next: &str,
    lang: &str,
    url: &str,
    limit: u64,
) -> Result<Vec<u8>, String> {
    if url == FEED {
        assert_eq!(limit, 1024 * 1024);
        return Ok(
            serde_json::json!({"code":200,"success":true,"data":[format!("v{next}")]})
                .to_string()
                .into_bytes(),
        );
    }
    let name = asset_name().unwrap();
    if url == format!("https://www.emqx.com/{lang}/downloads/mqttx-cli-rs/v{START}/SHA256SUMS") {
        assert_eq!(limit, 64 * 1024);
        return Ok(format!("{original}  {name}\n").into_bytes());
    }
    let base = format!("https://www.emqx.com/{lang}/downloads/mqttx-cli-rs/v{next}");
    if url == format!("{base}/SHA256SUMS") {
        assert_eq!(limit, 64 * 1024);
        return Ok(format!("{}  {name}\r\n", sha256(candidate())).into_bytes());
    }
    assert_eq!(url, format!("{base}/{name}"));
    assert_eq!(limit, 128 * 1024 * 1024);
    Ok(candidate().to_vec())
}

#[test]
fn check_is_read_only_and_versions_are_numeric() {
    let only_feed = |url: &str, _| {
        assert_eq!(url, FEED);
        Ok(FEED_BYTES.to_vec())
    };
    let message = execute(OLD, None, true, "", only_feed).unwrap();
    assert!(message.contains(OLD) && message.contains(NEW) && message.contains("mqttx update"));
    assert!(execute(OLD, None, false, "", only_feed)
        .unwrap()
        .contains(OFFICIAL_ONLY));
    let file = tempfile::NamedTempFile::new().unwrap();
    for current in [NEW, "0.2.0-preview-rs.1"] {
        let kept = execute(current, Some(file.path()), true, "", only_feed).unwrap();
        assert!(kept.contains("up to date"));
    }
    let err = execute(OLD, Some(Path::new("unused")), false, "", |_, _| {
        panic!("unexpected network")
    })
    .unwrap_err();
    assert_eq!(err, OFFICIAL_ONLY);
    let err = execute(OLD, Some(file.path()), true, "foo", only_feed).unwrap_err();
    assert!(err.contains("MQTTX_REGION"), "{err}");
}

#[test]
fn invalid_feeds_and_ambiguous_checksums_fail_closed() {
    for bad in [
        "1.14.1",
        "1.0-preview-rs.1",
        "0.1.0-preview-rs.01",
        "0.1.0-preview-rs.+1",
        "0.1.0-preview-rs.1/other",
        "0.1.0-preview-rs.1+build",
    ] {
        assert!(version(bad).is_none(), "{bad}");
    }
    for bad in [
        "invalid",
        r#"{"code":500,"success":true,"data":["v0.1.0-preview-rs.1"]}"#,
        r#"{"code":200,"success":false,"data":["v0.1.0-preview-rs.1"]}"#,
        r#"{"code":200,"success":true,"data":["v1.14.1",null,"v9.9.9-preview-rs.2/a"]}"#,
    ] {
        assert!(latest(bad.as_bytes()).is_err());
    }
    let entry = format!("{}  mqttx\n", sha256(b"binary"));
    assert!(checksum(entry.as_bytes(), "mqttx.exe").is_err());
    assert!(checksum(entry.repeat(2).as_bytes(), "mqttx").is_err());
    assert!(checksum(b"not-a-digest  mqttx\n", "mqttx").is_err());
}

#[test]
fn failures_leave_the_original_in_place() {
    let _guard = EXECUTABLE_FIXTURE.lock().unwrap_or_else(|e| e.into_inner());
    let dir = tempfile::tempdir().unwrap();
    let target = dir.path().join(format!("old{}", env::consts::EXE_SUFFIX));
    fs::copy(env::current_exe().unwrap(), &target).unwrap();
    let original = sha256(&fs::read(&target).unwrap());
    for failure in [
        "missing current manifest",
        "interrupted download",
        "SHA256 mismatch",
        "did not report version",
    ] {
        let next = if failure == "did not report version" {
            "1000.0.0-preview-rs.1"
        } else {
            CURRENT
        };
        let err = execute(START, Some(&target), true, "global", |url, limit| {
            if failure == "missing current manifest" && url != FEED {
                assert!(url.ends_with(&format!("/v{START}/SHA256SUMS")));
                return Err(failure.to_owned());
            }
            if url != FEED && !url.ends_with("SHA256SUMS") {
                match failure {
                    "interrupted download" => return Err(failure.to_owned()),
                    "SHA256 mismatch" => return Ok(b"bad bytes".to_vec()),
                    _ => {}
                }
            }
            fixture(&original, next, "en", url, limit)
        })
        .unwrap_err();
        assert!(err.contains(failure), "{err}");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }
    let work = tempfile::tempdir_in(dir.path()).unwrap();
    assert!(replace(&target, &work.path().join("missing")).is_err());
    assert_eq!(sha256(&fs::read(&target).unwrap()), original);
    assert!(Command::new(&target)
        .arg("--list")
        .output()
        .unwrap()
        .status
        .success());
}

#[test]
fn replacement_before_lock_survives() {
    let _guard = EXECUTABLE_FIXTURE.lock().unwrap_or_else(|e| e.into_inner());
    let dir = tempfile::tempdir().unwrap();
    let target = dir.path().join(format!("mqttx{}", env::consts::EXE_SUFFIX));
    fs::copy(env::current_exe().unwrap(), &target).unwrap();
    let original = sha256(&fs::read(&target).unwrap());
    // Simulate another installer changing the path returned by current_exe.
    fs::rename(&target, dir.path().join("retired")).unwrap();
    fs::write(&target, candidate()).unwrap();
    let err = execute(START, Some(&target), true, "", |url, limit| {
        assert!(url == FEED || url.ends_with(&format!("/v{START}/SHA256SUMS")));
        fixture(&original, CURRENT, "en", url, limit)
    })
    .unwrap_err();
    assert!(err.contains("does not match"), "{err}");
    assert_eq!(fs::read(&target).unwrap(), candidate());
}

#[test]
fn concurrent_installer_never_gets_overwritten() {
    let _guard = EXECUTABLE_FIXTURE.lock().unwrap_or_else(|e| e.into_inner());
    let dir = tempfile::tempdir().unwrap();
    let target = dir.path().join(format!("cli{}", env::consts::EXE_SUFFIX));
    fs::copy(env::current_exe().unwrap(), &target).unwrap();
    let locked = Installation::lock(&target).unwrap();
    let err = execute(START, Some(&target), true, "", |_, _| {
        panic!("unexpected network")
    })
    .unwrap_err();
    assert!(err.contains("Cannot lock"), "{err}");
    drop(locked);

    // An external installer need not honor the advisory lock on Unix.
    #[cfg(unix)]
    {
        let original = sha256(&fs::read(&target).unwrap());
        let other = dir.path().join("other");
        fs::write(&other, "installed by another process").unwrap();
        let err = execute(START, Some(&target), true, "", |url, limit| {
            if url == FEED {
                fs::rename(&other, &target).unwrap();
            }
            fixture(&original, CURRENT, "en", url, limit)
        })
        .unwrap_err();
        assert!(err.contains("changed during download"), "{err}");
        assert_eq!(
            fs::read_to_string(target).unwrap(),
            "installed by another process"
        );
    }
}

#[test]
fn replaces_running_copy() {
    let _guard = EXECUTABLE_FIXTURE.lock().unwrap_or_else(|e| e.into_inner());
    let current = env::current_exe().unwrap();
    let filename = format!("updating mqttx{}", env::consts::EXE_SUFFIX);
    if let Some(target) = env::var_os("MQTTX_TEST_UPDATE_COPY") {
        let target = Path::new(&target);
        assert_eq!(target.file_name().unwrap(), filename.as_str());
        assert_eq!(
            current.canonicalize().unwrap(),
            target.canonicalize().unwrap()
        );
        // Windows denies reads through a second handle after the exclusive lock.
        let original = sha256(&fs::read(&current).unwrap());
        let message = execute(START, Some(&current), true, "CN", |url, limit| {
            fixture(&original, CURRENT, "zh", url, limit)
        })
        .unwrap();
        assert!(message.contains(CURRENT));
        return;
    }

    let dir = tempfile::tempdir().unwrap();
    let installed = dir.path().join(filename);
    fs::copy(current, &installed).unwrap();
    let options = dir.path().join("options.json");
    let config = r#"{"pub":{"topic":"demo","lineMode":true}}"#;
    fs::write(&options, config).unwrap();
    #[cfg(unix)]
    let launch = {
        let link = dir.path().join("mqttx");
        std::os::unix::fs::symlink(&installed, &link).unwrap();
        link
    };
    #[cfg(not(unix))]
    let launch = installed.clone();
    let output = Command::new(&launch)
        .env("MQTTX_TEST_UPDATE_COPY", &installed)
        .args([
            "--exact",
            "update::tests::replaces_running_copy",
            "--nocapture",
        ])
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{} {}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    #[cfg(unix)]
    assert!(launch.is_symlink());
    #[cfg(windows)]
    {
        let backup = backup_dir(&installed);
        assert!(backup.join("retired.exe").is_file());
        assert!(!backup.join("previous.exe").exists());
        // A second update after exit cleans up even when no upgrade is due.
        execute(NEW, Some(&installed), true, "", |url, _| {
            assert_eq!(url, FEED);
            Ok(FEED_BYTES.to_vec())
        })
        .unwrap();
        assert!(!backup.exists());
    }
    for entry in fs::read_dir(dir.path()).unwrap() {
        let path = entry.unwrap().path();
        assert!(
            path == launch || path == installed || path == options,
            "Unexpected file after the updater exited: {}",
            path.display()
        );
    }
    let version = Command::new(&launch).arg("--version").output().unwrap();
    assert!(version.status.success());
    assert_eq!(String::from_utf8(version.stdout).unwrap().trim(), CURRENT);
    assert_eq!(fs::read_to_string(&options).unwrap(), config);
    if env::var_os("MQTTX_TEST_CANDIDATE").is_some() {
        // Empty line input exercises the saved profile without using a broker.
        let replay = Command::new(&launch)
            .args(["pub", "-lo"])
            .arg(&options)
            .env("HOME", dir.path())
            .env("USERPROFILE", dir.path())
            .stdin(Stdio::null())
            .output()
            .unwrap();
        assert!(
            replay.status.success(),
            "{}",
            String::from_utf8_lossy(&replay.stderr)
        );
        assert!(String::from_utf8_lossy(&replay.stderr).contains("No messages to publish"));
    }
}

#[cfg(windows)]
#[test]
fn cleanup_never_deletes_a_recovery_copy() {
    let dir = tempfile::tempdir().unwrap();
    let target = dir.path().join("mqttx.exe");
    let backup = backup_dir(&target);
    fs::create_dir(&backup).unwrap();
    let previous = backup.join("previous.exe");
    fs::write(&previous, b"recover me").unwrap();
    assert!(cleanup_retired(&target).is_err());
    assert_eq!(fs::read(&previous).unwrap(), b"recover me");
}
