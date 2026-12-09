// MQTT.js forwards selected socket errors and treats a silent close or CONNACK timeout as a reconnect.
use rumqttc::v5::mqttbytes::v5 as p5;
use std::{fmt, io};
use tokio_rustls::rustls::{self, CertificateError};

#[derive(Debug, PartialEq, Eq)]
pub enum PollError {
    Closed,
    Error(String),
    Socket {
        message: String,
        duplicate_tls_event: bool,
    },
}

impl fmt::Display for PollError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Closed => f.write_str("Connection closed"),
            Self::Error(text) | Self::Socket { message: text, .. } => f.write_str(text),
        }
    }
}

impl PollError {
    pub fn should_retry(&self) -> bool {
        matches!(self, Self::Closed | Self::Socket { .. })
    }

    pub fn reports(&self) -> usize {
        match self {
            Self::Closed => 0,
            Self::Socket {
                duplicate_tls_event: true,
                ..
            } => 2,
            _ => 1,
        }
    }

    fn message(text: impl fmt::Display) -> Self {
        Self::Error(format!("Error: {text}"))
    }

    pub fn v4(
        err: rumqttc::ConnectionError,
        addr: (String, u16),
        tls_reports_errors: bool,
    ) -> Self {
        use rumqttc::{ConnectionError as E, StateError as S};
        match err {
            E::ConnectionRefused(code) => {
                Self::message(format!("Connection refused: {}", refusal_v4(code as u8)))
            }
            E::NetworkTimeout
            | E::FlushTimeout
            | E::MqttState(S::ConnectionAborted | S::AwaitPingResp) => Self::Closed,
            E::Io(e)
            | E::MqttState(S::Io(e) | S::Deserialization(rumqttc::mqttbytes::Error::Io(e))) => {
                Self::io(&e, addr, tls_reports_errors)
            }
            E::Tls(e) => Self::tls(e, addr, tls_reports_errors),
            e => Self::message(e),
        }
    }

    pub fn v5(
        err: rumqttc::v5::ConnectionError,
        addr: (String, u16),
        tls_reports_errors: bool,
    ) -> Self {
        use rumqttc::v5::{ConnectionError as E, StateError as S};
        match err {
            E::ConnectionRefused(code) => {
                Self::message(format!("Connection refused: {}", refusal_v5(code)))
            }
            E::Timeout(_) | E::MqttState(S::ConnectionAborted | S::AwaitPingResp) => Self::Closed,
            E::Io(e)
            | E::MqttState(S::Io(e) | S::Deserialization(rumqttc::v5::mqttbytes::Error::Io(e))) => {
                Self::io(&e, addr, tls_reports_errors)
            }
            E::Tls(e) => Self::tls(e, addr, tls_reports_errors),
            e => Self::message(e),
        }
    }

    fn tls(e: rumqttc::TlsError, addr: (String, u16), tls_reports_errors: bool) -> Self {
        match e {
            rumqttc::TlsError::Io(e) => Self::io(&e, addr, tls_reports_errors),
            rumqttc::TlsError::TLS(e) => Self::certificate(&e),
            e => Self::message(e),
        }
    }

    #[cfg(feature = "flowsdk")]
    pub fn flow_refused(code: u8, v5: bool) -> Self {
        let reason = if v5 {
            flowsdk::mqtt_client::types::reason_code_to_string(code)
        } else {
            refusal_v4(code)
        };
        Self::message(format!("Connection refused: {reason}"))
    }

    #[cfg(feature = "flowsdk")]
    pub fn flow(error: flowsdk::mqtt_client::MqttClientError, v5: bool) -> Self {
        use flowsdk::mqtt_client::MqttClientError as E;
        match error {
            E::ConnectionRefused { reason_code, .. } => Self::flow_refused(reason_code, v5),
            E::ConnectionLost { .. } | E::OperationTimeout { .. } => Self::Closed,
            error => Self::message(error),
        }
    }

    pub(crate) fn io(e: &io::Error, (host, port): (String, u16), tls_reports_errors: bool) -> Self {
        if let Some(tls) = e
            .get_ref()
            .and_then(|err| err.downcast_ref::<rustls::Error>())
        {
            return Self::certificate(tls);
        }
        let url = host.parse::<http::Uri>().ok();
        let host = url.as_ref().and_then(|url| url.host()).unwrap_or(&host);
        let socket = |detail: String| Self::Socket {
            message: format!("Error: {detail}"),
            // mqtt.js attaches both its TLS handler and its stream error handler.
            duplicate_tls_event: tls_reports_errors,
        };
        match e.kind() {
            io::ErrorKind::ConnectionRefused => {
                socket(format!("connect ECONNREFUSED {host}:{port}"))
            }
            io::ErrorKind::ConnectionReset => socket("read ECONNRESET".into()),
            io::ErrorKind::TimedOut if tls_reports_errors => {
                Self::message(format!("connect ETIMEDOUT {host}:{port}"))
            }
            io::ErrorKind::TimedOut | io::ErrorKind::UnexpectedEof => Self::Closed,
            _ if e.to_string().contains("lookup address")
                || e.to_string().contains("resolve to any address") =>
            {
                socket(format!("getaddrinfo ENOTFOUND {host}"))
            }
            _ => Self::message(e),
        }
    }

    fn certificate(e: &rustls::Error) -> Self {
        use CertificateError as C;
        let reason = match e {
            rustls::Error::InvalidCertificate(C::Expired | C::ExpiredContext { .. }) => {
                "certificate has expired"
            }
            rustls::Error::InvalidCertificate(C::NotValidYet | C::NotValidYetContext { .. }) => {
                "certificate is not yet valid"
            }
            rustls::Error::InvalidCertificate(C::Revoked) => "certificate revoked",
            rustls::Error::InvalidCertificate(C::BadSignature) => "certificate signature failure",
            rustls::Error::InvalidCertificate(
                C::InvalidPurpose | C::InvalidPurposeContext { .. },
            ) => "unsuitable certificate purpose",
            rustls::Error::InvalidCertificate(C::UnknownIssuer) => {
                "unable to verify the first certificate"
            }
            rustls::Error::InvalidCertificate(C::Other(err)) => return Self::message(&err.0),
            rustls::Error::InvalidCertificate(C::NotValidForNameContext {
                expected,
                presented,
            }) => {
                let host = expected.to_str();
                let mut ips = Vec::new();
                let mut names = Vec::new();
                for alt in presented {
                    if let Some(ip) = alt
                        .strip_prefix("IpAddress(")
                        .and_then(|s| s.strip_suffix(')'))
                    {
                        ips.push(ip);
                        names.push(format!("IP Address:{ip}"));
                    } else if let Some(dns) = alt
                        .strip_prefix("DnsName(\"")
                        .and_then(|s| s.strip_suffix("\")"))
                    {
                        names.push(format!("DNS:{dns}"));
                    }
                }
                let reason = if host.parse::<std::net::IpAddr>().is_ok() {
                    format!("IP: {host} is not in the cert's list: {}", ips.join(", "))
                } else {
                    format!(
                        "Host: {host}. is not in the cert's altnames: {}",
                        names.join(", ")
                    )
                };
                return Self::Error(format!("Error [ERR_TLS_CERT_ALTNAME_INVALID]: Hostname/IP does not match certificate's altnames: {reason}"));
            }
            e => return Self::message(e),
        };
        Self::message(reason)
    }
}

fn refusal_v4(code: u8) -> &'static str {
    match code {
        1 => "Unacceptable protocol version",
        2 => "Identifier rejected",
        3 => "Server unavailable",
        4 => "Bad username or password",
        5 => "Not authorized",
        _ => "Unknown reason code",
    }
}

fn refusal_v5(code: p5::ConnectReturnCode) -> &'static str {
    use p5::ConnectReturnCode::*;
    match code {
        Success => "",
        RefusedProtocolVersion | UnsupportedProtocolVersion => "Unsupported Protocol Version",
        BadClientId | ClientIdentifierNotValid => "Client Identifier not valid",
        ServerUnavailable | ServiceUnavailable => "Server unavailable",
        UnspecifiedError => "Unspecified error",
        MalformedPacket => "Malformed Packet",
        ProtocolError => "Protocol Error",
        ImplementationSpecificError => "Implementation specific error",
        BadUserNamePassword => "Bad User Name or Password",
        NotAuthorized => "Not authorized",
        ServerBusy => "Server busy",
        Banned => "Banned",
        BadAuthenticationMethod => "Bad authentication method",
        TopicNameInvalid => "Topic Name invalid",
        PacketTooLarge => "Packet too large",
        QuotaExceeded => "Quota exceeded",
        PayloadFormatInvalid => "Payload format invalid",
        RetainNotSupported => "Retain not supported",
        QoSNotSupported => "QoS not supported",
        UseAnotherServer => "Use another server",
        ServerMoved => "Server moved",
        ConnectionRateExceeded => "Connection rate exceeded",
    }
}

/// Names shown by basicLog.disconnect and mqttErrorReason.ts in the Node edition.
pub fn disconnect_reason(code: p5::DisconnectReasonCode) -> &'static str {
    use p5::DisconnectReasonCode::*;
    match code {
        NormalDisconnection => "Normal disconnection",
        DisconnectWithWillMessage => "Disconnect with Will Message",
        UnspecifiedError => "Unspecified error",
        MalformedPacket => "Malformed Packet",
        ProtocolError => "Protocol Error",
        ImplementationSpecificError => "Implementation specific error",
        NotAuthorized => "Not authorized",
        ServerBusy => "Server busy",
        ServerShuttingDown => "Server shutting down",
        KeepAliveTimeout => "Keep Alive timeout",
        SessionTakenOver => "Session taken over",
        TopicFilterInvalid => "Topic Filter invalid",
        TopicNameInvalid => "Topic Name invalid",
        ReceiveMaximumExceeded => "Receive Maximum exceeded",
        TopicAliasInvalid => "Topic Alias invalid",
        PacketTooLarge => "Packet too large",
        MessageRateTooHigh => "Message rate too high",
        QuotaExceeded => "Quota exceeded",
        AdministrativeAction => "Administrative action",
        PayloadFormatInvalid => "Payload format invalid",
        RetainNotSupported => "Retain not supported",
        QoSNotSupported => "QoS not supported",
        UseAnotherServer => "Use another server",
        ServerMoved => "Server moved",
        SharedSubscriptionNotSupported => "Shared Subscriptions not supported",
        ConnectionRateExceeded => "Connection rate exceeded",
        MaximumConnectTime => "Maximum connect time",
        SubscriptionIdentifiersNotSupported => "Subscription Identifiers not supported",
        WildcardSubscriptionsNotSupported => "Wildcard Subscriptions not supported",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn maps_socket_errors_and_silent_tcp_timeout() {
        let addr = || ("127.0.0.1".into(), 1);
        for (kind, message) in [
            (
                io::ErrorKind::ConnectionRefused,
                "Error: connect ECONNREFUSED 127.0.0.1:1",
            ),
            (io::ErrorKind::ConnectionReset, "Error: read ECONNRESET"),
        ] {
            assert_eq!(
                PollError::io(&kind.into(), addr(), false).to_string(),
                message
            );
        }
        assert_eq!(
            PollError::io(&io::ErrorKind::TimedOut.into(), addr(), false),
            PollError::Closed
        );
    }

    #[test]
    fn tls_connect_timeout() {
        let actual = PollError::io(
            &io::ErrorKind::TimedOut.into(),
            ("127.0.0.1".into(), 1),
            true,
        );
        let expected = std::env::var("MQTTX_TEST_TLS_TIMEOUT")
            .unwrap_or_else(|_| "Error: connect ETIMEDOUT 127.0.0.1:1".into());
        assert_eq!(actual.to_string(), expected);
    }

    #[test]
    fn connack_reasons_use_each_protocols_spelling() {
        assert_eq!(
            refusal_v4(rumqttc::ConnectReturnCode::BadUserNamePassword as u8),
            "Bad username or password"
        );
        assert_eq!(
            refusal_v5(p5::ConnectReturnCode::BadUserNamePassword),
            "Bad User Name or Password"
        );
    }

    #[test]
    fn reports_certificate_expiration() {
        assert_eq!(
            PollError::certificate(&CertificateError::Expired.into()).to_string(),
            "Error: certificate has expired"
        );
    }
}
