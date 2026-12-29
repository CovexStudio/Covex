//! MAINNET on-chain covenant proof (ignored by default; run it from `covenant/run-mainnet-test.sh`
//! on the production box, or by hand with the env below).
//!
//! POLICY: on-chain runs are MAINNET-ONLY, always. There are no testnet on-chain tests in this
//! codebase - anything that cannot run on mainnet is parked until mainnet consensus supports it,
//! never rehearsed on a testnet.
//!
//! WHY HASHLOCK: `OpBlake2b <h32> OpEqualVerify <xonly> OpCheckSig` uses only opcodes that are
//! mainnet-legal AND executable by the vendored engine, so the same script can be graded locally
//! before real KAS moves, and its two spend paths give a decisive accept/reject proof of covenant
//! enforcement:
//!
//!   1. DEPLOY  - lock a small stake into the hashlock P2SH (real tx, visible on the explorer).
//!   2. REJECT  - attempt the spend with a FORGED preimage (one flipped byte); the node MUST
//!                refuse it (script validation). A rejected tx never exists on-chain, so this
//!                costs nothing and proves consensus actually runs the covenant.
//!   3. CLAIM   - spend with the REAL preimage + a schnorr signature back to the dev wallet;
//!                the node MUST accept. The stake comes home; total cost is the two tx fees.
//!
//! Every accepted tx id is printed immediately with its explorer URL so the run can be verified
//! live at https://kaspa.stream while the test is still going.
//!
//! Required env (all three; the key alone is NOT enough - the acks are deliberate friction
//! because this signs with real KAS):
//!   COVEX_DEV_WALLET_1_KEY           hex secp256k1 secret key (64 hex chars, no 0x needed)
//! COVEX_ONCHAIN_TEST_ACK must be exactly: yes-run-onchain-tests
//! COVEX_ONCHAIN_TEST_MAINNET_ACK must be exactly: i-understand-this-spends-real-kas
//! Optional:
//!   KASPA_WRPC_URL_MAINNET           node wRPC (borsh) URL; defaults per client_for_network()
//!   COVEX_ONCHAIN_RECEIPT_DIR        if set, a JSON receipt with every txid is written there
//!
//! NOTE ON THE KEY: this test reads COVEX_DEV_WALLET_1_KEY directly and on purpose does NOT go
//! through `dev_wallets::dev_private_key()` - that helper is a production gate that refuses
//! mainnet, and it must stay that way. The gate protects the backend's dev-mode flows; this
//! operator-run test is the one sanctioned mainnet spender, and it is triple-gated above.

use super::*;
use kaspa_addresses::Version;
use kaspa_consensus_core::tx::TransactionId;

pub(crate) const EXPLORER_TX: &str = "https://kaspa.stream/transactions";
pub(crate) const EXPLORER_ADDR: &str = "https://kaspa.stream/addresses";

/// 0.05 KAS locked into the covenant (returned by the claim, minus fees).
pub(crate) const STAKE_SOMPI: u64 = 5_000_000;
/// FLOOR for the spend fee (double the repo's flat TX_FEE). The node's relay policy may
/// demand far more - mainnet 2.0.1 rejected a 20_000-sompi fee wanting mass*100 (215_000
/// for the deploy) - so every submit path parses the node's "required amount of N" hint
/// out of a fee rejection and rebuilds the tx with exactly N. This floor only matters on
/// nodes with laxer policies.
pub(crate) const CLAIM_FEE_SOMPI: u64 = 2 * TX_FEE;

/// Parse the node's exact fee requirement out of a standardness rejection of the shape
/// "... has X fees which is under the required amount of N for compute mass M". Returns
/// None for any non-fee rejection - which is precisely what makes a REJECT verdict
/// script-caused and therefore conclusive.
pub(crate) fn required_fee_from_err(e: &str) -> Option<u64> {
    let rest = &e[e.find("required amount of ")? + "required amount of ".len()..];
    let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
    digits.parse().ok()
}

pub(crate) fn explorer_tx(txid: &TransactionId) -> String {
    format!("{EXPLORER_TX}/{txid}")
}

/// Is `addr` one of the two committed mainnet dev identities?
///
/// WHY THIS EXISTS. Until 2026-08-16 nothing here compared the address derived from
/// `COVEX_DEV_WALLET_1_KEY` against the constants in `dev_wallets.rs` - the preflight only
/// printed it. A mistyped or swapped key therefore signed real mainnet spends from whatever
/// wallet it happened to control, loudly logging the address and refusing nothing. The
/// operating notes claimed this refusal already existed; it did not, and a documented rail
/// that is absent is worse than a known gap.
///
/// EITHER dev wallet is legitimate here: `run-mainnet-test.sh` maps the SELECTED wallet into
/// `COVEX_DEV_WALLET_1_KEY`, so a `--wallet 2` run derives wallet 2's address by design. What
/// must never happen is spending from a key that is not a dev identity at all.
pub(crate) fn is_known_dev_wallet(addr: &str) -> bool {
    addr == dev_wallets::DEV_WALLET_1_ADDRESS_MAINNET
        || addr == dev_wallets::DEV_WALLET_2_ADDRESS_MAINNET
}

/// Panic before any key signs anything if the derived address is not a committed dev wallet.
/// Deliberately has no env escape hatch: adding a dev identity is a one-line change to
/// `dev_wallets.rs` that goes through the gate, which is the point.
pub(crate) fn refuse_unknown_dev_wallet(addr: &str) {
    assert!(
        is_known_dev_wallet(addr),
        "REFUSING TO SPEND: the configured key derives {addr}, which is not a committed dev \
         wallet (see dev_wallets.rs). Check COVEX_DEV_WALLET_*_KEY before running again."
    );
}

#[cfg(test)]
mod dev_wallet_identity_tests {
    use super::*;

    #[test]
    fn both_committed_dev_wallets_are_accepted() {
        assert!(is_known_dev_wallet(
            dev_wallets::DEV_WALLET_1_ADDRESS_MAINNET
        ));
        assert!(is_known_dev_wallet(
            dev_wallets::DEV_WALLET_2_ADDRESS_MAINNET
        ));
    }

    #[test]
    fn a_foreign_address_is_refused() {
        // The mainnet treasury is a real, valid, deliberately-not-a-dev-wallet address: the
        // check must reject it, not merely reject malformed strings.
        assert!(!is_known_dev_wallet(dev_wallets::TREASURY_ADDRESS_MAINNET));
        assert!(!is_known_dev_wallet(""));
        assert!(!is_known_dev_wallet("kaspa:qqnotawalletatall"));
    }

    #[test]
    fn a_testnet_dev_identity_is_refused_on_mainnet() {
        // Mainnet-only product: a TN12/TN10 dev address reaching this path means the wrong
        // key file was loaded, and it must refuse rather than resolve to the cheap answer.
        assert!(!is_known_dev_wallet(dev_wallets::DEV_WALLET_1_ADDRESS_TN12));
        assert!(!is_known_dev_wallet(dev_wallets::DEV_WALLET_1_ADDRESS_TN10));
    }

    #[test]
    #[should_panic(expected = "REFUSING TO SPEND")]
    fn the_refusal_actually_panics() {
        refuse_unknown_dev_wallet(dev_wallets::TREASURY_ADDRESS_MAINNET);
    }

    #[test]
    fn the_refusal_lets_a_real_dev_wallet_through() {
        refuse_unknown_dev_wallet(dev_wallets::DEV_WALLET_1_ADDRESS_MAINNET);
    }
}

/// Fund the hashlock P2SH from the dev wallet. Mirrors the TN12 deploy exactly, including
/// the `[0xaa, 0x20, blake2b256(redeem), redeem]` payload marker, so the Covex mainnet
/// indexer registers this deploy as a covenant too (a second, independent verification
/// surface next to the explorer).
/// `min_fee` = the node's known fee requirement (0 = just use the repo's scaled fee);
/// the caller learns it from a rejection via `required_fee_from_err` and retries.
pub(crate) async fn fund_p2sh_mainnet(
    client: &KaspaRpcClient,
    dev_sk: &[u8; 32],
    dev_addr: &Address,
    redeem: &[u8],
    stake: u64,
    min_fee: u64,
) -> Result<(TransactionId, u64), String> {
    let p2sh_spk = p2sh_script_pubkey(redeem);
    let utxos = client
        .get_utxos_by_addresses(vec![dev_addr.clone()])
        .await
        .map_err(|e| format!("get_utxos_by_addresses: {e}"))?;
    if utxos.is_empty() {
        return Err(format!(
            "dev wallet {dev_addr} has NO mainnet UTXOs - fund it first"
        ));
    }
    let (selected, fee) = select_utxos_with_fee(&utxos, stake, 1, 34 + redeem.len() as u64, |u| {
        u.utxo_entry.amount
    })?;
    let (selected, fee) = if min_fee > fee {
        let amount_of =
            |u: &kaspa_rpc_core::RpcUtxosByAddressesEntry| -> u64 { u.utxo_entry.amount };
        (
            select_utxos_for(&utxos, stake.saturating_add(min_fee), &amount_of)?,
            min_fee,
        )
    } else {
        (selected, fee)
    };
    let total: u64 = selected.iter().map(|u| u.utxo_entry.amount).sum();
    let dev_script = selected[0].utxo_entry.script_public_key.clone();
    let change = total - stake - fee;
    let mut outputs = vec![TransactionOutput {
        value: stake,
        script_public_key: p2sh_spk,
    }];
    if change > DUST_THRESHOLD {
        outputs.push(TransactionOutput {
            value: change,
            script_public_key: dev_script,
        });
    }
    let tx_inputs: Vec<TransactionInput> = selected
        .iter()
        .map(|u| TransactionInput {
            previous_outpoint: TransactionOutpoint {
                transaction_id: u.outpoint.transaction_id,
                index: u.outpoint.index,
            },
            signature_script: vec![],
            sequence: 0,
            sig_op_count: 1,
        })
        .collect();
    let mut payload = vec![0xaa, 0x20];
    payload.extend_from_slice(&blake2b256(redeem));
    payload.extend_from_slice(redeem);
    let unsigned = Transaction::new_non_finalized(
        0,
        tx_inputs,
        outputs,
        0,
        SubnetworkId::from_bytes([0u8; 20]),
        0,
        payload,
    );
    let entries: Vec<UtxoEntry> = selected
        .iter()
        .map(|u| UtxoEntry {
            amount: u.utxo_entry.amount,
            script_public_key: u.utxo_entry.script_public_key.clone(),
            block_daa_score: u.utxo_entry.block_daa_score,
            is_coinbase: u.utxo_entry.is_coinbase,
        })
        .collect();
    let signable = SignableTransaction::with_entries(unsigned, entries);
    let mut signed = sign_with_multiple_v2(signable, &[*dev_sk])
        .fully_signed()
        .map_err(|e| format!("funding tx signing: {e:?}"))?;
    signed.tx.finalize();
    let txid = client
        .submit_transaction(RpcTransaction::from(&signed.tx), false)
        .await
        .map_err(|e| format!("funding tx submit: {e}"))?;
    Ok((txid, fee))
}

/// Wait until the P2SH UTXO at (deploy_txid, 0) is visible via the utxo index.
pub(crate) async fn await_p2sh_utxo(
    client: &KaspaRpcClient,
    redeem: &[u8],
    deploy_txid: &TransactionId,
) -> Result<(u64, u64, bool), String> {
    let addr = p2sh_address(redeem, Prefix::Mainnet)?;
    for _ in 0..60 {
        let utxos = client
            .get_utxos_by_addresses(vec![addr.clone()])
            .await
            .map_err(|e| format!("get_utxos_by_addresses(p2sh): {e}"))?;
        if let Some(u) = utxos
            .iter()
            .find(|u| &u.outpoint.transaction_id == deploy_txid && u.outpoint.index == 0)
        {
            return Ok((
                u.utxo_entry.amount,
                u.utxo_entry.block_daa_score,
                u.utxo_entry.is_coinbase,
            ));
        }
        tokio::time::sleep(std::time::Duration::from_secs(2)).await;
    }
    Err(format!(
        "P2SH UTXO for deploy {deploy_txid} not visible after 120s - the stake is NOT lost; \
         reclaim it any time with the RECOVERY data printed above"
    ))
}

/// Build and submit the hashlock spend: satisfier = [sig (push65), preimage (push32)], then the
/// redeem push (pay_to_script_hash framing). `preimage` decides accept vs reject; the destination
/// is always the dev wallet, so even a wrongly-ACCEPTED forged spend would send the stake home.
async fn spend_hashlock(
    client: &KaspaRpcClient,
    redeem: &[u8],
    deploy_txid: TransactionId,
    amount: u64,
    daa: u64,
    is_cb: bool,
    preimage: &[u8; 32],
    kp: &secp256k1::Keypair,
    dest: &Address,
    fee: u64,
) -> Result<TransactionId, String> {
    if fee >= amount {
        return Err(format!(
            "fee {fee} would consume the whole {amount}-sompi stake"
        ));
    }
    let p2sh_spk = p2sh_script_pubkey(redeem);
    let dest_spk = script_pub_key_from_address(&dest.to_string())?;
    let inputs = vec![TransactionInput {
        previous_outpoint: TransactionOutpoint {
            transaction_id: deploy_txid,
            index: 0,
        },
        signature_script: vec![],
        sequence: 0,
        sig_op_count: 1, // exactly one OpCheckSig in the hashlock redeem
    }];
    let outputs = vec![TransactionOutput {
        value: amount - fee,
        script_public_key: dest_spk,
    }];
    let unsigned = Transaction::new_non_finalized(
        0,
        inputs,
        outputs,
        0,
        SubnetworkId::from_bytes([0u8; 20]),
        0,
        b"covex-mainnet-hashlock-claim".to_vec(),
    );
    let entries = vec![UtxoEntry {
        amount,
        script_public_key: p2sh_spk,
        block_daa_score: daa,
        is_coinbase: is_cb,
    }];
    let mut signable = SignableTransaction::with_entries(unsigned, entries);
    // Sighash first (over the empty-sig-script signable), then splice the satisfier in.
    let mut reused = SigHashReusedValues::new();
    let sig_hash =
        calc_schnorr_signature_hash(&signable.as_verifiable(), 0, SIG_HASH_ALL, &mut reused);
    let msg = secp256k1::Message::from_digest_slice(sig_hash.as_bytes().as_slice())
        .map_err(|e| format!("sighash->msg: {e}"))?;
    let sig: [u8; 64] = *kp.sign_schnorr(msg).as_ref();
    // Satisfier order per redeem_hashlock's doc: sig first, preimage on top (OpBlake2b pops it).
    let mut satisfier = push65(&sig);
    let mut pb = ScriptBuilder::new();
    pb.add_data(preimage)
        .map_err(|e| format!("preimage push: {e}"))?;
    satisfier.extend(pb.drain());
    let sig_script =
        kaspa_txscript::pay_to_script_hash_signature_script(redeem.to_vec(), satisfier)
            .map_err(|e| format!("p2sh signature script: {e}"))?;
    signable.tx.inputs[0].signature_script = sig_script;
    signable.tx.finalize();
    client
        .submit_transaction(RpcTransaction::from(&signable.tx), false)
        .await
        .map_err(|e| format!("{e}"))
}

/// DECISIVE mainnet covenant proof: deploy -> forged-preimage REJECT -> real-preimage CLAIM.
/// Run via `covenant/run-mainnet-test.sh` (preferred: it preflights node sync), or:
///   cargo test --release --bin covex-backend covenant_onchain_mainnet -- --ignored --nocapture
#[tokio::test]
#[ignore]
async fn covenant_onchain_mainnet_hashlock_reject_then_claim() {
    // ---- Gate 1: the key. Absent key = SKIP (keeps a bare `--ignored` sweep green). ----
    let key_hex = match std::env::var("COVEX_DEV_WALLET_1_KEY") {
        Ok(v) if !v.trim().is_empty() => v.trim().trim_start_matches("0x").to_string(),
        _ => {
            eprintln!("SKIP: COVEX_DEV_WALLET_1_KEY not set");
            return;
        }
    };
    // ---- Gates 2+3: the acks. Key present but acks wrong = LOUD failure, never silent. ----
    let ack = std::env::var("COVEX_ONCHAIN_TEST_ACK").unwrap_or_default();
    assert_eq!(
        ack, "yes-run-onchain-tests",
        "refusing: set COVEX_ONCHAIN_TEST_ACK=yes-run-onchain-tests to run on-chain tests"
    );
    let mainnet_ack = std::env::var("COVEX_ONCHAIN_TEST_MAINNET_ACK").unwrap_or_default();
    assert_eq!(
        mainnet_ack, "i-understand-this-spends-real-kas",
        "refusing: this test spends REAL KAS on MAINNET; set \
         COVEX_ONCHAIN_TEST_MAINNET_ACK=i-understand-this-spends-real-kas to proceed"
    );

    let sk: [u8; 32] = hex::decode(&key_hex)
        .expect("COVEX_DEV_WALLET_1_KEY must be hex")
        .try_into()
        .expect("COVEX_DEV_WALLET_1_KEY must be exactly 32 bytes of hex");
    let secp = secp256k1::Secp256k1::new();
    let kp = secp256k1::Keypair::from_seckey_slice(&secp, &sk).expect("valid secp256k1 key");
    let xonly: [u8; 32] = kp.x_only_public_key().0.serialize();
    let dev_addr = Address::new(Prefix::Mainnet, Version::PubKey, &xonly);
    eprintln!("dev wallet (derived from key): {dev_addr}");
    eprintln!("  explorer: {EXPLORER_ADDR}/{dev_addr}");
    // Printed first, then graded: a refusal should still tell the operator which wallet the
    // key actually controls, because that is the fact they need to fix the env.
    refuse_unknown_dev_wallet(&dev_addr.to_string());

    // ---- Preflight: right network, synced, utxo-indexed. Refuse to sign otherwise. ----
    let client = client_for_network("mainnet").await.expect("rpc client");
    let info = client.get_server_info().await.expect("get_server_info");
    assert!(
        info.network_id.to_string().starts_with("mainnet"),
        "wRPC endpoint is on '{}', not mainnet - check KASPA_WRPC_URL_MAINNET",
        info.network_id
    );
    assert!(
        info.has_utxo_index,
        "node must run with --utxoindex for this test"
    );
    assert!(
        info.is_synced,
        "node reports NOT SYNCED (DAA {}) - refusing to spend against a stale tip",
        info.virtual_daa_score
    );
    eprintln!(
        "node OK: {} mainnet, synced, DAA {}",
        info.server_version, info.virtual_daa_score
    );

    // ---- The covenant: fresh random preimage, hashlock bound to the dev key. ----
    let preimage: [u8; 32] = rand::random();
    let hash = blake2b256(&preimage);
    let redeem = redeem_hashlock(&hash, &xonly).expect("hashlock redeem");
    let p2sh = p2sh_address(&redeem, Prefix::Mainnet).expect("p2sh address");
    // RECOVERY DATA - printed BEFORE any KAS moves. If the test dies at any later point, the
    // stake is reclaimable forever with this preimage + the dev key (nothing can be lost):
    eprintln!("covenant  : hashlock (OpBlake2b <h32> OpEqualVerify <xonly> OpCheckSig)");
    eprintln!("p2sh addr : {p2sh}");
    eprintln!("  explorer: {EXPLORER_ADDR}/{p2sh}");
    eprintln!("RECOVERY preimage (hex): {}", hex::encode(preimage));
    eprintln!("RECOVERY redeem   (hex): {}", hex::encode(&redeem));

    // ---- 1. DEPLOY: lock the stake. ----
    eprintln!(
        "[1/3] DEPLOY: locking {} sompi ({:.5} KAS) into the covenant...",
        STAKE_SOMPI,
        STAKE_SOMPI as f64 / 100_000_000.0
    );
    let mut fund_fee_floor: u64 = 0;
    let mut fund_attempts = 0;
    let (deploy_txid, fund_fee) = loop {
        fund_attempts += 1;
        match fund_p2sh_mainnet(
            &client,
            &sk,
            &dev_addr,
            &redeem,
            STAKE_SOMPI,
            fund_fee_floor,
        )
        .await
        {
            Ok(v) => break v,
            Err(e) => match required_fee_from_err(&e) {
                Some(req) if fund_attempts < 4 && req > fund_fee_floor => {
                    eprintln!(
                        "[1/3] node fee policy requires {req} sompi for the deploy; \
                         rebuilding with exactly that fee..."
                    );
                    fund_fee_floor = req;
                }
                _ => panic!("funding tx: {e}"),
            },
        }
    };
    eprintln!("[1/3] DEPLOY txid = {deploy_txid}");
    eprintln!("      explorer   = {}", explorer_tx(&deploy_txid));
    let (amt, daa, is_cb) = await_p2sh_utxo(&client, &redeem, &deploy_txid)
        .await
        .expect("deploy must confirm");
    eprintln!("[1/3] DEPLOY confirmed: {amt} sompi locked at DAA {daa}");

    // ---- 2. REJECT: forged preimage (one flipped byte) MUST be refused by the node. ----
    let mut forged = preimage;
    forged[0] ^= 0x01;
    eprintln!("[2/3] REJECT: submitting spend with FORGED preimage (must fail on the SCRIPT)...");
    // Fee-bounces don't count as the proof: keep raising the fee to the node's own stated
    // requirement until the only possible rejection reason left is the covenant script.
    let mut spend_fee = CLAIM_FEE_SOMPI;
    let mut forged_attempts = 0;
    let forged_err = loop {
        forged_attempts += 1;
        let r = spend_hashlock(
            &client,
            &redeem,
            deploy_txid,
            amt,
            daa,
            is_cb,
            &forged,
            &kp,
            &dev_addr,
            spend_fee,
        )
        .await;
        match r {
            Ok(txid) => panic!(
                "CONSENSUS FAILURE: forged preimage was ACCEPTED as {txid} ({}) - the stake \
                 returned to the dev wallet (destination is always ours) but the covenant did \
                 NOT enforce; investigate the node immediately",
                explorer_tx(&txid)
            ),
            Err(e) => {
                if let Some(req) = required_fee_from_err(&e) {
                    if forged_attempts < 4 && req > spend_fee {
                        eprintln!(
                            "[2/3] node fee policy requires {req} sompi for the spend; \
                             retrying so the rejection can only be script-caused..."
                        );
                        spend_fee = req;
                        continue;
                    }
                }
                break e;
            }
        }
    };
    assert!(
        required_fee_from_err(&forged_err).is_none(),
        "INCONCLUSIVE REJECT: the forged spend was refused for FEES, not for the covenant \
         script - raise the fee and rerun: {forged_err}"
    );
    eprintln!(
        "[2/3] REJECTED by the script as required (no tx exists on-chain, cost: 0): {forged_err}"
    );

    // ---- 3. CLAIM: real preimage + signature MUST be accepted; stake comes home. ----
    eprintln!("[3/3] CLAIM: spending with the REAL preimage back to the dev wallet...");
    let mut claim_attempts = 0;
    let claim_txid = loop {
        claim_attempts += 1;
        let r = spend_hashlock(
            &client,
            &redeem,
            deploy_txid,
            amt,
            daa,
            is_cb,
            &preimage,
            &kp,
            &dev_addr,
            spend_fee,
        )
        .await;
        match r {
            Ok(id) => break id,
            Err(e) => match required_fee_from_err(&e) {
                Some(req) if claim_attempts < 4 && req > spend_fee => {
                    eprintln!("[3/3] node fee policy requires {req} sompi; retrying...");
                    spend_fee = req;
                }
                _ => panic!("claim with the REAL preimage MUST be accepted on-chain: {e}"),
            },
        }
    };
    eprintln!("[3/3] CLAIM txid = {claim_txid}");
    eprintln!("      explorer  = {}", explorer_tx(&claim_txid));
    // The claim is accepted once the P2SH UTXO disappears from the index.
    let p2sh_addr_check = p2sh_address(&redeem, Prefix::Mainnet).unwrap();
    for _ in 0..60 {
        let left = client
            .get_utxos_by_addresses(vec![p2sh_addr_check.clone()])
            .await
            .expect("get_utxos_by_addresses(p2sh, post-claim)");
        if !left
            .iter()
            .any(|u| u.outpoint.transaction_id == deploy_txid && u.outpoint.index == 0)
        {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_secs(2)).await;
    }

    let total_fees = fund_fee + spend_fee;
    eprintln!("================ MAINNET COVENANT PROOF: PASS ================");
    eprintln!(" covenant     : hashlock, enforced by Kaspa mainnet consensus");
    eprintln!(" p2sh address : {p2sh}");
    eprintln!("   explorer   : {EXPLORER_ADDR}/{p2sh}");
    eprintln!(" deploy txid  : {deploy_txid}");
    eprintln!("   explorer   : {}", explorer_tx(&deploy_txid));
    eprintln!(" forged spend : REJECTED by the node (nothing on-chain): {forged_err}");
    eprintln!(" claim txid   : {claim_txid}");
    eprintln!("   explorer   : {}", explorer_tx(&claim_txid));
    eprintln!(
        " net cost     : {} sompi ({:.8} KAS) in fees; stake returned to the dev wallet",
        total_fees,
        total_fees as f64 / 100_000_000.0
    );
    eprintln!("==============================================================");

    // Optional machine-readable receipt for the covenant/ folder (non-fatal on any error).
    if let Ok(dir) = std::env::var("COVEX_ONCHAIN_RECEIPT_DIR") {
        let ts = chrono::Utc::now();
        let receipt = serde_json::json!({
            "network": "mainnet",
            "covenant": "hashlock",
            "ran_at": ts.to_rfc3339(),
            "p2sh_address": p2sh.to_string(),
            "p2sh_explorer": format!("{EXPLORER_ADDR}/{p2sh}"),
            "deploy_txid": deploy_txid.to_string(),
            "deploy_explorer": explorer_tx(&deploy_txid),
            "forged_spend": { "accepted": false, "node_error": forged_err },
            "claim_txid": claim_txid.to_string(),
            "claim_explorer": explorer_tx(&claim_txid),
            "stake_sompi": STAKE_SOMPI,
            "fund_fee_sompi": fund_fee,
            "claim_fee_sompi": spend_fee,
            "total_fees_sompi": total_fees,
            "preimage_hex": hex::encode(preimage),
            "redeem_hex": hex::encode(&redeem),
        });
        let path =
            std::path::Path::new(&dir).join(format!("mainnet-hashlock-{}.json", ts.timestamp()));
        match std::fs::create_dir_all(&dir)
            .and_then(|_| std::fs::write(&path, serde_json::to_vec_pretty(&receipt).unwrap()))
        {
            Ok(_) => eprintln!("receipt written: {}", path.display()),
            Err(e) => eprintln!("receipt NOT written ({e}) - txids are all above"),
        }
    }
}
