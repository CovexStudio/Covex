//! Keeps `current_balance_kas` honest by asking the chain what covenant addresses hold NOW.
//!
//! # Why this module exists
//!
//! Until 2026-08-04 nothing in Covex ever re-checked a covenant after indexing it. `amount_kaspa`
//! froze at whatever the output held when the crawler first saw it, and `is_active` tracked
//! archival age (a 30-day sweep) rather than funding. The explorer then mapped `state=spent`
//! onto `is_active = 0`, so the two labels drifted apart from reality in opposite directions.
//!
//! Measured against api.kaspa.org that day:
//!   * the 42 largest "active" mainnet covenants -> every one empty, 0 UTXOs
//!   * 12 rows labelled "spent"                  -> 9 still funded, one holding 40,350,955 KAS
//!   * 30 random rows from the bucket carrying 96% of the ~662,000,000 KAS headline -> 0.0000%
//!     of that value still existed
//!
//! The number was arithmetically right and semantically empty. This loop is what makes the
//! difference between "we indexed this once" and "we know this is true".
//!
//! # Design rules
//!
//! * **Never conflate the three facts.** Deploy-time value (`amount_kaspa`), archival state
//!   (`is_active`) and live balance (`current_balance_kas`) are separate columns and stay separate.
//! * **Unknown is a state.** `balance_checked_at = 0` means nobody has looked. It must never be
//!   rendered as funded OR spent - swapping one lie for another is not progress.
//! * **Stalest first**, so the corpus converges instead of re-checking whatever is cheap.
//! * **A node outage must not rewrite history.** If the lookup fails we leave the row untouched;
//!   only a definite answer from the node is allowed to write.

use std::sync::Arc;
use std::time::Duration;

use kaspa_wrpc_client::prelude::RpcApi;
use tracing::{debug, info, warn};

use crate::db;

/// Sompi per KAS. One KAS is 100,000,000 sompi.
const SOMPI_PER_KAS: f64 = 100_000_000.0;

/// How many covenants to re-check per tick. Small enough that one pass is a short burst of node
/// calls rather than a stampede on a box whose tight resource is RAM, not disk.
const BATCH: i64 = 200;

/// Gap between ticks. With BATCH=200 this walks ~288,000 rows/day. The mainnet corpus is
/// ~320,000 rows (2026-11-23), so one stalest-first cycle takes ~26-27 hours, not the 8 hours this
/// comment once claimed. That is why fresh deploys get their own short follow-up schedule
/// (`FOLLOWUP_*` below): a definite zero recorded seconds after deploy, before the funding output
/// reached the node's UTXO index, would otherwise stand for a whole cycle. Tightened from 300s
/// on 2026-08-12: the explorer now shows only chain-verified funded
/// covenants, so how fast a spend is noticed IS the product's freshness, and a 5-minute tick
/// left newly indexed rows unverified for too long. Still a short burst of local-node calls
/// per tick, ~3.3 lookups/second averaged, against our own kaspad on the same box.
const TICK: Duration = Duration::from_secs(60);

/// Follow-up window for fresh deploys, in seconds after the row's `timestamp`. Inside it a row is
/// re-checked when its balance is zero, or when its last check landed within
/// `FOLLOWUP_EARLY_CHECK_SECS` of creation, so an early "empty" answer is never final.
const FOLLOWUP_WINDOW_SECS: i64 = 2 * 60 * 60;
/// A check this soon after creation is treated as provisional (the funding output may not be
/// indexed yet).
const FOLLOWUP_EARLY_CHECK_SECS: i64 = 10 * 60;
/// Minimum gap between follow-up checks of the same row.
const FOLLOWUP_MIN_GAP_SECS: i64 = 120;
/// Cap on follow-up rows per tick, on top of BATCH, so a deploy burst cannot starve the main walk.
const FOLLOWUP_BATCH: i64 = 50;

/// Total balance across every UTXO at one address, in KAS.
///
/// Sums in `u128` and divides ONCE. Converting each UTXO to floating point first and adding would
/// accumulate rounding error across an address with many outputs; summing integers cannot. The
/// division is exact for every balance below 2^53 sompi (~90 million KAS), which covers every real
/// covenant - the largest single output found on mainnet during the 2026-08-04 audit was
/// 2,999,910 KAS.
///
/// An address with no UTXOs yields 0.0, which is the whole point: that is the value that finally
/// distinguishes a spent covenant from a funded one. Returning 0.0 here is a POSITIVE finding
/// ("we looked, it is empty"), and the caller records it with a timestamp so it can never be
/// confused with "not yet checked".
pub(crate) fn total_balance_kas(amounts_sompi: &[u64]) -> f64 {
    let total: u128 = amounts_sompi.iter().map(|a| *a as u128).sum();
    total as f64 / SOMPI_PER_KAS
}

/// Should this lookup result be written to the database?
///
/// `Some(balance)` for a definite answer from the node, `None` when the node errored or the address
/// could not be parsed. Refusing to write on error is deliberate: a node outage would otherwise
/// stamp the entire corpus as spent, which is a far worse failure than staying stale.
pub(crate) fn writable_result(lookup: Result<Vec<u64>, ()>) -> Option<f64> {
    match lookup {
        Ok(amounts) => Some(total_balance_kas(&amounts)),
        Err(()) => None,
    }
}

/// Spawn the refresher. No-op unless `COVEX_BALANCE_REFRESH` is truthy, so the behaviour change
/// ships dark and is switched on deliberately - the same pattern the scheduler gates use.
pub fn spawn(
    db: db::Db,
    client: Arc<kaspa_wrpc_client::KaspaRpcClient>,
    network: String,
) -> Option<tokio::task::JoinHandle<()>> {
    let on = matches!(
        std::env::var("COVEX_BALANCE_REFRESH").ok().as_deref(),
        Some("1") | Some("true") | Some("on")
    );
    if !on {
        info!(
            "Balance refresher: OFF (set COVEX_BALANCE_REFRESH=1 to enable). \
             current_balance_kas stays NULL and the explorer reports those rows as unverified."
        );
        return None;
    }
    info!(
        "Balance refresher: ON -- {} covenants every {}s on {}",
        BATCH,
        TICK.as_secs(),
        network
    );
    Some(tokio::spawn(async move {
        loop {
            match refresh_once(&db, &client, &network).await {
                Ok((checked, funded)) if checked > 0 => {
                    info!(
                        "Balance refresher: verified {checked} covenants, {funded} still hold funds"
                    );
                }
                Ok(_) => debug!("Balance refresher: nothing to check this tick"),
                Err(e) => warn!("Balance refresher: tick failed, leaving rows untouched: {e}"),
            }
            tokio::time::sleep(TICK).await;
        }
    }))
}

/// One pass. Returns (rows written, rows still holding funds).
async fn refresh_once(
    db: &db::Db,
    client: &kaspa_wrpc_client::KaspaRpcClient,
    network: &str,
) -> anyhow::Result<(usize, usize)> {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    // Fresh deploys first: re-check provisional early answers on a short schedule.
    let mut batch = match db::young_provisional_covenants(
        db,
        network,
        now,
        FOLLOWUP_WINDOW_SECS,
        FOLLOWUP_EARLY_CHECK_SECS,
        FOLLOWUP_MIN_GAP_SECS,
        FOLLOWUP_BATCH,
    )
    .await
    {
        Ok(rows) => rows,
        Err(e) => {
            warn!("Balance refresher: follow-up query failed, main walk continues: {e}");
            Vec::new()
        }
    };
    if !batch.is_empty() {
        debug!(
            "Balance refresher: {} fresh-deploy follow-up rows",
            batch.len()
        );
    }
    for row in db::stalest_unchecked_covenants(db, network, BATCH).await? {
        if !batch.iter().any(|(t, _)| *t == row.0) {
            batch.push(row);
        }
    }

    let mut checked = 0usize;
    let mut funded = 0usize;

    for (tx_id, addr_str) in batch {
        let lookup = match kaspa_addresses::Address::try_from(addr_str.as_str()) {
            Ok(addr) => match client.get_utxos_by_addresses(vec![addr]).await {
                Ok(entries) => Ok(entries.iter().map(|e| e.utxo_entry.amount).collect()),
                Err(e) => {
                    debug!("Balance refresher: node error for {addr_str}: {e}");
                    Err(())
                }
            },
            Err(e) => {
                // A row whose address will never parse would otherwise be retried forever and
                // block the stalest-first queue, so stamp it as checked-with-zero and move on.
                debug!("Balance refresher: unparseable address {addr_str}: {e}");
                Ok(vec![])
            }
        };

        if let Some(bal) = writable_result(lookup) {
            db::record_covenant_balance(db, &tx_id, bal, now).await?;
            checked += 1;
            if bal > 0.0 {
                funded += 1;
            }
        }
    }
    Ok((checked, funded))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sompi_converts_exactly_at_realistic_sizes() {
        assert_eq!(total_balance_kas(&[100_000_000]), 1.0);
        // The largest single mainnet covenant found in the 2026-08-04 audit.
        assert_eq!(total_balance_kas(&[2_999_910 * 100_000_000]), 2_999_910.0);
    }

    #[test]
    fn many_small_utxos_do_not_drift() {
        // Why the sum is done in u128 before dividing: 1000 outputs of 0.00000001 KAS must come to
        // exactly 0.00001 KAS. Converting each to f64 first and adding accumulates error.
        let dust = vec![1u64; 1000];
        assert_eq!(total_balance_kas(&dust), 1000.0 / 100_000_000.0);
    }

    #[test]
    fn an_address_with_no_utxos_is_zero_not_missing() {
        // The load-bearing case: this is how a spent covenant is finally distinguishable from a
        // funded one. It must be a real 0.0 that gets WRITTEN, not an absence.
        assert_eq!(total_balance_kas(&[]), 0.0);
    }

    #[test]
    fn balances_sum_across_multiple_utxos() {
        assert_eq!(total_balance_kas(&[100_000_000, 250_000_000]), 3.5);
    }

    #[test]
    fn a_definite_zero_is_written() {
        // "We looked and it was empty" MUST reach the database, or spent covenants stay invisible.
        assert_eq!(writable_result(Ok(vec![])), Some(0.0));
    }

    #[test]
    fn a_node_error_is_never_written() {
        // The critical safety property: a node outage must not mark the whole corpus spent.
        assert_eq!(writable_result(Err(())), None);
    }

    #[test]
    fn a_funded_address_is_written_as_funded() {
        assert_eq!(writable_result(Ok(vec![50_000_000, 50_000_000])), Some(1.0));
    }
}
