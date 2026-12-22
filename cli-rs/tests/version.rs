use std::process::Command;

#[test]
fn version_flags_print_the_crate_version_on_the_first_line() {
    for flag in ["-v", "--version"] {
        let output = Command::new(env!("CARGO_BIN_EXE_mqttx"))
            .arg(flag)
            .output()
            .unwrap();
        assert!(output.status.success());
        assert!(output.stderr.is_empty());
        assert_eq!(
            std::str::from_utf8(&output.stdout).unwrap().lines().next(),
            Some(env!("CARGO_PKG_VERSION"))
        );
    }
}

#[test]
fn version_flags_exit_cleanly_when_the_reader_is_gone() {
    for flag in ["-v", "--version"] {
        let (reader, writer) = std::io::pipe().unwrap();
        drop(reader);
        let output = Command::new(env!("CARGO_BIN_EXE_mqttx"))
            .arg(flag)
            .stdout(writer)
            .output()
            .unwrap();
        assert!(output.status.success(), "{output:?}");
        assert!(output.stderr.is_empty());
    }
}
