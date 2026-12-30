//! ESM uses QuickJS's module graph. require() has its own CommonJS cache.
//! Both walk the importing file's local directories and installed packages.
use base64::{engine::general_purpose::STANDARD, Engine};
use oxc_resolver::{ResolveOptions, Resolver};
use rquickjs::{
    function::Func,
    loader::{ImportAttributes, Loader, Resolver as JsResolver},
    module::Declared,
    Ctx, Error, Exception, Function, Module, Result, TypedArray,
};
use std::{
    fs,
    io::Read,
    path::{Component, Path, PathBuf},
};

const MAX_FILE: u64 = 16 << 20;

fn read(name: &str) -> std::result::Result<Vec<u8>, String> {
    let path = Path::new(name);
    if !path.is_file() {
        return Err(format!("Expected a regular file: {name}"));
    }
    let mut buf = Vec::new();
    fs::File::open(path)
        .and_then(|f| f.take(MAX_FILE + 1).read_to_end(&mut buf))
        .map_err(|e| format!("Cannot read {name}: {e}"))?;
    if buf.len() as u64 > MAX_FILE {
        return Err(format!("File exceeds 16 MiB: {name}"));
    }
    Ok(buf)
}

pub(super) struct Modules(Resolver);

impl Modules {
    pub fn new(import: bool) -> Self {
        let mut options = ResolveOptions {
            extensions: vec![".js".into(), ".json".into(), ".cjs".into(), ".mjs".into()],
            ..Default::default()
        };
        options.condition_names = vec![
            if import { "import" } else { "require" }.into(),
            "default".into(),
        ];
        if import {
            options.main_fields = vec!["module".into(), "main".into()];
        }
        Self(Resolver::new(options))
    }

    fn find(&self, base: &str, name: &str) -> std::result::Result<String, String> {
        match name {
            "fs" | "node:fs" => return Ok("node:fs".into()),
            "path" | "node:path" => return Ok("node:path".into()),
            "buffer" | "node:buffer" => return Ok("node:buffer".into()),
            _ if name.starts_with("node:") => {
                return Err(format!("Unsupported Node built-in {name}"))
            }
            _ if name.contains('\0') => return Err("Invalid module name".into()),
            _ => {}
        }
        // Module::import has no referrer for the absolute entry point.
        if base.is_empty() && Path::new(name).is_absolute() {
            return Ok(name.into());
        }
        let dir = Path::new(base)
            .parent()
            .ok_or("Missing importing directory")?;
        let entry = self
            .0
            .resolve(dir, name)
            .map_err(|e| format!("Cannot resolve {name:?} from {base}: {e}"))?;
        let path = entry.path();
        if !matches!(
            path.extension().and_then(|s| s.to_str()),
            Some("js" | "cjs" | "mjs" | "json")
        ) {
            return Err(format!("Unsupported module {}", path.display()));
        }
        path.to_str()
            .map(str::to_owned)
            .ok_or_else(|| "Expected a UTF-8 module path".into())
    }
}

impl JsResolver for Modules {
    fn resolve<'js>(
        &mut self,
        _: &Ctx<'js>,
        base: &str,
        name: &str,
        _: Option<ImportAttributes<'js>>,
    ) -> Result<String> {
        self.find(base, name)
            .map_err(|e| Error::new_resolving_message(base, name, e))
    }
}

pub(super) struct Scripts;

impl Loader for Scripts {
    fn load<'js>(
        &mut self,
        ctx: &Ctx<'js>,
        name: &str,
        _: Option<ImportAttributes<'js>>,
    ) -> Result<Module<'js, Declared>> {
        let names = match name {
            "node:fs" => "readFileSync,existsSync",
            "node:path" => "join,resolve,normalize,extname,dirname,basename,isAbsolute,sep",
            "node:buffer" => "Buffer",
            _ => "",
        };
        let mut source = if name.ends_with(".js") || name.ends_with(".mjs") {
            String::from_utf8(read(name).map_err(|e| Error::new_loading_message(name, e))?)
                .map_err(|_| Error::new_loading_message(name, "Expected UTF-8 JavaScript"))?
        } else {
            String::new()
        };
        // Let QuickJS parse ambiguous .js files. Comments and string literals
        // mentioning module.exports are valid in ESM.
        let common_js = name.ends_with(".js")
            && ctx
                .globals()
                .get::<_, Function>("__compileCommonJS")?
                .call::<_, bool>((name, source.as_str()))?;
        if !names.is_empty() || name.ends_with(".cjs") || name.ends_with(".json") || common_js {
            let path = serde_json::to_string(name).unwrap();
            source = format!("const value=globalThis.__requireFile({path});export default value;");
            if !names.is_empty() {
                source.push_str(&format!("export const {{{names}}}=value;"));
            }
        }
        let module = Module::declare(ctx.clone(), name, source)?;
        let meta = module.meta()?;
        meta.set("filename", name)?;
        if let Some(dir) = Path::new(name).parent() {
            meta.set("dirname", dir.to_string_lossy().as_ref())?;
        }
        Ok(module)
    }
}

fn path(op: String, parts: Vec<String>) -> Result<String> {
    let first = Path::new(parts.first().map_or("", String::as_str));
    let path = match op.as_str() {
        "absolute" => return Ok(first.is_absolute().to_string()),
        "dirname" => first
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or_else(|| {
                if first.has_root() {
                    first
                } else {
                    Path::new(".")
                }
            })
            .to_owned(),
        "basename" => first.file_name().unwrap_or_default().into(),
        "extname" => {
            return Ok(first
                .extension()
                .map_or(String::new(), |e| format!(".{}", e.to_string_lossy())))
        }
        "join" | "resolve" => {
            let mut p = if op == "resolve" {
                std::env::current_dir()?
            } else {
                PathBuf::new()
            };
            for item in parts {
                if op == "join" && !p.as_os_str().is_empty() {
                    p.push(item.trim_start_matches(std::path::is_separator));
                } else {
                    p.push(item);
                }
            }
            let mut out = PathBuf::new();
            for part in p.components() {
                match part {
                    Component::CurDir => {}
                    Component::ParentDir if out.file_name().is_some() => {
                        out.pop();
                    }
                    Component::ParentDir if out.has_root() => {}
                    _ => out.push(part),
                }
            }
            if out.as_os_str().is_empty() {
                out.push(".");
            }
            out
        }
        _ => return Err(Error::new_from_js("operation", "supported path method")),
    };
    Ok(path.to_string_lossy().into_owned())
}

fn read_bytes<'js>(ctx: Ctx<'js>, file: String) -> Result<TypedArray<'js, u8>> {
    let data = read(&file).map_err(|e| Exception::throw_message(&ctx, &e))?;
    TypedArray::new_copy(ctx, data)
}

fn bytes<'js>(ctx: Ctx<'js>, value: String, encoding: String) -> Result<TypedArray<'js, u8>> {
    let data = match encoding.as_str() {
        "utf-8" | "utf8" => value.into_bytes(),
        "base64" => STANDARD
            .decode(value)
            .map_err(|_| Exception::throw_message(&ctx, "Invalid base64"))?,
        "hex" if value.is_ascii() && value.len().is_multiple_of(2) => (0..value.len())
            .step_by(2)
            .map(|i| {
                u8::from_str_radix(&value[i..i + 2], 16)
                    .map_err(|_| Exception::throw_message(&ctx, "Invalid hex"))
            })
            .collect::<Result<Vec<_>>>()?,
        _ => {
            return Err(Exception::throw_message(
                &ctx,
                "Expected utf8, hex or base64",
            ))
        }
    };
    TypedArray::new_copy(ctx, data)
}

fn text(ctx: Ctx<'_>, value: TypedArray<'_, u8>, encoding: String) -> Result<String> {
    // SAFETY: Only this worker owns the VM. No JS runs while the slice is borrowed.
    let Some(data) = (unsafe { value.as_bytes() }) else {
        return Err(Exception::throw_message(&ctx, "Detached Uint8Array"));
    };
    match encoding.as_str() {
        "utf8" | "utf-8" => Ok(String::from_utf8_lossy(data).into_owned()),
        "base64" => Ok(STANDARD.encode(data)),
        "hex" => Ok(data.iter().map(|b| format!("{b:02x}")).collect()),
        _ => Err(Exception::throw_message(
            &ctx,
            "Expected utf8, hex or base64",
        )),
    }
}

pub(super) fn install(ctx: &Ctx<'_>) -> Result<()> {
    let g = ctx.globals();
    let require = Modules::new(false);
    g.set(
        "__resolve",
        Func::from(move |ctx: Ctx<'_>, base: String, name: String| {
            require
                .find(&base, &name)
                .map_err(|e| Exception::throw_message(&ctx, &e))
        }),
    )?;
    g.set("__sep", std::path::MAIN_SEPARATOR_STR)?;
    g.set(
        "__exists",
        Func::from(|name: String| Path::new(&name).exists()),
    )?;
    g.set("__path", Func::from(path))?;
    g.set("__read", Func::from(read_bytes))?;
    g.set("__bytes", Func::from(bytes))?;
    g.set("__text", Func::from(text))?;
    g.set("__log", Func::from(|s: String| crate::log::info(&s)))?;
    Ok(())
}
