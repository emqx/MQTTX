use crate::client::PublishOptions;
use base64::{engine::general_purpose::STANDARD, Engine};
use bytes::Bytes;
use flowsdk::mqtt_serde::mqttv5::Property;
use serde::Deserialize;
use serde_json::{Map, Value};

#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub(super) struct Generated {
    message: Value,
    topic: Option<String>,
    #[serde(default)]
    binary: bool,
    qos: Option<u8>,
    retain: Option<bool>,
    properties: Option<Properties>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Properties {
    payload_format_indicator: Option<bool>,
    message_expiry_interval: Option<u32>,
    response_topic: Option<String>,
    correlation_data: Option<String>,
    content_type: Option<String>,
    user_properties: Option<Map<String, Value>>,
}

impl Properties {
    fn apply(self, props: &mut Vec<Property>) -> Result<(), String> {
        props.retain(|p| match p {
            Property::PayloadFormatIndicator(_) => self.payload_format_indicator.is_none(),
            Property::MessageExpiryInterval(_) => self.message_expiry_interval.is_none(),
            Property::ResponseTopic(_) => self.response_topic.is_none(),
            Property::CorrelationData(_) => self.correlation_data.is_none(),
            Property::ContentType(_) => self.content_type.is_none(),
            Property::UserProperty(k, _) => !self
                .user_properties
                .as_ref()
                .is_some_and(|u| u.contains_key(k)),
            _ => true,
        });
        props.extend(
            self.payload_format_indicator
                .map(|b| Property::PayloadFormatIndicator(u8::from(b))),
        );
        props.extend(
            self.message_expiry_interval
                .map(Property::MessageExpiryInterval),
        );
        props.extend(self.response_topic.map(Property::ResponseTopic));
        props.extend(
            self.correlation_data
                .map(|s| Property::CorrelationData(s.into_bytes())),
        );
        props.extend(self.content_type.map(Property::ContentType));
        if let Some(users) = self.user_properties {
            for (key, values) in users {
                let items = values
                    .as_array()
                    .map(Vec::as_slice)
                    .unwrap_or(std::slice::from_ref(&values));
                for v in items {
                    let value = v
                        .as_str()
                        .ok_or("Expected a string or string array in userProperties")?;
                    props.push(Property::UserProperty(key.clone(), value.to_owned()));
                }
            }
        }
        Ok(())
    }
}

fn check_topic(topic: &str) -> Result<(), String> {
    if topic.is_empty() || topic.len() > u16::MAX as usize || topic.contains(['#', '+', '\0']) {
        return Err("Expected a valid, non-empty publish topic without wildcards".into());
    }
    Ok(())
}

pub(super) fn validate_options(options: &PublishOptions) -> Result<(), String> {
    if options.qos > 2 {
        return Err("Expected qos 0, 1 or 2".into());
    }
    let invalid = |s: &str| s.len() > u16::MAX as usize || s.contains('\0');
    for prop in &options.properties {
        match prop {
            Property::ResponseTopic(t) => check_topic(t)?,
            Property::UserProperty(k, v) if invalid(k) || invalid(v) => {
                return Err("Invalid user property".into())
            }
            Property::ContentType(t) if invalid(t) => return Err("Invalid contentType".into()),
            Property::CorrelationData(d) if d.len() > u16::MAX as usize => {
                return Err("correlationData exceeds 65535 bytes".into())
            }
            _ => {}
        }
    }
    Ok(())
}

pub(crate) struct Message {
    pub topic: String,
    pub body: Bytes,
    pub options: PublishOptions,
    pub binary: bool,
    json: bool,
}

impl Message {
    pub fn display(&self) -> Value {
        if self.binary {
            Value::String(STANDARD.encode(&self.body))
        } else if self.json {
            serde_json::from_slice(&self.body).expect("serialized JSON message")
        } else {
            Value::String(String::from_utf8_lossy(&self.body).into_owned())
        }
    }
}

impl Generated {
    pub fn json(message: Value) -> Self {
        Self {
            message,
            ..Default::default()
        }
    }

    pub fn validate(
        self,
        default_topic: &str,
        defaults: &PublishOptions,
        v5: bool,
    ) -> Result<Message, String> {
        // Only the CLI topic is a template. A script can return a literal
        // percent-encoded topic or options.topic, which is already expanded.
        let topic = self.topic.unwrap_or_else(|| default_topic.to_owned());
        check_topic(&topic)?;
        let mut options = defaults.clone();
        if let Some(qos) = self.qos {
            options.qos = qos;
        }
        if let Some(retain) = self.retain {
            options.retain = retain;
        }
        if let Some(props) = self.properties {
            if !v5 {
                return Err("Per-message properties require MQTT 5.0".into());
            }
            props.apply(&mut options.properties)?;
        }
        validate_options(&options)?;
        let json = !self.message.is_string();
        let body: Bytes = match self.message {
            Value::String(s) if self.binary => {
                STANDARD.decode(s).map_err(|e| e.to_string())?.into()
            }
            Value::String(s) => s.into(),
            value @ (Value::Object(_) | Value::Array(_)) => serde_json::to_vec(&value)
                .map_err(|e| e.to_string())?
                .into(),
            _ => return Err("Expected message to be a string, object, array or Uint8Array".into()),
        };
        if options
            .properties
            .contains(&Property::PayloadFormatIndicator(1))
            && std::str::from_utf8(&body).is_err()
        {
            return Err("payloadFormatIndicator requires UTF-8".into());
        }
        crate::batch::publish::check_size(&topic, &options, body.len(), v5, None)?;
        Ok(Message {
            topic,
            body,
            options,
            binary: self.binary,
            json,
        })
    }
}
