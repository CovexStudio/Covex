//! Resolve WHO PAID a treasury funding transaction: the payer address a tier upgrade credits.
//!
//! # The incident this module exists to prevent from recurring (2026-08-17)
//!
//! The payment verifier scans treasury UTXOs with `get_utxos_by_addresses` and used each
//! entry's `address` field as the payer. That field is the address the UTXO is LOCKED TO,
//! which for a treasury scan is the treasury itself, every time; a UTXO carries no sender
//! information at all. Result: every tier payment upgraded the treasury's own account to
//! MAX and the actual payer stayed FREE forever. Three payments out of three were
//! misattributed before a paying customer noticed, and nothing was red anywhere.
//!
//! # Where the payer actually lives
//!
//! Only a transaction's INPUTS name who funded it, and an input names its funder
//! indirectly, through the previous output it spends. Our node keeps no transaction index,
//! so "given a funding tx id, which address funded it" is a question the node cannot
//! answer. This module asks the public Kaspa REST index instead, and reads the payer as
//! input[0]'s previous address: the address that provably signed for the first coin spent
//! into the payment.
//!
//! # A third party on the money path, eyes open
//!
//! `external_crosscheck` states the standing rule: third-party data is never load-bearing
//! for money. This module is the one owner-approved exception (approved 2026-08-17, the
//! day of the incident), and the exposure is deliberately narrow:
//!
//! * The index decides ONE thing: which address an already-received payment is credited
//!   to. Whether a payment exists, its amount, and its finality all still come from OUR
//!   node's UTXO set. A lying index cannot mint a payment, alter an amount, or advance
//!   finality; the worst lie misdirects the credit for one real payment.
//! * Every answer is validated before use ([`parse_payer`]): the echoed tx id must match
//!   the one we asked about, the index must report the tx accepted, and the address must
//!   be a parseable mainnet address. A missing or empty answer is an error, never a
//!   default.
//! * FAIL CLOSED: no resolution means the payment stays pending and is retried later;
//!   nothing is ever credited on a guess. And the one address a resolution must never
//!   credit is the treasury itself: `classify_tier_upgrade` rejects that outright.

use std::time::Duration;

/// Printed with every attribution so the log names its source, the same discipline as
/// `external_crosscheck::SOURCE_LABEL`.
pub const SOURCE_LABEL: &str = "api.kaspa.org (public Kaspa REST index)";

/// Default base URL. Overridable ONLY so tests and ops selftests can point at a fixture;
/// production never sets the variable. Documented in .env.example.
const DEFAULT_BASE: &str = "https://api.kaspa.org";

/// Per-request timeout. The verifier loop is serial, so this is also the longest a single
/// unreachable index can hold up the crediting of every OTHER pending payment; it is a bound on
/// the loop, not on one tick (it exceeds the tick period several times over).
pub const HTTP_TIMEOUT: Duration = Duration::from_secs(20);

/// How long a FAILED resolution for a given tx waits before its FIRST retry, and the ceiling
/// that wait escalates to.
///
/// A FLAT 60s here was a real customer-facing cost, and the reason this is now a curve. The
/// treasury UTXO shows up on our own node the moment the funding tx is accepted, but the public
/// index needs a little longer to serve a document for that same tx - so the very first
/// attribution attempt on a brand new payment is the one most likely to miss, and under a flat
/// throttle that miss cost the payer a full minute of staring at "awaiting confirmation" for a
/// transaction that was already final. Worse, it blew past the 75s the pay page waits before it
/// tells them the payment has not been credited.
///
/// So: retry FAST while the failure is young (5s, 10s, 20s, 40s), then settle at one attempt a
/// minute. That keeps the property the flat constant was protecting - an index outage converges
/// to a slow poll, not a hammer, and it is the same handful of requests either way - while the
/// ordinary "indexed a few seconds later" case now credits in seconds instead of a minute.
///
/// THESE WAITS ARE ONLY REAL BECAUSE THE CALLER GIVES THE COMPARISON HALF A TICK OF SLACK. The
/// verifier stamps a failure after its HTTP call returns and re-checks near the top of a later
/// tick, so a bare `elapsed() < backoff` is always a hair short at the tick one period later and
/// silently pushes every retry a whole period late. See the slack note in payment_verifier.rs;
/// changing one without the other makes this doc comment a lie again.
pub const RESOLVE_RETRY_BASE: Duration = Duration::from_secs(5);
pub const RESOLVE_RETRY_MAX: Duration = Duration::from_secs(60);

/// The wait before retrying a tx that has already failed `failures` times (1 = the first
/// failure). Doubles from [`RESOLVE_RETRY_BASE`] and saturates at [`RESOLVE_RETRY_MAX`]; a
/// `failures` of 0 is treated as 1 so a caller can never derive a zero wait and hammer.
///
/// Pure so every step of the curve is unit-testable without a clock.
pub fn resolve_backoff(failures: u32) -> Duration {
    let steps = failures.saturating_sub(1).min(16);
    let secs = RESOLVE_RETRY_BASE
        .as_secs()
        .saturating_mul(1u64 << steps)
        .min(RESOLVE_RETRY_MAX.as_secs());
    Duration::from_secs(secs)
}

/// The base URL in force: the env override when set (tests/fixtures), the public index
/// otherwise.
pub fn base_url() -> String {
    std::env::var("COVEX_PAYER_RESOLVER_BASE").unwrap_or_else(|_| DEFAULT_BASE.to_string())
}

/// Only mainnet has a resolver. The backend is mainnet-only by policy anyway; this keeps
/// the refusal explicit and testable instead of implied.
pub fn supports_network(network: &str) -> bool {
    network == "mainnet"
}

pub fn client() -> reqwest::Client {
    reqwest::Client::builder()
        .timeout(HTTP_TIMEOUT)
        .build()
        .expect("static reqwest client options cannot fail to build")
}

/// Extract and validate the payer address from the index's transaction document.
///
/// Pure and strict so every reject path below is unit-testable. Any shape surprise is an
/// `Err` naming what was wrong, never a fallback value: a misparsed document must leave
/// the payment pending, not credit a guess.
pub fn parse_payer(body: &str, expected_tx_id: &str) -> Result<String, String> {
    let v: serde_json::Value = serde_json::from_str(body).map_err(|e| format!("not JSON: {e}"))?;
    let echoed = v
        .get("transaction_id")
        .and_then(|t| t.as_str())
        .unwrap_or_default();
    if !echoed.eq_ignore_ascii_case(expected_tx_id) {
        return Err(format!(
            "transaction_id mismatch: asked about {expected_tx_id}, document is for '{echoed}'"
        ));
    }
    // `is_accepted: false` (or absent) is the index telling us not to treat this tx as
    // part of the chain yet. Believe it; our own node's finality gate still rules anyway.
    if v.get("is_accepted").and_then(|a| a.as_bool()) != Some(true) {
        return Err("index does not report the tx accepted".to_string());
    }
    let inputs = v
        .get("inputs")
        .and_then(|i| i.as_array())
        .ok_or_else(|| "document carries no inputs array".to_string())?;
    let first = inputs
        .first()
        .ok_or_else(|| "inputs array is empty".to_string())?;
    let payer = first
        .get("previous_outpoint_address")
        .and_then(|a| a.as_str())
        .unwrap_or_default();
    if payer.is_empty() {
        return Err("input[0] carries no previous_outpoint_address".to_string());
    }
    // Prefix before parse: a well-formed address of the WRONG network must be named as
    // such, not as a parse failure.
    if !payer.starts_with("kaspa:") {
        return Err(format!("payer '{payer}' is not a mainnet address"));
    }
    kaspa_addresses::Address::try_from(payer)
        .map_err(|e| format!("payer does not parse as an address: {e}"))?;
    Ok(payer.to_string())
}

/// The transaction payload as lowercase hex, from the same index document as the payer, or
/// `None` when the transaction carries no payload (a Covex Wallet tier payment
/// carries a note naming the address to credit; tier_intent::parse_tier_note reads it). A
/// malformed payload field is `None`, never an error: the payer path must not depend on it.
pub fn parse_payload(body: &str) -> Option<String> {
    let v: serde_json::Value = serde_json::from_str(body).ok()?;
    let hex = v.get("payload")?.as_str()?.trim().to_ascii_lowercase();
    if hex.is_empty() || hex.len() % 2 != 0 || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    Some(hex)
}

/// Ask the index who funded `tx_id`. `Err` is a NORMAL outcome (the index is allowed to be
/// down); the caller leaves the payment pending and retries after [`resolve_backoff`].
#[cfg(test)]
pub async fn resolve_payer(
    http: &reqwest::Client,
    base: &str,
    tx_id: &str,
) -> Result<String, String> {
    resolve_payer_and_payload(http, base, tx_id)
        .await
        .map(|(payer, _)| payer)
}

/// [`resolve_payer`] plus the transaction payload, from one index read.
pub async fn resolve_payer_and_payload(
    http: &reqwest::Client,
    base: &str,
    tx_id: &str,
) -> Result<(String, Option<String>), String> {
    let url = format!(
        "{base}/transactions/{tx_id}?inputs=true&outputs=false&resolve_previous_outpoints=light"
    );
    let resp = http
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("request failed: {e}"))?;
    let status = resp.status();
    if !status.is_success() {
        return Err(format!("index answered {status}"));
    }
    let body = resp
        .text()
        .await
        .map_err(|e| format!("body read failed: {e}"))?;
    let payer = parse_payer(&body, tx_id)?;
    Ok((payer, parse_payload(&body)))
}

// ─── Reachability, as the verifier last saw it ───────────────────────────────────────────
//
// Three process-wide counters the verifier loop stamps after every attribution attempt, and
// /status reports. They carry timestamps and a count, never a transaction id or an address:
// the admin console's pipeline panel reads them over loopback (its sandbox cannot reach the
// index itself), and the honest statement there is "what the verifier last saw", which is
// exactly this. Zero means never since boot.

use std::sync::atomic::{AtomicI64, AtomicU32, Ordering};

static LAST_OK_AT: AtomicI64 = AtomicI64::new(0);
static LAST_ERROR_AT: AtomicI64 = AtomicI64::new(0);
static CONSECUTIVE_FAILURES: AtomicU32 = AtomicU32::new(0);

fn unix_now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| i64::try_from(d.as_secs()).unwrap_or(i64::MAX))
        .unwrap_or(0)
}

/// The index answered and the answer validated: stamp the time, clear the failure run.
pub fn record_ok() {
    LAST_OK_AT.store(unix_now(), Ordering::Relaxed);
    CONSECUTIVE_FAILURES.store(0, Ordering::Relaxed);
}

/// The index did not answer, or answered something that did not validate.
pub fn record_error() {
    LAST_ERROR_AT.store(unix_now(), Ordering::Relaxed);
    CONSECUTIVE_FAILURES.fetch_add(1, Ordering::Relaxed);
}

/// What /status reports. `null` timestamps mean never since boot.
pub fn health_json() -> serde_json::Value {
    let ok = LAST_OK_AT.load(Ordering::Relaxed);
    let err = LAST_ERROR_AT.load(Ordering::Relaxed);
    serde_json::json!({
        "source": SOURCE_LABEL,
        "asked_since_boot": ok > 0 || err > 0,
        "last_ok_at": (ok > 0).then_some(ok),
        "last_error_at": (err > 0).then_some(err),
        "consecutive_failures": CONSECUTIVE_FAILURES.load(Ordering::Relaxed),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The mainnet treasury, from the SAME pinned address file the verifier monitors (the
    /// treasury-address gate rightly refuses a pasted literal in backend source): the
    /// address the incident credited instead of the payer.
    const TREASURY: &str = crate::dev_wallets::TREASURY_ADDRESS_MAINNET;
    /// The real payer of the incident tx, resolved from its inputs on 2026-08-17.
    const REAL_PAYER: &str = "kaspa:qpesnkr4hedyj4qedmkpjf8k9pamfywfa249a7ehz05ekhhvw8vfjazlu3q6m";
    const TX: &str = "054daa4a12d780eaeabcb34266e3fe17cb711d7dbcd2d4e65425a8010b9142ea";

    /// THE RETRY CURVE. A brand new payment's funding tx is routinely not yet served by the
    /// public index when the verifier first asks, so the FIRST retry is the one that decides
    /// whether the customer waits seconds or a minute. It must be fast, and the tail must
    /// still converge to the one-attempt-a-minute throttle the flat constant used to give.
    #[test]
    fn resolve_backoff_retries_fast_then_settles_at_a_minute() {
        // The first failure is retried in seconds, not the old flat 60.
        assert_eq!(resolve_backoff(1), Duration::from_secs(5));
        assert_eq!(resolve_backoff(2), Duration::from_secs(10));
        assert_eq!(resolve_backoff(3), Duration::from_secs(20));
        assert_eq!(resolve_backoff(4), Duration::from_secs(40));
        // ...and then it is capped, so a long index outage is a slow poll, never a hammer.
        assert_eq!(resolve_backoff(5), RESOLVE_RETRY_MAX);
        assert_eq!(resolve_backoff(50), RESOLVE_RETRY_MAX);
        assert_eq!(resolve_backoff(u32::MAX), RESOLVE_RETRY_MAX);
    }

    /// A zero can never derive a zero wait: the caller would then re-ask the index on every
    /// single verifier tick, which is exactly the behaviour the throttle exists to prevent.
    #[test]
    fn resolve_backoff_never_returns_zero() {
        assert_eq!(resolve_backoff(0), RESOLVE_RETRY_BASE);
        for n in 0..40u32 {
            assert!(resolve_backoff(n) >= RESOLVE_RETRY_BASE);
            assert!(resolve_backoff(n) <= RESOLVE_RETRY_MAX);
        }
    }

    /// Trimmed from the live index's actual answer for the incident payment (two of the
    /// five real inputs, real values). This fixture IS the attribution pin: the payer must
    /// come out of the inputs, and it must not be the treasury the UTXO scan reports.
    fn incident_fixture() -> serde_json::Value {
        serde_json::json!({
            "subnetwork_id": "0000000000000000000000000000000000000000",
            "transaction_id": TX,
            "hash": "ff5631dc6ae0c6fbd8828252a36733b46760d3242a75e76fc8428c08a38f293d",
            "mass": "9862",
            "payload": null,
            "block_time": 1786956188457u64,
            "is_accepted": true,
            "accepting_block_blue_score": 513434891u64,
            "inputs": [
                {
                    "transaction_id": TX,
                    "index": 0,
                    "previous_outpoint_hash":
                        "8c545d6c4927f6b8f5e0f40d9cd8dbe27e807423eda72b9567185b79a8594b7a",
                    "previous_outpoint_index": "0",
                    "previous_outpoint_address": REAL_PAYER,
                    "previous_outpoint_amount": 4813700
                },
                {
                    "transaction_id": TX,
                    "index": 1,
                    "previous_outpoint_hash":
                        "4650141ba728f669290d9bc3894a8a20064d06fd7de6454c64dd9bfc04a57b6f",
                    "previous_outpoint_index": "0",
                    "previous_outpoint_address": REAL_PAYER,
                    "previous_outpoint_amount": 4820800
                }
            ]
        })
    }

    // ── the accept path, pinned to the incident ──────────────────────────────────

    #[test]
    fn resolves_the_real_payer_and_never_the_treasury() {
        let payer = parse_payer(&incident_fixture().to_string(), TX).expect("must resolve");
        assert_eq!(
            payer, REAL_PAYER,
            "the payer is input[0]'s previous address"
        );
        assert_ne!(
            payer, TREASURY,
            "the resolved payer must never be the UTXO's owning address (the treasury): \
             crediting that address is the exact 2026-08-17 incident"
        );
    }

    #[test]
    fn tx_id_comparison_ignores_hex_case() {
        let payer = parse_payer(&incident_fixture().to_string(), &TX.to_uppercase())
            .expect("hex case must not matter");
        assert_eq!(payer, REAL_PAYER);
    }

    // ── every reject path is an Err, never a default ─────────────────────────────

    #[test]
    fn rejects_a_document_for_a_different_tx() {
        let other = "b67d1a1a3d146a8826c4c32e0460861513d8c3636ded1e968d336d698ae47c8f";
        assert!(parse_payer(&incident_fixture().to_string(), other).is_err());
    }

    #[test]
    fn rejects_a_tx_the_index_does_not_call_accepted() {
        let mut doc = incident_fixture();
        doc["is_accepted"] = serde_json::json!(false);
        assert!(parse_payer(&doc.to_string(), TX).is_err());
        doc.as_object_mut().unwrap().remove("is_accepted");
        assert!(
            parse_payer(&doc.to_string(), TX).is_err(),
            "an ABSENT is_accepted must reject too, never default to accepted"
        );
    }

    #[test]
    fn reads_the_payload_beside_the_payer() {
        let mut doc = incident_fixture();
        assert_eq!(parse_payload(&doc.to_string()), None, "null payload");
        doc["payload"] = serde_json::json!("");
        assert_eq!(parse_payload(&doc.to_string()), None, "empty payload");
        doc["payload"] = serde_json::json!("636F766578");
        assert_eq!(
            parse_payload(&doc.to_string()).as_deref(),
            Some("636f766578")
        );
        assert!(
            parse_payer(&doc.to_string(), TX).is_ok(),
            "a payload never breaks the payer"
        );
        doc["payload"] = serde_json::json!("zz");
        assert_eq!(parse_payload(&doc.to_string()), None, "not hex");
    }

    #[test]
    fn rejects_missing_or_empty_inputs() {
        let mut doc = incident_fixture();
        doc["inputs"] = serde_json::json!([]);
        assert!(parse_payer(&doc.to_string(), TX).is_err(), "empty inputs");
        doc.as_object_mut().unwrap().remove("inputs");
        assert!(parse_payer(&doc.to_string(), TX).is_err(), "no inputs key");
    }

    #[test]
    fn rejects_an_unresolved_or_empty_payer_address() {
        let mut doc = incident_fixture();
        doc["inputs"][0]
            .as_object_mut()
            .unwrap()
            .remove("previous_outpoint_address");
        assert!(
            parse_payer(&doc.to_string(), TX).is_err(),
            "an index answer without resolved previous outpoints must reject"
        );
        let mut doc = incident_fixture();
        doc["inputs"][0]["previous_outpoint_address"] = serde_json::json!("");
        assert!(parse_payer(&doc.to_string(), TX).is_err(), "empty address");
    }

    #[test]
    fn rejects_a_payer_from_another_network() {
        let mut doc = incident_fixture();
        doc["inputs"][0]["previous_outpoint_address"] =
            serde_json::json!("kaspatest:qqg5d3l3jq7q9j5xq0example0sender0addr0000000000");
        assert!(parse_payer(&doc.to_string(), TX).is_err());
    }

    #[test]
    fn rejects_a_payer_that_does_not_parse() {
        let mut doc = incident_fixture();
        doc["inputs"][0]["previous_outpoint_address"] = serde_json::json!(
            "kaspa:qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqz"
        );
        assert!(parse_payer(&doc.to_string(), TX).is_err());
    }

    #[test]
    fn rejects_a_body_that_is_not_json() {
        assert!(parse_payer("<html>502</html>", TX).is_err());
    }

    // ── the small pure config surface ────────────────────────────────────────────

    #[test]
    fn only_mainnet_has_a_resolver() {
        assert!(supports_network("mainnet"));
        assert!(!supports_network("testnet-10"));
        assert!(!supports_network("testnet-12"));
        assert!(!supports_network(""));
    }

    /// The reachability counters move the way the verifier expects, and never carry a value
    /// beyond timestamps and a count. Only this test touches them, so no other case can race it.
    #[test]
    fn reachability_counters_stamp_and_clear() {
        record_error();
        record_error();
        let h = health_json();
        assert_eq!(h["asked_since_boot"], true);
        assert!(h["last_error_at"].as_i64().unwrap_or(0) > 0);
        assert!(h["consecutive_failures"].as_u64().unwrap_or(0) >= 2);
        record_ok();
        let h = health_json();
        assert_eq!(h["consecutive_failures"], 0);
        assert!(h["last_ok_at"].as_i64().unwrap_or(0) > 0);
        assert_eq!(h["source"], SOURCE_LABEL);
        assert_eq!(
            h.as_object().map(|o| o.len()),
            Some(5),
            "five fields, none of them a tx id"
        );
    }
}
