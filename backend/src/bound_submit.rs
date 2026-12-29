//! Submit a signed Kaspa 2.1 transaction, including output covenant bindings,
//! through the `covex-submit-tx` helper. The helper talks to the node with the
//! 2.1 Borsh wire format. This process still holds no key and signs nothing.
//!
//! The node websocket URL is inherited by the helper from this process and is
//! never written to a file, to stdout, or into a log line.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Mutex;
use std::time::Duration;
#[cfg(test)]
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::io::AsyncReadExt;
use tokio::process::Command;

use axum::http::StatusCode;
use serde_json::{json, Value};

const DEFAULT_HELPER: &str = "/srv/covex/bin/covex-submit-tx";
const HELPER_TIMEOUT: Duration = Duration::from_secs(20);
const MAX_VERDICT_BYTES: u64 = 64 * 1024;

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

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct HelperVerdict {
    ok: bool,
    kind: String,
    transaction_id: Option<String>,
    error: Option<String>,
}

fn no_verdict() -> BoundSubmitOutcome {
    BoundSubmitOutcome::Unknown {
        error: "No consistent submission result. Check the transaction before another attempt."
            .into(),
    }
}

fn parse_helper_stdout(stdout: &str, status: Option<i32>) -> BoundSubmitOutcome {
    let text = stdout.trim();
    let valid_id = |s: &str| s.len() == 64 && s.bytes().all(|c| c.is_ascii_hexdigit());
    // An interrupted process or a truncated structured result can follow a
    // successful relay. Neither may become a definitive pre-send refusal.
    if text.starts_with('{') || text.starts_with('[') {
        let Ok(value) = serde_json::from_str::<HelperVerdict>(text) else {
            return no_verdict();
        };
        if value.ok {
            if status == Some(0)
                && value.kind == "accepted"
                && value.error.as_deref().unwrap_or("").is_empty()
            {
                if let Some(id) = value.transaction_id.filter(|s| valid_id(s)) {
                    return BoundSubmitOutcome::Accepted {
                        transaction_id: id.to_ascii_lowercase(),
                    };
                }
            }
            return no_verdict();
        }
        if value.transaction_id.is_some() {
            return no_verdict();
        }
        let Some(error) = value.error.filter(|s| !s.trim().is_empty()) else {
            // A missing rejection reason could conceal a duplicate transaction.
            return no_verdict();
        };
        return match (value.kind.as_str(), status) {
            ("rejected", Some(0 | 2)) => BoundSubmitOutcome::Rejected { error },
            ("unavailable", Some(0 | 3)) => BoundSubmitOutcome::Unavailable { error },
            ("invalid", Some(0 | 1)) => BoundSubmitOutcome::Invalid { error },
            _ => no_verdict(),
        };
    }
    // The older helper protocol returns one bare ID or a documented
    // nonzero exit code and refusal text. A diagnostic alongside another
    // answer is ambiguous even if the last line resembles a verdict.
    if text.is_empty() || text.contains(['\n', '\r', '{', '}']) {
        return no_verdict();
    }
    match status {
        Some(0) if valid_id(text) => BoundSubmitOutcome::Accepted {
            transaction_id: text.to_ascii_lowercase(),
        },
        Some(2) if !valid_id(text) => BoundSubmitOutcome::Rejected { error: text.into() },
        Some(3) if !valid_id(text) => BoundSubmitOutcome::Unavailable {
            error: "Could not reach the node.".into(),
        },
        _ => no_verdict(),
    }
}

struct SubmissionFile(PathBuf);

impl Drop for SubmissionFile {
    fn drop(&mut self) {
        if let Err(error) = std::fs::remove_file(&self.0) {
            if error.kind() != std::io::ErrorKind::NotFound {
                tracing::warn!("Failed to remove a temporary submission file");
            }
        }
    }
}

fn write_temp_json(body: &Value) -> Result<SubmissionFile, String> {
    let path = std::env::temp_dir().join(format!("covex-submit-{}.json", uuid::Uuid::new_v4()));
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options
        .open(&path)
        .map_err(|_| "Could not create a private submission file.")?;
    // Own the path only after exclusive creation. Cleanup covers incomplete
    // writes, helper errors and unwinding as well as a normal return.
    let guard = SubmissionFile(path);
    serde_json::to_writer(&mut file, body).map_err(|_| "Could not write the transaction.")?;
    file.flush()
        .map_err(|_| "Could not flush the transaction.")?;
    file.sync_all()
        .map_err(|_| "Could not save the transaction.")?;
    Ok(guard)
}

async fn run_helper(bin: &Path, file: &Path, timeout: Duration) -> BoundSubmitOutcome {
    let mut child = match Command::new(bin)
        .arg("--file")
        .arg(file)
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
    {
        Ok(child) => child,
        Err(e) => {
            return BoundSubmitOutcome::Unavailable {
                error: format!("the bound submit helper could not be started: {e}"),
            };
        }
    };
    // Drain while the helper runs so a full pipe cannot halt it. The same
    // deadline covers exit and EOF, including an inherited stdout handle.
    let collect = async {
        let mut stdout = Vec::new();
        let mut out = child.stdout.take()?.take(MAX_VERDICT_BYTES + 1);
        let n = out.read_to_end(&mut stdout).await.ok()?;
        if n as u64 > MAX_VERDICT_BYTES {
            return None;
        }
        let status = child.wait().await.ok()?;
        let text = std::str::from_utf8(&stdout).ok()?;
        Some(parse_helper_stdout(text, status.code()))
    };
    match tokio::time::timeout(timeout, collect).await {
        Ok(Some(verdict)) => verdict,
        _ => {
            let _ = child.kill().await;
            no_verdict()
        }
    }
}

/// Check code that a new output actually commits to. Input witnesses and
/// unrelated payloads may contain arbitrary bytes, including archived scripts.
/// A P2SH hash without its preimage cannot disclose the original program.
pub(crate) fn validate_new_output(lock: &[u8], payload: &[u8]) -> Result<(), String> {
    crate::disassembler::validate_new_redeem(lock)?;
    if lock.len() == 35
        && lock.starts_with(&[0xaa, 0x20])
        && lock[34] == 0x87
        && payload.len() > 34
        && payload.starts_with(&lock[..34])
    {
        let redeem = &payload[34..];
        if crate::covenant_builder::blake2b256(redeem) != lock[2..34] {
            return Err(
                "The genesis program does not match the output. Review the lock again.".into(),
            );
        }
        crate::disassembler::validate_deployable_redeem(redeem)?;
    }
    Ok(())
}

pub(crate) fn validate_rest_outputs(tx: &Value) -> Result<(), String> {
    let payload = hex::decode(tx["payload"].as_str().unwrap_or_default().trim())
        .map_err(|_| "The transaction payload must be hex.")?;
    let outputs = tx["outputs"]
        .as_array()
        .ok_or("Missing transaction outputs.")?;
    for output in outputs {
        let raw = output["scriptPublicKey"]["scriptPublicKey"]
            .as_str()
            .ok_or("Missing output script.")?;
        let lock = hex::decode(raw.trim()).map_err(|_| "The output script must be hex.")?;
        validate_new_output(&lock, &payload)?;
    }
    Ok(())
}

/// Submit the already-signed REST transaction through the 2.1 helper.
/// `body` must be `{ "transaction": { ... } }` and must contain no secrets.
pub async fn submit_rest_transaction_async(body: Value) -> BoundSubmitOutcome {
    if let Err(error) = validate_rest_outputs(&body["transaction"]) {
        return BoundSubmitOutcome::Invalid { error };
    }
    let bin = helper_path();
    if !bin.exists() {
        return BoundSubmitOutcome::Unavailable {
            error: "the bound submit helper is not installed".into(),
        };
    }
    let path = match tokio::task::spawn_blocking(move || write_temp_json(&body)).await {
        Ok(Ok(path)) => path,
        Ok(Err(error)) => return BoundSubmitOutcome::Invalid { error },
        Err(_) => return no_verdict(),
    };
    let result = run_helper(&bin, &path.0, HELPER_TIMEOUT).await;
    if matches!(result, BoundSubmitOutcome::Unknown { .. }) {
        crate::relay_unknown();
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::os::unix::fs::PermissionsExt;

    fn stub(script: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "covex-submit-stub-{}-{nanos}.sh",
            std::process::id()
        ));
        fs::write(&path, script).unwrap();
        let mut perm = fs::metadata(&path).unwrap().permissions();
        perm.set_mode(0o700);
        fs::set_permissions(&path, perm).unwrap();
        path
    }

    fn genesis_outputs(redeem: &[u8]) -> Value {
        let lock = crate::covenant_builder::p2sh_script_pubkey(redeem);
        let payload = [&lock.script()[..34], redeem].concat();
        json!({
            "version": 1,
            "inputs": [{ "signatureScript": "01a6" }],
            "outputs": [
                { "scriptPublicKey": { "version": 0, "scriptPublicKey": "02a6db7551" } },
                { "scriptPublicKey": { "version": 0, "scriptPublicKey": hex::encode_upper(lock.script()) } }
            ],
            "payload": hex::encode_upper(payload),
        })
    }

    #[test]
    fn op2_disclosed_new_lock_is_checked_even_after_change() {
        for byte in [0xa6u8, 0xdb, 0xdc, 0xdd, 0xe0, 0xe1, 0xe2, 0xe3, 0xe4, 0xe5] {
            let tx = genesis_outputs(&[0x00, 0x63, byte, 0x68, 0x51]);
            let err = validate_rest_outputs(&tx).expect_err("no new commitment");
            assert!(err.contains(&format!("0x{byte:02x}")), "{err}");
        }
        let mut direct = genesis_outputs(&[0x51]);
        direct["outputs"][0]["scriptPublicKey"]["scriptPublicKey"] = json!("dD");
        assert!(validate_rest_outputs(&direct).is_err());
    }

    #[test]
    fn op2_previous_unlocks_arbitrary_payload_and_pushed_bytes_are_never_new_programs() {
        let mut tx = genesis_outputs(&[0x4c, 2, 0xa6, 0xe5, 0x75, 0x51]);
        validate_rest_outputs(&tx).unwrap();
        tx["payload"] = genesis_outputs(&[0xa6])["payload"].clone();
        validate_rest_outputs(&tx).unwrap();
        tx["payload"] = json!("63767801a6db");
        validate_rest_outputs(&tx).unwrap();
        tx["payload"] = json!("");
        validate_rest_outputs(&tx).unwrap();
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
                transaction_id: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
                    .into()
            }
        );
    }

    #[test]
    fn contradictory_or_incomplete_helper_results_are_unknown() {
        let id = "a".repeat(64);
        let accepted = json!({"ok":true, "kind":"accepted", "transaction_id":id});
        for (verdict, code) in [
            (accepted.clone(), Some(2)),
            (accepted, None),
            (
                json!({"ok":true, "kind":"rejected", "transaction_id":id}),
                Some(0),
            ),
            (
                json!({"ok":true, "kind":"accepted", "transaction_id":id, "error":"failed"}),
                Some(0),
            ),
            (
                json!({"ok":true, "kind":"accepted", "transaction_id":id, "accepted":false}),
                Some(0),
            ),
            (
                json!({"ok":false, "kind":"rejected", "transaction_id":id}),
                Some(2),
            ),
            (json!({"ok":false, "kind":"rejected"}), Some(4)),
            (json!({}), Some(0)),
        ] {
            let out = parse_helper_stdout(&verdict.to_string(), code);
            assert!(
                matches!(out, BoundSubmitOutcome::Unknown { .. }),
                "{verdict} {code:?}"
            );
            assert_eq!(
                out.status_and_covenant_body().0,
                StatusCode::GATEWAY_TIMEOUT
            );
        }
    }

    #[test]
    fn helper_loss_is_not_an_authorization_to_resend() {
        for text in [
            "",
            "broken",
            r#"{"ok":false,"kind":"invalid""#,
            r#"{"kind":"rejected","kind":"invalid","ok":false}"#,
        ] {
            assert!(matches!(
                parse_helper_stdout(text, None),
                BoundSubmitOutcome::Unknown { .. }
            ));
        }
        let duplicated = format!(
            r#"{{"ok":false,"ok":true,"kind":"accepted","transaction_id":"{}"}}"#,
            "b".repeat(64)
        );
        assert!(matches!(
            parse_helper_stdout(&duplicated, Some(0)),
            BoundSubmitOutcome::Unknown { .. }
        ));
    }

    #[test]
    fn explicit_terminal_answers_stay_distinct() {
        let text = r#"{"ok":false,"kind":"rejected","error":"fee too low"}"#;
        assert!(matches!(
            parse_helper_stdout(text, Some(2)),
            BoundSubmitOutcome::Rejected { .. }
        ));
        assert!(matches!(
            parse_helper_stdout("node unavailable", Some(3)),
            BoundSubmitOutcome::Unavailable { .. }
        ));
        assert!(matches!(
            parse_helper_stdout(&"A".repeat(64), Some(0)),
            BoundSubmitOutcome::Accepted { .. }
        ));
    }

    #[test]
    fn ambiguous_legacy_and_incomplete_verdicts_stay_unknown() {
        let id = "ab".repeat(32);
        for (text, code) in [
            (format!("diagnostic\n{id}"), 2),
            (format!("diagnostic\r{id}"), 3),
            (
                format!(r#"diagnostic {{"ok":true,"kind":"accepted","transaction_id":"{id}"}}"#),
                2,
            ),
            (r#"{"ok":false,"kind":"rejected"}"#.into(), 0),
            (r#"{"ok":false,"kind":"rejected","error":" "}"#.into(), 2),
            ("".into(), 3),
        ] {
            let verdict = parse_helper_stdout(&text, Some(code));
            assert!(matches!(verdict, BoundSubmitOutcome::Unknown { .. }));
            assert_eq!(
                verdict.status_and_covenant_body().0,
                StatusCode::GATEWAY_TIMEOUT
            );
            assert_eq!(
                verdict.status_and_broadcast_body().0,
                StatusCode::GATEWAY_TIMEOUT
            );
        }
    }

    #[tokio::test]
    async fn deadline_includes_eof_and_oversized_output_is_not_a_verdict() {
        let input = write_temp_json(&json!({"transaction":{}})).unwrap();
        let id = "ab".repeat(32);
        for script in [
            format!("#!/bin/sh\nsleep 1 &\necho {id}\n"),
            format!("#!/bin/sh\nhead -c 70000 /dev/zero | tr '\\000' ' '\necho {id}\n"),
        ] {
            let bin = stub(&script);
            let result = run_helper(&bin, &input.0, Duration::from_millis(250)).await;
            let _ = fs::remove_file(bin);
            assert!(matches!(result, BoundSubmitOutcome::Unknown { .. }));
        }
    }

    #[tokio::test]
    async fn temporary_files_are_private_unique_and_removed_on_error() {
        let body = json!({"transaction": {"inputs":[], "outputs":[]}});
        let first = write_temp_json(&body).unwrap();
        let other = write_temp_json(&body).unwrap();
        assert_ne!(first.0, other.0);
        let path = first.0.clone();
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );
        assert_eq!(
            serde_json::from_slice::<Value>(&fs::read(&path).unwrap()).unwrap(),
            body
        );
        let failed = run_helper(&path.with_extension("missing"), &path, HELPER_TIMEOUT).await;
        assert!(matches!(failed, BoundSubmitOutcome::Unavailable { .. }));
        drop(first);
        assert!(!path.exists());
        assert!(other.0.exists());
    }

    #[tokio::test]
    async fn helper_stub_is_invoked_with_the_file() {
        let bin = stub("#!/bin/sh\ncat \"$2\" >/dev/null\necho '{\"ok\":true,\"kind\":\"accepted\",\"transaction_id\":\"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\"}'\n");
        set_helper_override(Some(bin.clone()));
        let body = json!({"transaction":{"version":1,"inputs":[],"outputs":[]}});
        let out = submit_rest_transaction_async(body).await;
        set_helper_override(None);
        let _ = fs::remove_file(&bin);
        assert_eq!(
            out,
            BoundSubmitOutcome::Accepted {
                transaction_id: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
                    .into()
            }
        );
    }
}
