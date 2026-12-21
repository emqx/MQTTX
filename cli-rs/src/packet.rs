//! The script-facing JSON representation of a received publication.
use flowsdk::{mqtt_client::MqttMessage, mqtt_serde::mqttv5::Property};
use serde_json::{json, Map, Value};

pub fn buffer(bytes: &[u8]) -> Value {
    json!({ "type": "Buffer", "data": bytes })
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

fn properties(props: &[Property]) -> Value {
    let mut fields = Map::new();
    for prop in props {
        let (name, value) = match prop {
            Property::ContentType(v) => ("contentType", json!(v)),
            Property::PayloadFormatIndicator(v) => ("payloadFormatIndicator", json!(*v != 0)),
            Property::MessageExpiryInterval(v) => ("messageExpiryInterval", json!(v)),
            Property::ResponseTopic(v) => ("responseTopic", json!(v)),
            Property::CorrelationData(v) => ("correlationData", buffer(v)),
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

fn varint_len(n: usize) -> usize {
    match n {
        0..=127 => 1,
        128..=16_383 => 2,
        16_384..=2_097_151 => 3,
        _ => 4,
    }
}

fn publish_remaining_length(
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

pub fn publish(m: &MqttMessage, v5: bool, include_payload: bool) -> Value {
    let mut packet = json!({
        "cmd": "publish", "retain": m.retain, "qos": m.qos, "dup": m.dup, "topic": m.topic_name
    });
    // FlowSDK resolves aliases before delivery. The original wire topic length
    // is unavailable in this case, so do not invent a remaining length.
    if !m
        .properties
        .iter()
        .any(|p| matches!(p, Property::TopicAlias(_)))
    {
        packet["length"] = json!(publish_remaining_length(
            &m.topic_name,
            m.payload.len(),
            m.qos,
            &m.properties,
            v5
        ));
    }
    if include_payload {
        packet["payload"] = buffer(&m.payload);
    }
    if let Some(id) = m.packet_id {
        packet["messageId"] = json!(id);
    }
    if !m.properties.is_empty() {
        packet["properties"] = properties(&m.properties);
    }
    packet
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
        let packet = publish(&m, true, true);
        assert_eq!(packet["length"], 144);
        assert_eq!(
            packet["properties"]["subscriptionIdentifier"],
            json!([1, 128])
        );
        assert_eq!(packet["payload"], json!({"type":"Buffer","data":[98]}));
    }
}
