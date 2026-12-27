use crate::covenant_types::CovenantCategory;
use crate::db;
use kaspa_addresses::Address;
use kaspa_rpc_core::api::rpc::RpcApi;
use kaspa_wrpc_client::KaspaRpcClient;
use std::sync::Arc;
use tracing::{debug, error, info, warn};

// Live covenant indexer. After EVERY successful covenant detection,
// immediately triggers basic UI generation (fire-and-forget tokio spawn).
//
// It does NOT decide tiers. See `indexed_tier` for why.
// THIS INDEXER IS THE ONLY CODE ALLOWED TO WRITE TO the covenants database.

/// The tier the indexer is allowed to write: EXPLORER, whatever the UTXO is worth.
///
/// WHAT THE INDEXER SAW WAS NOT A PAYMENT AT ALL: a raw UTXO amount on a seed address, with no
/// confirmation count, no payer binding and no treasury match. Reading a tier out of that amount
/// handed MAX to anyone who locked enough KAS in a covenant, and the written tier then drove
/// is_enhanced, disclosure_level, featured and priority. It also contradicted the crawler, which
/// hard-codes EXPLORER and refuses to infer. The amount is taken and ignored on purpose, so the
/// promise is a value a test can pin rather than a comment that can rot.
///
/// WHO MAY GRANT A PAID TIER, stated exactly, because the commit that removed the inference
/// claimed the payment verifier was the ONLY grantor and at that time it was not. It is now.
/// There is exactly one grantor: `payment_verifier`, which observes a treasury UTXO, derives
/// the tier from the amount it ACTUALLY received, counts confirmations against the live DAA
/// score, and credits through one fail-closed authorization core. Every paid tier in this
/// product therefore rests on a payment somebody watched land.
///
/// There was a second until 2026-09-07: the server-side signing route, which took the tier NAME
/// from its own request payload and, having handed the transaction to the node, called
/// `db::confirm_payment(.., 1)` and upgraded the account without waiting - asserting a
/// confirmation nobody had counted, so a transaction that never landed still bought a tier.
/// That route was DELETED rather than fixed (see the note in `app_router` beside the broadcast
/// routes). This paragraph stays because the claim it corrects is still in the history.
///
/// The grantor is not the indexer, and it is not reachable from here.
fn indexed_tier(_amount_sompi: u64) -> &'static str {
    "EXPLORER"
}

/// The creator address the indexer is allowed to write: none, ever.
///
/// The only address the indexer holds for a discovered covenant is the covenant's OWN on-chain
/// address, and that is a P2SH SCRIPT address. `kaspa_msg::verify_message` fails closed for any
/// address whose version is not PubKey, so a script address can never verify a signature and can
/// never be anyone's creator. Recording it as creator_addr made every indexed row permanently
/// unclaimable by ANY wallet, the real deployer included, because the ownership check compares
/// the signer against that string and then demands a signature from it.
///
/// An unknown creator is a fact and is written as one. The schema already defaults creator_addr
/// to '' and the terminal-config handler already reads an empty creator as "no known creator".
/// The covenant address is taken and deliberately not used, so the call site cannot drift back
/// to passing it by accident.
fn indexed_creator_addr(_covenant_address: &str) -> &'static str {
    ""
}

pub async fn run_indexer(
    client: Arc<KaspaRpcClient>,
    db: db::Db,
    seed_addresses: Vec<String>,
    treasury_address: String,
    network: String,
) {
    info!(
        "Covex Indexer v3 started - tier-aware indexing (treasury={}, network={})",
        treasury_address, network
    );

    // The indexer no longer derives anything from the treasury (see `indexed_tier`), but a
    // treasury address the process cannot even parse is a configuration error, and refusing to
    // start on it is the behaviour this loop already had. Kept as a pure validation.
    if let Err(e) = Address::try_from(treasury_address.as_str()) {
        error!("Indexer: invalid treasury address: {}", e);
        return;
    }

    let mut interval = tokio::time::interval(std::time::Duration::from_secs(10));
    let mut indexed_total: u64 = 0;

    loop {
        interval.tick().await;

        if !client.is_connected() {
            // Every client is direct-pinned (no resolver attached), so connect(None)
            // can only ever re-target the configured node - never a public one.
            warn!("Indexer: wRPC client not connected, reconnecting...");
            if let Err(e) = client.connect(None).await {
                warn!("Indexer: reconnect failed: {}", e);
            }
            continue;
        }

        let mut tick_found = 0usize;

        // Scan seed addresses for covenant UTXOs
        for addr_str in &seed_addresses {
            if addr_str.is_empty() {
                continue;
            }
            let addr = match Address::try_from(addr_str.as_str()) {
                Ok(a) => a,
                Err(e) => {
                    debug!("Indexer: invalid seed {}: {}", addr_str, e);
                    continue;
                }
            };

            match client.get_utxos_by_addresses(vec![addr.clone()]).await {
                Ok(entries) => {
                    for entry in entries {
                        let tx_id = entry.outpoint.transaction_id.to_string();
                        let address = entry.address.map(|a| a.to_string()).unwrap_or_default();
                        let amount_sompi = entry.utxo_entry.amount;
                        let script_hex = hex::encode(entry.utxo_entry.script_public_key.script());

                        // Reject standard wallet outputs - NOT covenants.
                        // Standard outputs ≤ 40 raw bytes, or P2PKH/Schnorr/P2SH.
                        if is_standard_output(&script_hex) {
                            debug!(
                                "Indexer: skipping standard output UTXO {} ({} bytes)",
                                &tx_id[..16],
                                script_hex.len() / 2
                            );
                            continue;
                        }
                        // Must also pass covenant bytecode detection
                        if !looks_like_covenant(&script_hex) {
                            debug!("Indexer: skipping non-covenant output {}", &tx_id[..16]);
                            continue;
                        }

                        let script_hash = crate::compute_script_hash(&script_hex);
                        let category = CovenantCategory::from_script_ops(&script_hex);
                        let covenant_type = classify_covenant(&script_hex);
                        let block_daa = entry.utxo_entry.block_daa_score;

                        // Tier is NOT inferred here: the indexer writes EXPLORER for every
                        // covenant it finds. It is not the sole grantor claim an earlier commit
                        // message made - `indexed_tier` names both real grantors and what each
                        // one actually checks.
                        let tier = indexed_tier(amount_sompi).to_string();

                        // Mainnet honesty gate (see crawler.rs): no covenants on mainnet
                        // until Toccata activation is confirmed via env flag.
                        if network.starts_with("mainnet")
                            && std::env::var("COVEX_MAINNET_COVENANTS_ENABLED").as_deref()
                                != Ok("true")
                        {
                            continue;
                        }

                        if let Err(e) = db::insert_covenant(
                            &db,
                            &tx_id,
                            &address,
                            amount_sompi,
                            &script_hash,
                            &script_hex,
                            &covenant_type,
                            category.label(),
                            // creator_addr. NOT `address`: that is the covenant's own P2SH
                            // script address, which can never sign, so recording it as the
                            // creator locked every indexed covenant away from everyone.
                            indexed_creator_addr(&address),
                            "",
                            block_daa,
                            &tier,
                            // The network label is STORED, not rendered, so getting it wrong
                            // persists into every row and survives the fix. This match used to
                            // have no mainnet arm at all: mainnet fell through to "TN-12" and
                            // wrote a summary claiming the wrong chain. Classify with the same
                            // prefix helper every money gate uses, so a "mainnet-1" style label
                            // cannot fall off the mainnet path.
                            &format!(
                                "{} covenant locking {:.2} KAS on Kaspa BlockDAG {}",
                                covenant_type,
                                amount_sompi as f64 / 100_000_000.0,
                                if crate::covenant_builder::is_mainnet(&network) {
                                    "Mainnet"
                                } else {
                                    network.as_str()
                                }
                            ),
                            &format!("[\"{}\"]", address),
                            &network,
                        )
                        .await
                        {
                            error!("Indexer: insert failed {}: {}", tx_id, e);
                        } else {
                            tick_found += 1;
                            indexed_total += 1;
                            // AUTO-GENERATE BASIC UI for every detected covenant
                            let gen_db = db.clone();
                            let gen_tx_id = tx_id.clone();
                            let gen_type = covenant_type.clone();
                            let gen_cat = category.label().to_string();
                            let gen_hash = script_hash.clone();
                            // Same fact as the row we just wrote: no known creator. The
                            // generated fact sheet renders an empty creator as "N/A" rather
                            // than presenting the covenant's own script address as its author.
                            let gen_addr = indexed_creator_addr(&address).to_string();
                            let gen_tier = tier.clone();
                            // Honest enforcement label, so the auto-generated UI's trust banner
                            // can't call a consensus-enforced covenant "dangerous" NOR claim
                            // "on-chain" for an oracle-resolved covenant. Same type-driven override
                            // as the JSON path (covenant_summary_json) and the crawler auto-page:
                            // prediction-market / binary_oracle_select / oracle_enforced /
                            // oracle_escrow -> hybrid, else the raw on-chain script classification.
                            let gen_reality = crate::covenant_catalog::enforcement_reality_label(
                                &covenant_type,
                                &script_hex,
                            )
                            .to_string();
                            tokio::spawn(async move {
                                let config = crate::covenant_types::UiGenerationConfig {
                                    covenant_id: gen_tx_id.clone(),
                                    covenant_name: format!("{} {}", gen_type, &gen_tx_id[..8]),
                                    category: gen_cat,
                                    script_hash: gen_hash,
                                    // No form fields are derivable from the indexed record,
                                    // so the generated page is a read-only fact sheet (see
                                    // ui_generator).
                                    parameters: Vec::new(),
                                    is_enhanced: gen_tier != "FREE" && gen_tier != "EXPLORER",
                                    disclosure_level: if gen_tier == "FREE"
                                        || gen_tier == "EXPLORER"
                                    {
                                        "limited".into()
                                    } else {
                                        "full".into()
                                    },
                                    creator_addr: gen_addr,
                                    enforcement_reality: gen_reality,
                                };
                                let ui_html = crate::ui_generator::generate_basic_ui(&config);
                                let slug = format!("covenant-{}", &gen_tx_id[..16]);
                                let featured = gen_tier == "MAX" || gen_tier == "PRO";
                                let priority: i32 = match gen_tier.as_str() {
                                    "MAX" => 100,
                                    "PRO" => 50,
                                    "BUILDER" => 10,
                                    _ => 0,
                                };
                                let _ = db::save_generated_ui(
                                    &gen_db, &gen_tx_id, &gen_tx_id, &gen_tier, &ui_html, "{}",
                                    &slug, featured,
                                )
                                .await;
                                let _ = db::set_visibility(
                                    &gen_db, &gen_tx_id, &gen_tier, featured, priority, None,
                                )
                                .await;
                                debug!("Indexer: auto-generated basic UI for {}", &gen_tx_id[..16]);
                            });
                        }
                    }
                }
                Err(e) => {
                    warn!("Indexer: get_utxos failed for {}: {}", addr_str, e);
                }
            }
        }

        if tick_found > 0 {
            info!(
                "Indexer: tick {} new (total: {}), basic UIs queued",
                tick_found, indexed_total
            );
        }
    }
}

// P2SH covenant-script heuristic kept for reference/tests; the live indexer path no longer calls it.
#[allow(dead_code)]
fn is_covenant_script(script_hex: &str) -> bool {
    script_hex.starts_with("aa20")
        || script_hex.contains("aa20")
        || script_hex.contains("aa21")
        || script_hex.contains("aa22")
        || script_hex.contains("aa23")
}

fn classify_covenant(script_hex: &str) -> String {
    crate::covenant_types::CovenantCategory::covenant_type(script_hex)
}

/// Additive detail fields. Lineage is unknown: this row has no parent column,
/// so parent and root stay null and successors stay empty. Null is not a claim
/// that the covenant is a root. An opaque payload is not given a kind.
pub fn detail_annotation(
    covenant_id: &str,
    script_hex: &str,
    redeem_hex: Option<&str>,
    payload_hex: Option<&str>,
) -> serde_json::Value {
    let mut has_zk = crate::zk_proof_gate::script_hex_executes_op_zk(script_hex);
    if let Some(redeem) = redeem_hex {
        has_zk |= crate::zk_proof_gate::script_hex_executes_op_zk(redeem);
    }
    if let Some(payload) = payload_hex {
        has_zk |= crate::zk_proof_gate::script_hex_executes_op_zk(payload);
    }
    let raw_hex = payload_hex
        .map(str::trim)
        .filter(|hex| !hex.is_empty())
        .map(|hex| {
            hex.trim_start_matches("0x")
                .trim_start_matches("0X")
                .to_ascii_lowercase()
        });
    let decoded = match redeem_hex {
        Some(redeem) => {
            let bytes = hex::decode(
                redeem
                    .trim()
                    .trim_start_matches("0x")
                    .trim_start_matches("0X"),
            )
            .unwrap_or_default();
            let decoded = crate::decompiler::decompile(&bytes);
            if decoded.matched {
                serde_json::json!({
                    "recognized": true,
                    "kind": decoded.kind,
                })
            } else {
                serde_json::json!({ "recognized": false })
            }
        }
        None => serde_json::json!({ "recognized": false }),
    };
    serde_json::json!({
        "covenant_id": covenant_id,
        "lineage": {
            "parent_id": null,
            "root_id": null,
            "successors": [],
        },
        "payload": {
            "raw_hex": raw_hex,
            "decoded": decoded,
        },
        "zk_tags": {
            "has_op_zk_precompile": has_zk,
            "zk_tag": null,
            "proof_present": false,
            "verified": "none",
        },
    })
}

/// Returns true if the script is a standard wallet output - NOT a covenant.
/// Standard outputs ≤ 40 raw bytes, or known patterns (P2PKH, Schnorr P2PK, P2SH).
fn is_standard_output(spk_hex: &str) -> bool {
    let raw_len = spk_hex.len() / 2;
    if raw_len <= 40 {
        return true; // Too small for SilverScript payload
    }
    // P2PKH: 76a914<20>88ac (50 hex)
    if spk_hex.len() == 50 && spk_hex.starts_with("76a914") && spk_hex.ends_with("88ac") {
        return true;
    }
    // Schnorr P2PK: 20<32>ac (68 hex) | P2SH: a914<20>87 (46 hex)
    if (spk_hex.len() == 68 && spk_hex.starts_with("20") && spk_hex.ends_with("ac"))
        || (spk_hex.len() == 46 && spk_hex.starts_with("a914") && spk_hex.ends_with("87"))
    {
        return true;
    }
    false
}

fn looks_like_covenant(spk_hex: &str) -> bool {
    if is_standard_output(spk_hex) {
        return false;
    }
    if spk_hex.len() < 4 {
        return false;
    }
    spk_hex.contains("aa20")
        || spk_hex.contains("aa21")
        || spk_hex.contains("aa22")
        || spk_hex.contains("aa23")
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The indexer used to read a tier straight off the UTXO amount, with thresholds at
    /// 10 / 50 / 100 KKAS (BUILDER / PRO / MAX). Those constants are gone; this pins that a
    /// UTXO worth MORE than the old MAX threshold - the case that used to hand out the top
    /// tier for free - is still only EXPLORER. A paid tier comes from a route that puts a
    /// treasury output on the chain (see `indexed_tier` for the two of them), never from a
    /// covenant's own locked amount.
    #[test]
    fn a_utxo_above_the_old_max_threshold_is_still_explorer() {
        // 2x the old MAX threshold of 100_000_000_000 sompi.
        assert_eq!(indexed_tier(200_000_000_000), "EXPLORER");
        // and every old boundary below it
        assert_eq!(indexed_tier(100_000_000_000), "EXPLORER");
        assert_eq!(indexed_tier(50_000_000_000), "EXPLORER");
        assert_eq!(indexed_tier(10_000_000_000), "EXPLORER");
        assert_eq!(indexed_tier(0), "EXPLORER");
        assert_eq!(indexed_tier(u64::MAX), "EXPLORER");
    }

    #[test]
    fn detail_annotation_does_not_invent_a_kind() {
        let opaque = detail_annotation("abc", "aa20", None, Some("deadbeef"));
        assert_eq!(opaque["covenant_id"], "abc");
        assert!(opaque["lineage"]["parent_id"].is_null());
        assert!(opaque["lineage"]["root_id"].is_null());
        assert_eq!(
            opaque["lineage"]["successors"]
                .as_array()
                .map(|rows| rows.len()),
            Some(0)
        );
        assert_eq!(opaque["payload"]["raw_hex"], "deadbeef");
        assert_eq!(opaque["payload"]["decoded"]["recognized"], false);
        assert!(opaque["payload"]["decoded"].get("kind").is_none());
        assert_eq!(opaque["zk_tags"]["has_op_zk_precompile"], false);
        assert!(opaque["zk_tags"]["zk_tag"].is_null());
        assert_eq!(opaque["zk_tags"]["proof_present"], false);
        assert_eq!(opaque["zk_tags"]["verified"], "none");

        let pushed = detail_annotation("id", "01a6", None, None);
        assert_eq!(pushed["zk_tags"]["has_op_zk_precompile"], false);
        assert!(pushed["payload"]["raw_hex"].is_null());
        assert!(pushed["payload"]["decoded"].get("kind").is_none());

        let opcode = detail_annotation("id", "51", None, Some("a6"));
        assert_eq!(opcode["zk_tags"]["has_op_zk_precompile"], true);
        assert_eq!(opcode["zk_tags"]["verified"], "none");
        assert_eq!(opcode["zk_tags"]["proof_present"], false);

        let xonly = [0x11u8; 32];
        let redeem = crate::covenant_builder::redeem_singlesig(&xonly).unwrap();
        let known = detail_annotation("id", "aa20", Some(&hex::encode(&redeem)), None);
        assert_eq!(known["payload"]["decoded"]["recognized"], true);
        assert_eq!(known["payload"]["decoded"]["kind"], "singlesig");
        assert!(known["payload"]["raw_hex"].is_null());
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

    /// Short and random hex must not panic, must not mark a proof verified,
    /// and must not invent a kind for a redeem the decompiler did not match.
    #[test]
    fn phase54_annotation_never_invents_a_kind() {
        let mut state = 0x5404_u64;
        let mut samples: Vec<String> = vec![
            String::new(),
            "0".into(),
            "zz".into(),
            "0x".into(),
            "0x51".into(),
            "01a6".into(),
            "a6".into(),
            "51".into(),
            "4c05a6".into(),
            "4c0501".into(),
            "aa20".into(),
            "AA20".into(),
            "deadbeef".into(),
        ];
        let xonly = [0x11u8; 32];
        let redeem = crate::covenant_builder::redeem_singlesig(&xonly).unwrap();
        samples.push(hex::encode(&redeem));
        for _ in 0..96 {
            let n = (mix54(&mut state) % 48) as usize;
            let mut raw = Vec::with_capacity(n);
            for _ in 0..n {
                raw.push((mix54(&mut state) % 256) as u8);
            }
            samples.push(hex::encode(&raw));
            if mix54(&mut state) % 5 == 0 && !raw.is_empty() {
                samples.push(format!("0x{}", hex::encode(&raw)));
            }
            if mix54(&mut state) % 7 == 0 {
                samples.push(format!("{}a", hex::encode(&raw)));
            }
        }

        for (i, script) in samples.iter().enumerate() {
            let redeem_hex = samples.get((i + 3) % samples.len()).map(String::as_str);
            let payload = samples.get((i + 11) % samples.len()).map(String::as_str);
            let ann = detail_annotation(&format!("id-{i}"), script, redeem_hex, payload);
            assert_eq!(ann["zk_tags"]["verified"], "none", "{script}");
            assert_eq!(ann["zk_tags"]["proof_present"], false, "{script}");
            assert!(ann["zk_tags"]["zk_tag"].is_null(), "{script}");
            assert!(ann["lineage"]["parent_id"].is_null());
            assert!(ann["lineage"]["root_id"].is_null());
            let expect_zk = crate::zk_proof_gate::script_hex_executes_op_zk(script)
                || redeem_hex
                    .map(crate::zk_proof_gate::script_hex_executes_op_zk)
                    .unwrap_or(false)
                || payload
                    .map(crate::zk_proof_gate::script_hex_executes_op_zk)
                    .unwrap_or(false);
            assert_eq!(
                ann["zk_tags"]["has_op_zk_precompile"], expect_zk,
                "{script}"
            );
            let decoded = &ann["payload"]["decoded"];
            if decoded["recognized"] == false {
                assert!(
                    decoded.get("kind").is_none(),
                    "unmatched redeem grew a kind: {decoded}"
                );
            } else if let Some(kind) = decoded.get("kind") {
                let kind = kind.as_str().unwrap_or("");
                assert!(!kind.is_empty());
                assert_ne!(kind, "non-standard");
            }
            let _ = crate::zk_proof_gate::script_hex_executes_op_zk(script);
        }
    }

    /// The indexer used to pass the covenant's own address as creator_addr. A P2SH script
    /// address can never verify a signature, so that made every indexed covenant permanently
    /// unclaimable. The creator the indexer writes must be the empty string - the honest
    /// "unknown" the schema and the terminal-config handler both already understand - and must
    /// never be the address it was handed.
    /// A REAL P2SH testnet address, derived the way the chain derives one, so the assertions
    /// below are about the address form the indexer actually meets and not a hand-typed string.
    fn real_p2sh_address() -> String {
        let redeem = vec![0x51u8]; // OP_TRUE, any script will do; only its hash matters here
        crate::covenant_builder::p2sh_address(&redeem, kaspa_addresses::Prefix::Testnet)
            .expect("p2sh address")
            .to_string()
    }

    #[test]
    fn the_indexed_creator_is_empty_and_never_the_covenant_script_address() {
        let p2sh = real_p2sh_address();
        assert_eq!(indexed_creator_addr(&p2sh), "");
        assert_ne!(indexed_creator_addr(&p2sh), p2sh);
        assert_eq!(indexed_creator_addr("covenant_ref:deadbeef"), "");
    }

    /// The address a P2SH covenant lives at cannot verify a message signature: that is the
    /// property that makes the fix above necessary, and it lives in kaspa_msg, so pin it here
    /// rather than trusting the prose. A non-PubKey address version fails closed.
    #[test]
    fn a_script_address_can_never_verify_an_ownership_signature() {
        let p2sh = real_p2sh_address();
        // Any signature at all: the version check refuses before the signature is even parsed.
        let verified =
            crate::kaspa_msg::verify_message(&p2sh, "covex-config:x:y", &"00".repeat(64));
        assert_eq!(
            verified,
            Ok(false),
            "a script address must never be treated as a signing identity"
        );
    }
}
