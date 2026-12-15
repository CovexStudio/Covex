//! KIP-10 OUTPUT-BINDING e2e - the MAINNET lock -> redirect-reject -> valid-spend run that
//! `COVEX_KIP10_BOUND_ENABLED`'s fail-closed gate has demanded since the builders shipped.
//! This is the covenant class where the script inspects the SPENDING TRANSACTION itself:
//! `redeem_escrow_bound` binds outputs[0]'s amount AND scriptPublicKey (plus "exactly one
//! output", the skim defense), so a spend that pays the wrong party, skims to a second
//! output, or pays the wrong amount is CONSENSUS-INVALID even with a perfectly valid
//! signature. That property - "the covenant controls where the money goes, not just who
//! moves it" - is what makes the table model's covenant-routed protocol fee possible.
//!
//! RISK PROFILE (different from the rest of the suite, by design contained):
//!   - The introspection opcodes (0xb4/0xb9/0xbe/0xc2/0xc3) are raw-byte spliced; the
//!     vendored engine cannot execute them, so the only pre-chain oracles are the unit
//!     tests + the on-chain golden vector (spend 0e10765e..., spec section 4).
//!   - The network fee is BAKED into the redeem (outputs[0].amount == input - fee), so it
//!     cannot adapt after deploy. BAKED_FEE_SOMPI is set far above the node's observed
//!     policy; if it were ever insufficient, the bound branch would be unspendable...
//!   - ...which is why the deploy uses the builder's CSV REFUND TAIL as the escape hatch:
//!     after MIN_SEQ (~40s of UTXO age) the stake is reclaimable through proven standard
//!     opcodes regardless of what the bound branches do. Nothing can strand.
//!
//! The e2e (party_a = wallet 1, party_b = wallet 2, refund = wallet 1):
//!   LOCK             stake into the bound escrow P2SH.
//!   REDIRECT-REJECT  branch-A spend, VALID signature, but outputs[0] pays wallet 2 -
//!                    only the SPK bind can fail. Consensus must refuse.
//!   SKIM-REJECT      branch-A spend, valid signature, correct recipient, but TWO outputs
//!                    - only the exactly-one-output bind can fail. Consensus must refuse.
//!   VALID-SPEND      outputs[0] = (input - baked fee) to wallet 1 - accepted.
//! All rejections must be script-caused (fee complaints = INCONCLUSIVE, never a pass).
//! A green run is the evidence `COVEX_KIP10_BOUND_ENABLED` was waiting for.

use super::covenant_onchain_mainnet::{
    explorer_tx, required_fee_from_err, EXPLORER_ADDR, STAKE_SOMPI,
};
use super::covenant_onchain_suite::{
    assert_script_reject, ctx, deploy, p2pk_addr, sig_push, spend_p2sh, xonly,
};
use super::*;

/// Baked network fee for the bound spend (script-enforced: outputs[0].amount must equal
/// input - THIS). The node's observed policy needs ~180k for this tx shape; 600k is a
/// deliberate 3x margin because this value cannot be renegotiated after deploy.
const BAKED_FEE_SOMPI: u64 = 600_000;
/// Refund maturity (~40s at 10 bps): short, because in THIS test the refund tail is the
/// escape hatch for a mis-baked bound branch, not a production silence timeout.
const MIN_SEQ: u64 = 400;

#[tokio::test]
#[ignore]
async fn mainnet_covenant_kip10_bound_redirect_reject_then_claim() {
    let Some(c) = ctx().await else { return };
    let Some(kp2) = c.kp2 else {
        eprintln!(
            "SKIP: COVEX_DEV_WALLET_2_KEY not configured (the redirect target must be OUR wallet)"
        );
        return;
    };
    let x2 = xonly(&kp2);
    let addr2 = p2pk_addr(&x2);
    let redeem = redeem_escrow_bound(&c.x1, &x2, BAKED_FEE_SOMPI, MIN_SEQ, &c.x1)
        .expect("escrow_bound redeem");
    let p2sh = p2sh_address(&redeem, Prefix::Mainnet).expect("p2sh");
    eprintln!("covenant: KIP-10 escrow_bound (baked fee {BAKED_FEE_SOMPI}, refund CSV {MIN_SEQ})");
    eprintln!("p2sh: {p2sh}");
    eprintln!("  explorer: {EXPLORER_ADDR}/{p2sh}");
    eprintln!("RECOVERY redeem (hex): {}", hex::encode(&redeem));
    eprintln!(
        "ESCAPE HATCH: if anything below fails, the stake is reclaimable ~40s after deploy \
         via the TUI [s] sweeper with selectors 'false,false' and sequence {MIN_SEQ} (no secret)."
    );

    // ---- LOCK ----
    let (txid, fund_fee, entry) =
        deploy(&c.client, &c.kp1, &c.addr1, &redeem, STAKE_SOMPI, "[kip10]").await;
    let ins = [(txid, 0u32, entry.0, entry.1, entry.2)];
    let bound_out = entry.0 - BAKED_FEE_SOMPI;
    // Branch A satisfier: [sig][OP_TRUE]. SIG_HASH_ALL commits to the outputs, so each
    // attempt below signs its own (different) transaction.
    let wit_a = |i: usize, s: &SignableTransaction| -> BResult<Vec<u8>> {
        let mut w = sig_push(s, i, &c.kp1)?;
        w.push(OpTrue);
        Ok(w)
    };

    // ---- REDIRECT-REJECT: valid sig, correct amount, WRONG recipient (wallet 2). ----
    // The amount bind passes (same input - fee), the count bind passes (one output);
    // ONLY OpTxOutputSpk vs the baked P2PK(wallet 1) bytes can fail this spend.
    eprintln!("[kip10] REDIRECT: branch-A spend paying wallet 2 (must fail on the SPK bind)...");
    let redirect = spend_p2sh(
        &c.client,
        &redeem,
        &ins,
        &[(addr2.clone(), bound_out)],
        0,
        0,
        1,
        &wit_a,
    )
    .await;
    match redirect {
        Err(e) => assert_script_reject("[kip10] REDIRECT", &e),
        Ok(id) => panic!(
            "BINDING FAILURE: redirected payout ACCEPTED as {id} ({}) - funds went to our \
             wallet 2, but the output binding did NOT enforce; do NOT enable \
             COVEX_KIP10_BOUND_ENABLED",
            explorer_tx(&id)
        ),
    }

    // ---- SKIM-REJECT: valid sig, right recipient, but a SECOND output skims. ----
    // Only OpTxOutputCount==1 can fail this one (amounts still sum to input - fee).
    eprintln!("[kip10] SKIM: branch-A spend with a second 0.02-KAS output (must fail on the count bind)...");
    let skim = spend_p2sh(
        &c.client,
        &redeem,
        &ins,
        &[
            (c.addr1.clone(), bound_out - 2_000_000),
            (addr2.clone(), 2_000_000),
        ],
        0,
        0,
        1,
        &wit_a,
    )
    .await;
    match skim {
        Err(e) => assert_script_reject("[kip10] SKIM", &e),
        Ok(id) => panic!(
            "BINDING FAILURE: skimmed payout ACCEPTED as {id} - the exactly-one-output \
             defense did NOT enforce; do NOT enable COVEX_KIP10_BOUND_ENABLED"
        ),
    }

    // ---- VALID-SPEND: exactly what the covenant demands. ----
    eprintln!("[kip10] CLAIM: bound payout outputs[0] = {bound_out} sompi to wallet 1...");
    let claim = spend_p2sh(
        &c.client,
        &redeem,
        &ins,
        &[(c.addr1.clone(), bound_out)],
        0,
        0,
        1,
        &wit_a,
    )
    .await;
    let claim_txid = match claim {
        Ok(id) => id,
        Err(e) if required_fee_from_err(&e).is_some() => panic!(
            "BAKED FEE TOO LOW for the node's policy ({e}) - the bound branch cannot pay \
             more by construction. Recover the stake via the refund branch (TUI [s], \
             selectors 'false,false', sequence {MIN_SEQ}, after ~40s), then raise \
             BAKED_FEE_SOMPI and redeploy."
        ),
        Err(e) => panic!(
            "the BOUND claim must be accepted, but: {e} - recover via the refund branch \
             (TUI [s], selectors 'false,false', sequence {MIN_SEQ}, after ~40s)"
        ),
    };
    eprintln!("[kip10] CLAIM txid = {claim_txid}");
    eprintln!("        explorer  = {}", explorer_tx(&claim_txid));

    eprintln!("================ KIP-10 OUTPUT BINDING: PASS ================");
    eprintln!(" covenant      : escrow_bound (output amount + SPK + count enforced by consensus)");
    eprintln!(" p2sh          : {p2sh}");
    eprintln!(" lock txid     : {txid} ({})", explorer_tx(&txid));
    eprintln!(" redirect      : REJECTED by the script (wrong-recipient payout impossible)");
    eprintln!(" skim          : REJECTED by the script (second output impossible)");
    eprintln!(
        " bound claim   : {claim_txid} ({})",
        explorer_tx(&claim_txid)
    );
    eprintln!(
        " fees          : {} sompi total",
        fund_fee + BAKED_FEE_SOMPI
    );
    eprintln!(" gate evidence : the lock->redirect-reject->valid-spend e2e demanded by");
    eprintln!("                 COVEX_KIP10_BOUND_ENABLED has now run green on mainnet.");
    eprintln!("=============================================================");
}
