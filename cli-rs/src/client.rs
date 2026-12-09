// FlowSDK drives the MQTT protocol. The CLI drives its Tokio stream and retry schedule.
mod flow_config;
mod flow_packet;
mod tls;

use crate::cli::{Common, Session};
use crate::connection_error::PollError;
use bytes::Bytes;
use flow_config::{Endpoint, Stream};
use flow_packet::WireInput;
use flowsdk::mqtt_client::{MqttClientError, MqttEngine, MqttEvent, MqttMessage, PublishCommand, SubscribeCommand};
use flowsdk::mqtt_serde::mqttv5::{subscribe::TopicSubscription, Property};
use std::collections::{HashSet, VecDeque};
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::mpsc;
use tokio::time::{sleep_until, timeout_at};

const QUEUE: usize = 64;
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
    },
    Publish(MqttMessage),
    PubRel(u16),
    /// The broker acknowledged a QoS 1 or QoS 2 publish (PUBACK or PUBCOMP).
    Acked {
        reason: Option<String>,
    },
    /// A QoS 0 publish was written to the socket.
    SentQos0,
    SubAck(Vec<Result<u8, u8>>),
    Disconnect {
        code: u8,
        reason: &'static str,
    },
    /// Our DISCONNECT was sent.
    Closed,
}

#[derive(Clone)]
pub struct PublishOptions {
    pub qos: u8,
    pub retain: bool,
    pub properties: Vec<Property>,
}

/// Parses "key: value" user properties like the Node edition.
pub fn key_value(s: &str) -> Result<(&str, &str), String> {
    let mut fields = s.split(": ");
    match (fields.next(), fields.next()) {
        (Some(key), Some(value)) if !key.is_empty() && !value.is_empty() => Ok((key, value)),
        _ => Err(format!(
            "Invalid key-value pair: \"{s}\". Expected format is \"key: value\"."
        )),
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

enum Command {
    Publish(PublishCommand),
    Subscribe(SubscribeCommand),
    Disconnect,
}

pub struct Client {
    commands: mpsc::Sender<Command>,
    v5: bool,
}

impl Client {
    pub async fn publish(&self, topic: &str, payload: Bytes, options: &PublishOptions) -> Result<(), String> {
        // FlowSDK's byte budget includes the entire queue and reconnect reserve.
        // Enforce the MQTT limit per PUBLISH, leaving its negotiated peer limit intact.
        let remaining = crate::packet::publish_remaining_length(
            topic,
            payload.len(),
            options.qos,
            &options.properties,
            self.v5,
        );
        let size = if self.v5 {
            remaining
        } else {
            1 + crate::packet::varint_len(remaining) + remaining
        };
        if size > MAX_PACKET as usize {
            return Err(format!("Publish packet size {size} exceeds the MQTT limit of {MAX_PACKET} bytes"));
        }
        let mut publish = PublishCommand::simple(topic, Vec::from(payload), options.qos, options.retain);
        publish.properties = options.properties.clone();
        self.commands
            .send(Command::Publish(publish))
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn subscribe(
        &self,
        subscriptions: &[TopicSubscription],
        properties: Vec<Property>,
    ) -> Result<(), String> {
        let subscribe = SubscribeCommand::new(None, subscriptions.to_vec(), properties);
        self.commands
            .send(Command::Subscribe(subscribe))
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn disconnect(&self) {
        let _ = self.commands.send(Command::Disconnect).await;
    }
}

pub struct EventLoop {
    endpoint: Endpoint,
    engine: MqttEngine,
    stream: Option<Box<dyn Stream>>,
    commands: mpsc::Receiver<Command>,
    events: VecDeque<Result<Event, PollError>>,
    read_buf: Box<[u8]>,
    output: Bytes,
    flushing: bool,
    wire_input: Option<WireInput>,
    first_persistent_connect: bool,
    connect_deadline: Option<tokio::time::Instant>,
    // After a disconnect, commands have retired their outstanding work. FlowSDK
    // still completes session retransmissions, which must not count a second time.
    new_publish_ids: Option<HashSet<u16>>,
}

pub fn create(common: &Common, session: &Session, conn: &Conn) -> Result<(Client, EventLoop), String> {
    let options = flow_config::options(common, session, conn)?;
    let endpoint = Endpoint::new(common, conn)?;
    let (tx, commands) = mpsc::channel(QUEUE);
    let wire_input =
        (!common.clean || (conn.v5 && common.topic_alias_maximum.unwrap_or(0) > 0)).then(WireInput::default);
    Ok((
        Client {
            commands: tx,
            v5: conn.v5,
        },
        EventLoop {
            endpoint,
            engine: MqttEngine::new(options),
            stream: None,
            commands,
            events: VecDeque::new(),
            read_buf: vec![0; 4096].into_boxed_slice(),
            output: Bytes::new(),
            flushing: false,
            wire_input,
            first_persistent_connect: !common.clean,
            connect_deadline: None,
            new_publish_ids: None,
        },
    ))
}

impl EventLoop {
    fn record(&mut self, events: Vec<MqttEvent>) {
        let v5 = self.engine.mqtt_version() == 5;
        for item in events {
            if let (Some(ids), MqttEvent::Published(p)) = (&mut self.new_publish_ids, &item) {
                if p.packet_id.is_some_and(|id| !ids.remove(&id)) {
                    continue;
                }
            }
            let event = match item {
                MqttEvent::Connected(ref result) if !result.is_success() => {
                    Err(PollError::flow_refused(result.reason_code, v5))
                }
                MqttEvent::Disconnected(_) => Err(PollError::Closed),
                // The previous disconnect already accounted for abandoned requests.
                // A successful reconnect with a fresh session is still usable.
                MqttEvent::OperationFailed {
                    error: MqttClientError::SessionExpired,
                    ..
                } => continue,
                MqttEvent::Error(err) | MqttEvent::OperationFailed { error: err, .. } => Err(PollError::flow(err, v5)),
                event => {
                    let broker_close = matches!(event, MqttEvent::DisconnectReceived { .. });
                    if matches!(event, MqttEvent::Connected(_)) {
                        self.first_persistent_connect = false;
                    }
                    if let Some(event) = flow_packet::event(event) {
                        self.events.push_back(Ok(event));
                    }
                    if broker_close {
                        self.events.push_back(Err(PollError::Closed));
                    }
                    continue;
                }
            };
            self.events.push_back(event);
        }
    }

    fn input(&mut self, len: usize) -> Result<(), PollError> {
        if len == 0 {
            return Err(PollError::Closed);
        }
        let bytes = &self.read_buf[..len];
        let events = if let Some(wire) = &mut self.wire_input {
            let maximum = self
                .engine
                .options()
                .max_incoming_packet_size
                .unwrap_or(MAX_PACKET as usize);
            wire.handle(&mut self.engine, bytes, maximum, self.first_persistent_connect)
        } else {
            self.engine.handle_incoming(bytes)
        };
        self.record(events);
        self.collect_output(Vec::new());
        Ok(())
    }

    fn collect_output(&mut self, mut output: Vec<u8>) {
        loop {
            // take_outgoing also pumps buffered input after the event/response limit.
            let bytes = self.engine.take_outgoing();
            if output.is_empty() {
                output = bytes;
            } else {
                output.extend(bytes);
            }
            let events = self.engine.take_events();
            let may_have_more = events.len() >= self.engine.options().max_event_count;
            self.record(events);
            if !may_have_more {
                break;
            }
        }
        if !output.is_empty() {
            self.output = output.into();
            self.flushing = true;
        }
    }

    async fn flush(&mut self) -> Result<(), PollError> {
        if self.flushing {
            let stream = self.stream.as_mut().expect("active stream");
            // write_all_buf advances the cursor even if interactive stdin cancels poll().
            stream
                .write_all_buf(&mut self.output)
                .await
                .map_err(|e| self.endpoint.io_error(&e))?;
            stream.flush().await.map_err(|e| self.endpoint.io_error(&e))?;
            self.flushing = false;
        }
        Ok(())
    }

    async fn connect(&mut self) -> Result<(), PollError> {
        if self.stream.is_none() {
            self.stream = Some(self.endpoint.connect().await?);
            self.engine
                .connect()
                .map_err(|e| PollError::flow(e, self.engine.mqtt_version() == 5))?;
            self.collect_output(Vec::new());
        }
        self.flush().await?;
        while self.events.is_empty() {
            let stream = self.stream.as_mut().expect("active stream");
            let len = stream
                .read(&mut self.read_buf)
                .await
                .map_err(|e| self.endpoint.io_error(&e))?;
            self.input(len)?;
            self.flush().await?;
        }
        Ok(())
    }

    // Consume only requests already available. A single QoS 0 publish still flushes immediately.
    fn commands(&mut self, first: Command) -> Result<(), PollError> {
        let v5 = self.engine.mqtt_version() == 5;
        let mut command = first;
        let mut output = Vec::new();
        for count in 1..=QUEUE {
            match command {
                Command::Publish(p) if p.qos == 0 => {
                    // Explicit encoded bytes tie completion to a successful local transport flush.
                    let (_, bytes) = self
                        .engine
                        .publish_encoded(p, None)
                        .map_err(|e| PollError::flow(e, v5))?;
                    if output.is_empty() {
                        output = bytes;
                    } else {
                        output.extend(bytes);
                    }
                    self.events.push_back(Ok(Event::SentQos0));
                }
                Command::Publish(p) => {
                    let id = self.engine.publish(p).map_err(|e| PollError::flow(e, v5))?;
                    if let (Some(ids), Some(id)) = (&mut self.new_publish_ids, id) {
                        ids.insert(id);
                    }
                    break;
                }
                Command::Subscribe(s) => {
                    self.engine.subscribe(s).map_err(|e| PollError::flow(e, v5))?;
                    break;
                }
                Command::Disconnect => {
                    self.engine.try_disconnect().map_err(|e| PollError::flow(e, v5))?;
                    self.events.push_back(Ok(Event::Closed));
                    break;
                }
            }
            // Limit aggregate writes when a client publishes large payloads.
            if count == QUEUE || output.len() >= 64 * 1024 {
                break;
            }
            let Ok(next) = self.commands.try_recv() else { break };
            command = next;
        }
        self.collect_output(output);
        Ok(())
    }

    async fn next(&mut self) -> Result<Event, PollError> {
        if self.stream.is_none() || self.connect_deadline.is_some() {
            let deadline = *self
                .connect_deadline
                .get_or_insert_with(|| tokio::time::Instant::now() + Duration::from_secs(30));
            timeout_at(deadline, self.connect())
                .await
                .map_err(|_| PollError::Closed)??;
            self.connect_deadline = None;
        }
        loop {
            self.flush().await?;
            if let Some(event) = self.events.pop_front() {
                return event;
            }
            let deadline = self.engine.next_tick_at();
            let stream = self.stream.as_mut().expect("active stream");
            tokio::select! {
                read = stream.read(&mut self.read_buf) => {
                    let len = read.map_err(|e| self.endpoint.io_error(&e))?;
                    self.input(len)?;
                }
                cmd = self.commands.recv() => self.commands(cmd.ok_or(PollError::Closed)?)?,
                _ = async {
                    match deadline {
                        Some(t) => sleep_until(t.into()).await,
                        None => std::future::pending().await,
                    }
                } => {
                    let events = self.engine.handle_tick(Instant::now());
                    self.record(events);
                    self.collect_output(Vec::new());
                }
            }
        }
    }

    pub async fn poll(&mut self) -> Result<Event, PollError> {
        let result = self.next().await;
        if result.is_err() {
            self.stream = None;
            self.connect_deadline = None;
            self.new_publish_ids = Some(HashSet::new());
            self.output = Bytes::new();
            self.flushing = false;
            self.events.clear();
            while self.commands.try_recv().is_ok() {}
            if let Some(input) = &mut self.wire_input {
                *input = WireInput::default();
            }
            self.engine.handle_connection_lost();
            self.engine.take_events();
        }
        result
    }
}
