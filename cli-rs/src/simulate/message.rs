use crate::client::PublishOptions;
use bytes::Bytes;
use flowsdk::mqtt_serde::mqttv5::Property;
use serde_json::Value;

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
}

impl Message {
    pub fn json(
        topic: &str,
        message: Value,
        defaults: &PublishOptions,
        v5: bool,
    ) -> Result<Self, String> {
        check_topic(topic)?;
        let body: Bytes = serde_json::to_vec(&message)
            .map_err(|e| e.to_string())?
            .into();
        crate::batch::publish::check_size(topic, defaults, body.len(), v5, None)?;
        Ok(Self {
            topic: topic.to_owned(),
            body,
            options: defaults.clone(),
        })
    }
}
