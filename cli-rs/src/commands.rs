// conn, pub and sub.
use crate::cli::{Common, ConnCmd, PubCmd, PublishProps, Session, SubCmd, SubscribeOpts};
use crate::client::{self, Client, Conn, Event, EventLoop, PublishOptions};
use crate::connection_error::PollError;
use crate::{config, inspect, log, packet, payload};
use bytes::Bytes;
use flowsdk::{mqtt_client::MqttMessage, mqtt_serde::mqttv5::{subscribe::TopicSubscription, Property}};
use serde_json::json;
use std::collections::HashMap;
use std::{io::IsTerminal, time::Duration};
use tokio::io::{AsyncBufReadExt, AsyncReadExt};

pub fn exit_err(msg: &str) -> i32 {
    log::fail(msg);
    1
}

/// Resolves defaults from ~/.mqttx-cli/config and the protocol's version.
pub fn resolve(common: &mut Common, client_id: Option<String>) -> Result<Conn, String> {
    config::apply(common);
    if !matches!(common.protocol.as_deref(), Some("mqtt" | "mqtts")) {
        return Err("Invalid MQTT protocol in ~/.mqttx-cli/config".into());
    }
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
struct Retry {
    period: u64,
    max: f64,
    times: u64,
}

impl Retry {
    fn new(common: &Common) -> Self {
        Self {
            period: common.reconnect_period,
            max: common.maximum_reconnect_times.unwrap_or(10.0),
            times: 0,
        }
    }

    // The basic commands end the client on 'error'. Only a close without an
    // error (including the MQTT.js CONNACK timer) goes through the reconnect timer.
    async fn again(&mut self, err: &PollError, publishing: bool, quiet: bool) -> bool {
        if !quiet {
            for _ in 0..err.reports() {
                log::fail(&err.to_string());
            }
            if !publishing {
                log::fail("Connection closed");
            }
        }
        if !matches!(err, PollError::Closed) || self.period == 0 {
            return false;
        }
        tokio::time::sleep(Duration::from_millis(self.period)).await;
        if self.times as f64 + 1.0 > self.max {
            if !quiet {
                log::fail("Exceed the maximum reconnect times limit, stop retry");
                if !publishing {
                    log::fail("Connection closed");
                }
            }
            return false;
        }
        self.times += 1;
        if !quiet {
            let limit = if self.max == f64::INFINITY {
                "Infinity".into()
            } else {
                self.max.to_string()
            };
            log::wait(&format!("Reconnecting...[{}/{limit}]", self.times));
        }
        true
    }
}

fn response_info(requested: bool, response: Option<String>) {
    if let Some(value) = response.filter(|v| requested && !v.is_empty()) {
        let json = serde_json::to_string(&value).unwrap();
        let mut escaped = String::new();
        for ch in json.chars() {
            match ch {
                '\u{7f}'..='\u{9f}' | '\u{2028}' | '\u{2029}' => escaped.push_str(&format!("\\u{:04x}", ch as u32)),
                _ => escaped.push(ch),
            }
        }
        log::info(&format!("Response Information: {escaped}"));
    }
}

fn exit_hint() -> tokio::task::JoinHandle<()> {
    tokio::spawn(async {
        tokio::time::sleep(Duration::from_secs(1)).await;
        println!("- Press Ctrl+C to disconnect and exit");
    })
}

pub fn publish_options(props: &PublishProps, v5: bool) -> Result<PublishOptions, String> {
    let users = client::user_properties(&props.user_properties)?;
    let mut properties = Vec::new();
    if v5 {
        properties.extend(props.payload_format_indicator.then_some(Property::PayloadFormatIndicator(1)));
        properties.extend(props.message_expiry_interval.map(Property::MessageExpiryInterval));
        properties.extend(props.response_topic.clone().map(Property::ResponseTopic));
        properties.extend(props.correlation_data.as_ref().map(|s| Property::CorrelationData(s.as_bytes().to_vec())));
        properties.extend(users);
        properties.extend(props.content_type.clone().map(Property::ContentType));
    }
    Ok(PublishOptions {
        qos: props.qos,
        retain: props.retain,
        properties,
    })
}

fn flags(values: &Option<Vec<String>>, i: usize) -> bool {
    match values {
        None => false,
        Some(v) if v.is_empty() => true,
        Some(v) => v.get(i).or(v.first()).map(|s| s != "false").unwrap_or(true),
    }
}

pub fn subscriptions(topics: &[String], o: &SubscribeOpts) -> Vec<TopicSubscription> {
    topics
        .iter()
        .enumerate()
        .map(|(i, t)| TopicSubscription {
            topic_filter: t.clone(),
            qos: *o.qos.get(i).or(o.qos.first()).unwrap_or(&0),
            no_local: flags(&o.no_local, i),
            retain_as_published: flags(&o.retain_as_published, i),
            retain_handling: *o.retain_handling.get(i).or(o.retain_handling.first()).unwrap_or(&0),
        })
        .collect()
}

pub fn subscribe_properties(users: &[Property], id: Option<&usize>, v5: bool) -> Vec<Property> {
    if !v5 {
        return Vec::new();
    }
    id.into_iter()
        .map(|i| Property::SubscriptionIdentifier(*i as u32))
        .chain(users.iter().cloned())
        .collect()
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
    let (_client, mut el) = match client::create(&c.common, &session, &conn) {
        Ok(v) => v,
        Err(e) => return exit_err(&e),
    };
    let mut retry = Retry::new(&c.common);
    log::wait("Connecting...");
    let mut hint = None;
    loop {
        match el.poll().await {
            Ok(Event::ConnAck {
                response_information, ..
            }) => {
                retry.times = 0;
                log::success("Connected");
                response_info(c.req_response_info, response_information);
                hint = Some(exit_hint());
            }
            Ok(Event::Disconnect { code, reason }) => log::warn(&format!(
                "The Broker has actively disconnected, Reason: {reason} (Code: {code})"
            )),
            Ok(_) => {}
            Err(e) => {
                if !retry.again(&e, false, false).await {
                    if let Some(hint) = hint {
                        let _ = hint.await;
                    }
                    return 0;
                }
            }
        }
    }
}

/// Message bodies for `pub`, in order.
async fn bodies(c: &PubCmd) -> Result<Vec<Vec<u8>>, String> {
    if c.stdin {
        let mut buf = vec![];
        tokio::io::stdin()
            .read_to_end(&mut buf)
            .await
            .map_err(|e| e.to_string())?;
        if c.multiline {
            let text = String::from_utf8_lossy(&buf);
            return Ok(text
                .lines()
                .filter(|line| !line.is_empty())
                .map(|line| line.as_bytes().to_vec())
                .collect());
        }
        return Ok(vec![buf]);
    }
    if let Some(size) = c
        .props
        .payload_size
        .as_ref()
        .filter(|s| !s.is_empty() && c.message == "Hello From MQTTX CLI")
    {
        return Ok(vec![payload::generate(size)?]);
    }
    Ok(vec![c.message.clone().into_bytes()])
}

async fn send_message(
    client: &Client,
    el: &mut EventLoop,
    topic: &str,
    body: Vec<u8>,
    opts: &PublishOptions,
) -> Result<(), String> {
    client.publish(topic, Bytes::from(body), opts).await?;
    loop {
        match el.poll().await {
            Ok(Event::SentQos0) if opts.qos == 0 => return Ok(()),
            Ok(Event::Acked { reason: Some(r) }) => return Err(format!("Error: {r}")),
            Ok(Event::Acked { reason: None }) if opts.qos > 0 => return Ok(()),
            Ok(_) => {}
            Err(err) => return Err(err.to_string()),
        }
    }
}

pub async fn publish(mut c: PubCmd) -> i32 {
    let conn = match resolve(&mut c.common, c.client_id.clone()) {
        Ok(v) => v,
        Err(e) => return exit_err(&e),
    };
    let multiline = c.stdin && c.multiline;
    let interactive = multiline && std::io::stdin().is_terminal();
    let messages = if interactive {
        Vec::new()
    } else {
        match bodies(&c).await {
            Ok(v) => v,
            Err(e) => return exit_err(&e),
        }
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
    if !multiline || interactive {
        log::wait("Connecting...");
    }
    loop {
        match el.poll().await {
            Ok(Event::ConnAck {
                response_information, ..
            }) => {
                log::success(if interactive {
                    "Connected, input and press Enter to publish"
                } else {
                    "Connected"
                });
                response_info(c.req_response_info, response_information);
                break;
            }
            Ok(_) => {}
            Err(e) => {
                if !retry.again(&e, true, false).await {
                    return 1;
                }
            }
        }
    }
    if interactive {
        let _hint = exit_hint();
        let mut lines = tokio::io::BufReader::new(tokio::io::stdin()).lines();
        loop {
            tokio::select! {
                result = lines.next_line() => match result {
                    Ok(Some(line)) => {
                        let body = match payload::encode(line.trim().as_bytes(), c.format.as_deref()) {
                            Ok(body) => body, Err(e) => return exit_err(&e),
                        };
                        if let Err(e) = send_message(&client, &mut el, &c.topic, body, &opts).await { return exit_err(&e) }
                    }
                    Ok(None) => break,
                    Err(e) => return exit_err(&e.to_string()),
                },
                event = el.poll() => if let Err(e) = event { return exit_err(&e.to_string()); },
            }
        }
    } else {
        let count = messages.len();
        if multiline && count == 0 {
            // Node remains connected if piped input contained no non-empty lines.
            loop {
                if let Err(e) = el.poll().await {
                    return exit_err(&e.to_string());
                }
            }
        }
        if multiline {
            log::wait(&format!("Publishing {count} messages..."));
        } else {
            log::wait("Message publishing...");
        }
        for message in messages {
            // handlePipedMultiline sends UTF-8 lines directly, ignoring -f.
            let body = if multiline {
                message
            } else {
                match payload::encode(&message, c.format.as_deref()) {
                    Ok(body) => body,
                    Err(e) => return exit_err(&e),
                }
            };
            if let Err(e) = send_message(&client, &mut el, &c.topic, body, &opts).await {
                return exit_err(&e);
            }
        }
        if multiline {
            log::success(&format!("Successfully published {count} messages"));
        } else {
            log::success("Message published");
        }
    }
    client.disconnect().await;
    while let Ok(ev) = el.poll().await {
        if matches!(ev, Event::Closed) {
            break;
        }
    }
    0
}

fn print_message(m: &MqttMessage, topic: &str, format: Option<&str>, clean: bool, verbose: bool, v5: bool) {
    let decoded = match payload::decode(&m.payload, format) {
        Ok(v) => v,
        Err(e) => {
            if e.starts_with("SyntaxError:") {
                log::fail(&e);
            } else {
                log::fail(&format!("Error: {e}"));
            }
            Some(String::from_utf8_lossy(&m.payload).into_owned())
        }
    };
    if clean {
        let shown = match &decoded {
            Some(s) => json!(s),
            None => inspect::Value::Buffer(&m.payload).json(),
        };
        let out = json!({"topic": topic, "payload": shown, "packet": packet::publish(m, v5).json()});
        println!("{}", serde_json::to_string_pretty(&out).unwrap());
        return;
    }
    let label = |l: &str| {
        if log::tty() {
            format!("\x1b[32m{l}\x1b[39m")
        } else {
            l.to_string()
        }
    };
    let mut items = vec![];
    if verbose {
        items.push(format!(
            "{}: {}",
            label("mqtt-packet"),
            packet::publish(m, v5).inspect()
        ));
    }
    items.push(format!("{}: {}", label("received_at"), log::iso_now()));
    items.push(format!("{}: {topic}", label("topic")));
    items.push(format!("{}: {}", label("qos"), m.qos));
    items.push(format!("{}: {}", label("size"), log::format_bytes(m.payload.len())));
    if m.retain {
        items.push(format!("{}: true", label("retain")));
    }
    if let Some(users) = packet::user_properties(&m.properties) {
        items.push(format!(
            "{}: {}",
            label("userProperties"),
            users.inspect()
        ));
    }
    use std::io::Write;
    let mut out = std::io::stdout().lock();
    let _ = writeln!(out, "{}", items.join(", "));
    match decoded {
        Some(s) => {
            let _ = writeln!(out, "{s}\n");
        }
        None => {
            let _ = writeln!(out, "{}\n", inspect::Value::Buffer(&m.payload).inspect());
        }
    }
}

// Validate wildcard placement before sending any of the requested subscriptions.
// FlowSDK checks MQTT wire constraints, including UTF-8 length, when queuing the packet.
fn valid_filter(filter: &str) -> bool {
    let mut levels = filter.split('/').peekable();
    while let Some(level) = levels.next() {
        if level == "#" {
            return levels.peek().is_none();
        }
        if level != "+" && level.contains(['#', '+']) {
            return false;
        }
    }
    !filter.is_empty()
}

pub async fn subscribe(mut c: SubCmd) -> i32 {
    let conn = match resolve(&mut c.common, c.client_id.clone()) {
        Ok(v) => v,
        Err(e) => return exit_err(&e),
    };
    let clean = c.output_mode == "clean";
    let mut aliases = HashMap::new();
    let mut pending_qos2 = HashMap::new();
    let mut next_topic = 0;
    let mut any_granted = false;
    let subs = subscriptions(&c.topic, &c.sub);
    let users = match client::user_properties(&c.sub.user_properties) {
        Ok(users) => users,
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
    // MQTT.js sends a separate SUBSCRIBE per topic, with its own identifier.
    let subscribe_topic = |index: usize| {
        let ids = &c.sub.subscription_identifier;
        let props = subscribe_properties(&users, ids.get(index).or(ids.first()), conn.v5);
        client.subscribe(std::slice::from_ref(&subs[index]), props)
    };
    let mut retry = Retry::new(&c.common);
    if !clean {
        log::wait("Connecting...");
    }
    loop {
        match el.poll().await {
            Ok(Event::ConnAck {
                response_information,
                session_present,
            }) => {
                retry.times = 0;
                aliases.clear();
                if !session_present {
                    pending_qos2.clear();
                }
                next_topic = 0;
                any_granted = false;
                if !clean {
                    log::success("Connected");
                    response_info(c.req_response_info, response_information);
                    for s in &subs {
                        log::wait(&format!("Subscribing to {}...", s.topic_filter));
                    }
                }
                // mqtt.js rejects invalid wildcard placement before any SUBACK arrives.
                if let Some(sub) = subs.iter().find(|s| !valid_filter(&s.topic_filter)) {
                    if !clean {
                        log::fail(&format!("Error: Invalid topic {}", sub.topic_filter));
                    }
                    return 1;
                }
                if let Err(e) = subscribe_topic(0).await {
                    return exit_err(&e);
                }
            }
            Ok(Event::SubAck(codes)) => {
                for (sub, code) in subs[next_topic..].iter().zip(codes) {
                    next_topic += 1;
                    any_granted |= code.is_ok();
                    if !clean {
                        match code {
                            Ok(_) => log::success(&format!("Subscribed to {}", sub.topic_filter)),
                            Err(r) => log::fail(&format!("Subscription negated to \"{}\" with code {r}", sub.topic_filter)),
                        }
                    }
                }
                if next_topic < subs.len() {
                    if let Err(e) = subscribe_topic(next_topic).await {
                        return exit_err(&e);
                    }
                } else if !any_granted {
                    return 1;
                }
            }
            Ok(Event::Publish(m)) => {
                let mut topic = m.topic_name.as_str();
                let alias = m.properties.iter().find_map(|p| match p {
                    Property::TopicAlias(id) => Some(*id),
                    _ => None,
                });
                if let Some(alias) = alias {
                    if !topic.is_empty() {
                        aliases.insert(alias, topic.to_owned());
                    } else {
                        topic = aliases.get(&alias).map(String::as_str).unwrap_or(topic);
                    }
                }
                if m.qos == 2 {
                    pending_qos2.insert(m.packet_id.expect("QoS 2 packet id"), m);
                } else {
                    print_message(&m, topic, c.format.as_deref(), clean, c.verbose, conn.v5);
                }
            }
            Ok(Event::PubRel(id)) => {
                if let Some(m) = pending_qos2.remove(&id) {
                    // mqtt.js delivers the original stored packet (including its wire topic).
                    print_message(&m, &m.topic_name, c.format.as_deref(), clean, c.verbose, conn.v5);
                }
            }
            Ok(Event::Disconnect { code, reason }) => {
                if !clean {
                    log::warn(&format!(
                        "The Broker has actively disconnected, Reason: {reason} (Code: {code})"
                    ))
                }
            }
            Ok(_) => {}
            Err(e) => {
                if !retry.again(&e, false, clean).await {
                    return 0;
                }
            }
        }
    }
}
