//! --file-save keeps the requested name for the first message and inserts a
//! counter before the last extension. Only create_new decides who owns a name.
use std::fs::{self, File};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

pub struct NumberedFiles {
    base: PathBuf,
    prefix: String,
    suffix: String,
    last: Option<u64>,
}

fn directory(path: &Path) -> &Path {
    path.parent()
        .filter(|dir| !dir.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."))
}

impl NumberedFiles {
    pub fn new(path: &Path) -> Result<Self, String> {
        let invalid = || format!("Invalid file path for --file-save: {}", path.display());
        let name = path
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or_else(invalid)?;
        let stem = path
            .file_stem()
            .and_then(|s| s.to_str())
            .ok_or_else(invalid)?;
        if path.is_dir() || !directory(path).is_dir() {
            return Err(invalid());
        }
        Ok(Self {
            base: path.to_owned(),
            prefix: format!("{stem}("),
            suffix: format!("){}", &name[stem.len()..]),
            last: None,
        })
    }

    // Scan once when the base name is taken. Keep gaps in an existing series.
    fn highest(&self) -> io::Result<u64> {
        let mut max = 0;
        for entry in fs::read_dir(directory(&self.base))? {
            let name = entry?.file_name();
            let Some(index) = name
                .to_str()
                .and_then(|s| s.strip_prefix(&self.prefix))
                .and_then(|s| s.strip_suffix(&self.suffix))
                .filter(|s| s.bytes().all(|byte| byte.is_ascii_digit()))
                .and_then(|s| s.parse::<u64>().ok())
            else {
                continue;
            };
            max = max.max(index);
        }
        Ok(max)
    }

    fn create(&mut self) -> io::Result<File> {
        loop {
            let path = if let Some(last) = self.last {
                let current = if last == 0 { self.highest()? } else { last };
                let number = current
                    .checked_add(1)
                    .ok_or_else(|| io::Error::other("File number overflow"))?;
                self.last = Some(number);
                self.base
                    .with_file_name(format!("{}{number}{}", self.prefix, self.suffix))
            } else {
                self.last = Some(0);
                self.base.clone()
            };
            match File::create_new(path) {
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
                result => return result,
            }
        }
    }

    pub fn write(&mut self, bytes: &[u8]) -> Result<(), String> {
        self.create()
            .and_then(|mut file| file.write_all(bytes))
            .map_err(|e| format!("Cannot save to {}: {e}", self.base.display()))
    }
}
