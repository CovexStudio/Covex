//! Independent cross-check of our covenant liveness figures against a public third-party
//! covenant index (indexer.kaspa.com, the backend behind the KaspaCom covenant explorer).
//!
//! # Why this exists
//!
//! On 2026-08-06 the site reported 25,840 "active" covenants while its OWN balance data said
//! 1,589 of those were verified funded, 14,746 were verified EMPTY and 9,505 had never been
//! checked. Nothing anywhere went red. The count was wrong by an order of magnitude for months
//! and the only way to notice was for a human to sit down and compare two columns by hand.
//!
//! A second, independent index of the same chain is the cheapest thing that could have caught
//! it: they reported ~5,600 active UTXOs across their covenant corpus at the same moment. No
//! reconciliation is needed to see that 25,840 does not belong in that neighbourhood.
//!
//! # The rules this module obeys, without exception
//!
//! * **Never presented as our own state.** Every field that leaves here is labelled with its
//!   source, and none of it is written to our tables. The task holds a database handle to READ our
//!   own funded count and for nothing else; it issues no INSERT, UPDATE or DELETE, and
//!   `no_third_party_number_can_reach_our_tables` in the tests below asserts that against the
//!   module's own source text rather than against this paragraph.
//! * **Never load-bearing for money.** Attestations, payment verification, tier upgrades,
//!   deploys and spends do not read this module. It is a display and observability aid, and the
//!   moment it becomes an input to a value decision it must be deleted instead.
//! * **Fail closed and loud.** Unreachable means `available: false` and a verdict of
//!   `unavailable`. It never means agreement, and a stale cached snapshot is served with its own
//!   age so nobody can read yesterday's agreement as today's.
//! * **Never on the request path.** Handlers read a cached snapshot; only the background task
//!   makes the HTTP call. A third-party outage cannot slow down or fail our own API.
//!
//! The endpoint is documented as flaky by its own operators' behaviour: several of its routes
//! intermittently answer 502/503, and `/covenants` without pagination parameters answers 502
//! every time. Unavailability is the normal case here, not the exception.

use std::sync::RwLock;
use std::time::Duration;

use tracing::{debug, info};

/// Where the third-party numbers come from. Printed with every figure this module produces.
pub const SOURCE_LABEL: &str = "indexer.kaspa.com (public third-party covenant index)";

/// Default base URL. Overridable ONLY so the tests and the ops selftest can point at a fixture;
/// production never sets it.
const DEFAULT_BASE: &str = "https://indexer.kaspa.com";

/// How often the background task refreshes. Tightened from 900s on 2026-08-12 (owner
/// directive): the explorer's "Total Kaspa covenants" headline is now read from this snapshot,
/// so the figure is a display surface, not only an observability aid, and it must not sit a
/// quarter hour stale. Still bounded and polite to a third party that owes us nothing: one
/// /health GET per tick, retries capped by MAX_ATTEMPTS, and the tests below assert a fully
/// failing tick cannot outlast the interval.
const REFRESH: Duration = Duration::from_secs(180);

/// Per-request timeout. Short enough that a hung endpoint costs one tick, not a task.
const HTTP_TIMEOUT: Duration = Duration::from_secs(20);

/// How many times one tick asks before giving up and recording UNKNOWN.
///
/// Measured against the live host on 2026-08-06: `/health` and `/covenants?limit=1` both answered
/// 200, while `/covenants` with no parameters answered 502 on every attempt. Their 502s come and
/// go, so a single miss is not evidence of anything and must not be published as an outage; four
/// misses spread over ~14 seconds is. Bounded on purpose - a tick that retried forever would still
/// be running when the next one started.
pub const MAX_ATTEMPTS: u32 = 4;

/// Base delay for the exponential backoff between attempts within one tick.
pub const BACKOFF_BASE: Duration = Duration::from_secs(2);

/// How long to wait before attempt number `attempt` (1-based). Attempt 1 waits not at all; after
/// that it doubles: 2s, 4s, 8s. Pure so the schedule is asserted rather than assumed, and capped
/// well inside one REFRESH interval so a tick can never overrun into the next.
///
/// Backoff is politeness AND correctness here: hammering a third party that owes us nothing is how
/// a cross-check gets itself blocked, and a blocked cross-check reports UNKNOWN forever.
pub fn backoff_delay(attempt: u32) -> Duration {
    if attempt <= 1 {
        return Duration::ZERO;
    }
    let shift = (attempt - 2).min(16);
    BACKOFF_BASE * 2u32.pow(shift)
}

/// Total time one tick can spend retrying. Asserted in the tests against REFRESH.
pub fn max_tick_backoff() -> Duration {
    (1..=MAX_ATTEMPTS).map(backoff_delay).sum()
}

/// A snapshot of the third party's own reported totals. Their numbers, their names, no
/// reinterpretation: `active_utxos` is what they call activeUtxos, and it counts UTXOs, not
/// covenants. See `compare` for why that distinction is what sets the threshold.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
pub struct ExternalSnapshot {
    pub covenants: i64,
    pub active_utxos: i64,
    /// How far behind the chain their scanner says it is. A large lag means their side of the
    /// comparison is stale, and a comparison against a stale reference proves nothing.
    pub cursor_lag_blocks: i64,
}

/// Parse their /health document.
///
/// Strict on the two fields the comparison depends on: a body that does not carry `activeUtxos`
/// and `covenants` as numbers is an ERROR, never a zero. Reading a missing field as 0 would turn
/// their outage into "they see no funded covenants", which is the exact shape of lie this module
/// exists to prevent.
pub fn parse_health(body: &str) -> Result<ExternalSnapshot, String> {
    let v: serde_json::Value = serde_json::from_str(body).map_err(|e| format!("not JSON: {e}"))?;
    // `ok: false` is them telling us not to trust the numbers. Believe them.
    if v.get("ok").and_then(|o| o.as_bool()) == Some(false) {
        return Err("upstream reported ok=false".to_string());
    }
    let num = |k: &str| -> Result<i64, String> {
        v.get(k)
            .and_then(|x| x.as_i64())
            .ok_or_else(|| format!("missing or non-numeric field {k}"))
    };
    Ok(ExternalSnapshot {
        covenants: num("covenants")?,
        active_utxos: num("activeUtxos")?,
        cursor_lag_blocks: v
            .get("scanner")
            .and_then(|s| s.get("dbCursorLagBlocks"))
            .and_then(|x| x.as_i64())
            .unwrap_or(-1),
    })
}

/// The lower bound of the plausible band for `our_funded / their_active_utxos`.
///
/// We index a SUBSET of their corpus (42,020 rows against their 81,154 on 2026-08-06, about
/// 52%), and their activeUtxos counts UTXOs rather than covenants, so our funded covenant count
/// is expected to sit BELOW theirs. The honest observed ratio right after the fix is 2,032/5,665
/// = 0.36. The floor is set well under that: a collapse to below a tenth of their figure means
/// our verification has broken, not that the chain moved.
pub const MIN_RATIO: f64 = 0.10;

/// The upper bound of the plausible band.
///
/// This is the side that catches the bug. Our funded count cannot legitimately exceed the active
/// UTXO count of a strictly LARGER index by much: every funded covenant of ours is one of their
/// covenants, and each holds at least one active UTXO. A ratio above 1.0 is already suspicious;
/// 2.0 leaves room for genuine classification differences (they mark ~69,000 of their corpus
/// unmatched) without leaving room for the defect. The pre-fix figure was 25,840/5,665 = 4.56,
/// which this band rejects by a factor of more than two.
pub const MAX_RATIO: f64 = 2.00;

/// The verdict of one comparison. There is no variant that means "probably fine".
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(tag = "verdict", rename_all = "snake_case")]
pub enum CrossCheck {
    /// We could not reach them, or could not read what they said. NOT agreement.
    Unavailable { reason: String },
    /// Their figures arrived and our funded count sits inside the plausible band.
    WithinBand { ratio: f64 },
    /// Their figures arrived and our funded count does not belong in that neighbourhood.
    Diverged { ratio: f64, detail: String },
}

impl CrossCheck {
    pub fn label(&self) -> &'static str {
        match self {
            CrossCheck::Unavailable { .. } => "unavailable",
            CrossCheck::WithinBand { .. } => "within_band",
            CrossCheck::Diverged { .. } => "diverged",
        }
    }
}

/// Compare our verified funded count against their reported active UTXO count.
///
/// `theirs = None` is an outage and yields `Unavailable`. It can never yield `WithinBand`: an
/// outage that looked like agreement would be worse than having no cross-check at all, because
/// it would actively reassure.
pub fn compare(our_funded: i64, theirs: Option<ExternalSnapshot>) -> CrossCheck {
    let Some(t) = theirs else {
        return CrossCheck::Unavailable {
            reason: "no snapshot from the third-party index".to_string(),
        };
    };
    if t.active_utxos <= 0 {
        // Zero is not a usable denominator and, from an index of 81,000 covenants, is far more
        // likely to be their problem than the chain's. Refuse to grade rather than divide.
        return CrossCheck::Unavailable {
            reason: format!(
                "third-party index reported {} active UTXOs, which is not a usable reference",
                t.active_utxos
            ),
        };
    }
    let ratio = our_funded as f64 / t.active_utxos as f64;
    if ratio < MIN_RATIO {
        return CrossCheck::Diverged {
            ratio,
            detail: format!(
                "we report {} funded covenants against {} active UTXOs at the third-party index \
                 (ratio {:.3}, floor {:.2}). Our balance verification has probably stalled or \
                 regressed.",
                our_funded, t.active_utxos, ratio, MIN_RATIO
            ),
        };
    }
    if ratio > MAX_RATIO {
        return CrossCheck::Diverged {
            ratio,
            detail: format!(
                "we report {} funded covenants against {} active UTXOs at the third-party index \
                 (ratio {:.3}, ceiling {:.2}). We cannot legitimately see more funded covenants \
                 than a larger index sees active UTXOs.",
                our_funded, t.active_utxos, ratio, MAX_RATIO
            ),
        };
    }
    CrossCheck::WithinBand { ratio }
}

/// The last thing the background task learned, plus when. `snapshot: None` with a non-zero
/// `last_attempt_unix` is the honest record of a failed attempt.
#[derive(Debug, Clone)]
struct State {
    snapshot: Option<ExternalSnapshot>,
    last_attempt_unix: i64,
    last_success_unix: i64,
    last_error: Option<String>,
    our_funded: i64,
}

static STATE: RwLock<Option<State>> = RwLock::new(None);

fn now_unix() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// Is the cross-check switched on? Ships DARK, like the balance refresher: an operator turns it
/// on deliberately, because it is the first RUNTIME egress this backend makes to this host (the
/// archival import scripts are hand-run). See deploy/EGRESS.md.
pub fn enabled() -> bool {
    matches!(
        std::env::var("COVEX_EXTERNAL_CROSSCHECK").ok().as_deref(),
        Some("1") | Some("true") | Some("on")
    )
}

fn base_url() -> String {
    std::env::var("COVEX_EXTERNAL_CROSSCHECK_BASE").unwrap_or_else(|_| DEFAULT_BASE.to_string())
}

/// The `/status` (and `/external-crosscheck`) view of all this. Reads the cache only; it never
/// performs I/O, so no handler can be slowed down by a third party.
///
/// Every branch carries `source` and `third_party: true`. There is no shape of this object that
/// could be mistaken for something Covex verified.
pub fn status_json() -> serde_json::Value {
    use serde_json::json;
    if !enabled() {
        return json!({
            "enabled": false,
            "source": SOURCE_LABEL,
            "third_party": true,
            "verdict": "disabled",
            "note": "Set COVEX_EXTERNAL_CROSSCHECK=1 to compare our funded count against a \
                     public third-party index. Never an input to any money path.",
        });
    }
    let state = STATE.read().ok().and_then(|g| g.clone());
    let Some(state) = state else {
        return json!({
            "enabled": true,
            "source": SOURCE_LABEL,
            "third_party": true,
            "available": false,
            "verdict": "unavailable",
            "reason": "no cross-check has completed since startup",
        });
    };
    let check = compare(state.our_funded, state.snapshot);
    let age = if state.last_success_unix > 0 {
        now_unix() - state.last_success_unix
    } else {
        -1
    };
    json!({
        "enabled": true,
        "source": SOURCE_LABEL,
        "third_party": true,
        // NOT "verified by Covex". Said explicitly so no consumer has to infer it.
        "verified_by_covex": false,
        "available": state.snapshot.is_some(),
        "verdict": check.label(),
        "detail": match &check {
            CrossCheck::Diverged { detail, .. } => Some(detail.clone()),
            CrossCheck::Unavailable { reason } => Some(reason.clone()),
            CrossCheck::WithinBand { .. } => None,
        },
        "ratio": match &check {
            CrossCheck::WithinBand { ratio } | CrossCheck::Diverged { ratio, .. } => Some((ratio * 1000.0).round() / 1000.0),
            CrossCheck::Unavailable { .. } => None,
        },
        "band": { "min_ratio": MIN_RATIO, "max_ratio": MAX_RATIO },
        "our_funded_covenants": state.our_funded,
        "their_active_utxos": state.snapshot.map(|s| s.active_utxos),
        "their_covenants": state.snapshot.map(|s| s.covenants),
        "their_cursor_lag_blocks": state.snapshot.map(|s| s.cursor_lag_blocks),
        "last_attempt_unix": state.last_attempt_unix,
        "last_success_unix": state.last_success_unix,
        "seconds_since_success": age,
        "last_error": state.last_error,
        "usage": "Display and observability only. Covex attestations, payment verification and \
                  every spend path ignore this block entirely.",
    })
}

/// Shape one snapshot as the display block the explorer's "Total Kaspa covenants" row reads.
/// Pure so the labelling contract is asserted in tests: every field that leaves this module
/// carries its source, and this block can never be mistaken for a count Covex verified.
fn network_total_block(snap: ExternalSnapshot, seconds_since_success: i64) -> serde_json::Value {
    serde_json::json!({
        "covenants": snap.covenants,
        "active_utxos": snap.active_utxos,
        "source": SOURCE_LABEL,
        "third_party": true,
        "verified_by_covex": false,
        "seconds_since_success": seconds_since_success,
    })
}

/// The most recent successful snapshot's network-wide covenant total, for display surfaces
/// (the explorer hero card reads this through the /covenants stats block). Null when the
/// cross-check is off, has never succeeded, or the last tick failed - a failed tick drops the
/// snapshot on purpose, and this must surface as the honest unknown state, never as a stale
/// number and NEVER as our own indexed count standing in for theirs (a silent source swap is
/// the exact lie this module exists to prevent). Cache read only; no I/O on any request path.
pub fn network_total_json() -> serde_json::Value {
    if !enabled() {
        return serde_json::Value::Null;
    }
    let state = STATE.read().ok().and_then(|g| g.clone());
    let Some(state) = state else {
        return serde_json::Value::Null;
    };
    let Some(snap) = state.snapshot else {
        return serde_json::Value::Null;
    };
    let age = if state.last_success_unix > 0 {
        now_unix() - state.last_success_unix
    } else {
        -1
    };
    network_total_block(snap, age)
}

/// Fetch their /health once. Returns Err with a readable reason on any failure, including a
/// non-2xx status, which their endpoints return intermittently.
async fn fetch_health(client: &reqwest::Client, base: &str) -> Result<ExternalSnapshot, String> {
    let url = format!("{}/health", base.trim_end_matches('/'));
    let resp = client
        .get(&url)
        .timeout(HTTP_TIMEOUT)
        .send()
        .await
        .map_err(|e| format!("request failed: {e}"))?;
    let status = resp.status();
    if !status.is_success() {
        return Err(format!("HTTP {status}"));
    }
    let body = resp
        .text()
        .await
        .map_err(|e| format!("could not read body: {e}"))?;
    parse_health(&body)
}

/// Fetch their /health, retrying with exponential backoff. Returns the LAST error when every
/// attempt fails, and that error is recorded as UNKNOWN - never as a zero, never as agreement.
///
/// The host is intermittently 502, so one failed request says nothing. `MAX_ATTEMPTS` failures
/// spread across `max_tick_backoff()` is the point at which we stop guessing and publish "we could
/// not reach them", which is a legitimate answer and the only honest one available.
async fn fetch_health_retrying(
    client: &reqwest::Client,
    base: &str,
) -> Result<ExternalSnapshot, String> {
    let mut last = String::from("no attempt was made");
    for attempt in 1..=MAX_ATTEMPTS {
        let wait = backoff_delay(attempt);
        if !wait.is_zero() {
            tokio::time::sleep(wait).await;
        }
        match fetch_health(client, base).await {
            Ok(snap) => return Ok(snap),
            Err(e) => {
                debug!("External cross-check attempt {attempt}/{MAX_ATTEMPTS} failed: {e}");
                last = e;
            }
        }
    }
    Err(format!(
        "{MAX_ATTEMPTS} attempts failed, last: {last} (treated as UNKNOWN, never as zero)"
    ))
}

/// Spawn the periodic cross-check. No-op unless `COVEX_EXTERNAL_CROSSCHECK` is truthy.
///
/// Takes a database handle to READ our own funded count and nothing else. It performs no write,
/// and holding it read-only is the point: there is no route from a third-party number into our
/// tables.
pub fn spawn(db: crate::db::Db) -> Option<tokio::task::JoinHandle<()>> {
    if !enabled() {
        info!(
            "External cross-check: OFF (set COVEX_EXTERNAL_CROSSCHECK=1 to enable). \
             /status reports verdict=disabled."
        );
        return None;
    }
    let base = base_url();
    info!(
        "External cross-check: ON -- comparing our funded count against {} every {}s, \
         up to {} attempts per tick with {}s of total backoff. Their endpoints answer 502 \
         intermittently; an exhausted tick records UNKNOWN, never a zero. Third-party data is \
         labelled everywhere it surfaces and feeds no money path.",
        SOURCE_LABEL,
        REFRESH.as_secs(),
        MAX_ATTEMPTS,
        max_tick_backoff().as_secs()
    );
    let client = match reqwest::Client::builder().timeout(HTTP_TIMEOUT).build() {
        Ok(c) => c,
        Err(e) => {
            info!("External cross-check: could not build an HTTP client ({e}); staying off");
            return None;
        }
    };
    Some(tokio::spawn(async move {
        loop {
            let our_funded = crate::db::covenant_liveness_counts(&db, None)
                .await
                .map(|c| c.funded)
                .unwrap_or(-1);
            let attempt = now_unix();
            let result = fetch_health_retrying(&client, &base).await;
            {
                let mut guard = match STATE.write() {
                    Ok(g) => g,
                    Err(p) => p.into_inner(),
                };
                let prev_success = guard.as_ref().map(|s| s.last_success_unix).unwrap_or(0);
                *guard = Some(match &result {
                    Ok(snap) => State {
                        snapshot: Some(*snap),
                        last_attempt_unix: attempt,
                        last_success_unix: attempt,
                        last_error: None,
                        our_funded,
                    },
                    Err(e) => State {
                        // A failed attempt DROPS the cached snapshot rather than serving a stale
                        // one as current. Their outage must read as "unknown", never as a
                        // continuing agreement.
                        snapshot: None,
                        last_attempt_unix: attempt,
                        last_success_unix: prev_success,
                        last_error: Some(e.clone()),
                        our_funded,
                    },
                });
            }
            match &result {
                Ok(snap) => {
                    let verdict = compare(our_funded, Some(*snap));
                    match &verdict {
                        CrossCheck::Diverged { detail, .. } => {
                            // Loud on purpose: this line is what the ops watch reads out of the
                            // journal when the two indexes stop agreeing.
                            tracing::warn!("External cross-check DIVERGED: {detail}");
                        }
                        _ => debug!(
                            "External cross-check {}: ours={} theirs={} active UTXOs",
                            verdict.label(),
                            our_funded,
                            snap.active_utxos
                        ),
                    }
                }
                Err(e) => debug!("External cross-check unavailable: {e}"),
            }
            tokio::time::sleep(REFRESH).await;
        }
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A real body captured from the endpoint on 2026-08-06, trimmed to the fields we read.
    const REAL_HEALTH: &str = r#"{"actions":190862,"activeUtxos":5665,"covenants":81154,"ok":true,
        "scanner":{"cursorBlueScore":504319900,"dbCursorLagBlocks":0},"source":"postgres"}"#;

    #[test]
    fn parses_the_real_health_document() {
        let s = parse_health(REAL_HEALTH).expect("parse");
        assert_eq!(s.active_utxos, 5665);
        assert_eq!(s.covenants, 81154);
        assert_eq!(s.cursor_lag_blocks, 0);
    }

    #[test]
    fn a_missing_field_is_an_error_not_a_zero() {
        // The load-bearing parse rule: their outage must not read as "they see nothing funded".
        let err = parse_health(r#"{"ok":true,"covenants":81154}"#).unwrap_err();
        assert!(err.contains("activeUtxos"), "unexpected error: {err}");
    }

    #[test]
    fn upstream_saying_not_ok_is_an_error() {
        let err = parse_health(r#"{"ok":false,"activeUtxos":1,"covenants":1}"#).unwrap_err();
        assert!(err.contains("ok=false"), "unexpected error: {err}");
    }

    #[test]
    fn a_502_body_is_an_error() {
        let err = parse_health("<html><body>502 Bad Gateway</body></html>").unwrap_err();
        assert!(err.contains("not JSON"), "unexpected error: {err}");
    }

    #[test]
    fn an_outage_never_looks_like_agreement() {
        // THE rule. Whatever our own number is, no snapshot means no verdict.
        let v = compare(2032, None);
        assert_eq!(v.label(), "unavailable");
        assert!(!matches!(v, CrossCheck::WithinBand { .. }));
        // Even a wildly wrong number of ours cannot be graded without them.
        assert_eq!(compare(25_840, None).label(), "unavailable");
    }

    #[test]
    fn the_pre_fix_count_diverges() {
        // The measured production numbers on 2026-08-06: the old query said 25,840 while the
        // third-party index saw 5,665 active UTXOs. This is the check that would have caught it.
        let theirs = parse_health(REAL_HEALTH).unwrap();
        let v = compare(25_840, Some(theirs));
        assert_eq!(v.label(), "diverged", "got {v:?}");
    }

    #[test]
    fn the_corrected_count_is_within_the_band() {
        // The honest figure measured at the same moment: 2,032 verified funded.
        let theirs = parse_health(REAL_HEALTH).unwrap();
        assert_eq!(compare(2_032, Some(theirs)).label(), "within_band");
    }

    #[test]
    fn a_collapse_in_our_verification_also_diverges() {
        let theirs = parse_health(REAL_HEALTH).unwrap();
        // 400 / 5665 = 0.07, under the floor: our side has stopped verifying, and that is a
        // finding too, not just the overcount direction.
        assert_eq!(compare(400, Some(theirs)).label(), "diverged");
    }

    #[test]
    fn a_zero_reference_is_refused_rather_than_divided_by() {
        let theirs = ExternalSnapshot {
            covenants: 81154,
            active_utxos: 0,
            cursor_lag_blocks: 0,
        };
        assert_eq!(compare(2_032, Some(theirs)).label(), "unavailable");
    }

    // ── Retry and backoff ───────────────────────────────────────────────────────────────────
    //
    // The host is intermittently 502 (measured 2026-08-06: `/health` and `/covenants?limit=1`
    // answered 200, `/covenants` with no parameters answered 502 every time). One failed request
    // is not evidence of anything, so a tick asks several times before it publishes an answer -
    // and the answer it publishes when every attempt fails is UNKNOWN, never a number.

    #[test]
    fn the_first_attempt_does_not_wait_and_the_rest_double() {
        assert_eq!(backoff_delay(1), Duration::ZERO);
        assert_eq!(backoff_delay(2), Duration::from_secs(2));
        assert_eq!(backoff_delay(3), Duration::from_secs(4));
        assert_eq!(backoff_delay(4), Duration::from_secs(8));
    }

    #[test]
    fn the_backoff_is_monotonic_and_never_overflows() {
        // Nothing calls it beyond MAX_ATTEMPTS, but a shift that overflowed would panic in
        // production rather than in a test, so the cap is asserted at absurd inputs too.
        let mut prev = Duration::ZERO;
        for a in 1..=40u32 {
            let d = backoff_delay(a);
            assert!(d >= prev, "backoff went backwards at attempt {a}");
            prev = d;
        }
    }

    /// A tick must finish inside its own interval. If retrying could outlast REFRESH, ticks would
    /// pile up on a third party that is already struggling.
    #[test]
    fn one_tick_of_retries_cannot_outlast_the_refresh_interval() {
        let spent = max_tick_backoff() + HTTP_TIMEOUT * MAX_ATTEMPTS;
        assert!(
            spent < REFRESH,
            "a fully-failing tick could take {spent:?}, which does not fit in {REFRESH:?}"
        );
    }

    /// Retrying is only worth having if the give-up state is honest. Whatever number we hold,
    /// "we could not reach them" must produce a verdict of `unavailable` and NO ratio.
    #[test]
    fn exhausted_retries_produce_unknown_not_zero() {
        let v = compare(2_032, None);
        assert_eq!(v.label(), "unavailable");
        // The ratio field must be absent, not 0.0: a zero ratio would render as a divergence and
        // send someone chasing our own numbers over a third party's outage.
        match v {
            CrossCheck::Unavailable { .. } => {}
            other => panic!("an outage produced {other:?}"),
        }
        // And the same is true when THEY answer with a zero rather than not answering at all.
        let zeroed = ExternalSnapshot {
            covenants: 0,
            active_utxos: 0,
            cursor_lag_blocks: 0,
        };
        assert_eq!(compare(2_032, Some(zeroed)).label(), "unavailable");
    }

    // ── Display-only, asserted mechanically ─────────────────────────────────────────────────
    //
    // "No money path reads this" is the load-bearing safety claim of the whole module, and a
    // comment cannot enforce it. These two tests read the SHIPPING SOURCE TEXT at compile time,
    // so the claim is graded against the code rather than against the prose. A future edit that
    // wires a third-party number into a value decision fails the build.

    /// Every module that can move, price, credit or release value. If any of them ever mentions
    /// this module, a third-party endpoint has become able to change what we tell a customer about
    /// their funds - which is the one thing this module must never be able to do.
    const MONEY_PATH_SOURCES: &[(&str, &str)] = &[
        ("payment_verifier.rs", include_str!("payment_verifier.rs")),
        // signer.rs sat on this list until 2026-09-07, when the server-side signing route it
        // held was DELETED. A file that no longer exists cannot be scanned and no longer needs
        // to be: the money path it carried went with it.
        ("broadcast.rs", include_str!("broadcast.rs")),
        ("covenant_builder.rs", include_str!("covenant_builder.rs")),
        ("compiler.rs", include_str!("compiler.rs")),
        ("live.rs", include_str!("live.rs")),
        ("resolve.rs", include_str!("resolve.rs")),
        ("wrpc.rs", include_str!("wrpc.rs")),
        ("balance_refresher.rs", include_str!("balance_refresher.rs")),
        ("db.rs", include_str!("db.rs")),
    ];

    #[test]
    fn no_money_path_consults_the_third_party_index() {
        for (name, src) in MONEY_PATH_SOURCES {
            assert!(
                !src.contains("external_crosscheck"),
                "{name} references external_crosscheck: a third-party number must never be able \
                 to influence a payment, a spend, a tier, a balance we record, or anything else \
                 a customer is told about their funds"
            );
        }
    }

    /// The other direction: nothing this module learns may be written down. It reads our own
    /// funded count and publishes a comparison; it must never persist, and it must never decide
    /// liveness for a covenant.
    /// The shipping half of this file: everything above `#[cfg(test)]`, with comment lines
    /// dropped. Scanning the raw text would trip over the prose and over this test's own
    /// assertion strings, and a guard that fails on its own documentation gets deleted rather
    /// than obeyed.
    fn shipping_code() -> String {
        let src = include_str!("external_crosscheck.rs");
        let end = src
            .find("\n#[cfg(test)]")
            .expect("this file must contain a test module marker");
        src[..end]
            .lines()
            .filter(|l| !l.trim_start().starts_with("//"))
            .collect::<Vec<_>>()
            .join("\n")
    }

    #[test]
    fn no_third_party_number_can_reach_our_tables() {
        let src = shipping_code();
        // Assembled from fragments so the literals below are not themselves matches.
        let write_verbs = [
            concat!("INS", "ERT "),
            concat!("UPD", "ATE "),
            concat!("DEL", "ETE "),
            concat!("record_covenant", "_balance"),
        ];
        for verb in write_verbs {
            assert!(
                !src.contains(verb),
                "external_crosscheck.rs contains `{verb}`: this module is display-only and must \
                 never write anything a third party told it"
            );
        }
        // It may read our own count and nothing else from the database.
        assert!(
            src.contains("covenant_liveness_counts"),
            "the module should still read our own funded count"
        );
    }

    /// The verdict is advisory text and a label, and nothing more. It must not be able to name a
    /// covenant, an address or a transaction - a per-covenant claim sourced from a third party is
    /// exactly the shape that ends up on a customer's screen as though we had verified it.
    #[test]
    fn the_published_block_carries_only_aggregates() {
        let v = status_json();
        let body = v.to_string();
        assert!(
            !body.contains("kaspa:") && !body.contains("kaspatest:"),
            "the cross-check block named an address: {body}"
        );
        // And it always says whose numbers these are, in every branch.
        assert_eq!(v["source"], SOURCE_LABEL);
        assert_eq!(v["third_party"], true);
    }

    /// Their per-covenant `/covenants` records also carry an `activeUtxos` field, and it is NOT a
    /// corpus total - it is the UTXO count of one covenant. Nothing here may parse that route as
    /// a reference figure, or a one-row page would read as "the whole chain holds 1 active UTXO"
    /// and fire a divergence at every funded count we have. /health is the only numeric source.
    #[test]
    fn only_health_is_used_as_a_numeric_reference() {
        let src = shipping_code();
        let fetches: Vec<&str> = src
            .lines()
            .filter(|l| l.contains("format!(\"{}/"))
            .collect();
        assert_eq!(
            fetches.len(),
            1,
            "exactly one third-party route may be fetched, found: {fetches:?}"
        );
        assert!(
            fetches[0].contains("/health"),
            "the only fetched route must be /health, found: {}",
            fetches[0]
        );
    }

    /// The retry loop really does make `MAX_ATTEMPTS` attempts, and a total outage ends as an
    /// error that says so - never as a snapshot, never as a zero.
    ///
    /// `start_paused` auto-advances the tokio clock while the task is idle, so the 2s/4s/8s
    /// backoff costs nothing here; the destination is a closed loopback port, so each attempt
    /// fails immediately and for a real transport reason.
    #[tokio::test(start_paused = true)]
    async fn a_total_outage_exhausts_the_retries_and_reports_unknown() {
        let client = reqwest::Client::builder()
            .timeout(HTTP_TIMEOUT)
            .build()
            .expect("client");
        // An unparseable base fails inside reqwest before any socket or timer is involved, so it
        // costs exactly zero virtual time per attempt. That makes the clock a reliable attempt
        // counter: whatever time passed can only be the backoff between attempts. A closed TCP
        // port would not do - on Windows it burns the full HTTP timeout instead of refusing, and
        // the measurement would be platform-dependent rather than a statement about the loop.
        let started = tokio::time::Instant::now();
        let err = fetch_health_retrying(&client, "not-a-url")
            .await
            .expect_err("an unreachable base cannot produce a snapshot");

        let waited = started.elapsed();
        assert_eq!(
            waited,
            max_tick_backoff(),
            "the loop did not serve the full backoff schedule, so it did not make all \
             {MAX_ATTEMPTS} attempts"
        );
        assert!(
            waited > Duration::ZERO,
            "no time passed at all, so only one attempt was made"
        );
        assert!(
            err.contains(&format!("{MAX_ATTEMPTS} attempts failed")),
            "the give-up message must name how many times we asked: {err}"
        );
        // The whole point of the retry: what we publish afterwards is UNKNOWN.
        assert!(
            err.contains("never as zero"),
            "the give-up message must say an outage is not a zero: {err}"
        );
    }

    /// Hits the REAL third-party endpoint. `#[ignore]` so CI never depends on a host that owes us
    /// nothing and answers 502 at will; run it by hand with
    ///   cargo test --release external_crosscheck -- --ignored --nocapture
    /// when you want to confirm the document still has the shape `parse_health` reads. A failure
    /// here means their contract moved, not that our liveness is wrong.
    #[tokio::test]
    #[ignore = "network: hits the live third-party index"]
    async fn the_live_endpoint_still_answers_the_shape_we_parse() {
        let client = reqwest::Client::builder()
            .timeout(HTTP_TIMEOUT)
            .build()
            .expect("client");
        match fetch_health_retrying(&client, DEFAULT_BASE).await {
            Ok(snap) => {
                println!("LIVE third-party snapshot: {snap:?}");
                // Sanity, not a gate on their exact numbers: an index of tens of thousands of
                // covenants reporting zero active UTXOs would be their outage, and `compare`
                // already refuses to divide by it.
                assert!(snap.covenants > 0, "they reported no covenants at all");
                println!("compare(2032, live) = {:?}", compare(2_032, Some(snap)));
                println!(
                    "compare(25840, live) = {:?}  <- the pre-fix figure",
                    compare(25_840, Some(snap))
                );
            }
            Err(e) => {
                // Their flakiness is the normal case. Print it and pass: this test exists to
                // confirm the SHAPE when they answer, not to make our build depend on them.
                println!("LIVE third-party index unavailable after retries: {e}");
            }
        }
    }

    #[test]
    fn the_network_total_block_is_labelled_and_carries_their_number_unchanged() {
        let snap = parse_health(REAL_HEALTH).unwrap();
        let block = network_total_block(snap, 42);
        // Their number, byte for byte, with its source stapled on. No reinterpretation.
        assert_eq!(block["covenants"], 81154);
        assert_eq!(block["source"], SOURCE_LABEL);
        assert_eq!(block["third_party"], true);
        assert_eq!(block["verified_by_covex"], false);
        assert_eq!(block["seconds_since_success"], 42);
    }

    #[test]
    fn network_total_is_null_when_the_crosscheck_is_off() {
        // The test environment never sets COVEX_EXTERNAL_CROSSCHECK, so this is the shipping
        // disabled path: null, never a zero, never our own count dressed as theirs. The
        // explorer renders null as its honest unknown state.
        assert_eq!(network_total_json(), serde_json::Value::Null);
    }

    #[test]
    fn a_fast_refresh_still_cannot_pile_ticks_on_a_struggling_host() {
        // The 2026-08-12 tightening (900s -> 180s) is only safe because one fully failing
        // tick still fits inside the interval with room to spare. If REFRESH ever shrinks
        // below the worst-case tick, ticks overlap and the politeness contract breaks.
        assert!(
            REFRESH >= Duration::from_secs(120),
            "REFRESH shrank below the reviewed floor"
        );
        assert!(max_tick_backoff() + HTTP_TIMEOUT * MAX_ATTEMPTS < REFRESH);
    }

    #[test]
    fn the_status_block_always_names_its_source() {
        // Whether on or off, reachable or not, the block says whose numbers these are and that
        // Covex did not verify them.
        let v = status_json();
        assert_eq!(v["source"], SOURCE_LABEL);
        assert_eq!(v["third_party"], true);
        // With the feature off (the test environment default) it must not claim availability.
        assert_ne!(v["verdict"], "within_band");
    }
}
