//! The script-facing JSON representation of a received publication.
use flowsdk::{mqtt_client::MqttMessage, mqtt_serde::mqttv5::Property};
use serde::Serialize;
use serde_json::{json, Map, Value};

// Serialize the slice directly. A Value per byte is particularly costly
// with arbitrary-precision JSON numbers and large binary messages.
#[derive(Serialize)]
struct Buffer<'a> {
    #[serde(rename = "type")]
    kind: &'static str,
    data: &'a [u8],
}

fn buffer(data: &[u8]) -> Buffer<'_> {
    Buffer {
        kind: "Buffer",
        data,
    }
}

fn append(map: &mut Map<String, Value>, key: &str, value: Value) {
    match map.get_mut(key) {
        None => {
            map.insert(key.to_owned(), value);
        }
        Some(Value::Array(values)) => values.push(value),
        Some(first) => *first = Value::Array(vec![first.take(), value]),
    }
}

pub fn user_properties(properties: &[Property]) -> Option<Value> {
    let mut users = Map::new();
    for property in properties {
        if let Property::UserProperty(key, value) = property {
            append(&mut users, key, json!(value));
        }
    }
    (!users.is_empty()).then_some(Value::Object(users))
}

pub(crate) fn properties(props: &[Property]) -> Value {
    let mut fields = Map::new();
    for prop in props {
        let (name, value) = match prop {
            Property::ContentType(v) => ("contentType", json!(v)),
            Property::PayloadFormatIndicator(v) => ("payloadFormatIndicator", json!(*v != 0)),
            Property::MessageExpiryInterval(v) => ("messageExpiryInterval", json!(v)),
            Property::ResponseTopic(v) => ("responseTopic", json!(v)),
            Property::CorrelationData(v) => ("correlationData", json!(buffer(v))),
            Property::TopicAlias(v) => ("topicAlias", json!(v)),
            Property::SubscriptionIdentifier(id) => ("subscriptionIdentifier", json!(id)),
            _ => continue,
        };
        append(&mut fields, name, value);
    }
    if let Some(users) = user_properties(props) {
        fields.insert("userProperties".into(), users);
    }
    Value::Object(fields)
}

pub(crate) fn varint_len(n: usize) -> usize {
    match n {
        0..=127 => 1,
        128..=16_383 => 2,
        16_384..=2_097_151 => 3,
        _ => 4,
    }
}

pub(crate) fn publish_remaining_length(
    topic: &str,
    payload_len: usize,
    qos: u8,
    properties: &[Property],
    v5: bool,
) -> usize {
    let mut len = 2 + topic.len() + if qos > 0 { 2 } else { 0 } + payload_len;
    if v5 {
        let props: usize = properties
            .iter()
            .map(|prop| match prop {
                Property::PayloadFormatIndicator(_) => 2,
                Property::MessageExpiryInterval(_) => 5,
                Property::TopicAlias(_) => 3,
                Property::ResponseTopic(t) | Property::ContentType(t) => 3 + t.len(),
                Property::CorrelationData(d) => 3 + d.len(),
                Property::UserProperty(key, value) => 5 + key.len() + value.len(),
                Property::SubscriptionIdentifier(id) => 1 + varint_len(*id as usize),
                _ => 0,
            })
            .sum();
        len += varint_len(props) + props;
    }
    len
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Packet<'a> {
    cmd: &'static str,
    retain: bool,
    qos: u8,
    dup: bool,
    topic: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    length: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    payload: Option<Buffer<'a>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    message_id: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    properties: Option<Value>,
}

fn publish(m: &MqttMessage, v5: bool, include_payload: bool) -> Packet<'_> {
    // FlowSDK resolves aliases before delivery. The original wire topic length
    // is unavailable in this case, so do not invent a remaining length.
    let alias = m
        .properties
        .iter()
        .any(|p| matches!(p, Property::TopicAlias(_)));
    Packet {
        cmd: "publish",
        retain: m.retain,
        qos: m.qos,
        dup: m.dup,
        topic: &m.topic_name,
        length: (!alias).then(|| {
            publish_remaining_length(&m.topic_name, m.payload.len(), m.qos, &m.properties, v5)
        }),
        payload: include_payload.then(|| buffer(&m.payload)),
        message_id: m.packet_id,
        properties: (!m.properties.is_empty()).then(|| properties(&m.properties)),
    }
}

pub fn verbose(m: &MqttMessage, v5: bool) -> String {
    serde_json::to_string(&publish(m, v5, false)).unwrap()
}

pub fn clean(m: &MqttMessage, v5: bool, decoded: Option<&str>) -> String {
    #[derive(Serialize)]
    #[serde(untagged)]
    enum Payload<'a> {
        Text(&'a str),
        Binary(Buffer<'a>),
    }
    #[derive(Serialize)]
    struct Message<'a> {
        topic: &'a str,
        payload: Payload<'a>,
        packet: Packet<'a>,
    }

    serde_json::to_string_pretty(&Message {
        topic: &m.topic_name,
        payload: match decoded {
            Some(text) => Payload::Text(text),
            None => Payload::Binary(buffer(&m.payload)),
        },
        packet: publish(m, v5, true),
    })
    .unwrap()
}

pub fn clean_batch(
    m: &MqttMessage,
    v5: bool,
    decoded: &crate::batch::Decoded<'_>,
    items: &[crate::batch::display::Item<'_>],
) -> String {
    #[derive(Serialize)]
    struct Message<'a> {
        topic: &'a str,
        #[serde(skip_serializing_if = "Option::is_none")]
        payload: Option<String>,
        packet: Packet<'a>,
        batch: Value,
    }
    let mut batch = json!({"carrier":decoded.carrier, "logicalTopic":decoded.logical_topic});
    if let Some(count) = decoded.count {
        batch["count"] = json!(count);
    }
    let payload = if let Err(error) = &decoded.items {
        let preview = &m.payload[..m.payload.len().min(1024)];
        batch["error"] = json!(error);
        batch["rawPreviewEncoding"] = json!("hex");
        batch["rawPreviewBytes"] = json!(preview.len());
        batch["rawPreviewTruncated"] = json!(preview.len() < m.payload.len());
        Some(preview.iter().map(|b| format!("{b:02x}")).collect())
    } else {
        batch["items"] = json!(items);
        None
    };
    serde_json::to_string_pretty(&Message {
        topic: &m.topic_name,
        payload,
        packet: publish(m, v5, true),
        batch,
    })
    .unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserve_repeated_user_properties_including_empty_values() {
        let props = [
            Property::UserProperty("a".into(), "".into()),
            Property::UserProperty("b".into(), "one".into()),
            Property::UserProperty("a".into(), "two".into()),
        ];
        assert_eq!(
            user_properties(&props),
            Some(json!({"a": ["", "two"], "b": "one"}))
        );
    }

    #[test]
    fn wire_length_includes_the_variable_length_property_size() {
        let m = MqttMessage::new_with_prop(
            1,
            "a".into(),
            Some(7),
            vec![b'b'],
            true,
            false,
            vec![
                Property::SubscriptionIdentifier(1),
                Property::CorrelationData(vec![0; 128]),
                Property::SubscriptionIdentifier(128),
            ],
        );
        let packet = serde_json::to_value(publish(&m, true, true)).unwrap();
        assert_eq!(packet["length"], 144);
        assert_eq!(
            packet["properties"]["subscriptionIdentifier"],
            json!([1, 128])
        );
        assert_eq!(packet["payload"], json!({"type":"Buffer","data":[98]}));
    }

    #[test]
    fn clean_output_keeps_raw_bytes_separate_from_display_text() {
        let m = MqttMessage::new_with_prop(
            0,
            "a".into(),
            None,
            vec![0, 128, 255],
            false,
            false,
            vec![],
        );
        let raw = json!({"type":"Buffer","data":[0,128,255]});
        let packet = json!({"cmd":"publish","retain":false,"qos":0,"dup":false,
            "topic":"a","length":7,"payload":raw});
        for (text, shown) in [(None, raw), (Some("0080ff"), json!("0080ff"))] {
            let expected = json!({"topic":"a","payload":shown,"packet":packet});
            assert_eq!(
                clean(&m, true, text),
                serde_json::to_string_pretty(&expected).unwrap()
            );
        }
        assert_eq!(
            verbose(&m, false),
            r#"{"cmd":"publish","retain":false,"qos":0,"dup":false,"topic":"a","length":6}"#
        );
    }
}
