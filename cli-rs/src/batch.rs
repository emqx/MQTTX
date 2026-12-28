//! MQTT-BATCH v1. One MQTT PUBLISH carries a sequence of VBI-prefixed items.
pub mod display;
pub mod publish;
use crate::{cli::Common, client, packet};
use clap::Args;
use flowsdk::{mqtt_client::MqttMessage, mqtt_serde::mqttv5::Property};
use regex::bytes::{Regex, RegexBuilder};

#[derive(Args, Debug, Clone, Copy)]
pub struct Limits {
    #[arg(long, value_name = "NUMBER", default_value_t = 100, value_parser = clap::value_parser!(u16).range(1..), help = "maximum items per batch (1-65535)")]
    pub batch_max_items: u16,
    #[arg(long, value_name = "SIZE", default_value_t = 65536, value_parser = clap::value_parser!(u32).range(1024..=1048576), help = "maximum batch payload bytes including VBI prefixes (1024-1048576)")]
    pub batch_max_bytes: u32,
}

pub const PROTOCOL: Limits = Limits {
    batch_max_items: u16::MAX,
    batch_max_bytes: 268_435_455,
};

pub fn separator(pattern: &str) -> Result<Regex, String> {
    let regex = RegexBuilder::new(pattern)
        .unicode(false)
        .build()
        .map_err(|e| format!("Invalid --split expression: {e}"))?;
    if regex.is_match(b"") {
        return Err("--split must match a non-empty delimiter.".into());
    }
    Ok(regex)
}

// A word boundary can match zero bytes in a nonempty input even if it
// doesn't match the empty string. Check actual matches before connecting.
pub fn record_count(separator: &Regex, data: &[u8]) -> Result<u64, String> {
    let mut count = 1;
    for delimiter in separator.find_iter(data) {
        if delimiter.is_empty() {
            return Err("--split must match a non-empty delimiter.".into());
        }
        count += 1;
    }
    Ok(count)
}

fn markers(properties: &[Property]) -> bool {
    properties.iter().any(
        |p| matches!(p, Property::UserProperty(k, _) if k == "batch-size" || k == "batch-format"),
    )
}

fn values<'a>(properties: &'a [Property], key: &'a str) -> impl Iterator<Item = &'a str> {
    properties.iter().filter_map(move |p| match p {
        Property::UserProperty(k, value) if k == key => Some(value.as_str()),
        _ => None,
    })
}

fn single<'a>(properties: &'a [Property], key: &'a str) -> Option<&'a str> {
    let mut iter = values(properties, key);
    let first = iter.next()?;
    iter.next().is_none().then_some(first)
}

fn topic_carrier(topic: &str) -> bool {
    topic == "$batch" || topic.starts_with("$batch/")
}

fn valid_topic(topic: &str, v5: bool) -> bool {
    !topic.is_empty()
        && topic.len() <= u16::MAX as usize
        && !topic.contains(['\0', '#', '+'])
        && if v5 {
            !topic_carrier(topic)
        } else {
            !topic.starts_with('$')
        }
}

fn validate(common: &Common, qos: &[u8]) -> Result<(), String> {
    if qos.contains(&2) {
        return Err("Batch publishing requires QoS 0 or 1.".into());
    }
    if let Some(topic) = &common.will_topic {
        if topic_carrier(topic)
            || (common.mqtt_version.starts_with('5')
                && markers(&client::user_properties(&common.will_user_properties)?))
        {
            return Err("Batch messages cannot be used as Wills.".into());
        }
    }
    Ok(())
}

pub fn validate_subscription(common: &Common, qos: &[u8], topics: &[String]) -> Result<(), String> {
    validate(common, qos)?;
    if !common.mqtt_version.starts_with('5') && topics.iter().any(|s| !s.starts_with("$batch/")) {
        crate::log::info("Note: MQTT 3.1.1 batches arrive on $batch/+/<filter>; this filter will not receive them.");
    }
    Ok(())
}

fn parse_topic(topic: &str) -> Result<(&str, &str), &'static str> {
    topic
        .strip_prefix("$batch/")
        .and_then(|s| s.split_once('/'))
        .filter(|(_, logical)| topic.len() <= u16::MAX as usize && valid_topic(logical, false))
        .ok_or("INVALID_BATCH_TOPIC")
}

fn parse_count(text: &str) -> Result<u16, &'static str> {
    text.parse::<u16>()
        .ok()
        .filter(|_| !text.starts_with(['0', '+']))
        .ok_or("INVALID_BATCH_COUNT")
}

fn metadata(m: &MqttMessage, topic: bool) -> Result<(&str, u16), &'static str> {
    if m.qos == 2 {
        return Err("UNSUPPORTED_BATCH_QOS");
    }
    let props = &m.properties;
    let (count, logical) = if topic {
        parse_topic(&m.topic_name)?
    } else {
        let format = single(props, "batch-format").ok_or("INVALID_BATCH_MARKERS")?;
        let size = single(props, "batch-size").ok_or("INVALID_BATCH_MARKERS")?;
        if format != "v1" {
            return Err("UNSUPPORTED_BATCH_FORMAT");
        }
        (size, m.topic_name.as_str())
    };
    if props
        .iter()
        .any(|p| matches!(p, Property::PayloadFormatIndicator(n) if *n != 0))
        || (topic && (m.retain || markers(props)))
    {
        return Err("INVALID_BATCH_METADATA");
    }
    Ok((logical, parse_count(count)?))
}

fn append(buf: &mut Vec<u8>, item: &[u8]) {
    let mut size = item.len();
    while size >= 128 {
        buf.push((size as u8 & 0x7f) | 0x80);
        size >>= 7;
    }
    buf.push(size as u8);
    buf.extend_from_slice(item);
}

fn frame<'a>(payload: &mut &'a [u8]) -> Result<&'a [u8], &'static str> {
    let mut size = 0;
    for shift in [0, 7, 14, 21] {
        let (&byte, rest) = payload.split_first().ok_or("INVALID_ITEM_LENGTH")?;
        *payload = rest;
        size |= usize::from(byte & 0x7f) << shift;
        if byte < 128 {
            if shift > 0 && byte == 0 {
                return Err("INVALID_ITEM_LENGTH");
            }
            let (body, rest) = payload.split_at_checked(size).ok_or("TRUNCATED_ITEM")?;
            *payload = rest;
            return Ok(body);
        }
    }
    Err("INVALID_ITEM_LENGTH")
}

fn frames(
    mut payload: &[u8],
    count: u16,
    limits: Limits,
    collect: bool,
) -> Result<Vec<&[u8]>, &'static str> {
    if count > limits.batch_max_items || payload.len() > limits.batch_max_bytes as usize {
        return Err("BATCH_LIMIT_EXCEEDED");
    }
    if usize::from(count) > payload.len() {
        return Err("BATCH_COUNT_MISMATCH");
    }
    let mut items = Vec::with_capacity(if collect { count as usize } else { 0 });
    for _ in 0..count {
        if payload.is_empty() {
            return Err("BATCH_COUNT_MISMATCH");
        }
        let item = frame(&mut payload)?;
        if collect {
            items.push(item);
        }
    }
    if !payload.is_empty() {
        return Err("BATCH_COUNT_MISMATCH");
    }
    Ok(items)
}

pub struct Decoded<'a> {
    pub carrier: &'static str,
    pub logical_topic: &'a str,
    pub count: Option<u16>,
    pub items: Result<Vec<&'a [u8]>, &'static str>,
}

// Validate the entire payload before allowing any file writes or item delivery.
// Benchmarks validate the same frames without allocating a vector of items.
pub fn decode(m: &MqttMessage, v5: bool, limits: Limits, collect: bool) -> Option<Decoded<'_>> {
    let topic = topic_carrier(&m.topic_name);
    if !(topic || v5 && markers(&m.properties)) {
        return None;
    }
    let carrier = if topic { "topic" } else { "property" };
    Some(match metadata(m, topic) {
        Ok((logical_topic, count)) => Decoded {
            carrier,
            logical_topic,
            count: Some(count),
            items: frames(&m.payload, count, limits, collect),
        },
        Err(error) => Decoded {
            carrier,
            logical_topic: &m.topic_name,
            count: None,
            items: Err(error),
        },
    })
}

fn frame_size(item: &[u8]) -> usize {
    packet::varint_len(item.len()) + item.len()
}

#[cfg(test)]
mod tests;
