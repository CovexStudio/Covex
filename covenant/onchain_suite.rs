//! THE MAINNET COVENANT SUITE - one decisive on-chain proof per covenant kind, all
//! MAINNET-ONLY and MANUAL-ONLY (run from covenant/tui.sh). Every test follows the
//! hashlock proof's shape: deploy a small stake, prove the node REJECTS the spend that
//! must fail (wrong key / forged secret / too early / missing signature), then claim the
//! stake back to our own wallet. Fees adapt to the node's stated policy exactly like the
//! hashlock test (via `required_fee_from_err`), and a fee-caused rejection NEVER counts
//! as a covenant proof.
//!
//! Actors: dev wallet 1 is always the primary; tests marked (2-WALLET) also use dev
//! wallet 2 as the counterparty (counterparty B / co-signer / fee wallet) and SKIP loudly if
//! `COVEX_DEV_WALLET_2_KEY` is not configured. Where a "wrong key" is needed, a fresh
//! throwaway keypair plays the attacker - its spends must die on OpCheckSig.
//!
//! THE SELECT + THE TABLE (external oracle scheme): `redeem_binary_oracle_select` is the binary
//! market unit - branch A = reveal preimage of H_A + winner_a's signature, branch B
//! likewise for B, refund branch behind a CSV delay for a silent oracle. The commitment
//! scheme matches the external oracle service exactly: per-outcome secrets, hashlock
//! = blake2b256(secret), resolving = revealing the ONE winning secret; the revealed
//! secret alone must NOT let the losing key claim (that rejection is half the proof).
//! To pin a REAL external commitment instead of a self-committed one, export:
//!   COVEX_EXT_ORACLE_H_A / COVEX_EXT_ORACLE_H_B     (hex 32B outcome hashlocks from GET /api/hashlocks)
//!   COVEX_EXT_ORACLE_SECRET                (hex revealed secret from POST /api/resolve)
//!   COVEX_EXT_ORACLE_OUTCOME               ("a" or "b" - which outcome the secret resolves)
//! The table-model test is the pooled settlement: BOTH wallets stake into the same
//! market covenant (pool A + pool B UTXOs), the oracle reveals outcome A, and ONE atomic
//! settlement tx sweeps both pools to the winner with a 2% protocol-fee output carved
//! out (fee wallet is played by wallet 2, so nothing leaves our custody). The fee split
//! here is DEMONSTRATED by the settlement tx shape; ENFORCING it inside the covenant is
//! the KIP-10 output-binding layer, still behind `COVEX_KIP10_BOUND_ENABLED`'s gate.

use super::covenant_onchain_mainnet::{
    await_p2sh_utxo, explorer_tx, fund_p2sh_mainnet, refuse_unknown_dev_wallet,
    required_fee_from_err, CLAIM_FEE_SOMPI, EXPLORER_ADDR, STAKE_SOMPI,
};
use super::*;
use kaspa_addresses::Version;
use kaspa_consensus_core::tx::TransactionId;

/// Everything each test needs after the gates: a connected mainnet client and the
/// resolved wallets. `None` = SKIP (primary key not configured; keeps `--ignored` green).
pub(crate) struct Ctx {
    pub(crate) client: Arc<KaspaRpcClient>,
    pub(crate) kp1: secp256k1::Keypair,
    pub(crate) x1: [u8; 32],
    pub(crate) addr1: Address,
    pub(crate) kp2: Option<secp256k1::Keypair>,
}

fn keypair_from_env(var: &str) -> Option<secp256k1::Keypair> {
    let hex_key = std::env::var(var)
        .ok()?
        .trim()
        .trim_start_matches("0x")
        .to_string();
    if hex_key.is_empty() || hex_key.starts_with("REPLACE-") {
        return None;
    }
    let sk: [u8; 32] = hex::decode(&hex_key).ok()?.try_into().ok()?;
    let secp = secp256k1::Secp256k1::new();
    secp256k1::Keypair::from_seckey_slice(&secp, &sk).ok()
}

pub(crate) fn xonly(kp: &secp256k1::Keypair) -> [u8; 32] {
    kp.x_only_public_key().0.serialize()
}

pub(crate) fn p2pk_addr(x: &[u8; 32]) -> Address {
    Address::new(Prefix::Mainnet, Version::PubKey, x)
}

pub(crate) async fn ctx() -> Option<Ctx> {
    let kp1 = match keypair_from_env("COVEX_DEV_WALLET_1_KEY") {
        Some(k) => k,
        None => {
            eprintln!("SKIP: COVEX_DEV_WALLET_1_KEY not set");
            return None;
        }
    };
    assert_eq!(
        std::env::var("COVEX_ONCHAIN_TEST_ACK").unwrap_or_default(),
        "yes-run-onchain-tests",
        "refusing: set COVEX_ONCHAIN_TEST_ACK=yes-run-onchain-tests"
    );
    assert_eq!(
        std::env::var("COVEX_ONCHAIN_TEST_MAINNET_ACK").unwrap_or_default(),
        "i-understand-this-spends-real-kas",
        "refusing: this spends REAL KAS on MAINNET; set the mainnet ack"
    );
    let client = client_for_network("mainnet").await.expect("rpc client");
    let info = client.get_server_info().await.expect("get_server_info");
    assert!(
        info.network_id.to_string().starts_with("mainnet"),
        "endpoint is '{}', not mainnet",
        info.network_id
    );
    assert!(info.has_utxo_index, "node must run with --utxoindex");
    assert!(info.is_synced, "node NOT SYNCED - refusing to spend");
    let x1 = xonly(&kp1);
    let addr1 = p2pk_addr(&x1);
    eprintln!(
        "node OK: {} mainnet synced DAA {} | wallet1 {}",
        info.server_version, info.virtual_daa_score, addr1
    );
    // Both signing identities are graded before any of them signs. The primary is whichever
    // wallet the runner selected; the counterparty is optional but, when present, spends real
    // KAS too, so it gets the same refusal rather than a weaker one.
    refuse_unknown_dev_wallet(&addr1.to_string());
    let kp2 = keypair_from_env("COVEX_DEV_WALLET_2_KEY");
    if let Some(ref k2) = kp2 {
        refuse_unknown_dev_wallet(&p2pk_addr(&xonly(k2)).to_string());
    }
    Some(Ctx {
        client,
        kp1,
        x1,
        addr1,
        kp2,
    })
}

fn sk_bytes(kp: &secp256k1::Keypair) -> [u8; 32] {
    kp.secret_key().secret_bytes()
}

pub(crate) async fn current_daa(client: &KaspaRpcClient) -> u64 {
    client
        .get_server_info()
        .await
        .expect("daa")
        .virtual_daa_score
}

/// One spend of one-or-more UTXOs locked at `redeem`'s P2SH. `witness(idx, signable)`
/// returns the SATISFIER bytes for input idx (data pushes + branch selectors, WITHOUT the
/// trailing redeem push - this helper adds the p2sh framing). Satisfiers are built from
/// the pristine signable (sig scripts empty) exactly like the multisig builder does.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn spend_p2sh(
    client: &KaspaRpcClient,
    redeem: &[u8],
    ins: &[(TransactionId, u32, u64, u64, bool)], // (txid, output index, amount, daa, is_coinbase)
    outs: &[(Address, u64)],
    lock_time: u64,
    sequence: u64,
    sig_op_count: u8,
    witness: &dyn Fn(usize, &SignableTransaction) -> BResult<Vec<u8>>,
) -> Result<TransactionId, String> {
    let p2sh_spk = p2sh_script_pubkey(redeem);
    let inputs: Vec<TransactionInput> = ins
        .iter()
        .map(|(txid, index, _, _, _)| TransactionInput {
            previous_outpoint: TransactionOutpoint {
                transaction_id: *txid,
                index: *index,
            },
            signature_script: vec![],
            sequence,
            sig_op_count,
        })
        .collect();
    let mut outputs = Vec::new();
    for (addr, value) in outs {
        outputs.push(TransactionOutput {
            value: *value,
            script_public_key: script_pub_key_from_address(&addr.to_string())?,
        });
    }
    let unsigned = Transaction::new_non_finalized(
        0,
        inputs,
        outputs,
        lock_time,
        SubnetworkId::from_bytes([0u8; 20]),
        0,
        b"covex-covenant-suite".to_vec(),
    );
    let entries: Vec<UtxoEntry> = ins
        .iter()
        .map(|(_, _, amount, daa, is_cb)| UtxoEntry {
            amount: *amount,
            script_public_key: p2sh_spk.clone(),
            block_daa_score: *daa,
            is_coinbase: *is_cb,
        })
        .collect();
    let mut signable = SignableTransaction::with_entries(unsigned, entries);
    let mut sig_scripts = Vec::with_capacity(ins.len());
    for idx in 0..ins.len() {
        let satisfier = witness(idx, &signable)?;
        sig_scripts.push(
            kaspa_txscript::pay_to_script_hash_signature_script(redeem.to_vec(), satisfier)
                .map_err(|e| format!("p2sh sig script (input {idx}): {e}"))?,
        );
    }
    for (idx, s) in sig_scripts.into_iter().enumerate() {
        signable.tx.inputs[idx].signature_script = s;
    }
    signable.tx.finalize();
    client
        .submit_transaction(RpcTransaction::from(&signable.tx), false)
        .await
        .map_err(|e| format!("{e}"))
}

/// The push65 signature bytes for input `idx`, signed by `kp`.
pub(crate) fn sig_push(
    signable: &SignableTransaction,
    idx: usize,
    kp: &secp256k1::Keypair,
) -> BResult<Vec<u8>> {
    let mut reused = SigHashReusedValues::new();
    let sig_hash =
        calc_schnorr_signature_hash(&signable.as_verifiable(), idx, SIG_HASH_ALL, &mut reused);
    let msg = secp256k1::Message::from_digest_slice(sig_hash.as_bytes().as_slice())
        .map_err(|e| format!("sighash->msg: {e}"))?;
    let sig: [u8; 64] = *kp.sign_schnorr(msg).as_ref();
    Ok(push65(&sig))
}

pub(crate) fn push_data(bytes: &[u8]) -> BResult<Vec<u8>> {
    let mut b = ScriptBuilder::new();
    b.add_data(bytes).map_err(|e| format!("push: {e}"))?;
    Ok(b.drain())
}

/// Deploy with fee discovery (the node states its requirement; we pay exactly that).
pub(crate) async fn deploy(
    ctx_client: &KaspaRpcClient,
    kp: &secp256k1::Keypair,
    from: &Address,
    redeem: &[u8],
    stake: u64,
    label: &str,
) -> (TransactionId, u64, (u64, u64, bool)) {
    let sk = sk_bytes(kp);
    let mut floor = 0u64;
    let mut tries = 0;
    let (txid, fee) = loop {
        tries += 1;
        match fund_p2sh_mainnet(ctx_client, &sk, from, redeem, stake, floor).await {
            Ok(v) => break v,
            Err(e) => match required_fee_from_err(&e) {
                Some(req) if tries < 4 && req > floor => {
                    eprintln!("{label}: node requires {req} sompi fee; rebuilding...");
                    floor = req;
                }
                _ => panic!("{label} deploy: {e}"),
            },
        }
    };
    eprintln!("{label} DEPLOY txid = {txid}");
    eprintln!("        explorer  = {}", explorer_tx(&txid));
    let entry = await_p2sh_utxo(ctx_client, redeem, &txid)
        .await
        .expect("deploy must confirm");
    eprintln!(
        "{label} confirmed: {} sompi locked at DAA {}",
        entry.0, entry.1
    );
    (txid, fee, entry)
}

/// Retry a spend against the node's fee policy; Ok = accepted, Err = the final NON-fee
/// rejection (fee complaints are retried away so a rejection can only be substantive).
#[allow(clippy::too_many_arguments)]
pub(crate) async fn spend_adaptive(
    client: &KaspaRpcClient,
    redeem: &[u8],
    ins: &[(TransactionId, u32, u64, u64, bool)],
    dest: &Address,
    lock_time: u64,
    sequence: u64,
    sig_op_count: u8,
    fee_floor: &mut u64,
    witness: &dyn Fn(usize, &SignableTransaction) -> BResult<Vec<u8>>,
) -> Result<TransactionId, String> {
    let total: u64 = ins.iter().map(|(_, _, a, _, _)| *a).sum();
    let mut tries = 0;
    loop {
        tries += 1;
        assert!(*fee_floor < total, "fee {fee_floor} >= locked {total}");
        let outs = [(dest.clone(), total - *fee_floor)];
        let r = spend_p2sh(
            client,
            redeem,
            ins,
            &outs,
            lock_time,
            sequence,
            sig_op_count,
            witness,
        )
        .await;
        match r {
            Ok(id) => return Ok(id),
            Err(e) => match required_fee_from_err(&e) {
                Some(req) if tries < 4 && req > *fee_floor => {
                    eprintln!("  node requires {req} sompi for this spend; retrying...");
                    *fee_floor = req;
                }
                _ => return Err(e),
            },
        }
    }
}

pub(crate) fn assert_script_reject(label: &str, err: &str) {
    assert!(
        required_fee_from_err(err).is_none(),
        "{label}: INCONCLUSIVE - rejected for FEES, not the covenant: {err}"
    );
    eprintln!("{label} REJECTED as required (nothing on-chain, cost 0): {err}");
}

fn throwaway_keypair() -> secp256k1::Keypair {
    let secp = secp256k1::Secp256k1::new();
    let sk: [u8; 32] = rand::random();
    secp256k1::Keypair::from_seckey_slice(&secp, &sk).expect("throwaway key")
}

// ───────────────────────────── 1. SINGLESIG ─────────────────────────────
/// The minimal covenant: `<xonly> OpCheckSig`. Proof: a spend signed by a WRONG key is
/// rejected by consensus; the right key claims.
#[tokio::test]
#[ignore]
async fn mainnet_covenant_singlesig_wrongkey_reject_then_claim() {
    let Some(c) = ctx().await else { return };
    let redeem = redeem_singlesig(&c.x1).expect("redeem");
    eprintln!(
        "covenant: singlesig | p2sh {}",
        p2sh_address(&redeem, Prefix::Mainnet).unwrap()
    );
    let (txid, fund_fee, entry) = deploy(
        &c.client,
        &c.kp1,
        &c.addr1,
        &redeem,
        STAKE_SOMPI,
        "[singlesig]",
    )
    .await;
    let ins = [(txid, 0, entry.0, entry.1, entry.2)];
    let mut fee = CLAIM_FEE_SOMPI;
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
        &|i, s| sig_push(s, i, &attacker),
    )
    .await;
    match wrong {
        Err(e) => assert_script_reject("[singlesig] wrong-key spend", &e),
        Ok(id) => panic!("CONSENSUS FAILURE: wrong key accepted as {id}"),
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
        &|i, s| sig_push(s, i, &c.kp1),
    )
    .await
    .expect("right-key claim MUST be accepted");
    eprintln!(
        "[singlesig] CLAIM txid = {claim}\n        explorer = {}",
        explorer_tx(&claim)
    );
    eprintln!("[singlesig] PASS - fees {} sompi", fund_fee + fee);
}

// ───────────────────────────── 2. TIMELOCK (CLTV) ─────────────────────────────
/// `<lock_daa> OpCheckLockTimeVerify <xonly> OpCheckSig`. Proof: the claim is refused
/// while the chain's DAA is below the lock, then accepted once the chain matures past it.
/// Mainnet runs 10 blocks/sec, so a 400-DAA lock matures in ~40s of wall clock.
#[tokio::test]
#[ignore]
async fn mainnet_covenant_timelock_early_reject_then_claim() {
    let Some(c) = ctx().await else { return };
    let lock_daa = current_daa(&c.client).await + 400;
    let redeem = redeem_timelock(lock_daa, &c.x1).expect("redeem");
    eprintln!(
        "covenant: timelock(lock_daa={lock_daa}) | p2sh {}",
        p2sh_address(&redeem, Prefix::Mainnet).unwrap()
    );
    let (txid, fund_fee, entry) = deploy(
        &c.client,
        &c.kp1,
        &c.addr1,
        &redeem,
        STAKE_SOMPI,
        "[timelock]",
    )
    .await;
    let ins = [(txid, 0, entry.0, entry.1, entry.2)];
    let mut fee = CLAIM_FEE_SOMPI;
    // The spend itself is well-formed (lock_time set, non-final sequence) - the ONLY thing
    // wrong with it is that the chain has not reached lock_daa yet.
    let early = spend_adaptive(
        &c.client,
        &redeem,
        &ins,
        &c.addr1,
        lock_daa,
        0,
        1,
        &mut fee,
        &|i, s| sig_push(s, i, &c.kp1),
    )
    .await;
    match early {
        Err(e) => assert_script_reject("[timelock] too-early claim", &e),
        Ok(id) => panic!("CONSENSUS FAILURE: pre-maturity claim accepted as {id}"),
    }
    eprintln!("[timelock] waiting for the chain to reach DAA {lock_daa}...");
    while current_daa(&c.client).await < lock_daa + 10 {
        tokio::time::sleep(std::time::Duration::from_secs(5)).await;
    }
    let claim = spend_adaptive(
        &c.client,
        &redeem,
        &ins,
        &c.addr1,
        lock_daa,
        0,
        1,
        &mut fee,
        &|i, s| sig_push(s, i, &c.kp1),
    )
    .await
    .expect("post-maturity claim MUST be accepted");
    eprintln!(
        "[timelock] CLAIM txid = {claim}\n        explorer = {}",
        explorer_tx(&claim)
    );
    eprintln!("[timelock] PASS - fees {} sompi", fund_fee + fee);
}

// ───────────────────────────── 3. RELATIVE TIMELOCK (CSV) ─────────────────────────────
/// `<min_seq> OpCheckSequenceVerify <xonly> OpCheckSig`. Proof: spending the FRESH UTXO
/// is refused (BIP68-style aging), then accepted once the UTXO is `min_seq` DAA old.
#[tokio::test]
#[ignore]
async fn mainnet_covenant_relative_timelock_early_reject_then_claim() {
    let Some(c) = ctx().await else { return };
    let min_seq: u64 = 400; // ~40s of UTXO age at 10 bps
    let redeem = redeem_relative_timelock(min_seq, &c.x1).expect("redeem");
    eprintln!(
        "covenant: csv(min_seq={min_seq}) | p2sh {}",
        p2sh_address(&redeem, Prefix::Mainnet).unwrap()
    );
    let (txid, fund_fee, entry) =
        deploy(&c.client, &c.kp1, &c.addr1, &redeem, STAKE_SOMPI, "[csv]").await;
    let ins = [(txid, 0, entry.0, entry.1, entry.2)];
    let mut fee = CLAIM_FEE_SOMPI;
    let early = spend_adaptive(
        &c.client,
        &redeem,
        &ins,
        &c.addr1,
        0,
        min_seq,
        1,
        &mut fee,
        &|i, s| sig_push(s, i, &c.kp1),
    )
    .await;
    match early {
        Err(e) => assert_script_reject("[csv] fresh-UTXO claim", &e),
        Ok(id) => panic!("CONSENSUS FAILURE: un-aged claim accepted as {id}"),
    }
    let mature_at = entry.1 + min_seq;
    eprintln!("[csv] waiting for the UTXO to age past DAA {mature_at}...");
    while current_daa(&c.client).await < mature_at + 10 {
        tokio::time::sleep(std::time::Duration::from_secs(5)).await;
    }
    let claim = spend_adaptive(
        &c.client,
        &redeem,
        &ins,
        &c.addr1,
        0,
        min_seq,
        1,
        &mut fee,
        &|i, s| sig_push(s, i, &c.kp1),
    )
    .await
    .expect("aged claim MUST be accepted");
    eprintln!(
        "[csv] CLAIM txid = {claim}\n        explorer = {}",
        explorer_tx(&claim)
    );
    eprintln!("[csv] PASS - fees {} sompi", fund_fee + fee);
}

// ───────────────────────────── 4. MULTISIG 2-of-2 (2-WALLET) ─────────────────────────────
/// kaspa-txscript native 2-of-2. Proof: ONE signature is refused; BOTH wallets' signatures
/// claim. This is the first suite test that uses both dev wallets as genuine co-signers.
#[tokio::test]
#[ignore]
async fn mainnet_covenant_multisig_2of2_partial_reject_then_claim() {
    let Some(c) = ctx().await else { return };
    let Some(kp2) = c.kp2 else {
        eprintln!("SKIP: COVEX_DEV_WALLET_2_KEY not configured (2-wallet test)");
        return;
    };
    let x2 = xonly(&kp2);
    let redeem = redeem_multisig(&[c.x1, x2], 2).expect("redeem");
    eprintln!(
        "covenant: multisig 2-of-2 | p2sh {}",
        p2sh_address(&redeem, Prefix::Mainnet).unwrap()
    );
    let (txid, fund_fee, entry) =
        deploy(&c.client, &c.kp1, &c.addr1, &redeem, STAKE_SOMPI, "[2of2]").await;
    let ins = [(txid, 0, entry.0, entry.1, entry.2)];
    let mut fee = CLAIM_FEE_SOMPI;
    let partial = spend_adaptive(
        &c.client,
        &redeem,
        &ins,
        &c.addr1,
        0,
        0,
        2,
        &mut fee,
        &|i, s| {
            sig_push(s, i, &c.kp1) // only wallet 1 signs - must be refused
        },
    )
    .await;
    match partial {
        Err(e) => assert_script_reject("[2of2] single-signature spend", &e),
        Ok(id) => panic!("CONSENSUS FAILURE: 1-of-2 accepted as {id}"),
    }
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
            let mut w = sig_push(s, i, &c.kp1)?;
            w.extend(sig_push(s, i, &kp2)?);
            Ok(w)
        },
    )
    .await
    .expect("2-of-2 claim MUST be accepted");
    eprintln!(
        "[2of2] CLAIM txid = {claim}\n        explorer = {}",
        explorer_tx(&claim)
    );
    eprintln!("[2of2] PASS - fees {} sompi", fund_fee + fee);
}

// ───────────────────────────── 5. HTLC ─────────────────────────────
/// Atomic-swap lock: IF preimage+receiver-sig ELSE timeout+sender-sig. Proof: a forged
/// preimage on the receiver branch is refused; the true preimage + receiver sig claims.
#[tokio::test]
#[ignore]
async fn mainnet_covenant_htlc_forged_reject_then_receiver_claim() {
    let Some(c) = ctx().await else { return };
    let secret: [u8; 32] = rand::random();
    let hash = blake2b256(&secret);
    let far_refund = current_daa(&c.client).await + 5_000_000; // refund branch: never taken here
    let sender = throwaway_keypair();
    let redeem = redeem_htlc(&hash, &c.x1, far_refund, &xonly(&sender)).expect("redeem");
    eprintln!(
        "covenant: htlc | p2sh {}",
        p2sh_address(&redeem, Prefix::Mainnet).unwrap()
    );
    eprintln!("RECOVERY preimage (hex): {}", hex::encode(secret));
    eprintln!("RECOVERY redeem   (hex): {}", hex::encode(&redeem));
    let (txid, fund_fee, entry) =
        deploy(&c.client, &c.kp1, &c.addr1, &redeem, STAKE_SOMPI, "[htlc]").await;
    let ins = [(txid, 0, entry.0, entry.1, entry.2)];
    let mut fee = CLAIM_FEE_SOMPI;
    let mut forged = secret;
    forged[0] ^= 0x01;
    let kp1 = c.kp1;
    let bad = spend_adaptive(
        &c.client,
        &redeem,
        &ins,
        &c.addr1,
        0,
        0,
        1,
        &mut fee,
        &|i, s| htlc_receiver_witness(s, i, &kp1, &forged),
    )
    .await;
    match bad {
        Err(e) => assert_script_reject("[htlc] forged-preimage claim", &e),
        Ok(id) => panic!("CONSENSUS FAILURE: forged preimage accepted as {id}"),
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
        &|i, s| htlc_receiver_witness(s, i, &kp1, &secret),
    )
    .await
    .expect("receiver claim MUST be accepted");
    eprintln!(
        "[htlc] CLAIM txid = {claim}\n        explorer = {}",
        explorer_tx(&claim)
    );
    eprintln!("[htlc] PASS - fees {} sompi", fund_fee + fee);
}

// ───────────────────────────── 6. DEAD-MAN'S SWITCH ─────────────────────────────
/// IF owner-sig anytime ELSE CLTV+heir-sig. Proof: the heir's claim is refused while the
/// owner is "alive" (lock not reached); the owner reclaims instantly.
#[tokio::test]
#[ignore]
async fn mainnet_covenant_deadman_heir_early_reject_then_owner_claim() {
    let Some(c) = ctx().await else { return };
    let heir = c.kp2.unwrap_or_else(throwaway_keypair);
    let lock_daa = current_daa(&c.client).await + 5_000_000; // owner "alive" for ~6 days
    let redeem = redeem_deadman(&c.x1, &xonly(&heir), lock_daa).expect("redeem");
    eprintln!(
        "covenant: deadman(lock_daa={lock_daa}) | p2sh {}",
        p2sh_address(&redeem, Prefix::Mainnet).unwrap()
    );
    let (txid, fund_fee, entry) = deploy(
        &c.client,
        &c.kp1,
        &c.addr1,
        &redeem,
        STAKE_SOMPI,
        "[deadman]",
    )
    .await;
    let ins = [(txid, 0, entry.0, entry.1, entry.2)];
    let mut fee = CLAIM_FEE_SOMPI;
    let heir_attempt = spend_adaptive(
        &c.client,
        &redeem,
        &ins,
        &c.addr1,
        lock_daa,
        0,
        1,
        &mut fee,
        &|i, s| build_deadman_witness(s, i, &heir),
    )
    .await;
    match heir_attempt {
        Err(e) => assert_script_reject("[deadman] heir-before-timeout claim", &e),
        Ok(id) => panic!("CONSENSUS FAILURE: early heir claim accepted as {id}"),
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
            w.push(OpTrue); // owner branch
            Ok(w)
        },
    )
    .await
    .expect("owner claim MUST be accepted");
    eprintln!(
        "[deadman] CLAIM txid = {claim}\n        explorer = {}",
        explorer_tx(&claim)
    );
    eprintln!("[deadman] PASS - fees {} sompi", fund_fee + fee);
}

fn build_deadman_witness(
    s: &SignableTransaction,
    i: usize,
    heir: &secp256k1::Keypair,
) -> BResult<Vec<u8>> {
    let mut w = sig_push(s, i, heir)?;
    w.push(OpFalse); // ELSE branch: the heir's timeout claim
    Ok(w)
}

/// HTLC receiver-branch satisfier: [sig][preimage][OP_TRUE].
fn htlc_receiver_witness(
    s: &SignableTransaction,
    i: usize,
    kp: &secp256k1::Keypair,
    preimage: &[u8; 32],
) -> BResult<Vec<u8>> {
    let mut w = sig_push(s, i, kp)?;
    w.extend(push_data(preimage)?);
    w.push(OpTrue);
    Ok(w)
}

/// Binary-select branch satisfier. Branch A: [sig][secret][OP_TRUE]; branch B:
/// [sig][secret][OP_TRUE][OP_FALSE] (inner selector first, outer popped first).
fn bet_branch_witness(
    s: &SignableTransaction,
    i: usize,
    kp: &secp256k1::Keypair,
    secret: &[u8; 32],
    outcome_a: bool,
) -> BResult<Vec<u8>> {
    let mut w = sig_push(s, i, kp)?;
    w.extend(push_data(secret)?);
    if outcome_a {
        w.push(OpTrue);
    } else {
        w.push(OpTrue);
        w.push(OpFalse);
    }
    Ok(w)
}

// ───────────── 7. THE BINARY ORACLE SELECT (external oracle, 2-WALLET) ─────────────
/// `redeem_binary_oracle_select`: branch A = H_A preimage + winner_a sig; branch B
/// likewise; CSV refund for a silent oracle. Commitment scheme matches the external oracle service exactly.
/// Proof #1 (the one that makes oracles safe): the PUBLICLY revealed winning secret does
/// NOT let the losing wallet claim - its spend dies on winner_a's OpCheckSig.
/// Proof #2: the winning wallet claims with the same secret.
#[tokio::test]
#[ignore]
async fn mainnet_covenant_binary_select() {
    let Some(c) = ctx().await else { return };
    let Some(kp2) = c.kp2 else {
        eprintln!("SKIP: COVEX_DEV_WALLET_2_KEY not configured (2-wallet test)");
        return;
    };
    let x2 = xonly(&kp2);
    // Oracle commitment: a REAL external one if pinned via env, else self-committed in
    // the same exact shape (secrets -> blake2b256 hashlocks; reveal exactly one).
    let from_hex32 = |v: String| -> [u8; 32] {
        hex::decode(v.trim())
            .expect("hex")
            .try_into()
            .expect("32 bytes")
    };
    let (h_a, h_b, revealed, outcome_a, oracle_src) = match (
        std::env::var("COVEX_EXT_ORACLE_H_A"),
        std::env::var("COVEX_EXT_ORACLE_H_B"),
        std::env::var("COVEX_EXT_ORACLE_SECRET"),
        std::env::var("COVEX_EXT_ORACLE_OUTCOME"),
    ) {
        (Ok(a), Ok(b), Ok(sec), Ok(out)) => {
            let out_a = out.trim().eq_ignore_ascii_case("a");
            (
                from_hex32(a),
                from_hex32(b),
                from_hex32(sec),
                out_a,
                "REAL external commitment (env-pinned)",
            )
        }
        _ => {
            let s_a: [u8; 32] = rand::random();
            let s_b: [u8; 32] = rand::random();
            (
                blake2b256(&s_a),
                blake2b256(&s_b),
                s_a,
                true,
                "self-committed (same scheme)",
            )
        }
    };
    let revealed_hash = blake2b256(&revealed);
    let committed = if outcome_a { h_a } else { h_b };
    assert_eq!(
        revealed_hash, committed,
        "oracle reveal does not match its own commitment - refusing to deploy"
    );
    eprintln!(
        "oracle: {oracle_src}; outcome {}",
        if outcome_a { "A" } else { "B" }
    );
    // winner_a = wallet1, winner_b = wallet2, refund = wallet1 after ~2.7h of silence.
    let redeem =
        redeem_binary_oracle_select(&h_a, &c.x1, &h_b, &x2, 100_000, &c.x1).expect("redeem");
    eprintln!(
        "covenant: binary select | p2sh {}",
        p2sh_address(&redeem, Prefix::Mainnet).unwrap()
    );
    eprintln!("RECOVERY secret (hex): {}", hex::encode(revealed));
    eprintln!("RECOVERY redeem (hex): {}", hex::encode(&redeem));
    let (txid, fund_fee, entry) = deploy(
        &c.client,
        &c.kp1,
        &c.addr1,
        &redeem,
        STAKE_SOMPI,
        "[select]",
    )
    .await;
    let ins = [(txid, 0, entry.0, entry.1, entry.2)];
    let mut fee = CLAIM_FEE_SOMPI;
    // The LOSING wallet tries to use the public secret. Must die on the winner's CheckSig.
    let loser_kp = if outcome_a { kp2 } else { c.kp1 };
    let thief = spend_adaptive(
        &c.client,
        &redeem,
        &ins,
        &c.addr1,
        0,
        0,
        1,
        &mut fee,
        &|i, s| bet_branch_witness(s, i, &loser_kp, &revealed, outcome_a),
    )
    .await;
    match thief {
        Err(e) => assert_script_reject("[select] losing-wallet claim with the public secret", &e),
        Ok(id) => panic!("CONSENSUS FAILURE: wrong party claimed the pool as {id}"),
    }
    let winner_kp = if outcome_a { c.kp1 } else { kp2 };
    let winner_addr = p2pk_addr(&xonly(&winner_kp));
    let claim = spend_adaptive(
        &c.client,
        &redeem,
        &ins,
        &winner_addr,
        0,
        0,
        1,
        &mut fee,
        &|i, s| bet_branch_witness(s, i, &winner_kp, &revealed, outcome_a),
    )
    .await
    .expect("the WINNER's claim MUST be accepted");
    eprintln!(
        "[select] WINNER CLAIM txid = {claim}\n      explorer = {}",
        explorer_tx(&claim)
    );
    eprintln!("[select] PASS - fees {} sompi", fund_fee + fee);
}

// ───────────── 8. THE TABLE MODEL SETTLEMENT (2-WALLET) ─────────────
/// The table model's per-market unit, end to end: BOTH wallets stake into the SAME binary
/// market covenant (pool A and pool B are two UTXOs on one P2SH), the oracle reveals
/// outcome A, and ONE atomic settlement tx sweeps both pools to the winner with the 2%
/// protocol fee carved out to the fee wallet (played by wallet 2 - nothing leaves our
/// custody). "Winners split the losing pool" for the single-winner case, plus the fee
/// route, in one explorer-checkable transaction. Covenant-ENFORCED fee routing is the
/// KIP-10 output-binding layer, still gated behind COVEX_KIP10_BOUND_ENABLED.
#[tokio::test]
#[ignore]
async fn mainnet_covenant_table_settlement() {
    let Some(c) = ctx().await else { return };
    let Some(kp2) = c.kp2 else {
        eprintln!("SKIP: COVEX_DEV_WALLET_2_KEY not configured (2-wallet test)");
        return;
    };
    let x2 = xonly(&kp2);
    let addr2 = p2pk_addr(&x2);
    // The oracle (same commitment scheme) commits both outcomes; A will win.
    let s_a: [u8; 32] = rand::random();
    let s_b: [u8; 32] = rand::random();
    let redeem = redeem_binary_oracle_select(
        &blake2b256(&s_a),
        &c.x1,
        &blake2b256(&s_b),
        &x2,
        100_000,
        &c.x1,
    )
    .expect("redeem");
    let market = p2sh_address(&redeem, Prefix::Mainnet).unwrap();
    eprintln!("covenant: TABLE SETTLEMENT market | p2sh {market}");
    eprintln!("  explorer: {EXPLORER_ADDR}/{market}");
    eprintln!("RECOVERY secret A (hex): {}", hex::encode(s_a));
    eprintln!("RECOVERY redeem   (hex): {}", hex::encode(&redeem));
    // Pool A: wallet 1 stakes. Pool B: wallet 2 stakes. Same covenant, two UTXOs.
    let (tx_a, fee_a, entry_a) = deploy(
        &c.client,
        &c.kp1,
        &c.addr1,
        &redeem,
        STAKE_SOMPI,
        "[table poolA]",
    )
    .await;
    let (tx_b, fee_b, entry_b) = deploy(
        &c.client,
        &kp2,
        &addr2,
        &redeem,
        STAKE_SOMPI,
        "[table poolB]",
    )
    .await;
    let ins = [
        (tx_a, 0, entry_a.0, entry_a.1, entry_a.2),
        (tx_b, 0, entry_b.0, entry_b.1, entry_b.2),
    ];
    let pool: u64 = entry_a.0 + entry_b.0;
    // The disclosed 2% protocol fee on TVS - subject to Kaspa's KIP-9 storage-mass
    // economics: an output of value v adds ~10^12/v to the tx mass (cap 500_000), so an
    // output below ~0.02 KAS is unrelayable regardless of the network fee paid. A 2%
    // fee output therefore requires a pool of ~1 KAS+ in production; for this small test
    // pool the fee output is floored at the storage-safe minimum and labeled as such.
    const KIP9_STORAGE_SAFE_MIN_OUTPUT: u64 = 2_000_000; // 0.02 KAS -> ~200k storage mass
    let fee_policy = pool * 2 / 100;
    let protocol_fee = fee_policy.max(KIP9_STORAGE_SAFE_MIN_OUTPUT);
    if protocol_fee > fee_policy {
        eprintln!(
            "[table] 2% policy = {fee_policy} sompi is below the KIP-9 storage-mass floor; \
             fee output raised to {protocol_fee} sompi for this small test pool (at production \
             pool sizes, 2% of the pool clears the floor naturally)"
        );
    }
    // Oracle reveals A -> winner_a (wallet 1) signs BOTH inputs; settlement outputs:
    // 2% to the fee wallet, the rest (minus network fee) to the winner.
    let witness = |i: usize, s: &SignableTransaction| -> BResult<Vec<u8>> {
        let mut w = sig_push(s, i, &c.kp1)?;
        w.extend(push_data(&s_a)?);
        w.push(OpTrue); // branch A
        Ok(w)
    };
    let mut net_fee = CLAIM_FEE_SOMPI;
    let mut tries = 0;
    let settle = loop {
        tries += 1;
        assert!(net_fee + protocol_fee < pool, "fees would consume the pool");
        let outs = [
            (c.addr1.clone(), pool - protocol_fee - net_fee), // winner takes the pool
            (addr2.clone(), protocol_fee),                    // 2% protocol fee route
        ];
        let r = spend_p2sh(&c.client, &redeem, &ins, &outs, 0, 0, 1, &witness).await;
        match r {
            Ok(id) => break id,
            Err(e) => match required_fee_from_err(&e) {
                Some(req) if tries < 4 && req > net_fee => {
                    eprintln!("[table] node requires {req} sompi network fee; retrying...");
                    net_fee = req;
                }
                _ => panic!("[table] settlement MUST be accepted: {e}"),
            },
        }
    };
    eprintln!("================ TABLE SETTLEMENT: PASS ================");
    eprintln!(" market (P2SH)   : {market}");
    eprintln!(" pool A deploy   : {tx_a} ({})", explorer_tx(&tx_a));
    eprintln!(" pool B deploy   : {tx_b} ({})", explorer_tx(&tx_b));
    eprintln!(" settlement txid : {settle}");
    eprintln!("   explorer      : {}", explorer_tx(&settle));
    eprintln!(
        " pool {pool} sompi -> winner {} sompi, protocol fee {protocol_fee} sompi (2% policy{}),",
        pool - protocol_fee - net_fee,
        if protocol_fee > fee_policy {
            ", KIP-9 floored"
        } else {
            ""
        }
    );
    eprintln!(" network fees {} sompi total", fee_a + fee_b + net_fee);
    eprintln!("==================================================================");
}

// ───────────────────────────── RECOVERY SWEEP ─────────────────────────────
/// Reclaim stranded covenant UTXOs using the RECOVERY lines every test prints before any
/// KAS moves. Env: COVEX_RECOVER_REDEEM (hex, required), COVEX_RECOVER_SECRET (hex 32B,
/// optional preimage push), COVEX_RECOVER_SELECTORS (comma list of true/false branch
/// selectors appended after the secret - "true" = select branch A / HTLC receiver / deadman
/// owner; empty = plain hashlock / singlesig / CLTV / CSV). Sweeps EVERY UTXO at the
/// redeem's P2SH back to wallet 1 in one adaptive-fee tx, wallet 1 signing each input.
#[tokio::test]
#[ignore]
async fn mainnet_covenant_recover_sweep() {
    let Some(c) = ctx().await else { return };
    let redeem = match std::env::var("COVEX_RECOVER_REDEEM") {
        Ok(v) if !v.trim().is_empty() => {
            hex::decode(v.trim()).expect("COVEX_RECOVER_REDEEM must be hex")
        }
        _ => {
            eprintln!("SKIP: COVEX_RECOVER_REDEEM not set (paste the RECOVERY redeem hex)");
            return;
        }
    };
    let secret: Option<[u8; 32]> = std::env::var("COVEX_RECOVER_SECRET").ok().and_then(|v| {
        let v = v.trim().to_string();
        if v.is_empty() {
            None
        } else {
            Some(
                hex::decode(&v)
                    .expect("secret hex")
                    .try_into()
                    .expect("32 bytes"),
            )
        }
    });
    let selectors: Vec<u8> = std::env::var("COVEX_RECOVER_SELECTORS")
        .unwrap_or_default()
        .split(',')
        .filter(|s| !s.trim().is_empty())
        .map(|s| match s.trim().to_ascii_lowercase().as_str() {
            "true" | "1" => OpTrue,
            "false" | "0" => OpFalse,
            other => panic!("bad selector '{other}' (use true/false)"),
        })
        .collect();
    let addr = p2sh_address(&redeem, Prefix::Mainnet).expect("p2sh addr");
    eprintln!("recover: sweeping {addr}");
    let utxos = c
        .client
        .get_utxos_by_addresses(vec![addr.clone()])
        .await
        .expect("get_utxos_by_addresses");
    if utxos.is_empty() {
        eprintln!("nothing to recover: no UTXOs at {addr}");
        return;
    }
    let ins: Vec<(TransactionId, u32, u64, u64, bool)> = utxos
        .iter()
        .map(|u| {
            (
                u.outpoint.transaction_id,
                u.outpoint.index,
                u.utxo_entry.amount,
                u.utxo_entry.block_daa_score,
                u.utxo_entry.is_coinbase,
            )
        })
        .collect();
    let total: u64 = ins.iter().map(|i| i.2).sum();
    eprintln!("recover: {} UTXO(s), {total} sompi total", ins.len());
    let witness = |i: usize, s: &SignableTransaction| -> BResult<Vec<u8>> {
        let mut w = sig_push(s, i, &c.kp1)?;
        if let Some(sec) = &secret {
            w.extend(push_data(sec)?);
        }
        for sel in &selectors {
            w.push(*sel);
        }
        Ok(w)
    };
    // Time-locked branches (CSV refunds) need the input sequence set; default 0.
    let sequence: u64 = std::env::var("COVEX_RECOVER_SEQUENCE")
        .ok()
        .and_then(|v| v.trim().parse().ok())
        .unwrap_or(0);
    let mut fee = CLAIM_FEE_SOMPI;
    let swept = spend_adaptive(
        &c.client, &redeem, &ins, &c.addr1, 0, sequence, 1, &mut fee, &witness,
    )
    .await
    .expect(
        "recovery sweep MUST be accepted (do secret/selectors/sequence match the redeem's branch?)",
    );
    eprintln!("RECOVERED: {total} sompi -> {}", c.addr1);
    eprintln!("  txid    : {swept}");
    eprintln!("  explorer: {}", explorer_tx(&swept));
}
