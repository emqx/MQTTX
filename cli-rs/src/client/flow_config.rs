use super::{user_properties, Conn, MAX_PACKET};
use crate::cli::{Common, Session};
use flowsdk::mqtt_client::{transport::RustlsTlsConfig, MqttClientOptions};
use flowsdk::mqtt_serde::mqttv5::{will::Will, will::WillProperties, Property};

fn pem(path: &str) -> Result<Vec<u8>, String> {
    std::fs::read(path).map_err(|e| format!("{path}: {e}"))
}

fn tls(common: &Common) -> Result<RustlsTlsConfig, String> {
    let mut config = RustlsTlsConfig::builder()
        .use_system_roots(common.ca.is_none() && !common.insecure)
        .danger_accept_invalid_certs(common.insecure)
        .danger_accept_invalid_hostnames(common.insecure)
        .alpn_list(common.alpn.iter().map(|p| p.as_bytes().to_vec()).collect());
    if let Some(ca) = &common.ca {
        config = config
            .add_roots_from_pem(&pem(ca)?)
            .map_err(|e| e.to_string())?;
    }
    match (&common.cert, &common.key) {
        (Some(cert), Some(key)) => {
            config = config
                .client_auth_from_pem(&pem(cert)?, &pem(key)?)
                .map_err(|e| e.to_string())?;
        }
        (None, None) => {}
        _ => return Err("Use --cert and --key together".into()),
    }
    Ok(config.build())
}

pub(super) fn options(
    common: &Common,
    session: &Session,
    conn: &Conn,
) -> Result<MqttClientOptions, String> {
    let will_user_properties = user_properties(&common.will_user_properties)?;
    let incoming_maximum = if conn.v5 {
        common.maximum_packet_size.unwrap_or(MAX_PACKET)
    } else {
        MAX_PACKET
    };
    let mut options = MqttClientOptions::builder()
        .peer(format!("{}://{}:{}", conn.protocol, conn.host, conn.port))
        .reconnect_base_delay_ms(common.reconnect_period)
        .mqtt_version(if conn.v5 { 5 } else { 4 })
        .client_id(conn.client_id.clone())
        .clean_start(common.clean)
        .keep_alive(session.keepalive)
        .receive_maximum(session.inflight.max(1))
        .max_incoming_packet_size(incoming_maximum.min(MAX_PACKET) as usize)
        .max_outgoing_packet_count(usize::from(session.inflight).max(64));
    if session.compact {
        // Enough for common CONNACKs and several ACKs. FlowSDK grows the
        // buffer on demand, independently of the MQTT packet size limit.
        options = options.parser_buffer_size(256);
    }
    if conn.protocol == "mqtts" {
        options = options.rustls_tls_config(tls(common)?);
    }
    options.retransmit_on_timer = false;
    options.ping_timeout_multiplier = 1;
    options.username = common.username.clone().filter(|name| !name.is_empty());
    if !conn.v5 && options.username.is_none() && common.password.is_some() {
        return Err("MQTT 3.1.1 requires a username when a password is supplied".into());
    }
    options.password = common.password.as_ref().map(|p| p.as_bytes().to_vec());
    if conn.v5 {
        options.maximum_packet_size = Some(incoming_maximum);
        options.session_expiry_interval = common.session_expiry_interval;
        options.incoming_receive_maximum = common.receive_maximum;
        options.request_problem_information = (!common.req_problem_info).then_some(false);
        options.request_response_information = session.req_response_info.then_some(true);
        options.connect_properties = user_properties(&session.connect_user_properties)?;
        if let Some(maximum) = common.topic_alias_maximum {
            options
                .connect_properties
                .push(Property::TopicAliasMaximum(maximum));
        }
    }
    if let Some(topic) = &common.will_topic {
        let mut will = Will::new(
            topic.clone(),
            common
                .will_message
                .as_deref()
                .unwrap_or_default()
                .as_bytes()
                .to_vec(),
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
                correlation_data: common
                    .will_correlation_data
                    .as_ref()
                    .map(|s| s.as_bytes().to_vec()),
                user_properties: will_user_properties,
            };
        }
        options = options.will(will);
    }
    Ok(options)
}
