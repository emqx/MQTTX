// One client type over rumqttc's MQTT 3.1.1 (v4) and MQTT 5.0 (v5) modules.
use crate::cli::{Common, Session};
use bytes::Bytes;
use rumqttc::v5::mqttbytes::v5 as p5;
use rumqttc::v5::mqttbytes::QoS as QoS5;
use rumqttc::{mqttbytes::v4 as p4, Outgoing, QoS as QoS4, TlsConfiguration, Transport};
use std::sync::Arc;
use std::time::Duration;
use tokio_rustls::rustls;

/// Largest MQTT packet. rumqttc's default is only 10 KB in both directions.
const MAX_PACKET: u32 = 268_435_455;

pub struct Conn {
    pub host: String,
    pub port: u16,
    pub protocol: String,
    pub v5: bool,
    pub client_id: String,
}

pub enum Client {
    V4(rumqttc::AsyncClient),
    V5(rumqttc::v5::AsyncClient),
}

pub enum EventLoop {
    V4(rumqttc::EventLoop),
    V5(rumqttc::v5::EventLoop),
}

#[derive(Debug)]
pub struct Message {
    pub topic: String,
    pub qos: u8,
    pub retain: bool,
    pub dup: bool,
    pub pkid: u16,
    pub payload: Bytes,
    pub properties: Option<p5::PublishProperties>,
}

#[derive(Debug)]
pub enum Event {
    ConnAck { response_information: Option<String> },
    Publish(Message),
    /// The broker acknowledged a QoS 1 or QoS 2 publish (PUBACK or PUBCOMP).
    Acked { reason: Option<String> },
    /// A QoS 0 publish was written to the socket.
    SentQos0,
    SubAck(Vec<Result<u8, String>>),
    Disconnect { code: u8, reason: String },
    /// Our DISCONNECT was sent.
    Closed,
    Other,
}

#[derive(Default, Clone)]
pub struct PublishOptions {
    pub qos: u8,
    pub retain: bool,
    pub properties: Option<p5::PublishProperties>,
}

#[derive(Clone)]
pub struct SubscribeOptions {
    pub topic: String,
    pub qos: u8,
    pub no_local: bool,
    pub retain_as_published: bool,
    pub retain_handling: u8,
}

fn qos4(q: u8) -> QoS4 {
    match q {
        1 => QoS4::AtLeastOnce,
        2 => QoS4::ExactlyOnce,
        _ => QoS4::AtMostOnce,
    }
}
fn qos5(q: u8) -> QoS5 {
    match q {
        1 => QoS5::AtLeastOnce,
        2 => QoS5::ExactlyOnce,
        _ => QoS5::AtMostOnce,
    }
}

/// Parses "key: value" user properties like the Node edition.
pub fn parse_key_values(items: &[String]) -> Result<Vec<(String, String)>, String> {
    items
        .iter()
        .map(|s| match s.split_once(':') {
            Some((k, v)) => Ok((k.trim().to_string(), v.trim().to_string())),
            None => Err(format!("Invalid key-value pair: \"{s}\"")),
        })
        .collect()
}

fn read(path: &str) -> Result<Vec<u8>, String> {
    std::fs::read(path).map_err(|e| format!("{path}: {e}"))
}

fn tls(common: &Common, host: &str) -> Result<TlsConfiguration, String> {
    use rustls::pki_types::{pem::PemObject, CertificateDer, PrivateKeyDer};
    let mut roots = rustls::RootCertStore::empty();
    if let Some(ca) = &common.ca {
        for cert in CertificateDer::pem_slice_iter(&read(ca)?) {
            roots.add(cert.map_err(|e| format!("{ca}: {e}"))?).map_err(|e| e.to_string())?;
        }
    } else if !common.insecure {
        // Reading the OS trust store costs ~70 ms on macOS; skip it when nothing is verified.
        for cert in rustls_native_certs::load_native_certs().certs {
            let _ = roots.add(cert);
        }
    }
    // Pick the provider explicitly: both aws-lc-rs and ring end up in the dependency tree.
    let builder = rustls::ClientConfig::builder_with_provider(Arc::new(rustls::crypto::aws_lc_rs::default_provider()))
        .with_safe_default_protocol_versions()
        .map_err(|e| e.to_string())?
        .with_root_certificates(roots);
    let mut config = match (&common.cert, &common.key) {
        (Some(cert), Some(key)) => {
            let certs = CertificateDer::pem_slice_iter(&read(cert)?)
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| format!("{cert}: {e}"))?;
            let key = PrivateKeyDer::from_pem_slice(&read(key)?).map_err(|e| format!("{key}: {e}"))?;
            builder.with_client_auth_cert(certs, key).map_err(|e| e.to_string())?
        }
        _ => builder.with_no_client_auth(),
    };
    if common.insecure {
        config.dangerous().set_certificate_verifier(Arc::new(insecure::NoVerify::new()));
    }
    config.alpn_protocols = common.alpn.iter().map(|p| p.as_bytes().to_vec()).collect();
    let _ = host;
    Ok(TlsConfiguration::Rustls(Arc::new(config)))
}

pub fn transport(common: &Common, conn: &Conn) -> Result<(Transport, String), String> {
    let ws_url = |scheme: &str| format!("{scheme}://{}:{}{}", conn.host, conn.port, common.path);
    Ok(match conn.protocol.as_str() {
        "mqtts" => (Transport::Tls(tls(common, &conn.host)?), conn.host.clone()),
        "ws" => (Transport::Ws, ws_url("ws")),
        "wss" => (Transport::Wss(tls(common, &conn.host)?), ws_url("wss")),
        _ => (Transport::Tcp, conn.host.clone()),
    })
}

/// Creates the client. Nothing is sent until the event loop is polled.
pub fn create(common: &Common, session: &Session, conn: &Conn) -> Result<(Client, EventLoop), String> {
    let (transport, addr) = transport(common, conn)?;
    let headers = parse_key_values(&common.ws_headers)?;
    let will_props = parse_key_values(&common.will_user_properties)?;
    let keepalive = Duration::from_secs(session.keepalive.max(1) as u64);
    let will = common.will_topic.as_ref().map(|t| {
        let msg = common.will_message.clone().unwrap_or_default();
        (t.clone(), msg, common.will_qos.unwrap_or(0), common.will_retain)
    });

    if conn.v5 {
        let mut o = rumqttc::v5::MqttOptions::new(conn.client_id.clone(), addr, conn.port);
        o.set_transport(transport)
            .set_keep_alive(keepalive)
            .set_clean_start(common.clean)
            // mqtt.js waits 30 s for CONNACK; rumqttc's default is 5 s.
            .set_connection_timeout(30)
            // rumqttc preallocates one slot per possible packet id (65536) unless capped.
            .set_outgoing_inflight_upper_limit(session.inflight.max(1))
            .set_max_packet_size(Some(common.maximum_packet_size.unwrap_or(MAX_PACKET)))
            .set_session_expiry_interval(common.session_expiry_interval)
            .set_receive_maximum(common.receive_maximum)
            .set_topic_alias_max(common.topic_alias_maximum)
            .set_request_problem_info(if common.req_problem_info { None } else { Some(0) })
            .set_request_response_info(session.req_response_info.then_some(1))
            .set_user_properties(parse_key_values(&session.connect_user_properties)?);
        if let Some(u) = &common.username {
            o.set_credentials(u.clone(), common.password.clone().unwrap_or_default());
        }
        if let Some((topic, msg, qos, retain)) = will {
            let props = p5::LastWillProperties {
                delay_interval: common.will_delay_interval,
                payload_format_indicator: common.will_payload_format_indicator.then_some(1),
                message_expiry_interval: common.will_message_expiry_interval,
                content_type: common.will_content_type.clone(),
                response_topic: common.will_response_topic.clone(),
                correlation_data: common.will_correlation_data.clone().map(Bytes::from),
                user_properties: will_props,
            };
            o.set_last_will(p5::LastWill::new(topic, msg, qos5(qos), retain, Some(props)));
        }
        if !headers.is_empty() {
            o.set_request_modifier(move |mut req| {
                let headers = headers.clone();
                async move {
                    for (k, v) in headers {
                        if let (Ok(k), Ok(v)) = (k.parse::<http::HeaderName>(), v.parse()) {
                            req.headers_mut().insert(k, v);
                        }
                    }
                    req
                }
            });
        }
        let (c, e) = rumqttc::v5::AsyncClient::new(o, 64);
        Ok((Client::V5(c), EventLoop::V5(e)))
    } else {
        let mut o = rumqttc::MqttOptions::new(conn.client_id.clone(), addr, conn.port);
        o.set_transport(transport)
            .set_keep_alive(keepalive)
            .set_clean_session(common.clean)
            .set_inflight(session.inflight.max(1))
            .set_max_packet_size(MAX_PACKET as usize, MAX_PACKET as usize);
        if let Some(u) = &common.username {
            o.set_credentials(u.clone(), common.password.clone().unwrap_or_default());
        }
        if let Some((topic, msg, qos, retain)) = will {
            o.set_last_will(p4::LastWill::new(topic, msg, qos4(qos), retain));
        }
        if !headers.is_empty() {
            o.set_request_modifier(move |mut req| {
                let headers = headers.clone();
                async move {
                    for (k, v) in headers {
                        if let (Ok(k), Ok(v)) = (k.parse::<http::HeaderName>(), v.parse()) {
                            req.headers_mut().insert(k, v);
                        }
                    }
                    req
                }
            });
        }
        let (c, mut e) = rumqttc::AsyncClient::new(o, 64);
        // mqtt.js waits 30 s for CONNACK; rumqttc's default is 5 s.
        let mut network = rumqttc::NetworkOptions::new();
        network.set_connection_timeout(30);
        e.set_network_options(network);
        Ok((Client::V4(c), EventLoop::V4(e)))
    }
}

impl Client {
    pub async fn publish(&self, topic: &str, payload: Bytes, o: &PublishOptions) -> Result<(), String> {
        match self {
            Client::V4(c) => c.publish_bytes(topic, qos4(o.qos), o.retain, payload).await.map_err(|e| e.to_string()),
            Client::V5(c) => match &o.properties {
                Some(p) => c.publish_bytes_with_properties(topic, qos5(o.qos), o.retain, payload, p.clone()).await,
                None => c.publish_bytes(topic, qos5(o.qos), o.retain, payload).await,
            }
            .map_err(|e| e.to_string()),
        }
    }

    pub async fn subscribe(
        &self,
        subs: &[SubscribeOptions],
        props: Option<p5::SubscribeProperties>,
    ) -> Result<(), String> {
        match self {
            Client::V4(c) => c
                .subscribe_many(subs.iter().map(|s| p4::SubscribeFilter::new(s.topic.clone(), qos4(s.qos))))
                .await
                .map_err(|e| e.to_string()),
            Client::V5(c) => {
                let filters: Vec<p5::Filter> = subs
                    .iter()
                    .map(|s| {
                        let mut f = p5::Filter::new(s.topic.clone(), qos5(s.qos));
                        f.nolocal = s.no_local;
                        f.preserve_retain = s.retain_as_published;
                        f.retain_forward_rule = match s.retain_handling {
                            1 => p5::RetainForwardRule::OnNewSubscribe,
                            2 => p5::RetainForwardRule::Never,
                            _ => p5::RetainForwardRule::OnEverySubscribe,
                        };
                        f
                    })
                    .collect();
                match props {
                    Some(p) => c.subscribe_many_with_properties(filters, p).await,
                    None => c.subscribe_many(filters).await,
                }
                .map_err(|e| e.to_string())
            }
        }
    }

    pub async fn disconnect(&self) {
        match self {
            Client::V4(c) => drop(c.disconnect().await),
            Client::V5(c) => drop(c.disconnect().await),
        }
    }
}

impl EventLoop {
    /// Next event. An error means the connection is down; polling again reconnects.
    pub async fn poll(&mut self) -> Result<Event, String> {
        match self {
            EventLoop::V4(e) => {
                use rumqttc::{Event as E, Packet as P};
                Ok(match e.poll().await.map_err(|e| e.to_string())? {
                    E::Incoming(P::ConnAck(_)) => Event::ConnAck { response_information: None },
                    E::Incoming(P::Publish(p)) => Event::Publish(Message {
                        topic: p.topic,
                        qos: p.qos as u8,
                        retain: p.retain,
                        dup: p.dup,
                        pkid: p.pkid,
                        payload: p.payload,
                        properties: None,
                    }),
                    E::Incoming(P::PubAck(_)) | E::Incoming(P::PubComp(_)) => Event::Acked { reason: None },
                    E::Incoming(P::SubAck(s)) => Event::SubAck(
                        s.return_codes
                            .into_iter()
                            .map(|c| match c {
                                p4::SubscribeReasonCode::Success(q) => Ok(q as u8),
                                p4::SubscribeReasonCode::Failure => Err("Failure".into()),
                            })
                            .collect(),
                    ),
                    E::Outgoing(Outgoing::Publish(0)) => Event::SentQos0,
                    E::Outgoing(Outgoing::Disconnect) => Event::Closed,
                    _ => Event::Other,
                })
            }
            EventLoop::V5(e) => {
                use rumqttc::v5::Event as E;
                use p5::Packet as P;
                Ok(match e.poll().await.map_err(|e| e.to_string())? {
                    E::Incoming(P::ConnAck(c)) => Event::ConnAck {
                        response_information: c.properties.and_then(|p| p.response_information),
                    },
                    E::Incoming(P::Publish(p)) => Event::Publish(Message {
                        topic: String::from_utf8_lossy(&p.topic).into_owned(),
                        qos: p.qos as u8,
                        retain: p.retain,
                        dup: p.dup,
                        pkid: p.pkid,
                        payload: p.payload,
                        properties: p.properties,
                    }),
                    E::Incoming(P::PubAck(a)) => Event::Acked {
                        reason: (a.reason as u8 >= 0x80).then(|| format!("{:?}", a.reason)),
                    },
                    E::Incoming(P::PubComp(_)) => Event::Acked { reason: None },
                    E::Incoming(P::SubAck(s)) => Event::SubAck(
                        s.return_codes
                            .into_iter()
                            .map(|c| match c {
                                p5::SubscribeReasonCode::Success(q) => Ok(q as u8),
                                other => Err(format!("{other:?}")),
                            })
                            .collect(),
                    ),
                    E::Incoming(P::Disconnect(d)) => Event::Disconnect {
                        code: d.reason_code as u8,
                        reason: format!("{:?}", d.reason_code),
                    },
                    E::Outgoing(Outgoing::Publish(0)) => Event::SentQos0,
                    E::Outgoing(Outgoing::Disconnect) => Event::Closed,
                    _ => Event::Other,
                })
            }
        }
    }
}

mod insecure {
    use tokio_rustls::rustls::{
        self,
        client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier},
        pki_types::{CertificateDer, ServerName, UnixTime},
        DigitallySignedStruct, SignatureScheme,
    };

    /// `--insecure`: accept any server certificate.
    #[derive(Debug)]
    pub struct NoVerify(rustls::crypto::WebPkiSupportedAlgorithms);

    impl NoVerify {
        pub fn new() -> Self {
            NoVerify(rustls::crypto::aws_lc_rs::default_provider().signature_verification_algorithms)
        }
    }

    impl ServerCertVerifier for NoVerify {
        fn verify_server_cert(
            &self,
            _: &CertificateDer<'_>,
            _: &[CertificateDer<'_>],
            _: &ServerName<'_>,
            _: &[u8],
            _: UnixTime,
        ) -> Result<ServerCertVerified, rustls::Error> {
            Ok(ServerCertVerified::assertion())
        }
        fn verify_tls12_signature(
            &self,
            m: &[u8],
            c: &CertificateDer<'_>,
            d: &DigitallySignedStruct,
        ) -> Result<HandshakeSignatureValid, rustls::Error> {
            rustls::crypto::verify_tls12_signature(m, c, d, &self.0)
        }
        fn verify_tls13_signature(
            &self,
            m: &[u8],
            c: &CertificateDer<'_>,
            d: &DigitallySignedStruct,
        ) -> Result<HandshakeSignatureValid, rustls::Error> {
            rustls::crypto::verify_tls13_signature(m, c, d, &self.0)
        }
        fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
            self.0.supported_schemes()
        }
    }
}
