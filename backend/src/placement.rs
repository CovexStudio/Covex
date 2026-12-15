//! Keep covenant placement in agreement with whether the creator's paid window is open.
//!
//! # What this task is, and firmly is not
//!
//! It runs one statement pair, periodically, that brings `covenants.tier_rank` into line with
//! whether each creator's tier is in force right now. That column is pure ordering metadata: it
//! decides where a covenant appears in a list and nothing else.
//!
//! **It signs nothing, it moves no funds, and it cannot.** It holds no key, it never speaks to
//! the node, and every statement it runs is an UPDATE of a sort weight. This distinction is not
//! decoration: the standing rule for this repository is that nothing scheduled ever signs a
//! mainnet transaction, and a scheduled job anywhere near the money path has to be obviously,
//! structurally incapable of it rather than merely trusted not to.
//!
//! # Why it has to exist at all
//!
//! `tier_rank` is written once, by the payment pipeline. No read-side window ever touched it, so
//! placement bought for thirty days was kept for good, while the pricing page told customers it
//! lapses. The tier a customer is SHOWN has always been computed at read time and has always
//! lapsed correctly; it was only the ordering that never caught up.
//!
//! # Safe to run twice in the same second
//!
//! [`db::reconcile_placement_with_paid_window`] excludes rows already holding the right value, so
//! a second pass matches nothing and reports zero. That means this task needs no lock, survives
//! two backends running at once, and can be triggered by hand during an incident without anyone
//! having to reason about what a concurrent run would do.

use crate::db;
use std::time::Duration;
use tracing::{error, info};

/// How often placement is reconciled.
///
/// The window ends at an exact second and the STRING a customer is served lapses at that second,
/// because that is computed at read time. Only the ordering waits for this tick, so the cost of a
/// longer interval is that a lapsed covenant keeps its position for up to that long. Fifteen
/// minutes keeps that lag short while leaving the statements, which are no-ops whenever nothing
/// has changed, running rarely enough to be invisible.
const INTERVAL: Duration = Duration::from_secs(900);

/// A short wait before the first pass so it does not compete with everything else a boot does.
const FIRST_PASS_DELAY: Duration = Duration::from_secs(30);

/// Read the kill switch. Absent means ON, which is the default this repository uses for a task
/// whose absence is itself a defect.
fn enabled() -> bool {
    !matches!(
        std::env::var("COVEX_PLACEMENT_RECONCILE_ENABLED")
            .unwrap_or_default()
            .to_ascii_lowercase()
            .as_str(),
        "false" | "0" | "off" | "no"
    )
}

/// Start the reconciler. Returns immediately; the work happens on the returned task.
pub fn spawn(pool: db::Db) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        if !enabled() {
            info!(
                "Placement reconciler: DISABLED by COVEX_PLACEMENT_RECONCILE_ENABLED. Covenant \
                 placement will not follow the paid window until it is re-enabled."
            );
            return;
        }
        info!(
            "Placement reconciler started: every {}s, covenant sort weight follows the paid window. \
             It signs nothing and moves no funds.",
            INTERVAL.as_secs()
        );
        tokio::time::sleep(FIRST_PASS_DELAY).await;
        loop {
            match db::reconcile_placement_with_paid_window(&pool).await {
                Ok(r) if r.is_noop() => {}
                Ok(r) => info!(
                    "Placement reconciler: {} demoted (window closed), {} restored (window open)",
                    r.demoted, r.restored
                ),
                // A failed pass is not fatal and is not silent. The next tick retries; the
                // statements are idempotent, so a half-applied pass cannot exist.
                Err(e) => error!("Placement reconciler: pass failed, retrying next tick: {e}"),
            }
            tokio::time::sleep(INTERVAL).await;
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The kill switch reads as ON when unset, and only the plainly-off spellings turn it off.
    /// A task whose absence is a defect must not be disabled by a typo in an env var.
    #[test]
    fn the_kill_switch_defaults_to_on_and_only_obvious_spellings_turn_it_off() {
        // SAFETY: single-threaded test, and the variable is read only by `enabled`.
        unsafe { std::env::remove_var("COVEX_PLACEMENT_RECONCILE_ENABLED") };
        assert!(enabled(), "absent means on");

        for off in ["false", "FALSE", "0", "off", "no", "No"] {
            unsafe { std::env::set_var("COVEX_PLACEMENT_RECONCILE_ENABLED", off) };
            assert!(!enabled(), "{off} must turn it off");
        }
        for on in ["true", "1", "yes", "", "banana"] {
            unsafe { std::env::set_var("COVEX_PLACEMENT_RECONCILE_ENABLED", on) };
            assert!(
                enabled(),
                "{on:?} is not a recognised off value, so it must stay ON rather than silently \
                 disabling placement"
            );
        }
        unsafe { std::env::remove_var("COVEX_PLACEMENT_RECONCILE_ENABLED") };
    }

    /// The interval is a real duration and the first pass is not immediate. Pinned because both
    /// numbers are load-bearing for how long a lapsed covenant keeps its position.
    #[test]
    fn the_schedule_is_a_short_lag_not_a_long_one() {
        assert!(INTERVAL.as_secs() > 0, "an interval of zero is a busy loop");
        assert!(
            INTERVAL.as_secs() <= 3600,
            "placement must not lag its window by more than an hour"
        );
        assert!(
            FIRST_PASS_DELAY < INTERVAL,
            "the first pass must not wait longer than the steady cadence"
        );
    }
}
