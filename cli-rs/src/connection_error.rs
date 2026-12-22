use flowsdk::mqtt_client::{types::reason_code_to_string, MqttClientError};
use std::fmt;

#[derive(Debug, PartialEq, Eq)]
pub enum PollError {
    Closed(String),
    Error(String),
}

impl fmt::Display for PollError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Closed(text) | Self::Error(text) => f.write_str(text),
        }
    }
}

impl PollError {
    pub fn should_retry(&self) -> bool {
        matches!(self, Self::Closed(_))
    }

    pub fn flow_refused(code: u8, v5: bool) -> Self {
        let reason = if v5 {
            reason_code_to_string(code)
        } else {
            refusal_v4(code)
        };
        Self::Error(format!("Connection refused: {reason}"))
    }

    pub fn flow(error: MqttClientError, v5: bool) -> Self {
        match error {
            MqttClientError::ConnectionRefused { reason_code, .. } => {
                Self::flow_refused(reason_code, v5)
            }
            MqttClientError::ConnectionLost { .. }
            | MqttClientError::NetworkError { .. }
            | MqttClientError::OperationTimeout { .. } => Self::Closed(error.to_string()),
            error => Self::Error(error.to_string()),
        }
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
