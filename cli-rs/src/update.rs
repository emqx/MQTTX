//! Only explicit check/update commands use the Rust preview distribution service.
use crate::log;
use ring::digest::{digest, SHA256};
use std::env;
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;

const FEED: &str = "https://www.emqx.com/api/v1/all_version?product=mqttx-cli-rs";
const CURRENT: &str = env!("CARGO_PKG_VERSION");
const RELEASE_TAG: &str = concat!("cli-rs-v", env!("CARGO_PKG_VERSION"));
const MAX_ASSET_SIZE: u64 = 128 * 1024 * 1024;
const OFFICIAL_ONLY: &str = "Only official Rust preview releases can self-update. Rebuild this copy from source or install the latest official Rust preview.";

pub fn run(install: bool) -> i32 {
    let official = option_env!("MQTTX_CLI_RS_RELEASE_TAG") == Some(RELEASE_TAG);
    // Reuse FlowSDK's ring provider instead of linking a second TLS backend.
    #[expect(deprecated, reason = "FlowSDK uses the ring provider in rustls 0.23")]
    let _ = rustls::crypto::ring::default_provider().install_default();
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .https_only(true)
        .max_redirects(5)
        .timeout_connect(Some(Duration::from_secs(10)))
        .timeout_global(Some(Duration::from_secs(120)))
        .build()
        .into();
    let fetch = |url: &str, limit| {
        let mut response = agent.get(url).call().map_err(|e| format!("{url}: {e}"))?;
        if response.status().as_u16() != 200 {
            return Err(format!("{url}: unexpected status {}", response.status()));
        }
        response
            .body_mut()
            .with_config()
            .limit(limit)
            .read_to_vec()
            .map_err(|e| format!("{url}: {e}"))
    };
    let target = if install {
        match env::current_exe() {
            Ok(path) => Some(path),
            Err(e) => {
                log::fail(&format!("Cannot locate the current executable: {e}"));
                return 1;
            }
        }
    } else {
        None
    };
    match execute(
        CURRENT,
        target.as_deref(),
        official,
        &env::var("MQTTX_REGION").unwrap_or_default(),
        fetch,
    ) {
        Ok(message) => match log::line(message) {
            Ok(()) => 0,
            Err(e) if e.kind() == io::ErrorKind::BrokenPipe => 0,
            Err(e) => {
                log::fail(&e.to_string());
                1
            }
        },
        Err(e) => {
            log::fail(&e);
            1
        }
    }
}

// A separate numeric component for the preview avoids ordering .10 before .9.
// Only parsed, canonical versions can become part of a download path.
fn version(s: &str) -> Option<[u64; 4]> {
    fn number(s: &str) -> Option<u64> {
        if (s.starts_with('0') && s.len() > 1) || !s.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        s.parse().ok()
    }
    let (base, preview) = s.split_once("-preview-rs.")?;
    let mut parts = base.split('.');
    let v = [
        number(parts.next()?)?,
        number(parts.next()?)?,
        number(parts.next()?)?,
        number(preview)?,
    ];
    parts.next().is_none().then_some(v)
}

fn latest(bytes: &[u8]) -> Result<([u64; 4], String), String> {
    let feed: serde_json::Value = serde_json::from_slice(bytes)
        .map_err(|e| format!("Invalid Rust preview version response: {e}"))?;
    if feed["success"] != true || feed["code"] != 200 {
        return Err("Rust preview version query failed".into());
    }
    feed["data"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|item| {
            let v = item.as_str()?;
            let v = v.strip_prefix('v').unwrap_or(v);
            Some((version(v)?, v))
        })
        .max_by_key(|(key, _)| *key)
        .map(|(key, v)| (key, v.to_owned()))
        .ok_or_else(|| "No published Rust preview found".into())
}

fn asset_name() -> Result<String, String> {
    let platform = match env::consts::OS {
        "linux" if cfg!(target_env = "gnu") => "linux",
        "macos" => "macos",
        "windows" => "win",
        _ => return Err("Unsupported platform for Rust preview updates".into()),
    };
    let arch = match env::consts::ARCH {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        _ => return Err("Unsupported architecture for Rust preview updates".into()),
    };
    Ok(format!(
        "mqttx-cli-rs-{platform}-{arch}{}",
        env::consts::EXE_SUFFIX
    ))
}

fn checksum<'a>(manifest: &'a [u8], name: &str) -> Result<&'a str, String> {
    let text = std::str::from_utf8(manifest).map_err(|_| "Invalid SHA256SUMS")?;
    let mut matches = text.lines().filter_map(|line| {
        let (hash, file) = line.split_once("  ")?;
        (file == name).then_some(hash)
    });
    let hash = matches
        .next()
        .ok_or_else(|| format!("Missing SHA256SUMS entry for {name}"))?;
    if matches.next().is_some() || hash.len() != 64 || !hash.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Err(format!("Invalid SHA256SUMS entry for {name}"));
    }
    Ok(hash)
}

fn sha256(bytes: &[u8]) -> String {
    digest(&SHA256, bytes)
        .as_ref()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

// Take the lock before querying the feed. A slow request must not let an
// older process overwrite another installer's new binary.
struct Installation {
    target: PathBuf,
    original: File,
    before: fs::Metadata,
}

impl Drop for Installation {
    fn drop(&mut self) {
        // A concurrently spawned child can briefly inherit the descriptor.
        // Release our lock now rather than waiting for the last close.
        let _ = self.original.unlock();
    }
}

impl Installation {
    fn lock(path: &Path) -> Result<Self, String> {
        let target = path
            .canonicalize()
            .map_err(|e| format!("Cannot locate {}: {e}", path.display()))?;
        let original =
            File::open(&target).map_err(|e| format!("Cannot open {}: {e}", target.display()))?;
        original
            .try_lock()
            .map_err(|e| format!("Cannot lock {} for update: {e}", target.display()))?;
        let before = original.metadata().map_err(|e| e.to_string())?;
        Ok(Self {
            target,
            original,
            before,
        })
    }

    // current_exe() identifies a path, which another installer can replace
    // before we lock it. Bind the locked handle to the running tag's artifact.
    fn verify_current(&self, expected: &str) -> Result<(), String> {
        let mut bytes = Vec::new();
        (&self.original)
            .take(MAX_ASSET_SIZE + 1)
            .read_to_end(&mut bytes)
            .map_err(|e| format!("Cannot read the installed executable: {e}"))?;
        if bytes.len() as u64 > MAX_ASSET_SIZE || !sha256(&bytes).eq_ignore_ascii_case(expected) {
            return Err(
                "Installed executable does not match the running release. Retry the update.".into(),
            );
        }
        Ok(())
    }
}

fn execute(
    current: &str,
    target: Option<&Path>,
    official: bool,
    region: &str,
    fetch: impl Fn(&str, u64) -> Result<Vec<u8>, String>,
) -> Result<String, String> {
    if target.is_some() && !official {
        return Err(OFFICIAL_ONLY.into());
    }
    let installed = version(current).ok_or("Invalid installed Rust preview version")?;
    let installation = target.map(Installation::lock).transpose()?;
    let (key, next) = latest(&fetch(FEED, 1024 * 1024)?)?;
    if key <= installed {
        #[cfg(windows)]
        if let Some(installation) = installation {
            cleanup_retired(&installation.target)
                .map_err(|e| format!("Cannot clean up the previous update: {e}"))?;
        }
        return Ok(format!("Rust preview {current} is up to date."));
    }
    let Some(installation) = installation else {
        let hint = if official {
            "Run mqttx update to install it."
        } else {
            OFFICIAL_ONLY
        };
        return Ok(format!("Rust preview {current} → {next}. {hint}"));
    };
    let target = &installation.target;
    let lang = match region.to_ascii_lowercase().as_str() {
        "" | "global" => "en",
        "cn" => "zh",
        _ => return Err("Unsupported MQTTX_REGION. Use cn or global.".into()),
    };
    let asset = asset_name()?;
    let releases = format!("https://www.emqx.com/{lang}/downloads/mqttx-cli-rs");
    let manifest = fetch(&format!("{releases}/v{current}/SHA256SUMS"), 64 * 1024)?;
    installation.verify_current(checksum(&manifest, &asset)?)?;
    #[cfg(windows)]
    cleanup_retired(target).map_err(|e| format!("Cannot clean up the previous update: {e}"))?;
    let base = format!("{releases}/v{next}");
    let mut builder = tempfile::Builder::new();
    builder.prefix(".mqttx-update-");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        builder.permissions(fs::Permissions::from_mode(0o700));
    }
    let work = builder
        .tempdir_in(target.parent().ok_or("Missing install directory")?)
        .map_err(|e| format!("Cannot stage an update next to {}: {e}", target.display()))?;
    let manifest = fetch(&format!("{base}/SHA256SUMS"), 64 * 1024)?;
    let expected = checksum(&manifest, &asset)?;
    let bytes = fetch(&format!("{base}/{asset}"), MAX_ASSET_SIZE)?;
    if !sha256(&bytes).eq_ignore_ascii_case(expected) {
        return Err(format!("SHA256 mismatch for {asset}"));
    }

    let staged = work.path().join(&asset);
    stage(&staged, &bytes, &installation.before)
        .map_err(|e| format!("Cannot stage {asset}: {e}"))?;
    let result = Command::new(&staged)
        .arg("--version")
        .stdin(Stdio::null())
        .output()
        .map_err(|e| format!("Cannot run the downloaded Rust preview: {e}"))?;
    if !result.status.success()
        || std::str::from_utf8(&result.stdout)
            .ok()
            .and_then(|s| s.lines().next())
            != Some(&next)
    {
        return Err(format!("Downloaded binary did not report version {next}"));
    }
    let after = target
        .symlink_metadata()
        .map_err(|e| format!("Cannot recheck {}: {e}", target.display()))?;
    if !same_file(&installation.before, &after) {
        return Err("Installed executable changed during download. Retry the update.".into());
    }
    replace(target, &staged).map_err(|e| format!("Cannot replace {}: {e}", target.display()))?;
    Ok(format!("Updated Rust preview {current} → {next}."))
}

fn stage(path: &Path, bytes: &[u8], _before: &fs::Metadata) -> io::Result<()> {
    let mut file = File::create_new(path)?;
    file.write_all(bytes)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        file.set_permissions(fs::Permissions::from_mode(
            _before.permissions().mode() & 0o755,
        ))?;
    }
    file.sync_all()
}

fn same_file(before: &fs::Metadata, after: &fs::Metadata) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if before.dev() != after.dev() || before.ino() != after.ino() {
            return false;
        }
    }
    after.is_file()
        && before.len() == after.len()
        && before.modified().ok() == after.modified().ok()
}

#[cfg(not(windows))]
fn replace(target: &Path, staged: &Path) -> io::Result<()> {
    fs::rename(staged, target)
}

// Windows keeps a mapped executable in use until all its processes exit.
// Reserve one directory per install. Never sweep other installations or
// remove previous.exe, which could be the only copy after an interruption.
#[cfg(windows)]
fn backup_dir(target: &Path) -> PathBuf {
    let mut path = target.as_os_str().to_owned();
    path.push(".mqttx-backup");
    PathBuf::from(path)
}

#[cfg(windows)]
fn cleanup_retired(target: &Path) -> io::Result<()> {
    let dir = backup_dir(target);
    match dir.symlink_metadata() {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e),
        Ok(meta) if !meta.is_dir() => {
            return Err(io::Error::other(format!(
                "Unexpected backup path {}",
                dir.display()
            )))
        }
        Ok(_) => {}
    }
    let retired = dir.join("retired.exe");
    if retired.try_exists()? {
        fs::remove_file(&retired).map_err(|e| {
            io::Error::other(format!(
                "Close previous MQTTX processes and retry. Cannot remove {}: {e}",
                retired.display()
            ))
        })?;
    }
    // An unmarked recovery copy or an unrelated file prevents removal.
    fs::remove_dir(&dir).map_err(|e| {
        io::Error::other(format!(
            "Check the contents of {} before retrying: {e}",
            dir.display()
        ))
    })
}

#[cfg(windows)]
fn replace(target: &Path, staged: &Path) -> io::Result<()> {
    let dir = backup_dir(target);
    fs::create_dir(&dir)?;
    let backup = dir.join("previous.exe");
    if let Err(e) = fs::rename(target, &backup) {
        let _ = fs::remove_dir(&dir);
        return Err(e);
    }
    if let Err(e) = fs::rename(staged, target) {
        if let Err(rollback) = fs::rename(&backup, target) {
            return Err(io::Error::other(format!(
                "{e}. Could not restore from {}: {rollback}",
                backup.display()
            )));
        }
        let _ = fs::remove_dir(&dir);
        return Err(e);
    }
    // Mark the backup as disposable only after installing the replacement.
    // The next explicit update removes it while holding the installation lock.
    if let Err(e) = fs::rename(&backup, dir.join("retired.exe")) {
        log::warn(&format!("Could not retire {}: {e}", backup.display()));
    }
    Ok(())
}

#[cfg(test)]
mod tests;
