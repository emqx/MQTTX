//! The objects mqtt-packet passes to the Node edition's message handler.
use crate::inspect::Value;
use flowsdk::{mqtt_client::MqttMessage, mqtt_serde::mqttv5::Property};
use std::collections::HashMap;
use Value::{Array, Bool, Buffer, Number, Object, String as Text};

/// mqtt-packet combines repeated keys. JS Object.entries enumerates integer
/// indices first and the remaining names in order of first occurrence.
fn group_properties(properties: &[Property]) -> Vec<(&str, Vec<&str>)> {
    let mut groups: Vec<(&str, Vec<&str>)> = Vec::new();
    let mut indices = HashMap::new();
    for property in properties {
        let Property::UserProperty(key, value) = property else {
            continue;
        };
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

pub fn user_properties(properties: &[Property]) -> Option<Value<'_>> {
    let groups = group_properties(properties);
    if groups.is_empty() {
        return None;
    }
    Some(Array(
        groups
            .into_iter()
            .flat_map(|(key, values)| {
                values
                    .into_iter()
                    .map(move |value| Object("", vec![("key", Text(key)), ("value", Text(value))]))
            })
            .collect(),
    ))
}

fn properties(props: &[Property]) -> Value<'_> {
    let mut fields = Vec::new();
    let mut seen_users = false;
    let mut seen_ids = false;
    for prop in props {
        let field = match prop {
            Property::ContentType(v) => ("contentType", Text(v)),
            Property::PayloadFormatIndicator(v) => ("payloadFormatIndicator", Bool(*v != 0)),
            Property::MessageExpiryInterval(v) => ("messageExpiryInterval", Number((*v).into())),
            Property::ResponseTopic(v) => ("responseTopic", Text(v)),
            Property::CorrelationData(v) => ("correlationData", Buffer(v)),
            Property::TopicAlias(v) => ("topicAlias", Number((*v).into())),
            Property::UserProperty(..) if !seen_users => {
                seen_users = true;
                let users = group_properties(props)
                    .into_iter()
                    .map(|(key, values)| {
                        let value = match values.as_slice() {
                            [v] => Text(v),
                            _ => Array(values.into_iter().map(Text).collect()),
                        };
                        (key, value)
                    })
                    .collect();
                ("userProperties", Object("[Object: null prototype] ", users))
            }
            Property::SubscriptionIdentifier(id) if !seen_ids => {
                seen_ids = true;
                let ids: Vec<_> = props
                    .iter()
                    .filter_map(|p| match p {
                        Property::SubscriptionIdentifier(i) => Some(Number((*i).into())),
                        _ => None,
                    })
                    .collect();
                let value = if ids.len() == 1 {
                    Number((*id).into())
                } else {
                    Array(ids)
                };
                ("subscriptionIdentifier", value)
            }
            _ => continue,
        };
        fields.push(field);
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

pub fn publish(m: &MqttMessage, v5: bool) -> Value<'_> {
    let length = publish_remaining_length(&m.topic_name, m.payload.len(), m.qos, &m.properties, v5);
    let mut fields = vec![
        ("cmd", Text("publish")),
        ("retain", Bool(m.retain)),
        ("qos", Number(m.qos.into())),
        ("dup", Bool(m.dup)),
        ("length", Number(length as u64)),
        ("topic", Text(&m.topic_name)),
        ("payload", Buffer(&m.payload)),
    ];
    if let Some(id) = m.packet_id {
        fields.push(("messageId", Number(id.into())));
    }
    if !m.properties.is_empty() {
        fields.push(("properties", properties(&m.properties)));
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
        .map(|(k, v)| Property::UserProperty(k.into(), v.into()));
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
