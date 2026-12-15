//! FAMILY B - hash-based commit-reveal covenants (no new trust), the second roster
//! family of the covenant expansion track. MAINNET-ONLY and MANUAL-ONLY, run from
//! covenant/tui.sh. Every test deploys a small stake, proves the node script-REJECTS
//! the spend that must fail, then claims the stake back. Fee complaints are retried
//! away and NEVER count as proof. None of these rounds needs a maturity wait: every
//! reject here is hash-, sum- or key-caused, and the CSV refund tails (each kind's
//! escape hatch) carry engine proofs.
//!
//! The five kinds:
//!   oracle selector    k outcome branches (k=3 here), each gated on its own
//!                      commit-reveal preimage AND its winner's key; CSV refund tail.
//!   equivocation slash the bond dies if BOTH outcome preimages ever exist - that is
//!                      the definition of oracle equivocation. The slash branch has no
//!                      key ON PURPOSE (any observer can execute it) - see the caveat.
//!   routed htlc        the HTLC shape hashed with OpSHA256 and refunded by CSV delta,
//!                      the single-hop unit of decreasing-delta routed payments.
//!   puzzle bounty      pays whoever reveals the preimage - see the caveat below.
//!   oracle consensus   any 2 of 3 committee preimages + the winner's key; bool sum
//!                      via OpAdd, no byte-concatenation opcode anywhere.
//!
//! THE SNIPE CAVEAT (stated verbatim in the banner and receipt of the two keyless
//! kinds): MEMPOOL-SNIPEABLE BY DESIGN - the claim branch carries no key, so a mempool
//! observer can copy a revealed preimage into a spend of their own; introspection
//! cannot prevent that, because the claimer picks their own outputs. The covenant
//! guarantees the poster's commitment is enforced, not who ends up holding the claim.
//!
//! RECOVERY lines print before any KAS moves, always. Refund/reclaim selectors for the
//! [s] sweep: selector kinds 'false,false,false' (k=3 tail), slash/bounty/routed
//! 'false', consensus 'false' - each with the input sequence set to the printed CSV
//! delta once the UTXO has aged.

use super::covenant_onchain_mainnet::{explorer_tx, CLAIM_FEE_SOMPI, STAKE_SOMPI};
use super::covenant_onchain_suite::{
    assert_script_reject, ctx, deploy, push_data, sig_push, spend_adaptive, xonly,
};
use super::*;
use sha2::{Digest, Sha256};

const SNIPE_CAVEAT: &str = "MEMPOOL-SNIPEABLE BY DESIGN - the claim branch carries no \
key, so a mempool observer can copy a revealed preimage into a spend of their own; \
introspection cannot prevent that, because the claimer picks their own outputs. The \
covenant guarantees the poster's commitment is enforced, not who ends up holding the \
claim.";

fn throwaway_keypair() -> secp256k1::Keypair {
    let secp = secp256k1::Secp256k1::new();
    let sk: [u8; 32] = rand::random();
    secp256k1::Keypair::from_seckey_slice(&secp, &sk).expect("throwaway key")
}

/// Machine-readable receipt, mirroring the family A block (non-fatal on error).
fn write_receipt(kind: &str, body: serde_json::Value) {
    let Ok(dir) = std::env::var("COVEX_ONCHAIN_RECEIPT_DIR") else {
        eprintln!("receipt NOT written (COVEX_ONCHAIN_RECEIPT_DIR unset) - txids are all above");
        return;
    };
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let path = std::path::Path::new(&dir).join(format!("mainnet-{kind}-{ts}.json"));
    match std::fs::create_dir_all(&dir)
        .and_then(|_| std::fs::write(&path, serde_json::to_vec_pretty(&body).unwrap()))
    {
        Ok(_) => eprintln!("receipt written: {}", path.display()),
        Err(e) => eprintln!("receipt NOT written ({e}) - txids are all above"),
    }
}

// ─────────────────── B1. N-ARY ORACLE SELECTOR (k=3) ───────────────────
/// Proof: with branch 2's secret publicly revealed, an attacker key is script-rejected
/// on that branch (a revealed secret alone never claims), then branch 2's real winner
/// (wallet 1) claims. Branches 1 and 3 belong to throwaway pubkeys; the CSV refund
/// tail (engine-proven) is wallet 1's escape hatch.
#[tokio::test]
#[ignore]
async fn mainnet_covenant_oracle_selector_wrongkey_reject_then_claim() {
    let Some(c) = ctx().await else { return };
    let s2: [u8; 32] = rand::random();
    let secrets: [[u8; 32]; 3] = [rand::random(), s2, rand::random()];
    let hs = [
        blake2b256(&secrets[0]),
        blake2b256(&secrets[1]),
        blake2b256(&secrets[2]),
    ];
    let ws = [
        xonly(&throwaway_keypair()),
        c.x1,
        xonly(&throwaway_keypair()),
    ];
    let min_seq: u64 = 400;
    let redeem = redeem_nary_oracle_selector(&hs, &ws, min_seq, &c.x1).expect("redeem");
    eprintln!(
        "covenant: oracle selector k=3 (branch 2 = wallet 1) | p2sh {}",
        p2sh_address(&redeem, Prefix::Mainnet).unwrap()
    );
    eprintln!("RECOVERY redeem (hex): {}", hex::encode(&redeem));
    eprintln!("RECOVERY selectors: 'false,false,false' with sequence {min_seq} once aged");
    let (txid, fund_fee, entry) = deploy(
        &c.client,
        &c.kp1,
        &c.addr1,
        &redeem,
        STAKE_SOMPI,
        "[selector]",
    )
    .await;
    let ins = [(txid, 0, entry.0, entry.1, entry.2)];
    let mut fee = CLAIM_FEE_SOMPI;
    // Branch 2 satisfier: sig, preimage, inner OpTrue, one outer OpFalse.
    let attacker = throwaway_keypair();
    let wrong = spend_adaptive(
        &c.client,
        &redeem,
        &ins,
        &c.addr1,
        0,
        0,
        1,
        &mut fee,
        &|i, s| {
            let mut w = sig_push(s, i, &attacker)?;
            w.extend(push_data(&s2)?);
            w.push(OpTrue);
            w.push(OpFalse);
            Ok(w)
        },
    )
    .await;
    match wrong {
        Err(e) => assert_script_reject("[selector] revealed secret + attacker key", &e),
        Ok(id) => panic!("CONSENSUS FAILURE: attacker claim accepted as {id}"),
    }
    let claim = spend_adaptive(
        &c.client,
        &redeem,
        &ins,
        &c.addr1,
        0,
        0,
        1,
        &mut fee,
        &|i, s| {
            let mut w = sig_push(s, i, &c.kp1)?;
            w.extend(push_data(&s2)?);
            w.push(OpTrue);
            w.push(OpFalse);
            Ok(w)
        },
    )
    .await
    .expect("branch 2 winner claim MUST be accepted");
    eprintln!(
        "[selector] CLAIM txid = {claim}\n        explorer = {}",
        explorer_tx(&claim)
    );
    write_receipt(
        "oracle-selector",
        serde_json::json!({
            "kind": "nary_oracle_selector", "branches": 3,
            "p2sh_redeem_hex": hex::encode(&redeem), "min_sequence": min_seq,
            "deploy_txid": txid.to_string(), "deploy_explorer": explorer_tx(&txid),
            "revealed_secret_attacker_reject": "script-caused (nothing on-chain)",
            "claim_txid": claim.to_string(), "claim_explorer": explorer_tx(&claim),
            "fees_sompi": fund_fee + fee,
        }),
    );
    eprintln!("[selector] PASS - fees {} sompi", fund_fee + fee);
}

// ─────────────────── B2. EQUIVOCATION-SLASHING BOND ───────────────────
/// Proof: a slash with only ONE real preimage is script-rejected (one revealed secret
/// is normal resolution, not equivocation); a slash presenting BOTH preimages is
/// accepted and the bond lands with the reporter (wallet 1). The poster's CSV reclaim
/// is the engine-proven escape hatch.
#[tokio::test]
#[ignore]
async fn mainnet_covenant_equivocation_slash_reject_then_slash() {
    let Some(c) = ctx().await else { return };
    let s_a: [u8; 32] = rand::random();
    let s_b: [u8; 32] = rand::random();
    let h_a = blake2b256(&s_a);
    let h_b = blake2b256(&s_b);
    let min_seq: u64 = 400;
    let redeem = redeem_equivocation_slash(&h_a, &h_b, min_seq, &c.x1).expect("redeem");
    eprintln!(
        "covenant: equivocation slash bond | p2sh {}",
        p2sh_address(&redeem, Prefix::Mainnet).unwrap()
    );
    eprintln!("CAVEAT: {SNIPE_CAVEAT}");
    eprintln!("RECOVERY redeem (hex): {}", hex::encode(&redeem));
    eprintln!("RECOVERY selectors: 'false' with sequence {min_seq} once aged (poster reclaim)");
    let (txid, fund_fee, entry) =
        deploy(&c.client, &c.kp1, &c.addr1, &redeem, STAKE_SOMPI, "[slash]").await;
    let ins = [(txid, 0, entry.0, entry.1, entry.2)];
    let mut fee = CLAIM_FEE_SOMPI;
    let bogus: [u8; 32] = rand::random();
    let partial = spend_adaptive(
        &c.client,
        &redeem,
        &ins,
        &c.addr1,
        0,
        0,
        0,
        &mut fee,
        &|_i, _s| {
            let mut w = push_data(&bogus)?;
            w.extend(push_data(&s_a)?);
            w.push(OpTrue);
            Ok(w)
        },
    )
    .await;
    match partial {
        Err(e) => assert_script_reject("[slash] single-preimage slash", &e),
        Ok(id) => panic!("CONSENSUS FAILURE: single-preimage slash accepted as {id}"),
    }
    let slash = spend_adaptive(
        &c.client,
        &redeem,
        &ins,
        &c.addr1,
        0,
        0,
        0,
        &mut fee,
        &|_i, _s| {
            let mut w = push_data(&s_b)?;
            w.extend(push_data(&s_a)?);
            w.push(OpTrue);
            Ok(w)
        },
    )
    .await
    .expect("the both-preimages slash MUST be accepted");
    eprintln!(
        "[slash] SLASH txid = {slash}\n        explorer = {}",
        explorer_tx(&slash)
    );
    write_receipt(
        "equivocation-slash",
        serde_json::json!({
            "kind": "equivocation_slash", "caveat": SNIPE_CAVEAT,
            "p2sh_redeem_hex": hex::encode(&redeem), "min_sequence": min_seq,
            "deploy_txid": txid.to_string(), "deploy_explorer": explorer_tx(&txid),
            "single_preimage_reject": "script-caused (nothing on-chain)",
            "slash_txid": slash.to_string(), "slash_explorer": explorer_tx(&slash),
            "reporter": "dev wallet 1",
            "fees_sompi": fund_fee + fee,
        }),
    );
    eprintln!("[slash] PASS - fees {} sompi", fund_fee + fee);
}

// ─────────────────── B3. ROUTED HTLC HOP (OpSHA256 + CSV refund) ───────────────────
/// Proof: a forged preimage is script-rejected on the SHA256 hashlock, then the
/// receiver (wallet 1) claims with the real preimage. The sender's CSV refund is the
/// engine-proven escape hatch; multi-hop safety comes from deploying hops with
/// DECREASING deltas toward the receiver.
#[tokio::test]
#[ignore]
async fn mainnet_covenant_routed_htlc_forged_reject_then_claim() {
    let Some(c) = ctx().await else { return };
    let secret: [u8; 32] = rand::random();
    let h: [u8; 32] = Sha256::digest(secret).into();
    let min_seq: u64 = 400;
    let sender_x = match &c.kp2 {
        Some(k2) => xonly(k2),
        None => xonly(&throwaway_keypair()),
    };
    let redeem = redeem_routed_htlc(&h, &c.x1, min_seq, &sender_x).expect("redeem");
    eprintln!(
        "covenant: routed htlc hop (SHA256, CSV {min_seq}) | p2sh {}",
        p2sh_address(&redeem, Prefix::Mainnet).unwrap()
    );
    eprintln!("RECOVERY preimage (hex): {}", hex::encode(secret));
    eprintln!("RECOVERY redeem   (hex): {}", hex::encode(&redeem));
    eprintln!("RECOVERY selectors: 'true' with the preimage (receiver claim, wallet 1)");
    let (txid, fund_fee, entry) = deploy(
        &c.client,
        &c.kp1,
        &c.addr1,
        &redeem,
        STAKE_SOMPI,
        "[routed]",
    )
    .await;
    let ins = [(txid, 0, entry.0, entry.1, entry.2)];
    let mut fee = CLAIM_FEE_SOMPI;
    let forged: [u8; 32] = rand::random();
    let wrong = spend_adaptive(
        &c.client,
        &redeem,
        &ins,
        &c.addr1,
        0,
        0,
        1,
        &mut fee,
        &|i, s| {
            let mut w = sig_push(s, i, &c.kp1)?;
            w.extend(push_data(&forged)?);
            w.push(OpTrue);
            Ok(w)
        },
    )
    .await;
    match wrong {
        Err(e) => assert_script_reject("[routed] forged preimage", &e),
        Ok(id) => panic!("CONSENSUS FAILURE: forged-preimage claim accepted as {id}"),
    }
    let claim = spend_adaptive(
        &c.client,
        &redeem,
        &ins,
        &c.addr1,
        0,
        0,
        1,
        &mut fee,
        &|i, s| {
            let mut w = sig_push(s, i, &c.kp1)?;
            w.extend(push_data(&secret)?);
            w.push(OpTrue);
            Ok(w)
        },
    )
    .await
    .expect("the receiver claim MUST be accepted");
    eprintln!(
        "[routed] CLAIM txid = {claim}\n        explorer = {}",
        explorer_tx(&claim)
    );
    write_receipt(
        "routed-htlc",
        serde_json::json!({
            "kind": "routed_htlc", "hash": "sha256",
            "p2sh_redeem_hex": hex::encode(&redeem), "min_sequence": min_seq,
            "deploy_txid": txid.to_string(), "deploy_explorer": explorer_tx(&txid),
            "forged_preimage_reject": "script-caused (nothing on-chain)",
            "claim_txid": claim.to_string(), "claim_explorer": explorer_tx(&claim),
            "fees_sompi": fund_fee + fee,
        }),
    );
    eprintln!("[routed] PASS - fees {} sompi", fund_fee + fee);
}

// ─────────────────── B4. OPEN PUZZLE BOUNTY ───────────────────
/// Proof: a wrong preimage is script-rejected, the real preimage claims with no key
/// anywhere in the witness. The banner and receipt carry the snipe caveat verbatim -
/// the tool's limit is the tool's confession.
#[tokio::test]
#[ignore]
async fn mainnet_covenant_puzzle_bounty_wrong_preimage_reject_then_claim() {
    let Some(c) = ctx().await else { return };
    let secret: [u8; 32] = rand::random();
    let h = blake2b256(&secret);
    let min_seq: u64 = 400;
    let redeem = redeem_open_puzzle_bounty(&h, min_seq, &c.x1).expect("redeem");
    eprintln!(
        "covenant: open puzzle bounty | p2sh {}",
        p2sh_address(&redeem, Prefix::Mainnet).unwrap()
    );
    eprintln!("CAVEAT: {SNIPE_CAVEAT}");
    eprintln!("RECOVERY preimage (hex): {}", hex::encode(secret));
    eprintln!("RECOVERY redeem   (hex): {}", hex::encode(&redeem));
    eprintln!("RECOVERY selectors: 'false' with sequence {min_seq} once aged (poster reclaim)");
    let (txid, fund_fee, entry) = deploy(
        &c.client,
        &c.kp1,
        &c.addr1,
        &redeem,
        STAKE_SOMPI,
        "[bounty]",
    )
    .await;
    let ins = [(txid, 0, entry.0, entry.1, entry.2)];
    let mut fee = CLAIM_FEE_SOMPI;
    let bogus: [u8; 32] = rand::random();
    let wrong = spend_adaptive(
        &c.client,
        &redeem,
        &ins,
        &c.addr1,
        0,
        0,
        0,
        &mut fee,
        &|_i, _s| {
            let mut w = push_data(&bogus)?;
            w.push(OpTrue);
            Ok(w)
        },
    )
    .await;
    match wrong {
        Err(e) => assert_script_reject("[bounty] wrong preimage", &e),
        Ok(id) => panic!("CONSENSUS FAILURE: wrong-preimage claim accepted as {id}"),
    }
    let claim = spend_adaptive(
        &c.client,
        &redeem,
        &ins,
        &c.addr1,
        0,
        0,
        0,
        &mut fee,
        &|_i, _s| {
            let mut w = push_data(&secret)?;
            w.push(OpTrue);
            Ok(w)
        },
    )
    .await
    .expect("the revealed-preimage claim MUST be accepted");
    eprintln!(
        "[bounty] CLAIM txid = {claim}\n        explorer = {}",
        explorer_tx(&claim)
    );
    write_receipt(
        "puzzle-bounty",
        serde_json::json!({
            "kind": "open_puzzle_bounty", "caveat": SNIPE_CAVEAT,
            "p2sh_redeem_hex": hex::encode(&redeem), "min_sequence": min_seq,
            "deploy_txid": txid.to_string(), "deploy_explorer": explorer_tx(&txid),
            "wrong_preimage_reject": "script-caused (nothing on-chain)",
            "claim_txid": claim.to_string(), "claim_explorer": explorer_tx(&claim),
            "fees_sompi": fund_fee + fee,
        }),
    );
    eprintln!("[bounty] PASS - fees {} sompi", fund_fee + fee);
}

// ─────────────────── B5. TWO-OF-THREE ORACLE CONSENSUS ───────────────────
/// Proof: a claim carrying only ONE real committee preimage is script-rejected by the
/// bool-sum gate, then the same claim with TWO real preimages is accepted with the
/// winner's (wallet 1) signature. The CSV refund tail is the engine-proven escape
/// hatch for a silent committee.
#[tokio::test]
#[ignore]
async fn mainnet_covenant_oracle_consensus_1of3_reject_then_2of3_claim() {
    let Some(c) = ctx().await else { return };
    let s1: [u8; 32] = rand::random();
    let s2: [u8; 32] = rand::random();
    let s3: [u8; 32] = rand::random();
    let h1 = blake2b256(&s1);
    let h2 = blake2b256(&s2);
    let h3 = blake2b256(&s3);
    let dummy: [u8; 32] = [0u8; 32];
    let min_seq: u64 = 400;
    let redeem =
        redeem_oracle_consensus_2of3(&h1, &h2, &h3, &c.x1, min_seq, &c.x1).expect("redeem");
    eprintln!(
        "covenant: oracle consensus 2-of-3 | p2sh {}",
        p2sh_address(&redeem, Prefix::Mainnet).unwrap()
    );
    eprintln!("RECOVERY redeem (hex): {}", hex::encode(&redeem));
    eprintln!("RECOVERY selectors: 'false' with sequence {min_seq} once aged (refund tail)");
    let (txid, fund_fee, entry) = deploy(
        &c.client,
        &c.kp1,
        &c.addr1,
        &redeem,
        STAKE_SOMPI,
        "[consensus]",
    )
    .await;
    let ins = [(txid, 0, entry.0, entry.1, entry.2)];
    let mut fee = CLAIM_FEE_SOMPI;
    // 1 of 3: sig, dummy, dummy, s1, OpTrue (p1 consumed first).
    let one = spend_adaptive(
        &c.client,
        &redeem,
        &ins,
        &c.addr1,
        0,
        0,
        1,
        &mut fee,
        &|i, s| {
            let mut w = sig_push(s, i, &c.kp1)?;
            w.extend(push_data(&dummy)?);
            w.extend(push_data(&dummy)?);
            w.extend(push_data(&s1)?);
            w.push(OpTrue);
            Ok(w)
        },
    )
    .await;
    match one {
        Err(e) => assert_script_reject("[consensus] 1-of-3 preimages", &e),
        Ok(id) => panic!("CONSENSUS FAILURE: 1-of-3 claim accepted as {id}"),
    }
    // 2 of 3: preimages 1 and 3 (slots 2 gets the dummy).
    let claim = spend_adaptive(
        &c.client,
        &redeem,
        &ins,
        &c.addr1,
        0,
        0,
        1,
        &mut fee,
        &|i, s| {
            let mut w = sig_push(s, i, &c.kp1)?;
            w.extend(push_data(&s3)?);
            w.extend(push_data(&dummy)?);
            w.extend(push_data(&s1)?);
            w.push(OpTrue);
            Ok(w)
        },
    )
    .await
    .expect("the 2-of-3 claim MUST be accepted");
    eprintln!(
        "[consensus] CLAIM txid = {claim}\n        explorer = {}",
        explorer_tx(&claim)
    );
    write_receipt(
        "oracle-consensus",
        serde_json::json!({
            "kind": "oracle_consensus_2of3",
            "p2sh_redeem_hex": hex::encode(&redeem), "min_sequence": min_seq,
            "deploy_txid": txid.to_string(), "deploy_explorer": explorer_tx(&txid),
            "one_of_three_reject": "script-caused (nothing on-chain)",
            "claim_txid": claim.to_string(), "claim_explorer": explorer_tx(&claim),
            "fees_sompi": fund_fee + fee,
        }),
    );
    eprintln!("[consensus] PASS - fees {} sompi", fund_fee + fee);
}
