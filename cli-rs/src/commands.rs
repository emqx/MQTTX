// conn, pub and sub.
use crate::batch::publish::{Connection, Outgoing};
use crate::cli::{Common, ConnCmd, Delivery, PubCmd, PublishProps, Session, SubCmd, SubscribeOpts};
use crate::client::{self, Client, Conn, Event, EventLoop, PublishOptions};
use crate::connection_error::PollError;
use crate::schema::Schema;
use crate::{batch, config, log, payload};
use bytes::Bytes;
use flowsdk::mqtt_serde::mqttv5::{subscribe::TopicSubscription, Property};
use futures_util::FutureExt;
use std::collections::HashMap;
use std::io::{self, IsTerminal};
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

fn response_info(requested: bool, properties: &[Property]) {
    if !requested {
        return;
    }
    if let Some(value) = properties.iter().find_map(|p| match p {
        Property::ResponseInformation(value) if !value.is_empty() => Some(value),
        _ => None,
    }) {
        let json = serde_json::to_string(value).unwrap();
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

pub fn publish_options(props: &Delivery, v5: bool) -> Result<PublishOptions, String> {
    if !v5 && props.topic_alias.is_some() {
        return Err("--topic-alias requires MQTT 5.0.".into());
    }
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
        properties.extend(props.topic_alias.map(Property::TopicAlias));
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
            Ok(Event::ConnAck { properties, .. }) => {
                retry.times = 0;
                log::success("Connected");
                response_info(c.req_response_info, &properties);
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
async fn bodies(c: &mut PubCmd, schema: &Schema) -> Result<Vec<Vec<u8>>, String> {
    let body = if c.stdin {
        let mut buf = vec![];
        tokio::io::stdin()
            .read_to_end(&mut buf)
            .await
            .map_err(|e| e.to_string())?;
        if c.multiline {
            // Validate every non-empty line before connecting. Split on bytes
            // so raw input survives even if it is not UTF-8.
            return buf
                .split_inclusive(|byte| *byte == b'\n')
                .enumerate()
                .filter_map(|(index, line)| {
                    let line = match line.strip_suffix(b"\n") {
                        Some(line) => line.strip_suffix(b"\r").unwrap_or(line),
                        None => line,
                    };
                    (!line.is_empty()).then_some((index + 1, line))
                })
                .map(|(n, line)| {
                    schema
                        .encode(line.to_vec(), c.format.as_deref())
                        .map_err(|e| format!("Line {n}: {e}"))
                })
                .collect();
        }
        buf
    } else {
        publish_body(&c.props, c.message.pop().unwrap_or_default()).await?
    };
    Ok(vec![schema.encode(body, c.format.as_deref())?])
}

async fn send_message(
    client: &Client,
    el: &mut EventLoop,
    topic: &str,
    body: Bytes,
    opts: &mut PublishOptions,
    common: &Common,
) -> Result<Option<(bool, Vec<Property>)>, String> {
    let mut retry = Retry::new(common);
    // Submit once. Only the SDK can continue this particular QoS exchange.
    let publication = client.publish(topic, body, opts)?;
    let finish = publication.finish();
    tokio::pin!(finish);
    let mut resumed = None;
    let result = loop {
        tokio::select! {
            // The resumed CONNACK and the replay's PUBACK may both be ready.
            // Read the new limits before returning the receipt.
            biased;
            event = el.poll() => match event {
                Ok(Event::ConnAck { session_present, properties }) => {
                    resumed = Some((session_present, properties));
                }
                Ok(_) => {}
                Err(e) => {
                    // FlowSDK handles replay. Drop the old alias for future sends.
                    opts.clear_alias();
                    if common.clean || opts.qos == 0 || !retry.again(&e, false) {
                        // A close immediately after a PUBACK cannot undo it.
                        if let Some(result) = finish.as_mut().now_or_never() {
                            break result;
                        }
                        return Err(client::PublishFailure::Unknown(e.to_string()).to_string());
                    }
                }
            },
            result = &mut finish => break result,
        }
    };
    result.map(|()| resumed).map_err(|e| e.to_string())
}

/// Follows the connection while `pub` has nothing to send. Returns whether it is
/// online, or `None` once the retry settings say to stop.
fn idle_event(
    event: Result<Event, PollError>,
    online: bool,
    retry: &mut Retry,
    opts: &mut PublishOptions,
) -> Option<bool> {
    match event {
        Ok(Event::ConnAck { .. }) => {
            retry.times = 0;
            log::success("Connected");
            Some(true)
        }
        Ok(_) => Some(online),
        Err(e) => {
            opts.clear_alias();
            retry.again(&e, false).then_some(false)
        }
    }
}

fn publish_session(c: &PubCmd) -> Session {
    Session {
        keepalive: c.keepalive,
        connect_user_properties: c.conn_user_properties.clone(),
        req_response_info: c.req_response_info,
        inflight: 32,
        compact: false,
    }
}

fn empty_publish(c: &PubCmd, conn: &Conn, message: &str) -> i32 {
    if c.common.save_options.is_some() {
        if let Err(e) = client::prepare(&c.common, &publish_session(c), conn) {
            return exit_err(&e);
        }
    }
    log::success(message);
    0
}

pub async fn publish(mut c: PubCmd) -> i32 {
    let conn = match resolve(&mut c.common, c.client_id.clone()) {
        Ok(v) => v,
        Err(e) => return exit_err(&e),
    };
    let mut opts = match publish_options(&c.props.delivery, conn.v5) {
        Ok(v) => v,
        Err(e) => return exit_err(&e),
    };
    if c.props.batch && (c.schema.protobuf_path.is_some() || c.schema.avsc_path.is_some()) {
        return exit_err("Batch publishing (-b) cannot be combined with Protobuf or Avro.");
    }
    let schema = match Schema::load(&c.schema) {
        Ok(schema) => schema,
        Err(e) => return exit_err(&e),
    };
    if c.line_mode {
        c.stdin = true;
        c.multiline = true;
    }
    let mut selection = match Connection::new(
        &c.common,
        &c.props,
        &c.topic,
        &mut c.conn_user_properties,
        false,
    ) {
        Ok(s) => s,
        Err(e) => return exit_err(&e),
    };
    let batch = if c.props.batch {
        match Outgoing::read(&c).await {
            Ok(out) if out.count == 0 => {
                return empty_publish(&c, &conn, "No batch items to publish.");
            }
            Ok(out) => Some(out),
            Err(e) => return exit_err(&e),
        }
    } else {
        None
    };
    // File input takes precedence even on an interactive terminal with -s -M.
    if c.props.file_read.is_some() {
        c.stdin = false;
    }
    let multiline = c.stdin && c.multiline;
    let interactive = multiline && std::io::stdin().is_terminal();
    let messages = if interactive || batch.is_some() {
        Vec::new()
    } else {
        match bodies(&mut c, &schema).await {
            Ok(v) if v.is_empty() => {
                return empty_publish(&c, &conn, "No messages to publish");
            }
            Ok(v) => v,
            Err(e) => return exit_err(&e),
        }
    };
    let session = publish_session(&c);
    let (client, mut el) = match client::create(&c.common, &session, &conn).await {
        Ok(v) => v,
        Err(e) => return exit_err(&e),
    };
    let mut retry = Retry::new(&c.common);
    if !multiline || interactive {
        log::wait("Connecting...");
    }
    let broker = loop {
        match el.poll().await {
            Ok(Event::ConnAck {
                session_present,
                properties,
            }) => {
                if let Err(e) = opts.check_alias(&properties) {
                    client.disconnect().await;
                    return exit_err(&e);
                }
                let broker = if batch.is_some() {
                    match selection.check(session_present, &properties, &opts) {
                        Ok(b) => b,
                        Err(e) => {
                            client.disconnect().await;
                            return exit_err(&e);
                        }
                    }
                } else {
                    batch::publish::Broker::default()
                };
                log::success(if interactive {
                    "Connected, input and press Enter to publish"
                } else {
                    "Connected"
                });
                response_info(c.req_response_info, &properties);
                retry.times = 0;
                break broker;
            }
            Ok(_) => {}
            Err(e) => {
                if !retry.again(&e, false) {
                    return 1;
                }
            }
        }
    };
    if let Some(mut batch) = batch {
        let result = async {
            let mut maximum = broker.maximum;
            let mut batches = 0;
            loop {
                let packets = || batch.packets(&c, &opts, maximum);
                for packet in packets() {
                    packet?;
                }
                if batches == 0 {
                    log::wait("Message publishing...");
                }
                let mut sent = 0;
                let mut resumed = None;
                for packet in packets() {
                    let (count, body) = packet?;
                    let (topic, mut options) =
                        batch::publish::wire(&c.topic, conn.v5, &opts, count)?;
                    batch.adjust_expiry(&mut options)?;
                    sent += body.len();
                    resumed = send_message(&client, &mut el, &topic, body, &mut options, &c.common)
                        .await?;
                    batches += 1;
                    if resumed.is_some() {
                        break;
                    }
                }
                let Some((present, properties)) = resumed else {
                    break;
                };
                // The SDK finished the outstanding packet intact. Validate
                // and split only the suffix that has never been submitted.
                batch.discard_sent(sent);
                opts.clear_alias();
                maximum = selection.check(present, &properties, &opts)?.maximum;
            }
            log::success(&format!(
                "Published {} {} in {batches} {}",
                batch.count,
                if batch.count == 1 { "item" } else { "items" },
                if batches == 1 { "batch" } else { "batches" }
            ));
            Ok::<_, String>(())
        }
        .await;
        if let Err(e) = result {
            client.disconnect().await;
            return exit_err(&e);
        }
    } else if interactive {
        let _hint = exit_hint();
        let mut online = true;
        let mut lines = tokio::io::BufReader::new(tokio::io::stdin()).lines();
        loop {
            tokio::select! {
                // Leave input unread until there is a connection to publish it on.
                result = lines.next_line(), if online => match result {
                    Ok(Some(line)) => {
                        let body = match schema.encode(line.trim().as_bytes().to_vec(), c.format.as_deref()) {
                            Ok(body) => body,
                            Err(e) => {
                                client.disconnect().await;
                                return exit_err(&e);
                            }
                        };
                        if let Err(e) = send_message(&client, &mut el, &c.topic, body.into(), &mut opts, &c.common).await { return exit_err(&e) }
                    }
                    Ok(None) => break,
                    Err(e) => return exit_err(&e.to_string()),
                },
                event = el.poll() => match idle_event(event, online, &mut retry, &mut opts) {
                    Some(now) => online = now,
                    None => return 1,
                },
            }
        }
    } else {
        let count = messages.len();
        if multiline {
            log::wait(&format!("Publishing {count} messages..."));
        } else {
            log::wait("Message publishing...");
        }
        for body in messages {
            if let Err(e) = send_message(
                &client,
                &mut el,
                &c.topic,
                body.into(),
                &mut opts,
                &c.common,
            )
            .await
            {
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

pub fn valid_filter(filter: &str, v5: bool) -> bool {
    use flowsdk::mqtt_serde::{validate_shared_subscription, validate_topic_filter};
    validate_topic_filter(filter).is_ok() && (!v5 || validate_shared_subscription(filter).is_ok())
}

pub async fn subscribe(mut c: SubCmd) -> i32 {
    let conn = match resolve(&mut c.common, c.client_id.clone()) {
        Ok(v) => v,
        Err(e) => return exit_err(&e),
    };
    if let Some(topic) = c.topic.iter().find(|t| !valid_filter(t, conn.v5)) {
        return exit_err(&format!("Error: Invalid topic {topic}"));
    }
    if c.sub.batch {
        if let Err(e) = batch::validate_subscription(&c.common, &c.sub.qos, &c.topic) {
            return exit_err(&e);
        }
    }
    let clean = c.output_mode == "clean";
    let mut pending_qos2 = HashMap::new();
    let mut next_topic = 0;
    let mut any_granted = false;
    let subs = subscriptions(&c.topic, &c.sub);
    let users = match client::user_properties(&c.sub.user_properties) {
        Ok(users) => users,
        Err(e) => return exit_err(&e),
    };
    let mut output = match crate::subscription::Output::new(&c) {
        Ok(output) => output,
        Err(e) => return exit_err(&e),
    };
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
                session_present,
                properties,
            }) => {
                if !session_present {
                    pending_qos2.clear();
                    next_topic = 0;
                    any_granted = false;
                }
                if !clean {
                    log::success("Connected");
                    response_info(c.req_response_info, &properties);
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
        if let Err(e) = output.show(&message, conn.v5) {
            // Release the SDK event handler if it is waiting on a full queue.
            drop(el);
            client.disconnect().await;
            return match e.kind() {
                io::ErrorKind::BrokenPipe => 0,
                _ => exit_err(&e.to_string()),
            };
        }
    }
}
