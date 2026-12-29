use crate::covenant_types;
use crate::db;
use crate::ui_generator;
use kaspa_addresses::Address;
use kaspa_rpc_core::api::rpc::RpcApi;
use kaspa_rpc_core::RpcTransaction;
use kaspa_wrpc_client::KaspaRpcClient;
use std::sync::Arc;
use tracing::{debug, error, info, warn};

// Historic BlockDAG Crawler - walks the selected-parent chain backward from tip.
//
// Detects *ALL* possible covenants (to match/exceed the official Kaspa TN12 explorer)
// by scanning BOTH tx.payload AND every output's script_public_key for the
// Toccata covenant opcodes (aa20/aa21/aa22/aa23).
//
// Raw/non-Covex covenants get "EXPLORER" tier + basic auto UI.
// Covex-enhanced ones (treasury payment) get full tiered treatment + rich UIs.
//
// Tier determined by Output[1] → treasury P2PKH address (Covex-specific).
//
// THIS IS THE ONLY CODE ALLOWED TO WRITE TO the covenants database.

const MAX_WALK_DISTANCE: u64 = 5_000_000; // Increased to catch more historic covenants on TN10/TN12 (full DAG coverage)
                                          // Forward-tail window (C3): when the watermark is far below the tip, walk only this many
                                          // recent DAA each cycle so NEW covenants index immediately and the health signal reflects
                                          // tip coverage, instead of re-walking a million blocks of history every cycle (which
                                          // stalled TN12). The deferred deep history is HANDED to the backfill task (run_backfill),
                                          // not dropped. In steady state the gap is tiny so this never binds.
const FORWARD_WINDOW: u64 = 5_000;

/// The covenant table key for a crawler-observed transaction: the BARE txid.
/// Never append an output-index suffix here — the archival import writes bare txids,
/// and a suffixed crawler key would file the same covenant under a second row instead
/// of landing on the ON CONFLICT arm (the duplicate-pair defect this replaced).
pub(crate) fn crawler_tx_key(txh: &str) -> String {
    txh.to_string()
}
// What a treasury output buys is decided by `covenant_types::tier_from_amount`, which reads the
// live pricing table. The crawler deliberately holds NO threshold of its own: it used to carry
// its own 100/500/1000 KAS copy of the ladder, and a second copy of a price is a price that gets
// changed in one place.

/// Kaspa mainnet Toccata hard-fork activation DAA score. SilverScript covenant opcodes are
/// consensus-INVALID on mainnet before this height, so any aa20-aa23 byte match in a pre-fork
/// mainnet block is a coincidental ordinary output (P2SH/multisig/inscription), never a covenant.
/// The crawler floors mainnet covenant indexing at this DAA (defense in depth alongside the
/// CRAWL_START_DAA backfill floor) so no scan can ever fabricate pre-fork "covenants".
use crate::db::TOCCATA_MAINNET_ACTIVATION_DAA;

// ── Backfill task tuning (crawler::run_backfill) ──────────────────────────────
// The backfill walks the deferred deep range the forward crawler tails past, in bounded
// chunks so it chips away without monopolising the node. Both are env-overridable for ops.
const BACKFILL_CHUNK_BLOCKS: u64 = 2_000; // blocks walked per backfill cycle (COVEX_BACKFILL_CHUNK)
const BACKFILL_STEP_SLEEP_MS: u64 = 500; // pause between chunks while active (COVEX_BACKFILL_INTERVAL_MS)
                                         // Consecutive zero-progress cycles tolerated on a saved resume cursor before re-seeding the
                                         // descent from the live tip. Guards against a persisted cursor_hash pointing at a block the
                                         // node reorged/pruned out (e.g. after a resync to a lower tip - the documented TN10 failure),
                                         // which would otherwise retry the same dead hash forever and silently stall the deep backfill.
const BACKFILL_STALE_CURSOR_MAX_STRIKES: u32 = 3;

fn treasury_script_hex(treasury_addr: &Address) -> Option<String> {
    let payload = treasury_addr.payload.as_slice();
    // For 32-byte payloads (Schnorr P2PK), the script is 20<key>ac
    // For 20-byte payloads (P2PKH), the script is 76a914<hash160>88ac
    match payload.len() {
        32 => Some(format!("20{}ac", hex::encode(payload))),
        20 => Some(format!("76a914{}88ac", hex::encode(payload))),
        _ => None,
    }
}

/// Extract the bech32 address from a Schnorr P2PK output script (20<32-byte-pubkey>ac) using the
/// caller's NETWORK PREFIX. The bech32 checksum is prefix-dependent, so a mainnet covenant's
/// creator MUST be derived with Prefix::Mainnet (kaspa:); the old hardcoded testnet prefix made a
/// real mainnet covenant render a kaspatest: deployer. Returns None if not a Schnorr P2PK.
fn address_from_p2pk_script(spk_hex: &str, prefix: kaspa_addresses::Prefix) -> Option<String> {
    if spk_hex.len() == 68 && spk_hex.starts_with("20") && spk_hex.ends_with("ac") {
        let payload = hex::decode(&spk_hex[2..66]).ok()?;
        let addr = Address::new(prefix, kaspa_addresses::Version::PubKey, &payload);
        Some(addr.to_string())
    } else {
        None
    }
}

/// The creator address the crawler is allowed to write, or `""` for the honest "unknown".
///
/// It is the wallet the transaction's FIRST output pays, and only when that output is a Schnorr
/// P2PK - the shape the legacy Covex deploy path produces, where output 0 is the deployer's own
/// self-payment. Everything else records the empty string.
///
/// WHY THE FALLBACK IS EMPTY AND NOT `addr`. It used to be the covenant's own address, i.e. a
/// P2SH SCRIPT address, or the `covenant_ref:<txid>` pseudo-address when the opcode was found
/// only in the payload. That is the same defect `indexer::indexed_creator_addr` was written to
/// remove, and the crawler is the primary discovery path, so it mattered more here. It bites
/// hardest on THIS REPO'S OWN P2SH deploy shape, which puts the covenant at output 0 and the
/// deployer's change at output 1 (covenant_builder, `p2sh_deploy` / `submit_deploy`): the P2PK
/// parse fails, and the row was then stamped with a creator that can never verify a signature
/// (kaspa_msg fails closed on a non-PubKey address version). The real deployer met
/// `signer != creator` -> FORBIDDEN "Only the original covenant deployer can edit this
/// configuration", permanently, while every reader of the row saw a creator that looked known.
/// An unknown creator is a fact, so it is written as one, and the terminal-config handler
/// already reads an empty creator as "no known on-chain deployer yet".
///
/// This is a NARROWING: every address it still returns, it returned before.
fn crawler_creator_addr(
    first_output_spk_hex: Option<&str>,
    network: &str,
    prefix: kaspa_addresses::Prefix,
) -> String {
    let Some(spk_hex) = first_output_spk_hex else {
        return String::new();
    };
    match address_from_p2pk_script(spk_hex, prefix) {
        // Defense-in-depth (never again): a mainnet covenant must NEVER persist a testnet-prefixed
        // wallet. If any derivation path ever regresses to a kaspatest: address on mainnet, record
        // no creator rather than the wrong-network string. The old fallback here was the covenant
        // address, which is the defect above wearing a safety label.
        Some(a) if network.starts_with("mainnet") && a.starts_with("kaspatest:") => String::new(),
        Some(a) => a,
        None => String::new(),
    }
}

/// Derive the REAL bech32 address an output's script_public_key pays to (P2SH for a covenant
/// output, P2PK/P2PKH otherwise), using the same consensus routine the rest of the codebase
/// uses. Returns None when the script is not a standard pay-to form. This replaces the old
/// fabricated `prefix:first-32-txid-hex` string, which was never a valid bech32 address.
fn address_from_output_spk(
    spk: &kaspa_rpc_core::RpcScriptPublicKey,
    prefix: kaspa_addresses::Prefix,
) -> Option<String> {
    use kaspa_consensus_core::tx::{ScriptPublicKey, ScriptVec};
    // Reconstruct a consensus ScriptPublicKey from the RPC spk (version + script bytes) so the
    // derivation does not depend on the RPC/consensus type alias staying identical across
    // crate versions.
    let consensus_spk = ScriptPublicKey::new(spk.version(), ScriptVec::from_slice(spk.script()));
    kaspa_txscript::extract_script_pub_key_address(&consensus_spk, prefix)
        .ok()
        .map(|a| a.to_string())
}

fn determine_tier_from_outputs(tx: &RpcTransaction, treasury_script: &str) -> (String, u64) {
    if tx.outputs.len() < 2 {
        return ("EXPLORER".to_string(), 0);
    }
    let o1 = &tx.outputs[1];
    let spk_hex = hex::encode(o1.script_public_key.script());
    let amount = o1.value;
    // Match either P2PKH (50 hex: 76a914<hash160>88ac) or Schnorr P2PK (68 hex: 20<key>ac)
    let is_treasury = spk_hex == treasury_script
        || (spk_hex.len() == 50
            && treasury_script.len() >= 46
            && spk_hex.starts_with("76a914")
            && spk_hex.ends_with("88ac")
            && spk_hex[6..46] == treasury_script[6..46])
        || (spk_hex.len() == 68
            && treasury_script.len() >= 66
            && spk_hex.starts_with("20")
            && spk_hex.ends_with("ac")
            && spk_hex[2..66] == treasury_script[2..66]);
    if !is_treasury {
        return ("EXPLORER".to_string(), 0); // Raw / unverified covenant visible to all
    }
    // One credit rule for the whole backend. An amount below the cheapest paid tier buys
    // nothing and stays EXPLORER, exactly as the payment verifier refuses an underpay.
    let tier = match covenant_types::tier_from_amount(amount) {
        Some(t) => t,
        None => return ("EXPLORER".to_string(), 0),
    };
    (tier.to_string(), amount)
}

/// Auto-generate a logic summary from covenant type, category and amount
fn auto_summary(
    covenant_type: &str,
    category: &str,
    amount_sompi: u64,
    network_label: &str,
) -> String {
    let kas = amount_sompi as f64 / 100_000_000.0;
    format!("{} covenant (category: {}) locking {:.2} KAS on Kaspa BlockDAG {}. Extracted automatically from on-chain UTXO data.", covenant_type, category, kas, network_label)
}

/// True once the operator flips the mainnet covenant gate on (Toccata activation).
pub(crate) fn mainnet_covenants_enabled() -> bool {
    std::env::var("COVEX_MAINNET_COVENANTS_ENABLED").as_deref() == Ok("true")
}

/// The honesty gate (GATE 1 / 1.5): on mainnet, a bare aa20-aa23 output is indistinguishable
/// from an ordinary P2SH/multisig/inscription until Toccata makes covenants valid, so we
/// index ZERO mainnet covenants until the operator flips the gate. Testnets are never gated.
/// Pure + testable so the irreversible gate-flip can be asserted in CI before launch.
fn covenant_indexing_gated(network: &str, mainnet_enabled: bool) -> bool {
    network.starts_with("mainnet") && !mainnet_enabled
}

/// Index every covenant in one selected-chain block: scan each tx's payload + output scripts for
/// the covenant opcodes, apply the mainnet honesty gate, and upsert the matches. Returns the
/// number of rows inserted/updated this block (for the caller's batch tally).
///
/// Shared by BOTH the forward walk (run_crawler) and the deep backfill (run_backfill) so there is
/// exactly ONE copy of the money-path-adjacent indexing + honesty-gate logic; the two callers
/// differ only in WHICH range of the chain they feed it. `insert_covenant` is idempotent
/// (ON CONFLICT(tx_id) preserves paid tier + creator metadata, the script-dedup guard prevents
/// inflation, and the discovery event fires only on first sighting), so feeding the same block
/// twice - which the backfill does for the recent window it overlaps with the forward walk - is a
/// safe no-op, never a duplicate.
async fn index_block_covenants(
    db: &db::Db,
    block: &kaspa_rpc_core::RpcBlock,
    network: &str,
    treasury_script: &str,
    total_found: u64,
) -> usize {
    let daa = block.header.daa_score;
    // Deployed events follow their own coins; only coins already in the event store match.
    crate::platform::observe_block(block).await;
    // Toccata DAA floor (honesty GATE 1.5): covenants are consensus-invalid on mainnet before the
    // activation DAA, so a pre-fork mainnet block can only carry coincidental aa20-aa23 bytes, never
    // a real covenant. Reject the whole block by height so even a full/backfill rescan with a
    // mis-set scan floor can never index fabricated pre-fork covenants.
    //
    // Testnets are not floored here, because the fork is a mainnet activation and does not bind
    // one. That is now an INDEXING statement and nothing more: since 2026-09-07 db::query_covenants
    // serves only rows whose network is mainnet, and the /covenants handler refuses a non-mainnet
    // filter outright with `network_unsupported`, so a testnet row this crawler admitted is stored
    // and never served to anyone. The existing testnet rows are kept for the same reason: unserved,
    // undeleted. In production this crawler runs on mainnet anyway (the address prefix below is
    // pinned to it).
    if network.starts_with("mainnet") && daa < TOCCATA_MAINNET_ACTIVATION_DAA {
        return 0;
    }
    // MAINNET ONLY: this crawler serves one chain, so the address prefix is pinned rather than
    // chosen. crawler_creator_addr's kaspatest: rejection stays as the backstop behind this.
    let prefix = kaspa_addresses::Prefix::Mainnet;
    let mut inserted = 0usize;
    // Event and game instances from the chain itself (genesis payloads and step payloads).
    if !covenant_indexing_gated(network, mainnet_covenants_enabled()) {
        crate::chain_discovery::observe_block(db, block).await;
    }

    // Broad scan for *ALL* covenants: check payload + every output script for opcodes.
    // This captures raw covenants (manual deploys, other tools, experiments) in addition
    // to Covex-structured ones. Matches the volume seen on the official Kaspa explorer.
    for tx in &block.transactions {
        let pl = hex::encode(&tx.payload);
        let mut covenant_script = pl.clone();
        // The SilverScript covenant envelope is a payload PREFIX (aa20..aa23 +
        // payload). A substring match false-positives on arbitrary payload
        // bytes (inscriptions, KRC-20 envelopes) - critical on mainnet where
        // honest data matters most.
        let is_envelope = |h: &str| {
            h.starts_with("aa20")
                || h.starts_with("aa21")
                || h.starts_with("aa22")
                || h.starts_with("aa23")
        };
        let mut has_covenant_opcode = is_envelope(&pl);
        // The script_public_key of the output that actually carries the covenant opcode,
        // so we can derive its REAL on-chain (P2SH) address instead of fabricating one.
        let mut covenant_spk: Option<&kaspa_rpc_core::RpcScriptPublicKey> = None;
        // The value (in sompi) of that covenant-carrying output, so amount_kaspa reflects what the
        // covenant actually locks, NOT tx.outputs[0] (which is the deployer change / P2PK output).
        // Stays None for a payload-only (envelope) detection with no on-chain locking output.
        let mut covenant_output_value: Option<u64> = None;

        // Output scripts: covenants are P2SH-wrapped, so the envelope may sit
        // mid-script (after preceding opcodes). Scripts are small and structured,
        // so substring matching is safe here - unlike free-form payloads, where
        // only a prefix match avoids inscription false positives.
        for out in &tx.outputs {
            let sh = hex::encode(out.script_public_key.script());
            if sh.contains("aa20")
                || sh.contains("aa21")
                || sh.contains("aa22")
                || sh.contains("aa23")
            {
                has_covenant_opcode = true;
                covenant_spk = Some(&out.script_public_key);
                covenant_output_value = Some(out.value);
                // Prefer the first output script that carries the opcode for classification
                if covenant_script == pl {
                    covenant_script = sh;
                }
                break;
            }
        }

        if !has_covenant_opcode {
            continue;
        }

        // Mainnet honesty gate. SilverScript covenants are INVALID on mainnet
        // until the Toccata hard fork activates (June 2026 window). Any aa20-aa23
        // match on mainnet today is a coincidental ordinary output (standard P2SH,
        // multisig, inscription bytes), NOT a covenant. We index ZERO mainnet
        // covenants until the operator confirms Toccata is live by setting
        // COVEX_MAINNET_COVENANTS_ENABLED=true. The crawler keeps walking so it is
        // ready to backfill the instant real covenants appear.
        if covenant_indexing_gated(network, mainnet_covenants_enabled()) {
            continue;
        }

        // The crawler never infers a tier from what it sees on the chain. Granting one needs a
        // route that puts a treasury output on the chain; there are two, and `indexer::
        // indexed_tier` names them and says what each actually checks. Neither is here.
        let _ = determine_tier_from_outputs(tx, treasury_script);
        let tier = "EXPLORER".to_string();

        // The value the covenant actually locks: the covenant-carrying output, not tx.outputs[0]
        // (the deployer change / P2PK output). A payload-only detection has no on-chain locking
        // output, so we conservatively store 0 rather than attribute an unrelated output's value.
        let amt = covenant_output_value.unwrap_or(0);
        let txh = tx
            .verbose_data
            .as_ref()
            .map(|v| v.transaction_id.to_string())
            .unwrap_or_else(|| format!("{}-tx", block.header.hash));
        let tid = crawler_tx_key(&txh);
        let ctype = classify(&covenant_script);
        let cat = categorize(&covenant_script);
        // The covenant's address is the REAL on-chain address its locking output pays to
        // (a valid bech32 P2SH for a covenant output). When the opcode was found only in
        // the payload envelope (no derivable output script), we have no on-chain locking
        // script to address, so use an honest `covenant_ref:<txid>` identifier rather than
        // fabricating an invalid bech32 string (the old `prefix:first-32-hex-of-txid` bug).
        let addr = covenant_spk
            .and_then(|spk| address_from_output_spk(spk, prefix))
            .unwrap_or_else(|| format!("covenant_ref:{txh}"));
        // The deployer wallet, when output[0] is a Schnorr P2PK that names one, and the empty
        // string otherwise. It is never `addr`: see `crawler_creator_addr` for why a script
        // address (or a covenant_ref: pseudo-address) is not a creator. `.first()` rather than
        // `[0]`, because a payload-only detection on an output-less transaction would panic the
        // crawl loop on the index.
        let deployer_script_hex = tx
            .outputs
            .first()
            .map(|o| hex::encode(o.script_public_key.script()));
        let creator = crawler_creator_addr(deployer_script_hex.as_deref(), network, prefix);
        let shash = crate::compute_script_hash(&covenant_script);

        // Classify with the shared prefix helper rather than matching literals: an unlisted
        // mainnet spelling used to fall through to the "TN-12" arm and label a mainnet
        // covenant with the wrong chain.
        let nlabel = if crate::covenant_builder::is_mainnet(network) {
            "Mainnet"
        } else {
            network
        };
        let summary = auto_summary(&ctype, &cat, amt, nlabel);
        if total_found.is_multiple_of(100) {
            info!(
                "[CRAWLER-{}] discovered {} covenants so far (latest DAA {})",
                network, total_found, daa
            );
        }
        let recv_addrs = serde_json::to_string(&[&addr]).unwrap_or_default();
        // Store the best script (output script preferred over payload for raw detection)
        let stored_script = &covenant_script;
        match db::insert_covenant(
            db,
            &tid,
            &addr,
            amt,
            &shash,
            stored_script,
            &ctype,
            &cat,
            &creator,
            "",
            daa,
            &tier,
            &summary,
            &recv_addrs,
            network,
        )
        .await
        {
            Ok(_) => {
                inserted += 1;
                // Record the selected-chain block this was discovered in, so the reorg
                // reconciler can detect if it later leaves the chain. Also clears any
                // stale reorg flag (re-discovery proves it is back on the chain).
                let _ =
                    db::mark_covenant_seen_in_block(db, &tid, &block.header.hash.to_string()).await;
                let indexed = crate::indexer::detail_annotation(
                    &tid,
                    stored_script,
                    None,
                    Some(&hex::encode(&tx.payload)),
                );
                info!(
                    "Crawler: FOUND {} {} DAA={} amt={}K tier={} script={} zk_precompile={}",
                    ctype,
                    &tid[..16],
                    daa,
                    amt as f64 / 1e8,
                    tier,
                    &stored_script[..40.min(stored_script.len())],
                    indexed["zk_tags"]["has_op_zk_precompile"]
                        .as_bool()
                        .unwrap_or(false),
                );
                // Honest enforcement label, so the auto-generated UI's trust banner can't
                // call a consensus-enforced covenant "dangerous" NOR claim "on-chain" for
                // an oracle-resolved covenant. Uses the SAME type-driven override as the
                // JSON path (covenant_summary_json): prediction-market / binary_oracle_select
                // / oracle_enforced / oracle_escrow -> hybrid (custody is on-chain but the
                // Covex oracle co-signature releases the funds), else the raw on-chain
                // script classification.
                let greality =
                    crate::covenant_catalog::enforcement_reality_label(&ctype, &covenant_script)
                        .to_string();
                let (gdb, gid, gty, gcat, ghash, _gaddr, gcreator, gt) = (
                    db.clone(),
                    tid.clone(),
                    ctype.clone(),
                    cat.clone(),
                    shash.clone(),
                    addr.clone(),
                    creator.clone(),
                    tier.to_string(),
                );
                tokio::spawn(async move {
                    let cfg = covenant_types::UiGenerationConfig {
                        covenant_id: gid.clone(),
                        covenant_name: format!("{} {}", gty, &gid[..8]),
                        category: gcat,
                        script_hash: ghash,
                        // No form fields are derivable from the indexed record, so the
                        // generated page is a read-only fact sheet (see ui_generator).
                        parameters: Vec::new(),
                        is_enhanced: gt != "FREE" && gt != "EXPLORER",
                        disclosure_level: if gt == "FREE" || gt == "EXPLORER" {
                            "limited".into()
                        } else {
                            "full".into()
                        },
                        creator_addr: gcreator,
                        enforcement_reality: greality,
                    };
                    let html = ui_generator::generate_basic_ui(&cfg);
                    let slug = format!("covenant-{}", &gid[..16]);
                    let feat = gt == "MAX" || gt == "PRO";
                    let pri: i32 = match gt.as_str() {
                        "MAX" => 100,
                        "PRO" => 50,
                        "BUILDER" => 10,
                        "EXPLORER" => 0, // raw but visible
                        _ => 0,
                    };
                    let _ = db::save_generated_ui(&gdb, &gid, &gid, &gt, &html, "{}", &slug, feat)
                        .await;
                    let _ = db::set_visibility(&gdb, &gid, &gt, feat, pri, None).await;
                });
            }
            Err(e) if e.to_string().contains("UNIQUE") => {}
            Err(e) => {
                error!("Crawler: insert fail {}: {}", &tid[..16], e);
            }
        }
    }

    inserted
}

pub async fn run_crawler(
    client: Arc<KaspaRpcClient>,
    db: db::Db,
    treasury_address: String,
    start_daa: u64,
    network: String,
) {
    let treasury_addr = match Address::try_from(treasury_address.as_str()) {
        Ok(a) => a,
        Err(e) => {
            error!("Crawler: invalid treasury: {}", e);
            return;
        }
    };
    let treasury_script = match treasury_script_hex(&treasury_addr) {
        Some(s) => s,
        None => {
            error!("Crawler: treasury script fail");
            return;
        }
    };
    info!(
        "Crawler started: treasury={}, start_daa={}, network={}",
        treasury_address, start_daa, network
    );

    // Support CRAWL_FULL_RESCAN=1 env to force start from DAA=0.
    // This guarantees full historic coverage of *all* on-chain covenants from TN10/TN12
    // (opcode scan in tx payload and output scripts). Use on restart if gaps vs official explorers.
    let mut scan_daa = if std::env::var("CRAWL_FULL_RESCAN").is_ok() {
        info!(
            "CRAWL_FULL_RESCAN=1 for {} - forcing full scan from DAA 0",
            network
        );
        0u64
    } else {
        db::get_last_scanned_daa(&db, &network)
            .await
            .unwrap_or(start_daa)
    };
    let mut total_found: u64 = 0;
    // Reorg reconciliation anchor: the selected-chain sink (tip) we last diffed against.
    // Each cycle we ask the node for the chain delta since this hash; removed chain blocks
    // whose covenant txs were not re-accepted are flagged reorged (pre-finality only).
    let mut last_sink: Option<kaspa_rpc_core::RpcHash> = None;
    let mut verify_after = std::time::Instant::now();

    loop {
        if !client.is_connected() {
            verify_after = std::time::Instant::now();
            crate::node_status::report_err(&network, "node wRPC not connected (syncing or down)");
            tokio::time::sleep(std::time::Duration::from_secs(5)).await;
            continue;
        }
        // Sample network identity and sync separately from DAG responsiveness.
        // On reconnect, require a new verification before recording progress.
        if crate::covenant_builder::is_mainnet(&network)
            && std::time::Instant::now() >= verify_after
        {
            if !crate::wrpc::verified_mainnet(&client).await {
                crate::node_status::report_err(&network, "mainnet sync or index unavailable");
                tokio::time::sleep(std::time::Duration::from_secs(5)).await;
                continue;
            }
            verify_after = std::time::Instant::now() + std::time::Duration::from_secs(30);
        }
        let dag = match tokio::time::timeout(
            std::time::Duration::from_secs(15),
            client.get_block_dag_info(),
        )
        .await
        {
            Ok(Ok(d)) => d,
            Ok(Err(e)) => {
                warn!("Crawler: dag_info: {}", e);
                crate::node_status::report_err(&network, &format!("dag_info error: {}", e));
                tokio::time::sleep(std::time::Duration::from_secs(10)).await;
                continue;
            }
            Err(_) => {
                warn!("Crawler: dag_info timeout");
                crate::node_status::report_err(&network, "dag_info timeout (node likely mid-sync)");
                tokio::time::sleep(std::time::Duration::from_secs(5)).await;
                continue;
            }
        };
        let virtual_daa = dag.virtual_daa_score;
        // The node tip can REGRESS below our watermark (e.g. a node resync to a lower
        // tip - exactly what stranded TN10). If we idle as "caught up" above the tip we
        // index nothing new for hours until the node climbs back. Clamp the watermark to
        // the real tip so we always tail the chain the node actually has.
        if scan_daa > virtual_daa {
            warn!(
                "Crawler[{}]: watermark {} is above node tip {} (node resynced lower); clamping to tip",
                network, scan_daa, virtual_daa
            );
            scan_daa = virtual_daa;
            log_state_write(
                "forward watermark",
                &network,
                db::update_last_scanned_daa(&db, scan_daa, &network).await,
            );
        }
        crate::node_status::report_ok(&network, virtual_daa, scan_daa);

        // Mainnet short-circuit. SilverScript covenants cannot exist on mainnet until
        // Toccata activates, so there is nothing to index there yet. Walking up to
        // MAX_WALK_DISTANCE (~5M) blocks every cycle only to skip every match (below)
        // wastes node CPU/bandwidth and reports a permanently-behind scanned_daa.
        // Probe the tip, report caught-up (scanned == tip), and idle until the
        // operator flips COVEX_MAINNET_COVENANTS_ENABLED=true, at which point this
        // guard falls through to the normal forward walk.
        if covenant_indexing_gated(&network, mainnet_covenants_enabled()) {
            crate::node_status::report_ok(&network, virtual_daa, virtual_daa);
            tokio::time::sleep(std::time::Duration::from_secs(60)).await;
            continue;
        }

        // Reorg/finality reconciliation. Runs every cycle (even when caught up at the tip),
        // independent of the discovery walk: a chain reorg can drop a recently-indexed
        // covenant whether or not new covenants are appearing. Isolated and fail-safe -
        // any node/RPC error just re-anchors and skips the delta; it can never corrupt the
        // discovery watermark.
        last_sink =
            reconcile_reorgs(&client, &db, &network, dag.sink, virtual_daa, last_sink).await;

        if scan_daa >= virtual_daa {
            log_state_write(
                "forward watermark",
                &network,
                db::update_last_scanned_daa(&db, scan_daa, &network).await,
            );
            tokio::time::sleep(std::time::Duration::from_secs(60)).await;
            continue;
        }
        // Forward-tail floor (C3): if we are far behind, walk only the recent
        // FORWARD_WINDOW so NEW covenants index immediately and the health reflects tip
        // coverage; the deep history below is HANDED to the backfill task (run_backfill),
        // never silently dropped. In steady state this equals scan_daa, so each cycle walks
        // only the blocks added since the last cycle (no more re-walking a million blocks).
        let fw = FORWARD_WINDOW;
        let walk_floor = if virtual_daa - scan_daa > fw {
            let f = virtual_daa - fw;
            warn!(
                "Crawler[{}]: {} DAA behind; tailing the recent {} and handing [{}, {}) to the backfill task so new covenants stay current",
                network, virtual_daa - scan_daa, fw, scan_daa, f
            );
            // Hand the deferred deep range to the separate backfill task (run_backfill), which
            // walks it down to the floor. Monotonic (MAX): this span is no longer silently
            // abandoned when scan_daa ratchets to the tip below.
            log_state_write(
                "backfill gap_top",
                &network,
                db::note_backfill_gap(&db, &network, f).await,
            );
            f
        } else {
            scan_daa
        };
        let tip_hash = match dag.virtual_parent_hashes.first() {
            Some(h) => *h,
            None => {
                warn!("Crawler: no tip");
                tokio::time::sleep(std::time::Duration::from_secs(30)).await;
                continue;
            }
        };
        info!(
            "Crawler: tip DAA {} | scanned={} | walk_floor={}",
            virtual_daa, scan_daa, walk_floor
        );

        let mut cur = tip_hash;
        let mut walked = 0u64;
        let mut batch = 0usize;
        let mut lowest = virtual_daa;
        // True if the walk was cut short by a node stall/disconnect (not a clean
        // completion). Gates the watermark persist below so a partial walk never
        // corrupts the scan pointer.
        let mut walk_interrupted = false;

        for _ in 0..MAX_WALK_DISTANCE {
            if !client.is_connected() {
                walk_interrupted = true;
                break;
            }
            // A node mid-IBD answers get_block_dag_info but hangs on get_block
            // (it does not yet have the block bodies). Without a timeout here the
            // whole crawler wedges on a single await and silently stops indexing
            // until process restart. Time-bounding it lets the crawler report the
            // stall and retry each cycle, so it auto-resumes the moment the node
            // finishes syncing.
            let block = match tokio::time::timeout(
                std::time::Duration::from_secs(12),
                client.get_block(cur, true),
            )
            .await
            {
                Ok(Ok(b)) => b,
                Ok(Err(e)) => {
                    // A mid-walk RPC error is as partial as a timeout: the walk never
                    // reached walk_floor, so falling through to the clean-walk arm
                    // would persist scan_daa over a range this walk never covered.
                    // Interrupt so the hold-and-retry arm below keeps the watermark.
                    warn!(
                        "Crawler[{}]: block fail at {} mid-walk: {}; holding watermark",
                        network, cur, e
                    );
                    crate::node_status::report_err(
                        &network,
                        "get_block error mid-walk (watermark held)",
                    );
                    walk_interrupted = true;
                    break;
                }
                Err(_) => {
                    warn!(
                        "Crawler[{}]: get_block timeout (node likely mid-sync); retrying",
                        network
                    );
                    crate::node_status::report_err(&network, "get_block timeout (node serving dag_info but not block bodies; still syncing)");
                    walk_interrupted = true;
                    break;
                }
            };
            let daa = block.header.daa_score;
            lowest = daa.min(lowest);
            // Stop once we reach already-covered territory (or the forward-tail floor):
            // everything from here down was scanned in a prior cycle or is deferred
            // backfill, so re-walking it wastes node round-trips and stalls the tail.
            if daa <= walk_floor {
                break;
            }

            batch +=
                index_block_covenants(&db, &block, &network, &treasury_script, total_found).await;

            walked += 1;
            // Follow selected parent
            match block
                .header
                .parents_by_level
                .first()
                .and_then(|v| v.first())
            {
                Some(ph) => cur = *ph,
                None => {
                    debug!("Crawler: genesis at DAA {}", daa);
                    break;
                }
            }
        }

        total_found += batch as u64;
        info!(
            "Crawler: walked={} found={} total={} lowest_daa={}",
            walked, batch, total_found, lowest
        );
        // Advance the scan floor ONLY when the walk completed normally. If it was cut
        // short by a node stall/disconnect (walk_interrupted), `lowest` reflects a
        // PARTIAL walk, so persisting scan_daa = lowest-1 would ratchet the watermark
        // past unscanned ranges and corrupt it (the exact TN10 failure: a node serving
        // dag_info but hanging on get_block). Hold the watermark and retry next cycle.
        if walk_interrupted {
            warn!(
                "Crawler[{}]: walk interrupted (node stalled/disconnected) after {} blocks; holding watermark at {}",
                network, walked, scan_daa
            );
        } else {
            // Clean walk: we covered [walk_floor, tip] down the selected-parent chain, so
            // we are current at the tip. Persist scan_daa = tip; any deferred range below
            // walk_floor was handed to run_backfill above (note_backfill_gap), which walks
            // it down to the floor. (Previously this set scan_daa = lowest-1, which combined
            // with no stop condition re-walked the whole history every cycle and reported a
            // permanently-behind floor; the fix to tail the tip then ABANDONED the deferred
            // range entirely - now run_backfill actually indexes it.)
            scan_daa = virtual_daa;
            log_state_write(
                "forward watermark",
                &network,
                db::update_last_scanned_daa(&db, scan_daa, &network).await,
            );
        }
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    }
}

/// Whether the backfill should be actively descending: a deferred range exists ABOVE what a
/// prior descent already covered. `gap_top` is the highest forward walk_floor ever handed off;
/// `covered_top` is the top of the last COMPLETED descent. Monotonic, so once a descent covers
/// up to a tip the backfill disarms until a later, higher deferral pushes `gap_top` past it.
fn backfill_armed(gap_top: u64, covered_top: u64) -> bool {
    gap_top > covered_top
}

/// Log a failed crawler-state write instead of discarding it. Every watermark and cursor write
/// in this file used to be `let _ =`, which is how a PLAN-TIME SQL error (the unqualified
/// GREATEST ambiguity in the crawler_state upserts) stayed invisible from the Postgres migration
/// on 2026-07-24 until 2026-08-16: the mainnet backfill sat permanently unarmed, the forward
/// watermark reset to 0 on every restart, and the only symptom was the indexed count trailing
/// the public index. The write stays non-fatal - a failed watermark must not stop the walk -
/// but it is never silent again.
fn log_state_write(what: &str, network: &str, r: anyhow::Result<()>) {
    if let Err(e) = r {
        warn!(
            "Crawler[{}]: {} write FAILED (progress will not survive a restart): {}",
            network, what, e
        );
    }
}

/// Whether a descent has reached its target floor (the block at/below the floor is already
/// covered by a prior descent or the forward walk, so the descent stops there).
fn backfill_reached_floor(block_daa: u64, stop_floor: u64) -> bool {
    block_daa <= stop_floor
}

/// Background backfill: actually walk the deep range the forward crawler (run_crawler) tails past
/// and HANDS OFF via note_backfill_gap, instead of abandoning it. Without this, when the gate is
/// flipped at the Toccata fork and the first cycle lags the fork DAA by more than FORWARD_WINDOW,
/// every covenant created in [fork, tip-FORWARD_WINDOW) was silently skipped forever.
///
/// Design (idempotent, crash-safe, never duplicates):
///   * The forward crawler records the highest deferred floor as `backfill_gap_top` (MAX).
///   * This task arms whenever `gap_top > covered_top` and descends the selected-parent chain
///     FROM THE CURRENT TIP down to `max(start_floor, covered_top)`, in bounded chunks, indexing
///     every covenant via the SAME `index_block_covenants` the forward walk uses (one honesty
///     gate, one insert path).
///   * Progress is persisted as (`seed_top`, `cursor_daa`, `cursor_hash`) after every chunk, so a
///     restart resumes from the saved hash rather than re-walking from the tip.
///   * On reaching the floor it records `covered_top = seed_top` and parks. A later, higher
///     deferral (e.g. after a long node stall) raises `gap_top` above `covered_top` and re-arms a
///     fresh descent that only re-walks the NEW gap (floor = previous covered_top), not the whole
///     chain.
///
/// Re-walking the recent FORWARD_WINDOW the forward walk already indexed is harmless: every insert
/// is idempotent. Disable with COVEX_BACKFILL_ENABLED=false. Tune with COVEX_BACKFILL_CHUNK /
/// COVEX_BACKFILL_INTERVAL_MS.
pub async fn run_backfill(
    client: Arc<KaspaRpcClient>,
    db: db::Db,
    treasury_address: String,
    start_daa: u64,
    network: String,
) {
    if std::env::var("COVEX_BACKFILL_ENABLED").as_deref() == Ok("false") {
        info!(
            "Backfill[{}]: disabled via COVEX_BACKFILL_ENABLED=false",
            network
        );
        return;
    }
    let treasury_addr = match Address::try_from(treasury_address.as_str()) {
        Ok(a) => a,
        Err(e) => {
            error!("Backfill[{}]: invalid treasury: {}", network, e);
            return;
        }
    };
    let treasury_script = match treasury_script_hex(&treasury_addr) {
        Some(s) => s,
        None => {
            error!("Backfill[{}]: treasury script fail", network);
            return;
        }
    };
    // Absolute floor we backfill down to. Mirror the forward crawler's start_daa, and honour
    // CRAWL_FULL_RESCAN (full-history coverage) so a forced rescan deep-walks to genesis too.
    //
    // MAINNET IS ADDITIONALLY FLOORED AT TOCCATA ACTIVATION. Covenant opcodes were
    // consensus-invalid before the fork, so a pre-fork mainnet block cannot contain a covenant
    // BY DEFINITION - the aa20-aa23 byte shapes down there are ordinary script coincidences the
    // honesty gate exists to refuse. The box runs with start_daa=1, which aimed the descent at
    // ~474M blocks (roughly five days of get_block calls) that could not find anything; the
    // whole useful range is tip-to-fork, about 8% of that. CRAWL_FULL_RESCAN stays unclamped as
    // the explicit operator override.
    let start_floor = if std::env::var("CRAWL_FULL_RESCAN").is_ok() {
        0u64
    } else if network.starts_with("mainnet") {
        start_daa.max(TOCCATA_MAINNET_ACTIVATION_DAA)
    } else {
        start_daa
    };
    let chunk: u64 = std::env::var("COVEX_BACKFILL_CHUNK")
        .ok()
        .and_then(|s| s.parse().ok())
        .filter(|&c| c > 0)
        .unwrap_or(BACKFILL_CHUNK_BLOCKS);
    let step_sleep_ms: u64 = std::env::var("COVEX_BACKFILL_INTERVAL_MS")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(BACKFILL_STEP_SLEEP_MS);
    let mut total_found: u64 = 0;
    // Consecutive cycles in which the saved resume cursor produced ZERO progress (could not even
    // fetch the resume block). Reset on any progress; on reaching the strike cap we re-seed the
    // descent from the live tip so a stale/pruned cursor can never permanently stall the backfill.
    let mut stale_strikes = 0u32;
    info!(
        "Backfill[{}] started: floor={}, chunk={} blocks, step_sleep={}ms",
        network, start_floor, chunk, step_sleep_ms
    );

    loop {
        if !client.is_connected() {
            tokio::time::sleep(std::time::Duration::from_secs(5)).await;
            continue;
        }
        // Honesty gate parity (GATE 1): never index gated mainnet covenants here either. The
        // forward crawler also short-circuits before deferring on gated mainnet, so gap_top stays
        // 0 and we would not arm anyway - this is defense in depth.
        if covenant_indexing_gated(&network, mainnet_covenants_enabled()) {
            tokio::time::sleep(std::time::Duration::from_secs(60)).await;
            continue;
        }

        let st = db::load_backfill(&db, &network).await;
        // Stop the descent at the higher of the absolute floor and what a prior descent already
        // covered, so a re-arm after a later stall only re-walks the NEW gap, not the whole chain.
        let stop_floor = start_floor.max(st.covered_top);
        let armed = backfill_armed(st.gap_top, st.covered_top);
        // Idle when nothing is deferred beyond what we have covered AND no descent is mid-flight.
        if !armed && st.cursor_hash.is_none() {
            tokio::time::sleep(std::time::Duration::from_secs(60)).await;
            continue;
        }

        let dag = match tokio::time::timeout(
            std::time::Duration::from_secs(15),
            client.get_block_dag_info(),
        )
        .await
        {
            Ok(Ok(d)) => d,
            _ => {
                tokio::time::sleep(std::time::Duration::from_secs(10)).await;
                continue;
            }
        };
        let virtual_daa = dag.virtual_daa_score;
        let tip_hash = match dag.virtual_parent_hashes.first() {
            Some(h) => *h,
            None => {
                tokio::time::sleep(std::time::Duration::from_secs(30)).await;
                continue;
            }
        };

        // Resume an in-progress descent, or seed a fresh one from the current tip. Descending from
        // the tip re-walks the recent FORWARD_WINDOW the forward crawler already indexed; that is a
        // harmless idempotent no-op (insert_covenant preserves paid tier + metadata on conflict).
        let (start_hash, seed_top) = match st.cursor_hash.as_deref() {
            Some(h) => match h.parse::<kaspa_rpc_core::RpcHash>() {
                // Resume the in-progress descent from exactly where it left off; seed_top was
                // persisted when this descent was first seeded and drives covered_top on completion.
                Ok(hash) => (hash, st.seed_top),
                Err(_) => {
                    // Corrupt persisted hash: re-seed cleanly from the tip.
                    warn!(
                        "Backfill[{}]: unparseable resume hash; re-seeding from tip {}",
                        network, virtual_daa
                    );
                    log_state_write(
                        "backfill cursor",
                        &network,
                        db::save_backfill_cursor(
                            &db,
                            &network,
                            virtual_daa,
                            virtual_daa,
                            Some(&tip_hash.to_string()),
                        )
                        .await,
                    );
                    (tip_hash, virtual_daa)
                }
            },
            None => {
                info!(
                    "Backfill[{}]: arming descent from tip {} down to {} (gap_top={}, covered_top={})",
                    network, virtual_daa, stop_floor, st.gap_top, st.covered_top
                );
                log_state_write(
                    "backfill cursor",
                    &network,
                    db::save_backfill_cursor(
                        &db,
                        &network,
                        virtual_daa,
                        virtual_daa,
                        Some(&tip_hash.to_string()),
                    )
                    .await,
                );
                (tip_hash, virtual_daa)
            }
        };

        // Walk DOWN the selected-parent chain a bounded chunk, indexing every covenant.
        let mut cur = start_hash;
        let mut walked = 0u64;
        let mut found = 0usize;
        let mut last_daa = st.cursor_daa;
        let mut reached_floor = false;
        let mut interrupted = false;
        let mut resume_hash: Option<kaspa_rpc_core::RpcHash> = Some(cur);

        while walked < chunk {
            if !client.is_connected() {
                interrupted = true;
                break;
            }
            let block = match tokio::time::timeout(
                std::time::Duration::from_secs(12),
                client.get_block(cur, true),
            )
            .await
            {
                Ok(Ok(b)) => b,
                Ok(Err(e)) => {
                    debug!("Backfill[{}]: get_block fail at {}: {}", network, cur, e);
                    interrupted = true;
                    break;
                }
                Err(_) => {
                    warn!(
                        "Backfill[{}]: get_block timeout (node mid-sync); retry next cycle",
                        network
                    );
                    interrupted = true;
                    break;
                }
            };
            let bdaa = block.header.daa_score;
            last_daa = bdaa;
            // Stop at the floor: the block AT/below it is already covered by a prior descent or
            // the forward walk, so do not re-index it. This is the clean completion path.
            if backfill_reached_floor(bdaa, stop_floor) {
                reached_floor = true;
                resume_hash = None;
                break;
            }
            found += index_block_covenants(
                &db,
                &block,
                &network,
                &treasury_script,
                total_found + found as u64,
            )
            .await;
            walked += 1;
            // Follow the selected parent (deepest level, first parent) - same chain the forward
            // walk follows, so coverage is identical.
            match block
                .header
                .parents_by_level
                .first()
                .and_then(|v| v.first())
            {
                Some(ph) => {
                    cur = *ph;
                    resume_hash = Some(*ph);
                }
                None => {
                    debug!("Backfill[{}]: reached genesis at DAA {}", network, bdaa);
                    reached_floor = true;
                    resume_hash = None;
                    break;
                }
            }
        }
        total_found += found as u64;

        if reached_floor {
            // Descent complete: [stop_floor, seed_top] is now fully indexed. Record covered_top so
            // only a later, HIGHER deferral re-arms, and clear the cursor.
            stale_strikes = 0;
            log_state_write(
                "backfill completion",
                &network,
                db::complete_backfill(&db, &network, seed_top).await,
            );
            info!(
                "Backfill[{}]: descent COMPLETE - covered down to {} (top {}), {} found on the deep tail; parking",
                network, stop_floor, seed_top, found
            );
            tokio::time::sleep(std::time::Duration::from_secs(60)).await;
        } else if interrupted && walked == 0 {
            // Zero progress this cycle: could not fetch even the resume block. Usually transient (the
            // node is mid-sync or briefly disconnected), so we keep the same cursor and retry. But a
            // cursor_hash pointing at a block the node reorged/pruned out (e.g. after a resync to a
            // lower tip) would retry the same dead hash forever and silently stall the deep backfill.
            // After a few consecutive zero-progress cycles, re-seed the descent from the current tip
            // (the same recovery the unparseable-hash branch uses); the re-walk is idempotent.
            stale_strikes += 1;
            if stale_strikes >= BACKFILL_STALE_CURSOR_MAX_STRIKES {
                warn!(
                    "Backfill[{}]: resume cursor unfetchable for {} cycles; re-seeding descent from tip {}",
                    network, stale_strikes, virtual_daa
                );
                log_state_write(
                    "backfill cursor",
                    &network,
                    db::save_backfill_cursor(
                        &db,
                        &network,
                        virtual_daa,
                        virtual_daa,
                        Some(&tip_hash.to_string()),
                    )
                    .await,
                );
                stale_strikes = 0;
            }
            tokio::time::sleep(std::time::Duration::from_secs(5)).await;
        } else {
            // Progress made (or a clean chunk boundary): reset the stall counter and persist the
            // resume point so the next cycle (or a restart) continues from exactly here rather than
            // re-walking from the tip.
            stale_strikes = 0;
            let resume = resume_hash.map(|h| h.to_string());
            log_state_write(
                "backfill cursor",
                &network,
                db::save_backfill_cursor(&db, &network, seed_top, last_daa, resume.as_deref())
                    .await,
            );
            if interrupted {
                tokio::time::sleep(std::time::Duration::from_secs(5)).await;
            } else {
                info!(
                    "Backfill[{}]: chunk done at DAA {} (target {}), {} found this chunk",
                    network, last_daa, stop_floor, found
                );
                tokio::time::sleep(std::time::Duration::from_millis(step_sleep_ms)).await;
            }
        }
    }
}

/// Reconcile the selected chain against the node and flag covenants that were reorged out
/// before finality. Returns the new reconciliation anchor (sink) to diff against next cycle.
///
/// Uses get_virtual_chain_from_block(last_sink, include_accepted=true): the node returns the
/// chain blocks removed since `last_sink` plus the txs the new chain blocks accept. A covenant
/// is flagged ONLY if its discovery block is in `removed_chain_block_hashes` AND its funding tx
/// was not re-accepted by the new chain (so a tx that simply moved to a different chain block is
/// never falsely flagged). Pre-finality only; finalized covenants are untouchable. Never deletes.
async fn reconcile_reorgs(
    client: &KaspaRpcClient,
    db: &db::Db,
    network: &str,
    sink: kaspa_rpc_core::RpcHash,
    virtual_daa: u64,
    last_sink: Option<kaspa_rpc_core::RpcHash>,
) -> Option<kaspa_rpc_core::RpcHash> {
    // First cycle (or after a re-anchor): nothing to diff yet, just record the anchor.
    let start = match last_sink {
        Some(h) => h,
        None => return Some(sink),
    };
    if start == sink {
        return Some(sink); // selected chain unchanged since last cycle
    }
    let resp = match tokio::time::timeout(
        std::time::Duration::from_secs(15),
        client.get_virtual_chain_from_block(start, true),
    )
    .await
    {
        Ok(Ok(r)) => r,
        Ok(Err(e)) => {
            // The anchor itself may have been reorged out ("not a chain block"): re-anchor
            // to the current sink and skip this delta rather than risk a wrong diff.
            debug!("Crawler[{}]: reorg reconcile re-anchored ({})", network, e);
            return Some(sink);
        }
        Err(_) => {
            // Transient: keep the same anchor and retry next cycle (no chain progress lost).
            warn!(
                "Crawler[{}]: reorg reconcile timed out; will retry from same anchor",
                network
            );
            return Some(start);
        }
    };
    if resp.removed_chain_block_hashes.is_empty() {
        return Some(sink); // pure chain extension, no reorg
    }
    let removed: Vec<String> = resp
        .removed_chain_block_hashes
        .iter()
        .map(|h| h.to_string())
        .collect();
    let reaccepted: std::collections::HashSet<String> = resp
        .accepted_transaction_ids
        .iter()
        .flat_map(|a| a.accepted_transaction_ids.iter())
        .map(|t| t.to_string())
        .collect();
    match db::flag_reorged_covenants(
        db,
        network,
        &removed,
        &reaccepted,
        virtual_daa,
        db::FINALITY_DEPTH_DAA,
    )
    .await
    {
        Ok(n) if n > 0 => warn!(
            "Crawler[{}]: REORG flagged {} pre-finality covenant(s) ({} chain block(s) removed, not re-accepted)",
            network, n, removed.len()
        ),
        Ok(_) => debug!(
            "Crawler[{}]: {} chain block(s) reorged, no indexed covenants affected",
            network,
            removed.len()
        ),
        Err(e) => error!("Crawler[{}]: flag_reorged_covenants failed: {}", network, e),
    }
    Some(sink)
}

fn classify(hex: &str) -> String {
    crate::covenant_types::CovenantCategory::covenant_type(hex)
}
fn categorize(hex: &str) -> String {
    crate::covenant_types::CovenantCategory::from_script_ops(hex)
        .label()
        .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mainnet_gate_blocks_until_enabled() {
        // Gate OFF (pre-Toccata): mainnet indexes ZERO covenants; testnets always index.
        assert!(
            covenant_indexing_gated("mainnet", false),
            "mainnet must be gated when disabled"
        );
        assert!(
            covenant_indexing_gated("mainnet-1", false),
            "mainnet-1 must be gated when disabled"
        );
        assert!(
            !covenant_indexing_gated("testnet-12", false),
            "testnet-12 is never gated"
        );
        assert!(
            !covenant_indexing_gated("testnet-10", false),
            "testnet-10 is never gated"
        );
        // Gate ON (operator flips it at Toccata activation): mainnet covenants now index.
        assert!(
            !covenant_indexing_gated("mainnet", true),
            "mainnet must index once enabled"
        );
        assert!(
            !covenant_indexing_gated("mainnet-1", true),
            "mainnet-1 must index once enabled"
        );
        assert!(
            !covenant_indexing_gated("testnet-12", true),
            "testnets unaffected by the flag"
        );
    }

    // The fabricated `prefix:first-32-hex-of-txid` address bug is replaced by deriving the REAL
    // address from the locking output script. For a P2SH output, that is a valid kaspatest:
    // bech32 P2SH address (NOT the txid-prefix string).
    #[test]
    fn output_spk_yields_real_p2sh_bech32_address() {
        // A dummy redeem script; its P2SH-wrapping ScriptPublicKey is what an indexed covenant
        // output carries. extract_script_pub_key_address must round-trip it to a valid address.
        let redeem = vec![0x51u8]; // OpTrue, an arbitrary non-empty redeem
        let spk = kaspa_txscript::pay_to_script_hash_script(&redeem);
        let addr = address_from_output_spk(&spk, kaspa_addresses::Prefix::Testnet)
            .expect("a P2SH output must yield a derivable address");
        assert!(
            addr.starts_with("kaspatest:"),
            "derived address must be a real testnet bech32, got: {addr}"
        );
        // It must parse back as a real address (the old fabricated string never did).
        assert!(
            Address::try_from(addr.as_str()).is_ok(),
            "derived address must be a valid bech32 address"
        );
        // And it must NOT be the old txid-prefix fabrication form.
        assert!(!addr.contains("covenant_ref:"));
    }

    /// The crawler used to fall back to the covenant's OWN address when output[0] was not a
    /// Schnorr P2PK, which is precisely the case for the P2SH deploy shape this repository's own
    /// builder produces (covenant at output 0, deployer change at output 1). It therefore wrote a
    /// P2SH SCRIPT address, or a `covenant_ref:` pseudo-address, as the creator. A script address
    /// can never verify a message signature (pinned in indexer::tests), so that row was
    /// permanently unpublishable by everyone including its real deployer, while reading as though
    /// the deployer were known. An unknown creator must be the empty string, exactly as the
    /// indexer writes it, and must never be either of those two strings.
    #[test]
    fn the_crawler_creator_is_empty_unless_output_zero_names_a_real_wallet() {
        use kaspa_addresses::Prefix;

        // (a) The repo's own P2SH deploy shape: output[0] is the covenant itself.
        let redeem = vec![0x51u8]; // OpTrue; only its hash matters
        let p2sh_spk = kaspa_txscript::pay_to_script_hash_script(&redeem);
        let p2sh_hex = hex::encode(p2sh_spk.script());
        let covenant_addr = address_from_output_spk(&p2sh_spk, Prefix::Testnet)
            .expect("a P2SH output must derive to a real address");
        let creator = crawler_creator_addr(Some(&p2sh_hex), "testnet-12", Prefix::Testnet);
        assert_eq!(creator, "", "a script address is not a creator");
        assert_ne!(
            creator, covenant_addr,
            "the creator must never be the covenant's own address"
        );

        // (b) A payload-only detection: no output to read at all.
        assert_eq!(
            crawler_creator_addr(None, "testnet-12", Prefix::Testnet),
            "",
            "no first output means no creator, never a covenant_ref: pseudo-address"
        );
        assert!(!crawler_creator_addr(None, "testnet-12", Prefix::Testnet).contains("covenant_ref"));

        // (c) A non-standard / truncated script is unknown, not a creator.
        assert_eq!(
            crawler_creator_addr(Some("6a"), "testnet-12", Prefix::Testnet),
            ""
        );

        // (d) The legacy deploy shape still records the real wallet: output[0] is the deployer's
        //     own Schnorr P2PK self-payment. The narrowing must not take this away.
        let key = [0x7au8; 32];
        let p2pk_hex = format!("20{}ac", hex::encode(key));
        let derived = crawler_creator_addr(Some(&p2pk_hex), "testnet-12", Prefix::Testnet);
        assert!(
            derived.starts_with("kaspatest:"),
            "a P2PK output[0] must still record the deployer wallet, got: {derived}"
        );
        assert!(
            Address::try_from(derived.as_str()).is_ok(),
            "and it must be a real bech32 address"
        );

        // (e) The wrong-network guard: a kaspatest: derivation on mainnet records nothing,
        //     rather than falling back to the covenant address as it used to.
        assert_eq!(
            crawler_creator_addr(Some(&p2pk_hex), "mainnet", Prefix::Testnet),
            "",
            "a testnet-prefixed wallet must never be persisted on mainnet"
        );
    }

    // ── Backfill watermark logic ──────────────────────────────────────────────
    // The backfill arms purely from (gap_top, covered_top) and stops purely from
    // (block_daa, stop_floor). These pure helpers are the whole control surface, so the
    // launch-critical "deferred range actually gets walked, exactly once" behaviour is
    // asserted here without a live node.

    #[test]
    fn backfill_arms_only_when_a_gap_sits_above_covered() {
        // Nothing ever deferred: never arms (forward walk covered everything contiguously).
        assert!(!backfill_armed(0, 0));
        // First deferral at the gate-flip: gap_top set, covered_top still 0 -> arms.
        assert!(backfill_armed(95_000, 0));
        // After a descent covered up past the gap, it disarms (does not re-walk forever).
        assert!(!backfill_armed(95_000, 100_000));
        assert!(
            !backfill_armed(95_000, 95_000),
            "equal is covered, not armed"
        );
        // A later, higher deferral (e.g. after a long stall) re-arms exactly once.
        assert!(backfill_armed(150_000, 100_000));
    }

    #[test]
    fn backfill_descent_stops_at_or_below_the_floor() {
        // The block AT the floor is already covered -> stop (do not index it).
        assert!(backfill_reached_floor(1, 1));
        // Below the floor (e.g. genesis-ward) -> stop.
        assert!(backfill_reached_floor(0, 1));
        // Above the floor -> keep descending.
        assert!(!backfill_reached_floor(2, 1));
        assert!(!backfill_reached_floor(96_000, 95_000));
    }

    fn mix54(state: &mut u64) -> u64 {
        let mut x = *state;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        if x == 0 {
            x = 0x9e37_79b9_7f4a_7c15;
        }
        *state = x;
        x
    }

    /// Classifier output stays on the four honest labels. Random bytes do not
    /// become an htlc, a multisig, or any other enforcement type.
    #[test]
    fn phase54_crawler_classify_stays_honest() {
        const LABELS: &[&str] = &[
            "unknown",
            "p2sh-commitment",
            "raw-covenant",
            "generic-covenant",
        ];
        let mut state = 0x5404_0002_u64;
        let mut samples = vec![
            String::new(),
            "aa20".into(),
            "aa2087".into(),
            "AA20".into(),
            "zz".into(),
            "aa21".into(),
            "aa22ff".into(),
            "aa23".into(),
        ];
        let hash = "11".repeat(32);
        samples.push(format!("aa20{hash}87"));
        for _ in 0..160 {
            let n = (mix54(&mut state) % 90) as usize;
            let mut s = String::with_capacity(n);
            for _ in 0..n {
                let b = (mix54(&mut state) % 16) as usize;
                s.push(b"0123456789abcdef"[b] as char);
            }
            samples.push(s);
        }
        for sample in &samples {
            let kind = classify(sample);
            assert!(
                LABELS.contains(&kind.as_str()),
                "classify invented {kind} from {sample}"
            );
            assert!(
                !kind.contains("htlc") && !kind.contains("multisig") && !kind.contains("vesting"),
                "{kind}"
            );
            let cat = categorize(sample);
            assert!(
                cat == "P2SH Commitments" || cat == "General",
                "categorize invented {cat}"
            );
            assert_eq!(crawler_tx_key(sample), *sample);
        }
    }
}

#[cfg(test)]
mod safety_tests {
    use super::crawler_tx_key;

    /// The crawler key is the BARE txid - a ':<index>' suffix would file the same
    /// covenant under a second row beside the archival import's bare-key row.
    #[test]
    fn crawler_key_has_no_output_index_suffix() {
        let key = crawler_tx_key("deadbeef");
        assert_eq!(key, "deadbeef");
        assert!(!key.contains(':'));
    }
}
