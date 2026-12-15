//! DEPLOY-ONLY hashlock covenant (ignored by default; run it from `covenant/tui.sh` or
//! `covenant/run-mainnet-test.sh` on the box).
//!
//! NOT A PROOF - AN OPERATOR UTILITY. The consensus proof lives in `onchain_mainnet.rs`
//! (deploy -> forged-preimage REJECT -> real-preimage CLAIM, all in one run). That test claims
//! its own stake back, so the one journey it can never exercise is the HOLDER's: loading a
//! recovery kit on the website's /recover page and claiming a live covenant in the browser.
//! This test creates exactly that situation on purpose:
//!
//!   1. DEPLOY a small stake into a fresh hashlock P2SH (same shape as the proof test).
//!   2. Emit a browser-pasteable RECOVERY KIT (printed, and written into the receipts dir).
//!   3. STOP. The stake is deliberately LEFT LOCKED at the covenant address.
//!
//! The operator then claims it end to end on /recover: paste the kit (the preimage prefills
//! from `revealed_secret`), set a destination, paste the SAME dev wallet key this run signed
//! with (it signs locally in the browser), Sign & broadcast. Until someone does that, the
//! stake stays locked - nothing can be lost, because the kit plus the RECOVERY lines printed
//! BEFORE any KAS moves reclaim it at any time, in the browser or via the TUI's [s] sweep
//! (redeem hex + secret hex, selectors empty, sequence 0).
//!
//! Same triple gate as every mainnet spender in this folder: the dev wallet key plus both ack
//! strings, and the key must derive a committed dev wallet identity before anything signs.

use super::covenant_onchain_mainnet::{
    await_p2sh_utxo, explorer_tx, fund_p2sh_mainnet, refuse_unknown_dev_wallet,
    required_fee_from_err, EXPLORER_ADDR, STAKE_SOMPI,
};
use super::*;
use kaspa_addresses::Version;

/// The recovery-kit JSON for a deployed hashlock, matching the website's kit format v2.
///
/// FIELD NAMES ARE A CONTRACT with the frontend: `RecoveryKitModal.jsx` writes this same
/// object shape, and `normalizeKit()` in `frontend/src/pages/Recover.jsx` reads
/// `covenant.{tx_id, network, p2sh_address, redeem_kind, redeem_script_hex, revealed_secret,
/// ...}` when a holder pastes a kit. A silent rename here would make the paste degrade (for
/// example, a lost `revealed_secret` stops the preimage prefilling), so the field set is
/// pinned by `recovery_kit_field_names_match_the_recover_page` below.
pub(crate) fn hashlock_recovery_kit(
    deploy_txid: &str,
    p2sh_addr: &str,
    redeem: &[u8],
    preimage: &[u8; 32],
) -> serde_json::Value {
    serde_json::json!({
        "covex_recovery_kit_version": 2,
        "note": "Self-custody recovery data for a hashlock covenant deployed by the covenant \
                 testing TUI (deploy-only run). Enforced by the Kaspa chain, not by Covex. \
                 Contains no private keys.",
        "covenant": {
            "tx_id": deploy_txid,
            "network": "mainnet",
            "p2sh_address": p2sh_addr,
            "redeem_kind": "hashlock",
            "redeem_script_hex": hex::encode(redeem),
            "script_hash": hex::encode(blake2b256(redeem)),
            "receiving_addresses": null,
            "lock_daa": null,
            "offline_claimable": true,
            "liveness_note": "hashlock: claimable at any time by revealing the committed \
                              preimage plus a signature from the committed key. Any Kaspa \
                              node honours it; no Covex involvement is needed.",
            "branch_roles": { "claim": "the committed key holder, revealing the preimage" },
            "revealed_secret": hex::encode(preimage),
            "oracle_pubkey": null,
        },
    })
}

#[cfg(test)]
mod recovery_kit_shape_tests {
    use super::*;

    /// Pins the exact field names `normalizeKit()` (Recover.jsx) and the kit modal read.
    /// If this fails after an edit, the BROWSER PASTE is what just broke - fix the kit,
    /// never the assertion, unless the frontend contract moved first.
    #[test]
    fn recovery_kit_field_names_match_the_recover_page() {
        let redeem = [0xaau8, 0x20, 0x01, 0x02];
        let preimage = [7u8; 32];
        let kit = hashlock_recovery_kit("txid123", "kaspa:pexample", &redeem, &preimage);

        assert_eq!(kit["covex_recovery_kit_version"], 2);
        let c = &kit["covenant"];
        assert_eq!(c["tx_id"], "txid123");
        assert_eq!(c["network"], "mainnet");
        assert_eq!(c["p2sh_address"], "kaspa:pexample");
        assert_eq!(c["redeem_kind"], "hashlock");
        assert_eq!(c["redeem_script_hex"], hex::encode(redeem));
        assert_eq!(c["revealed_secret"], hex::encode(preimage));
        assert_eq!(c["offline_claimable"], true);
        // Enrichment fields the paste side tolerates as null but expects to EXIST
        // (absence is drift, and drift on a recovery surface is found on someone's worst day).
        for key in [
            "script_hash",
            "receiving_addresses",
            "lock_daa",
            "liveness_note",
            "branch_roles",
            "oracle_pubkey",
        ] {
            assert!(c.get(key).is_some(), "recovery kit lost the '{key}' field");
        }
    }
}

/// DEPLOY-ONLY: lock a fresh stake into a hashlock covenant, emit its recovery kit, STOP.
/// The stake stays claimable by the operator on the website's /recover page.
/// Run via `covenant/tui.sh` or:
///   cargo test --release --bin covex-backend mainnet_covenant_hashlock_deploy_only -- \
///     --ignored --nocapture
#[tokio::test]
#[ignore]
async fn mainnet_covenant_hashlock_deploy_only() {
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
        "refusing: this deploys REAL KAS on MAINNET (and leaves it locked until you claim \
         it); set COVEX_ONCHAIN_TEST_MAINNET_ACK=i-understand-this-spends-real-kas to proceed"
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
    eprintln!("covenant  : hashlock (OpBlake2b <h32> OpEqualVerify <xonly> OpCheckSig)");
    eprintln!("mode      : DEPLOY ONLY - the stake stays locked for YOU to claim on /recover");
    eprintln!("p2sh addr : {p2sh}");
    eprintln!("  explorer: {EXPLORER_ADDR}/{p2sh}");
    // RECOVERY DATA - printed BEFORE any KAS moves. Whatever happens after this line, the
    // stake is reclaimable forever with this preimage + the dev key (nothing can be lost):
    eprintln!("RECOVERY preimage (hex): {}", hex::encode(preimage));
    eprintln!("RECOVERY redeem   (hex): {}", hex::encode(&redeem));

    // ---- DEPLOY: the only KAS this test moves. Fee-adaptive like the proof test. ----
    eprintln!(
        "DEPLOY: locking {} sompi ({:.5} KAS) into the covenant...",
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
                        "DEPLOY: node fee policy requires {req} sompi; rebuilding with \
                         exactly that fee..."
                    );
                    fund_fee_floor = req;
                }
                _ => panic!("funding tx: {e}"),
            },
        }
    };
    eprintln!("DEPLOY txid = {deploy_txid}");
    eprintln!("   explorer = {}", explorer_tx(&deploy_txid));
    let (amt, daa, _is_cb) = await_p2sh_utxo(&client, &redeem, &deploy_txid)
        .await
        .expect("deploy must confirm");
    eprintln!("DEPLOY confirmed: {amt} sompi locked at DAA {daa} - and it STAYS locked");

    // ---- The kit: written to the receipts dir AND printed, so a lost file still works. ----
    let kit = hashlock_recovery_kit(
        &deploy_txid.to_string(),
        &p2sh.to_string(),
        &redeem,
        &preimage,
    );
    let kit_pretty = serde_json::to_string_pretty(&kit).expect("kit json");
    let mut kit_path_note = String::from("not written (COVEX_ONCHAIN_RECEIPT_DIR unset)");
    if let Ok(dir) = std::env::var("COVEX_ONCHAIN_RECEIPT_DIR") {
        // Same filename convention as the site's own kit download (covex-recovery-<tx16>.json),
        // and it lands in receipts/ so the TUI's [v] viewer shows it as the latest receipt.
        let txid_str = deploy_txid.to_string();
        let path = std::path::Path::new(&dir).join(format!(
            "covex-recovery-{}.json",
            &txid_str[..16.min(txid_str.len())]
        ));
        match std::fs::create_dir_all(&dir)
            .and_then(|_| std::fs::write(&path, kit_pretty.as_bytes()))
        {
            Ok(_) => kit_path_note = path.display().to_string(),
            Err(e) => kit_path_note = format!("NOT written ({e}) - copy the JSON above"),
        }
    }

    eprintln!("---------------- RECOVERY KIT (paste this on /recover) ----------------");
    eprintln!("{kit_pretty}");
    eprintln!("-----------------------------------------------------------------------");

    eprintln!("================ HASHLOCK DEPLOYED - READY FOR YOU TO CLAIM ================");
    eprintln!(" the {amt}-sompi stake is LOCKED at the covenant until someone claims it");
    eprintln!(" p2sh address : {p2sh}");
    eprintln!("   explorer   : {EXPLORER_ADDR}/{p2sh}");
    eprintln!(" deploy txid  : {deploy_txid}");
    eprintln!("   explorer   : {}", explorer_tx(&deploy_txid));
    eprintln!(" deploy fee   : {fund_fee} sompi");
    eprintln!(" kit file     : {kit_path_note}");
    eprintln!(" CLAIM IT IN THE BROWSER (the holder journey this exists to exercise):");
    eprintln!("   1. open the Covex site's Recover page (/recover)");
    eprintln!("   2. paste the recovery kit JSON above (or upload the kit file)");
    eprintln!("   3. the preimage prefills from the kit; set the destination to an address");
    eprintln!("      you control (the dev wallet above is fine)");
    eprintln!("   4. choose 'Paste key' and paste the SAME dev wallet key this run used;");
    eprintln!("      it signs locally in the browser and is never transmitted");
    eprintln!("   5. Sign & broadcast, then watch the txid on the explorer");
    eprintln!(" FALLBACK (no browser): TUI [s] recovery sweep with the RECOVERY redeem hex +");
    eprintln!("   preimage hex printed above; branch selectors empty; sequence 0");
    eprintln!("============================================================================");
    eprintln!("ok: deployed and stopped; nothing was claimed by this run ON PURPOSE");
}
