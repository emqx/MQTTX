use super::{parse_key_values, tls_config, Conn, MAX_PACKET};
use crate::cli::{Common, Session};
use crate::connection_error::PollError;
use flowsdk::mqtt_client::MqttClientOptions;
use flowsdk::mqtt_serde::mqttv5::{will::Will, will::WillProperties, Property};
use std::io;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpStream;
use tokio_rustls::{rustls::pki_types::ServerName, TlsConnector};

pub(super) trait Stream: AsyncRead + AsyncWrite + Unpin + Send + Sync {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send + Sync> Stream for T {}

pub(super) struct Endpoint {
    host: String,
    port: u16,
    tls: Option<TlsConnector>,
    tls_reports_errors: bool,
}

impl Endpoint {
    pub(super) fn new(common: &Common, conn: &Conn) -> Result<Self, String> {
        // FlowSDK's Tokio TLS wrapper selects ring. Feed its MQTT engine a
        // stream using the CLI's aws-lc provider and certificate verifier.
        let tls = if conn.protocol == "mqtts" {
            Some(TlsConnector::from(tls_config(common)?))
        } else {
            None
        };
        Ok(Self {
            host: conn.host.clone(),
            port: conn.port,
            tls_reports_errors: tls.is_some() && !common.insecure,
            tls,
        })
    }

    pub(super) async fn connect(&self) -> Result<Box<dyn Stream>, PollError> {
        let tcp = TcpStream::connect((self.host.as_str(), self.port))
            .await
            .map_err(|e| self.io_error(&e))?;
        if let Some(tls) = &self.tls {
            let name = ServerName::try_from(self.host.clone()).map_err(|e| PollError::Error(format!("Error: {e}")))?;
            Ok(Box::new(tls.connect(name, tcp).await.map_err(|e| self.io_error(&e))?))
        } else {
            Ok(Box::new(tcp))
        }
    }

    pub(super) fn io_error(&self, err: &io::Error) -> PollError {
        PollError::io(err, (self.host.clone(), self.port), self.tls_reports_errors)
    }
}

fn user_properties(values: &[String]) -> Result<Vec<Property>, String> {
    Ok(parse_key_values(values)?
        .into_iter()
        .map(|(key, value)| Property::UserProperty(key, value))
        .collect())
}

pub(super) fn options(common: &Common, session: &Session, conn: &Conn) -> Result<MqttClientOptions, String> {
    // Validate these even when no WebSocket transport or will was selected,
    // as the CLI also reports malformed key/value flags on a TCP connection.
    parse_key_values(&common.ws_headers)?;
    let will_user_properties = user_properties(&common.will_user_properties)?;
    let keepalive = if conn.v5 {
        session.keepalive.max(5)
    } else {
        session.keepalive
    };
    let incoming_maximum = if conn.v5 {
        common.maximum_packet_size.unwrap_or(MAX_PACKET)
    } else {
        MAX_PACKET
    };
    let mut options = MqttClientOptions::builder()
        .peer(format!("{}:{}", conn.host, conn.port))
        .mqtt_version(if conn.v5 { 5 } else { 4 })
        .client_id(conn.client_id.clone())
        .clean_start(common.clean)
        .keep_alive(keepalive)
        .receive_maximum(session.inflight.max(1))
        .max_incoming_packet_size(incoming_maximum.min(MAX_PACKET) as usize)
        .max_outgoing_packet_count(usize::from(session.inflight).max(64));
    options.retransmit_on_timer = false;
    options.ping_timeout_multiplier = 1;
    if let Some(username) = &common.username {
        options.username = (!username.is_empty()).then(|| username.clone());
        options.password = common
            .password
            .as_ref()
            .filter(|p| !p.is_empty())
            .map(|p| p.as_bytes().to_vec());
    }
    if conn.v5 {
        options.maximum_packet_size = Some(incoming_maximum);
        options.session_expiry_interval = common.session_expiry_interval;
        options.incoming_receive_maximum = common.receive_maximum;
        options.request_problem_information = (!common.req_problem_info).then_some(false);
        options.request_response_information = session.req_response_info.then_some(true);
        options.connect_properties = user_properties(&session.connect_user_properties)?;
        if let Some(maximum) = common.topic_alias_maximum {
            options.connect_properties.push(Property::TopicAliasMaximum(maximum));
        }
    }
    if let Some(topic) = &common.will_topic {
        let mut will = Will::new(
            topic.clone(),
            common.will_message.as_deref().unwrap_or_default().as_bytes().to_vec(),
            common.will_qos.unwrap_or(0),
            common.will_retain,
        );
        if conn.v5 {
            will.properties = WillProperties {
                will_delay_interval: common.will_delay_interval,
                payload_format_indicator: common.will_payload_format_indicator.then_some(1),
                message_expiry_interval: common.will_message_expiry_interval,
                content_type: common.will_content_type.clone(),
                response_topic: common.will_response_topic.clone(),
                correlation_data: common.will_correlation_data.as_ref().map(|s| s.as_bytes().to_vec()),
                user_properties: will_user_properties,
            };
        }
        options = options.will(will);
    }
    Ok(options)
}
