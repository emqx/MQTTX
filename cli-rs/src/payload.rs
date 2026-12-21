// `-f, --format` conversion, matching cli/src/utils/convertPayload.ts.
use base64::{
    engine::general_purpose::{GeneralPurpose, NO_PAD, STANDARD},
    Engine,
};
use serde_json::Value;

pub const FORMATS: [&str; 6] = ["base64", "json", "hex", "binary", "cbor", "msgpack"];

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
            ciborium::into_writer(&json(input)?, &mut out).map_err(|e| e.to_string())?;
            out
        }
        Some("msgpack") => rmp_serde::to_vec(&json(input)?).map_err(|e| e.to_string())?,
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
    use super::{encode, parse_size};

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
