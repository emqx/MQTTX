//! The subset of Node 18 util.inspect used by MQTT packets. Matches logWrapper's
//! inspect(value, false, null, true), including colors on redirected stdout.
use std::fmt::Write;

#[derive(Debug)]
pub enum Value<'a> {
    String(&'a str),
    Number(u64),
    Bool(bool),
    Buffer(&'a [u8]),
    Array(Vec<Value<'a>>),
    Object(&'static str, Vec<(&'a str, Value<'a>)>),
}

const BREAK_LENGTH: usize = 80;
const COMPACT: usize = 3;

fn color(code: u8, s: &str) -> String {
    format!("\x1b[{code}m{s}\x1b[39m")
}

fn quote(text: &str) -> String {
    let delimiter = if text.contains('\'') && !text.contains('"') {
        '"'
    } else if text.contains('\'') && !text.contains('`') && !text.contains("${") {
        '`'
    } else {
        '\''
    };
    let mut s = String::from(delimiter);
    for c in text.chars() {
        match c {
            '\x08' => s.push_str("\\b"),
            '\t' => s.push_str("\\t"),
            '\n' => s.push_str("\\n"),
            '\x0c' => s.push_str("\\f"),
            '\r' => s.push_str("\\r"),
            '\\' => s.push_str("\\\\"),
            c if c == delimiter => {
                s.push('\\');
                s.push(c);
            }
            c if c.is_control() => write!(s, "\\x{:02X}", u32::from(c)).unwrap(),
            c => s.push(c),
        }
    }
    s.push(delimiter);
    s
}

fn string(text: &str, indent: usize) -> String {
    // JS string limits are in UTF-16 code units.
    let mut length = 0;
    let mut end = 0;
    let mut cut_surrogate = None;
    for (i, c) in text.char_indices() {
        if length == 9_999 && c.len_utf16() == 2 {
            cut_surrogate = Some(c.encode_utf16(&mut [0; 2])[0]);
        }
        length += c.len_utf16();
        if length <= 10_000 {
            end = i + c.len_utf8();
        }
    }
    let value = &text[..end];
    let lines: Vec<_> = if length > 16 && length > BREAK_LENGTH.saturating_sub(indent + 4) {
        value.split_inclusive('\n').collect()
    } else {
        vec![value]
    };
    let mut quoted: Vec<_> = lines.into_iter().map(quote).collect();
    if let Some(surrogate) = cut_surrogate {
        if quoted.is_empty() || value.ends_with('\n') {
            quoted.push(quote(""));
        }
        let last = quoted.last_mut().unwrap();
        last.insert_str(last.len() - 1, &format!("\\u{surrogate:x}"));
    }
    let mut s = quoted
        .iter()
        .map(|line| color(32, line))
        .collect::<Vec<_>>()
        .join(&format!(" +\n{}", " ".repeat(indent + 2)));
    if length > 10_000 {
        let n = length - 10_000;
        write!(s, "... {n} more character{}", if n == 1 { "" } else { "s" }).unwrap();
    }
    s
}

fn key(name: &str) -> String {
    let mut chars = name.bytes();
    if name == "__proto__" {
        "['__proto__']".into()
    } else if chars
        .next()
        .is_some_and(|c| c.is_ascii_alphabetic() || c == b'_')
        && chars.all(|c| c.is_ascii_alphanumeric() || c == b'_')
    {
        name.into()
    } else {
        color(32, &quote(name))
    }
}

fn buffer(bytes: &[u8]) -> String {
    let mut s = String::from("<Buffer ");
    for (i, b) in bytes.iter().take(50).enumerate() {
        if i != 0 {
            s.push(' ');
        }
        write!(s, "{b:02x}").unwrap();
    }
    if bytes.len() > 50 {
        let n = bytes.len() - 50;
        write!(s, " ... {n} more byte{}", if n == 1 { "" } else { "s" }).unwrap();
    }
    s.push('>');
    s
}

fn visible_chars(s: &str) -> impl Iterator<Item = char> + '_ {
    // String data is escaped, so only the formatter's own ANSI codes can occur.
    let mut code = false;
    s.chars().filter(move |&c| {
        if c == '\x1b' {
            code = true;
        }
        if code {
            if c == 'm' {
                code = false;
            }
            false
        } else {
            true
        }
    })
}

fn utf16_width(s: &str) -> usize {
    visible_chars(s).map(char::len_utf16).sum()
}

// Array column padding uses terminal cells. The normal compact-line budget uses UTF-16.
// These are the full-width and zero-width ranges in Node 18's portable getStringWidth.
fn column_width(s: &str) -> usize {
    visible_chars(s)
        .map(|c| match u32::from(c) {
            0x00..=0x1f
            | 0x7f..=0x9f
            | 0x300..=0x36f
            | 0x200b..=0x200f
            | 0x20d0..=0x20ff
            | 0xfe00..=0xfe0f
            | 0xfe20..=0xfe2f
            | 0xe0100..=0xe01ef => 0,
            0x1100..=0x115f
            | 0x2329..=0x232a
            | 0x2e80..=0x303e
            | 0x3040..=0x3247
            | 0x3250..=0x4dbf
            | 0x4e00..=0xa4c6
            | 0xa960..=0xa97c
            | 0xac00..=0xd7a3
            | 0xf900..=0xfaff
            | 0xfe10..=0xfe19
            | 0xfe30..=0xfe6b
            | 0xff01..=0xff60
            | 0xffe0..=0xffe6
            | 0x1b000..=0x1b001
            | 0x1f200..=0x1f251
            | 0x1f300..=0x1f64f
            | 0x20000..=0x3fffd => 2,
            _ => 1,
        })
        .sum()
}

fn group_array(
    items: &[String],
    count: usize,
    numeric: bool,
    indent: usize,
) -> Option<Vec<String>> {
    if count <= 6 {
        return None;
    }
    let widths: Vec<_> = items[..count].iter().map(|s| column_width(s)).collect();
    let max = widths.iter().max()? + 2;
    let total = widths.iter().sum::<usize>() + 2 * count;
    if max * 3 + indent >= BREAK_LENGTH || (total <= 5 * max && max > 8) {
        return None;
    }
    let bias = (max as f64 - total as f64 / items.len() as f64).sqrt();
    let biased_max = (max as f64 - 3.0 - bias).max(1.0);
    let columns = (((2.5 * biased_max * count as f64).sqrt() / biased_max).round() as usize)
        .min((BREAK_LENGTH - indent) / max)
        .min(COMPACT * 4);
    if columns < 2 {
        return None;
    }
    let mut column_widths = vec![0; columns];
    for (i, &n) in widths.iter().enumerate() {
        column_widths[i % columns] = column_widths[i % columns].max(n);
    }
    let mut lines = Vec::new();
    for start in (0..count).step_by(columns) {
        let end = count.min(start + columns);
        let mut line = String::new();
        for i in start..end {
            let padding = column_widths[i - start] - widths[i];
            if numeric {
                line.push_str(&" ".repeat(padding));
            }
            line.push_str(&items[i]);
            if i + 1 < end {
                line.push_str(", ");
                if !numeric {
                    line.push_str(&" ".repeat(padding));
                }
            }
        }
        lines.push(line);
    }
    lines.extend_from_slice(&items[count..]);
    Some(lines)
}

impl Value<'_> {
    pub fn inspect(&self) -> String {
        self.render(0, &mut 0)
    }

    fn render(&self, depth: usize, last_depth: &mut usize) -> String {
        let indent = depth * 2;
        let (open, close, items) = match self {
            Self::String(s) => return string(s, indent),
            Self::Number(n) => return color(33, &n.to_string()),
            Self::Bool(b) => return color(33, &b.to_string()),
            Self::Buffer(b) => return buffer(b),
            Self::Object(prefix, fields) => {
                let open = format!("{prefix}{{");
                if fields.is_empty() {
                    return format!("{open}}}");
                }
                *last_depth = depth;
                let items = fields
                    .iter()
                    .map(|(name, value)| {
                        format!("{}: {}", key(name), value.render(depth + 1, last_depth))
                    })
                    .collect::<Vec<_>>();
                (open, "}", items)
            }
            Self::Array(values) => {
                if values.is_empty() {
                    return "[]".into();
                }
                *last_depth = depth;
                let count = values.len().min(100);
                let mut items: Vec<_> = values[..count]
                    .iter()
                    .map(|v| v.render(depth + 1, last_depth))
                    .collect();
                if values.len() > count {
                    let n = values.len() - count;
                    items.push(format!(
                        "... {n} more item{}",
                        if n == 1 { "" } else { "s" }
                    ));
                }
                let numeric = values.iter().all(|v| matches!(v, Self::Number(_)));
                if let Some(lines) = group_array(&items, count, numeric, indent) {
                    return multiline("[", "]", &lines, indent);
                }
                ("[".into(), "]", items)
            }
        };
        let length = 2 * items.len()
            + indent
            + open.len()
            + 10
            + items.iter().map(|s| utf16_width(s)).sum::<usize>();
        if *last_depth - depth < COMPACT
            && length <= BREAK_LENGTH
            && !items.iter().any(|s| s.contains('\n'))
        {
            format!("{open} {} {close}", items.join(", "))
        } else {
            multiline(&open, close, &items, indent)
        }
    }

    pub fn json(&self) -> serde_json::Value {
        use serde_json::json;
        match self {
            Self::String(s) => json!(s),
            Self::Number(n) => json!(n),
            Self::Bool(b) => json!(b),
            Self::Buffer(b) => json!({"type": "Buffer", "data": b}),
            Self::Array(values) => values.iter().map(Self::json).collect(),
            Self::Object(_, fields) => serde_json::Value::Object(
                fields
                    .iter()
                    .map(|(k, v)| (k.to_string(), v.json()))
                    .collect(),
            ),
        }
    }
}

fn multiline(open: &str, close: &str, items: &[String], indent: usize) -> String {
    let pad = " ".repeat(indent);
    format!(
        "{open}\n{pad}  {}\n{pad}{close}",
        items.join(&format!(",\n{pad}  "))
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use Value::{Array, Number, Object, String as Text};

    #[test]
    fn quotes_controls_and_property_names() {
        assert_eq!(quote("it's"), r#""it's""#);
        assert_eq!(quote("a'\"b"), "`a'\"b`");
        assert_eq!(quote("a'\"`${"), "'a\\'\"`${'");
        assert_eq!(
            quote("\0\x08\t\n\x0b\r\u{009a}\\"),
            "'\\x00\\b\\t\\n\\x0B\\r\\x9A\\\\'"
        );
        assert_eq!(key("__proto__"), "['__proto__']");
        assert_eq!(key("3"), "\x1b[32m'3'\x1b[39m");
        assert_eq!(key("foo_2"), "foo_2");
    }

    #[test]
    fn buffer_limits_and_pluralization() {
        assert_eq!(buffer(&[]), "<Buffer >");
        assert_eq!(buffer(&[0, 15, 255]), "<Buffer 00 0f ff>");
        let prefix = format!("<Buffer {}", vec!["61"; 50].join(" "));
        assert_eq!(buffer(&[97; 50]), format!("{prefix}>"));
        assert_eq!(buffer(&[97; 51]), format!("{prefix} ... 1 more byte>"));
        assert_eq!(
            buffer(&[97; 20_000]),
            format!("{prefix} ... 19950 more bytes>")
        );
    }

    #[test]
    fn compact_depth_and_ansi_free_line_lengths() {
        let x = Number(1);
        let nested = Object(
            "",
            vec![(
                "a",
                Object(
                    "",
                    vec![("b", Object("", vec![("c", Object("", vec![("d", x)]))]))],
                ),
            )],
        );
        assert_eq!(
            nested.inspect(),
            "{\n  a: { b: { c: { d: \x1b[33m1\x1b[39m } } }\n}"
        );
        // 62 ASCII chars fill the available single-line budget exactly.
        for (count, multiline) in [(62, false), (63, true)] {
            let text = "x".repeat(count);
            assert_eq!(
                Object("", vec![("s", Text(&text))])
                    .inspect()
                    .contains('\n'),
                multiline
            );
        }
    }

    #[test]
    fn number_array_column_alignment() {
        let a = Array([1, 2, 3, 4, 5, 6, 7, 25].map(Number).into());
        let s = a.inspect().replace("\x1b[33m", "").replace("\x1b[39m", "");
        assert_eq!(s, "[\n  1, 2, 3,  4,\n  5, 6, 7, 25\n]");
    }

    #[test]
    fn grouped_strings_align_by_terminal_cells() {
        let a = Array(
            ["a", "表", "木", "a\u{301}", "👩‍💻", "b", "c", "ee", "x"]
                .map(Text)
                .into(),
        );
        let output = a.inspect().replace("\x1b[32m", "").replace("\x1b[39m", "");
        assert_eq!(
            output,
            "[\n  'a', '表',   '木',\n  'a\u{301}', '👩‍💻', 'b',\n  'c', 'ee',   'x'\n]"
        );
    }

    #[test]
    fn truncates_at_js_string_and_array_limits() {
        let long = format!("{}😀", "a".repeat(9_999));
        assert!(Text(&long)
            .inspect()
            .ends_with("\\ud83d'\x1b[39m... 1 more character"));
        assert!(Array((0..101).map(Number).collect())
            .inspect()
            .ends_with("... 1 more item\n]"));
    }
}
