use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use std::{borrow::Cow, fmt::Write};

#[derive(Serialize)]
#[serde(untagged)]
pub enum Item<'a> {
    Text(Cow<'a, str>),
    Binary { b64: String },
}

impl<'a> Item<'a> {
    pub fn new(bytes: &'a [u8], decoded: Option<String>) -> Self {
        match decoded {
            Some(s) => Self::Text(Cow::Owned(s)),
            None => match std::str::from_utf8(bytes) {
                Ok(text) => Self::Text(Cow::Borrowed(text)),
                Err(_) => Self::Binary {
                    b64: STANDARD.encode(bytes),
                },
            },
        }
    }
}

pub fn lines(items: &[Item<'_>]) -> String {
    let mut output = String::new();
    let width = items.len().to_string().len() + 2;
    for (i, item) in items.iter().enumerate() {
        if i > 0 {
            output.push('\n');
        }
        let label = format!("[{}]", i + 1);
        write!(output, "{label:>width$}").unwrap();
        match item {
            Item::Text(text) => {
                if !text.is_empty() {
                    output.push_str("  ");
                }
                for ch in text.chars() {
                    match ch {
                        '\n' => output.push_str("\\n"),
                        '\r' => output.push_str("\\r"),
                        c if c.is_control() => write!(output, "\\u{:04x}", c as u32).unwrap(),
                        c => output.push(c),
                    }
                }
            }
            Item::Binary { .. } => {
                write!(output, "  {}", serde_json::to_string(item).unwrap()).unwrap()
            }
        }
    }
    output
}
