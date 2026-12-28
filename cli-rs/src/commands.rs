// conn, pub and sub.
use crate::cli::{Common, ConnCmd, PubCmd, PublishProps, Session, SubCmd, SubscribeOpts};
use crate::client::{self, Client, Conn, Event, EventLoop, PublishOptions};
use crate::connection_error::PollError;
use crate::{config, log, packet, payload};
use bytes::Bytes;
use flowsdk::{
    mqtt_client::MqttMessage,
    mqtt_serde::mqttv5::{subscribe::TopicSubscription, Property},
};
use std::collections::HashMap;
use std::fs::OpenOptions;
use std::io::{self, IsTerminal, Write};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt};

pub fn exit_err(msg: &str) -> i32 {
    log::fail(msg);
    1
}

/// Resolves defaults from ~/.mqttx-cli/config and the protocol's version.
pub fn resolve(common: &mut Common, client_id: Option<String>) -> Result<Conn, String> {
    config::apply(common)?;
    let protocol = match common.protocol.as_deref() {
        Some(p @ ("mqtt" | "mqtts")) => p.to_owned(),
        Some(p @ ("ws" | "wss")) => crate::arguments::unsupported(p),
        _ => return Err("Invalid MQTT protocol in ~/.mqttx-cli/config".into()),
    };
    Ok(Conn {
        host: common.hostname.clone().unwrap(),
        port: common.port.unwrap(),
        protocol,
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

    // The SDK runs the reconnect timer. Only decide whether the command can continue.
    fn again(&mut self, err: &PollError, quiet: bool) -> bool {
        if !quiet {
            log::fail(&err.to_string());
        }
        if !err.should_retry() || self.period == 0 || self.times as f64 + 1.0 > self.max {
            if quiet {
                log::fail(&err.to_string());
            }
            return false;
        }
        self.times += 1;
        if !quiet {
            log::wait(&format!("Reconnecting... [{}/{}]", self.times, self.max));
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
                '\u{7f}'..='\u{9f}' | '\u{2028}' | '\u{2029}' => {
                    escaped.push_str(&format!("\\u{:04x}", ch as u32))
                }
                _ => escaped.push(ch),
            }
        }
        log::info(&format!("Response Information: {escaped}"));
    }
}

fn exit_hint() -> tokio::task::JoinHandle<()> {
    tokio::spawn(async {
        tokio::time::sleep(Duration::from_secs(1)).await;
        let _ = log::line("- Press Ctrl+C to disconnect and exit");
    })
}

pub fn publish_options(props: &PublishProps, v5: bool) -> Result<PublishOptions, String> {
    let users = client::user_properties(&props.user_properties)?;
    let mut properties = Vec::new();
    if v5 {
        properties.extend(
            props
                .payload_format_indicator
                .then_some(Property::PayloadFormatIndicator(1)),
        );
        properties.extend(
            props
                .message_expiry_interval
                .map(Property::MessageExpiryInterval),
        );
        properties.extend(props.response_topic.clone().map(Property::ResponseTopic));
        properties.extend(
            props
                .correlation_data
                .as_ref()
                .map(|s| Property::CorrelationData(s.as_bytes().to_vec())),
        );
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
            retain_handling: *o
                .retain_handling
                .get(i)
                .or(o.retain_handling.first())
                .unwrap_or(&0),
        })
        .collect()
}

pub fn subscribe_properties(users: &[Property], id: Option<&u32>, v5: bool) -> Vec<Property> {
    if !v5 {
        return Vec::new();
    }
    id.into_iter()
        .map(|i| Property::SubscriptionIdentifier(*i))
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
        compact: false,
    };
    let (_client, mut el) = match client::create(&c.common, &session, &conn).await {
        Ok(v) => v,
        Err(e) => return exit_err(&e),
    };
    let mut retry = Retry::new(&c.common);
    log::wait("Connecting...");
    let mut _hint = None;
    loop {
        match el.poll().await {
            Ok(Event::ConnAck {
                response_information,
                ..
            }) => {
                retry.times = 0;
                log::success("Connected");
                response_info(c.req_response_info, response_information);
                _hint = Some(exit_hint());
            }
            Ok(Event::Disconnect { code, reason }) => log::warn(&format!(
                "The Broker has actively disconnected, Reason: {reason} (Code: {code})"
            )),
            Ok(_) => {}
            Err(e) => {
                if !retry.again(&e, false) {
                    return 1;
                }
            }
        }
    }
}

/// Resolve one payload before connecting, even for a multi-client benchmark.
pub async fn publish_body(props: &PublishProps, message: String) -> Result<Vec<u8>, String> {
    if let Some(path) = &props.file_read {
        // Opening or reading a pipe can block while bench is waiting for Ctrl+C.
        let input = path.clone();
        return tokio::task::spawn_blocking(move || payload::read_file(&input))
            .await
            .map_err(|e| format!("Cannot read {}: {e}", path.display()))?;
    }
    match props.generated_size(&message) {
        Some(size) => payload::generate(size),
        None => Ok(message.into_bytes()),
    }
}

/// Validate one-shot payloads before opening a connection with a potential Will.
async fn bodies(c: &mut PubCmd) -> Result<Vec<Vec<u8>>, String> {
    let body = if c.stdin {
        let mut buf = vec![];
        tokio::io::stdin()
            .read_to_end(&mut buf)
            .await
            .map_err(|e| e.to_string())?;
        if c.multiline {
            // Piped multiline input sends UTF-8 lines directly, ignoring -f.
            let text = String::from_utf8_lossy(&buf);
            return Ok(text
                .lines()
                .filter(|line| !line.is_empty())
                .map(|line| line.as_bytes().to_vec())
                .collect());
        }
        buf
    } else {
        publish_body(&c.props, std::mem::take(&mut c.message)).await?
    };
    match c.format.as_deref() {
        None | Some("binary") => Ok(vec![body]),
        Some(format) => Ok(vec![payload::encode(&body, Some(format))?]),
    }
}

async fn send_message(
    client: &Client,
    el: &mut EventLoop,
    topic: &str,
    body: Vec<u8>,
    opts: &PublishOptions,
    common: &Common,
) -> Result<(), String> {
    let mut retry = Retry::new(common);
    // Submit once. Only the SDK can continue this particular QoS exchange.
    let publication = client.publish(topic, Bytes::from(body), opts)?;
    let finish = publication.finish();
    tokio::pin!(finish);
    loop {
        tokio::select! {
            biased;
            result = &mut finish => return result.map_err(|e| e.to_string()),
            event = el.poll() => if let Err(e) = event {
                if common.clean || opts.qos == 0 || !retry.again(&e, false) {
                    return Err(client::PublishFailure::Unknown(e.to_string()).to_string());
                }
            },
        }
    }
}

/// Follows the connection while `pub` has nothing to send. Returns whether it is
/// online, or `None` once the retry settings say to stop.
fn idle_event(event: Result<Event, PollError>, online: bool, retry: &mut Retry) -> Option<bool> {
    match event {
        Ok(Event::ConnAck { .. }) => {
            retry.times = 0;
            log::success("Connected");
            Some(true)
        }
        Ok(_) => Some(online),
        Err(e) => retry.again(&e, false).then_some(false),
    }
}

pub async fn publish(mut c: PubCmd) -> i32 {
    let conn = match resolve(&mut c.common, c.client_id.clone()) {
        Ok(v) => v,
        Err(e) => return exit_err(&e),
    };
    // File input takes precedence even on an interactive terminal with -s -M.
    if c.props.file_read.is_some() {
        c.stdin = false;
    }
    let multiline = c.stdin && c.multiline;
    let interactive = multiline && std::io::stdin().is_terminal();
    let messages = if interactive {
        Vec::new()
    } else {
        match bodies(&mut c).await {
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
        compact: false,
    };
    let (client, mut el) = match client::create(&c.common, &session, &conn).await {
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
                response_information,
                ..
            }) => {
                log::success(if interactive {
                    "Connected, input and press Enter to publish"
                } else {
                    "Connected"
                });
                response_info(c.req_response_info, response_information);
                retry.times = 0;
                break;
            }
            Ok(_) => {}
            Err(e) => {
                if !retry.again(&e, false) {
                    return 1;
                }
            }
        }
    }
    if interactive {
        let _hint = exit_hint();
        let mut online = true;
        let mut lines = tokio::io::BufReader::new(tokio::io::stdin()).lines();
        loop {
            tokio::select! {
                // Leave input unread until there is a connection to publish it on.
                result = lines.next_line(), if online => match result {
                    Ok(Some(line)) => {
                        let body = match payload::encode(line.trim().as_bytes(), c.format.as_deref()) {
                            Ok(body) => body,
                            Err(e) => {
                                client.disconnect().await;
                                return exit_err(&e);
                            }
                        };
                        if let Err(e) = send_message(&client, &mut el, &c.topic, body, &opts, &c.common).await { return exit_err(&e) }
                    }
                    Ok(None) => break,
                    Err(e) => return exit_err(&e.to_string()),
                },
                event = el.poll() => match idle_event(event, online, &mut retry) {
                    Some(now) => online = now,
                    None => return 1,
                },
            }
        }
    } else {
        let count = messages.len();
        if multiline && count == 0 {
            // Node remains connected if piped input contained no non-empty lines.
            while idle_event(el.poll().await, true, &mut retry).is_some() {}
            return 1;
        }
        if multiline {
            log::wait(&format!("Publishing {count} messages..."));
        } else {
            log::wait("Message publishing...");
        }
        for body in messages {
            if let Err(e) = send_message(&client, &mut el, &c.topic, body, &opts, &c.common).await {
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
    0
}

fn decode_message(m: &MqttMessage, format: Option<&str>) -> Option<String> {
    match payload::decode(&m.payload, format) {
        Ok(v) => v,
        Err(e) => {
            if e.starts_with("SyntaxError:") {
                log::fail(&e);
            } else {
                log::fail(&format!("Error: {e}"));
            }
            Some(String::from_utf8_lossy(&m.payload).into_owned())
        }
    }
}

fn print_message(
    m: &MqttMessage,
    decoded: Option<&str>,
    clean: bool,
    verbose: bool,
    v5: bool,
) -> io::Result<()> {
    let topic = &m.topic_name;
    if clean {
        return log::raw_line(packet::clean(m, v5, decoded));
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
            packet::verbose(m, v5)
        ));
    }
    items.push(format!("{}: {}", label("received_at"), log::iso_now()));
    items.push(format!("{}: {topic}", label("topic")));
    items.push(format!("{}: {}", label("qos"), m.qos));
    items.push(format!(
        "{}: {}",
        label("size"),
        log::format_bytes(m.payload.len())
    ));
    if m.retain {
        items.push(format!("{}: true", label("retain")));
    }
    if let Some(users) = packet::user_properties(&m.properties) {
        items.push(format!("{}: {}", label("userProperties"), users));
    }
    let head = items.join(", ");
    match decoded {
        Some(s) => log::line(format_args!("{head}\n{s}\n")),
        None => {
            let preview = &m.payload[..m.payload.len().min(50)];
            let suffix = if preview.len() < m.payload.len() {
                " …"
            } else {
                ""
            };
            log::line(format_args!("{head}\n{preview:02x?}{suffix}\n"))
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
    let mut pending_qos2 = HashMap::new();
    let mut next_topic = 0;
    let mut any_granted = false;
    let subs = subscriptions(&c.topic, &c.sub);
    let users = match client::user_properties(&c.sub.user_properties) {
        Ok(users) => users,
        Err(e) => return exit_err(&e),
    };
    let mut output = if let Some(path) = &c.file_write {
        if c.format.is_none() && payload::binary_file(path) {
            c.format = Some("binary".into());
        }
        match OpenOptions::new().create(true).append(true).open(path) {
            Ok(file) => Some((path, file)),
            Err(e) => return exit_err(&format!("Cannot open {}: {e}", path.display())),
        }
    } else {
        None
    };
    let delimiter = c.delimiter.as_deref().unwrap_or("\n").as_bytes();
    let session = Session {
        keepalive: 30,
        connect_user_properties: c.conn_user_properties.clone(),
        req_response_info: c.req_response_info,
        inflight: 32,
        compact: false,
    };
    let (client, mut el) = match client::create(&c.common, &session, &conn).await {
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
        let message = match el.poll().await {
            Ok(Event::ConnAck {
                response_information,
                session_present,
            }) => {
                if !session_present {
                    pending_qos2.clear();
                    next_topic = 0;
                    any_granted = false;
                }
                if !clean {
                    log::success("Connected");
                    response_info(c.req_response_info, response_information);
                    for s in &subs[next_topic..] {
                        log::wait(&format!("Subscribing to {}...", s.topic_filter));
                    }
                }
                // A resumed session keeps acknowledged subscriptions. Replacing
                // them can trigger a second delivery of every retained message.
                if next_topic == subs.len() {
                    retry.times = 0;
                    continue;
                }
                // Reject invalid wildcard placement before submitting any filter.
                if let Some(sub) = subs.iter().find(|s| !valid_filter(&s.topic_filter)) {
                    if !clean {
                        log::fail(&format!("Error: Invalid topic {}", sub.topic_filter));
                    }
                    return 1;
                }
                if let Err(e) = subscribe_topic(next_topic).await {
                    return exit_err(&e);
                }
                continue;
            }
            Ok(Event::SubAck(codes)) => {
                for (sub, code) in subs[next_topic..].iter().zip(codes) {
                    next_topic += 1;
                    any_granted |= code.is_ok();
                    if !clean {
                        match code {
                            Ok(_) => log::success(&format!("Subscribed to {}", sub.topic_filter)),
                            Err(r) => log::fail(&format!(
                                "Subscription negated to \"{}\" with code {r}",
                                sub.topic_filter
                            )),
                        }
                    }
                }
                if next_topic < subs.len() {
                    if let Err(e) = subscribe_topic(next_topic).await {
                        return exit_err(&e);
                    }
                } else if !any_granted {
                    return 1;
                } else {
                    // A CONNACK alone cannot make the subscription usable.
                    retry.times = 0;
                }
                continue;
            }
            Ok(Event::Publish(m)) if m.qos == 2 => {
                pending_qos2.insert(m.packet_id.expect("QoS 2 packet id"), m);
                continue;
            }
            Ok(Event::Publish(m)) => m,
            Ok(Event::PubRel(id)) => match pending_qos2.remove(&id) {
                Some(m) => m,
                None => continue,
            },
            Ok(Event::Disconnect { code, reason }) => {
                if !clean {
                    log::warn(&format!(
                        "The Broker has actively disconnected, Reason: {reason} (Code: {code})"
                    ))
                }
                continue;
            }
            Err(e) => {
                if !retry.again(&e, clean) {
                    return 1;
                }
                continue;
            }
        };
        let decoded = decode_message(&message, c.format.as_deref());
        if let Some((path, file)) = &mut output {
            // The default display is lossy UTF-8. Keep the original bytes in the file.
            let bytes = match (&c.format, &decoded) {
                (Some(_), Some(text)) => text.as_bytes(),
                _ => &message.payload[..],
            };
            if let Err(e) = file
                .write_all(bytes)
                .and_then(|_| file.write_all(delimiter))
            {
                drop(el);
                client.disconnect().await;
                return exit_err(&format!("Cannot append to {}: {e}", path.display()));
            }
        }
        if let Err(e) = print_message(&message, decoded.as_deref(), clean, c.verbose, conn.v5) {
            // Release the SDK event handler if it is waiting on a full queue.
            drop(el);
            client.disconnect().await;
            return match e.kind() {
                io::ErrorKind::BrokenPipe => 0,
                _ => exit_err(&format!("Cannot write to stdout: {e}")),
            };
        }
    }
}
