use clap::{ArgAction, Args, Parser, Subcommand};
use std::path::PathBuf;

#[derive(Parser, Debug)]
#[command(
    name = "mqttx",
    about = "MQTTX CLI (Rust preview)",
    args_override_self = true,
    disable_help_flag = true,
    disable_version_flag = true,
    version,
    after_help = "Use mqttx <command> --help for options. In subcommands -h selects the broker host.",
    subcommand_required = true
)]
pub struct Cli {
    #[arg(short = 'v', long = "version", action = ArgAction::Version, help = "output the version number")]
    pub version: Option<bool>,
    #[arg(long, action = ArgAction::Help, global = true, help = "display help for command")]
    pub help: Option<bool>,
    #[command(subcommand)]
    pub cmd: Cmd,
}

#[derive(Subcommand, Debug)]
pub enum Cmd {
    /// Check for a newer Rust preview without installing it.
    Check,
    /// Upgrade this official Rust preview binary in place.
    Update,
    /// Create or replace ~/.mqttx-cli/config interactively.
    Init,
    /// Create a connection and connect to MQTT Broker.
    Conn(ConnCmd),
    /// Publish a message to a topic.
    #[command(
        after_help = "If the connection drops before a message is confirmed, pub exits with status 1 to avoid sending it twice. With --no-clean, QoS 1 and 2 messages can continue after a reconnect. MQTT 5 also needs --session-expiry-interval."
    )]
    Pub(PubCmd),
    /// Subscribes to one or more topics.
    Sub(SubCmd),
    /// List available simulation scenarios.
    Ls {
        #[arg(long, required = true, help = "list built-in scenarios (-sc)")]
        scenarios: bool,
        #[arg(long, help = "output machine-readable JSON")]
        json: bool,
    },
    /// Publish simulated device data from a built-in scenario or a trusted JavaScript module.
    Simulate(Box<SimulateCmd>),
    /// MQTT Benchmark in performance testing.
    #[command(subcommand)]
    Bench(BenchCmd),
}

#[derive(Subcommand, Debug)]
pub enum BenchCmd {
    /// Create a custom number of connections.
    Conn(BenchConnCmd),
    /// Create a custom number of connections to publish messages.
    Pub(BenchPubCmd),
    /// Create a custom number of connections to subscribe topics.
    Sub(BenchSubCmd),
}

/// Connection options shared by every command.
#[derive(Args, Debug, Clone)]
pub struct Common {
    #[arg(long, value_name = "PATH", num_args = 0..=1, default_missing_value = "mqttx-cli-options.json", help = "load this command's JSON or YAML options (-lo), default ./mqttx-cli-options.json")]
    pub load_options: Option<PathBuf>,
    #[arg(long, value_name = "PATH", num_args = 0..=1, default_missing_value = "mqttx-cli-options.json", help = "save effective options including the plaintext password, then run (-so), default ./mqttx-cli-options.json")]
    pub save_options: Option<PathBuf>,
    #[arg(
        long,
        help = "print MQTT diagnostics to stderr without credentials or payloads"
    )]
    pub debug: bool,
    #[arg(skip)]
    pub snapshot: Option<std::sync::Arc<crate::options::Snapshot>>,
    #[arg(short = 'V', long, value_name = "5.0/3.1.1/3.1", default_value = "5", value_parser = ["5", "5.0", "3.1.1", "3.1"], help = "the MQTT version")]
    pub mqtt_version: String,
    /// Default comes from ~/.mqttx-cli/config, like the Node edition.
    #[arg(short = 'h', long, value_name = "HOST", help = "the broker host")]
    pub hostname: Option<String>,
    #[arg(short = 'p', long, value_name = "PORT", help = "the broker port")]
    pub port: Option<u16>,
    #[arg(long = "no-clean", action = ArgAction::SetFalse, help = "set the clean session flag to false")]
    pub clean: bool,
    #[arg(short = 'u', long, value_name = "USER", help = "the username")]
    pub username: Option<String>,
    #[arg(short = 'P', long, value_name = "PASS", help = "the password")]
    pub password: Option<String>,
    #[arg(short = 'l', long, value_name = "PROTO", value_parser = ["mqtt", "mqtts", "ws", "wss"], help = "transport (mqtt or mqtts)")]
    pub protocol: Option<String>,
    #[arg(long, value_name = "PATH", help = "path to the key file")]
    pub key: Option<String>,
    #[arg(long, value_name = "PATH", help = "path to the cert file")]
    pub cert: Option<String>,
    #[arg(long, value_name = "PATH", help = "path to the ca certificate")]
    pub ca: Option<String>,
    #[arg(long, help = "do not verify the server certificate")]
    pub insecure: bool,
    #[arg(long, value_name = "PROTO", num_args = 1.., action = ArgAction::Append, help = "set one or multiple ALPN (Application Layer Protocol Negotiation) protocols")]
    pub alpn: Vec<String>,
    #[arg(
        long = "reconnect-period",
        value_name = "MILLISECONDS",
        default_value_t = 1000,
        help = "reconnect interval (-rp), 0 disables retries"
    )]
    pub reconnect_period: u64,
    #[arg(long = "maximum-reconnect-times", value_parser = crate::arguments::retry_limit, value_name = "NUMBER", help = "the maximum reconnect times")]
    pub maximum_reconnect_times: Option<f64>,
    #[arg(
        long = "session-expiry-interval",
        value_name = "SECONDS",
        help = "the session expiry interval in seconds"
    )]
    pub session_expiry_interval: Option<u32>,
    #[arg(
        long = "receive-maximum",
        visible_alias = "rcv-max",
        value_name = "NUMBER",
        help = "the receive maximum value"
    )]
    pub receive_maximum: Option<u16>,
    #[arg(
        long = "maximum-packet-size",
        value_name = "NUMBER",
        help = "the maximum packet size the client is willing to accept"
    )]
    pub maximum_packet_size: Option<u32>,
    #[arg(
        long = "topic-alias-maximum",
        value_name = "NUMBER",
        help = "the topic alias maximum value"
    )]
    pub topic_alias_maximum: Option<u16>,
    #[arg(long = "no-req-problem-info", action = ArgAction::SetFalse, help = "the client requests problem information from the server")]
    pub req_problem_info: bool,
    #[arg(long = "will-topic", value_name = "TOPIC", help = "the will topic")]
    pub will_topic: Option<String>,
    #[arg(long = "will-message", value_name = "BODY", help = "the will message")]
    pub will_message: Option<String>,
    #[arg(long = "will-qos", value_name = "0/1/2", value_parser = clap::value_parser!(u8).range(0..=2), help = "the will qos")]
    pub will_qos: Option<u8>,
    #[arg(long = "will-retain", help = "send a will retained message")]
    pub will_retain: bool,
    #[arg(
        long = "will-delay-interval",
        value_name = "SECONDS",
        help = "the will delay interval in seconds"
    )]
    pub will_delay_interval: Option<u32>,
    #[arg(
        long = "will-payload-format-indicator",
        help = "will message is UTF-8 encoded character data or not"
    )]
    pub will_payload_format_indicator: bool,
    #[arg(
        long = "will-message-expiry-interval",
        value_name = "SECONDS",
        help = "lifetime of the will message in seconds"
    )]
    pub will_message_expiry_interval: Option<u32>,
    #[arg(
        long = "will-content-type",
        value_name = "CONTENTTYPE",
        help = "description of the will message’s content"
    )]
    pub will_content_type: Option<String>,
    #[arg(
        long = "will-response-topic",
        value_name = "TOPIC",
        help = "topic name for a response message"
    )]
    pub will_response_topic: Option<String>,
    #[arg(
        long = "will-correlation-data",
        value_name = "DATA",
        help = "correlation data for the response message"
    )]
    pub will_correlation_data: Option<String>,
    #[arg(long = "will-user-properties", value_name = "USERPROPERTIES", num_args = 1.., action = ArgAction::Append, help = "the user properties of will message")]
    pub will_user_properties: Vec<String>,
}

/// Options set per command, because their meaning or help text differs between commands.
#[derive(Debug, Clone, Default)]
pub struct Session {
    pub keepalive: u16,
    pub connect_user_properties: Vec<String>,
    pub req_response_info: bool,
    /// Maximum number of outgoing QoS 1/2 messages awaiting acknowledgement.
    pub inflight: u16,
    /// Optimize receive storage for benchmarks that mostly see control packets.
    pub compact: bool,
}

#[derive(Args, Debug)]
pub struct ConnCmd {
    #[arg(
        short = 'i',
        long = "client-id",
        value_name = "ID",
        help = "the client id"
    )]
    pub client_id: Option<String>,
    #[arg(
        short = 'k',
        long,
        value_name = "SEC",
        default_value_t = 30,
        help = "send a ping every SEC seconds"
    )]
    pub keepalive: u16,
    #[arg(long = "user-properties", value_name = "USERPROPERTIES", num_args = 1.., action = ArgAction::Append, help = "the user properties of MQTT 5.0 (e.g. -up \"name: mqttx cli\")")]
    pub user_properties: Vec<String>,
    #[arg(
        long = "req-response-info",
        help = "request and display response information (MQTT 5.0)"
    )]
    pub req_response_info: bool,
    #[command(flatten)]
    pub common: Common,
}

/// Static inputs and batching shared by `pub` and `bench pub`.
#[derive(Args, Debug, Clone, Default)]
pub struct PublishProps {
    #[arg(
        short = 'b',
        long,
        help = "send v1 batches with VBI lengths (MQTT 5.0 or 3.1.1, QoS 0 or 1)"
    )]
    pub batch: bool,
    #[arg(
        long,
        help = "require batch-publish=v1 from the broker (MQTT 5.0, requires -b)"
    )]
    pub batch_negotiate: bool,
    #[command(flatten)]
    pub delivery: Delivery,
    #[arg(long, value_name = "REGEX", num_args = 0..=1, default_missing_value = r"\n", help = "split --file-read by a byte regex (default newline). Requires -b for pub, conflicts with -b for bench pub")]
    pub split: Option<String>,
    #[arg(
        long,
        value_name = "PATH",
        help = "read the entire message body from a file"
    )]
    pub file_read: Option<PathBuf>,
    #[arg(
        short = 'S',
        long = "payload-size",
        value_name = "SIZE",
        help = "generate a random payload of specified size (e.g., 1KB, 512B, 2MB); ignored if -m, -s, -M, or --file-read is present"
    )]
    pub payload_size: Option<String>,
}

/// MQTT delivery options shared by all publishers.
#[derive(Args, Debug, Clone, Default)]
pub struct Delivery {
    #[arg(long, value_name = "NUMBER", value_parser = clap::value_parser!(u16).range(1..), help = "MQTT 5 topic alias for PUBLISH (-ta, 1-65535, requires broker support)")]
    pub topic_alias: Option<u16>,
    #[arg(short = 'q', long, value_name = "0/1/2", default_value_t = 0, value_parser = clap::value_parser!(u8).range(0..=2), help = "the QoS of the message")]
    pub qos: u8,
    #[arg(short = 'r', long, help = "send a retained message")]
    pub retain: bool,
    #[arg(
        long = "payload-format-indicator",
        help = "the payload format indicator of the publish message"
    )]
    pub payload_format_indicator: bool,
    #[arg(
        short = 'e',
        long = "message-expiry-interval",
        value_name = "NUMBER",
        help = "the lifetime of the publish message in seconds"
    )]
    pub message_expiry_interval: Option<u32>,
    #[arg(
        long = "response-topic",
        value_name = "TOPIC",
        help = "string which is used as the topic name for a response message"
    )]
    pub response_topic: Option<String>,
    #[arg(
        long = "correlation-data",
        value_name = "DATA",
        help = "used by the sender of the request message to identify which request the response message is for when it is received"
    )]
    pub correlation_data: Option<String>,
    #[arg(
        long = "content-type",
        value_name = "TYPE",
        help = "a description of the content of the publish message"
    )]
    pub content_type: Option<String>,
    #[arg(long = "user-properties", value_name = "USERPROPERTIES", num_args = 1.., action = ArgAction::Append, help = "the user properties of MQTT 5.0 (e.g. -up \"name: mqttx cli\")")]
    pub user_properties: Vec<String>,
}

impl PublishProps {
    pub fn generated_size(&self, message: &str) -> Option<&str> {
        self.payload_size
            .as_deref()
            .filter(|s| !s.is_empty() && message == "Hello From MQTTX CLI")
    }
}

#[derive(Args, Debug, Default)]
pub struct SchemaOptions {
    #[arg(
        long,
        value_name = "PATH",
        requires = "protobuf_message_name",
        conflicts_with = "avsc_path",
        help = "Protobuf .proto schema (-Pp)"
    )]
    pub protobuf_path: Option<PathBuf>,
    #[arg(
        long,
        value_name = "NAME",
        requires = "protobuf_path",
        help = "Protobuf message type (-Pmn), optionally package-qualified"
    )]
    pub protobuf_message_name: Option<String>,
    #[arg(
        long,
        value_name = "PATH",
        help = "Avro .avsc schema for a single binary datum (-Ap)"
    )]
    pub avsc_path: Option<PathBuf>,
}

#[derive(Args, Debug)]
pub struct PubCmd {
    #[command(flatten)]
    pub limits: crate::batch::Limits,
    #[arg(short = 't', long, value_parser = crate::arguments::publish_topic, value_name = "TOPIC", required = true, help = "the message topic")]
    pub topic: String,
    #[arg(
        short = 'm',
        long,
        value_name = "BODY",
        default_value = "Hello From MQTTX CLI",
        action = ArgAction::Append,
        help = "the message body. With -b, each occurrence adds one item"
    )]
    pub message: Vec<String>,
    #[arg(short = 's', long, help = "read the message body from stdin")]
    pub stdin: bool,
    #[arg(short = 'M', long, help = "read lines from stdin as multiple messages")]
    pub multiline: bool,
    #[arg(long, help = "publish stdin line by line (-lm, equivalent to -s -M)")]
    pub line_mode: bool,
    #[arg(short = 'f', long, value_name = "TYPE", value_parser = crate::payload::FORMATS, help = "the format type of the input message, support base64, json, hex, binary, cbor and msgpack")]
    pub format: Option<String>,
    #[command(flatten)]
    pub schema: SchemaOptions,
    #[arg(
        short = 'i',
        long = "client-id",
        value_name = "ID",
        help = "the client id"
    )]
    pub client_id: Option<String>,
    #[arg(
        short = 'k',
        long,
        value_name = "SEC",
        default_value_t = 30,
        help = "send a ping every SEC seconds"
    )]
    pub keepalive: u16,
    #[arg(long = "conn-user-properties", value_name = "USERPROPERTIES", num_args = 1.., action = ArgAction::Append, help = "the connect user properties of MQTT 5.0 (e.g. -Cup \"name: mqttx cli\")")]
    pub conn_user_properties: Vec<String>,
    #[arg(
        long = "req-response-info",
        help = "request and display response information (MQTT 5.0)"
    )]
    pub req_response_info: bool,
    #[command(flatten)]
    pub props: PublishProps,
    #[command(flatten)]
    pub common: Common,
}

/// Subscribe options shared by `sub` and `bench sub`.
#[derive(Args, Debug, Clone)]
pub struct SubscribeOpts {
    #[arg(
        short = 'b',
        long,
        help = "decode v1 batches with VBI lengths and report invalid batches"
    )]
    pub batch: bool,
    #[arg(short = 'q', long, value_name = "0/1/2", num_args = 1.., action = ArgAction::Append, value_parser = clap::value_parser!(u8).range(0..=2), help = "the QoS of the message")]
    pub qos: Vec<u8>,
    #[arg(long = "no_local", visible_alias = "no-local", value_parser = ["true", "false"], value_name = "FLAG", num_args = 0.., action = ArgAction::Append, help = "the no local MQTT 5.0 flag")]
    pub no_local: Option<Vec<String>>,
    #[arg(long = "retain-as-published", value_parser = ["true", "false"], value_name = "FLAG", num_args = 0.., action = ArgAction::Append, help = "the retain as published MQTT 5.0 flag")]
    pub retain_as_published: Option<Vec<String>>,
    #[arg(long = "retain-handling", value_name = "0/1/2", num_args = 1.., action = ArgAction::Append, value_parser = clap::value_parser!(u8).range(0..=2), help = "the retain handling MQTT 5.0")]
    pub retain_handling: Vec<u8>,
    #[arg(long = "subscription-identifier", value_parser = clap::value_parser!(u32).range(1..=268435455), value_name = "NUMBER", num_args = 1.., action = ArgAction::Append, help = "the identifier of the subscription")]
    pub subscription_identifier: Vec<u32>,
    #[arg(long = "user-properties", value_name = "USERPROPERTIES", num_args = 1.., action = ArgAction::Append, help = "the user properties of MQTT 5.0 (e.g. -up \"name: mqttx cli\")")]
    pub user_properties: Vec<String>,
}

#[derive(Args, Debug)]
pub struct SubCmd {
    #[command(flatten)]
    pub limits: crate::batch::Limits,
    #[arg(short = 't', long, value_name = "TOPIC", num_args = 1.., action = ArgAction::Append, required = true, help = "the message topic")]
    pub topic: Vec<String>,
    #[arg(short = 'f', long, value_name = "TYPE", value_parser = crate::payload::FORMATS, help = "format the message body, support base64, json, hex, binary, cbor and msgpack")]
    pub format: Option<String>,
    #[command(flatten)]
    pub schema: SchemaOptions,
    #[arg(long, value_name = "PATH", help = "append received payloads to a file")]
    pub file_write: Option<PathBuf>,
    #[arg(
        long,
        value_name = "PATH",
        conflicts_with = "file_write",
        help = "save each message to a new numbered file"
    )]
    pub file_save: Option<PathBuf>,
    #[arg(
        long,
        requires = "file_write",
        num_args = 0..=1,
        default_missing_value = "true",
        value_name = "TEXT",
        help = "append a separator (default newline, '' for none, bare flag appends 'true')"
    )]
    pub delimiter: Option<String>,
    #[arg(long = "output-mode", value_name = "default/clean", default_value = "default", value_parser = ["default", "clean"], help = "use clean for a JSON message stream")]
    pub output_mode: String,
    #[arg(
        short = 'v',
        long,
        help = "turn on verbose mode to display incoming MQTT packets"
    )]
    pub verbose: bool,
    #[arg(
        short = 'i',
        long = "client-id",
        value_name = "ID",
        help = "the client id"
    )]
    pub client_id: Option<String>,
    #[arg(long = "conn-user-properties", value_name = "USERPROPERTIES", num_args = 1.., action = ArgAction::Append, help = "the connect user properties of MQTT 5.0 (e.g. -Cup \"name: mqttx cli\")")]
    pub conn_user_properties: Vec<String>,
    #[arg(
        long = "req-response-info",
        help = "request and display response information (MQTT 5.0)"
    )]
    pub req_response_info: bool,
    #[command(flatten)]
    pub sub: SubscribeOpts,
    #[command(flatten)]
    pub common: Common,
}

/// Options shared by every bench command.
#[derive(Args, Debug, Clone)]
pub struct BenchOpts {
    #[arg(short = 'c', long, value_name = "NUMBER", default_value_t = 1000, value_parser = clap::value_parser!(u32).range(1..), help = "the number of connections")]
    pub count: u32,
    #[arg(
        short = 'i',
        long,
        value_name = "MILLISECONDS",
        default_value_t = 10,
        help = "interval of connecting to the broker"
    )]
    pub interval: u64,
    #[arg(
        short = 'I',
        long = "client-id",
        value_name = "ID",
        help = "the client id, support %i (index) variable"
    )]
    pub client_id: Option<String>,
    #[arg(
        long = "req-response-info",
        help = "the client requests response information from the server"
    )]
    pub req_response_info: bool,
}

#[derive(Args, Debug)]
pub struct BenchConnCmd {
    #[command(flatten)]
    pub bench: BenchOpts,
    #[arg(
        short = 'k',
        long,
        value_name = "SEC",
        default_value_t = 30,
        help = "send a ping every SEC seconds"
    )]
    pub keepalive: u16,
    #[arg(long = "user-properties", value_name = "USERPROPERTIES", num_args = 1.., action = ArgAction::Append, help = "the user properties of MQTT 5.0 (e.g. -up \"name: mqttx cli\")")]
    pub user_properties: Vec<String>,
    #[command(flatten)]
    pub common: Common,
}

#[derive(Args, Debug)]
pub struct BenchPubCmd {
    #[arg(long, value_name = "NUMBER", value_parser = clap::value_parser!(u16).range(1..), help = "items per packet (-bi, requires -b). Send batches of 100 items by default. -L counts packets")]
    pub batch_items: Option<u16>,
    #[command(flatten)]
    pub schedule: PublishSchedule,
    #[arg(short = 't', long, value_parser = crate::arguments::publish_topic, value_name = "TOPIC", required = true, help = "the message topic, support %u (username), %c (client id), %i (index) variables")]
    pub topic: String,
    #[arg(
        short = 'm',
        long,
        value_name = "BODY",
        default_value = "Hello From MQTTX CLI",
        help = "the message body"
    )]
    pub message: String,
    #[command(flatten)]
    pub props: PublishProps,
}

#[derive(Args, Debug)]
pub struct PublishSchedule {
    #[command(flatten)]
    pub bench: BenchOpts,
    #[arg(
        long = "message-interval",
        value_name = "MILLISECONDS",
        default_value_t = 1000.0,
        help = "publish interval in milliseconds, e.g. -im 0.1"
    )]
    pub message_interval: f64,
    #[arg(
        short = 'L',
        long,
        value_name = "NUMBER",
        default_value_t = 0,
        help = "the maximum number of messages to publish. a value of 0 means no limit on the number of messages"
    )]
    pub limit: u64,
    #[arg(long = "max-inflight", value_name = "NUMBER", default_value_t = 1000, value_parser = clap::value_parser!(u32).range(1..=65535), help = "the maximum number of unacknowledged messages per connection (1-65535)")]
    pub max_inflight: u32,
    #[arg(
        short = 'v',
        long,
        help = "print history published total and message rate"
    )]
    pub verbose: bool,
    #[arg(
        short = 'k',
        long,
        value_name = "SEC",
        default_value_t = 30,
        help = "send a ping every SEC seconds"
    )]
    pub keepalive: u16,
    #[arg(long = "conn-user-properties", value_name = "USERPROPERTIES", num_args = 1.., action = ArgAction::Append, help = "the connect user properties of MQTT 5.0 (e.g. -up \"name: mqttx cli\")")]
    pub conn_user_properties: Vec<String>,
    #[command(flatten)]
    pub common: Common,
}

#[derive(Args, Debug)]
#[command(mut_arg("count", |a| a.default_value_if("preview", clap::builder::ArgPredicate::IsPresent, "1")))]
pub struct SimulateCmd {
    #[arg(
        long,
        conflicts_with = "file",
        help = "built-in name (-sc), see ls --scenarios"
    )]
    pub scenario: Option<String>,
    #[arg(
        short,
        long,
        value_name = "PATH",
        help = "trusted .js, .mjs or .cjs scenario, including its dependencies"
    )]
    pub file: Option<PathBuf>,
    #[arg(short, long, value_parser = crate::arguments::publish_topic, default_value = "mqttx/simulate/%sc/%c", help = "topic template with %sc, %c, %i and %u")]
    pub topic: String,
    #[arg(
        long,
        value_name = "JSON",
        help = "scenario parameter overrides as a JSON object"
    )]
    pub params: Option<String>,
    #[arg(long, help = "seed the per-device random streams")]
    pub seed: Option<u64>,
    #[arg(
        long,
        value_name = "TIME",
        help = "fixed clock origin (RFC 3339 or Unix milliseconds)"
    )]
    pub start_time: Option<String>,
    #[arg(long, value_enum, default_value_t = Clock::Fixed, help = "advance by -im per sample or read wall time")]
    pub time_mode: Clock,
    #[arg(
        long,
        conflicts_with = "preview",
        help = "describe the scenario and defaults without connecting"
    )]
    pub describe: bool,
    #[arg(long, num_args = 0..=1, default_missing_value = "1", value_name = "STEPS", value_parser = clap::value_parser!(u32).range(1..), help = "generate N samples per device offline (default one device)")]
    pub preview: Option<u32>,
    #[arg(long, help = "output JSON for --preview or --describe")]
    pub json: bool,
    #[command(flatten)]
    pub schedule: PublishSchedule,
    #[command(flatten)]
    pub delivery: Delivery,
}

#[derive(clap::ValueEnum, Clone, Copy, Debug, PartialEq, Eq)]
pub enum Clock {
    Fixed,
    Real,
}

#[derive(Args, Debug)]
pub struct BenchSubCmd {
    #[command(flatten)]
    pub bench: BenchOpts,
    #[arg(short = 't', long, value_name = "TOPIC", num_args = 1.., action = ArgAction::Append, required = true, help = "the message topic, support %u (username), %c (client id), %i (index) variables")]
    pub topic: Vec<String>,
    #[arg(short = 'v', long, help = "print history received messages and rate")]
    pub verbose: bool,
    #[arg(long = "conn-user-properties", value_name = "USERPROPERTIES", num_args = 1.., action = ArgAction::Append, help = "the connect user properties of MQTT 5.0 (e.g. -up \"name: mqttx cli\")")]
    pub conn_user_properties: Vec<String>,
    #[command(flatten)]
    pub sub: SubscribeOpts,
    #[command(flatten)]
    pub common: Common,
}
