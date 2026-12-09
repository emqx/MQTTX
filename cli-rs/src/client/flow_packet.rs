use super::Event;
use bytes::BytesMut;
use flowsdk::{
    mqtt_client::{MqttClientError, MqttEngine, MqttEvent},
    mqtt_serde::{
        mqttv5::Property,
        parser::{parse_remaining_length, ParseError},
    },
};

pub(super) fn event(event: MqttEvent) -> Option<Event> {
    Some(match event {
        MqttEvent::Connected(c) => Event::ConnAck {
            session_present: c.session_present,
            response_information: c.properties.into_iter().flatten().find_map(|p| match p {
                Property::ResponseInformation(value) => Some(value),
                _ => None,
            }),
        },
        MqttEvent::MessageReceived(m) => Event::Publish(m),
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
            reason: crate::connection_error::disconnect_reason(reason_code),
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
