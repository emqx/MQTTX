//! Load schemas before connecting. MQTT carries one raw datum per PUBLISH,
//! without Avro container headers, Protobuf length prefixes or registry IDs.
use crate::cli::SchemaOptions;
use apache_avro::{
    reader::datum::GenericDatumReader, types::Value as AvroValue,
    writer::datum::GenericDatumWriter, Schema as AvroSchema,
};
use prost_reflect::{
    prost::Message, DynamicMessage, Kind, MessageDescriptor, ReflectMessage, Value as ProtoValue,
};
use serde_json::Value;
use std::path::Path;

pub enum Schema {
    None,
    Protobuf(MessageDescriptor),
    Avro(Box<AvroSchema>),
}

impl Schema {
    pub fn load(options: &SchemaOptions) -> Result<Self, String> {
        match (
            &options.protobuf_path,
            &options.protobuf_message_name,
            &options.avsc_path,
        ) {
            (None, None, None) => Ok(Self::None),
            (Some(path), Some(name), None) => protobuf_type(path, name)
                .map(Self::Protobuf)
                .map_err(|e| format!("Cannot load Protobuf schema {}: {e}", path.display())),
            (None, None, Some(path)) => {
                let text = std::fs::read_to_string(path)
                    .map_err(|e| format!("Cannot read {}: {e}", path.display()))?;
                AvroSchema::parse_str(&text)
                    .map(|schema| Self::Avro(Box::new(schema)))
                    .map_err(|e| format!("Cannot load Avro schema {}: {e}", path.display()))
            }
            _ => Err(
                "Specify --protobuf-path with --protobuf-message-name, or --avsc-path alone."
                    .into(),
            ),
        }
    }

    /// Format conversion precedes schema encoding, including in line mode.
    pub fn encode(&self, body: Vec<u8>, format: Option<&str>) -> Result<Vec<u8>, String> {
        let bytes = match format {
            None | Some("binary") => body,
            _ => crate::payload::encode(&body, format)?,
        };
        let json = || {
            serde_json::from_slice::<Value>(&bytes).map_err(|e| format!("Invalid JSON input: {e}"))
        };
        match self {
            Self::None => Ok(bytes),
            Self::Protobuf(desc) => {
                let mut value = json()?;
                normalize_decimals(&mut value, &Kind::Message(desc.clone()))?;
                let message = DynamicMessage::deserialize(desc.clone(), value).map_err(|e| {
                    format!("Cannot encode Protobuf message {}: {e}", desc.full_name())
                })?;
                check_required(&message, 0)?;
                Ok(message.encode_to_vec())
            }
            Self::Avro(schema) => {
                let error = |e| format!("Cannot encode Avro message: {e}");
                let value = AvroValue::try_from(json()?)
                    .and_then(|value| value.resolve(schema))
                    .map_err(error)?;
                // Resolving a JSON double to an Avro float can silently produce infinity.
                if !finite_numbers(&value) {
                    return Err("Cannot encode Avro message: number out of range".into());
                }
                GenericDatumWriter::builder(schema)
                    .build()
                    .and_then(|writer| writer.write_value_to_vec(value))
                    .map_err(error)
            }
        }
    }

    /// Keep the wire bytes available separately for the clean output packet.
    pub fn decode(&self, mut bytes: &[u8]) -> Result<Option<String>, String> {
        let json = match self {
            Self::None => return Ok(None),
            Self::Protobuf(desc) => {
                let message = DynamicMessage::decode(desc.clone(), bytes).map_err(|e| {
                    format!("Cannot decode Protobuf message {}: {e}", desc.full_name())
                })?;
                check_required(&message, 0)?;
                serde_json::to_string(&message)
            }
            Self::Avro(schema) => {
                let datum = GenericDatumReader::builder(schema)
                    .build()
                    .and_then(|reader| reader.read_value(&mut bytes))
                    .and_then(Value::try_from)
                    .map_err(|e| format!("Cannot decode Avro message: {e}"))?;
                if !bytes.is_empty() {
                    return Err("Cannot decode Avro message: trailing data after datum".into());
                }
                serde_json::to_string(&datum)
            }
        };
        json.map(Some)
            .map_err(|e| format!("Cannot convert decoded message to JSON: {e}"))
    }
}

fn finite_numbers(value: &AvroValue) -> bool {
    match value {
        AvroValue::Float(n) => n.is_finite(),
        AvroValue::Double(n) => n.is_finite(),
        AvroValue::Union(_, inner) => finite_numbers(inner),
        AvroValue::Array(items) => items.iter().all(finite_numbers),
        AvroValue::Map(items) => items.values().all(finite_numbers),
        AvroValue::Record(fields) => fields.iter().all(|(_, v)| finite_numbers(v)),
        _ => true,
    }
}

fn protobuf_type(path: &Path, name: &str) -> Result<MessageDescriptor, String> {
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    let mut compiler =
        protox::Compiler::new([parent, Path::new(".")]).map_err(|e| e.to_string())?;
    let pool = compiler
        .open_file(path)
        .map_err(|e| e.to_string())?
        .descriptor_pool();
    let name = name.strip_prefix('.').unwrap_or(name);
    if let Some(desc) = pool.get_message_by_name(name) {
        return Ok(desc);
    }
    // Accept a short type name as long as it identifies just one message.
    let suffix = format!(".{name}");
    let mut matches = pool
        .all_messages()
        .filter(|m| m.full_name().ends_with(&suffix));
    let desc = matches
        .next()
        .ok_or_else(|| format!("unknown message type '{name}'"))?;
    if matches.next().is_some() {
        return Err(format!(
            "ambiguous message type '{name}', specify its full name"
        ));
    }
    Ok(desc)
}

fn any_type(any: &MessageDescriptor, url: Option<&str>) -> Result<MessageDescriptor, String> {
    let (_, name) = url
        .and_then(|url| url.rsplit_once('/'))
        .ok_or("Expected a Protobuf Any @type URL")?;
    any.parent_pool()
        .get_message_by_name(name)
        .ok_or_else(|| format!("Unknown Protobuf Any message '{name}'"))
}

// DynamicMessage accepts partial proto2 messages. Check populated submessages,
// including those in maps, repeated fields and the opaque bytes of Any.
fn check_required(message: &DynamicMessage, depth: usize) -> Result<(), String> {
    fn nested(value: &ProtoValue, depth: usize) -> Result<(), String> {
        match value {
            ProtoValue::Message(message) => check_required(message, depth + 1),
            ProtoValue::List(values) => values.iter().try_for_each(|v| nested(v, depth)),
            ProtoValue::Map(values) => values.values().try_for_each(|v| nested(v, depth)),
            _ => Ok(()),
        }
    }

    // Each unpack starts a fresh prost decoder. Bound the whole traversal.
    if depth > 100 {
        return Err("Protobuf message nesting exceeds 100 levels".into());
    }
    let desc = message.descriptor();
    if desc.full_name() == "google.protobuf.Any" {
        let url = message.get_field_by_name("type_url");
        let embedded = any_type(&desc, url.as_deref().and_then(ProtoValue::as_str))?;
        let value = message.get_field_by_name("value");
        let bytes = value
            .as_deref()
            .and_then(ProtoValue::as_bytes)
            .ok_or("Invalid Protobuf Any value")?;
        let child = DynamicMessage::decode(embedded, bytes.clone())
            .map_err(|e| format!("Cannot decode Protobuf Any value: {e}"))?;
        return check_required(&child, depth + 1);
    }
    for field in desc.fields().filter(|field| field.is_required()) {
        if !message.has_field(&field) {
            return Err(format!(
                "Missing required Protobuf field {}",
                field.full_name()
            ));
        }
    }
    message
        .fields()
        .try_for_each(|(_, value)| nested(value, depth))
}

// ProtoJSON accepts integral decimals and exponents. Keep them exact until
// prost checks the field's signedness and width. Never expand a large exponent.
fn decimal_integer(text: &str) -> Option<String> {
    let (base, exponent) = text.split_once(['e', 'E']).unwrap_or((text, "0"));
    let fraction = base.split_once('.').map_or(0, |(_, s)| s.len());
    let digits = base.replace('.', "");
    let significant = digits.trim_end_matches('0');
    if matches!(significant, "" | "-") {
        return Some("0".into());
    }
    let zeros = digits.len() - significant.len();
    let shift = i64::from(exponent.parse::<i32>().ok()?) + zeros as i64 - fraction as i64;
    // A nonzero u64 has at most 19 trailing zeros.
    (0..20)
        .contains(&shift)
        .then(|| format!("{significant}{}", "0".repeat(shift as usize)))
}

fn integer_kind(kind: &Kind) -> bool {
    match kind {
        Kind::Int32
        | Kind::Sint32
        | Kind::Uint32
        | Kind::Fixed32
        | Kind::Sfixed32
        | Kind::Int64
        | Kind::Sint64
        | Kind::Uint64
        | Kind::Fixed64
        | Kind::Sfixed64 => true,
        Kind::Message(m) => matches!(
            m.full_name(),
            "google.protobuf.Int32Value"
                | "google.protobuf.UInt32Value"
                | "google.protobuf.Int64Value"
                | "google.protobuf.UInt64Value"
        ),
        _ => false,
    }
}

// serde_json's arbitrary_precision mode exposes non-canonical decimals (e.g.
// 1.20) as private maps to other deserializers. For integer fields, ProtoJSON
// also accepts quoted numbers. Validate their syntax before shifting digits.
fn normalize_decimals(value: &mut Value, kind: &Kind) -> Result<(), String> {
    if let Value::String(text) = value {
        if integer_kind(kind) {
            *value = Value::Number(
                text.parse()
                    .map_err(|e| format!("Invalid Protobuf integer: {e}"))?,
            );
        }
    }
    match value {
        Value::Number(n) if n.as_str().contains(['.', 'E', 'e']) => {
            if integer_kind(kind) {
                *value = Value::String(
                    decimal_integer(n.as_str())
                        .ok_or_else(|| format!("Expected a Protobuf integer in range: {n}"))?,
                );
            } else {
                *n = n
                    .as_f64()
                    .and_then(serde_json::Number::from_f64)
                    .ok_or_else(|| format!("Number out of range: {n}"))?;
            }
        }
        Value::Array(items) => items
            .iter_mut()
            .try_for_each(|v| normalize_decimals(v, kind))?,
        Value::Object(fields) => {
            // Any inlines the payload fields, including their integer types.
            // Resolve the final URL component in the same pool as prost.
            if let Some(any) = kind
                .as_message()
                .filter(|m| m.full_name() == "google.protobuf.Any")
            {
                let embedded = any_type(any, fields.get("@type").and_then(Value::as_str))?;
                // Any containing another Any puts that message under "value".
                let payload = if embedded.full_name() == "google.protobuf.Any" {
                    fields
                        .get_mut("value")
                        .ok_or("Missing nested Protobuf Any value")?
                } else {
                    value
                };
                return normalize_decimals(payload, &Kind::Message(embedded));
            }
            for (name, v) in fields {
                let field = kind.as_message().and_then(|m| {
                    if m.is_map_entry() {
                        Some(m.map_entry_value_field())
                    } else {
                        m.get_field_by_json_name(name)
                            .or_else(|| m.get_field_by_name(name))
                    }
                });
                let child = field.map_or(Kind::Double, |f| f.kind());
                normalize_decimals(v, &child)?;
            }
        }
        _ => {}
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn avro_checks_float_range_inside_containers() {
        let schema = Schema::Avro(Box::new(AvroSchema::parse_str(r#"{
            "type":"record","name":"Sample","fields":[
                {"name":"values","type":{"type":"array","items":{"type":"map","values":["null","float"]}}}
            ]
        }"#).unwrap()));
        let encode = |v| schema.encode(format!(r#"{{"values":[{{"k":{v}}}]}}"#).into_bytes(), None);
        assert!(encode("1.25").is_ok());
        assert!(encode("-1e40").unwrap_err().contains("out of range"));
    }

    #[test]
    fn protobuf_any_preserves_proto2_required_field_presence() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("event.proto");
        std::fs::write(
            &path,
            r#"syntax = "proto2";
            import "google/protobuf/any.proto";
            message Child { required int64 id = 1; }
            message Event { optional google.protobuf.Any a = 1; }"#,
        )
        .unwrap();
        let schema = Schema::Protobuf(protobuf_type(&path, "Event").unwrap());
        let encode = |s: &str| schema.encode(s.as_bytes().to_vec(), None);
        for invalid in [
            r#"{"a":{"@type":"type.googleapis.com/Child"}}"#,
            r#"{"a":{"@type":"type.googleapis.com/google.protobuf.Any","value":{"@type":"x/Child"}}}"#,
        ] {
            assert!(encode(invalid).unwrap_err().contains("Child.id"));
        }
        // Event.a holds an Any with type_url "x/Child" and an empty value.
        let error = schema.decode(b"\x0a\x09\x0a\x07x/Child").unwrap_err();
        assert!(error.contains("Child.id"), "{error}");
        let bytes = encode(r#"{"a":{"@type":"type.googleapis.com/Child","id":0}}"#).unwrap();
        let json: Value = serde_json::from_str(&schema.decode(&bytes).unwrap().unwrap()).unwrap();
        assert_eq!(json["a"]["id"], "0");

        // Each level is a separate decoder and cannot rely on prost's own limit.
        let schema = Schema::Protobuf(protobuf_type(&path, "google.protobuf.Any").unwrap());
        let mut bytes = b"\x0a\x07x/Child\x12\x02\x08\x00".to_vec();
        for _ in 0..101 {
            bytes = prost_reflect::prost_types::Any {
                type_url: "x/google.protobuf.Any".into(),
                value: bytes,
            }
            .encode_to_vec();
        }
        assert!(schema.decode(&bytes).unwrap_err().contains("nesting"));
    }

    #[test]
    fn protobuf_any_uses_the_embedded_message_for_integer_fields() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("event.proto");
        std::fs::write(
            &path,
            r#"
            syntax = "proto3";
            package sensor;
            import "google/protobuf/any.proto";
            import "google/protobuf/wrappers.proto";
            message Reading { uint64 id = 1; string value = 2; }
            message Event { google.protobuf.Any reading = 1; }
        "#,
        )
        .unwrap();
        let schema = Schema::Protobuf(protobuf_type(&path, "sensor.Event").unwrap());
        let encode =
            |reading: &str| schema.encode(format!(r#"{{"reading":{reading}}}"#).into_bytes(), None);
        let body = encode(
            r#"{"@type":"type.googleapis.com/sensor.Reading","id":9007199254740993.0,"value":"1.23e2"}"#,
        ).unwrap();
        let decoded = schema.decode(&body).unwrap().unwrap();
        let fields: Value = serde_json::from_str(&decoded).unwrap();
        assert_eq!(fields["reading"]["id"], "9007199254740993");
        assert_eq!(fields["reading"]["value"], "1.23e2");
        let quoted = encode(
            r#"{"id":"9.007199254740993e15","@type":"type.googleapis.com/sensor.Reading","value":"1.23e2"}"#,
        ).unwrap();
        assert_eq!(body, quoted);

        let nested = encode(r#"{
            "@type":"type.googleapis.com/google.protobuf.Any",
            "value":{"@type":"example.org/types/google.protobuf.UInt64Value","value":9007199254740993.0}
        }"#).unwrap();
        let decoded = schema.decode(&nested).unwrap().unwrap();
        let fields: Value = serde_json::from_str(&decoded).unwrap();
        assert_eq!(fields["reading"]["value"]["value"], "9007199254740993");
        for invalid in [
            r#"{"@type":"type.googleapis.com/sensor.Reading","id":18446744073709551616.0}"#,
            r#"{"@type":"type.googleapis.com/sensor.Reading","id":1.0000000000000000001}"#,
            r#"{"@type":"type.googleapis.com/sensor.Unknown","id":9007199254740993.0}"#,
            r#"{"@type":"type.googleapis.com/google.protobuf.Any"}"#,
            r#"{"id":9007199254740993.0}"#,
        ] {
            assert!(encode(invalid).is_err(), "{invalid}");
        }
    }

    #[test]
    fn protobuf_decimals_follow_the_field_type() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("numbers.proto");
        std::fs::write(
            &path,
            r#"
            syntax = "proto3";
            import "google/protobuf/wrappers.proto";
            message Numbers {
                repeated sint64 signed_ids = 1;
                map<string, fixed64> counts = 2;
                google.protobuf.UInt64Value wrapped = 3;
                double reading = 4;
                string label = 5;
            }
        "#,
        )
        .unwrap();
        let schema = Schema::Protobuf(protobuf_type(&path, "Numbers").unwrap());
        let encode = |s: &str| schema.encode(s.as_bytes().to_vec(), None);
        let body = encode(
            r#"{
            "signedIds": [-0, -0.0, 1.23e2, -9.223372036854775808e18],
            "counts": {"id": 18446744073709551615.0},
            "wrapped": 9007199254740993.0, "reading": 1.20, "label": "1.23e2"
        }"#,
        )
        .unwrap();
        let quoted = encode(
            r#"{
            "signedIds": ["-0", "-0.0", "1.23E+2", "-9.223372036854775808e18"],
            "counts": {"id": "18446744073709551615.0"},
            "wrapped": "9.007199254740993e15", "reading": 1.20, "label": "1.23e2"
        }"#,
        )
        .unwrap();
        assert_eq!(quoted, body);
        let decoded = schema.decode(&body).unwrap().unwrap();
        let fields: Value = serde_json::from_str(&decoded).unwrap();
        assert_eq!(
            fields["signedIds"],
            serde_json::json!(["0", "0", "123", "-9223372036854775808"])
        );
        assert_eq!(fields["counts"]["id"], "18446744073709551615");
        assert_eq!(fields["wrapped"], "9007199254740993");
        assert_eq!(fields["reading"], 1.2);
        assert_eq!(fields["label"], "1.23e2");
        for number in [
            "1e2147483647",
            "1e-99999999999999999999",
            "-9223372036854775809.0",
            "1.0000000000000000001",
        ] {
            for token in [number.to_string(), format!(r#""{number}""#)] {
                assert!(
                    encode(&format!(r#"{{"signed_ids":[{token}]}}"#)).is_err(),
                    "{token}"
                );
            }
        }
    }

    #[test]
    fn protobuf_quoted_integers_require_a_complete_number() {
        for invalid in [
            "", " ", " 1e2", "1e2 ", "1.2.3e2", "0e", "0e+", "1.0e2e0", "1.", ".0", "01e2", "+1e2",
            "NaN", "Infinity",
        ] {
            let mut value = Value::String(invalid.into());
            assert!(
                normalize_decimals(&mut value, &Kind::Uint64).is_err(),
                "{invalid:?}"
            );
            let mut label = Value::String(invalid.into());
            normalize_decimals(&mut label, &Kind::String).unwrap();
            assert_eq!(label, invalid);
        }
    }
}
