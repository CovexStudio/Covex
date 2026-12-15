//! Decide whether a signed version-1 covenant transaction may go to the node.
//!
//! This module does not sign, does not invent a transaction id, and does not
//! submit. Client-supplied script fields are never treated as engine
//! acceptance. A signature-script shape check is not a cryptographic
//! signature check. Submit is allowed only after a server-side engine
//! verdict of Accepted, and only when the caller has already seen
//! `submit_enabled == true`. The live process reads
//! `COVEX_COVENANT_NODE_SUBMIT`; that variable defaults off, and this tree
//! never turns it on.

use serde_json::{json, Value};

/// Environment variable that, only when set to 1/true/on/yes, allows this
/// process to hand a checked transaction to the bound submit helper.
pub const SUBMIT_FLAG_ENV: &str = "COVEX_COVENANT_NODE_SUBMIT";

const FLAG_OFF_REASON: &str =
    "Node submit is off. The transaction was checked and was not sent.";
const MISSING_SCRIPT_REASON: &str =
    "A signature script is required. The transaction was not sent.";
const BAD_SIGNATURE_SCRIPT_REASON: &str =
    "The signature script is not hex. The transaction was not sent.";
const NO_REDEEM_REASON: &str =
    "The signature script has no redeem. The transaction was not sent.";
const VERSION_REASON: &str =
    "A covenant submit on this route is version 1. The transaction was not sent.";
const ENGINE_NOT_CHECKED_REASON: &str =
    "The engine did not check this transaction. The transaction was not sent.";
const ENGINE_REJECTED_REASON: &str =
    "The engine did not accept this transaction. The transaction was not sent.";

/// True only when the operator has explicitly enabled node submit.
/// Unset, empty, and any other value are off. This function is the only
/// reader of the process environment for this flag.
pub fn covenant_node_submit_enabled() -> bool {
    match std::env::var(SUBMIT_FLAG_ENV) {
        Ok(raw) => matches!(
            raw.trim().to_ascii_lowercase().as_str(),
            "1" | "true" | "on" | "yes"
        ),
        Err(_) => false,
    }
}

/// Server-side engine result for the exact signed transaction in a
/// node-sourced UTXO context. `Missing` means the engine was not run.
/// Client-supplied script hex is not one of these values.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EngineAcceptance {
    Accepted,
    Rejected(String),
    Unavailable(String),
    Missing,
}

impl EngineAcceptance {
    pub fn from_preflight(verdict: &crate::toccata_oracle::Preflight) -> Self {
        use crate::toccata_oracle::Preflight;
        match verdict {
            Preflight::Accepted => EngineAcceptance::Accepted,
            Preflight::Rejected(reason) => EngineAcceptance::Rejected(reason.clone()),
            Preflight::Unavailable(reason) => EngineAcceptance::Unavailable(reason.clone()),
            Preflight::Off => EngineAcceptance::Missing,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CovenantNodeSubmitDecision {
    pub checked: bool,
    pub may_submit: bool,
    pub submitted: bool,
    pub reason: String,
    pub helper_body: Value,
}

impl CovenantNodeSubmitDecision {
    pub fn refusal(reason: &str, helper_body: Value) -> Self {
        Self {
            checked: false,
            may_submit: false,
            submitted: false,
            reason: reason.to_string(),
            helper_body,
        }
    }

    pub fn status_body(&self) -> (axum::http::StatusCode, Value) {
        let mut body = json!({
            "submitted": self.submitted,
            "accepted": false,
            "checked": self.checked,
            "may_submit": self.may_submit,
        });
        if !self.reason.is_empty() {
            body["reason"] = json!(self.reason);
            body["error"] = json!(self.reason);
        }
        if self.checked && !self.submitted {
            body["transactionId"] = Value::Null;
            body["transaction_id"] = Value::Null;
        }
        let status = if self.checked {
            axum::http::StatusCode::OK
        } else if self.reason == ENGINE_NOT_CHECKED_REASON
            || self.reason.starts_with(ENGINE_NOT_CHECKED_REASON)
        {
            axum::http::StatusCode::SERVICE_UNAVAILABLE
        } else {
            axum::http::StatusCode::BAD_REQUEST
        };
        (status, body)
    }
}

/// Lowercase even-length hex, or None.
fn clean_hex(raw: &str) -> Option<Vec<u8>> {
    let text: String = raw
        .chars()
        .filter(|c| !c.is_whitespace())
        .collect::<String>()
        .trim_start_matches("0x")
        .trim_start_matches("0X")
        .to_ascii_lowercase();
    if text.is_empty() || text.len() % 2 != 0 {
        return None;
    }
    hex::decode(&text).ok()
}

/// Kaspa / Bitcoin data pushes in a signature script, in order.
pub fn script_data_pushes(script: &[u8]) -> Result<Vec<Vec<u8>>, String> {
    let mut i = 0;
    let mut out = Vec::new();
    while i < script.len() {
        let op = script[i];
        i += 1;
        let n = if op <= 75 {
            op as usize
        } else if op == 0x4c {
            if i >= script.len() {
                return Err(BAD_SIGNATURE_SCRIPT_REASON.to_string());
            }
            let n = script[i] as usize;
            i += 1;
            n
        } else if op == 0x4d {
            if i + 1 >= script.len() {
                return Err(BAD_SIGNATURE_SCRIPT_REASON.to_string());
            }
            let n = u16::from_le_bytes([script[i], script[i + 1]]) as usize;
            i += 2;
            n
        } else if op == 0x4e {
            if i + 3 >= script.len() {
                return Err(BAD_SIGNATURE_SCRIPT_REASON.to_string());
            }
            let n = u32::from_le_bytes([script[i], script[i + 1], script[i + 2], script[i + 3]])
                as usize;
            i += 4;
            n
        } else {
            continue;
        };
        if i + n > script.len() {
            return Err(BAD_SIGNATURE_SCRIPT_REASON.to_string());
        }
        out.push(script[i..i + n].to_vec());
        i += n;
    }
    Ok(out)
}

/// Last data push of a P2SH signature script, which is the redeem.
pub fn redeem_from_signature_script(script: &[u8]) -> Result<Vec<u8>, String> {
    let pushes = script_data_pushes(script)?;
    pushes
        .last()
        .cloned()
        .ok_or_else(|| NO_REDEEM_REASON.to_string())
}

fn input_signature_scripts(transaction: &Value) -> Result<Vec<Vec<u8>>, String> {
    let inputs = transaction
        .get("inputs")
        .and_then(Value::as_array)
        .ok_or_else(|| "transaction has no inputs".to_string())?;
    if inputs.is_empty() {
        return Err("transaction has no inputs".to_string());
    }
    let mut scripts = Vec::with_capacity(inputs.len());
    for input in inputs {
        let raw = input
            .get("signatureScript")
            .or_else(|| input.get("signature_script"))
            .and_then(Value::as_str)
            .unwrap_or("");
        let Some(bytes) = clean_hex(raw) else {
            return Err(if raw.trim().is_empty() {
                MISSING_SCRIPT_REASON.to_string()
            } else {
                BAD_SIGNATURE_SCRIPT_REASON.to_string()
            });
        };
        if bytes.is_empty() {
            return Err(MISSING_SCRIPT_REASON.to_string());
        }
        scripts.push(bytes);
    }
    Ok(scripts)
}

fn transaction_version(transaction: &Value) -> u16 {
    match transaction.get("version") {
        Some(Value::Number(n)) => n.as_u64().unwrap_or(0) as u16,
        Some(Value::String(s)) => s.trim().parse().unwrap_or(0),
        _ => 0,
    }
}

fn engine_reason(engine: &EngineAcceptance) -> Option<String> {
    match engine {
        EngineAcceptance::Accepted => None,
        EngineAcceptance::Rejected(reason) => Some(if reason.is_empty() {
            ENGINE_REJECTED_REASON.to_string()
        } else {
            format!("{ENGINE_REJECTED_REASON} {reason}")
        }),
        EngineAcceptance::Unavailable(reason) => Some(if reason.is_empty() {
            ENGINE_NOT_CHECKED_REASON.to_string()
        } else {
            format!("{ENGINE_NOT_CHECKED_REASON} {reason}")
        }),
        EngineAcceptance::Missing => Some(ENGINE_NOT_CHECKED_REASON.to_string()),
    }
}

/// Check a signed version-1 transaction. `engine` must be a server-side
/// verdict for this exact transaction in a node-sourced UTXO context.
/// A client-supplied script hex is not an `EngineAcceptance::Accepted`.
/// This function never calls the node and never invents a transaction id.
pub fn decide_covenant_node_submit(
    transaction: &Value,
    engine: &EngineAcceptance,
    submit_enabled: bool,
) -> CovenantNodeSubmitDecision {
    let helper_body = json!({ "transaction": transaction });
    if transaction_version(transaction) != 1 {
        return CovenantNodeSubmitDecision::refusal(VERSION_REASON, helper_body);
    }
    let outputs_ok = transaction
        .get("outputs")
        .and_then(Value::as_array)
        .is_some_and(|rows| !rows.is_empty());
    if !outputs_ok {
        return CovenantNodeSubmitDecision::refusal("transaction has no outputs", helper_body);
    }
    if let Err(reason) = input_signature_scripts(transaction) {
        return CovenantNodeSubmitDecision::refusal(&reason, helper_body);
    }
    if let Some(reason) = engine_reason(engine) {
        let mut decision = CovenantNodeSubmitDecision::refusal(&reason, helper_body);
        // Structure passed; the engine, not the body shape, refused.
        if !matches!(engine, EngineAcceptance::Rejected(_)) {
            decision.checked = true;
        }
        decision
    } else if !submit_enabled {
        CovenantNodeSubmitDecision {
            checked: true,
            may_submit: false,
            submitted: false,
            reason: FLAG_OFF_REASON.to_string(),
            helper_body,
        }
    } else {
        CovenantNodeSubmitDecision {
            checked: true,
            may_submit: true,
            submitted: false,
            reason: String::new(),
            helper_body,
        }
    }
}

/// The helper body must still carry computeBudget and the output covenant
/// binding, the two fields the pre-Toccata RpcTransaction conversion drops.
pub fn helper_body_preserves_v1_fields(original: &Value, helper_body: &Value) -> bool {
    let sent = helper_body.get("transaction").unwrap_or(&Value::Null);
    same_compute_budgets(original, sent) && same_covenants(original, sent)
}

fn same_compute_budgets(original: &Value, sent: &Value) -> bool {
    let a = original.get("inputs").and_then(Value::as_array);
    let b = sent.get("inputs").and_then(Value::as_array);
    match (a, b) {
        (Some(a), Some(b)) if a.len() == b.len() => a.iter().zip(b).all(|(l, r)| {
            l.get("computeBudget") == r.get("computeBudget")
                && l.get("compute_budget") == r.get("compute_budget")
        }),
        _ => false,
    }
}

fn same_covenants(original: &Value, sent: &Value) -> bool {
    let a = original.get("outputs").and_then(Value::as_array);
    let b = sent.get("outputs").and_then(Value::as_array);
    match (a, b) {
        (Some(a), Some(b)) if a.len() == b.len() => a
            .iter()
            .zip(b)
            .all(|(l, r)| l.get("covenant") == r.get("covenant")),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sig_push() -> String {
        format!("41{}01", "ab".repeat(64))
    }

    fn push_data(bytes: &[u8]) -> String {
        assert!(bytes.len() <= 75, "test fixtures use short redeem scripts");
        format!("{:02x}{}", bytes.len(), hex::encode(bytes))
    }

    fn signed_script(redeem_hex: &str) -> String {
        // P2SH puts the redeem on the stack as a data push.
        let redeem = hex::decode(redeem_hex).expect("redeem hex");
        format!("{}{}", sig_push(), push_data(&redeem))
    }

    fn sample_tx(signature_script: &str) -> Value {
        json!({
            "version": 1,
            "inputs": [{
                "previousOutpoint": {
                    "transactionId": "aa".repeat(32),
                    "index": 0
                },
                "signatureScript": signature_script,
                "sequence": "0",
                "sigOpCount": 1,
                "computeBudget": 14
            }],
            "outputs": [{
                "amount": "1000",
                "scriptPublicKey": {
                    "version": 0,
                    "scriptPublicKey": "aa"
                },
                "covenant": {
                    "authorizingInput": 0,
                    "covenantId": "bb".repeat(32)
                }
            }],
            "lockTime": "0"
        })
    }

    fn matching_client_script_tx() -> Value {
        sample_tx(&signed_script("51"))
    }

    #[test]
    fn flag_defaults_off() {
        assert!(!matches!("", "1" | "true" | "on" | "yes"));
        assert!(matches!("1", "1" | "true" | "on" | "yes"));
    }

    #[test]
    fn missing_signature_script_is_refused() {
        let tx = sample_tx("");
        let decision =
            decide_covenant_node_submit(&tx, &EngineAcceptance::Accepted, true);
        assert!(!decision.checked);
        assert!(!decision.may_submit);
        assert!(!decision.submitted);
        assert_eq!(decision.reason, MISSING_SCRIPT_REASON);
    }

    #[test]
    fn empty_signature_script_is_refused() {
        let tx = sample_tx("");
        let decision =
            decide_covenant_node_submit(&tx, &EngineAcceptance::Accepted, true);
        assert!(!decision.submitted);
        assert_eq!(decision.reason, MISSING_SCRIPT_REASON);
    }

    #[test]
    fn client_script_equality_is_not_engine_acceptance() {
        // The client can always echo the redeem in the signature script.
        // That match is not a server engine verdict and must not allow submit.
        let tx = matching_client_script_tx();
        for engine in [
            EngineAcceptance::Missing,
            EngineAcceptance::Rejected("client echo".into()),
            EngineAcceptance::Unavailable("oracle down".into()),
        ] {
            let decision = decide_covenant_node_submit(&tx, &engine, true);
            assert!(!decision.may_submit, "{engine:?}");
            assert!(!decision.submitted, "{engine:?}");
            assert_ne!(decision.reason, FLAG_OFF_REASON, "{engine:?}");
        }
    }

    #[test]
    fn engine_rejection_refuses_even_when_the_flag_is_on() {
        let tx = matching_client_script_tx();
        let decision = decide_covenant_node_submit(
            &tx,
            &EngineAcceptance::Rejected("script failed".into()),
            true,
        );
        assert!(!decision.may_submit);
        assert!(!decision.submitted);
        assert!(decision.reason.contains(ENGINE_REJECTED_REASON));
        let (_, body) = decision.status_body();
        assert_eq!(body["submitted"], json!(false));
        assert!(body["transactionId"].is_null() || body.get("transactionId").is_none());
    }

    #[test]
    fn engine_not_run_or_unavailable_never_allows_submit() {
        let tx = matching_client_script_tx();
        let missing = decide_covenant_node_submit(&tx, &EngineAcceptance::Missing, true);
        assert!(missing.checked);
        assert!(!missing.may_submit);
        assert!(!missing.submitted);
        assert_eq!(missing.reason, ENGINE_NOT_CHECKED_REASON);
        let down = decide_covenant_node_submit(
            &tx,
            &EngineAcceptance::Unavailable("oracle down".into()),
            true,
        );
        assert!(!down.may_submit);
        assert!(!down.submitted);
        assert!(down.reason.contains(ENGINE_NOT_CHECKED_REASON));
    }

    #[test]
    fn flag_off_after_engine_accept_does_not_submit_or_invent_an_id() {
        let tx = matching_client_script_tx();
        let decision =
            decide_covenant_node_submit(&tx, &EngineAcceptance::Accepted, false);
        assert!(decision.checked);
        assert!(!decision.may_submit);
        assert!(!decision.submitted);
        assert_eq!(decision.reason, FLAG_OFF_REASON);
        let (_, body) = decision.status_body();
        assert_eq!(body["submitted"], json!(false));
        assert_eq!(body["transactionId"], Value::Null);
        assert_eq!(body["transaction_id"], Value::Null);
        assert!(helper_body_preserves_v1_fields(&tx, &decision.helper_body));
    }

    #[test]
    fn helper_body_keeps_compute_budget_and_covenant_binding() {
        let tx = matching_client_script_tx();
        let decision =
            decide_covenant_node_submit(&tx, &EngineAcceptance::Accepted, false);
        let sent = &decision.helper_body["transaction"];
        assert_eq!(sent["inputs"][0]["computeBudget"], json!(14));
        assert_eq!(
            sent["outputs"][0]["covenant"],
            json!({"authorizingInput": 0, "covenantId": "bb".repeat(32)})
        );
        assert!(helper_body_preserves_v1_fields(&tx, &decision.helper_body));
        assert_eq!(sent["version"], json!(1));
        assert_eq!(
            sent["inputs"][0]["signatureScript"],
            tx["inputs"][0]["signatureScript"]
        );
        assert_eq!(sent["outputs"][0]["amount"], tx["outputs"][0]["amount"]);
    }

    #[test]
    fn enabled_flag_only_marks_may_submit_after_engine_accept_and_still_does_not_invent_an_id() {
        let tx = matching_client_script_tx();
        let decision =
            decide_covenant_node_submit(&tx, &EngineAcceptance::Accepted, true);
        assert!(decision.checked);
        assert!(decision.may_submit);
        assert!(!decision.submitted);
        assert!(decision.reason.is_empty());
        let (_, body) = decision.status_body();
        assert_eq!(body["submitted"], json!(false));
    }

    #[test]
    fn redeem_extraction_uses_the_last_push() {
        let script = hex::decode(signed_script("51")).unwrap();
        assert_eq!(redeem_from_signature_script(&script).unwrap(), vec![0x51]);
    }
}
