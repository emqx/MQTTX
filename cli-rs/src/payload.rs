// `-f, --format` conversion, matching cli/src/utils/convertPayload.ts.
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::Value;

pub const FORMATS: [&str; 6] = ["base64", "json", "hex", "binary", "cbor", "msgpack"];

fn json(bytes: &[u8]) -> Result<Value, String> {
    serde_json::from_slice(bytes).map_err(|e| format!("SyntaxError: {e}"))
}

/// Encodes user input before publishing.
pub fn encode(input: &[u8], format: Option<&str>) -> Result<Vec<u8>, String> {
    let text = || String::from_utf8_lossy(input);
    Ok(match format {
        Some("base64") => STANDARD.decode(text().trim()).map_err(|e| e.to_string())?,
        Some("hex") => {
            let s: String = text().split_whitespace().collect();
            (0..s.len() / 2)
                .map_while(|i| u8::from_str_radix(&s[2 * i..2 * i + 2], 16).ok())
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
            hex.as_bytes().chunks(4).map(|c| {
                let s = std::str::from_utf8(c).unwrap();
                if c.len() == 4 { format!("{s} ") } else { s.to_string() }
            }).collect()
        }
        Some("json") => pretty(&json(payload)?),
        Some("cbor") => {
            let v: Value = ciborium::from_reader(payload).map_err(|e| e.to_string())?;
            pretty(&v)
        }
        Some("msgpack") => pretty(&rmp_serde::from_slice::<Value>(payload).map_err(|e| e.to_string())?),
        Some("binary") => return Ok(None),
        _ => String::from_utf8_lossy(payload).into_owned(),
    }))
}

/// Parses sizes such as 512B, 1KB, 2MB for `-S`.
pub fn parse_size(s: &str) -> Result<usize, String> {
    let up = s.trim().to_uppercase();
    let (num, mul) = [("GB", 1usize << 30), ("MB", 1 << 20), ("KB", 1 << 10), ("B", 1)]
        .iter()
        .find_map(|(u, m)| up.strip_suffix(u).map(|n| (n.to_string(), *m)))
        .unwrap_or((up.clone(), 1));
    let n: f64 = num.trim().parse().map_err(|_| format!("Invalid payload size: {s}"))?;
    Ok((n * mul as f64) as usize)
}

/// Random printable payload of the given size.
pub fn random_payload(size: usize) -> Vec<u8> {
    let mut seed = crate::log::random_u64();
    (0..size)
        .map(|_| {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            b'a' + (seed % 26) as u8
        })
        .collect()
}
