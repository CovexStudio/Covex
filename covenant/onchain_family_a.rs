//! FAMILY A - key-and-time covenants (CLTV, CSV, multisig; NO introspection), the first
//! roster family of the covenant expansion track. MAINNET-ONLY and MANUAL-ONLY, run from
//! covenant/tui.sh like the rest of the suite. Every test follows the established shape:
//! deploy a small stake, prove the node script-REJECTS the spend that must fail, then
//! claim the stake back. Fee complaints are retried away and NEVER count as proof.
//!
//! The five kinds and the two refund debts:
//!   timedecay ladder   3 keys: all-of-3 anytime, 2-of-3 after H1, 1-of-3 after H2. The
//!                      deepest rung (single key after H2) is the standard-opcode escape
//!                      hatch - nothing can strand.
//!   inheritance ladder owner key anytime; 2-of-3 heirs after T1; executor after T2. [2W]
//!   cosigner escape    2-of-2 user+cosigner anytime OR user alone once the UTXO ages
//!                      past a CSV delta - the solo branch IS the escape hatch. [2W]
//!   vesting tranches   two tranches, each `OpIf <clawback> OpCheckSig OpElse <unlock>
//!                      CLTV <beneficiary> OpCheckSig OpEndIf` (the switch shape deployed
//!                      in the vesting pattern): tranche 1 is clawed back BEFORE unlock,
//!                      tranche 2 is claimed by the beneficiary AFTER unlock.
//!   cancelable payment sender may revoke until the receiver claims after T (the switch
//!                      shape again, honestly documented: script logic cannot express
//!                      "only before T", so revoke stays possible after T until claimed).
//!   refund debts       the HTLC CLTV refund branch and the binary select CSV refund
//!                      branch have engine proofs but had never been SPENT on mainnet.
//!                      The two debt tests below close that gap with receipts.
//!
//! RECOVERY lines print before any KAS moves, always. Branch selectors for the [s] sweep:
//!   ladder kinds: "" = rung 0 (all keys / owner), "true,false" = mid rung, "false,false"
//!   = deepest rung (single key; set the spend lock_time at or past its CLTV height).
//!   cosigner escape: "true" = cooperative 2-of-2, "false" = solo (set the sequence to the
//!   CSV delta once the UTXO has aged). switch-shaped kinds: "true" = clawback/sender,
//!   "false" = beneficiary/receiver after maturity. htlc: "false" = sender refund after
//!   CLTV. select: "false,false" = CSV refund tail.

use super::covenant_onchain_mainnet::{explorer_tx, CLAIM_FEE_SOMPI, STAKE_SOMPI};
use super::covenant_onchain_suite::{
    assert_script_reject, ctx, current_daa, deploy, sig_push, spend_adaptive, xonly,
};
use super::*;

fn throwaway_keypair() -> secp256k1::Keypair {
    let secp = secp256k1::Secp256k1::new();
    let sk: [u8; 32] = rand::random();
    secp256k1::Keypair::from_seckey_slice(&secp, &sk).expect("throwaway key")
}

/// Satisfier bytes (no p2sh framing - spend_p2sh adds it) for a ladder spend: the rung's
/// signatures in pubkey order, then the inner+outer branch selectors, outer pushed last.
/// Rung 0 = anytime, 1 = mid (spend lock_time >= its CLTV), 2 = deepest.
fn build_ladder_witness(
    s: &SignableTransaction,
    idx: usize,
    keypairs: &[secp256k1::Keypair],
    rung: u8,
) -> BResult<Vec<u8>> {
    let mut w: Vec<u8> = Vec::new();
    for kp in keypairs {
        w.extend(sig_push(s, idx, kp)?);
    }
    match rung {
        0 => w.push(OpTrue),
        1 => {
            w.push(OpTrue);
            w.push(OpFalse);
        }
        2 => {
            w.push(OpFalse);
            w.push(OpFalse);
        }
        other => return Err(format!("ladder rung must be 0, 1 or 2, got {other}")),
    }
    Ok(w)
}

/// Machine-readable receipt, mirroring the hashlock test's block (non-fatal on error).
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

// ─────────────────── A1. TIME-DECAY LADDER (3 keys, 3 rungs) ───────────────────
/// Proof: a mid-rung (2-of-3) claim BEFORE its CLTV height is script-rejected; the same
/// claim once the chain reaches H1 is accepted. The deepest rung (1-of-3 after H2) is the
/// escape hatch and is proven by the engine suite; one chain round proves the decay step.
#[tokio::test]
#[ignore]
async fn mainnet_covenant_timedecay_ladder_reject_then_claim() {
    let Some(c) = ctx().await else { return };
    let k2 = throwaway_keypair();
    let k3 = throwaway_keypair();
    let pks = [c.x1, xonly(&k2), xonly(&k3)];
    let now = current_daa(&c.client).await;
    let h1 = now + 400; // ~40s: 2-of-3 unlocks
    let h2 = now + 4000; // 1-of-3 unlocks (not awaited in this round)
    let redeem = redeem_timedecay_ladder(&pks, 3, 2, h1, 1, h2).expect("redeem");
    eprintln!(
        "covenant: timedecay ladder (3-of-3 now / 2-of-3 at {h1} / 1-of-3 at {h2}) | p2sh {}",
        p2sh_address(&redeem, Prefix::Mainnet).unwrap()
    );
    eprintln!("RECOVERY redeem (hex): {}", hex::encode(&redeem));
    eprintln!("RECOVERY selectors: 'false,false' after DAA {h2} with wallet 1 (deepest rung)");
    let (txid, fund_fee, entry) = deploy(
        &c.client,
        &c.kp1,
        &c.addr1,
        &redeem,
        STAKE_SOMPI,
        "[timedecay]",
    )
    .await;
    let ins = [(txid, 0, entry.0, entry.1, entry.2)];
    let mut fee = CLAIM_FEE_SOMPI;
    // Mid rung BEFORE H1: well-formed spend, only the chain height is wrong.
    let early = spend_adaptive(
        &c.client,
        &redeem,
        &ins,
        &c.addr1,
        h1,
        0,
        2,
        &mut fee,
        &|i, s| build_ladder_witness(s, i, &[c.kp1, k2], 1),
    )
    .await;
    match early {
        Err(e) => assert_script_reject("[timedecay] 2-of-3 before H1", &e),
        Ok(id) => panic!("CONSENSUS FAILURE: pre-H1 decay claim accepted as {id}"),
    }
    eprintln!("[timedecay] waiting for the chain to reach DAA {h1}...");
    while current_daa(&c.client).await < h1 + 10 {
        tokio::time::sleep(std::time::Duration::from_secs(5)).await;
    }
    let claim = spend_adaptive(
        &c.client,
        &redeem,
        &ins,
        &c.addr1,
        h1,
        0,
        2,
        &mut fee,
        &|i, s| build_ladder_witness(s, i, &[c.kp1, k2], 1),
    )
    .await
    .expect("post-H1 2-of-3 claim MUST be accepted");
    eprintln!(
        "[timedecay] CLAIM txid = {claim}\n        explorer = {}",
        explorer_tx(&claim)
    );
    write_receipt(
        "timedecay-ladder",
        serde_json::json!({
            "kind": "timedecay_ladder", "p2sh_redeem_hex": hex::encode(&redeem),
            "h1_daa": h1, "h2_daa": h2,
            "deploy_txid": txid.to_string(), "deploy_explorer": explorer_tx(&txid),
            "premature_mid_rung_reject": "script-caused (nothing on-chain)",
            "claim_txid": claim.to_string(), "claim_explorer": explorer_tx(&claim),
            "fees_sompi": fund_fee + fee,
        }),
    );
    eprintln!("[timedecay] PASS - fees {} sompi", fund_fee + fee);
}

// ─────────────────── A2. INHERITANCE LADDER (owner / heirs / executor) [2W] ───────────────────
/// Proof: the heirs' 2-of-3 claim BEFORE T1 is script-rejected; after T1 it is accepted.
/// Wallet 1 is heir 1 and the owner; wallet 2 is heir 2; heir 3 is a throwaway pubkey.
/// The executor rung (after T2) is the escape hatch, engine-proven.
#[tokio::test]
#[ignore]
async fn mainnet_covenant_inheritance_ladder_reject_then_claim() {
    let Some(c) = ctx().await else { return };
    let Some(kp2) = c.kp2 else {
        eprintln!("SKIP: COVEX_DEV_WALLET_2_KEY not configured (2-wallet test)");
        return;
    };
    let heir3 = throwaway_keypair();
    let heirs = [c.x1, xonly(&kp2), xonly(&heir3)];
    let now = current_daa(&c.client).await;
    let t1 = now + 400; // ~40s: heirs unlock
    let t2 = now + 4000; // executor fallback (not awaited)
    let redeem = redeem_inheritance_ladder(&c.x1, &heirs, 2, t1, &c.x1, t2).expect("redeem");
    eprintln!(
        "covenant: inheritance ladder (owner now / 2-of-3 heirs at {t1} / executor at {t2}) | p2sh {}",
        p2sh_address(&redeem, Prefix::Mainnet).unwrap()
    );
    eprintln!("RECOVERY redeem (hex): {}", hex::encode(&redeem));
    eprintln!("RECOVERY selectors: '' (owner rung, wallet 1, anytime)");
    let (txid, fund_fee, entry) = deploy(
        &c.client,
        &c.kp1,
        &c.addr1,
        &redeem,
        STAKE_SOMPI,
        "[inheritance]",
    )
    .await;
    let ins = [(txid, 0, entry.0, entry.1, entry.2)];
    let mut fee = CLAIM_FEE_SOMPI;
    let early = spend_adaptive(
        &c.client,
        &redeem,
        &ins,
        &c.addr1,
        t1,
        0,
        2,
        &mut fee,
        &|i, s| build_ladder_witness(s, i, &[c.kp1, kp2], 1),
    )
    .await;
    match early {
        Err(e) => assert_script_reject("[inheritance] heirs before T1", &e),
        Ok(id) => panic!("CONSENSUS FAILURE: pre-T1 heir claim accepted as {id}"),
    }
    eprintln!("[inheritance] waiting for the chain to reach DAA {t1}...");
    while current_daa(&c.client).await < t1 + 10 {
        tokio::time::sleep(std::time::Duration::from_secs(5)).await;
    }
    let claim = spend_adaptive(
        &c.client,
        &redeem,
        &ins,
        &c.addr1,
        t1,
        0,
        2,
        &mut fee,
        &|i, s| build_ladder_witness(s, i, &[c.kp1, kp2], 1),
    )
    .await
    .expect("post-T1 heirs claim MUST be accepted");
    eprintln!(
        "[inheritance] CLAIM txid = {claim}\n        explorer = {}",
        explorer_tx(&claim)
    );
    write_receipt(
        "inheritance-ladder",
        serde_json::json!({
            "kind": "inheritance_ladder", "p2sh_redeem_hex": hex::encode(&redeem),
            "t1_daa": t1, "t2_daa": t2,
            "deploy_txid": txid.to_string(), "deploy_explorer": explorer_tx(&txid),
            "premature_heirs_reject": "script-caused (nothing on-chain)",
            "claim_txid": claim.to_string(), "claim_explorer": explorer_tx(&claim),
            "fees_sompi": fund_fee + fee,
        }),
    );
    eprintln!("[inheritance] PASS - fees {} sompi", fund_fee + fee);
}

// ─────────────────── A3. COSIGNER ESCAPE HATCH [2W] ───────────────────
/// `OpIf <user> OpCheckSigVerify <cosigner> OpCheckSig OpElse <delta> CSV <user>
/// OpCheckSig OpEndIf`. Proof: the user's SOLO spend of the fresh UTXO is rejected (the
/// aging gate holds), then the cooperative 2-of-2 claim is accepted. The solo branch
/// after aging is the escape hatch, engine-proven.
#[tokio::test]
#[ignore]
async fn mainnet_covenant_cosigner_escape_reject_then_claim() {
    let Some(c) = ctx().await else { return };
    let Some(kp2) = c.kp2 else {
        eprintln!("SKIP: COVEX_DEV_WALLET_2_KEY not configured (2-wallet test)");
        return;
    };
    let min_seq: u64 = 400; // ~40s of UTXO age
    let redeem = redeem_cosigner_escape(&c.x1, &xonly(&kp2), min_seq).expect("redeem");
    eprintln!(
        "covenant: cosigner escape (2-of-2 now / user alone after {min_seq} age) | p2sh {}",
        p2sh_address(&redeem, Prefix::Mainnet).unwrap()
    );
    eprintln!("RECOVERY redeem (hex): {}", hex::encode(&redeem));
    eprintln!("RECOVERY selectors: 'false' with sequence {min_seq} once aged (wallet 1 alone)");
    let (txid, fund_fee, entry) = deploy(
        &c.client,
        &c.kp1,
        &c.addr1,
        &redeem,
        STAKE_SOMPI,
        "[cosigner]",
    )
    .await;
    let ins = [(txid, 0, entry.0, entry.1, entry.2)];
    let mut fee = CLAIM_FEE_SOMPI;
    // Solo escape on a FRESH UTXO: must die on the aging gate.
    let early = spend_adaptive(
        &c.client,
        &redeem,
        &ins,
        &c.addr1,
        0,
        min_seq,
        1,
        &mut fee,
        &|i, s| {
            let mut w = sig_push(s, i, &c.kp1)?;
            w.push(OpFalse);
            Ok(w)
        },
    )
    .await;
    match early {
        Err(e) => assert_script_reject("[cosigner] fresh solo escape", &e),
        Ok(id) => panic!("CONSENSUS FAILURE: un-aged solo escape accepted as {id}"),
    }
    // Cooperative 2-of-2: accepted immediately.
    let claim = spend_adaptive(
        &c.client,
        &redeem,
        &ins,
        &c.addr1,
        0,
        0,
        2,
        &mut fee,
        &|i, s| {
            let mut w = sig_push(s, i, &kp2)?; // cosigner sig (consumed second)
            w.extend(sig_push(s, i, &c.kp1)?); // user sig (consumed first)
            w.push(OpTrue);
            Ok(w)
        },
    )
    .await
    .expect("cooperative 2-of-2 claim MUST be accepted");
    eprintln!(
        "[cosigner] CLAIM txid = {claim}\n        explorer = {}",
        explorer_tx(&claim)
    );
    write_receipt(
        "cosigner-escape",
        serde_json::json!({
            "kind": "cosigner_escape", "p2sh_redeem_hex": hex::encode(&redeem),
            "min_sequence": min_seq,
            "deploy_txid": txid.to_string(), "deploy_explorer": explorer_tx(&txid),
            "fresh_solo_reject": "script-caused (nothing on-chain)",
            "claim_txid": claim.to_string(), "claim_explorer": explorer_tx(&claim),
            "fees_sompi": fund_fee + fee,
        }),
    );
    eprintln!("[cosigner] PASS - fees {} sompi", fund_fee + fee);
}

// ─────────────────── A4. VESTING TRANCHES (2 tranches, both branches proven) ───────────────────
/// Two UTXOs, each `OpIf <clawback> OpCheckSig OpElse <unlock> CLTV <beneficiary>
/// OpCheckSig OpEndIf`, with different unlock heights. Proof: the beneficiary's claim on
/// tranche 1 BEFORE unlock is script-rejected and the clawback key then reclaims it (the
/// clawback branch on-chain); the beneficiary claims tranche 2 AFTER its unlock (the
/// vesting branch on-chain). Wallet 1 plays both roles; a throwaway plays a wrong key.
/// Stakes are sized above the storage-mass floor.
#[tokio::test]
#[ignore]
async fn mainnet_covenant_vesting_tranches_reject_claw_claim() {
    let Some(c) = ctx().await else { return };
    let now = current_daa(&c.client).await;
    let unlock1 = now + 4000; // tranche 1: far unlock, clawed back before it
    let unlock2 = now + 400; // tranche 2: ~40s unlock, claimed by the beneficiary
    let tranche_stake: u64 = 2_100_000; // 0.021 KAS, above the ~0.02 relay floor
    let r1 = redeem_vesting_tranche(&c.x1, &c.x1, unlock1).expect("redeem t1");
    let r2 = redeem_vesting_tranche(&c.x1, &c.x1, unlock2).expect("redeem t2");
    eprintln!(
        "covenant: vesting tranches (unlock {unlock1} / {unlock2}) | p2sh {} / {}",
        p2sh_address(&r1, Prefix::Mainnet).unwrap(),
        p2sh_address(&r2, Prefix::Mainnet).unwrap()
    );
    eprintln!("RECOVERY redeem t1 (hex): {}", hex::encode(&r1));
    eprintln!("RECOVERY redeem t2 (hex): {}", hex::encode(&r2));
    eprintln!("RECOVERY selectors: 'true' (clawback key, anytime)");
    let (tx1, fee1, e1) = deploy(
        &c.client,
        &c.kp1,
        &c.addr1,
        &r1,
        tranche_stake,
        "[vesting t1]",
    )
    .await;
    let (tx2, fee2, e2) = deploy(
        &c.client,
        &c.kp1,
        &c.addr1,
        &r2,
        tranche_stake,
        "[vesting t2]",
    )
    .await;
    let ins1 = [(tx1, 0, e1.0, e1.1, e1.2)];
    let ins2 = [(tx2, 0, e2.0, e2.1, e2.2)];
    let mut fee = CLAIM_FEE_SOMPI;
    // Beneficiary tries tranche 1 long before its unlock: script-rejected.
    let early = spend_adaptive(
        &c.client,
        &r1,
        &ins1,
        &c.addr1,
        unlock1,
        0,
        1,
        &mut fee,
        &|i, s| {
            let mut w = sig_push(s, i, &c.kp1)?;
            w.push(OpFalse);
            Ok(w)
        },
    )
    .await;
    match early {
        Err(e) => assert_script_reject("[vesting] beneficiary before unlock", &e),
        Ok(id) => panic!("CONSENSUS FAILURE: pre-unlock vesting claim accepted as {id}"),
    }
    // Clawback reclaims tranche 1 immediately (the before-unlock branch, on-chain).
    let claw = spend_adaptive(
        &c.client,
        &r1,
        &ins1,
        &c.addr1,
        0,
        0,
        1,
        &mut fee,
        &|i, s| {
            let mut w = sig_push(s, i, &c.kp1)?;
            w.push(OpTrue);
            Ok(w)
        },
    )
    .await
    .expect("clawback MUST be accepted");
    eprintln!(
        "[vesting] CLAWBACK txid = {claw}\n        explorer = {}",
        explorer_tx(&claw)
    );
    // Beneficiary claims tranche 2 after its unlock (the vesting branch, on-chain).
    eprintln!("[vesting] waiting for the chain to reach DAA {unlock2}...");
    while current_daa(&c.client).await < unlock2 + 10 {
        tokio::time::sleep(std::time::Duration::from_secs(5)).await;
    }
    let mut fee_b = CLAIM_FEE_SOMPI;
    let vest = spend_adaptive(
        &c.client,
        &r2,
        &ins2,
        &c.addr1,
        unlock2,
        0,
        1,
        &mut fee_b,
        &|i, s| {
            let mut w = sig_push(s, i, &c.kp1)?;
            w.push(OpFalse);
            Ok(w)
        },
    )
    .await
    .expect("post-unlock beneficiary claim MUST be accepted");
    eprintln!(
        "[vesting] VEST txid = {vest}\n        explorer = {}",
        explorer_tx(&vest)
    );
    write_receipt(
        "vesting-tranches",
        serde_json::json!({
            "kind": "vesting_tranche", "tranche1_redeem_hex": hex::encode(&r1),
            "tranche2_redeem_hex": hex::encode(&r2),
            "unlock1_daa": unlock1, "unlock2_daa": unlock2,
            "deploy1_txid": tx1.to_string(), "deploy2_txid": tx2.to_string(),
            "premature_beneficiary_reject": "script-caused (nothing on-chain)",
            "clawback_txid": claw.to_string(), "clawback_explorer": explorer_tx(&claw),
            "vest_txid": vest.to_string(), "vest_explorer": explorer_tx(&vest),
            "fees_sompi": fee1 + fee2 + fee + fee_b,
        }),
    );
    eprintln!("[vesting] PASS - fees {} sompi", fee1 + fee2 + fee + fee_b);
}

// ─────────────────── A5. CANCELABLE PAYMENT ───────────────────
/// The switch shape with the roles reversed: the sender can revoke until the receiver
/// claims after T. Proof: the receiver's claim BEFORE T is script-rejected; the sender's
/// revoke is accepted. (After T both branches are live until one spends - documented, not
/// hidden: script logic cannot express "only before T".)
#[tokio::test]
#[ignore]
async fn mainnet_covenant_cancelable_payment_reject_then_revoke() {
    let Some(c) = ctx().await else { return };
    let now = current_daa(&c.client).await;
    let claim_daa = now + 4000; // receiver's claim opens here; the revoke lands well before
    let redeem = redeem_cancelable_payment(&c.x1, &c.x1, claim_daa).expect("redeem");
    eprintln!(
        "covenant: cancelable payment (receiver claims at {claim_daa}) | p2sh {}",
        p2sh_address(&redeem, Prefix::Mainnet).unwrap()
    );
    eprintln!("RECOVERY redeem (hex): {}", hex::encode(&redeem));
    eprintln!("RECOVERY selectors: 'true' (sender key, anytime)");
    let (txid, fund_fee, entry) = deploy(
        &c.client,
        &c.kp1,
        &c.addr1,
        &redeem,
        STAKE_SOMPI,
        "[cancelable]",
    )
    .await;
    let ins = [(txid, 0, entry.0, entry.1, entry.2)];
    let mut fee = CLAIM_FEE_SOMPI;
    let early = spend_adaptive(
        &c.client,
        &redeem,
        &ins,
        &c.addr1,
        claim_daa,
        0,
        1,
        &mut fee,
        &|i, s| {
            let mut w = sig_push(s, i, &c.kp1)?;
            w.push(OpFalse);
            Ok(w)
        },
    )
    .await;
    match early {
        Err(e) => assert_script_reject("[cancelable] receiver before T", &e),
        Ok(id) => panic!("CONSENSUS FAILURE: pre-T receiver claim accepted as {id}"),
    }
    let revoke = spend_adaptive(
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
            w.push(OpTrue);
            Ok(w)
        },
    )
    .await
    .expect("sender revoke MUST be accepted");
    eprintln!(
        "[cancelable] REVOKE txid = {revoke}\n        explorer = {}",
        explorer_tx(&revoke)
    );
    write_receipt(
        "cancelable-payment",
        serde_json::json!({
            "kind": "cancelable_payment", "p2sh_redeem_hex": hex::encode(&redeem),
            "claim_daa": claim_daa,
            "deploy_txid": txid.to_string(), "deploy_explorer": explorer_tx(&txid),
            "premature_receiver_reject": "script-caused (nothing on-chain)",
            "revoke_txid": revoke.to_string(), "revoke_explorer": explorer_tx(&revoke),
            "fees_sompi": fund_fee + fee,
        }),
    );
    eprintln!("[cancelable] PASS - fees {} sompi", fund_fee + fee);
}

// ─────────────────── A-DEBT 1. HTLC CLTV REFUND, SPENT ON MAINNET ───────────────────
/// The existing HTLC test proves forged-preimage reject + receiver claim; its CLTV refund
/// branch had never been exercised on-chain. Here the receiver never claims (their key is
/// a throwaway pubkey when wallet 2 is absent), the premature refund is script-rejected,
/// and the sender's post-maturity refund closes the debt.
#[tokio::test]
#[ignore]
async fn mainnet_covenant_refund_debt_htlc_cltv() {
    let Some(c) = ctx().await else { return };
    let receiver_x = match &c.kp2 {
        Some(k2) => xonly(k2),
        None => xonly(&throwaway_keypair()),
    };
    let secret: [u8; 32] = rand::random();
    let hash = blake2b256(&secret);
    let now = current_daa(&c.client).await;
    let lock_daa = now + 400; // ~40s until the sender's refund opens
    let redeem = redeem_htlc(&hash, &receiver_x, lock_daa, &c.x1).expect("redeem");
    eprintln!(
        "covenant: htlc refund debt (refund opens at {lock_daa}) | p2sh {}",
        p2sh_address(&redeem, Prefix::Mainnet).unwrap()
    );
    eprintln!("RECOVERY redeem (hex): {}", hex::encode(&redeem));
    eprintln!("RECOVERY selectors: 'false' with lock_time >= {lock_daa} (sender refund)");
    let (txid, fund_fee, entry) = deploy(
        &c.client,
        &c.kp1,
        &c.addr1,
        &redeem,
        STAKE_SOMPI,
        "[htlc-refund]",
    )
    .await;
    let ins = [(txid, 0, entry.0, entry.1, entry.2)];
    let mut fee = CLAIM_FEE_SOMPI;
    // Refund BEFORE the timelock: well-formed, only the height is wrong.
    let early = spend_adaptive(
        &c.client,
        &redeem,
        &ins,
        &c.addr1,
        lock_daa,
        0,
        1,
        &mut fee,
        &|i, s| {
            let mut w = sig_push(s, i, &c.kp1)?;
            w.push(OpFalse);
            Ok(w)
        },
    )
    .await;
    match early {
        Err(e) => assert_script_reject("[htlc-refund] premature refund", &e),
        Ok(id) => panic!("CONSENSUS FAILURE: pre-maturity refund accepted as {id}"),
    }
    eprintln!("[htlc-refund] waiting for the chain to reach DAA {lock_daa}...");
    while current_daa(&c.client).await < lock_daa + 10 {
        tokio::time::sleep(std::time::Duration::from_secs(5)).await;
    }
    let refund = spend_adaptive(
        &c.client,
        &redeem,
        &ins,
        &c.addr1,
        lock_daa,
        0,
        1,
        &mut fee,
        &|i, s| {
            let mut w = sig_push(s, i, &c.kp1)?;
            w.push(OpFalse);
            Ok(w)
        },
    )
    .await
    .expect("post-maturity CLTV refund MUST be accepted - this closes the catalog debt");
    eprintln!(
        "[htlc-refund] REFUND txid = {refund}\n        explorer = {}",
        explorer_tx(&refund)
    );
    write_receipt(
        "refund-debt-htlc",
        serde_json::json!({
            "kind": "htlc", "debt": "CLTV refund branch first mainnet spend",
            "p2sh_redeem_hex": hex::encode(&redeem), "lock_daa": lock_daa,
            "deploy_txid": txid.to_string(), "deploy_explorer": explorer_tx(&txid),
            "premature_refund_reject": "script-caused (nothing on-chain)",
            "refund_txid": refund.to_string(), "refund_explorer": explorer_tx(&refund),
            "fees_sompi": fund_fee + fee,
        }),
    );
    eprintln!("[htlc-refund] PASS - fees {} sompi", fund_fee + fee);
}

// ─────────────────── A-DEBT 2. BINARY SELECT CSV REFUND, SPENT ON MAINNET ───────────────────
/// The silent-oracle story: neither outcome secret is ever revealed, the fresh refund is
/// rejected by the aging gate, and once the UTXO ages past the CSV delta the refund key
/// reclaims through the tail branch (selectors false,false). Closes the second debt.
#[tokio::test]
#[ignore]
async fn mainnet_covenant_refund_debt_select_csv() {
    let Some(c) = ctx().await else { return };
    let s_a: [u8; 32] = rand::random();
    let s_b: [u8; 32] = rand::random();
    let h_a = blake2b256(&s_a);
    let h_b = blake2b256(&s_b);
    let w_a = xonly(&throwaway_keypair());
    let w_b = xonly(&throwaway_keypair());
    let min_seq: u64 = 400; // ~40s of UTXO age
    let redeem =
        redeem_binary_oracle_select(&h_a, &w_a, &h_b, &w_b, min_seq, &c.x1).expect("redeem");
    eprintln!(
        "covenant: select refund debt (CSV {min_seq}, no secret ever revealed) | p2sh {}",
        p2sh_address(&redeem, Prefix::Mainnet).unwrap()
    );
    eprintln!("RECOVERY redeem (hex): {}", hex::encode(&redeem));
    eprintln!("RECOVERY selectors: 'false,false' with sequence {min_seq} once aged");
    let (txid, fund_fee, entry) = deploy(
        &c.client,
        &c.kp1,
        &c.addr1,
        &redeem,
        STAKE_SOMPI,
        "[select-refund]",
    )
    .await;
    let ins = [(txid, 0, entry.0, entry.1, entry.2)];
    let mut fee = CLAIM_FEE_SOMPI;
    // Refund of the FRESH UTXO: must die on the aging gate.
    let early = spend_adaptive(
        &c.client,
        &redeem,
        &ins,
        &c.addr1,
        0,
        min_seq,
        1,
        &mut fee,
        &|i, s| {
            let mut w = sig_push(s, i, &c.kp1)?;
            w.push(OpFalse);
            w.push(OpFalse);
            Ok(w)
        },
    )
    .await;
    match early {
        Err(e) => assert_script_reject("[select-refund] fresh refund", &e),
        Ok(id) => panic!("CONSENSUS FAILURE: un-aged refund accepted as {id}"),
    }
    let mature_at = entry.1 + min_seq;
    eprintln!("[select-refund] waiting for the UTXO to age past DAA {mature_at}...");
    while current_daa(&c.client).await < mature_at + 10 {
        tokio::time::sleep(std::time::Duration::from_secs(5)).await;
    }
    let refund = spend_adaptive(
        &c.client,
        &redeem,
        &ins,
        &c.addr1,
        0,
        min_seq,
        1,
        &mut fee,
        &|i, s| {
            let mut w = sig_push(s, i, &c.kp1)?;
            w.push(OpFalse);
            w.push(OpFalse);
            Ok(w)
        },
    )
    .await
    .expect("aged CSV refund MUST be accepted - this closes the catalog debt");
    eprintln!(
        "[select-refund] REFUND txid = {refund}\n        explorer = {}",
        explorer_tx(&refund)
    );
    write_receipt(
        "refund-debt-select",
        serde_json::json!({
            "kind": "binary_oracle_select", "debt": "CSV refund tail first mainnet spend",
            "p2sh_redeem_hex": hex::encode(&redeem), "min_sequence": min_seq,
            "deploy_txid": txid.to_string(), "deploy_explorer": explorer_tx(&txid),
            "fresh_refund_reject": "script-caused (nothing on-chain)",
            "refund_txid": refund.to_string(), "refund_explorer": explorer_tx(&refund),
            "fees_sompi": fund_fee + fee,
        }),
    );
    eprintln!("[select-refund] PASS - fees {} sompi", fund_fee + fee);
}
