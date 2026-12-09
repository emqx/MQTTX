//! The objects mqtt-packet passes to the Node edition's message handler.
use crate::{client::Message, inspect::Value};
use rumqttc::v5::mqttbytes::v5::PublishProperties;
use std::collections::HashMap;
use Value::{Array, Bool, Buffer, Number, Object, String as Text};

/// mqtt-packet combines repeated keys. JS Object.entries enumerates integer
/// indices first and the remaining names in order of first occurrence.
fn group_properties(pairs: &[(String, String)]) -> Vec<(&str, Vec<&str>)> {
    let mut groups: Vec<(&str, Vec<&str>)> = Vec::new();
    let mut indices = HashMap::new();
    for (key, value) in pairs {
        let i = *indices.entry(key).or_insert_with(|| {
            groups.push((key, Vec::new()));
            groups.len() - 1
        });
        let values = &mut groups[i].1;
        // The parser checks the truthiness of the previous value; "" is falsy.
        if values.as_slice() == [""] {
            values.clear();
        }
        values.push(value);
    }
    groups.sort_by_key(|(key, _)| {
        key.parse::<u32>()
            .ok()
            .filter(|n| n.to_string() == *key)
            .unwrap_or(u32::MAX)
    });
    groups
}

pub fn user_properties(pairs: &[(String, String)]) -> Value<'_> {
    Array(
        group_properties(pairs)
            .into_iter()
            .flat_map(|(key, values)| {
                values
                    .into_iter()
                    .map(move |value| Object("", vec![("key", Text(key)), ("value", Text(value))]))
            })
            .collect(),
    )
}

fn properties<'a>(p: &'a PublishProperties, order: &[&str]) -> Value<'a> {
    // The fallback for decoders exposing only typed fields is EMQX 6.3.3's order.
    let mut fields = Vec::new();
    if let Some(v) = &p.content_type {
        fields.push(("contentType", Text(v)));
    }
    if !p.user_properties.is_empty() {
        let users = group_properties(&p.user_properties)
            .into_iter()
            .map(|(key, values)| {
                let value = match values.as_slice() {
                    [v] => Text(v),
                    _ => Array(values.into_iter().map(Text).collect()),
                };
                (key, value)
            })
            .collect();
        fields.push(("userProperties", Object("[Object: null prototype] ", users)));
    }
    if let Some(v) = p.payload_format_indicator {
        fields.push(("payloadFormatIndicator", Bool(v != 0)));
    }
    if let Some(v) = p.message_expiry_interval {
        fields.push(("messageExpiryInterval", Number(v.into())));
    }
    if let Some(v) = &p.response_topic {
        fields.push(("responseTopic", Text(v)));
    }
    if let Some(v) = &p.correlation_data {
        fields.push(("correlationData", Buffer(v)));
    }
    if let Some(v) = p.topic_alias {
        fields.push(("topicAlias", Number(v.into())));
    }
    match p.subscription_identifiers.as_slice() {
        [] => {}
        [one] => fields.push(("subscriptionIdentifier", Number(*one as u64))),
        many => fields.push((
            "subscriptionIdentifier",
            Array(many.iter().map(|n| Number(*n as u64)).collect()),
        )),
    }
    if !order.is_empty() {
        fields.sort_by_key(|(name, _)| order.iter().position(|key| key == name));
    }
    Object("", fields)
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
    properties: Option<&PublishProperties>,
    v5: bool,
) -> usize {
    let mut len = 2 + topic.len() + if qos > 0 { 2 } else { 0 } + payload_len;
    if v5 {
        let props = properties.map_or(0, |p| {
            p.payload_format_indicator.map_or(0, |_| 2)
                + p.message_expiry_interval.map_or(0, |_| 5)
                + p.topic_alias.map_or(0, |_| 3)
                + p.response_topic.as_ref().map_or(0, |t| 3 + t.len())
                + p.correlation_data.as_ref().map_or(0, |d| 3 + d.len())
                + p.user_properties
                    .iter()
                    .map(|(k, v)| 5 + k.len() + v.len())
                    .sum::<usize>()
                + p.subscription_identifiers
                    .iter()
                    .map(|i| 1 + varint_len(*i))
                    .sum::<usize>()
                + p.content_type.as_ref().map_or(0, |t| 3 + t.len())
        });
        len += varint_len(props) + props;
    }
    len
}

pub fn publish(m: &Message, v5: bool) -> Value<'_> {
    let length = publish_remaining_length(&m.topic, m.payload.len(), m.qos, m.properties.as_ref(), v5);
    let mut fields = vec![
        ("cmd", Text("publish")),
        ("retain", Bool(m.retain)),
        ("qos", Number(m.qos.into())),
        ("dup", Bool(m.dup)),
        ("length", Number(length as u64)),
        ("topic", Text(&m.topic)),
        ("payload", Buffer(&m.payload)),
    ];
    if m.qos > 0 {
        fields.push(("messageId", Number(m.pkid.into())));
    }
    if let Some(p) = &m.properties {
        fields.push(("properties", properties(p, &m.property_order)));
    }
    Object("Packet ", fields)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn duplicate_and_indexed_user_properties_follow_js_enumeration() {
        let pairs = [
            ("z", "one"),
            ("5", "five"),
            ("a", ""),
            ("2", "two"),
            ("z", "again"),
            ("a", "new"),
        ]
        .map(|(k, v)| (k.into(), v.into()));
        assert_eq!(
            group_properties(&pairs),
            [
                ("2", vec!["two"]),
                ("5", vec!["five"]),
                ("z", vec!["one", "again"]),
                ("a", vec!["new"])
            ]
        );
    }

    #[test]
    fn wire_length_includes_the_variable_length_property_size() {
        let m = Message {
            topic: "a".into(),
            qos: 1,
            retain: true,
            dup: false,
            pkid: 7,
            payload: bytes::Bytes::from_static(b"b"),
            property_order: vec!["subscriptionIdentifier", "correlationData"],
            properties: Some(PublishProperties {
                correlation_data: Some(vec![0; 128].into()),
                subscription_identifiers: vec![1, 128],
                ..Default::default()
            }),
        };
        let packet = publish(&m, true).json();
        assert_eq!(packet["length"], 144);
        let property_keys: Vec<_> = packet["properties"].as_object().unwrap().keys().collect();
        assert_eq!(property_keys, ["subscriptionIdentifier", "correlationData"]);
        assert_eq!(
            packet["properties"]["subscriptionIdentifier"],
            serde_json::json!([1, 128])
        );
        let keys: Vec<_> = packet
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        assert_eq!(
            keys,
            [
                "cmd",
                "retain",
                "qos",
                "dup",
                "length",
                "topic",
                "payload",
                "messageId",
                "properties"
            ]
        );
    }
}
