//! Submit a signed Kaspa 2.1 transaction, including output covenant bindings,
//! through the `covex-submit-tx` helper. The helper talks to the node with the
//! 2.1 Borsh wire format. This process still holds no key and signs nothing.
//!
//! The node websocket URL is inherited by the helper from this process and is
//! never written to a file, to stdout, or into a log line.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use axum::http::StatusCode;
use serde_json::{json, Value};

const DEFAULT_HELPER: &str = "/srv/covex/bin/covex-submit-tx";
const HELPER_TIMEOUT: Duration = Duration::from_secs(20);

static HELPER_OVERRIDE: Mutex<Option<PathBuf>> = Mutex::new(None);

pub fn helper_path() -> PathBuf {
    if let Ok(slot) = HELPER_OVERRIDE.lock() {
        if let Some(path) = slot.as_ref() {
            return path.clone();
        }
    }
    std::env::var("COVEX_SUBMIT_TX")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from(DEFAULT_HELPER))
}

#[cfg(test)]
pub fn set_helper_override(path: Option<PathBuf>) {
    *HELPER_OVERRIDE.lock().expect("helper override") = path;
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BoundSubmitOutcome {
    Accepted { transaction_id: String },
    Rejected { error: String },
    Unavailable { error: String },
    Unknown { error: String },
    Invalid { error: String },
}

impl BoundSubmitOutcome {
    pub fn status_and_broadcast_body(&self) -> (StatusCode, Value) {
        match self {
            Self::Accepted { transaction_id } => (
                StatusCode::OK,
                json!({
                    "transactionId": transaction_id,
                    "tx_id": transaction_id,
                    "success": true,
                    "submitted": true,
                    "accepted": true,
                    "transaction_id": transaction_id,
                }),
            ),
            Self::Rejected { error } => (
                StatusCode::BAD_REQUEST,
                json!({
                    "error": format!("Rejected transaction: {error}"),
                    "success": false,
                    "submitted": true,
                    "accepted": false,
                    "tx_id": null,
                    "transactionId": null,
                    "transaction_id": null,
                }),
            ),
            Self::Unavailable { error } => (
                StatusCode::SERVICE_UNAVAILABLE,
                json!({
                    "error": error,
                    "success": false,
                    "submitted": false,
                    "accepted": false,
                    "tx_id": null,
                    "transactionId": null,
                    "transaction_id": null,
                }),
            ),
            Self::Unknown { error } => (
                StatusCode::GATEWAY_TIMEOUT,
                json!({
                    "error": error,
                    "success": false,
                    "tx_id": null,
                    "transactionId": null,
                    "transaction_id": null,
                }),
            ),
            Self::Invalid { error } => (
                StatusCode::BAD_REQUEST,
                json!({
                    "error": error,
                    "success": false,
                    "submitted": false,
                    "accepted": false,
                    "tx_id": null,
                    "transactionId": null,
                    "transaction_id": null,
                }),
            ),
        }
    }

    pub fn status_and_covenant_body(&self) -> (StatusCode, Value) {
        match self {
            Self::Accepted { transaction_id } => (
                StatusCode::OK,
                json!({
                    "submitted": true,
                    "accepted": true,
                    "transaction_id": transaction_id,
                    "transactionId": transaction_id,
                }),
            ),
            Self::Rejected { error } => (
                StatusCode::BAD_REQUEST,
                json!({
                    "submitted": true,
                    "accepted": false,
                    "error": error,
                }),
            ),
            Self::Unavailable { error } => {
                let lower = error.to_lowercase();
                if lower.contains("not installed") || lower.contains("not found") {
                    (
                        StatusCode::NOT_FOUND,
                        json!({
                            "unavailable": true,
                            "error": error,
                        }),
                    )
                } else {
                    (
                        StatusCode::SERVICE_UNAVAILABLE,
                        json!({
                            "error": error,
                        }),
                    )
                }
            }
            Self::Unknown { error } => (
                StatusCode::GATEWAY_TIMEOUT,
                json!({
                    "submitted": true,
                    "accepted": false,
                    "error": error,
                }),
            ),
            Self::Invalid { error } => (
                StatusCode::BAD_REQUEST,
                json!({
                    "submitted": false,
                    "accepted": false,
                    "error": error,
                }),
            ),
        }
    }
}

fn parse_helper_stdout(stdout: &str, status: Option<i32>) -> BoundSubmitOutcome {
    let text = stdout.trim();
    let parsed: Option<Value> = serde_json::from_str(text).ok();
    if let Some(v) = parsed {
        let kind = v.get("kind").and_then(Value::as_str).unwrap_or("");
        let error = v
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("the bound submit helper failed")
            .to_string();
        let id = v
            .get("transaction_id")
            .and_then(Value::as_str)
            .map(str::to_string);
        if v.get("ok").and_then(Value::as_bool) == Some(true) {
            if let Some(transaction_id) = id.filter(|s| s.len() == 64 && s.chars().all(|c| c.is_ascii_hexdigit())) {
                return BoundSubmitOutcome::Accepted { transaction_id };
            }
            return BoundSubmitOutcome::Unknown {
                error: "the helper accepted but returned no readable transaction id".into(),
            };
        }
        return match kind {
            "rejected" => BoundSubmitOutcome::Rejected { error },
            "unavailable" => BoundSubmitOutcome::Unavailable { error },
            "unknown" => BoundSubmitOutcome::Unknown { error },
            _ => BoundSubmitOutcome::Invalid { error },
        };
    }
    match status {
        Some(0) if text.len() == 64 && text.chars().all(|c| c.is_ascii_hexdigit()) => {
            BoundSubmitOutcome::Accepted {
                transaction_id: text.to_lowercase(),
            }
        }
        Some(2) => BoundSubmitOutcome::Rejected {
            error: if text.is_empty() {
                "the node rejected the transaction".into()
            } else {
                text.to_string()
            },
        },
        Some(3) => BoundSubmitOutcome::Unavailable {
            error: if text.is_empty() {
                "could not reach the node".into()
            } else {
                text.to_string()
            },
        },
        Some(4) => BoundSubmitOutcome::Unknown {
            error: "the node took the transaction but did not answer in time. The outcome is unknown, check an explorer before signing anything else.".into(),
        },
        _ => BoundSubmitOutcome::Unavailable {
            error: "the bound submit helper did not return a verdict".into(),
        },
    }
}

fn write_temp_json(body: &Value) -> Result<PathBuf, String> {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let path = std::env::temp_dir().join(format!("covex-submit-{}-{nanos}.json", std::process::id()));
    let bytes = serde_json::to_vec(body).map_err(|e| format!("could not encode the transaction: {e}"))?;
    let mut file = std::fs::File::create(&path).map_err(|e| format!("could not write a temporary transaction file: {e}"))?;
    file.write_all(&bytes)
        .map_err(|e| format!("could not write a temporary transaction file: {e}"))?;
    file.sync_all()
        .map_err(|e| format!("could not write a temporary transaction file: {e}"))?;
    Ok(path)
}

fn run_helper(bin: &Path, file: &Path) -> BoundSubmitOutcome {
    let mut child = match Command::new(bin)
        .arg("--file")
        .arg(file)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
    {
        Ok(child) => child,
        Err(e) => {
            return BoundSubmitOutcome::Unavailable {
                error: format!("the bound submit helper could not be started: {e}"),
            };
        }
    };
    let start = std::time::Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let mut stdout = String::new();
                let mut stderr = String::new();
                if let Some(mut out) = child.stdout.take() {
                    use std::io::Read;
                    let _ = out.read_to_string(&mut stdout);
                }
                if let Some(mut err) = child.stderr.take() {
                    use std::io::Read;
                    let _ = err.read_to_string(&mut stderr);
                }
                // stderr is discarded after the read so a leaked URL cannot be logged.
                let _ = stderr;
                return parse_helper_stdout(&stdout, status.code());
            }
            Ok(None) if start.elapsed() >= HELPER_TIMEOUT => {
                let _ = child.kill();
                let _ = child.wait();
                return BoundSubmitOutcome::Unknown {
                    error: format!(
                        "timed out after {}s waiting for the node; the outcome is unknown, check the address on an explorer before signing anything else",
                        HELPER_TIMEOUT.as_secs()
                    ),
                };
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(20)),
            Err(_) => {
                return BoundSubmitOutcome::Unavailable {
                    error: "the bound submit helper did not return a verdict".into(),
                };
            }
        }
    }
}

/// Submit the already-signed REST transaction through the 2.1 helper.
/// `body` must be `{ "transaction": { ... } }` and must contain no secrets.
pub fn submit_rest_transaction(body: &Value) -> BoundSubmitOutcome {
    let bin = helper_path();
    if !bin.exists() {
        return BoundSubmitOutcome::Unavailable {
            error: "the bound submit helper is not installed".into(),
        };
    }
    let path = match write_temp_json(body) {
        Ok(path) => path,
        Err(error) => return BoundSubmitOutcome::Invalid { error },
    };
    let outcome = run_helper(&bin, &path);
    let _ = std::fs::remove_file(&path);
    outcome
}

pub async fn submit_rest_transaction_async(body: Value) -> BoundSubmitOutcome {
    tokio::task::spawn_blocking(move || submit_rest_transaction(&body))
        .await
        .unwrap_or_else(|_| BoundSubmitOutcome::Unavailable {
            error: "the bound submit helper did not finish".into(),
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::os::unix::fs::PermissionsExt;

    fn stub(script: &str) -> PathBuf {
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let path = std::env::temp_dir().join(format!("covex-submit-stub-{}-{nanos}.sh", std::process::id()));
        fs::write(&path, script).unwrap();
        let mut perm = fs::metadata(&path).unwrap().permissions();
        perm.set_mode(0o700);
        fs::set_permissions(&path, perm).unwrap();
        path
    }

    #[test]
    fn accepted_json_is_parsed() {
        let out = parse_helper_stdout(
            r#"{"ok":true,"kind":"accepted","transaction_id":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}"#,
            Some(0),
        );
        assert_eq!(
            out,
            BoundSubmitOutcome::Accepted {
                transaction_id: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".into()
            }
        );
    }

    #[test]
    fn helper_stub_is_invoked_with_the_file() {
        let bin = stub("#!/bin/sh\ncat \"$2\" >/dev/null\necho '{\"ok\":true,\"kind\":\"accepted\",\"transaction_id\":\"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\"}'\n");
        set_helper_override(Some(bin.clone()));
        let body = json!({"transaction":{"version":1,"inputs":[],"outputs":[]}});
        let out = submit_rest_transaction(&body);
        set_helper_override(None);
        let _ = fs::remove_file(&bin);
        assert_eq!(
            out,
            BoundSubmitOutcome::Accepted {
                transaction_id: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb".into()
            }
        );
    }
}
