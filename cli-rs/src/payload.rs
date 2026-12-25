// `-f, --format` conversion, matching cli/src/utils/convertPayload.ts.
use base64::{
    engine::general_purpose::{GeneralPurpose, NO_PAD, STANDARD},
    Engine,
};
use serde::{Serialize, Serializer};
use serde_json::Value;
use std::fs::File;
use std::io::Read;
use std::path::Path;

pub const FORMATS: [&str; 6] = ["base64", "json", "hex", "binary", "cbor", "msgpack"];

/// Match the case-sensitive extension list in cli/src/utils/binaryFormats.ts.
pub fn binary_file(path: &Path) -> bool {
    const EXTENSIONS: &[&str] = &[
        "png", "jpg", "jpeg", "gif", "bmp", "ico", "tif", "tiff", "mp4", "avi", "mov", "mkv",
        "flv", "wmv", "mpeg", "3gp", "mp3", "wav", "flac", "aac", "ogg", "wma", "m4a", "m4p",
        "zip", "gz", "rar", "tar", "7z", "bz2", "xz", "jar", "bin", "exe", "dll", "so", "dmg",
        "iso", "img", "pdf", "epub", "netp", "pcap", "pcapng", "cap", "dmp", "trace", "db",
        "sqlite", "mdb", "frm", "myd", "myi", "dat", "raw", "log", "blob", "hex", "rom", "fw",
        "pkt", "mpack", "parquet", "orc",
    ];
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| EXTENSIONS.contains(&ext))
}

/// Reject large files before allocating, and bound reads from growing files and pipes too.
pub fn read_file(path: &Path) -> Result<Vec<u8>, String> {
    const LIMIT: u64 = 256 << 20;
    let failed = |e| format!("Cannot read {}: {e}", path.display());
    let file = File::open(path).map_err(failed)?;
    let size = file.metadata().map_err(failed)?.len();
    let too_large = || format!("File must be smaller than 256 MiB: {}", path.display());
    if size >= LIMIT {
        return Err(too_large());
    }
    let mut data = Vec::with_capacity(size as usize);
    file.take(LIMIT).read_to_end(&mut data).map_err(failed)?;
    if data.len() as u64 >= LIMIT {
        return Err(too_large());
    }
    Ok(data)
}

fn json(bytes: &[u8]) -> Result<Value, String> {
    let input = String::from_utf8_lossy(bytes);
    serde_json::from_str(&input).map_err(|e| {
        if e.is_eof() {
            return "SyntaxError: Unexpected end of JSON input".into();
        }
        // serde reports byte columns; V8 reports zero-based UTF-16 offsets.
        let line_start: usize = input
            .split_inclusive('\n')
            .take(e.line().saturating_sub(1))
            .map(str::len)
            .sum();
        let offset =
            input.floor_char_boundary((line_start + e.column().saturating_sub(1)).min(input.len()));
        let position = input[..offset].encode_utf16().count();
        let token = match input[offset..].chars().next() {
            Some('"') => "string".into(),
            Some('-' | '0'..='9') => "number".into(),
            Some(ch) => format!("token {ch}"),
            None => return "SyntaxError: Unexpected end of JSON input".into(),
        };
        format!("SyntaxError: Unexpected {token} in JSON at position {position}")
    })
}

/// JSON text keeps every digit of a number (`arbitrary_precision`). serde_json
/// represents such numbers as a private map in other formats, so CBOR and
/// MessagePack need the native number instead.
struct Native<'a>(&'a Value);

impl Serialize for Native<'_> {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        match self.0 {
            Value::Number(n) => {
                if let Some(n) = n.as_u64() {
                    s.serialize_u64(n)
                } else if let Some(n) = n.as_i64() {
                    s.serialize_i64(n)
                } else if !n.as_str().contains(['.', 'e', 'E']) {
                    // as_f64 also accepts integers and can silently round an ID.
                    Err(serde::ser::Error::custom(
                        "Integer out of range for CBOR or MessagePack. Use a string for larger IDs.",
                    ))
                } else if let Some(n) = n.as_f64() {
                    s.serialize_f64(n)
                } else {
                    Err(serde::ser::Error::custom(format!(
                        "Number out of range: {n}"
                    )))
                }
            }
            Value::Array(items) => s.collect_seq(items.iter().map(Native)),
            Value::Object(fields) => s.collect_map(fields.iter().map(|(k, v)| (k, Native(v)))),
            other => other.serialize(s),
        }
    }
}

/// Encodes user input before publishing.
pub fn encode(input: &[u8], format: Option<&str>) -> Result<Vec<u8>, String> {
    let text = || String::from_utf8_lossy(input);
    Ok(match format {
        Some("base64") => {
            // Buffer.from accepts both alphabets, skips separators, and stops at padding.
            let mut digits: Vec<u8> = text()
                .bytes()
                .take_while(|&b| b != b'=')
                .filter_map(|b| match b {
                    b'-' => Some(b'+'),
                    b'_' => Some(b'/'),
                    b'+' | b'/' => Some(b),
                    _ if b.is_ascii_alphanumeric() => Some(b),
                    _ => None,
                })
                .collect();
            if digits.len() % 4 == 1 {
                digits.pop();
            }
            let engine = GeneralPurpose::new(
                &base64::alphabet::STANDARD,
                NO_PAD.with_decode_allow_trailing_bits(true),
            );
            engine.decode(digits).map_err(|e| e.to_string())?
        }
        Some("hex") => {
            let digits: Vec<_> = text().chars().filter(|c| !c.is_whitespace()).collect();
            let (pairs, _) = digits.as_chunks::<2>();
            pairs
                .iter()
                .map_while(|[high, low]| Some((high.to_digit(16)? * 16 + low.to_digit(16)?) as u8))
                .collect()
        }
        Some("json") => serde_json::to_vec(&json(input)?).unwrap(),
        Some("cbor") => {
            let mut out = Vec::new();
            ciborium::into_writer(&Native(&json(input)?), &mut out).map_err(|e| e.to_string())?;
            out
        }
        Some("msgpack") => rmp_serde::to_vec(&Native(&json(input)?)).map_err(|e| e.to_string())?,
        _ => input.to_vec(),
    })
}

/// Decodes a received payload for display. `None` means: write the raw bytes.
pub fn decode(payload: &[u8], format: Option<&str>) -> Result<Option<String>, String> {
    let pretty = |v: &Value| serde_json::to_string_pretty(v).unwrap();
    Ok(Some(match format {
        Some("base64") => STANDARD.encode(payload),
        Some("hex") => {
            // Node: payload.toString('hex').replace(/(.{4})/g, '$1 ')
            let hex: String = payload.iter().map(|b| format!("{b:02x}")).collect();
            hex.as_bytes()
                .chunks(4)
                .map(|c| {
                    let s = std::str::from_utf8(c).unwrap();
                    if c.len() == 4 {
                        format!("{s} ")
                    } else {
                        s.to_string()
                    }
                })
                .collect()
        }
        Some("json") => pretty(&json(payload)?),
        Some("cbor") => {
            let v: Value = ciborium::from_reader(payload).map_err(|e| e.to_string())?;
            pretty(&v)
        }
        Some("msgpack") => {
            pretty(&rmp_serde::from_slice::<Value>(payload).map_err(|e| e.to_string())?)
        }
        Some("binary") => return Ok(None),
        _ => String::from_utf8_lossy(payload).into_owned(),
    }))
}

/// Parses sizes such as 512B, 1KB, 2MB for `-S`.
pub fn parse_size(s: &str) -> Result<usize, String> {
    let upper = s.to_ascii_uppercase();
    let units = upper
        .find(|c: char| c.is_ascii_alphabetic())
        .unwrap_or(s.len());
    let (number, suffix) = upper.split_at(units);
    let invalid = || format!("Invalid size format: \"{s}\". Use formats like 1024B, 1KB, 2.5MB.");
    let digits = |part: &str| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit());
    let valid = match number.split_once('.') {
        Some((whole, fraction)) => digits(whole) && digits(fraction),
        None => digits(number),
    };
    if !valid {
        return Err(invalid());
    }
    let factor = match suffix {
        "" | "B" | "BB" => 1,
        "K" | "KB" => 1 << 10,
        "M" | "MB" => 1 << 20,
        "G" | "GB" => 1 << 30,
        _ => return Err(invalid()),
    };
    let bytes = (number.parse::<f64>().map_err(|_| invalid())? * f64::from(factor)).round();
    if bytes > (256 << 20) as f64 {
        return Err(format!(
            "Requested payload size ({bytes} bytes) exceeds MQTT's maximum limit of 256MB."
        ));
    }
    Ok(bytes as usize)
}

/// Like crypto.randomBytes in the Node edition, -S generates binary data.
pub fn generate(size: &str) -> Result<Vec<u8>, String> {
    let len = parse_size(size).map_err(|e| format!("Failed to generate payload: {e}"))?;
    let mut bytes = vec![0; len];
    getrandom::getrandom(&mut bytes)
        .map_err(|_| "Failed to generate payload: random source unavailable".to_string())?;
    crate::log::success(&format!("Generated random payload of {size}."));
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::{decode, encode, parse_size};

    #[test]
    fn accepts_node_buffer_encodings() {
        assert_eq!(
            encode(b" S!G VsbG8=ignored", Some("base64")).unwrap(),
            b"Hello"
        );
        assert_eq!(encode(b"__8", Some("base64")).unwrap(), [255, 255]);
        assert_eq!(
            encode("AB 01 💬".as_bytes(), Some("hex")).unwrap(),
            [0xab, 1]
        );
    }

    #[test]
    fn binary_formats_use_native_numbers() {
        let input = br#"{"n":[1,-2,1.5]}"#;
        let cbor = encode(input, Some("cbor")).unwrap();
        assert_eq!(cbor, b"\xa1\x61n\x83\x01\x21\xf9\x3e\x00");
        let msgpack = encode(input, Some("msgpack")).unwrap();
        assert_eq!(msgpack, b"\x81\xa1n\x93\x01\xfe\xcb\x3f\xf8\0\0\0\0\0\0");
        for (format, bytes) in [("cbor", cbor), ("msgpack", msgpack)] {
            let shown = decode(&bytes, Some(format)).unwrap().unwrap();
            assert_eq!(encode(shown.as_bytes(), Some("json")).unwrap(), input);
        }
        assert!(encode(b"1e999", Some("cbor")).is_err());
    }

    #[test]
    fn binary_formats_never_round_integer_tokens_to_floats() {
        let limits = b"[-9223372036854775808,18446744073709551615]";
        for format in ["cbor", "msgpack"] {
            let bytes = encode(limits, Some(format)).unwrap();
            let shown = decode(&bytes, Some(format)).unwrap().unwrap();
            assert_eq!(encode(shown.as_bytes(), Some("json")).unwrap(), limits);
            assert!(encode(b"[1.5,1e20]", Some(format)).is_ok());
            for n in [
                "18446744073709551616",
                "18446744073709551617",
                "-9223372036854775809",
            ] {
                let input = format!(r#"{{"ids":[{n}]}}"#);
                let err = encode(input.as_bytes(), Some(format)).unwrap_err();
                assert!(err.contains("Integer out of range"), "{format}: {err}");
                assert_eq!(
                    encode(input.as_bytes(), Some("json")).unwrap(),
                    input.as_bytes()
                );
            }
        }
    }

    #[test]
    fn json_error_position_counts_utf16_code_units() {
        assert_eq!(
            encode(r#"["🦀",x]"#.as_bytes(), Some("json")).unwrap_err(),
            "SyntaxError: Unexpected token x in JSON at position 6"
        );
        assert_eq!(
            encode(b"[", Some("json")).unwrap_err(),
            "SyntaxError: Unexpected end of JSON input"
        );
    }

    #[test]
    fn payload_sizes_follow_the_node_parser() {
        assert_eq!(parse_size("0.5B"), Ok(1));
        assert_eq!(parse_size("2.5k"), Ok(2560));
        for invalid in [" 1KB", "1e3", "1.", ".2", "-4", "1.2.3"] {
            assert!(parse_size(invalid)
                .unwrap_err()
                .starts_with("Invalid size format:"));
        }
        assert_eq!(
            parse_size("1G").unwrap_err(),
            "Requested payload size (1073741824 bytes) exceeds MQTT's maximum limit of 256MB."
        );
    }
}
