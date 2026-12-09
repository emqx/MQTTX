// MQTT.js forwards selected socket errors and treats a silent close or CONNACK timeout as a reconnect.
use flowsdk::mqtt_client::{types::reason_code_to_string, MqttClientError};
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

    pub fn flow_refused(code: u8, v5: bool) -> Self {
        let reason = if v5 {
            reason_code_to_string(code)
        } else {
            refusal_v4(code)
        };
        Self::message(format!("Connection refused: {reason}"))
    }

    pub fn flow(error: MqttClientError, v5: bool) -> Self {
        match error {
            MqttClientError::ConnectionRefused { reason_code, .. } => {
                Self::flow_refused(reason_code, v5)
            }
            MqttClientError::ConnectionLost { .. } | MqttClientError::OperationTimeout { .. } => {
                Self::Closed
            }
            error => Self::message(error),
        }
    }

    pub(crate) fn io(e: &io::Error, host: &str, port: u16, tls_reports_errors: bool) -> Self {
        if let Some(tls) = e
            .get_ref()
            .and_then(|err| err.downcast_ref::<rustls::Error>())
        {
            return Self::certificate(tls);
        }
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

/// Node labels a successful DISCONNECT differently from other MQTT 5 responses.
pub fn disconnect_reason(code: u8) -> &'static str {
    match code {
        0 => "Normal disconnection",
        _ => reason_code_to_string(code),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn maps_socket_errors_and_silent_tcp_timeout() {
        for (kind, message) in [
            (
                io::ErrorKind::ConnectionRefused,
                "Error: connect ECONNREFUSED 127.0.0.1:1",
            ),
            (io::ErrorKind::ConnectionReset, "Error: read ECONNRESET"),
        ] {
            assert_eq!(
                PollError::io(&kind.into(), "127.0.0.1", 1, false).to_string(),
                message
            );
        }
        assert_eq!(
            PollError::io(&io::ErrorKind::TimedOut.into(), "127.0.0.1", 1, false),
            PollError::Closed
        );
    }

    #[test]
    fn tls_connect_timeout() {
        let actual = PollError::io(&io::ErrorKind::TimedOut.into(), "127.0.0.1", 1, true);
        let expected = std::env::var("MQTTX_TEST_TLS_TIMEOUT")
            .unwrap_or_else(|_| "Error: connect ETIMEDOUT 127.0.0.1:1".into());
        assert_eq!(actual.to_string(), expected);
    }

    #[test]
    fn connack_reasons_use_each_protocols_spelling() {
        assert_eq!(
            PollError::flow_refused(4, false).to_string(),
            "Error: Connection refused: Bad username or password"
        );
        assert_eq!(
            PollError::flow_refused(0x86, true).to_string(),
            "Error: Connection refused: Bad User Name or Password"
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
