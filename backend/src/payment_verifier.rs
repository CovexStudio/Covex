use crate::db;
use crate::payer_resolver;
use crate::pricing::CreditTable;
use kaspa_rpc_core::api::rpc::RpcApi;
use kaspa_wrpc_client::KaspaRpcClient;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Instant;
use tracing::{debug, error, info, warn};

/// How often the verifier looks for new treasury payments, and the grid every retry lands on.
///
/// FOUR SECONDS is the number the payer actually feels; the reasoning is written out at the
/// interval itself. It is public and named here because the payer-attribution retry curve is
/// expressed in it: a throttle compared against a bare elapsed time quantizes UP to the next
/// tick, so this and `payer_resolver::RESOLVE_RETRY_BASE` are not independent numbers. Change
/// one without the other and the advertised retry curve stops being the curve the loop runs
/// (payment_verifier's own tests simulate the grid and will say so).
pub const TICK: std::time::Duration = std::time::Duration::from_secs(4);

/// Minimum confirmations (DAA depth of the funding UTXO under the virtual DAA score) before a
/// treasury payment is treated as final and a tier upgrade is applied. Below this, the payment is
/// pending and MUST NOT upgrade the account. Single source of truth for the gate and its tests.
pub const MIN_CONFIRMATIONS: u64 = 6;

/// Confirmation depth of a funding UTXO: how far the current virtual DAA score is above the block
/// that included the UTXO. Saturates at 0 (a UTXO from a block at/after the current virtual score,
/// e.g. a transient reorg/race, is treated as 0 confirmations, never a negative or wrapped value).
#[inline]
pub fn confirmations_for(current_daa: u64, block_daa: u64) -> u64 {
    current_daa.saturating_sub(block_daa)
}

/// FAIL-CLOSED finality gate: returns true ONLY when the payment has at least [`MIN_CONFIRMATIONS`]
/// confirmations. The tier upgrade (which grants paid features) is applied only when this is true.
#[inline]
pub fn is_payment_final(confirmations: u64) -> bool {
    confirmations >= MIN_CONFIRMATIONS
}

/// Decide whether a treasury UTXO of `amount_sompi` paid by `from_address`, observed at
/// `confirmations` depth, authorizes a tier upgrade, and to which tier.
///
/// This is the pure verification core the background loop runs, factored out so every reject path
/// is unit-testable and provably FAIL-CLOSED. A payment authorizes an upgrade ONLY when ALL hold:
///   * the amount maps to a real tier (`tier_from_amount` is `Some`) -- an UNDERPAY below the
///     smallest tier threshold maps to no tier and is REJECTED;
///   * the payment has reached finality (`is_payment_final`) -- BELOW the confirmation threshold is
///     REJECTED (pending);
///   * the payer address is non-empty -- a missing/unknown sender is REJECTED (the loop also binds
///     the upgrade to `from_address == creator_addr`, so a WRONG address never upgrades a covenant
///     it did not create);
///   * the payer is not the treasury itself (`treasury_address`) -- a treasury self-spend, or a
///     payer misattributed AS the treasury, is REJECTED. This axis is the 2026-08-17 incident pin:
///     the loop once read the UTXO's owning address as the payer, and every sale on mainnet
///     upgraded the treasury's own account while the paying customer stayed FREE.
///
/// Returns `Some(tier)` only on the fully-authorized path; `None` on every reject path.
/// WHY a payment did not authorize an upgrade.
///
/// A bare `None` is enough to be safe and is not enough to be TESTED. A fail-closed case that
/// only asserts "nothing was credited" passes just as happily when the payment was refused for
/// the wrong reason, and a refusal that moves from one axis to another is exactly the kind of
/// drift that leaves a gate looking green while it stops guarding what it was written for.
/// Each variant names one axis, and the tests assert the axis rather than the outcome.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TierRejection {
    /// The payer address is empty: nothing can be attributed or bound to it.
    UnknownPayer,
    /// The payer IS the treasury. Never a sale, whatever put a tier-sized UTXO back on it,
    /// and the shape of the 2026-08-17 misattribution.
    TreasuryCreditingItself,
    /// The amount is below the smallest tier threshold, so it maps to no tier.
    BelowTheSmallestTier,
    /// Not yet at the confirmation threshold. Pending, not refused forever.
    NotYetFinal,
}

impl TierRejection {
    /// A stable label for logs and test assertions.
    pub fn as_str(self) -> &'static str {
        match self {
            TierRejection::UnknownPayer => "unknown payer",
            TierRejection::TreasuryCreditingItself => "the treasury crediting itself",
            TierRejection::BelowTheSmallestTier => "below the smallest tier",
            TierRejection::NotYetFinal => "not yet final",
        }
    }
}

/// THE decision: does this payment authorize a tier upgrade, and if not, which axis refused.
///
/// The order of the checks below is the order the function has always applied them in, and it
/// is load-bearing for the reason reported when more than one axis would refuse: an empty payer
/// is reported as an unknown payer even if the amount is also short. This replaced a function
/// that returned the tier or nothing; the checks and their order are unchanged, and the cases
/// that pinned that function still run, against an alias, for exactly that reason.
///
/// `table` is what the amount is graded against, read ONCE at the top of a verifier tick
/// (`credit_table`): in KAS mode the pricing file, in EUR mode the lowest figure quoted per
/// tier inside the quote window. It is passed in rather than read here so that every payment
/// of one tick is graded against the same figures, and so a test can hand in any table.
pub fn classify_tier_upgrade(
    table: &CreditTable,
    amount_sompi: u64,
    confirmations: u64,
    from_address: &str,
    treasury_address: &str,
) -> Result<&'static str, TierRejection> {
    // Reject an unknown/empty payer: we can never attribute or bind such a payment.
    if from_address.is_empty() {
        return Err(TierRejection::UnknownPayer);
    }
    // Reject the treasury crediting ITSELF: an upgrade for the treasury's own account is
    // never a sale, whatever put a tier-sized UTXO back on it.
    if from_address == treasury_address {
        return Err(TierRejection::TreasuryCreditingItself);
    }
    // Reject underpay: an amount below the smallest tier threshold maps to no tier.
    let Some(tier) = table.tier_for_amount(amount_sompi) else {
        return Err(TierRejection::BelowTheSmallestTier);
    };
    // Reject pending: below the confirmation threshold the payment is not yet final.
    if !is_payment_final(confirmations) {
        return Err(TierRejection::NotYetFinal);
    }
    Ok(tier)
}

/// Same fail-closed upgrade check as `classify_tier_upgrade`, but for a payment that matched an
/// immutable `app.tier_tags` order: honors the order's recorded tier (e.g. an old 100 KAS PRO
/// tag after Builder moved to 100 KAS) while enforcing the exact same payer, treasury, and
/// confirmation checks.
pub fn classify_tagged_tier_upgrade(
    order_tier: &str,
    confirmations: u64,
    from_address: &str,
    treasury_address: &str,
) -> Result<&'static str, TierRejection> {
    if from_address.is_empty() {
        return Err(TierRejection::UnknownPayer);
    }
    if from_address == treasury_address {
        return Err(TierRejection::TreasuryCreditingItself);
    }
    let canon = match order_tier {
        "BUILDER" => "BUILDER",
        "PRO" => "PRO",
        "MAX" => "MAX",
        _ => return Err(TierRejection::BelowTheSmallestTier),
    };
    if !is_payment_final(confirmations) {
        return Err(TierRejection::NotYetFinal);
    }
    Ok(canon)
}

fn now_unix() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::SystemTime::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// The figures this tick grades payments against. See `pricing::CreditTable`.
pub async fn credit_table(db: &db::Db) -> CreditTable {
    credit_table_for(&crate::pricing::current(), db, now_unix()).await
}

/// [`credit_table`] for an explicit pricing table at an explicit instant, so the EUR path is
/// testable against a seeded database while the suite itself runs on the KAS fixture.
///
/// KAS mode: the file, unchanged from before quotes existed. EUR mode (and no file at all): the
/// LOWEST sompi quoted for each tier by a row still valid at `now`, read from `tier_quotes`. A
/// tier never quoted in the window credits nothing, and a database that cannot be read credits
/// nothing this tick: FAIL CLOSED, and the payment stays pending for the next tick, because
/// `credit_observed_payment` records it as refused only after the row is written and the loop
/// retries every unconfirmed payment on every tick.
pub async fn credit_table_for(
    file: &crate::pricing::Pricing,
    db: &db::Db,
    now: i64,
) -> CreditTable {
    match file.currency() {
        crate::pricing::Currency::Kas => {
            CreditTable::from_quoted(&crate::pricing::quote_for(file, None, now))
        }
        crate::pricing::Currency::Eur => match db::min_quoted_sompi_valid_at(db, now).await {
            Ok(mins) => CreditTable::from_minimums(mins),
            Err(e) => {
                warn!(
                    "Payment Verifier: could not read the tier quotes ({e}); crediting nothing \
                     this tick"
                );
                CreditTable::nothing()
            }
        },
    }
}

/// What the crediting step did with one observed treasury payment.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CreditOutcome {
    /// The payment was recorded AND the payer's account was upgraded, in one transaction.
    Credited,
    /// This payment was already settled. Nothing was written, and nothing needed to be: a
    /// treasury UTXO is never swept, so the loop observes every payment ever made on every
    /// tick, forever, and a second delivery must never buy a second period.
    AlreadySettled,
    /// The payment was recorded and refused, on this axis. Nothing was credited.
    Refused(TierRejection),
    /// The payment record could not be written, so nothing was attempted. The next tick
    /// retries: no state anywhere says this payment was handled.
    NotRecorded,
    /// The transaction failed and rolled back. The payment is still pending, the account is
    /// untouched, and the next tick retries the whole pipeline cleanly.
    UpgradeFailed,
}

/// RECORD a treasury payment, then credit it if and only if it authorizes an upgrade.
///
/// This is the step the verifier loop runs once per observed payment, lifted out of the loop
/// so it can be DRIVEN. The loop around it is an infinite `loop` over a live node client, and
/// nothing can call that from a test; a suite that re-stated this sequence inside itself would
/// prove only that the test agrees with the test. Every fail-closed case in the accounts phase
/// 2 suite calls THIS function, and asserts against the database afterwards.
///
/// FAIL CLOSED, and the ordering is the guarantee: the payment row is written FIRST and the
/// upgrade is decided SECOND, so a refused payment is still on record and still refused. The
/// decision itself is [`classify_tier_upgrade`], which is the only place any of it is decided.
#[allow(clippy::too_many_arguments)]
#[cfg(test)]
pub async fn credit_observed_payment(
    db: &db::Db,
    table: &CreditTable,
    tx_id: &str,
    from_address: &str,
    treasury_address: &str,
    amount_sompi: u64,
    confirmations: u64,
    tier: &str,
    covenant_id: Option<&str>,
    covenant_upgrade: Option<(&str, &str, &str)>,
    network: &str,
    outpoint_index: i32,
) -> CreditOutcome {
    credit_observed_payment_with_order(
        db,
        table,
        tx_id,
        from_address,
        treasury_address,
        amount_sompi,
        confirmations,
        tier,
        None,
        covenant_id,
        covenant_upgrade,
        network,
        outpoint_index,
    )
    .await
}

/// Credit a verified payment, optionally honoring a matched `app.tier_tags` order tier
/// (so old tagged orders at prior prices still credit their recorded tier).
#[allow(clippy::too_many_arguments)]
pub async fn credit_observed_payment_with_order(
    db: &db::Db,
    table: &CreditTable,
    tx_id: &str,
    from_address: &str,
    treasury_address: &str,
    amount_sompi: u64,
    confirmations: u64,
    tier: &str,
    tagged_order_tier: Option<&str>,
    covenant_id: Option<&str>,
    covenant_upgrade: Option<(&str, &str, &str)>,
    network: &str,
    outpoint_index: i32,
) -> CreditOutcome {
    // IDEMPOTENCE LIVES HERE, not only in the caller. The loop has its own settled cache and
    // its own confirmed check, and both are performance work: they stop this function being
    // called at all for a payment already handled. This check is the CORRECTNESS half, and it
    // belongs to the function that does the crediting, because a credit that is only safe when
    // its caller remembers to guard it is not fail closed, it is lucky.
    if db::is_payment_confirmed(db, tx_id).await {
        return CreditOutcome::AlreadySettled;
    }

    if amount_sompi > i64::MAX as u64 || confirmations > i64::MAX as u64 {
        return CreditOutcome::NotRecorded;
    }
    let chain_fact_id = crate::ledger::record_chain_fact(
        db,
        tx_id,
        outpoint_index,
        amount_sompi as i64,
        Some(treasury_address),
        "accepted",
        None,
    )
    .await
    .ok();

    if let Err(e) = db::insert_payment(
        db,
        tx_id,
        from_address,
        treasury_address,
        amount_sompi,
        tier,
        covenant_id,
        network,
    )
    .await
    {
        warn!(
            "Payment Verifier: insert_payment failed for {}: {}",
            tx_id, e
        );
        return CreditOutcome::NotRecorded;
    }

    // The upgrade authorization runs through the single fail-closed core (amount maps to a
    // tier, payment is final, payer is a real address and not the treasury); `tier` here
    // already equals the amount-derived tier, from the same table.
    let auth = match tagged_order_tier {
        Some(order_tier) => {
            classify_tagged_tier_upgrade(order_tier, confirmations, from_address, treasury_address)
        }
        None => classify_tier_upgrade(
            table,
            amount_sompi,
            confirmations,
            from_address,
            treasury_address,
        ),
    };
    if let Err(why) = auth {
        info!(
            "Payment Verifier: payment {} recorded and NOT credited ({})",
            &tx_id[..16.min(tx_id.len())],
            why.as_str()
        );
        return CreditOutcome::Refused(why);
    }

    if auth.ok() != Some(tier) {
        return CreditOutcome::UpgradeFailed;
    }
    let effect =
        chain_fact_id.map(|id| (id, crate::ledger::tier_effect_key(tx_id, outpoint_index)));
    match db::confirm_payment_and_upgrade(
        db,
        tx_id,
        confirmations as i64,
        from_address,
        tier,
        network,
        treasury_address,
        amount_sompi as i64,
        covenant_upgrade,
        effect,
    )
    .await
    {
        Err(e) => {
            // Nothing committed: the next tick retries the whole pipeline cleanly
            // (is_payment_confirmed still reads false, and this tx was never settled).
            error!(
                "Payment Verifier: confirmed-payment pipeline failed for {}: {}",
                tx_id, e
            );
            CreditOutcome::UpgradeFailed
        }
        Ok(false) if db::is_payment_confirmed(db, tx_id).await => CreditOutcome::AlreadySettled,
        Ok(false) => CreditOutcome::UpgradeFailed,
        Ok(true) => {
            info!(
                "Payment Verifier: Upgraded {} to {} tier ({} KAS, {} confs)",
                &from_address[..16.min(from_address.len())],
                tier,
                amount_sompi as f64 / 100_000_000.0,
                confirmations
            );
            // Best-effort activity log, OUTSIDE the transaction by design: the upgrade already
            // committed, and record_event_once ignores write errors internally, so a momentary
            // pool exhaustion just skips the event row instead of failing the verifier task.
            db::record_event_once(
                db,
                "tier_upgraded",
                tx_id,
                network,
                amount_sompi as f64 / 100_000_000.0,
                tier,
            )
            .await;
            CreditOutcome::Credited
        }
    }
}

/// Payment Verifier v3 -- Monitors treasury UTXOs on OUR node, attributes each funding tx
/// to its true payer through `payer_resolver` (the UTXO itself cannot name the sender; its
/// `address` field is the treasury, which is the 2026-08-17 misattribution incident),
/// matches payments to covenants by payer == creator_addr, upgrades the payer's account,
/// and triggers enhanced UI regeneration.
pub async fn run_payment_verifier(
    client: Arc<KaspaRpcClient>,
    db: db::Db,
    treasury_address: String,
    network: String,
) {
    info!(
        "Payment Verifier v3 started -- monitoring treasury: {} (network={}, payer attribution via {})",
        treasury_address,
        network,
        payer_resolver::SOURCE_LABEL
    );

    let http = payer_resolver::client();
    let resolver_base = payer_resolver::base_url();
    // Successful attributions, kept only until the payment confirms (then pruned): a
    // below-finality payment must not sit out a backoff waiting to be re-asked, and a
    // confirmed one must never be asked about again (treasury UTXOs are never swept).
    let mut attributed: HashMap<String, String> = HashMap::new();
    // tx_id -> the payload the index reported with the payer.
    let mut tx_payloads: HashMap<String, Option<String>> = HashMap::new();
    // Failed attribution attempts: when the last one was, and how many there have been, so the
    // wait before the next can escalate (payer_resolver::resolve_backoff). A brand new payment
    // whose funding tx the public index has not served yet is the COMMON first failure and is
    // retried in seconds; a genuine index outage doubles its way to one attempt a minute, which
    // is the throttle the flat constant used to provide from the first miss onward.
    let mut resolve_failed: HashMap<String, (Instant, u32)> = HashMap::new();

    // Payments already settled, cached in memory. `confirmed` is TERMINAL - db.rs writes it in
    // exactly one place and nothing anywhere resets it - so a hit here can never be stale in the
    // unsafe direction, and a miss simply asks the database as before. Without it the loop ran
    // one indexed SELECT per tier-sized treasury UTXO per tick, and treasury UTXOs are never
    // swept, so that scan is every sale ever made: a cost that grows for the lifetime of the
    // business and that the faster tick would otherwise have multiplied. With it the tick costs
    // O(new UTXOs), which is what makes "each tick is two node calls" true rather than aspirational.
    let mut settled: HashSet<String> = HashSet::new();

    // HOW LONG A PAYER WAITS IS ALMOST ENTIRELY THIS NUMBER, not the chain.
    // The finality gate is MIN_CONFIRMATIONS = 6, and those are DAA-score depth: Kaspa's
    // virtual DAA score advances about ten per second, so six of them cost roughly SIX
    // HUNDRED MILLISECONDS. At a 15 second tick a payer could therefore sit on
    // "awaiting on-chain confirmation" for up to fifteen seconds after their payment was
    // already final, watching a spinner for a sleep of our own making.
    //
    // Four seconds keeps the sweep cheap and makes the wait feel like the chain rather than
    // like a cron job. Each tick costs exactly two node calls (get_block_dag_info and
    // get_utxos_by_addresses) against a node on this box, and failed ATTRIBUTIONS are
    // throttled separately (see the backoff below), which is why a faster tick does not turn
    // an index outage into a hammer.
    //
    // WHAT DID NOT CHANGE: the finality gate. MIN_CONFIRMATIONS stays at 6 and
    // is_payment_final is untouched. This makes the credit arrive sooner AFTER it is final;
    // it never credits anything earlier than it should.
    //
    // The period lives in the module-level TICK constant rather than here, because the
    // attribution retry below is expressed in it: a throttle compared against a bare elapsed
    // time quantizes UP to the next tick, so the tick period and RESOLVE_RETRY_BASE are not
    // independent numbers and must not be edited apart.
    let mut interval = tokio::time::interval(TICK);
    // A slow tick must shift the schedule, not queue catch-up ticks. The default (Burst) fires
    // every missed deadline back to back, so one 20s index hang would be followed by five
    // immediate full iterations; at the old 15s tick that overrun was barely one period.
    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);

    loop {
        interval.tick().await;

        if !client.is_connected() {
            warn!("Payment Verifier: wRPC client disconnected");
            continue;
        }

        let current_daa = match client.get_block_dag_info().await {
            Ok(resp) => resp.virtual_daa_score,
            Err(e) => {
                warn!("Payment Verifier: get_block_dag_info failed: {}", e);
                continue;
            }
        };

        let addr = match kaspa_addresses::Address::try_from(treasury_address.as_str()) {
            Ok(a) => a,
            Err(e) => {
                error!("Payment Verifier: invalid treasury address: {}", e);
                continue;
            }
        };

        // ONE table per tick. In KAS mode it is the pricing file; in EUR mode it is the lowest
        // figure quoted per tier inside the quote window, so every payment this tick sees is
        // graded against what the storefront actually showed, not the rate of this instant.
        let table = credit_table(&db).await;
        debug!(
            "Payment Verifier: this tick credits against {:?} sompi per tier",
            table.all()
        );

        match client.get_utxos_by_addresses(vec![addr]).await {
            Ok(entries) => {
                for entry in entries {
                    let tx_id = entry.outpoint.transaction_id.to_string();
                    let amount_sompi = entry.utxo_entry.amount;
                    let block_daa = entry.utxo_entry.block_daa_score;
                    let Ok(out_index) = i32::try_from(entry.outpoint.index) else {
                        continue;
                    };
                    if amount_sompi > i64::MAX as u64 || block_daa > i64::MAX as u64 {
                        continue;
                    }
                    // Every treasury output is a chain fact, including one that
                    // never becomes a tier. The fact stays if the credit below fails.
                    let _ = crate::ledger::record_chain_fact(
                        &db,
                        &tx_id,
                        out_index,
                        amount_sompi as i64,
                        Some(treasury_address.as_str()),
                        "accepted",
                        Some(block_daa as i64),
                    )
                    .await;

                    let Ok(tag_order) = crate::tier_intent::lookup_tag_order(
                        &db,
                        &network,
                        amount_sompi,
                        block_daa,
                    )
                    .await
                    else {
                        // A failed lookup is not evidence that the sender is the beneficiary.
                        continue;
                    };
                    let resolved_tier: Option<String> = match &tag_order {
                        Some(t) => Some(t.tier.clone()),
                        None => table.tier_for_amount(amount_sompi).map(|s| s.to_string()),
                    };
                    if let Some(tier_owned) = resolved_tier {
                        let tier: &str = tier_owned.as_str();
                        let confirmations = confirmations_for(current_daa, block_daa);
                        let seen_key = format!("{tx_id}:{out_index}");

                        // Settled payments are done: prune and skip BEFORE any attribution
                        // work, or every never-swept treasury UTXO would re-query the
                        // resolver on every tick forever, and re-read the database for it too.
                        // The key is the outpoint, not the transaction: a second output of
                        // an already-credited transaction still has to be considered.
                        if settled.contains(&seen_key) {
                            continue;
                        }
                        if db::is_payment_confirmed(&db, &tx_id).await {
                            let _ = crate::ledger::credit_further_output(
                                &db,
                                &tx_id,
                                out_index,
                                amount_sompi as i64,
                                &network,
                            )
                            .await;
                            settled.insert(seen_key);
                            attributed.remove(&tx_id);
                            tx_payloads.remove(&tx_id);
                            resolve_failed.remove(&tx_id);
                            continue;
                        }

                        // WHO PAID. The UTXO cannot say: `entry.address` is the address the
                        // UTXO is locked to, i.e. the treasury itself, and reading it as the
                        // payer is the exact misattribution behind the 2026-08-17 incident.
                        // The funding tx's first input is resolved to its previous address
                        // instead. FAIL CLOSED: an unresolved payment stays pending and is
                        // retried; nothing is credited on a guess.
                        // `.cloned()` ends the map borrow before the None arm mutates the
                        // map (edition 2021: an if-let/match scrutinee borrow would live
                        // through the else/None arm and reject the insert).
                        let from_address = if let Some(known) = attributed.get(&tx_id).cloned() {
                            known
                        } else {
                            if !payer_resolver::supports_network(&network) {
                                warn!(
                                    "Payment Verifier: no payer resolver for network {}, payment {} stays pending",
                                    network,
                                    &tx_id[..16]
                                );
                                continue;
                            }
                            let prior_failures =
                                resolve_failed.get(&tx_id).map(|(_, n)| *n).unwrap_or(0);
                            // HALF A TICK OF SLACK, and it is not a fudge. The failure is
                            // stamped AFTER the HTTP call returns, while this check runs near
                            // the start of a later tick, so `elapsed()` at the tick one period
                            // later is always a hair UNDER the period. With the base wait equal
                            // to the tick, a bare `<` therefore skipped that tick and pushed
                            // every retry a full period late: the first retry - the one this
                            // whole curve exists to make fast - landed at ~10s, not the 5s the
                            // constants advertise. The slack makes the documented curve the one
                            // the loop actually runs, and cannot cause an early retry that
                            // matters because it is bounded by half a tick.
                            if let Some((failed_at, failures)) = resolve_failed.get(&tx_id) {
                                if failed_at.elapsed() + TICK / 2
                                    < payer_resolver::resolve_backoff(*failures)
                                {
                                    continue;
                                }
                            }
                            match payer_resolver::resolve_payer_and_payload(
                                &http,
                                &resolver_base,
                                &tx_id,
                            )
                            .await
                            {
                                Ok((payer, payload)) => {
                                    tx_payloads.insert(tx_id.clone(), payload);
                                    info!(
                                        "Payment Verifier: payment {} attributed to payer {} via {}",
                                        &tx_id[..16],
                                        &payer[..24.min(payer.len())],
                                        payer_resolver::SOURCE_LABEL
                                    );
                                    payer_resolver::record_ok();
                                    resolve_failed.remove(&tx_id);
                                    attributed.insert(tx_id.clone(), payer.clone());
                                    payer
                                }
                                Err(e) => {
                                    payer_resolver::record_error();
                                    let failures = prior_failures.saturating_add(1);
                                    warn!(
                                        "Payment Verifier: payer attribution failed for {}: {} (attempt {}, stays pending, retry in {}s)",
                                        &tx_id[..16],
                                        e,
                                        failures,
                                        payer_resolver::resolve_backoff(failures).as_secs()
                                    );
                                    resolve_failed
                                        .insert(tx_id.clone(), (Instant::now(), failures));
                                    continue;
                                }
                            }
                        };

                        // PAY FOR ANY ADDRESS (tier_intent.rs).
                        // 1. If this exact sompi amount matches a permanent app.tier_tags order,
                        //    honor the order's recorded tier and beneficiary (protects old 100 KAS
                        //    PRO tags from colliding with new 100 KAS Builder).
                        // 2. Otherwise check the tx payload note for the current-price tier; if a
                        //    valid note names a DIFFERENT tier than the amount-derived tier, do not
                        //    silently credit the wrong tier.
                        if from_address.is_empty() || from_address == treasury_address {
                            continue;
                        }
                        let payload = tx_payloads.get(&tx_id).cloned().flatten();
                        let (from_address, matched_order_tier) = if tag_order.is_some() {
                            match crate::tier_intent::match_tag_order(
                                &db,
                                &network,
                                &tx_id,
                                amount_sompi,
                                block_daa,
                                &from_address,
                                confirmations,
                            )
                            .await
                            {
                                Some(m) => (m.beneficiary, Some(m.tier)),
                                None => continue,
                            }
                        } else {
                            let mut has_note = false;
                            if let Some(hex) = payload.as_deref() {
                                let (t_addr, _) = crate::tier_intent::context();
                                if let Some((note_tier, _)) =
                                    crate::tier_intent::parse_tier_note(hex, &t_addr)
                                {
                                    has_note = true;
                                    if note_tier != tier {
                                        warn!(
                                            "Payment Verifier: conflicting note tier {} vs amount tier {} on {}; skipping automatic credit",
                                            note_tier,
                                            tier,
                                            &tx_id[..16.min(tx_id.len())]
                                        );
                                        continue;
                                    }
                                }
                            }
                            let noted = match payload.as_deref() {
                                Some(hex) => {
                                    crate::tier_intent::beneficiary_from_note(
                                        &db,
                                        &network,
                                        &tx_id,
                                        hex,
                                        amount_sompi,
                                        block_daa,
                                        tier,
                                        &from_address,
                                        confirmations,
                                    )
                                    .await
                                }
                                None => None,
                            };
                            if has_note && noted.is_none() {
                                continue;
                            }
                            (noted.unwrap_or(from_address), None)
                        };

                        // MATCH payment to covenant by payer == creator_addr
                        let matched_covenant =
                            match db::get_covenants_by_creator(&db, &from_address, Some(&network))
                                .await
                            {
                                Ok(list) => list.into_iter().next(),
                                Err(_) => None,
                            };

                        let covenant_id: Option<String> =
                            matched_covenant.as_ref().map(|c| c.tx_id.clone());

                        let covenant_upgrade: Option<(String, String, String)> =
                                covenant_id.as_ref().map(|cid| {
                                    let full_summary = format!(
                                        "Verified {} covenant. Type: {}. Category: {}. Paid tier: {}. Payment tx: {}.",
                                        matched_covenant.as_ref().map(|c| c.covenant_type.as_str()).unwrap_or("unknown"),
                                        matched_covenant.as_ref().map(|c| c.covenant_type.as_str()).unwrap_or(""),
                                        matched_covenant.as_ref().map(|c| c.category.as_str()).unwrap_or("general"),
                                        tier,
                                        &tx_id[..16]
                                    );
                                    let addresses = matched_covenant
                                        .as_ref()
                                        .map(|c| c.address.clone())
                                        .unwrap_or_default();
                                    (cid.clone(), full_summary, addresses)
                                });

                        // RECORD, THEN DECIDE, THEN CREDIT, in one function so a test can
                        // drive exactly what this loop runs. Everything the decision needs is
                        // an argument; everything it changes is in the database afterwards.
                        // The loop keeps only what a test cannot supply: the node, the caches,
                        // the backoff, and the spawned UI regeneration below.
                        let outcome = credit_observed_payment_with_order(
                            &db,
                            &table,
                            &tx_id,
                            &from_address,
                            &treasury_address,
                            amount_sompi,
                            confirmations,
                            tier,
                            matched_order_tier.as_deref(),
                            covenant_id.as_deref(),
                            covenant_upgrade
                                .as_ref()
                                .map(|(c, s, a)| (c.as_str(), s.as_str(), a.as_str())),
                            &network,
                            out_index,
                        )
                        .await;

                        if outcome == CreditOutcome::Credited {
                            crate::tier_intent::mark_paid(&db, &tx_id, confirmations).await;
                            // The matched covenant (when one exists) was upgraded inside
                            // the same committed transaction above.
                            if let Some(ref cid) = covenant_id {
                                info!("Payment Verifier: Covenant {} upgraded to {} with full disclosure", &cid[..16], tier);

                                // TRIGGER ENHANCED UI REGENERATION (spawned best-effort
                                // task, deliberately OUTSIDE the money transaction)
                                let gen_db = db.clone();
                                let gen_cid = cid.clone();
                                let gen_tier = tier.to_string();
                                let gen_name = format!(
                                    "Verified {}",
                                    matched_covenant
                                        .as_ref()
                                        .map(|c| c.covenant_type.as_str())
                                        .unwrap_or("Covenant")
                                );
                                let gen_cat = matched_covenant
                                    .as_ref()
                                    .map(|c| c.category.clone())
                                    .unwrap_or_else(|| "General".into());
                                let gen_hash = matched_covenant
                                    .as_ref()
                                    .map(|c| c.script_hash.clone())
                                    .unwrap_or_default();
                                // Honest enforcement label with the same type-driven
                                // override as the JSON path (covenant_summary_json) and
                                // the crawler/indexer auto-pages, so an oracle-resolved
                                // covenant's regenerated banner never claims "on-chain"
                                // while it actually needs the Covex oracle co-signature.
                                // WHICH kinds are overridden is decided by enforcement_reality_label
                                // itself. This comment used to restate that list, which is a copy of a
                                // set living one function away and free to drift from it.
                                let gen_reality = matched_covenant
                                    .as_ref()
                                    .map(|c| {
                                        crate::covenant_catalog::enforcement_reality_label(
                                            &c.covenant_type,
                                            &c.script_hex,
                                        )
                                        .to_string()
                                    })
                                    .unwrap_or_default();
                                let gen_addr = from_address.clone();
                                tokio::spawn(async move {
                                    let config = crate::covenant_types::UiGenerationConfig {
                                        covenant_id: gen_cid.clone(),
                                        covenant_name: gen_name,
                                        category: gen_cat,
                                        script_hash: gen_hash,
                                        // No form fields are derivable from the
                                        // indexed record, so the generated page is
                                        // a read-only fact sheet (see ui_generator).
                                        parameters: Vec::new(),
                                        is_enhanced: true,
                                        disclosure_level: "full".into(),
                                        creator_addr: gen_addr,
                                        enforcement_reality: gen_reality,
                                    };
                                    let ui_html = crate::ui_generator::generate_enhanced_ui(
                                        &config, &gen_tier,
                                    );
                                    let slug = format!("covenant-{}", &gen_cid[..16]);
                                    let featured = gen_tier == "MAX" || gen_tier == "PRO";
                                    let _ = db::save_generated_ui(
                                        &gen_db, &gen_cid, &gen_cid, &gen_tier, &ui_html, "{}",
                                        &slug, featured,
                                    )
                                    .await;
                                    let priority: i32 = match gen_tier.as_str() {
                                        "MAX" => 100,
                                        "PRO" => 50,
                                        "BUILDER" => 10,
                                        _ => 0,
                                    };
                                    let _ = db::set_visibility(
                                        &gen_db, &gen_cid, &gen_tier, featured, priority, None,
                                    )
                                    .await;
                                    info!("Payment Verifier: Enhanced UI generated for verified covenant {}", &gen_cid[..16]);
                                });
                            }
                        } else {
                            debug!(
                                "Payment Verifier: Pending payment {} ({} confs, needs {})",
                                &tx_id[..16],
                                confirmations,
                                MIN_CONFIRMATIONS
                            );
                        }
                    }
                }
            }
            Err(e) => {
                warn!("Payment Verifier: get_utxos_by_addresses failed: {}", e);
            }
        }
    }
}

// Single-tx payment status probe, kept as a stub for a future /payment-status endpoint; the live
// verifier scans the treasury in run_payment_verifier instead, so nothing calls this yet.
#[allow(dead_code)]
pub async fn verify_payment(
    _client: &KaspaRpcClient,
    tx_id: &str,
) -> anyhow::Result<PaymentStatus> {
    Ok(PaymentStatus {
        tx_id: tx_id.to_string(),
        confirmed: false,
        confirmations: 0,
        amount_sompi: 0,
        tier: None,
    })
}

#[derive(Debug, serde::Serialize)]
#[allow(dead_code)]
pub struct PaymentStatus {
    pub tx_id: String,
    pub confirmed: bool,
    pub confirmations: u64,
    pub amount_sompi: u64,
    pub tier: Option<&'static str>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::covenant_types::tier_from_amount;

    /// THE CURVE THE LOOP ACTUALLY RUNS, which is not the same question as what
    /// `resolve_backoff` returns. The verifier only re-asks the index on a TICK, and it stamps a
    /// failure AFTER the index round trip, so a throttle compared against a bare elapsed time is
    /// always a hair short at the tick one period later and silently skips it. With the base
    /// wait equal to the tick that cost a whole period on every single retry, and most of all on
    /// the FIRST one - the retry this entire change exists to make fast.
    ///
    /// This models the loop's timing exactly (tick grid, post-call stamp, half-tick slack) and
    /// pins the attempt times a payer would actually experience.
    fn simulate_attempts(with_slack: bool, index_round_trip_ms: u64) -> Vec<u64> {
        let tick_ms = TICK.as_millis() as u64;
        let slack_ms = if with_slack { tick_ms / 2 } else { 0 };
        let mut attempts = Vec::new();
        let mut last_failed_at: Option<u64> = None;
        let mut failures: u32 = 0;
        let mut t: u64 = 0;
        while t <= 400_000 && attempts.len() < 6 {
            let due = match last_failed_at {
                None => true,
                Some(at) => {
                    let elapsed = t.saturating_sub(at);
                    let backoff_ms = payer_resolver::resolve_backoff(failures).as_millis() as u64;
                    elapsed + slack_ms >= backoff_ms
                }
            };
            if due {
                attempts.push(t);
                failures += 1;
                last_failed_at = Some(t + index_round_trip_ms);
            }
            t += tick_ms;
        }
        attempts
    }

    #[test]
    fn every_retry_lands_within_one_tick_of_when_it_is_due() {
        // Expressed against the tick rather than in hardcoded milliseconds, because the tick is
        // an operational number somebody will change again. What must hold is the RELATIONSHIP:
        // an attempt fires on the first tick at or after its due time, never a whole period late.
        let tick = TICK.as_millis() as u64;
        let attempts = simulate_attempts(true, 150);
        assert_eq!(attempts[0], 0, "the first look is never throttled");
        for (i, pair) in attempts.windows(2).enumerate() {
            let due = pair[0] + payer_resolver::resolve_backoff(i as u32 + 1).as_millis() as u64;
            let actual = pair[1];
            let lateness = actual as i64 - due as i64;
            assert!(
                lateness > -(tick as i64) && lateness < tick as i64,
                "attempt {} due at {}ms fired at {}ms, which is {}ms off - more than one tick",
                i + 2,
                due,
                actual,
                lateness
            );
        }
    }

    #[test]
    fn without_the_slack_every_retry_slips_a_whole_tick() {
        // The control, and the reason the slack is not cosmetic. The failure is stamped AFTER
        // the index round trip while the check runs at the top of a later tick, so a bare
        // comparison is always a hair short and skips that tick.
        let tick = TICK.as_millis() as u64;
        let slacked = simulate_attempts(true, 150);
        let drifted = simulate_attempts(false, 150);
        assert_ne!(slacked, drifted);
        assert!(
            drifted[1] >= slacked[1] + tick,
            "un-slacked first retry {}ms should be a full tick later than {}ms",
            drifted[1],
            slacked[1]
        );
    }

    #[test]
    fn the_curve_beats_a_flat_throttle_inside_the_window_the_pay_page_waits() {
        // THE USER-FACING PROPERTY. PendingPaymentNotice gives up after 75 seconds and tells the
        // payer their payment has not been credited. What matters is how many chances the
        // attribution gets before that. A brand new funding tx is routinely not yet served by
        // the public index on the first ask, so "how many asks fit in 75s" is the whole point.
        const WINDOW_MS: u64 = 75_000;
        let with_curve = simulate_attempts(true, 150)
            .into_iter()
            .filter(|t| *t <= WINDOW_MS)
            .count();
        // What the flat 60s throttle this replaced would have managed over the same window.
        let flat = {
            let tick = TICK.as_millis() as u64;
            let mut n = 0;
            let mut last: Option<u64> = None;
            let mut t = 0;
            while t <= WINDOW_MS {
                let due = match last {
                    None => true,
                    Some(at) => t.saturating_sub(at) >= 60_000,
                };
                if due {
                    n += 1;
                    last = Some(t + 150);
                }
                t += tick;
            }
            n
        };
        assert!(
            with_curve >= 4,
            "only {with_curve} attribution attempts fit in the 75s window"
        );
        assert!(
            with_curve > flat,
            "the curve ({with_curve}) must beat the flat throttle ({flat}) inside the window"
        );
    }

    #[test]
    fn the_first_attempt_is_never_throttled() {
        // A brand new payment must be asked about on the very first tick that sees its UTXO.
        assert_eq!(simulate_attempts(true, 150)[0], 0);
        assert_eq!(simulate_attempts(false, 150)[0], 0);
    }

    // Prices are operational data (pricing.rs), so these tests read the table in force instead
    // of hardcoding an amount. `tier_sompi()` is the cheapest thing on sale: the exact boundary
    // between "buys a tier" and "buys nothing", which is the only figure the fail-closed
    // assertions below actually need, and it stays correct for any price table.
    fn tier_sompi() -> u64 {
        crate::pricing::current()
            .min_paid_sompi()
            .expect("no tier is for sale, so these tests would grade nothing")
    }

    const GOOD_ADDR: &str = "kaspatest:qqg5d3l3jq7q9j5xq0example0sender0addr0000000000";
    /// A distinct treasury for the tests: what matters to the core is INEQUALITY with the
    /// payer, not the address shape (the loop hands it the real configured treasury).
    const TEST_TREASURY: &str = "kaspatest:qq0treasury0example0treasury0example000000000";

    // ── confirmations_for: depth + saturation ────────────────────────────────────

    #[test]
    fn confirmations_for_computes_depth() {
        assert_eq!(confirmations_for(1000, 994), 6);
        assert_eq!(confirmations_for(1000, 1000), 0);
    }

    #[test]
    fn confirmations_for_saturates_when_block_is_ahead() {
        // A UTXO whose block_daa is at/after the current virtual score (transient race/reorg)
        // must read as 0 confirmations, never a wrapped/underflowed huge number that could be
        // mistaken for "final". This is the fail-closed guard on the depth computation.
        assert_eq!(confirmations_for(900, 1000), 0);
        assert_eq!(confirmations_for(0, u64::MAX), 0);
    }

    // ── is_payment_final: the confirmation gate ──────────────────────────────────

    #[test]
    fn is_payment_final_only_at_or_above_threshold() {
        assert!(!is_payment_final(0));
        assert!(!is_payment_final(MIN_CONFIRMATIONS - 1)); // 5 confs: pending
        assert!(is_payment_final(MIN_CONFIRMATIONS)); // exactly 6: final
        assert!(is_payment_final(MIN_CONFIRMATIONS + 100));
    }

    // ── tier_from_amount: accept the tier amount, reject underpay ─────────────────

    #[test]
    fn tagged_order_honors_old_pro_100_kas_and_old_builder_50_kas_under_new_prices() {
        let treasury = "kaspa:ppdasck4wy4wtn7p8fht0g4hjyzf57yzqrahvqdvg8707sjevhtvxpwqv8e5a";
        let payer = "kaspa:qre5hxvcfskg5k3yukvz0n35frcz0m5fj74529cl9fc8sf4hz532cgxa5ue2q";
        // Old 100 KAS PRO tag must still authorize PRO even when new Builder is 100 KAS.
        assert_eq!(
            classify_tagged_tier_upgrade("PRO", MIN_CONFIRMATIONS, payer, treasury),
            Ok("PRO")
        );
        // Old 50 KAS BUILDER tag must still authorize BUILDER even when new Builder is 100 KAS.
        assert_eq!(
            classify_tagged_tier_upgrade("BUILDER", MIN_CONFIRMATIONS, payer, treasury),
            Ok("BUILDER")
        );
        // Old 250 KAS MAX tag must still authorize MAX even when new MAX is 500 KAS.
        assert_eq!(
            classify_tagged_tier_upgrade("MAX", MIN_CONFIRMATIONS, payer, treasury),
            Ok("MAX")
        );
        // Pending confirmations, treasury self-credit, and unknown tier still fail closed.
        assert_eq!(
            classify_tagged_tier_upgrade("PRO", MIN_CONFIRMATIONS - 1, payer, treasury),
            Err(TierRejection::NotYetFinal)
        );
        assert_eq!(
            classify_tagged_tier_upgrade("PRO", MIN_CONFIRMATIONS, treasury, treasury),
            Err(TierRejection::TreasuryCreditingItself)
        );
        assert_eq!(
            classify_tagged_tier_upgrade("EXPLORER", MIN_CONFIRMATIONS, payer, treasury),
            Err(TierRejection::BelowTheSmallestTier)
        );
    }

    #[test]
    fn tier_from_amount_accepts_exact_tier_amounts() {
        // Every priced tier can actually be bought at the price it advertises, and an overpay
        // is never punished.
        for (name, price) in crate::pricing::current().all() {
            if price == 0 {
                continue;
            }
            assert!(
                tier_from_amount(price).is_some(),
                "{name} advertises {price} sompi but that amount credits nothing"
            );
            assert!(
                tier_from_amount(price + 1).is_some(),
                "overpay must still credit"
            );
        }
    }

    #[test]
    fn tier_from_amount_rejects_underpay_below_smallest_tier() {
        // One sompi short of the cheapest tier must NOT grant any tier (underpay -> None).
        let floor = tier_sompi();
        assert_eq!(tier_from_amount(floor - 1), None);
        assert_eq!(tier_from_amount(0), None);
        assert_eq!(tier_from_amount(floor / 2), None); // half the cheapest price
    }

    /// The accept-set form of [`classify_tier_upgrade`], so the cases below stay the
    /// accept/reject statement they have always been while production keeps ONE decision
    /// function. These cases passed unchanged against the standalone function this
    /// replaced, which is what proves the accept set did not move when the reason was
    /// added to it.
    fn authorize_tier_upgrade(
        amount_sompi: u64,
        confirmations: u64,
        from_address: &str,
        treasury_address: &str,
    ) -> Option<&'static str> {
        // The suite runs on the KAS fixture, so today's quote IS the file table, exactly what
        // the loop reads at the top of a tick.
        classify_tier_upgrade(
            &CreditTable::from_quoted(&crate::pricing::quoted()),
            amount_sompi,
            confirmations,
            from_address,
            treasury_address,
        )
        .ok()
    }

    // ── authorize_tier_upgrade: the full FAIL-CLOSED verification core ────────────

    #[test]
    fn authorize_accepts_exact_amount_and_address_when_final() {
        // The accept path: exact tier amount + a real payer + final confirmations.
        assert_eq!(
            authorize_tier_upgrade(tier_sompi(), MIN_CONFIRMATIONS, GOOD_ADDR, TEST_TREASURY)
                .is_some(),
            true
        );
        assert_eq!(
            authorize_tier_upgrade(
                tier_sompi(),
                MIN_CONFIRMATIONS + 50,
                GOOD_ADDR,
                TEST_TREASURY
            )
            .is_some(),
            true
        );
        assert_eq!(
            authorize_tier_upgrade(
                tier_sompi() * 1000,
                MIN_CONFIRMATIONS,
                GOOD_ADDR,
                TEST_TREASURY
            )
            .is_some(),
            true
        );
    }

    #[test]
    fn authorize_rejects_underpay() {
        // REJECT underpay: below the smallest tier, even with a real payer and final confs.
        assert_eq!(
            authorize_tier_upgrade(
                tier_sompi() - 1,
                MIN_CONFIRMATIONS,
                GOOD_ADDR,
                TEST_TREASURY
            ),
            None,
            "an amount one sompi below the tier price must NOT authorize any upgrade"
        );
        assert_eq!(
            authorize_tier_upgrade(0, MIN_CONFIRMATIONS, GOOD_ADDR, TEST_TREASURY),
            None,
            "a zero payment must NOT authorize any upgrade"
        );
    }

    #[test]
    fn authorize_rejects_below_confirmation_threshold() {
        // REJECT pending: a fully-funded payment from a real payer is still refused until it
        // reaches MIN_CONFIRMATIONS. This is the finality gate, fail-closed at every depth below.
        for confs in 0..MIN_CONFIRMATIONS {
            assert_eq!(
                authorize_tier_upgrade(tier_sompi(), confs, GOOD_ADDR, TEST_TREASURY),
                None,
                "a payment with {confs} confs (< {MIN_CONFIRMATIONS}) must NOT authorize an upgrade"
            );
        }
    }

    #[test]
    fn authorize_rejects_missing_or_unknown_address() {
        // REJECT a missing/unknown payer: a payment we cannot attribute to a sender must never
        // authorize an upgrade. The loop additionally binds the upgrade to from_address ==
        // creator_addr, so a WRONG (non-creator) address can never upgrade a covenant it did not
        // create; an empty/unknown sender is the strongest form of that reject and is gated here.
        assert_eq!(
            authorize_tier_upgrade(tier_sompi(), MIN_CONFIRMATIONS, "", TEST_TREASURY),
            None,
            "an empty payer address must NOT authorize any upgrade"
        );
    }

    #[test]
    fn authorize_rejects_the_treasury_paying_itself() {
        // THE 2026-08-17 INCIDENT PIN. The loop once read the treasury UTXO's owning address
        // as the payer, so `from_address` arrived here equal to the treasury and every mainnet
        // sale upgraded the treasury's own account (log line of record: "Upgraded kaspa:qpclk9jdt0
        // to MAX tier"). Whatever upstream produces it, treasury == payer must NEVER credit:
        assert_eq!(
            authorize_tier_upgrade(
                tier_sompi(),
                MIN_CONFIRMATIONS,
                TEST_TREASURY,
                TEST_TREASURY
            ),
            None,
            "the treasury's own address must NOT authorize an upgrade for itself"
        );
        // and the SAME amount, depth, and treasury from a real payer still credits, so this
        // reject axis cannot mask the accept path:
        assert!(
            authorize_tier_upgrade(tier_sompi(), MIN_CONFIRMATIONS, GOOD_ADDR, TEST_TREASURY)
                .is_some()
        );
    }

    #[test]
    fn authorize_is_fail_closed_on_every_reject_axis_combined() {
        // Defense in depth: when MULTIPLE reject conditions hold at once, the result is still
        // None. No single satisfied condition can override another's veto.
        assert_eq!(authorize_tier_upgrade(0, 0, "", TEST_TREASURY), None);
        assert_eq!(
            authorize_tier_upgrade(tier_sompi() - 1, 0, GOOD_ADDR, TEST_TREASURY),
            None
        );
        assert_eq!(
            authorize_tier_upgrade(tier_sompi(), 1, "", TEST_TREASURY),
            None
        );
        assert_eq!(
            authorize_tier_upgrade(tier_sompi() - 1, 0, TEST_TREASURY, TEST_TREASURY),
            None
        );
    }
}
#[cfg(test)]
mod crediting_fail_closed_tests {
    use super::*;
    use crate::db::{AccountRecord, PaidTierStatus};

    // WHAT THESE PIN, and the rule they are written to: a fail-closed case asserts that NOBODY IS
    // CREDITED, never that an error was logged. The 2026-08-17 incident logged correctly the whole
    // time it was crediting the wrong party, so a log line proves nothing here. Every case below
    // reads the WHOLE account record before the attempt and again after, and demands they are
    // equal, then demands no activity event was written.
    //
    // Every case drives `credit_observed_payment`, which is the function the verifier loop calls
    // once per observed payment. It is not a re-statement of the loop: the loop has exactly one
    // crediting call in it and this is that call.
    //
    // The payer is named EXPLICITLY in every case. "It resolved to something" is not an assertion:
    // the incident resolved to a real, valid, parseable address that was the wrong one.

    async fn seed_pool(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) -> sqlx::PgPool {
        let conn_opts = conn_opts.options([("search_path", "app,public")]);
        // ONE CONNECTION PER CASE. Each #[sqlx::test] case gets its own ephemeral
        // database and its own pool, and cargo runs them across every core, so a
        // default-sized pool per case multiplies into the server connection limit
        // and cases begin failing during SETUP, having graded nothing.
        let pool = pool_opts
            .max_connections(1)
            .connect_with(conn_opts)
            .await
            .expect("connect test pool");
        sqlx::query("CREATE SCHEMA IF NOT EXISTS app")
            .execute(&pool)
            .await
            .expect("create schema");
        crate::db::apply_test_migrations(&pool).await;
        pool
    }

    /// The mainnet treasury, from the pinned address file the verifier monitors. Never a literal:
    /// the treasury-address gate refuses a pasted one, and rightly.
    const TREASURY: &str = crate::dev_wallets::TREASURY_ADDRESS_MAINNET;
    /// The paying customer. Named, and asserted by name.
    const PAYER: &str = "kaspa:qpesnkr4hedyj4qedmkpjf8k9pamfywfa249a7ehz05ekhhvw8vfjazlu3q6m";
    const NET: &str = "mainnet";
    const TX: &str = "054daa4a12d780eaeabcb34266e3fe17cb711d7dbcd2d4e65425a8010b9142ea";

    fn tier_sompi() -> u64 {
        crate::pricing::current()
            .min_paid_sompi()
            .expect("no tier is for sale, so these cases would grade nothing")
    }

    /// Everything about this address the database holds, as one value, so a case can demand the
    /// whole of it is unchanged rather than picking a field and hoping.
    async fn snapshot(pool: &sqlx::PgPool, address: &str) -> (AccountRecord, PaidTierStatus, i64) {
        let record = crate::db::get_account_record(pool, address, NET)
            .await
            .expect("read account record");
        let status = crate::db::get_paid_tier_status(pool, address, NET)
            .await
            .expect("read paid tier status");
        let events: i64 =
            sqlx::query_scalar("SELECT count(*) FROM events WHERE event_type = 'tier_upgraded'")
                .fetch_one(pool)
                .await
                .expect("count events");
        (record, status, events)
    }

    /// Drive the real crediting step with no matched covenant, which is the plain case.
    async fn credit(
        pool: &sqlx::PgPool,
        tx_id: &str,
        payer: &str,
        amount_sompi: u64,
        confirmations: u64,
    ) -> CreditOutcome {
        // The suite runs on the KAS fixture, so this is the file table, exactly what the loop
        // reads at the top of a tick.
        let table = credit_table(pool).await;
        let tier = table.tier_for_amount(amount_sompi).unwrap_or("BUILDER");
        credit_observed_payment(
            pool,
            &table,
            tx_id,
            payer,
            TREASURY,
            amount_sompi,
            confirmations,
            tier,
            None,
            None,
            NET,
            0,
        )
        .await
    }

    // ---- the happy path, so the refusals below are not passing for want of a working case ------

    #[sqlx::test(migrations = false)]
    async fn a_final_payment_from_a_named_payer_credits_that_payer_and_writes_an_event(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        assert!(
            crate::db::get_account_record(&pool, PAYER, NET)
                .await
                .expect("read")
                .is_absent(),
            "the payer starts with no row at all"
        );

        let outcome = credit(&pool, TX, PAYER, tier_sompi(), MIN_CONFIRMATIONS).await;
        assert_eq!(outcome, CreditOutcome::Credited);

        // THE PAYER, BY NAME, is the account that moved.
        match crate::db::get_paid_tier_status(&pool, PAYER, NET)
            .await
            .expect("read")
        {
            PaidTierStatus::Active {
                tier, expires_at, ..
            } => {
                assert_ne!(tier, "FREE", "the payer holds a paid tier");
                assert!(expires_at > 0, "the window has an end");
            }
            other => panic!("the payer must hold an active paid tier, got {other:?}"),
        }
        // AND THE TREASURY IS NOT. This is the 2026-08-17 shape, asserted on the happy path so it
        // is checked on the path that actually runs.
        assert!(
            crate::db::get_account_record(&pool, TREASURY, NET)
                .await
                .expect("read")
                .is_absent(),
            "crediting a payer must not create or touch an account for the treasury"
        );
        let (_, _, events) = snapshot(&pool, PAYER).await;
        assert_eq!(events, 1, "one activity event for one credited payment");
    }

    // ---- the refusals. Each asserts the account is untouched and no event exists. --------------

    /// The resolver could not name a payer, so the loop has an empty string and nothing to bind.
    #[sqlx::test(migrations = false)]
    async fn an_unresolved_payer_credits_nobody(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        let before = snapshot(&pool, PAYER).await;

        let outcome = credit(&pool, TX, "", tier_sompi(), MIN_CONFIRMATIONS).await;
        assert_eq!(outcome, CreditOutcome::Refused(TierRejection::UnknownPayer));

        let after = snapshot(&pool, PAYER).await;
        assert_eq!(before, after, "nothing about the account may have moved");
        assert_eq!(after.2, 0, "no activity event may exist");
    }

    /// The resolver named the TREASURY as the payer. A real, valid, parseable address, and the
    /// wrong one: this is the incident, reproduced as an input.
    #[sqlx::test(migrations = false)]
    async fn the_treasury_named_as_its_own_payer_credits_nobody(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        let before_treasury = snapshot(&pool, TREASURY).await;
        let before_payer = snapshot(&pool, PAYER).await;

        let outcome = credit(&pool, TX, TREASURY, tier_sompi(), MIN_CONFIRMATIONS).await;
        assert_eq!(
            outcome,
            CreditOutcome::Refused(TierRejection::TreasuryCreditingItself)
        );

        assert_eq!(
            before_treasury,
            snapshot(&pool, TREASURY).await,
            "the treasury's own account must not move"
        );
        assert_eq!(
            before_payer,
            snapshot(&pool, PAYER).await,
            "and neither may the real payer's"
        );
    }

    /// One sompi under the smallest tier. Not a tier, therefore not a sale.
    #[sqlx::test(migrations = false)]
    async fn a_payment_below_the_smallest_tier_credits_nobody(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        let before = snapshot(&pool, PAYER).await;

        let outcome = credit(&pool, TX, PAYER, tier_sompi() - 1, MIN_CONFIRMATIONS).await;
        assert_eq!(
            outcome,
            CreditOutcome::Refused(TierRejection::BelowTheSmallestTier)
        );

        let after = snapshot(&pool, PAYER).await;
        assert_eq!(before, after, "an underpayment credits nobody");
        assert_eq!(after.2, 0, "no activity event may exist");
    }

    /// One confirmation short of finality. Pending is not refused forever, but it is refused now,
    /// and "not yet" must not credit.
    #[sqlx::test(migrations = false)]
    async fn a_payment_short_of_finality_credits_nobody_yet(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        let before = snapshot(&pool, PAYER).await;

        let outcome = credit(&pool, TX, PAYER, tier_sompi(), MIN_CONFIRMATIONS - 1).await;
        assert_eq!(outcome, CreditOutcome::Refused(TierRejection::NotYetFinal));

        let after = snapshot(&pool, PAYER).await;
        assert_eq!(before, after, "a pending payment credits nobody");
        assert_eq!(after.2, 0, "no activity event may exist");

        // AND THEN IT DOES, once it is final. A refusal that never clears would be a different
        // defect wearing the same green.
        let outcome = credit(&pool, TX, PAYER, tier_sompi(), MIN_CONFIRMATIONS).await;
        assert_eq!(outcome, CreditOutcome::Credited);
    }

    /// The index is UNREACHABLE. Every other resolver case in this crate feeds it a bad
    /// document; this one takes the transport away, which is the axis a document can never
    /// reach and the one that happens during a real outage.
    ///
    /// The rule is that an unresolved payment stays pending and is retried, and that nothing is
    /// credited on a guess. So the assertion is not that an error came back: it is that the
    /// database is untouched afterwards.
    #[sqlx::test(migrations = false)]
    async fn an_unreachable_resolver_credits_nobody(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        let before = snapshot(&pool, PAYER).await;

        // Port 1 on loopback: nothing listens there, so the connection is refused rather than
        // answered badly.
        let err = crate::payer_resolver::resolve_payer(
            &crate::payer_resolver::client(),
            "http://127.0.0.1:1",
            TX,
        )
        .await
        .expect_err("an unreachable index must not resolve a payer");
        assert!(
            err.contains("request failed"),
            "the refusal must name the transport rather than invent a payer, got: {err}"
        );

        assert_eq!(
            before,
            snapshot(&pool, PAYER).await,
            "an outage at the index must leave the account exactly as it was"
        );
        assert!(
            !crate::db::is_payment_confirmed(&pool, TX).await,
            "and must leave the payment unsettled, so the next tick retries it"
        );
    }

    /// The same payment observed twice. Treasury UTXOs are never swept, so the loop sees every
    /// payment on every tick forever; a second delivery must not buy a second period.
    #[sqlx::test(migrations = false)]
    async fn the_same_payment_delivered_twice_buys_one_period(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;

        assert_eq!(
            credit(&pool, TX, PAYER, tier_sompi(), MIN_CONFIRMATIONS).await,
            CreditOutcome::Credited
        );
        let after_first = snapshot(&pool, PAYER).await;

        // The loop's own guard is `is_payment_confirmed`, which reads the row this call wrote.
        assert!(
            crate::db::is_payment_confirmed(&pool, TX).await,
            "the first delivery must leave the payment recorded as confirmed, which is the \
             guard that stops the loop reprocessing it"
        );

        // Deliver it again anyway, because a guard that is never tested against the thing it
        // guards is a comment. This must be refused by the crediting step ITSELF, not only by
        // the loop that usually calls it.
        let outcome = credit(&pool, TX, PAYER, tier_sompi(), MIN_CONFIRMATIONS).await;
        assert_eq!(outcome, CreditOutcome::AlreadySettled);
        let after_second = snapshot(&pool, PAYER).await;

        assert_eq!(
            after_first, after_second,
            "a redelivered payment must change NOTHING: not the tier, not the window, not the              events. A second period for one payment is the customer being charged once and              credited twice, which is the same defect as crediting nobody, pointed the other way"
        );
    }
}

/// THE QUOTE WINDOW: how a euro-priced payment is graded. These drive the real read the loop
/// runs at the top of every tick (`credit_table_for` over `tier_quotes`) against a seeded
/// database, with the pricing table handed in explicitly because the suite itself runs on the
/// KAS fixture. The property they pin: a payer who sent what the page said inside the window
/// is credited, one sompi under the lowest figure shown in the window is not, and nothing that
/// was never quoted in the window is honoured.
#[cfg(test)]
mod quote_window_tests {
    use super::*;
    use crate::db::PaidTierStatus;
    use crate::pricing::Pricing;
    use crate::rate::QUOTE_VALIDITY_SECS;

    const EUR_FILE: &str = r#"{ "currency": "EUR",
        "tiers": { "EXPLORER": 0, "BUILDER": 20, "PRO": 20, "MAX": 20 } }"#;
    const NOW: i64 = 1_700_000_000;
    const TREASURY: &str = crate::dev_wallets::TREASURY_ADDRESS_MAINNET;
    const PAYER: &str = "kaspa:qpesnkr4hedyj4qedmkpjf8k9pamfywfa249a7ehz05ekhhvw8vfjazlu3q6m";
    const TX: &str = "1c0ff7ad0f2a0d3e5b9c8a7e6d5c4b3a2f1e0d9c8b7a6f5e4d3c2b1a0f9e8d7c";

    async fn pool(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) -> sqlx::PgPool {
        let conn_opts = conn_opts.options([("search_path", "app,public")]);
        // ONE CONNECTION PER CASE, for the same reason as every other #[sqlx::test] here.
        let pool = pool_opts
            .max_connections(1)
            .connect_with(conn_opts)
            .await
            .expect("connect test pool");
        sqlx::query("CREATE SCHEMA IF NOT EXISTS app")
            .execute(&pool)
            .await
            .expect("create schema");
        crate::db::apply_test_migrations(&pool).await;
        pool
    }

    fn eur() -> Pricing {
        crate::pricing::parse(EUR_FILE).expect("the euro file parses")
    }

    /// Issue and record one quote at `rate_microeur`, as the refresher does; returns the
    /// figures it quoted, vocabulary order.
    async fn quote_at(db: &sqlx::PgPool, rate_microeur: u64, issued_at: i64) -> [u64; 4] {
        let rate = crate::rate::RateSnapshot {
            rate_microeur,
            fetched_at: issued_at,
        };
        let (quote, rows) = crate::rate::issue_quote(&eur(), rate, issued_at);
        crate::db::record_tier_quotes(db, &rows)
            .await
            .expect("record the quote");
        quote.sompi
    }

    #[sqlx::test(migrations = false)]
    async fn one_row_per_paid_tier_is_recorded_and_the_free_tier_gets_none(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let db = pool(pool_opts, conn_opts).await;
        let sompi = quote_at(&db, 28_450, NOW - 60).await;
        assert_eq!(sompi, [0, 70_299_000_000, 70_299_000_000, 70_299_000_000]);
        let rows: Vec<(String, i64, i64, i64, i64, i64)> = sqlx::query_as(
            "SELECT tier, eur_cents, sompi, rate_microeur, issued_at, valid_until
             FROM tier_quotes ORDER BY tier",
        )
        .fetch_all(&db)
        .await
        .expect("read the rows back");
        assert_eq!(rows.len(), 3, "one row per PAID tier, none for EXPLORER");
        for (tier, cents, s, r, issued, until) in &rows {
            assert_ne!(tier, "EXPLORER");
            assert_eq!(*cents, 2000);
            assert_eq!(*s, 70_299_000_000);
            assert_eq!(*r, 28_450);
            assert_eq!(*issued, NOW - 60);
            assert_eq!(*until, NOW - 60 + QUOTE_VALIDITY_SECS);
        }
    }

    #[sqlx::test(migrations = false)]
    async fn with_no_quote_in_the_window_a_euro_payment_credits_nothing(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let db = pool(pool_opts, conn_opts).await;
        let table = credit_table_for(&eur(), &db, NOW).await;
        assert_eq!(
            table.min_paid_sompi(),
            None,
            "nothing quoted, nothing on sale"
        );
        assert_eq!(table.tier_for_amount(u64::MAX), None);
        assert_eq!(
            classify_tier_upgrade(&table, u64::MAX, MIN_CONFIRMATIONS, PAYER, TREASURY),
            Err(TierRejection::BelowTheSmallestTier),
            "the refusal names the axis: no quoted figure covers it"
        );

        // A quote whose window has closed is not honoured either: issued exactly one window
        // ago, its valid_until IS now, and the read demands strictly ahead of now.
        let expired = quote_at(&db, 28_450, NOW - QUOTE_VALIDITY_SECS).await;
        let table = credit_table_for(&eur(), &db, NOW).await;
        assert_eq!(
            table.tier_for_amount(expired[3]),
            None,
            "an expired quote is not honoured"
        );
        // One second younger and it is inside the window.
        let live = quote_at(&db, 28_450, NOW - QUOTE_VALIDITY_SECS + 1).await;
        let table = credit_table_for(&eur(), &db, NOW).await;
        assert_eq!(table.tier_for_amount(live[3]), Some("MAX"));
    }

    #[sqlx::test(migrations = false)]
    async fn a_payment_is_graded_against_the_lowest_figure_quoted_in_the_window(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        // The rate fell between two refreshes: the page said 702.99 KAS ten minutes ago and
        // 800 KAS five minutes ago. A payer who sent the earlier figure paid what the page
        // said, and is credited; the newer, higher figure never retroactively makes their
        // payment short.
        let db = pool(pool_opts, conn_opts).await;
        let earlier = quote_at(&db, 28_450, NOW - 600).await;
        let later = quote_at(&db, 25_000, NOW - 300).await;
        assert_eq!(
            later[3], 80_000_000_000,
            "EUR 20 at 0.025 EUR per KAS is 800 KAS"
        );
        assert!(later[3] > earlier[3]);

        let table = credit_table_for(&eur(), &db, NOW).await;
        assert_eq!(table.min_paid_sompi(), Some(earlier[3]));
        // Three equal euro prices tie, and a tie credits the top tier, as in KAS mode.
        assert_eq!(table.tier_for_amount(earlier[3]), Some("MAX"));
        assert_eq!(table.tier_for_amount(later[3]), Some("MAX"));
        // One sompi under the lowest figure shown in the window buys nothing.
        assert_eq!(table.tier_for_amount(earlier[3] - 1), None);

        // And the real crediting step, with that table, credits the payer.
        let outcome = credit_observed_payment(
            &db,
            &table,
            TX,
            PAYER,
            TREASURY,
            earlier[3],
            MIN_CONFIRMATIONS,
            "MAX",
            None,
            None,
            "mainnet",
            0,
        )
        .await;
        assert_eq!(outcome, CreditOutcome::Credited);
        match crate::db::get_paid_tier_status(&db, PAYER, "mainnet")
            .await
            .expect("read")
        {
            PaidTierStatus::Active { tier, .. } => assert_eq!(tier, "MAX"),
            other => panic!("the payer must hold MAX, got {other:?}"),
        }
    }

    #[sqlx::test(migrations = false)]
    async fn a_short_payment_is_recorded_and_refused_on_the_amount_axis(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let db = pool(pool_opts, conn_opts).await;
        let quoted = quote_at(&db, 28_450, NOW - 60).await;
        let table = credit_table_for(&eur(), &db, NOW).await;
        let outcome = credit_observed_payment(
            &db,
            &table,
            TX,
            PAYER,
            TREASURY,
            quoted[3] - 1,
            MIN_CONFIRMATIONS,
            "MAX",
            None,
            None,
            "mainnet",
            0,
        )
        .await;
        assert_eq!(
            outcome,
            CreditOutcome::Refused(TierRejection::BelowTheSmallestTier)
        );
        assert!(
            crate::db::get_account_record(&db, PAYER, "mainnet")
                .await
                .expect("read")
                .is_absent(),
            "a short payment credits nobody"
        );
    }

    #[sqlx::test(migrations = false)]
    async fn the_kas_file_ignores_the_quote_table_entirely(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let db = pool(pool_opts, conn_opts).await;
        quote_at(&db, 28_450, NOW - 60).await;
        let kas = crate::pricing::parse(
            r#"{ "tiers": { "EXPLORER": 0, "BUILDER": 100, "PRO": 500, "MAX": 1000 } }"#,
        )
        .expect("parses");
        let table = credit_table_for(&kas, &db, NOW).await;
        assert_eq!(
            table.all(),
            kas.all(),
            "KAS mode grades against the file, unchanged"
        );
        // 702.99 KAS is a PRO under this ladder, whatever the euro quotes say.
        assert_eq!(table.tier_for_amount(70_299_000_000), Some("PRO"));
    }
}
