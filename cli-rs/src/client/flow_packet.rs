use super::{Event, Message, PublishOptions, SubscribeOptions};
use bytes::{Bytes, BytesMut};
use flowsdk::{
    mqtt_client::{
        MqttClientError, MqttEngine, MqttEvent, MqttMessage, PublishCommand, SubscribeCommand,
    },
    mqtt_serde::{
        mqttv5::{subscribe::TopicSubscription, Property},
        parser::{parse_remaining_length, ParseError},
    },
};
use rumqttc::v5::mqttbytes::v5 as p5;

pub(super) fn publish(topic: &str, payload: Bytes, options: &PublishOptions) -> PublishCommand {
    let mut cmd = PublishCommand::simple(topic, Vec::from(payload), options.qos, options.retain);
    if let Some(p) = &options.properties {
        let props = &mut cmd.properties;
        props.extend(
            p.payload_format_indicator
                .map(Property::PayloadFormatIndicator),
        );
        props.extend(
            p.message_expiry_interval
                .map(Property::MessageExpiryInterval),
        );
        props.extend(p.topic_alias.map(Property::TopicAlias));
        props.extend(p.response_topic.clone().map(Property::ResponseTopic));
        props.extend(
            p.correlation_data
                .as_ref()
                .map(|v| Property::CorrelationData(v.to_vec())),
        );
        props.extend(
            p.user_properties
                .iter()
                .map(|(k, v)| Property::UserProperty(k.clone(), v.clone())),
        );
        props.extend(
            p.subscription_identifiers
                .iter()
                .map(|id| Property::SubscriptionIdentifier(*id as u32)),
        );
        props.extend(p.content_type.clone().map(Property::ContentType));
    }
    cmd
}

pub(super) fn subscribe(
    subs: &[SubscribeOptions],
    props: Option<p5::SubscribeProperties>,
) -> SubscribeCommand {
    let filters = subs
        .iter()
        .map(|s| {
            TopicSubscription::new(
                s.topic.clone(),
                s.qos,
                s.no_local,
                s.retain_as_published,
                s.retain_handling,
            )
        })
        .collect();
    let mut properties = Vec::new();
    if let Some(p) = props {
        properties.extend(p.id.map(|id| Property::SubscriptionIdentifier(id as u32)));
        properties.extend(
            p.user_properties
                .into_iter()
                .map(|(k, v)| Property::UserProperty(k, v)),
        );
    }
    SubscribeCommand::new(None, filters, properties)
}

fn message(packet: MqttMessage) -> Message {
    let mut order = Vec::new();
    let mut props = p5::PublishProperties::default();
    for property in packet.properties {
        let name = match property {
            Property::PayloadFormatIndicator(v) => {
                props.payload_format_indicator = Some(v);
                "payloadFormatIndicator"
            }
            Property::MessageExpiryInterval(v) => {
                props.message_expiry_interval = Some(v);
                "messageExpiryInterval"
            }
            Property::TopicAlias(v) => {
                props.topic_alias = Some(v);
                "topicAlias"
            }
            Property::ResponseTopic(v) => {
                props.response_topic = Some(v);
                "responseTopic"
            }
            Property::CorrelationData(v) => {
                props.correlation_data = Some(v.into());
                "correlationData"
            }
            Property::UserProperty(k, v) => {
                props.user_properties.push((k, v));
                "userProperties"
            }
            Property::SubscriptionIdentifier(id) => {
                props.subscription_identifiers.push(id as usize);
                "subscriptionIdentifier"
            }
            Property::ContentType(v) => {
                props.content_type = Some(v);
                "contentType"
            }
            _ => continue,
        };
        if !order.contains(&name) {
            order.push(name);
        }
    }
    Message {
        topic: packet.topic_name,
        qos: packet.qos,
        retain: packet.retain,
        dup: packet.dup,
        pkid: packet.packet_id.unwrap_or(0),
        payload: packet.payload.into(),
        properties: (!order.is_empty()).then_some(props),
        property_order: order,
    }
}

pub(super) fn event(event: MqttEvent) -> Option<Event> {
    Some(match event {
        MqttEvent::Connected(c) => Event::ConnAck {
            session_present: c.session_present,
            response_information: c.properties.into_iter().flatten().find_map(|p| match p {
                Property::ResponseInformation(value) => Some(value),
                _ => None,
            }),
        },
        MqttEvent::MessageReceived(m) => Event::Publish(message(m)),
        MqttEvent::PubRelReceived { packet_id, .. } => Event::PubRel(packet_id),
        MqttEvent::Subscribed(s) => Event::SubAck(
            s.reason_codes
                .into_iter()
                .map(|c| if c <= 2 { Ok(c) } else { Err(c) })
                .collect(),
        ),
        MqttEvent::Published(p) if p.qos > 0 => Event::Acked {
            reason: (!p.is_success()).then(|| {
                // mqttErrorReason.ts uses a lowercase "identifier" for 0x91.
                let name = if p.reason_code == Some(0x91) {
                    "Packet identifier in use"
                } else {
                    p.reason_description()
                };
                format!("Publish error: {name}")
            }),
        },
        MqttEvent::DisconnectReceived { reason_code, .. } => Event::Disconnect {
            code: reason_code,
            reason: p5::DisconnectReasonCode::try_from(reason_code)
                .map(crate::connection_error::disconnect_reason)
                .unwrap_or("Unknown reason code"),
        },
        _ => return None,
    })
}

/// The engine resolves alias-only publications before issuing MessageReceived.
/// The CLI's packet dump needs the original empty topic and its wire length.
#[derive(Default)]
pub(super) struct WireInput(BytesMut);

impl WireInput {
    pub(super) fn handle(
        &mut self,
        engine: &mut MqttEngine,
        data: &[u8],
        maximum: usize,
        mut resumed_without_local_state: bool,
    ) -> Vec<MqttEvent> {
        self.0.extend_from_slice(data);
        let mut events = Vec::new();
        while self.0.len() >= 2 {
            let (remaining, encoded_len) = match parse_remaining_length(&self.0[1..]) {
                Ok(length) => length,
                Err(ParseError::More(..)) => break,
                Err(e) => {
                    events.push(MqttEvent::Error(e.into()));
                    break;
                }
            };
            let body = 1 + encoded_len;
            let length = body + remaining;
            if length > maximum {
                events.push(MqttEvent::Error(MqttClientError::BufferFull {
                    buffer_type: "incoming packet".into(),
                    capacity: maximum,
                }));
                break;
            }
            if self.0.len() < length {
                break;
            }
            let mut frame = self.0.split_to(length);
            let empty_topic = frame[0] >> 4 == 3 && frame.get(body..body + 2) == Some(&[0, 0]);
            // A new CLI process has no outstanding local exchanges. The broker
            // can still have its subscriptions and queued messages. Let the
            // engine start with an empty local state and report the broker's
            // actual session-present flag to the command.
            let resumed = resumed_without_local_state
                && frame[0] == 0x20
                && frame.get(body..body + 2) == Some(&[1, 0]);
            if resumed {
                frame[body] = 0;
            }
            for mut event in engine.handle_incoming(&frame) {
                match &mut event {
                    MqttEvent::MessageReceived(p) if empty_topic => p.topic_name.clear(),
                    MqttEvent::Connected(c) => {
                        c.session_present |= resumed;
                        resumed_without_local_state = false;
                    }
                    _ => {}
                }
                events.push(event);
            }
        }
        events
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use flowsdk::mqtt_client::MqttClientOptions;

    #[test]
    fn fragmented_resumed_connack_reports_the_brokers_session() {
        let options = MqttClientOptions::builder()
            .mqtt_version(5)
            .clean_start(false)
            .client_id("resume");
        let mut engine = MqttEngine::new(options);
        engine.connect().unwrap();
        engine.take_outgoing();

        let mut input = WireInput::default();
        assert!(input.handle(&mut engine, &[0x20], 64, true).is_empty());
        let events = input.handle(&mut engine, &[3, 1, 0, 0], 64, true);
        assert!(events.iter().any(|e| matches!(
            e,
            MqttEvent::Connected(c) if c.is_success() && c.session_present
        )));
        assert!(engine.is_connected());
    }
}
