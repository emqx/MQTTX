// Output in the Node edition's style (ora and signale badges).
use std::io::{self, IsTerminal, Write};
use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
use std::time::{SystemTime, UNIX_EPOCH};

static LOG: AtomicBool = AtomicBool::new(false);
static DEBUG: AtomicBool = AtomicBool::new(false);

pub fn configure(log: bool, debug: bool) {
    LOG.store(log, Relaxed);
    DEBUG.store(debug, Relaxed);
}

pub fn debug_enabled() -> bool {
    DEBUG.load(Relaxed)
}

pub fn debug(msg: std::fmt::Arguments) {
    if debug_enabled() {
        status(format_args!("[debug] {msg}"));
    }
}

fn timestamp() -> String {
    let utc = iso_now();
    format!("[{}] [{}] ", &utc[..10], &utc[11..19])
}

pub fn tty() -> bool {
    std::io::stdout().is_terminal()
}

/// Raw data streams (clean JSON and --version) must never carry a timestamp.
pub fn raw_line(msg: impl std::fmt::Display) -> io::Result<()> {
    let mut out = io::stdout().lock();
    writeln!(out, "{msg}")?;
    out.flush()
}

pub fn line(msg: impl std::fmt::Display) -> io::Result<()> {
    if LOG.load(Relaxed) {
        raw_line(format_args!("{}{msg}", timestamp()))
    } else {
        raw_line(msg)
    }
}

// Status text is optional. Losing stderr must not stop the command.
fn status(msg: std::fmt::Arguments) {
    if LOG.load(Relaxed) {
        let _ = writeln!(std::io::stderr(), "{}{msg}", timestamp());
    } else {
        let _ = writeln!(std::io::stderr(), "{msg}");
    }
}

// ora (single-command status lines)
pub fn wait(msg: &str) {
    status(format_args!("- {msg}"));
}
pub fn success(msg: &str) {
    status(format_args!("✔ {msg}"));
}
pub fn fail(msg: &str) {
    status(format_args!("✖ {msg}"));
}
pub fn warn(msg: &str) {
    status(format_args!("⚠ {msg}"));
}
pub fn info(msg: &str) {
    status(format_args!("ℹ {msg}"));
}

pub fn interactive_enabled() -> bool {
    tty() && !LOG.load(Relaxed)
}

/// A line that is rewritten in place on a terminal (signale "interactive" mode).
pub fn interactive(msg: &str) -> io::Result<()> {
    if interactive_enabled() {
        let mut out = io::stdout().lock();
        write!(out, "\r\x1b[2K{msg}")?;
        out.flush()
    } else {
        line(msg)
    }
}

/// ISO 8601 UTC with milliseconds, like JavaScript's Date#toISOString.
pub fn iso_now() -> String {
    let d = SystemTime::now().duration_since(UNIX_EPOCH).unwrap();
    let (secs, ms) = (d.as_secs() as i64, d.subsec_millis());
    let (days, rem) = (secs.div_euclid(86_400), secs.rem_euclid(86_400));
    // Civil date from days since 1970-01-01 (Howard Hinnant's algorithm).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{ms:03}Z",
        rem / 3600,
        rem % 3600 / 60,
        rem % 60
    )
}

/// formatBytes from cli/src/utils/formatter.ts.
pub fn format_bytes(bytes: usize) -> String {
    if bytes == 0 {
        return "0B".into();
    }
    let sizes = ["B", "KB", "MB", "GB", "TB"];
    let i = ((bytes as f64).ln() / 1024f64.ln()).floor() as usize;
    if i == 0 {
        return format!("{bytes}B");
    }
    let v = bytes as f64 / 1024f64.powi(i as i32);
    if (v - v.floor()).abs() <= 0.001 {
        format!("{}{}", v.floor(), sizes[i])
    } else {
        let r = (v * 100.0).round() / 100.0;
        format!("{r}{}", sizes[i])
    }
}

pub fn random_u64() -> u64 {
    use std::hash::{BuildHasher, Hasher};
    let mut h = std::collections::hash_map::RandomState::new().build_hasher();
    h.write_u128(
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos(),
    );
    h.finish()
}

/// Default client id: mqttx_ plus 8 hex digits, like the Node edition.
pub fn client_id() -> String {
    format!("mqttx_{:08x}", random_u64() as u32)
}
