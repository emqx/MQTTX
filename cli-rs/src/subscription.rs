//! Route each PUBLISH to the terminal and optional file output.
use crate::cli::SubCmd;
use crate::numbered_files::NumberedFiles;
use crate::schema::Schema;
use crate::{log, packet, payload};
use flowsdk::mqtt_client::MqttMessage;
use std::fs::{File, OpenOptions};
use std::io::{self, Write};

pub struct Output<'a> {
    command: &'a SubCmd,
    schema: Schema,
    format: Option<&'a str>,
    append: Option<File>,
    save: Option<NumberedFiles>,
}

impl<'a> Output<'a> {
    pub fn new(c: &'a SubCmd) -> Result<Self, String> {
        let schema = Schema::load(&c.schema)?;
        let binary = matches!(schema, Schema::None)
            && c.file_write
                .as_deref()
                .or(c.file_save.as_deref())
                .is_some_and(payload::binary_file);
        let format = c.format.as_deref().or(binary.then_some("binary"));
        let save = c.file_save.as_deref().map(NumberedFiles::new).transpose()?;
        let append = c
            .file_write
            .as_ref()
            .map(|path| {
                OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open(path)
                    .map_err(|e| format!("Cannot open {}: {e}", path.display()))
            })
            .transpose()?;
        Ok(Self {
            command: c,
            schema,
            format,
            append,
            save,
        })
    }

    fn convert(&self, raw: &[u8]) -> io::Result<Option<String>> {
        Ok(
            match (
                self.schema.decode(raw).map_err(io::Error::other)?,
                self.format,
            ) {
                (Some(json), None | Some("binary")) => Some(json),
                (Some(json), format) => decode_message(json.as_bytes(), format),
                (None, None) => None,
                (None, format) => decode_message(raw, format),
            },
        )
    }

    // Only an explicit conversion can change the bytes written to disk.
    fn append(&mut self, bytes: &[u8]) -> io::Result<()> {
        if let (Some(file), Some(path)) = (&mut self.append, &self.command.file_write) {
            let delimiter = self.command.delimiter.as_deref().unwrap_or("\n");
            file.write_all(bytes)
                .and_then(|_| file.write_all(delimiter.as_bytes()))
                .map_err(|e| {
                    io::Error::other(format!("Cannot append to {}: {e}", path.display()))
                })?;
        }
        Ok(())
    }

    fn save(&mut self, bytes: &[u8]) -> io::Result<()> {
        if let Some(files) = &mut self.save {
            files.write(bytes).map_err(io::Error::other)?;
        }
        Ok(())
    }

    pub fn show(&mut self, m: &MqttMessage, v5: bool) -> io::Result<()> {
        let c = self.command;
        let clean = c.output_mode == "clean";
        let mut decoded = self.convert(&m.payload)?;
        let bytes = decoded.as_deref().map_or(&m.payload[..], str::as_bytes);
        self.append(bytes)?;
        self.save(bytes)?;
        if decoded.is_none() && self.format.is_none() {
            decoded = Some(String::from_utf8_lossy(&m.payload).into_owned());
        }
        print_message(m, decoded.as_deref(), clean, c.verbose, v5)
    }
}

fn decode_message(bytes: &[u8], format: Option<&str>) -> Option<String> {
    match payload::decode(bytes, format) {
        Ok(v) => v,
        Err(e) => {
            if e.starts_with("SyntaxError:") {
                log::fail(&e);
            } else {
                log::fail(&format!("Error: {e}"));
            }
            Some(String::from_utf8_lossy(bytes).into_owned())
        }
    }
}

fn print_message(
    m: &MqttMessage,
    decoded: Option<&str>,
    clean: bool,
    verbose: bool,
    v5: bool,
) -> io::Result<()> {
    let topic = &m.topic_name;
    if clean {
        return log::raw_line(packet::clean(m, v5, decoded));
    }
    let label = |l: &str| {
        if log::tty() {
            format!("\x1b[32m{l}\x1b[39m")
        } else {
            l.to_string()
        }
    };
    let mut items = vec![];
    if verbose {
        items.push(format!(
            "{}: {}",
            label("mqtt-packet"),
            packet::verbose(m, v5)
        ));
    }
    items.push(format!("{}: {}", label("received_at"), log::iso_now()));
    items.push(format!("{}: {topic}", label("topic")));
    items.push(format!("{}: {}", label("qos"), m.qos));
    items.push(format!(
        "{}: {}",
        label("size"),
        log::format_bytes(m.payload.len())
    ));
    if m.retain {
        items.push(format!("{}: true", label("retain")));
    }
    if let Some(users) = packet::user_properties(&m.properties) {
        items.push(format!("{}: {}", label("userProperties"), users));
    }
    let head = items.join(", ");
    match decoded {
        Some(s) => log::line(format_args!("{head}\n{s}\n")),
        None => {
            let preview = &m.payload[..m.payload.len().min(50)];
            let suffix = if preview.len() < m.payload.len() {
                " …"
            } else {
                ""
            };
            log::line(format_args!("{head}\n{preview:02x?}{suffix}\n"))
        }
    }
}
