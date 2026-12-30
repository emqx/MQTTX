use super::*;
use crate::{
    cli::{Cli, Cmd},
    commands::publish_options,
};
use clap::Parser;

fn props(count: &str) -> Vec<Property> {
    vec![
        Property::UserProperty("batch-format".into(), "v1".into()),
        Property::UserProperty("batch-size".into(), count.into()),
    ]
}

fn message(topic: &str, data: &[u8], properties: Vec<Property>) -> MqttMessage {
    MqttMessage::new_with_prop(
        1,
        topic.into(),
        Some(7),
        data.to_vec(),
        false,
        false,
        properties,
    )
}

#[test]
fn canonical_vbi_boundaries_round_trip() {
    for (size, prefix) in [
        (0, &[0][..]),
        (127, &[127]),
        (128, &[128, 1]),
        (16383, &[255, 127]),
        (16384, &[128, 128, 1]),
        (65536, &[128, 128, 4]),
        (2097151, &[255, 255, 127]),
        (2097152, &[128, 128, 128, 1]),
    ] {
        let item = vec![0xff; size];
        let mut bytes = Vec::new();
        append(&mut bytes, &item);
        assert_eq!(bytes.len(), size + prefix.len());
        assert!(bytes.starts_with(prefix));
        assert_eq!(frames(&bytes, 1, PROTOCOL, true).unwrap()[0], item);
    }
    let count = u16::MAX;
    let bytes = vec![0; count as usize];
    assert_eq!(
        frames(&bytes, count, PROTOCOL, true).unwrap().len(),
        count as usize
    );
    assert!(frames(&bytes, count, PROTOCOL, false).unwrap().is_empty());
}

// MQTT-BATCH appendix B vectors, checked for both carriers and in the
// benchmark's count-only path. A malformed suffix invalidates every item.
#[test]
fn invalid_payloads_are_rejected_atomically() {
    for (count, data, error) in [
        ("65536", &[0][..], "INVALID_BATCH_COUNT"),
        ("01", &[0], "INVALID_BATCH_COUNT"),
        ("1", &[], "BATCH_COUNT_MISMATCH"),
        ("2", &[0], "BATCH_COUNT_MISMATCH"),
        ("2", &[1, 65], "BATCH_COUNT_MISMATCH"),
        ("1", &[1, 65, 0], "BATCH_COUNT_MISMATCH"),
        ("1", &[128], "INVALID_ITEM_LENGTH"),
        ("1", &[128, 0], "INVALID_ITEM_LENGTH"),
        ("1", &[129, 0, 65], "INVALID_ITEM_LENGTH"),
        ("1", &[128, 128, 128, 128, 1], "INVALID_ITEM_LENGTH"),
        ("2", &[1, 65, 128], "INVALID_ITEM_LENGTH"),
        ("1", &[255, 255, 255, 127], "TRUNCATED_ITEM"),
        ("2", &[1, 65, 2, 66], "TRUNCATED_ITEM"),
        ("1", &[0, 1, 65], "BATCH_COUNT_MISMATCH"),
    ] {
        for m in [
            message("x", data, props(count)),
            message(&format!("$batch/{count}/x"), data, vec![]),
        ] {
            for collect in [false, true] {
                assert_eq!(
                    decode(&m, true, PROTOCOL, collect).unwrap().items,
                    Err(error)
                );
            }
        }
    }
    let limits = Limits {
        batch_max_items: 1,
        batch_max_bytes: 2,
    };
    assert_eq!(
        frames(&[0, 0], 2, limits, true),
        Err("BATCH_LIMIT_EXCEEDED")
    );
    assert_eq!(
        frames(&[2, 0, 0], 1, limits, true),
        Err("BATCH_LIMIT_EXCEEDED")
    );
}

#[test]
fn metadata_precedes_budget_and_count_checks() {
    let error = |m: &MqttMessage| decode(m, true, PROTOCOL, false).unwrap().items.unwrap_err();
    let mut m = message("x", &[], props("01"));
    assert!(decode(&m, false, PROTOCOL, false).is_none());
    m.properties[0] = Property::UserProperty("batch-format".into(), "v2".into());
    m.properties.push(m.properties[1].clone());
    m.qos = 2;
    assert_eq!(error(&m), "UNSUPPORTED_BATCH_QOS");
    m.qos = 1;
    assert_eq!(error(&m), "INVALID_BATCH_MARKERS");
    m.properties.pop();
    assert_eq!(error(&m), "UNSUPPORTED_BATCH_FORMAT");
    m.properties = props("01");
    m.properties.push(Property::PayloadFormatIndicator(1));
    assert_eq!(error(&m), "INVALID_BATCH_METADATA");
    m.topic_name = "$batch/01/x".into();
    m.properties.pop();
    assert_eq!(error(&m), "INVALID_BATCH_METADATA");
    m.properties.clear();
    m.retain = true;
    assert_eq!(error(&m), "INVALID_BATCH_METADATA");
    for topic in [
        "$batch",
        "$batch/2",
        "$batch/2/",
        "$batch/2/$SYS/x",
        "$batch/1/a+b",
        "$batch/2/a#b",
        "$batch/1/a\0b",
    ] {
        assert_eq!(error(&message(topic, &[], vec![])), "INVALID_BATCH_TOPIC");
    }
    for count in ["", "0", "-1", "+1", "1 ", " 1", "1\n", "１", "١", "65536"] {
        assert!(parse_count(count).is_err(), "{count:?}");
    }
    assert_eq!(parse_topic("$batch/2//a//b/"), Ok(("2", "/a//b/")));
}

#[tokio::test]
async fn packet_budget_includes_count_width_and_remaining_length_vbi() {
    let cli = Cli::try_parse_from(["mqttx", "pub", "-t", "demo/topic", "-q", "1", "-b"]).unwrap();
    let Cmd::Pub(mut c) = cli.cmd else { panic!() };
    let opts = publish_options(&c.props.delivery, true).unwrap();
    c.message = vec![String::new(); 10];
    let data = publish::Outgoing::read(&c).await.unwrap();
    let sizes = |data: &publish::Outgoing, c: &crate::cli::PubCmd, limit| {
        data.packets(c, &opts, Some(limit))
            .map(|r| r.map(|(count, _)| count))
            .collect::<Result<Vec<_>, _>>()
    };
    assert_eq!(sizes(&data, &c, 62).unwrap(), [9, 1]);
    assert_eq!(sizes(&data, &c, 63).unwrap(), [10]);
    c.message = vec!["x".repeat(76), String::new()];
    let data = publish::Outgoing::read(&c).await.unwrap();
    assert_eq!(sizes(&data, &c, 130).unwrap(), [1, 1]);
    c.props.delivery.retain = true;
    assert!(sizes(&data, &c, 130).unwrap_err().contains("131 bytes"));
    assert_eq!(sizes(&data, &c, 131).unwrap(), [2]);
}

#[test]
fn playback_keeps_empty_and_non_utf8_records() {
    let data = b"\xff::a::::";
    let fields: Vec<_> = separator("::").unwrap().split(data).collect();
    assert_eq!(fields, [&b"\xff"[..], b"a", b"", b""]);
    assert!(separator("[").is_err());
    assert!(separator("").is_err());
    assert_eq!(record_count(&separator("::").unwrap(), data).unwrap(), 4);
    assert!(record_count(&separator(r"\b").unwrap(), b"alpha beta").is_err());
    let utf8 = separator("结束").unwrap();
    assert_eq!(utf8.split("a结束b".as_bytes()).count(), 2);
}
