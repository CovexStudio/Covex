//! Argent (experimental) lowering for POST /compile.
//!
//! `argentc build` turns an `.ag` application into one plain SilverScript
//! contract per actor. This module runs that one step, with a clean
//! environment, a scratch directory, a wall clock limit and capped output, and
//! hands back the generated contracts. Compiling a contract to bytes is still
//! done by the pinned silverc through `compiler::compile_source`.

use crate::compiler::limits::RequestLease;
use anyhow::{bail, Context, Result};
use regex::Regex;
use serde_json::{json, Value};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;

pub const ARGENTC_PATH_ENV: &str = "ARGENTC_PATH";
const DEFAULT_ARGENTC: &str = "/usr/local/bin/argentc";
const RUN_LIMIT: Duration = Duration::from_secs(20);
const MAX_SOURCE: usize = 64 * 1024;
const MAX_DIAG: usize = 2000;
const MAX_ACTORS: usize = 16;

pub fn argentc_path() -> PathBuf {
    PathBuf::from(std::env::var(ARGENTC_PATH_ENV).unwrap_or_else(|_| DEFAULT_ARGENTC.to_string()))
}

pub fn argentc_sha256() -> Option<String> {
    crate::compiler::sha256_hex_of_file(&argentc_path())
}

#[derive(Debug, Clone)]
pub struct ArgentActor {
    pub name: String,
    pub silverscript: String,
    pub constructor_params: Vec<(String, String)>,
    pub entries: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct ArgentLowered {
    pub app: String,
    pub actors: Vec<ArgentActor>,
}

impl ArgentLowered {
    pub fn pick(&self, wanted: Option<&str>) -> Result<&ArgentActor> {
        match wanted.map(str::trim).filter(|s| !s.is_empty()) {
            None => self
                .actors
                .first()
                .context("COMPILE_FAILED_DIAG:this Argent app has no actors"),
            Some(name) => self
                .actors
                .iter()
                .find(|a| a.name == name)
                .with_context(|| {
                    let names: Vec<&str> = self.actors.iter().map(|a| a.name.as_str()).collect();
                    format!(
                    "COMPILE_FAILED_DIAG:there is no actor named {name} in this app. Actors: {}",
                    names.join(", ")
                )
                }),
        }
    }

    pub fn summary(&self, selected: &str) -> Value {
        json!({
            "app": self.app,
            "selected_actor": selected,
            "actors": self.actors.iter().map(|a| json!({
                "name": a.name,
                "entries": a.entries,
                "constructor_params": a.constructor_params.iter()
                    .map(|(t, n)| json!({"type": t, "name": n}))
                    .collect::<Vec<_>>(),
                "silverscript_source": a.silverscript,
            })).collect::<Vec<_>>(),
        })
    }
}

/// Only the bundled `std::` imports are allowed. A relative path import would
/// make the compiler read files on this server.
pub fn check_source(source: &str) -> Result<()> {
    if source.len() > MAX_SOURCE {
        bail!("COMPILE_FAILED_DIAG:source too large (max 64KB)");
    }
    if source.contains('\0') {
        bail!("COMPILE_FAILED_DIAG:source contains a null byte");
    }
    let re = Regex::new(r#"\bimport\s*"([^"]*)""#).expect("import regex");
    for cap in re.captures_iter(source) {
        let target = &cap[1];
        if !target.starts_with("std::") {
            bail!("COMPILE_FAILED_DIAG:Studio only allows `import \"std::...\";` in Argent source. File imports are not available here.");
        }
    }
    // An import written any other way (comment tricks, odd spacing) is refused too.
    let loose = Regex::new(r"\bimport\b").expect("loose import regex");
    let strict =
        Regex::new(r#"\bimport\s*"std::[A-Za-z0-9_:]*"\s*(as\s+\w+\s*)?;"#).expect("strict regex");
    if loose.find_iter(source).count() != strict.find_iter(source).count() {
        bail!("COMPILE_FAILED_DIAG:Studio only allows `import \"std::...\";` in Argent source. File imports are not available here.");
    }
    Ok(())
}

fn constructor_params(sil: &str) -> Vec<(String, String)> {
    let Some(decl) = Regex::new(r"(?ms)^\s*contract\s+\w+\s*\((.*?)\)\s*\{")
        .ok()
        .and_then(|re| re.captures(sil))
        .and_then(|c| c.get(1).map(|m| m.as_str().to_string()))
    else {
        return vec![];
    };
    let clean = Regex::new(r"(?m)//[^\n]*")
        .map(|re| re.replace_all(&decl, "").to_string())
        .unwrap_or(decl);
    clean
        .split(',')
        .filter(|p| !p.trim().is_empty())
        .filter_map(|p| {
            let p = p.trim();
            let idx = p.rfind(char::is_whitespace)?;
            Some((p[..idx].trim().to_string(), p[idx..].trim().to_string()))
        })
        .collect()
}

fn read_capped(path: &Path) -> String {
    let mut buf = Vec::new();
    if let Ok(f) = std::fs::File::open(path) {
        let _ = f.take(8192).read_to_end(&mut buf);
    }
    String::from_utf8_lossy(&buf).into_owned()
}

fn clean_diag(raw: &str, dir: &Path) -> String {
    let mut text = raw.replace(dir.to_string_lossy().as_ref(), "<source>");
    text = text.trim().to_string();
    if text.len() > MAX_DIAG {
        let mut end = MAX_DIAG;
        while end > 0 && !text.is_char_boundary(end) {
            end -= 1;
        }
        text.truncate(end);
        text.push_str("\n... (truncated)");
    }
    text
}

// Own only an exclusively created invocation directory. Argent emits a
// variable tree of generated actor files, so retain ownership through parsing.
struct Workspace(PathBuf);

impl Workspace {
    fn new() -> Result<Self> {
        let path = std::env::temp_dir()
            .canonicalize()?
            .join(format!("covex_argent_{}", uuid::Uuid::new_v4()));
        let mut builder = std::fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder.create(&path).context("Create Argent workspace")?;
        Ok(Self(path))
    }
}

impl Drop for Workspace {
    fn drop(&mut self) {
        if std::fs::remove_dir_all(&self.0).is_err() {
            tracing::warn!("Could not fully clean up an Argent workspace");
        }
    }
}

#[cfg(test)]
fn lower(source: &str, app: Option<&str>) -> Result<ArgentLowered> {
    lower_preview(source, app, &RequestLease::default())
}

pub(crate) fn lower_preview(
    source: &str,
    app: Option<&str>,
    lease: &RequestLease,
) -> Result<ArgentLowered> {
    lease.check()?;
    check_source(source)?;
    if let Some(a) = app {
        if !a.is_empty()
            && !Regex::new(r"^[A-Za-z_][A-Za-z0-9_]{0,63}$")
                .unwrap()
                .is_match(a)
        {
            bail!("COMPILE_FAILED_DIAG:the app name must be a plain identifier");
        }
    }
    let workspace = Workspace::new()?;
    let dir = &workspace.0;
    let src = dir.join("app.ag");
    let out = dir.join("out");
    let log_out = dir.join("stdout.txt");
    let log_err = dir.join("stderr.txt");
    std::fs::write(&src, source).context("write .ag")?;

    let bin = argentc_path();
    let mut cmd = Command::new(&bin);
    cmd.arg("build").arg(&src).arg("--out").arg(&out);
    if let Some(a) = app.filter(|a| !a.is_empty()) {
        cmd.arg("--app").arg(a);
    }
    cmd.current_dir(dir)
        .env_clear()
        .env("PATH", "/usr/bin:/bin")
        .env("HOME", dir)
        .stdin(Stdio::null())
        .stdout(Stdio::from(std::fs::File::create(&log_out)?))
        .stderr(Stdio::from(std::fs::File::create(&log_err)?));
    lease.check()?;
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            tracing::error!(argentc = %bin.display(), "argent lowering unavailable: {e}");
            bail!("COMPILER_UNAVAILABLE");
        }
    };
    let status = lease.wait(
        &mut child,
        RUN_LIMIT,
        &format!(
            "The Argent compiler took longer than {} seconds and was stopped.",
            RUN_LIMIT.as_secs()
        ),
    )?;
    if !status.success() {
        let text = format!("{}\n{}", read_capped(&log_err), read_capped(&log_out));
        let diag = clean_diag(&text, dir);
        tracing::info!("Argent rejected compilation");
        bail!("COMPILE_FAILED_DIAG:{diag}");
    }

    lease.check()?;
    let manifest: Value = serde_json::from_slice(&crate::compiler::limits::read_artifact(
        &out.join("manifest.json"),
    )?)
    .context("argent manifest")?;
    let app_name = manifest
        .get("app")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let mut actors = Vec::new();
    let actor_name = Regex::new(r"^[A-Za-z_][A-Za-z0-9_]*$").unwrap();
    let mut total_bytes = 0;
    for a in manifest
        .get("actors")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        lease.check()?;
        let name = a
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        if name.is_empty() || !actor_name.is_match(&name) {
            continue;
        }
        let sil_path = out.join("sil").join(format!("{name}.sil"));
        if !sil_path.is_file() {
            continue;
        }
        let sil = String::from_utf8(crate::compiler::limits::read_artifact(&sil_path)?)?;
        total_bytes += sil.len();
        if total_bytes > crate::compiler::limits::ARTIFACT_LIMIT as usize {
            bail!(crate::compiler::limits::RESOURCE_LIMIT);
        }
        let entries = a
            .get("entries")
            .and_then(Value::as_array)
            .map(|v| {
                v.iter()
                    .filter_map(|e| e.get("name").and_then(Value::as_str).map(str::to_string))
                    .collect()
            })
            .unwrap_or_default();
        actors.push(ArgentActor {
            constructor_params: constructor_params(&sil),
            name,
            silverscript: sil,
            entries,
        });
        if actors.len() >= MAX_ACTORS {
            break;
        }
    }
    if actors.is_empty() {
        bail!("COMPILE_FAILED_DIAG:the Argent compiler produced no actor contracts. Add an `app` block that lists your actors.");
    }
    Ok(ArgentLowered {
        app: app_name,
        actors,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn private_invocations_clean_up_generated_trees() {
        let first = Workspace::new().unwrap();
        let other = Workspace::new().unwrap();
        let dir = first.0.clone();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(dir.metadata().unwrap().permissions().mode() & 0o077, 0);
        }
        std::fs::create_dir(dir.join("out")).unwrap();
        std::fs::write(dir.join("out/manifest.json"), "{}").unwrap();
        drop(first);
        assert!(!dir.exists());
        assert!(other.0.exists());
    }

    #[test]
    fn std_imports_only() {
        assert!(check_source("import \"std::core\";\nstate S { int a; }").is_ok());
        assert!(check_source("import \"./x.ag\" as q;").is_err());
        assert!(check_source("import \"/etc/passwd\";").is_err());
        assert!(check_source("import   \"../a\";").is_err());
        assert!(check_source("// import \"x\"\nstate S { int a; }").is_err());
    }

    #[test]
    fn parses_constructor_params() {
        let sil = "pragma silverscript ^0.1.0;\ncontract Vault(byte[32] init_owner, int init_unlock_daa) {\n}";
        assert_eq!(
            constructor_params(sil),
            vec![
                ("byte[32]".to_string(), "init_owner".to_string()),
                ("int".to_string(), "init_unlock_daa".to_string())
            ]
        );
        assert!(constructor_params("contract A() {}").is_empty());
    }

    #[test]
    fn lowers_when_argentc_present() {
        let Ok(path) = std::env::var(ARGENTC_PATH_ENV) else {
            return;
        };
        assert!(Path::new(&path).exists());
        let src = "state C { int count; }\nactor Counter owns C {\n entry bump(int d) emits next: Counter {\n require(d > 0);\n require(next.value == self.value);\n C n = { count: count + d };\n become next <- Counter(n);\n }\n}\napp A { actor Counter; }\n";
        let low = lower(src, None).expect("lowers");
        assert_eq!(low.actors.len(), 1);
        assert_eq!(low.actors[0].name, "Counter");
        assert_eq!(low.actors[0].constructor_params.len(), 1);
        assert!(low.actors[0].silverscript.contains("contract Counter("));
        let err = lower("state S { int a; }\nactor A owns S { entry e() emits none { require(a>>0);} }\napp X { actor A; }", None).unwrap_err();
        let text = err.to_string();
        assert!(text.starts_with("COMPILE_FAILED_DIAG:"), "{text}");
        assert!(!text.contains("covex_argent_"), "{text}");
    }
}
