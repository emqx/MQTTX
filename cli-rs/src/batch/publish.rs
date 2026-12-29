use super::{
    append, frame, frame_size, markers, parse_count, parse_topic, separator, single, valid_topic,
    validate, values, PROTOCOL,
};
use crate::cli::{Common, PubCmd, PublishProps};
use crate::client::{self, PublishOptions};
use crate::{commands, log, packet, payload};
use bytes::Bytes;
use flowsdk::mqtt_serde::mqttv5::Property;
use std::time::Instant;

#[derive(Clone, Copy, Default)]
pub struct Connection {
    v5: bool,
    offered: bool,
    required: bool,
    confirmed: bool,
    connected: bool,
}

impl Connection {
    pub fn new(
        common: &Common,
        props: &PublishProps,
        topic: &str,
        connect_users: &mut Vec<String>,
        bench: bool,
    ) -> Result<Self, String> {
        let v5 = common.mqtt_version.starts_with('5');
        if props.batch_negotiate && !(props.batch && v5) {
            return Err("--batch-negotiate requires batch publishing with MQTT 5.0.".into());
        }
        if props.split.is_some() {
            if !bench && !props.batch {
                return Err("--split requires -b.".into());
            }
            if bench && props.batch {
                return Err(
                    "bench pub -b uses the whole file per item. --split is not supported.".into(),
                );
            }
            if bench {
                return Err("bench pub --split is not supported.".into());
            }
            if props.file_read.is_none() {
                return Err("--split requires --file-read.".into());
            }
        }
        if !props.batch {
            return Ok(Self::default());
        }
        validate(common, &[props.qos])?;
        if topic.starts_with("$batch/") {
            let hint = parse_topic(topic)
                .ok()
                .filter(|(n, _)| parse_count(n).is_ok())
                .map(|(_, t)| format!(" Try: -t {t}"))
                .unwrap_or_default();
            return Err(format!(
                "With -b, use -t without the $batch/{{N}}/ prefix.{hint}"
            ));
        }
        if !valid_topic(topic, v5) {
            return Err(format!(
                "Invalid topic for -b: {topic} (INVALID_BATCH_TOPIC)."
            ));
        }
        if !v5 && props.retain {
            return Err("MQTT 3.1.1 batches cannot be retained.".into());
        }
        if props.payload_format_indicator {
            return Err("Batch publishing requires Payload Format Indicator to be off.".into());
        }
        if markers(&client::user_properties(&props.user_properties)?) {
            return Err("-b sets batch-format and batch-size. Remove them from -up.".into());
        }
        let users = client::user_properties(connect_users)?;
        if props.batch_negotiate {
            if values(&users, "batch-publish").next().is_some() {
                return Err("--batch-negotiate cannot be combined with -Cup batch-publish.".into());
            }
            connect_users.push("batch-publish: v1".into());
        }
        let offered =
            v5 && (props.batch_negotiate || single(&users, "batch-publish") == Some("v1"));
        // FlowSDK checks MQTT limits on replay, but its engine replays before our
        // CONNACK callback can verify the application-level user property again.
        if offered
            && props.qos == 1
            && !common.clean
            && common.reconnect_period > 0
            && common.maximum_reconnect_times.unwrap_or(10.0) >= 1.0
        {
            return Err("Cannot verify batch-publish=v1 before automatic QoS 1 replay with --no-clean. Use -rp 0, a clean session, or omit negotiation.".into());
        }
        Ok(Self {
            v5,
            offered,
            required: props.batch_negotiate,
            ..Self::default()
        })
    }

    pub fn check(
        &mut self,
        present: bool,
        props: &[Property],
        opts: &PublishOptions,
    ) -> Result<Broker, String> {
        if self.v5 && present && !self.connected {
            return Err("Cannot resume a batch session without local session state.".into());
        }
        let confirmed = self.offered && single(props, "batch-publish") == Some("v1");
        if self.confirmed && present && !confirmed {
            return Err("Broker did not confirm batch-publish=v1 on session resume.".into());
        }
        if self.required && !confirmed {
            return Err("Broker did not return batch-publish=v1 exactly once.".into());
        }
        let mut broker = Broker::default();
        for prop in props {
            match prop {
                Property::MaximumQoS(0) if opts.qos > 0 => {
                    return Err("Cannot publish a QoS 1 batch with broker Maximum QoS 0.".into())
                }
                Property::RetainAvailable(0) if opts.retain => {
                    return Err("Broker does not support retained batches.".into())
                }
                Property::MaximumPacketSize(size) => broker.maximum = Some(*size as usize),
                Property::ReceiveMaximum(n) => broker.receive_maximum = Some(*n as usize),
                _ => {}
            }
        }
        if confirmed {
            log::success("Broker accepted batch-publish=v1 (QoS 0/1).");
        }
        self.connected = true;
        self.confirmed = confirmed;
        Ok(broker)
    }
}

#[derive(Default)]
pub struct Broker {
    pub maximum: Option<usize>,
    pub receive_maximum: Option<usize>,
}

pub fn wire(
    topic: &str,
    v5: bool,
    opts: &PublishOptions,
    count: u16,
) -> Result<(String, PublishOptions), String> {
    if !valid_topic(topic, v5) {
        return Err(format!(
            "Invalid topic for -b: {topic} (INVALID_BATCH_TOPIC)."
        ));
    }
    let mut opts = opts.clone();
    if v5 {
        opts.properties
            .push(Property::UserProperty("batch-format".into(), "v1".into()));
        opts.properties.push(Property::UserProperty(
            "batch-size".into(),
            count.to_string(),
        ));
        Ok((topic.to_owned(), opts))
    } else {
        let wire = format!("$batch/{count}/{topic}");
        if wire.len() > u16::MAX as usize {
            return Err(format!("Batch topic exceeds the MQTT byte limit: {topic}."));
        }
        Ok((wire, opts))
    }
}

pub fn check_size(
    topic: &str,
    opts: &PublishOptions,
    bytes: usize,
    v5: bool,
    maximum: Option<usize>,
) -> Result<(), String> {
    let remaining = packet::publish_remaining_length(topic, bytes, opts.qos, &opts.properties, v5);
    check_remaining(remaining, maximum)
}

fn check_remaining(remaining: usize, maximum: Option<usize>) -> Result<(), String> {
    if remaining > PROTOCOL.batch_max_bytes as usize {
        return Err("PUBLISH exceeds MQTT packet size limit.".into());
    }
    let size = 1 + packet::varint_len(remaining) + remaining;
    if let Some(maximum) = maximum.filter(|max| size > *max) {
        return Err(format!(
            "Batch packet too large: {size} bytes, broker Maximum Packet Size is {maximum}."
        ));
    }
    Ok(())
}

pub fn repeat(item: &[u8], count: u16) -> Result<Bytes, String> {
    let bytes = frame_size(item)
        .checked_mul(count as usize)
        .filter(|n| *n <= PROTOCOL.batch_max_bytes as usize)
        .ok_or("BATCH_LIMIT_EXCEEDED")?;
    let mut data = Vec::with_capacity(bytes);
    for _ in 0..count {
        append(&mut data, item);
    }
    Ok(data.into())
}

pub struct Outgoing {
    data: Bytes,
    pub count: usize,
    accepted_at: Instant,
}

impl Outgoing {
    pub async fn read(c: &PubCmd) -> Result<Self, String> {
        if c.stdin || c.multiline {
            return Err("-b reads items from -m or --file-read (one per line). For piped input use --file-read /dev/stdin.".into());
        }
        if c.props.payload_size.is_some() {
            return Err("-S is not supported with -b. Use -m or --file-read.".into());
        }
        if c.props.file_read.is_none() {
            return Self::encode(c, c.message.iter().map(String::as_bytes));
        }
        const NEWLINE: &str = r"\r?\n";
        let pattern = match c.props.split.as_deref() {
            None | Some("\n" | r"\n") => NEWLINE,
            Some(custom) => custom,
        };
        let regex = separator(pattern)?;
        let input = commands::publish_body(&c.props, String::new()).await?;
        // A newline always consumes at least one byte. Only custom patterns
        // need a separate pass to reject zero-width matches in this input.
        if pattern != NEWLINE {
            super::record_count(&regex, &input)?;
        }
        let mut source = regex.split(&input).peekable();
        // Only pub treats a final separator as a line terminator.
        Self::encode(
            c,
            std::iter::from_fn(|| {
                let item = source.next()?;
                (!item.is_empty() || source.peek().is_some()).then_some(item)
            }),
        )
    }

    fn encode<'a>(c: &PubCmd, items: impl Iterator<Item = &'a [u8]>) -> Result<Self, String> {
        let accepted_at = Instant::now();
        let mut data = Vec::new();
        let mut count = 0;
        for item in items {
            let encoded;
            let body = match c.format.as_deref() {
                None | Some("binary") => item,
                format => {
                    encoded = payload::encode(item, format)?;
                    &encoded
                }
            };
            count += 1;
            let size = frame_size(body);
            let limit = c.limits.batch_max_bytes as usize;
            if size > limit {
                return Err(format!("Item {count} needs {size} B including its VBI prefix, above --batch-max-bytes {limit}."));
            }
            if c.props.retain
                && (count > c.limits.batch_max_items as usize || data.len() + size > limit)
            {
                return Err("A retained snapshot must fit in one batch. Check --batch-max-items and --batch-max-bytes.".into());
            }
            append(&mut data, body);
        }
        let outgoing = Self {
            data: data.into(),
            count,
            accepted_at,
        };
        // A five-digit count needs the most room. Only scan the actual packet
        // boundaries when a long topic could exceed the two-byte MQTT limit.
        if !c.common.mqtt_version.starts_with('5')
            && c.topic.len() + "$batch/65535/".len() > u16::MAX as usize
        {
            let opts = commands::publish_options(&c.props, false)?;
            for packet in outgoing.packets(c, &opts, None) {
                wire(&c.topic, false, &opts, packet?.0)?;
            }
        }
        Ok(outgoing)
    }

    pub fn adjust_expiry(&self, opts: &mut PublishOptions) -> Result<(), String> {
        for p in &mut opts.properties {
            if let Property::MessageExpiryInterval(ttl) = p {
                let elapsed =
                    u32::try_from(self.accepted_at.elapsed().as_secs()).unwrap_or(u32::MAX);
                *ttl = ttl.saturating_sub(elapsed);
                if *ttl == 0 {
                    return Err("Batch expired before sending.".into());
                }
            }
        }
        Ok(())
    }

    // A resumed connection can impose a new size limit. Keep the unsent
    // frames as a view of the original input, with their original lifetime.
    pub fn discard_sent(&mut self, bytes: usize) {
        self.data = self.data.slice(bytes..);
    }

    // Two passes over the framed bytes avoid a per-packet allocation for very
    // large files with --batch-max-items 1. Validate every packet before sending.
    pub fn packets<'a>(
        &'a self,
        c: &'a PubCmd,
        opts: &'a PublishOptions,
        maximum: Option<usize>,
    ) -> impl Iterator<Item = Result<(u16, Bytes), String>> + 'a {
        let mut rest = self.data.as_ref();
        // The MQTT 5 property block only changes size at 10, 100, 1000 and
        // 10000 items. Cache the header once per width instead of rebuilding
        // the topic and user properties for every candidate split.
        let mut headers = [None; 5];
        std::iter::from_fn(move || {
            if rest.is_empty() {
                return None;
            }
            let start = rest;
            let mut count = 0;
            while !rest.is_empty() && count < c.limits.batch_max_items {
                let mut next = rest;
                frame(&mut next).expect("locally encoded frame");
                let bytes = start.len() - next.len();
                if bytes > c.limits.batch_max_bytes as usize {
                    break;
                }
                if maximum.is_some() {
                    let index = (count + 1).ilog10() as usize;
                    let header = headers[index].get_or_insert_with(|| {
                        let (topic, options) =
                            wire(&c.topic, true, opts, count + 1).expect("validated batch topic");
                        packet::publish_remaining_length(
                            &topic,
                            0,
                            options.qos,
                            &options.properties,
                            true,
                        )
                    });
                    if let Err(e) = check_remaining(*header + bytes, maximum) {
                        if count == 0 || c.props.retain {
                            rest = &[];
                            return Some(Err(e));
                        }
                        break;
                    }
                }
                rest = next;
                count += 1;
            }
            let payload = self.data.slice_ref(&start[..start.len() - rest.len()]);
            Some(Ok((count, payload)))
        })
    }
}
