// conn, pub and sub.
use crate::cli::{Common, ConnCmd, PubCmd, PublishProps, Session, SubCmd, SubscribeOpts};
use crate::client::{self, Client, Conn, Event, EventLoop, Message, PublishOptions, SubscribeOptions};
use crate::{config, log, payload};
use bytes::Bytes;
use rumqttc::v5::mqttbytes::v5 as p5;
use serde_json::{json, Map, Value};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt};

pub fn exit_err(msg: &str) -> i32 {
    log::fail(msg);
    1
}

/// Resolves defaults from ~/.mqttx-cli/config and the protocol's version.
pub fn resolve(common: &mut Common, client_id: Option<String>) -> Result<Conn, String> {
    config::apply(common);
    if common.mqtt_version == "3.1" {
        return Err("MQTT 3.1 is only available in the Node edition of MQTTX CLI.".into());
    }
    Ok(Conn {
        host: common.hostname.clone().unwrap(),
        port: common.port.unwrap(),
        protocol: common.protocol.clone().unwrap(),
        v5: common.mqtt_version.starts_with('5'),
        client_id: client_id.unwrap_or_else(log::client_id),
    })
}

/// Reconnect policy of the Node edition: -rp, --maximum-reconnect-times.
pub struct Retry {
    period: u64,
    max: u32,
    times: u32,
}

impl Retry {
    pub fn new(common: &Common) -> Self {
        Retry { period: common.reconnect_period, max: common.maximum_reconnect_times.unwrap_or(10), times: 0 }
    }
    pub fn reset(&mut self) {
        self.times = 0;
    }
    /// After a connection error: wait and return true to reconnect, or false to give up.
    pub async fn again(&mut self, err: &str) -> bool {
        log::fail(&format!("Error: {err}"));
        if self.period == 0 {
            return false;
        }
        if self.times >= self.max {
            log::fail("Exceed the maximum reconnect times limit, stop retry");
            return false;
        }
        self.times += 1;
        tokio::time::sleep(Duration::from_millis(self.period)).await;
        log::wait(&format!("Reconnecting...[{}/{}]", self.times, self.max));
        true
    }
}

/// Polls until CONNACK.
pub async fn connected(el: &mut EventLoop, retry: &mut Retry, show_info: bool) -> bool {
    loop {
        match el.poll().await {
            Ok(Event::ConnAck { response_information }) => {
                log::success("Connected");
                if let (true, Some(r)) = (show_info, response_information) {
                    log::info(&format!("Response Information: {}", serde_json::to_string(&r).unwrap()));
                }
                retry.reset();
                return true;
            }
            Ok(_) => {}
            Err(e) => {
                if !retry.again(&e).await {
                    return false;
                }
            }
        }
    }
}

pub fn publish_options(props: &PublishProps, v5: bool) -> Result<PublishOptions, String> {
    let user = client::parse_key_values(&props.user_properties)?;
    let has_props = props.payload_format_indicator
        || props.message_expiry_interval.is_some()
        || props.response_topic.is_some()
        || props.correlation_data.is_some()
        || props.content_type.is_some()
        || !user.is_empty();
    Ok(PublishOptions {
        qos: props.qos,
        retain: props.retain,
        properties: (v5 && has_props).then(|| p5::PublishProperties {
            payload_format_indicator: props.payload_format_indicator.then_some(1),
            message_expiry_interval: props.message_expiry_interval,
            topic_alias: None,
            response_topic: props.response_topic.clone(),
            correlation_data: props.correlation_data.clone().map(Bytes::from),
            user_properties: user,
            subscription_identifiers: vec![],
            content_type: props.content_type.clone(),
        }),
    })
}

fn flags(values: &Option<Vec<String>>, i: usize) -> bool {
    match values {
        None => false,
        Some(v) if v.is_empty() => true,
        Some(v) => v.get(i).or(v.last()).map(|s| s != "false").unwrap_or(true),
    }
}

pub fn subscriptions(topics: &[String], o: &SubscribeOpts) -> Vec<SubscribeOptions> {
    topics
        .iter()
        .enumerate()
        .map(|(i, t)| SubscribeOptions {
            topic: t.clone(),
            qos: *o.qos.get(i).or(o.qos.first()).unwrap_or(&0),
            no_local: flags(&o.no_local, i),
            retain_as_published: flags(&o.retain_as_published, i),
            retain_handling: *o.retain_handling.get(i).or(o.retain_handling.first()).unwrap_or(&0),
        })
        .collect()
}

pub fn subscribe_properties(o: &SubscribeOpts) -> Result<Option<p5::SubscribeProperties>, String> {
    let user = client::parse_key_values(&o.user_properties)?;
    let id = o.subscription_identifier.first().copied();
    Ok((id.is_some() || !user.is_empty()).then_some(p5::SubscribeProperties { id, user_properties: user }))
}

async fn wait_for_ctrl_c(client: Client, mut el: EventLoop, mut retry: Retry) -> i32 {
    loop {
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {
                client.disconnect().await;
                return 0;
            }
            ev = el.poll() => match ev {
                Ok(Event::Disconnect { code, reason }) => log::warn(&format!(
                    "The Broker has actively disconnected, Reason: {reason} (Code: {code})")),
                Ok(Event::ConnAck { .. }) => { retry.reset(); log::success("Connected") }
                Ok(_) => {}
                Err(e) => if !retry.again(&e).await { return 1 },
            }
        }
    }
}

pub async fn conn(mut c: ConnCmd) -> i32 {
    let conn = match resolve(&mut c.common, c.client_id.clone()) {
        Ok(v) => v,
        Err(e) => return exit_err(&e),
    };
    let session = Session {
        keepalive: c.keepalive,
        connect_user_properties: c.user_properties,
        req_response_info: c.req_response_info,
        inflight: 32,
    };
    let (client, mut el) = match client::create(&c.common, &session, &conn) {
        Ok(v) => v,
        Err(e) => return exit_err(&e),
    };
    let mut retry = Retry::new(&c.common);
    log::wait("Connecting...");
    if !connected(&mut el, &mut retry, c.req_response_info).await {
        return 1;
    }
    log::wait("Press Ctrl+C to disconnect and exit");
    wait_for_ctrl_c(client, el, retry).await
}

/// Message bodies for `pub`, in order.
async fn bodies(c: &PubCmd) -> Result<Vec<Vec<u8>>, String> {
    if c.stdin || c.multiline {
        let mut stdin = tokio::io::BufReader::new(tokio::io::stdin());
        if c.multiline {
            let mut lines = stdin.lines();
            let mut out = vec![];
            while let Some(line) = lines.next_line().await.map_err(|e| e.to_string())? {
                out.push(line.into_bytes());
            }
            return Ok(out);
        }
        let mut buf = vec![];
        stdin.read_to_end(&mut buf).await.map_err(|e| e.to_string())?;
        return Ok(vec![buf]);
    }
    if let (true, Some(size)) = (c.message == "Hello From MQTTX CLI", &c.props.payload_size) {
        return Ok(vec![payload::random_payload(payload::parse_size(size)?)]);
    }
    Ok(vec![c.message.clone().into_bytes()])
}

pub async fn publish(mut c: PubCmd) -> i32 {
    let conn = match resolve(&mut c.common, c.client_id.clone()) {
        Ok(v) => v,
        Err(e) => return exit_err(&e),
    };
    let messages = match bodies(&c).await.and_then(|b| {
        b.iter().map(|m| payload::encode(m, c.format.as_deref())).collect::<Result<Vec<_>, _>>()
    }) {
        Ok(v) => v,
        Err(e) => return exit_err(&format!("Error: {e}")),
    };
    let opts = match publish_options(&c.props, conn.v5) {
        Ok(v) => v,
        Err(e) => return exit_err(&e),
    };
    let session = Session {
        keepalive: c.keepalive,
        connect_user_properties: c.conn_user_properties.clone(),
        req_response_info: c.req_response_info,
        inflight: 32,
    };
    let (client, mut el) = match client::create(&c.common, &session, &conn) {
        Ok(v) => v,
        Err(e) => return exit_err(&e),
    };
    let mut retry = Retry::new(&c.common);
    log::wait("Connecting...");
    if !connected(&mut el, &mut retry, c.req_response_info).await {
        return 1;
    }
    for message in messages {
        log::wait("Message publishing...");
        if let Err(e) = client.publish(&c.topic, Bytes::from(message), &opts).await {
            return exit_err(&e);
        }
        loop {
            match el.poll().await {
                Ok(Event::SentQos0) if opts.qos == 0 => break,
                Ok(Event::Acked { reason: Some(r) }) => return exit_err(&format!("Error: {r}")),
                Ok(Event::Acked { reason: None }) if opts.qos > 0 => break,
                Ok(_) => {}
                Err(e) => return exit_err(&format!("Error: {e}")),
            }
        }
        log::success("Message published");
    }
    client.disconnect().await;
    while let Ok(ev) = el.poll().await {
        if matches!(ev, Event::Closed) {
            break;
        }
    }
    0
}

/// mqtt-packet style properties for clean output.
fn properties_json(p: &p5::PublishProperties) -> Value {
    let mut m = Map::new();
    if let Some(v) = p.payload_format_indicator {
        m.insert("payloadFormatIndicator".into(), json!(v == 1));
    }
    if let Some(v) = p.message_expiry_interval {
        m.insert("messageExpiryInterval".into(), json!(v));
    }
    if let Some(v) = p.topic_alias {
        m.insert("topicAlias".into(), json!(v));
    }
    if let Some(v) = &p.response_topic {
        m.insert("responseTopic".into(), json!(v));
    }
    if let Some(v) = &p.correlation_data {
        m.insert("correlationData".into(), json!({"type": "Buffer", "data": v.to_vec()}));
    }
    if !p.user_properties.is_empty() {
        let mut up = Map::new();
        for (k, v) in &p.user_properties {
            match up.get_mut(k) {
                Some(Value::Array(a)) => a.push(json!(v)),
                Some(old) => *old = json!([old.clone(), v]),
                None => {
                    up.insert(k.clone(), json!(v));
                }
            }
        }
        m.insert("userProperties".into(), Value::Object(up));
    }
    match p.subscription_identifiers.as_slice() {
        [] => {}
        [one] => {
            m.insert("subscriptionIdentifier".into(), json!(one));
        }
        many => {
            m.insert("subscriptionIdentifier".into(), json!(many));
        }
    }
    if let Some(v) = &p.content_type {
        m.insert("contentType".into(), json!(v));
    }
    Value::Object(m)
}

fn varint_len(n: usize) -> usize {
    match n {
        0..=127 => 1,
        128..=16_383 => 2,
        16_384..=2_097_151 => 3,
        _ => 4,
    }
}

/// Remaining length of the PUBLISH packet, shown as `length` in clean output (mqtt-packet).
fn remaining_length(m: &Message, v5: bool) -> usize {
    let mut len = 2 + m.topic.len() + if m.qos > 0 { 2 } else { 0 } + m.payload.len();
    if v5 {
        let p = m.properties.as_ref();
        let props = p.map_or(0, |p| {
            p.payload_format_indicator.map_or(0, |_| 2)
                + p.message_expiry_interval.map_or(0, |_| 5)
                + p.topic_alias.map_or(0, |_| 3)
                + p.response_topic.as_ref().map_or(0, |t| 3 + t.len())
                + p.correlation_data.as_ref().map_or(0, |d| 3 + d.len())
                + p.user_properties.iter().map(|(k, v)| 5 + k.len() + v.len()).sum::<usize>()
                + p.subscription_identifiers.iter().map(|i| 1 + varint_len(*i)).sum::<usize>()
                + p.content_type.as_ref().map_or(0, |t| 3 + t.len())
        });
        len += varint_len(props) + props;
    }
    len
}

fn print_message(m: &Message, format: Option<&str>, clean: bool, verbose: bool, v5: bool) {
    let decoded = match payload::decode(&m.payload, format) {
        Ok(v) => v,
        Err(e) => {
            log::fail(&format!("Error: {e}"));
            Some(String::from_utf8_lossy(&m.payload).into_owned())
        }
    };
    if clean {
        let mut packet = Map::new();
        packet.insert("cmd".into(), json!("publish"));
        packet.insert("retain".into(), json!(m.retain));
        packet.insert("qos".into(), json!(m.qos));
        packet.insert("dup".into(), json!(m.dup));
        packet.insert("length".into(), json!(remaining_length(m, v5)));
        packet.insert("topic".into(), json!(m.topic));
        if m.qos > 0 {
            packet.insert("messageId".into(), json!(m.pkid));
        }
        packet.insert("payload".into(), json!({"type": "Buffer", "data": m.payload.to_vec()}));
        if let Some(p) = &m.properties {
            packet.insert("properties".into(), properties_json(p));
        }
        let shown = match &decoded {
            Some(s) => json!(s),
            None => json!({"type": "Buffer", "data": m.payload.to_vec()}),
        };
        let out = json!({"topic": m.topic, "payload": shown, "packet": Value::Object(packet)});
        println!("{}", serde_json::to_string_pretty(&out).unwrap());
        return;
    }
    let label = |l: &str| if log::tty() { format!("\x1b[32m{l}\x1b[39m") } else { l.to_string() };
    let mut items = vec![];
    if verbose {
        items.push(format!("{}: {m:?}", label("mqtt-packet")));
    }
    items.push(format!("{}: {}", label("received_at"), log::iso_now()));
    items.push(format!("{}: {}", label("topic"), m.topic));
    items.push(format!("{}: {}", label("qos"), m.qos));
    items.push(format!("{}: {}", label("size"), log::format_bytes(m.payload.len())));
    if m.retain {
        items.push(format!("{}: true", label("retain")));
    }
    if let Some(p) = m.properties.as_ref().filter(|p| !p.user_properties.is_empty()) {
        let up: Vec<String> =
            p.user_properties.iter().map(|(k, v)| format!("{{ key: '{k}', value: '{v}' }}")).collect();
        items.push(format!("{}: [ {} ]", label("userProperties"), up.join(", ")));
    }
    use std::io::Write;
    let mut out = std::io::stdout().lock();
    let _ = writeln!(out, "{}", items.join(", "));
    match decoded {
        Some(s) => {
            let _ = writeln!(out, "{s}\n");
        }
        None => {
            let _ = out.write_all(&m.payload);
            let _ = writeln!(out, "\n");
        }
    }
}

pub async fn subscribe(mut c: SubCmd) -> i32 {
    let conn = match resolve(&mut c.common, c.client_id.clone()) {
        Ok(v) => v,
        Err(e) => return exit_err(&e),
    };
    let clean = c.output_mode == "clean";
    let subs = subscriptions(&c.topic, &c.sub);
    let props = match subscribe_properties(&c.sub) {
        Ok(p) => p.filter(|_| conn.v5),
        Err(e) => return exit_err(&e),
    };
    let session = Session {
        keepalive: 30,
        connect_user_properties: c.conn_user_properties.clone(),
        req_response_info: c.req_response_info,
        inflight: 32,
    };
    let (client, mut el) = match client::create(&c.common, &session, &conn) {
        Ok(v) => v,
        Err(e) => return exit_err(&e),
    };
    let mut retry = Retry::new(&c.common);
    if !clean {
        log::wait("Connecting...");
    }
    loop {
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {
                client.disconnect().await;
                return 0;
            }
            ev = el.poll() => match ev {
                Ok(Event::ConnAck { response_information }) => {
                    retry.reset();
                    if !clean {
                        log::success("Connected");
                        if let (true, Some(r)) = (c.req_response_info, response_information) {
                            log::info(&format!("Response Information: {}", serde_json::to_string(&r).unwrap()));
                        }
                        for s in &subs {
                            log::wait(&format!("Subscribing to {}...", s.topic));
                        }
                    }
                    if let Err(e) = client.subscribe(&subs, props.clone()).await {
                        return exit_err(&e);
                    }
                }
                Ok(Event::SubAck(codes)) => {
                    if !clean {
                        for (s, code) in subs.iter().zip(codes) {
                            match code {
                                Ok(_) => log::success(&format!("Subscribed to {}", s.topic)),
                                Err(r) => log::fail(&format!("Subscription negated to \"{}\" with code {r}", s.topic)),
                            }
                        }
                    }
                }
                Ok(Event::Publish(m)) => print_message(&m, c.format.as_deref(), clean, c.verbose, conn.v5),
                Ok(Event::Disconnect { code, reason }) => if !clean {
                    log::warn(&format!("The Broker has actively disconnected, Reason: {reason} (Code: {code})"))
                },
                Ok(_) => {}
                Err(e) => if !retry.again(&e).await { return 1 },
            }
        }
    }
}
