//! Map CLI commands to FlowSDK. The SDK owns the transport, MQTT session,
//! reconnect timer and the identity of each outstanding publication.
mod flow_config;

use crate::cli::{Common, Session};
use crate::connection_error::PollError;
use bytes::Bytes;
use flowsdk::mqtt_client::{
    tokio_async_client::{PublishOperation, Qos0Publisher},
    MqttClientError, MqttMessage, PublishCommand, SubscribeCommand, TokioAsyncClientConfig,
    TokioAsyncMqttClient, TokioMqttEvent, TokioMqttEventHandler,
};
use flowsdk::mqtt_serde::mqttv5::{subscribe::TopicSubscription, Property};
use std::time::Duration;
use tokio::{sync::mpsc, time::Instant};

const MAX_PACKET: u32 = 268_435_455;

pub struct Conn {
    pub host: String,
    pub port: u16,
    pub protocol: String,
    pub v5: bool,
    pub client_id: String,
}

#[derive(Debug)]
pub enum Event {
    ConnAck {
        session_present: bool,
        response_information: Option<String>,
        properties: Vec<Property>,
    },
    Publish(MqttMessage),
    PubRel(u16),
    SubAck(Vec<Result<u8, u8>>),
    Disconnect {
        code: u8,
        reason: &'static str,
    },
}

#[derive(Clone)]
pub struct PublishOptions {
    pub qos: u8,
    pub retain: bool,
    pub properties: Vec<Property>,
}

impl PublishOptions {
    // Fail the workload before queueing any sends if the broker declines the
    // requested alias. Otherwise an unlimited benchmark could fail every tick.
    pub fn check_alias(&self, properties: &[Property]) -> Result<(), String> {
        if let Some(alias) = self.properties.iter().find_map(|p| match p {
            Property::TopicAlias(n) => Some(*n),
            _ => None,
        }) {
            let max = properties
                .iter()
                .find_map(|p| match p {
                    Property::TopicAliasMaximum(n) => Some(*n),
                    _ => None,
                })
                .unwrap_or(0);
            if alias > max {
                return Err(format!(
                    "Invalid Topic Alias {alias}. Broker Topic Alias Maximum is {max}."
                ));
            }
        }
        Ok(())
    }

    pub fn clear_alias(&mut self) {
        self.properties
            .retain(|p| !matches!(p, Property::TopicAlias(_)));
    }
}

/// Parses "key: value" user properties like the Node edition.
pub fn key_value(s: &str) -> Result<(&str, &str), String> {
    match s.split_once(": ") {
        Some((key, value)) if !key.is_empty() && !value.is_empty() => Ok((key, value)),
        _ => Err("Invalid key-value pair. Expected \"key: value\".".into()),
    }
}

pub fn user_properties(items: &[String]) -> Result<Vec<Property>, String> {
    items
        .iter()
        .map(|item| {
            let (key, value) = key_value(item)?;
            Ok(Property::UserProperty(key.into(), value.into()))
        })
        .collect()
}

pub struct Client {
    sdk: TokioAsyncMqttClient,
    queue_capacity: usize,
}

type Notification = Result<Event, PollError>;
pub enum EventLoop {
    Direct(mpsc::Receiver<Notification>),
    Compact(mpsc::Receiver<Box<Notification>>),
}

impl EventLoop {
    fn channel(v5: bool, compact: bool) -> (Box<dyn TokioMqttEventHandler>, Self) {
        // Tokio reserves a block of slots up front. Keep only pointers in
        // rarely used queues, and avoid per-message boxes on subscribers.
        if compact {
            let (tx, rx) = mpsc::channel(64);
            (Box::new(Events { tx, v5 }), Self::Compact(rx))
        } else {
            let (tx, rx) = mpsc::channel(64);
            (Box::new(Events { tx, v5 }), Self::Direct(rx))
        }
    }

    pub async fn poll(&mut self) -> Notification {
        match self {
            Self::Direct(rx) => rx.recv().await,
            Self::Compact(rx) => rx.recv().await.map(|event| *event),
        }
        .unwrap_or_else(|| Err(PollError::Error("MQTT worker stopped".into())))
    }
}

struct Events<T> {
    tx: mpsc::Sender<T>,
    v5: bool,
}

#[async_trait::async_trait]
impl<T: From<Notification> + Send> TokioMqttEventHandler for Events<T> {
    async fn on_event_batch(&mut self, events: Vec<TokioMqttEvent>) {
        use TokioMqttEvent as E;
        // A transport failure includes Error, Disconnected and ConnectionLost.
        // Report one failed attempt, preserving a refusal or protocol error.
        let mut failure = None;
        for event in events {
            if crate::log::debug_enabled() {
                match &event {
                    E::Connected(c) => crate::log::debug(format_args!(
                        "CONNACK code={} session_present={}",
                        c.reason_code, c.session_present
                    )),
                    E::Disconnected(_) | E::DisconnectReceived { .. } => {
                        crate::log::debug(format_args!("DISCONNECT"))
                    }
                    E::MessageReceived(m) => crate::log::debug(format_args!(
                        "PUBLISH received qos={} bytes={}",
                        m.qos,
                        m.payload.len()
                    )),
                    E::Subscribed(s) => {
                        crate::log::debug(format_args!("SUBACK grants={}", s.reason_codes.len()))
                    }
                    E::Error(_) => {
                        crate::log::debug(format_args!("MQTT transport or protocol error"))
                    }
                    _ => (),
                }
            }
            let message = match event {
                E::Connected(c) if !c.is_success() => {
                    failure = Some(PollError::flow_refused(c.reason_code, self.v5));
                    continue;
                }
                E::Connected(c) => {
                    let properties = c.properties.unwrap_or_default();
                    Event::ConnAck {
                        session_present: c.session_present,
                        response_information: properties.iter().find_map(|p| match p {
                            Property::ResponseInformation(value) => Some(value.clone()),
                            _ => None,
                        }),
                        properties,
                    }
                }
                E::Disconnected(_) => {
                    failure.get_or_insert_with(|| PollError::Closed("Connection closed".into()));
                    continue;
                }
                E::DisconnectReceived { reason_code, .. } => Event::Disconnect {
                    code: reason_code,
                    reason: crate::connection_error::disconnect_reason(reason_code),
                },
                // Session loss terminates an operation, not the new connection.
                // Tracked publications carry the error on their own receipt.
                E::Error(MqttClientError::SessionExpired) => continue,
                E::Error(error) => {
                    failure.get_or_insert_with(|| PollError::flow(error, self.v5));
                    continue;
                }
                E::Subscribed(s) => Event::SubAck(
                    s.reason_codes
                        .into_iter()
                        .map(|code| if code <= 2 { Ok(code) } else { Err(code) })
                        .collect(),
                ),
                E::MessageReceived(m) => Event::Publish(m),
                E::PubRelReceived { packet_id } => Event::PubRel(packet_id),
                _ => continue,
            };
            if self.tx.send(Ok(message).into()).await.is_err() {
                return;
            }
        }
        if let Some(error) = failure {
            let _ = self.tx.send(Err(error).into()).await;
        }
    }
}

pub fn prepare(
    common: &Common,
    session: &Session,
    conn: &Conn,
) -> Result<flowsdk::mqtt_client::MqttClientOptions, String> {
    let options = flow_config::options(common, session, conn)?;
    crate::options::save(common)?;
    Ok(options)
}

pub async fn create(
    common: &Common,
    session: &Session,
    conn: &Conn,
) -> Result<(Client, EventLoop), String> {
    let options = prepare(common, session, conn)?;
    crate::log::debug(format_args!(
        "CONNECT MQTT {} over {}, port {}, keepalive {}s",
        common.mqtt_version, conn.protocol, conn.port, session.keepalive
    ));
    let attempts = common.maximum_reconnect_times.unwrap_or(10.0);
    let config = TokioAsyncClientConfig::builder()
        .auto_reconnect(common.reconnect_period > 0 && attempts >= 1.0)
        .max_reconnect_attempts(if attempts.is_infinite() {
            0
        } else {
            attempts as u32
        })
        .max_reconnect_delay_ms(common.reconnect_period)
        .buffer_messages(false)
        .command_queue_size(usize::from(session.inflight).max(16))
        .build();
    let (handler, events) = EventLoop::channel(conn.v5, session.compact);
    let queue_capacity = config.command_queue_size;
    let sdk = TokioAsyncMqttClient::new(options, handler, config)
        .await
        .map_err(|e| e.to_string())?;
    sdk.connect().await.map_err(|e| e.to_string())?;
    Ok((
        Client {
            sdk,
            queue_capacity,
        },
        events,
    ))
}

pub struct Publication {
    operation: PublishOperation,
    deadline: Instant,
}

#[derive(Debug)]
pub enum PublishFailure {
    Failed(String),
    Unknown(String),
}

impl std::fmt::Display for PublishFailure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Failed(message) => f.write_str(message),
            Self::Unknown(reason) => write!(f, "Publish outcome unknown: {reason}"),
        }
    }
}

impl Publication {
    pub async fn finish(mut self) -> Result<(), PublishFailure> {
        let result = self.operation.wait().await.map_err(|e| {
            // A timeout may race with admission, even if admission hasn't been observed.
            if e.admitted || matches!(e.error, MqttClientError::OperationTimeout { .. }) {
                PublishFailure::Unknown(e.error.to_string())
            } else {
                PublishFailure::Failed(e.error.to_string())
            }
        })?;
        if !result.is_success() {
            return Err(PublishFailure::Failed(format!(
                "Publish error: {}",
                result.reason_description()
            )));
        }
        if result.qos == 0 {
            // QoS 0 admission alone does not guarantee a local write.
            let drain = self.operation.drain_receipt();
            // The drain now tracks the write independently. Release the admission
            // receipt so the next publish can reuse it while this write finishes.
            drop(self.operation);
            drain
                .drain_through(self.deadline)
                .await
                .map_err(|e| PublishFailure::Unknown(e.to_string()))?;
        }
        Ok(())
    }
}

fn qos0_queue_error<T>(error: mpsc::error::TrySendError<T>, capacity: usize) -> MqttClientError {
    match error {
        mpsc::error::TrySendError::Full(_) => MqttClientError::BufferFull {
            buffer_type: "tracked command queue".into(),
            capacity,
        },
        mpsc::error::TrySendError::Closed(_) => MqttClientError::ChannelClosed {
            channel: "tracked command queue".into(),
        },
    }
}

impl Client {
    /// Keep one SDK publisher per benchmark producer across ticks and reconnects.
    pub fn bench_publisher<'a>(
        &'a self,
        topic: &'a str,
        qos: u8,
    ) -> impl FnMut(Bytes, &PublishOptions) -> Result<Publication, String> + 'a {
        let mut qos0 = (qos == 0).then(|| self.sdk.qos0_publisher());
        move |payload, options| self.enqueue(topic, payload, options, qos0.as_mut())
    }

    pub fn publish(
        &self,
        topic: &str,
        payload: Bytes,
        options: &PublishOptions,
    ) -> Result<Publication, String> {
        self.enqueue(topic, payload, options, None)
    }

    fn enqueue(
        &self,
        topic: &str,
        payload: Bytes,
        options: &PublishOptions,
        qos0: Option<&mut Qos0Publisher>,
    ) -> Result<Publication, String> {
        crate::log::debug(format_args!(
            "PUBLISH request qos={} bytes={}",
            options.qos,
            payload.len()
        ));
        let mut cmd = PublishCommand::from_bytes(topic, payload, options.qos, options.retain);
        cmd.properties = options.properties.clone();
        let deadline = Instant::now() + Duration::from_secs(30);
        let operation = match qos0 {
            Some(publisher) => publisher
                .try_publish(cmd, deadline)
                .map_err(|e| qos0_queue_error(e, self.queue_capacity)),
            None => self.sdk.try_publish_tracked(cmd, deadline),
        }
        .map_err(|e| e.to_string())?;
        Ok(Publication {
            operation,
            deadline,
        })
    }

    pub async fn subscribe(
        &self,
        topics: &[TopicSubscription],
        properties: Vec<Property>,
    ) -> Result<(), String> {
        let cmd = SubscribeCommand::new(None, topics.to_vec(), properties);
        self.sdk
            .subscribe_with_command(cmd)
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn disconnect(&self) {
        let _ = self.sdk.disconnect_sync().await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn qos0_queue_errors_distinguish_overload_from_shutdown() {
        use mpsc::error::TrySendError;
        assert!(matches!(
            qos0_queue_error(TrySendError::Full(()), 64),
            MqttClientError::BufferFull { capacity: 64, .. }
        ));
        assert!(matches!(
            qos0_queue_error(TrySendError::Closed(()), 64),
            MqttClientError::ChannelClosed { .. }
        ));
    }

    #[tokio::test]
    async fn both_queue_layouts_preserve_events_and_report_one_transport_failure() {
        for compact in [false, true] {
            let (mut handler, mut events) = EventLoop::channel(true, compact);
            handler
                .on_event_batch(vec![
                    TokioMqttEvent::PubRelReceived { packet_id: 7 },
                    TokioMqttEvent::DisconnectReceived {
                        reason_code: 0x89,
                        properties: vec![],
                    },
                    TokioMqttEvent::Disconnected(None),
                    TokioMqttEvent::ConnectionLost,
                ])
                .await;
            drop(handler);
            assert!(matches!(events.poll().await, Ok(Event::PubRel(7))));
            assert!(matches!(
                events.poll().await,
                Ok(Event::Disconnect { code: 0x89, .. })
            ));
            assert!(matches!(events.poll().await, Err(PollError::Closed(_))));
            assert!(matches!(events.poll().await, Err(PollError::Error(_))));
        }
    }
}
