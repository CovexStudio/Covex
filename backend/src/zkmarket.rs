// ZK Market backend (docs/ZK-MARKET.md): the open, non-custodial marketplace for
// zero-knowledge proofs. A job is a DEPLOYED zk_market_escrow covenant (bounty + the
// fixed 5 KAS fee locked in a P2SH the backend never holds a key to) plus this module's
// index row; a proof submission is verified off-chain (ark-groth16, BN254, the same
// byte formats the KIP-16 script path bakes) BEFORE it is stored or served.
//
// Contract notes that are load-bearing:
//   * The shipped frontend (frontend/src/lib/zkmarket/jobsApi.js) treats HTTP 404 as
//     "the market has not landed yet", so NO route here may 404 for a domain error:
//     everything answers 200 with {"ok": false, "error": ...} (the claim-path shape).
//   * A job's state is NEVER a stored column. It is derived per query from evidence:
//     the existence of a zkmarket_proofs row and p2sh_covenants.spent_tx_id (the
//     liveness-model rule: the flag the API advertises is computed from the same
//     columns the refusing handler reads).
//   * Job creation parses the DEPLOYED redeem script (covenant_builder::
//     parse_zk_market_escrow, which round-trips through the builder) and re-reads the
//     escrow UTXO on-node before the row exists, so a job cannot be faked without
//     locking funds. "Could not check" is a refusal, never a pass (AGENTS.md rule 7).

use axum::{
    extract::{Path, Query},
    routing::{get, post},
    Extension, Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::Row;
use std::collections::HashMap;

use ark_bn254::{Bn254, Fr};
use ark_ff::PrimeField;
use ark_serialize::{CanonicalDeserialize, CanonicalSerialize};
use ark_snark::SNARK;
use kaspa_wrpc_client::prelude::RpcApi;

use crate::covenant_builder::{
    self, blake2b256, parse_zk_market_escrow, prefix_for_network,
    zk_market_payout_spk_from_address, MARKET_FEE_SOMPI,
};
use crate::db;
#[cfg(test)]
use crate::zk_market_escrow::zk_market_payout_binding_digest;

// ── Groth16 verification helpers ────────────────────────────────────────────────────────────────

/// Parse one 32-byte LE hex string as a CANONICAL BN254 Fr (rejects values >= the scalar
/// modulus). Job inputs are baked verbatim into the on-chain script, so a non-canonical baked
/// input is a job that can never settle - refused at creation, not discovered at proof time.
fn parse_fr_canonical(h: &str, what: &str) -> Result<Fr, String> {
    let b = hex::decode(h.trim()).map_err(|e| format!("{what}: bad hex: {e}"))?;
    if b.len() != 32 {
        return Err(format!(
            "{what}: must be 32 bytes (64 hex chars), got {}",
            b.len()
        ));
    }
    Fr::deserialize_compressed(&b[..])
        .map_err(|_| format!("{what}: not a canonical BN254 Fr (value >= the scalar modulus)"))
}

/// The trailing payout-binding public input for a payout scriptPublicKey: blake2b256 of the
/// spk's ON-STACK form, then the 253-bit mask the redeem applies (`OpBlake2b <mask> OpAnd`)
/// so the 32 bytes are always a canonical BN254 Fr. The node deserializes with
/// `Fr::deserialize_uncompressed` and rejects values >= r; do not use unreduced blake2b.
pub fn payout_binding_fr(spk: &kaspa_consensus_core::tx::ScriptPublicKey) -> Fr {
    Fr::from_le_bytes_mod_order(&covenant_builder::zk_market_payout_binding_fr_bytes(spk))
}

/// Serialize an Fr back to the 32-byte LE hex wire form.
fn fr_to_hex(fr: &Fr) -> String {
    let mut buf = Vec::with_capacity(32);
    fr.serialize_compressed(&mut buf).expect("Fr serializes");
    hex::encode(buf)
}

/// Verify a Groth16 proof (ark-compressed bytes) against an ark-compressed vk and the given
/// public inputs. Errors are structural (bad bytes, wrong input count); Ok(false) is a real
/// cryptographic reject.
pub fn verify_groth16(vk_bytes: &[u8], proof_bytes: &[u8], inputs: &[Fr]) -> Result<bool, String> {
    let vk = ark_groth16::VerifyingKey::<Bn254>::deserialize_compressed(vk_bytes)
        .map_err(|e| format!("vk does not parse as an ark-compressed BN254 VerifyingKey: {e}"))?;
    if vk.gamma_abc_g1.len() != inputs.len() + 1 {
        return Err(format!(
            "the vk takes {} public inputs but {} were supplied",
            vk.gamma_abc_g1.len().saturating_sub(1),
            inputs.len()
        ));
    }
    let proof = ark_groth16::Proof::<Bn254>::deserialize_compressed(proof_bytes)
        .map_err(|e| format!("proof does not parse as an ark-compressed BN254 proof: {e}"))?;
    let pvk =
        ark_groth16::Groth16::<Bn254>::process_vk(&vk).map_err(|e| format!("process_vk: {e}"))?;
    ark_groth16::Groth16::<Bn254>::verify_with_processed_vk(&pvk, inputs, &proof)
        .map_err(|e| format!("verification failed structurally: {e}"))
}

// ── Shared row plumbing ─────────────────────────────────────────────────────────────────────────

/// The evidence-joined SELECT every read path uses. State is DERIVED from pr/p columns; keep the
/// column order in lockstep with `job_json`.
const JOB_SELECT: &str = "SELECT j.deploy_tx_id, j.network, j.circuit_id, j.vk_hash, \
     j.public_inputs_hex, j.bounty_sompi, j.fee_sompi, j.fee_to, j.deadline_daa, \
     j.origin_covenant_id, j.creator_addr, j.escrow_address, j.outpoint_index, j.created_at, \
     p.spent_tx_id, pr.prover_payout_addr, pr.verified_at, j.vk_hex, pr.proof_hex, \
     pr.public_inputs_hex \
     FROM zkmarket_jobs j \
     LEFT JOIN p2sh_covenants p ON p.tx_id = j.deploy_tx_id \
     LEFT JOIN zkmarket_proofs pr ON pr.job_id = j.deploy_tx_id";

/// The whitelisted state filters (the injection-proof house pattern: user input maps onto
/// &'static SQL fragments, an unknown value falls back to the default, nothing user-typed
/// reaches SQL as text). Evidence semantics:
///   open     = no verified proof, escrow unspent
///   proved   = verified proof, escrow unspent (claimable)
///   refunded = no proof ever verified, escrow spent (the CSV refund fired)
///   all      = everything, including settled (proof + spent)
fn state_filter(state: &str) -> &'static str {
    match state {
        "proved" => "(pr.job_id IS NOT NULL AND p.spent_tx_id IS NULL)",
        "refunded" => "(pr.job_id IS NULL AND p.spent_tx_id IS NOT NULL)",
        "all" => "TRUE",
        // "open" and anything unrecognized: the safe default.
        _ => "(pr.job_id IS NULL AND p.spent_tx_id IS NULL)",
    }
}

/// Render one joined row as the job object the shipped frontend reads (ZkMarket.jsx JobCard /
/// ZkMarketJob.jsx). `with_proof` adds the full proof material (public data once submitted).
fn job_json(row: &sqlx::postgres::PgRow, with_proof: bool) -> Value {
    let deploy_tx_id: String = row.try_get(0).unwrap_or_default();
    let spent_tx_id: Option<String> = row.try_get(14).unwrap_or(None);
    let prover_addr: Option<String> = row.try_get(15).unwrap_or(None);
    let proof_verified_at: Option<i64> = row.try_get(16).unwrap_or(None);
    let has_proof = prover_addr.is_some();
    let spent = spent_tx_id.is_some();
    let state = match (has_proof, spent) {
        (false, false) => "open",
        (true, false) => "proved",
        (true, true) => "settled",
        (false, true) => "refunded",
    };
    let public_inputs: Value = row
        .try_get::<String, _>(4)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_else(|| json!([]));
    let mut job = json!({
        "id": deploy_tx_id,
        "deploy_tx_id": deploy_tx_id,
        "network": row.try_get::<String, _>(1).unwrap_or_default(),
        "circuit_id": row.try_get::<String, _>(2).unwrap_or_default(),
        "vk_hash": row.try_get::<String, _>(3).unwrap_or_default(),
        "public_inputs_hex": public_inputs,
        "bounty_sompi": row.try_get::<i64, _>(5).unwrap_or(0),
        "fee_sompi": row.try_get::<i64, _>(6).unwrap_or(0),
        "fee_to": row.try_get::<String, _>(7).unwrap_or_default(),
        "deadline_daa": row.try_get::<i64, _>(8).unwrap_or(0),
        "origin_covenant_id": row.try_get::<Option<String>, _>(9).unwrap_or(None),
        "creator_addr": row.try_get::<String, _>(10).unwrap_or_default(),
        "escrow_address": row.try_get::<String, _>(11).unwrap_or_default(),
        "outpoint_index": row.try_get::<i64, _>(12).unwrap_or(0),
        "created_at": row.try_get::<i64, _>(13).unwrap_or(0),
        "state": state,
        "proof_verified": has_proof,
        "settled": has_proof && spent,
        "spent_tx_id": spent_tx_id,
        "prover_addr": prover_addr,
        "proof_verified_at": proof_verified_at,
    });
    if with_proof && has_proof {
        let proof_inputs: Value = row
            .try_get::<Option<String>, _>(19)
            .ok()
            .flatten()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_else(|| json!([]));
        job["proof"] = json!({
            "proof_hex": row.try_get::<Option<String>, _>(18).unwrap_or(None),
            "public_inputs_hex": proof_inputs,
            "prover_payout_addr": job["prover_addr"].clone(),
            "verified_at": job["proof_verified_at"].clone(),
        });
    }
    job
}

/// Bare txid: the job key strips any ':<index>' suffix so both the covenants convention
/// ("<txid>:0") and the p2sh convention (bare) address the same job.
fn bare_txid(id: &str) -> String {
    id.trim().split(':').next().unwrap_or("").to_lowercase()
}

// ── POST /zkmarket/jobs ─────────────────────────────────────────────────────────────────────────

#[derive(Deserialize)]
pub struct CreateJobRequest {
    pub network: String,
    pub deploy_tx_id: String,
    #[serde(default)]
    pub circuit_id: Option<String>,
    #[serde(default)]
    pub public_inputs_hex: Option<Vec<String>>,
    #[serde(default)]
    pub bounty_sompi: Option<u64>,
    #[serde(default)]
    pub fee_to: Option<String>,
    #[serde(default)]
    pub deadline_daa: Option<u64>,
    #[serde(default)]
    pub origin_covenant_id: Option<String>,
}

async fn create_job_handler(
    Extension(db): Extension<db::Db>,
    Json(req): Json<CreateJobRequest>,
) -> Json<Value> {
    let err = |m: String| Json(json!({ "ok": false, "error": m }));
    let deploy_tx_id = bare_txid(&req.deploy_tx_id);
    if deploy_tx_id.is_empty() {
        return err("deploy_tx_id is required (deploy the zk_market_escrow first via the non-custodial p2sh prepare/submit path)".into());
    }
    let network = req.network.trim().to_string();
    if network.is_empty() {
        return err("network is required".into());
    }
    // The deploy record: written only after the escrow tx was accepted by the node (the
    // non-custodial submit-deploy path), so its existence already implies locked funds.
    let cov = match db::get_p2sh_covenant(&db, &deploy_tx_id).await {
        Some(c) => c,
        None => {
            return err(format!(
                "no zk_market_escrow deploy record for tx {deploy_tx_id}: deploy the escrow first via /covenant/p2sh/prepare-deploy with kind zk_market_escrow"
            ))
        }
    };
    if cov.network != network {
        return err(format!(
            "the deploy record is on network '{}', not '{network}'",
            cov.network
        ));
    }
    if !cov.redeem_kind.starts_with("zk_market_escrow") {
        return err(format!(
            "deploy {deploy_tx_id} is a '{}' covenant, not a zk_market_escrow",
            cov.redeem_kind
        ));
    }
    if let Some(s) = &cov.spent_tx_id {
        return err(format!("the escrow was already spent in tx {s}"));
    }
    let redeem = match hex::decode(cov.redeem_script_hex.trim()) {
        Ok(b) => b,
        Err(e) => return err(format!("corrupt stored redeem script: {e}")),
    };
    // The deployed script is the ground truth for every job parameter. The parser
    // round-trips through the builder, so a script it accepts is exactly one the builder
    // emits - no second grammar.
    let params = match parse_zk_market_escrow(&redeem) {
        Ok(p) => p,
        Err(e) => {
            return err(format!(
                "the deployed redeem script is not a zk_market_escrow: {e}"
            ))
        }
    };
    // Every baked input must be a canonical Fr NOW: a job whose baked input can never feed
    // the verifier is a job that can never pay, and refusing it at creation is the honest
    // failure point.
    let mut job_input_hex: Vec<String> = Vec::with_capacity(params.public_inputs.len());
    for (i, fr_bytes) in params.public_inputs.iter().enumerate() {
        let h = hex::encode(fr_bytes);
        if let Err(e) = parse_fr_canonical(&h, &format!("baked public input {i}")) {
            return err(format!("the deployed script bakes an unusable input: {e}"));
        }
        job_input_hex.push(h);
    }
    // The vk must parse and must take exactly job_inputs + 1 public inputs (the trailing
    // payout binding), or no proof can ever verify against this job.
    let vk = ark_groth16::VerifyingKey::<Bn254>::deserialize_compressed(&params.vk[..]);
    match vk {
        Ok(v) if v.gamma_abc_g1.len() == params.public_inputs.len() + 2 => {}
        Ok(v) => {
            return err(format!(
                "the baked vk takes {} public inputs but the script bakes {} plus the payout binding: no proof could ever verify",
                v.gamma_abc_g1.len().saturating_sub(1),
                params.public_inputs.len()
            ))
        }
        Err(e) => {
            return err(format!(
                "the baked vk does not parse as an ark-compressed BN254 VerifyingKey: {e}"
            ))
        }
    }
    // Caller cross-checks: the body's claims must MATCH the deployed script, never override it.
    if let Some(claimed) = &req.public_inputs_hex {
        let claimed_norm: Vec<String> = claimed.iter().map(|s| s.trim().to_lowercase()).collect();
        if claimed_norm != job_input_hex {
            return err(
                "public_inputs_hex does not match the inputs baked in the deployed escrow script"
                    .into(),
            );
        }
    }
    if let Some(d) = req.deadline_daa {
        if d != params.min_sequence {
            return err(format!(
                "deadline_daa {d} does not match the deployed refund deadline {}",
                params.min_sequence
            ));
        }
    }
    // ON-NODE verification (docs/ZK-MARKET.md: "the backend verifies the deploy tx on-node
    // before the job row exists"). Fail closed: an unreachable node is a refusal, not a pass.
    let client = match covenant_builder::client_for_network(&network).await {
        Ok(c) => c,
        Err(e) => return err(format!("could not verify the escrow on-node: {e}")),
    };
    let p2sh = match kaspa_addresses::Address::try_from(cov.p2sh_address.as_str()) {
        Ok(a) => a,
        Err(e) => return err(format!("stored escrow address is corrupt: {e}")),
    };
    // Fresh deploys are often still in the mempool. Retry instead of refusing the
    // first lookup: a job must not open without the UTXO, but waiting a few seconds
    // for the node to index it is honest, not a bypass.
    let mut locked: Option<u64> = None;
    for attempt in 0..16 {
        let utxos = match client.get_utxos_by_addresses(vec![p2sh.clone()]).await {
            Ok(u) => u,
            Err(e) => return err(format!("could not verify the escrow on-node: {e}")),
        };
        if let Some(u) = utxos.iter().find(|u| {
            u.outpoint.transaction_id.to_string() == deploy_tx_id
                && u.outpoint.index == cov.outpoint_index
        }) {
            locked = Some(u.utxo_entry.amount);
            break;
        }
        if attempt + 1 < 16 {
            tokio::time::sleep(std::time::Duration::from_millis(2000)).await;
        }
    }
    let locked = match locked {
        Some(v) => v,
        None => {
            return err(
                "the escrow UTXO is not in the live UTXO set (unconfirmed, spent, or wrong network); a job cannot open without locked funds"
                    .into(),
            )
        }
    };
    let total_fee = MARKET_FEE_SOMPI + params.tx_fee_sompi;
    if locked <= total_fee {
        return err(format!(
            "the escrow locks {locked} sompi, which does not cover the 5 KAS marketplace fee plus the baked tx fee ({total_fee} sompi)"
        ));
    }
    // The bounty is what the script will actually pay: locked - market fee - baked tx fee.
    let bounty = locked - total_fee;
    if let Some(claimed) = req.bounty_sompi {
        if claimed != bounty {
            return err(format!(
                "bounty_sompi {claimed} does not match what the escrow pays ({bounty} sompi = locked {locked} - 5 KAS fee - baked tx fee {})",
                params.tx_fee_sompi
            ));
        }
    }
    let vk_hex = hex::encode(&params.vk);
    let vk_hash = hex::encode(blake2b256(&params.vk));
    let circuit_id = req
        .circuit_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("custom");
    let fee_to = req
        .fee_to
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("treasury");
    if !matches!(fee_to, "treasury" | "pot") {
        return err(format!(
            "fee_to must be 'treasury' or 'pot', got '{fee_to}'"
        ));
    }
    let inputs_json = serde_json::to_string(&job_input_hex).unwrap_or_else(|_| "[]".into());
    let res = sqlx::query(
        "INSERT INTO zkmarket_jobs \
         (deploy_tx_id, network, circuit_id, vk_hex, vk_hash, public_inputs_hex, bounty_sompi, \
          fee_sompi, fee_to, deadline_daa, origin_covenant_id, creator_addr, escrow_address, \
          outpoint_index) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) \
         ON CONFLICT (deploy_tx_id) DO NOTHING",
    )
    .bind(&deploy_tx_id)
    .bind(&network)
    .bind(circuit_id)
    .bind(&vk_hex)
    .bind(&vk_hash)
    .bind(&inputs_json)
    .bind(bounty as i64)
    .bind(MARKET_FEE_SOMPI as i64)
    .bind(fee_to)
    .bind(params.min_sequence as i64)
    .bind(
        req.origin_covenant_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty()),
    )
    .bind(&cov.owner_addr)
    .bind(&cov.p2sh_address)
    .bind(cov.outpoint_index as i64)
    .execute(&db)
    .await;
    match res {
        Ok(r) if r.rows_affected() == 0 => {
            return err(format!("a job for deploy {deploy_tx_id} already exists"))
        }
        Ok(_) => {}
        Err(e) => return err(format!("could not store the job: {e}")),
    }
    // Best-effort Explorer decoration (docs/ZK-MARKET.md: category 'ZK Market'). The crawler
    // indexed the deploy as a covenant already; this stamps the market category on it. Never
    // fails the job - the escrow is on-chain either way.
    let _ = sqlx::query(
        "UPDATE covenants SET category = 'ZK Market' WHERE split_part(tx_id, ':', 1) = $1",
    )
    .bind(&deploy_tx_id)
    .execute(&db)
    .await;
    // Serve the row we just wrote (the joined read also derives state = open).
    let row = sqlx::query(&format!("{JOB_SELECT} WHERE j.deploy_tx_id = $1"))
        .bind(&deploy_tx_id)
        .fetch_optional(&db)
        .await
        .ok()
        .flatten();
    match row {
        Some(r) => Json(json!({ "ok": true, "job": job_json(&r, false) })),
        None => Json(json!({ "ok": true, "job": { "id": deploy_tx_id, "state": "open" } })),
    }
}

// ── GET /zkmarket/jobs ──────────────────────────────────────────────────────────────────────────

async fn list_jobs_handler(
    Extension(db): Extension<db::Db>,
    Query(params): Query<HashMap<String, String>>,
) -> Json<Value> {
    let state = params.get("state").map(String::as_str).unwrap_or("open");
    let network = params
        .get("network")
        .map(String::as_str)
        .filter(|s| !s.is_empty());
    let limit: i64 = params
        .get("limit")
        .and_then(|s| s.parse().ok())
        .unwrap_or(60)
        .clamp(1, 200);
    let offset: i64 = params
        .get("offset")
        .and_then(|s| s.parse().ok())
        .unwrap_or(0)
        .max(0);
    let filter = state_filter(state);
    let (where_clause, count_where): (String, String) = match network {
        Some(_) => (
            format!("WHERE j.network = $1 AND {filter}"),
            format!("WHERE j.network = $1 AND {filter}"),
        ),
        None => (format!("WHERE {filter}"), format!("WHERE {filter}")),
    };
    let list_sql = format!(
        "{JOB_SELECT} {where_clause} ORDER BY j.created_at DESC, j.deploy_tx_id LIMIT {limit} OFFSET {offset}"
    );
    let count_sql = format!(
        "SELECT COUNT(*) FROM zkmarket_jobs j \
         LEFT JOIN p2sh_covenants p ON p.tx_id = j.deploy_tx_id \
         LEFT JOIN zkmarket_proofs pr ON pr.job_id = j.deploy_tx_id {count_where}"
    );
    let (rows, total) = match network {
        Some(n) => (
            sqlx::query(&list_sql).bind(n).fetch_all(&db).await,
            sqlx::query_scalar::<_, i64>(&count_sql)
                .bind(n)
                .fetch_one(&db)
                .await,
        ),
        None => (
            sqlx::query(&list_sql).fetch_all(&db).await,
            sqlx::query_scalar::<_, i64>(&count_sql)
                .fetch_one(&db)
                .await,
        ),
    };
    let rows = match rows {
        Ok(r) => r,
        Err(e) => {
            return Json(json!({ "ok": false, "error": format!("job feed query failed: {e}") }))
        }
    };
    let jobs: Vec<Value> = rows.iter().map(|r| job_json(r, false)).collect();
    Json(json!({
        "ok": true,
        "jobs": jobs,
        "total": total.unwrap_or(jobs.len() as i64),
        "state": state,
    }))
}

// ── GET /zkmarket/jobs/:id ──────────────────────────────────────────────────────────────────────

async fn get_job_handler(Extension(db): Extension<db::Db>, Path(id): Path<String>) -> Json<Value> {
    let deploy_tx_id = bare_txid(&id);
    let row = sqlx::query(&format!("{JOB_SELECT} WHERE j.deploy_tx_id = $1"))
        .bind(&deploy_tx_id)
        .fetch_optional(&db)
        .await;
    let row = match row {
        Ok(Some(r)) => r,
        Ok(None) => return Json(json!({ "ok": false, "error": "no job with this id" })),
        Err(e) => return Json(json!({ "ok": false, "error": format!("job lookup failed: {e}") })),
    };
    let mut job = job_json(&row, true);
    // Escrow state re-read from the node, best-effort and honestly nullable: a detail read
    // must not fail because the node is down, but it must not INVENT liveness either.
    let network = job["network"].as_str().unwrap_or("").to_string();
    let escrow_address = job["escrow_address"].as_str().unwrap_or("").to_string();
    let outpoint_index = job["outpoint_index"].as_u64().unwrap_or(0) as u32;
    let mut escrow_live: Value = Value::Null;
    let mut escrow_balance: Value = Value::Null;
    if !network.is_empty() && !escrow_address.is_empty() {
        if let Ok(client) = covenant_builder::client_for_network(&network).await {
            if let Ok(addr) = kaspa_addresses::Address::try_from(escrow_address.as_str()) {
                if let Ok(utxos) = client.get_utxos_by_addresses(vec![addr]).await {
                    let live = utxos.iter().find(|u| {
                        u.outpoint.transaction_id.to_string() == deploy_tx_id
                            && u.outpoint.index == outpoint_index
                    });
                    escrow_live = json!(live.is_some());
                    escrow_balance = json!(live.map(|u| u.utxo_entry.amount).unwrap_or(0));
                }
            }
        }
    }
    job["escrow_live"] = escrow_live;
    job["escrow_balance_sompi"] = escrow_balance;
    Json(json!({ "ok": true, "job": job }))
}

// ── POST /zkmarket/jobs/:id/proof ───────────────────────────────────────────────────────────────

#[derive(Deserialize)]
pub struct SubmitProofRequest {
    pub proof_hex: String,
    /// Optional: the FULL input vector the prover proved against (job inputs + payout binding).
    /// When present it must match what the backend derives; when absent the backend derives it
    /// (the shipped job page sends only proof_hex + prover_payout_addr).
    #[serde(default)]
    pub public_inputs_hex: Option<Vec<String>>,
    pub prover_payout_addr: String,
}

async fn submit_proof_handler(
    Extension(db): Extension<db::Db>,
    Path(id): Path<String>,
    Json(req): Json<SubmitProofRequest>,
) -> Json<Value> {
    let err = |m: String| Json(json!({ "ok": false, "error": m }));
    let deploy_tx_id = bare_txid(&id);
    let row = match sqlx::query(&format!("{JOB_SELECT} WHERE j.deploy_tx_id = $1"))
        .bind(&deploy_tx_id)
        .fetch_optional(&db)
        .await
    {
        Ok(Some(r)) => r,
        Ok(None) => return err("no job with this id".into()),
        Err(e) => return err(format!("job lookup failed: {e}")),
    };
    let spent: Option<String> = row.try_get(14).unwrap_or(None);
    let already_proved: Option<String> = row.try_get(15).unwrap_or(None);
    let network: String = row.try_get(1).unwrap_or_default();
    let vk_hex: String = row.try_get(17).unwrap_or_default();
    let job_inputs_json: String = row.try_get(4).unwrap_or_default();
    if already_proved.is_some() {
        return err("this job is already proved: the first valid proof won".into());
    }
    if let Some(s) = spent {
        return err(format!(
            "this job's escrow was already spent in tx {s} (refunded); proofs are no longer accepted"
        ));
    }
    // The payout address: version-aware spk derivation, network-prefix checked. The binding
    // digest is computed from the spk's ON-STACK form, exactly what the escrow script hashes.
    let payout_addr = req.prover_payout_addr.trim();
    let addr = match kaspa_addresses::Address::try_from(payout_addr) {
        Ok(a) => a,
        Err(e) => return err(format!("invalid prover_payout_addr: {e}")),
    };
    if addr.prefix != prefix_for_network(&network) {
        return err(format!(
            "prover_payout_addr is for the wrong network (job is on {network})"
        ));
    }
    let payout_spk = match zk_market_payout_spk_from_address(payout_addr) {
        Ok(s) => s,
        Err(e) => return err(e),
    };
    let payout_fr = payout_binding_fr(&payout_spk);
    // Rebuild the full input vector: the job's baked inputs, then the payout binding.
    let job_inputs_hex: Vec<String> = match serde_json::from_str(&job_inputs_json) {
        Ok(v) => v,
        Err(e) => return err(format!("stored job inputs are corrupt: {e}")),
    };
    let mut inputs: Vec<Fr> = Vec::with_capacity(job_inputs_hex.len() + 1);
    for (i, h) in job_inputs_hex.iter().enumerate() {
        match parse_fr_canonical(h, &format!("stored job input {i}")) {
            Ok(fr) => inputs.push(fr),
            Err(e) => return err(e),
        }
    }
    inputs.push(payout_fr);
    let full_inputs_hex: Vec<String> = inputs.iter().map(fr_to_hex).collect();
    // If the prover supplied the vector they proved against, it must match ours EXACTLY -
    // a mismatch means they bound a different statement (usually a different payout), and
    // telling them precisely that beats a bare "does not verify".
    if let Some(claimed) = &req.public_inputs_hex {
        let claimed_norm: Vec<String> = claimed.iter().map(|s| s.trim().to_lowercase()).collect();
        if claimed_norm != full_inputs_hex {
            return err(format!(
                "public_inputs_hex does not match this job's statement: expected the {} baked job input(s) followed by the payout binding {} (blake2b256 of your payout spk, reduced into Fr)",
                job_inputs_hex.len(),
                full_inputs_hex.last().map(String::as_str).unwrap_or("")
            ));
        }
    }
    let vk_bytes = match hex::decode(vk_hex.trim()) {
        Ok(b) => b,
        Err(e) => return err(format!("stored vk is corrupt: {e}")),
    };
    let proof_bytes = match hex::decode(req.proof_hex.trim()) {
        Ok(b) if !b.is_empty() => b,
        Ok(_) => return err("proof_hex is empty".into()),
        Err(e) => return err(format!("bad proof_hex: {e}")),
    };
    // THE gate (docs/ZK-MARKET.md): verify BEFORE storing. A proof row existing means it
    // verified against the job's vk and this exact input vector.
    match verify_groth16(&vk_bytes, &proof_bytes, &inputs) {
        Ok(true) => {}
        Ok(false) => {
            return err(
                "the proof does not verify against this job's verifying key and public inputs (is your payout address the one you bound into the proof?)"
                    .into(),
            )
        }
        Err(e) => return err(e),
    }
    let full_inputs_json = serde_json::to_string(&full_inputs_hex).unwrap_or_else(|_| "[]".into());
    // First valid proof wins, decided by the database: ON CONFLICT DO NOTHING and a
    // rows_affected() == 0 refusal (the claim_p2sh_covenant first-writer contract).
    let res = sqlx::query(
        "INSERT INTO zkmarket_proofs (job_id, proof_hex, public_inputs_hex, prover_payout_addr) \
         VALUES ($1, $2, $3, $4) ON CONFLICT (job_id) DO NOTHING",
    )
    .bind(&deploy_tx_id)
    .bind(req.proof_hex.trim())
    .bind(&full_inputs_json)
    .bind(payout_addr)
    .execute(&db)
    .await;
    match res {
        Ok(r) if r.rows_affected() == 0 => {
            err("another prover's valid proof was accepted first".into())
        }
        Ok(_) => {
            let settle = auto_settle_after_proof(
                &db,
                &deploy_tx_id,
                payout_addr,
                req.proof_hex.trim(),
                &network,
            )
            .await;
            let settled = settle.get("ok").and_then(Value::as_bool).unwrap_or(false);
            Json(json!({
                "ok": true,
                "job_id": deploy_tx_id,
                "state": if settled { "settled" } else { "proved" },
                "prover_addr": payout_addr,
                "public_inputs_hex": full_inputs_hex,
                "settle": settle,
                "note": if settled {
                    "Proof verified. Covenant paid the prover. The creator did not sign."
                } else {
                    "Proof verified and stored. On-chain broadcast did not complete; GET spend-plan."
                },
            }))
        }
        Err(e) => err(format!("could not store the proof: {e}")),
    }
}

// ── GET /zkmarket/jobs/:id/spend-plan ───────────────────────────────────────────────────────────

async fn auto_settle_after_proof(
    db: &db::Db,
    deploy_tx_id: &str,
    prover_addr: &str,
    proof_hex: &str,
    network: &str,
) -> Value {
    let prep_req: covenant_builder::WalletPrepareRequest = match serde_json::from_value(json!({
        "network": network,
        "deploy_tx_id": deploy_tx_id,
        "destination_addr": prover_addr,
        "branch": "prove",
    })) {
        Ok(r) => r,
        Err(e) => return json!({ "ok": false, "error": format!("auto-settle prepare: {e}") }),
    };
    let plan = covenant_builder::prepare_spend_handler(Extension(db.clone()), Json(prep_req))
        .await
        .0;
    if plan.get("success").and_then(Value::as_bool) != Some(true) {
        return json!({
            "ok": false,
            "error": plan.get("error").cloned().unwrap_or_else(|| json!("prepare-spend refused")),
        });
    }
    let session_id = match plan.get("session_id").and_then(Value::as_str) {
        Some(s) => s.to_string(),
        None => return json!({ "ok": false, "error": "prepare-spend returned no session_id" }),
    };
    let submit_req: covenant_builder::WalletSubmitRequest = match serde_json::from_value(json!({
        "session_id": session_id,
        "proof_hex": proof_hex,
    })) {
        Ok(r) => r,
        Err(e) => return json!({ "ok": false, "error": format!("auto-settle submit: {e}") }),
    };
    let sub = covenant_builder::submit_signed_handler(Extension(db.clone()), Json(submit_req))
        .await
        .0;
    let ok = sub.get("success").and_then(Value::as_bool).unwrap_or(false);
    json!({
        "ok": ok,
        "spend_tx_id": sub.get("spend_tx_id"),
        "error": sub.get("error"),
        "note": if ok {
            json!("Paid by the covenant. The creator did not sign. The prover did not Schnorr-sign.")
        } else {
            json!("Proof stored. On-chain broadcast did not complete; use spend-plan.")
        },
    })
}

async fn spend_plan_handler(
    Extension(db): Extension<db::Db>,
    Path(id): Path<String>,
    Query(params): Query<HashMap<String, String>>,
) -> Json<Value> {
    let err = |m: String| Json(json!({ "ok": false, "error": m }));
    let deploy_tx_id = bare_txid(&id);
    let prover_addr = params
        .get("prover_addr")
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let prover_addr = match prover_addr {
        Some(a) => a,
        None => return err("prover_addr is required".into()),
    };
    let row = match sqlx::query(&format!("{JOB_SELECT} WHERE j.deploy_tx_id = $1"))
        .bind(&deploy_tx_id)
        .fetch_optional(&db)
        .await
    {
        Ok(Some(r)) => r,
        Ok(None) => return err("no job with this id".into()),
        Err(e) => return err(format!("job lookup failed: {e}")),
    };
    let network: String = row.try_get(1).unwrap_or_default();
    let bound_prover: Option<String> = row.try_get(15).unwrap_or(None);
    let proof_hex: Option<String> = row.try_get(18).unwrap_or(None);
    let bound_prover = match bound_prover {
        Some(p) => p,
        None => {
            return err(
                "no verified proof yet: the spend-plan opens once a proof is accepted".into(),
            )
        }
    };
    if bound_prover != prover_addr {
        return err(
            "the stored proof binds its payout to a different address; only that address can be paid"
                .into(),
        );
    }
    // The proof-path spend, assembled through the EXISTING prepare-spend machinery (one
    // source of truth for tx assembly, docs/ZK-MARKET.md). The wallet then calls
    // /covenant/p2sh/submit-signed with {session_id, proof_hex} - no signature: the prove
    // branch's authorization is the proof itself.
    let prep_req: covenant_builder::WalletPrepareRequest = match serde_json::from_value(json!({
        "network": network,
        "deploy_tx_id": deploy_tx_id,
        "destination_addr": prover_addr,
        "branch": "prove",
    })) {
        Ok(r) => r,
        Err(e) => return err(format!("could not assemble the prepare request: {e}")),
    };
    let mut plan = covenant_builder::prepare_spend_handler(Extension(db.clone()), Json(prep_req))
        .await
        .0;
    let success = plan
        .get("success")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    if let Some(obj) = plan.as_object_mut() {
        obj.insert("ok".into(), json!(success));
        obj.insert("proof_hex".into(), json!(proof_hex));
        obj.insert("job_id".into(), json!(deploy_tx_id));
    }
    Json(plan)
}

// ── GET /zkmarket/provers ───────────────────────────────────────────────────────────────────────

async fn provers_handler(
    Extension(db): Extension<db::Db>,
    Query(params): Query<HashMap<String, String>>,
) -> Json<Value> {
    let network = params
        .get("network")
        .map(String::as_str)
        .filter(|s| !s.is_empty());
    // v1 directory per docs/ZK-MARKET.md: addresses + solved counts (stakes are phase 2).
    let base = "SELECT pr.prover_payout_addr, COUNT(*) AS solved, MIN(pr.verified_at), MAX(pr.verified_at) \
         FROM zkmarket_proofs pr JOIN zkmarket_jobs j ON j.deploy_tx_id = pr.job_id";
    let tail =
        "GROUP BY pr.prover_payout_addr ORDER BY solved DESC, MAX(pr.verified_at) DESC LIMIT 200";
    let rows = match network {
        Some(n) => {
            sqlx::query(&format!("{base} WHERE j.network = $1 {tail}"))
                .bind(n)
                .fetch_all(&db)
                .await
        }
        None => sqlx::query(&format!("{base} {tail}")).fetch_all(&db).await,
    };
    let rows = match rows {
        Ok(r) => r,
        Err(e) => {
            return Json(
                json!({ "ok": false, "error": format!("prover directory query failed: {e}") }),
            )
        }
    };
    let provers: Vec<Value> = rows
        .iter()
        .map(|r| {
            json!({
                "addr": r.try_get::<String, _>(0).unwrap_or_default(),
                "solved": r.try_get::<i64, _>(1).unwrap_or(0),
                "first_solved_at": r.try_get::<Option<i64>, _>(2).unwrap_or(None),
                "last_solved_at": r.try_get::<Option<i64>, _>(3).unwrap_or(None),
            })
        })
        .collect();
    Json(json!({ "ok": true, "provers": provers }))
}

// ── Router ──────────────────────────────────────────────────────────────────────────────────────

/// The /zkmarket routes, served publicly as /api/zkmarket/* (the nginx edge strips /api).
/// Mounted in main.rs with its own Extension(db) layer, per the merged-sub-router rule.

// ── Payout-binding circuit (first live Groth16 on this market) ─────────────────────────────────
// Statement: public input x equals a private witness. The market binds x to
// blake2b256(output[0].spk) on-chain, so a proof is only valid for the prover's
// payout address. First valid proof wins.

#[derive(Clone)]
struct PayoutBindCircuit {
    x: Option<Fr>,
}

impl ark_relations::gr1cs::ConstraintSynthesizer<Fr> for PayoutBindCircuit {
    fn generate_constraints(
        self,
        cs: ark_relations::gr1cs::ConstraintSystemRef<Fr>,
    ) -> Result<(), ark_relations::gr1cs::SynthesisError> {
        use ark_relations::gr1cs::SynthesisError::AssignmentMissing;
        use ark_relations::gr1cs::{LinearCombination, Variable};
        let x = cs.new_input_variable(|| self.x.ok_or(AssignmentMissing))?;
        let w = cs.new_witness_variable(|| self.x.ok_or(AssignmentMissing))?;
        cs.enforce_r1cs_constraint(
            || LinearCombination::from(w),
            || LinearCombination::from(Variable::One),
            || LinearCombination::from(x),
        )?;
        Ok(())
    }
}

fn circuit_dir() -> std::path::PathBuf {
    std::path::PathBuf::from(
        std::env::var("ZK_MARKET_CIRCUIT_DIR")
            .unwrap_or_else(|_| "/srv/covex/data/zk-market".into()),
    )
}

fn load_or_setup_keys() -> Result<(Vec<u8>, Vec<u8>), String> {
    use rand::SeedableRng;
    let dir = circuit_dir();
    let vk_path = dir.join("payout_bind.vk");
    let pk_path = dir.join("payout_bind.pk");
    if vk_path.exists() && pk_path.exists() {
        let vk = std::fs::read(&vk_path).map_err(|e| format!("read vk: {e}"))?;
        let pk = std::fs::read(&pk_path).map_err(|e| format!("read pk: {e}"))?;
        return Ok((vk, pk));
    }
    let mut rng = rand::rngs::StdRng::seed_from_u64(42);
    let (pk, vk) = ark_groth16::Groth16::<Bn254>::circuit_specific_setup(
        PayoutBindCircuit { x: None },
        &mut rng,
    )
    .map_err(|e| format!("groth16 setup: {e}"))?;
    let mut vk_bytes = Vec::new();
    vk.serialize_compressed(&mut vk_bytes)
        .map_err(|e| format!("serialize vk: {e}"))?;
    let mut pk_bytes = Vec::new();
    pk.serialize_compressed(&mut pk_bytes)
        .map_err(|e| format!("serialize pk: {e}"))?;
    let _ = std::fs::create_dir_all(&dir);
    let _ = std::fs::write(&vk_path, &vk_bytes);
    let _ = std::fs::write(&pk_path, &pk_bytes);
    Ok((vk_bytes, pk_bytes))
}

async fn circuit_handler() -> Json<Value> {
    match load_or_setup_keys() {
        Ok((vk, _)) => Json(json!({
            "ok": true,
            "circuit_id": "payout_bind_v3",
            "vk_hex": hex::encode(vk),
            "n_public": 1,
            "statement": "Groth16 payout binding: the proof is valid only for the prover payout address. First valid proof wins the bounty. CSV refunds the poster if nobody proves.",
        })),
        Err(e) => Json(json!({ "ok": false, "error": e })),
    }
}

#[derive(Deserialize)]
struct ProveRequest {
    prover_payout_addr: String,
}

async fn prove_handler(Json(req): Json<ProveRequest>) -> Json<Value> {
    let err = |m: String| Json(json!({ "ok": false, "error": m }));
    let (vk_bytes, pk_bytes) = match load_or_setup_keys() {
        Ok(v) => v,
        Err(e) => return err(e),
    };
    let spk = match zk_market_payout_spk_from_address(&req.prover_payout_addr) {
        Ok(s) => s,
        Err(e) => return err(e),
    };
    let x = payout_binding_fr(&spk);
    let pk = match ark_groth16::ProvingKey::<Bn254>::deserialize_compressed(&pk_bytes[..]) {
        Ok(p) => p,
        Err(e) => return err(format!("proving key: {e}")),
    };
    let mut rng = rand::thread_rng();
    let proof =
        match ark_groth16::Groth16::<Bn254>::prove(&pk, PayoutBindCircuit { x: Some(x) }, &mut rng)
        {
            Ok(p) => p,
            Err(e) => return err(format!("prove: {e}")),
        };
    let mut buf = Vec::new();
    if let Err(e) = proof.serialize_compressed(&mut buf) {
        return err(format!("serialize proof: {e}"));
    }
    let _ = vk_bytes;
    Json(json!({
        "ok": true,
        "proof_hex": hex::encode(buf),
        "public_inputs_hex": [fr_to_hex(&x)],
        "prover_payout_addr": req.prover_payout_addr,
    }))
}

pub fn zkmarket_routes() -> Router {
    Router::new()
        .route(
            "/zkmarket/jobs",
            post(create_job_handler).get(list_jobs_handler),
        )
        .route("/zkmarket/jobs/:id", get(get_job_handler))
        .route("/zkmarket/jobs/:id/proof", post(submit_proof_handler))
        .route("/zkmarket/jobs/:id/spend-plan", get(spend_plan_handler))
        .route("/zkmarket/provers", get(provers_handler))
        .route("/zkmarket/circuit", get(circuit_handler))
        .route("/zkmarket/prove", post(prove_handler))
}

#[cfg(test)]
mod tests {
    use super::*;
    use kaspa_addresses::{Address, Prefix, Version};

    // ── The frozen known-good Groth16 vector (5 inputs, ark-compressed BN254). Twin of the
    // copy in covenant_builder.rs::zk_verify_core_accepts_known_good_vector_layout, which uses
    // it for byte LAYOUT only; here it is verified CRYPTOGRAPHICALLY - the first real Groth16
    // verification this repository performs offline. The doc it came from
    // (docs/zk_precompile_abi.md) was deleted with the 2026-08-12 ZK removal, so these bytes
    // are the surviving ground truth; do not regenerate them. ──
    const GOLDEN_VK_HEX: &str = concat!(
        "e2f26dbea299f5223b646cb1fb33eadb059d9407559d7441dfd902e3a79a4d2d",
        "abb73dc17fbc13021e2471e0c08bd67d8401f52b73d6d07483794cad4778180e",
        "0c06f33bbc4c79a9cadef253a68084d382f17788f885c9afd176f7cb2f036789",
        "edf692d95cbdde46ddda5ef7d422436779445c5e66006a42761e1f12efde0018",
        "c212f3aeb785e49712e7a9353349aaf1255dfb31b7bf60723a480d9293938e19",
        "33033e7fea1f40604eaacf699d4be9aacc577054a0db22d9129a1728ff85a01a",
        "1c3af829b62bf4914c0bcf2c81a4bd577190eff5f194ee9bac95faefd53cb003",
        "0600000000000000e43bdc655d0f9d730535554d9caa611ddd152c081a06a932",
        "a8e1d5dc259aac123f42a188f683d869873ccc4c119442e57b056e03e2fa92f2",
        "028c97bc20b9078747c30f85444697fdf436e348711c011115963f855197243e",
        "4b39e6cbe236ca8ba7f2042e11f9255afbb6c6e2c3accb88e401f2aac21c097c",
        "92b3fbdb99f98a9b0dcd6c075ada6ed0ddfece1d4a2d005f61a7d5df0b75c18a",
        "5b2374d64e495fab93d4c4b1200394d5253cce2f25a59b862ee8e4cd43686603",
        "faa09d5d0d3c1c8f"
    );
    const GOLDEN_PROOF_HEX: &str = concat!(
        "570253c0c483a1b16460118e63c155f3684e784ae7d97e8fc3f544128b37fe15",
        "075eab5ac31150c8a44253d8525971241bbd7227fcefbae2db4ae71675c56a2e",
        "0eb9235136b15ab72f16e707832f3d6ae5b0ba7cca53ae17cb52b3201919eb9d",
        "908c16297abd90aa7e00267bc21a9a78116e717d4d76edd44e21cca17e3d592d"
    );
    const GOLDEN_INPUTS_HEX: [&str; 5] = [
        "a54dc85ac99f851c92d7c96d7318af4100000000000000000000000000000000",
        "dbe7c0194edfcc37eb4d422a998c1f5600000000000000000000000000000000",
        "a95ac0b37bfedcd8136e6c1143086bf500000000000000000000000000000000",
        "d223ffcb21c6ffcb7c8f60392ca49dde00000000000000000000000000000000",
        "c07a65145c3cb48b6101962ea607a4dd93c753bb26975cb47feb00d3666e4404",
    ];

    fn golden() -> (Vec<u8>, Vec<u8>, Vec<Fr>) {
        let vk = hex::decode(GOLDEN_VK_HEX).unwrap();
        let proof = hex::decode(GOLDEN_PROOF_HEX).unwrap();
        let inputs = GOLDEN_INPUTS_HEX
            .iter()
            .enumerate()
            .map(|(i, h)| parse_fr_canonical(h, &format!("golden input {i}")).unwrap())
            .collect();
        (vk, proof, inputs)
    }

    /// The frozen vector above is ark-compressed BN254 and verifies on ark-groth16 0.6.0,
    /// the same crate kaspad's OpZkPrecompile tag 0x20 links. Pin the accept so a
    /// dependency bump cannot turn this vector into a silent reject or a different proof.
    #[test]
    fn frozen_groth16_vector_verifies_on_ark_0_6() {
        let (vk, proof, inputs) = golden();
        match verify_groth16(&vk, &proof, &inputs) {
            Ok(true) => {}
            other => panic!("frozen known-good vector must verify on ark 0.6, got {other:?}"),
        }
    }

    /// The payout binding rule, pinned end to end: blake2b256 over the ON-STACK spk form
    /// (version u16 LE || script, no length prefix - what OpTxOutputSpk pushes and OpBlake2b
    /// hashes), then the LE reduce-mod-r coercion into Fr.
    #[test]
    fn payout_binding_hashes_the_onstack_spk_form_and_reduces_le() {
        let payload = [7u8; 32];
        let addr = Address::new(Prefix::Testnet, Version::PubKey, &payload);
        let spk = zk_market_payout_spk_from_address(&addr.to_string()).unwrap();
        // The on-stack form: 0x0000 (version 0, LE) then 0x20 <payload> 0xac.
        let mut onstack = vec![0x00, 0x00, 0x20];
        onstack.extend_from_slice(&payload);
        onstack.push(0xac);
        assert_eq!(crate::zk_market_escrow::spk_onstack_form(&spk), onstack);
        let digest = blake2b256(&onstack);
        assert_eq!(zk_market_payout_binding_digest(&spk), digest);
        let mut masked = digest;
        masked[31] &= 0x1f;
        assert_eq!(
            crate::zk_market_escrow::zk_market_payout_binding_fr_bytes(&spk),
            masked
        );
        assert_eq!(
            payout_binding_fr(&spk),
            Fr::from_le_bytes_mod_order(&masked)
        );
        assert!(
            masked[31] <= 0x1f,
            "masked digest must be a canonical BN254 Fr"
        );
        // The Fr round-trips through the wire hex form.
        let hex_form = fr_to_hex(&payout_binding_fr(&spk));
        assert_eq!(
            parse_fr_canonical(&hex_form, "round trip").unwrap(),
            payout_binding_fr(&spk)
        );
    }

    /// The address -> spk conversion dispatches on the VERSION, not the payload length: a P2SH
    /// address (also a 32-byte payload) produces the P2SH spk shape, and an ECDSA address is
    /// refused rather than mis-bound.
    #[test]
    fn payout_spk_dispatches_on_address_version() {
        let payload = [9u8; 32];
        let p2pk = Address::new(Prefix::Testnet, Version::PubKey, &payload);
        let spk = zk_market_payout_spk_from_address(&p2pk.to_string()).unwrap();
        assert_eq!(spk.script()[0], 0x20);
        assert_eq!(spk.script()[33], 0xac);
        let p2sh = Address::new(Prefix::Testnet, Version::ScriptHash, &payload);
        let spk = zk_market_payout_spk_from_address(&p2sh.to_string()).unwrap();
        assert_eq!(spk.script()[0], 0xaa, "P2SH spk starts with OpBlake2b");
        assert_eq!(spk.script()[34], 0x87, "and ends with OpEqual");
        let ecdsa = Address::new(Prefix::Testnet, Version::PubKeyECDSA, &[3u8; 33]);
        assert!(
            zk_market_payout_spk_from_address(&ecdsa.to_string()).is_err(),
            "an ECDSA payout address must be refused, not mis-bound"
        );
        // The two spk shapes must produce DIFFERENT binding digests for the same payload.
        let a = zk_market_payout_spk_from_address(&p2pk.to_string()).unwrap();
        let b = zk_market_payout_spk_from_address(&p2sh.to_string()).unwrap();
        assert_ne!(
            zk_market_payout_binding_digest(&a),
            zk_market_payout_binding_digest(&b),
            "P2PK and P2SH bindings must never collide (the version-blind bug this fixes)"
        );
    }

    #[test]
    fn bare_txid_strips_the_outpoint_suffix_and_lowercases() {
        assert_eq!(bare_txid("AbCd:0"), "abcd");
        assert_eq!(bare_txid(" abcd "), "abcd");
        assert_eq!(bare_txid(""), "");
    }

    #[test]
    fn state_filter_is_a_whitelist_with_a_safe_default() {
        assert_eq!(state_filter("all"), "TRUE");
        assert!(state_filter("proved").contains("IS NOT NULL"));
        // Injection strings and unknowns fall back to the open predicate, never into SQL.
        assert_eq!(state_filter("x' OR 1=1 --"), state_filter("open"));
        assert_eq!(state_filter(""), state_filter("open"));
    }

    // ── DB-backed route tests (real Postgres via #[sqlx::test], real crypto via a generated
    // Groth16 setup whose ONE public input is the payout binding) ──────────────────────────────

    async fn seed_pool(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) -> sqlx::PgPool {
        let conn_opts = conn_opts.options([("search_path", "app,public")]);
        let pool = pool_opts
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

    async fn seed_p2sh(db: &db::Db, tx_id: &str, kind: &str, spent: Option<&str>) {
        sqlx::query(
            "INSERT INTO p2sh_covenants (tx_id, network, p2sh_address, redeem_script_hex, \
             redeem_kind, amount_sompi, outpoint_index, owner_addr, spent_tx_id, created_at) \
             VALUES ($1, 'testnet-12', 'kaspatest:qzkmescrowseed', 'aa', $2, 1000000000, 0, \
             'kaspatest:qzkmowner', $3, extract(epoch from now())::bigint)",
        )
        .bind(tx_id)
        .bind(kind)
        .bind(spent)
        .execute(db)
        .await
        .expect("seed p2sh row");
    }

    async fn seed_job(db: &db::Db, tx_id: &str, vk_hex: &str, inputs_json: &str) {
        sqlx::query(
            "INSERT INTO zkmarket_jobs (deploy_tx_id, network, circuit_id, vk_hex, vk_hash, \
             public_inputs_hex, bounty_sompi, fee_sompi, fee_to, deadline_daa, creator_addr, \
             escrow_address, outpoint_index) \
             VALUES ($1, 'testnet-12', 'custom', $2, $3, $4, 490000000, 500000000, 'treasury', \
             720, 'kaspatest:qzkmowner', 'kaspatest:qzkmescrowseed', 0)",
        )
        .bind(tx_id)
        .bind(vk_hex)
        .bind(hex::encode(blake2b256(vk_hex.as_bytes())))
        .bind(inputs_json)
        .execute(db)
        .await
        .expect("seed job row");
    }

    async fn seed_proof(db: &db::Db, job_id: &str, prover: &str) {
        sqlx::query(
            "INSERT INTO zkmarket_proofs (job_id, proof_hex, public_inputs_hex, prover_payout_addr) \
             VALUES ($1, 'aa', '[]', $2)",
        )
        .bind(job_id)
        .bind(prover)
        .execute(db)
        .await
        .expect("seed proof row");
    }

    /// One job per evidence combination; the derived state and every filter answer from the
    /// same columns (the liveness-model partition rule: each row appears in exactly one of
    /// open/proved/refunded, and 'all' sees all four).
    #[sqlx::test(migrations = false)]
    async fn job_state_is_derived_from_proof_and_spend_evidence(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let db = seed_pool(pool_opts, conn_opts).await;
        for (tx, spent, proof) in [
            ("zkmopen000000001", None, false),
            ("zkmproved0000001", None, true),
            ("zkmsettled000001", Some("spend1"), true),
            ("zkmrefunded00001", Some("spend2"), false),
        ] {
            seed_p2sh(&db, tx, "zk_market_escrow:720", spent).await;
            seed_job(&db, tx, "beef", "[]").await;
            if proof {
                seed_proof(&db, tx, "kaspatest:qprover").await;
            }
        }
        let list = |state: &'static str| {
            let db = db.clone();
            async move {
                let mut q = HashMap::new();
                q.insert("state".to_string(), state.to_string());
                q.insert("network".to_string(), "testnet-12".to_string());
                let v = list_jobs_handler(Extension(db), Query(q)).await.0;
                assert_eq!(v["ok"], true, "{state}: {v}");
                v["jobs"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|j| j["id"].as_str().unwrap().to_string())
                    .collect::<Vec<_>>()
            }
        };
        assert_eq!(list("open").await, vec!["zkmopen000000001"]);
        assert_eq!(list("proved").await, vec!["zkmproved0000001"]);
        assert_eq!(list("refunded").await, vec!["zkmrefunded00001"]);
        assert_eq!(list("all").await.len(), 4, "'all' sees every job");
        // The detail route derives the same states and flags the frontend timeline reads.
        for (tx, want_state, want_verified, want_settled) in [
            ("zkmopen000000001", "open", false, false),
            ("zkmproved0000001", "proved", true, false),
            ("zkmsettled000001", "settled", true, true),
            ("zkmrefunded00001", "refunded", false, false),
        ] {
            let v = get_job_handler(Extension(db.clone()), Path(tx.to_string()))
                .await
                .0;
            assert_eq!(v["ok"], true, "{tx}: {v}");
            assert_eq!(v["job"]["state"], want_state, "{tx}");
            assert_eq!(v["job"]["proof_verified"], want_verified, "{tx}");
            assert_eq!(v["job"]["settled"], want_settled, "{tx}");
            // The node is unreachable in tests (mainnet-only wRPC selector): the escrow
            // re-read must degrade to null, never invent liveness.
            assert!(
                v["job"]["escrow_live"].is_null(),
                "{tx} must not fake a node read"
            );
        }
        // A missing id is ok:false, NEVER a 404 (the frontend reads 404 as market-not-open).
        let v = get_job_handler(Extension(db.clone()), Path("nosuchjob".into()))
            .await
            .0;
        assert_eq!(v["ok"], false);
        assert_eq!(v["error"], "no job with this id");
    }

    /// A trivial circuit binding ONE public input (the payout digest): prove w = x with x
    /// public. Groth16 over it gives the market a REAL vk/proof pair whose statement is
    /// exactly "I bound this payout address".
    #[derive(Clone)]
    struct PayoutBindCircuit {
        x: Option<Fr>,
    }
    impl ark_relations::gr1cs::ConstraintSynthesizer<Fr> for PayoutBindCircuit {
        fn generate_constraints(
            self,
            cs: ark_relations::gr1cs::ConstraintSystemRef<Fr>,
        ) -> Result<(), ark_relations::gr1cs::SynthesisError> {
            use ark_relations::gr1cs::SynthesisError::AssignmentMissing;
            use ark_relations::gr1cs::{LinearCombination, Variable};
            let x = cs.new_input_variable(|| self.x.ok_or(AssignmentMissing))?;
            let w = cs.new_witness_variable(|| self.x.ok_or(AssignmentMissing))?;
            cs.enforce_r1cs_constraint(
                || LinearCombination::from(w),
                || LinearCombination::from(Variable::One),
                || LinearCombination::from(x),
            )?;
            Ok(())
        }
    }

    fn prove_payout(pk: &ark_groth16::ProvingKey<Bn254>, x: Fr) -> Vec<u8> {
        use rand::SeedableRng;
        let mut rng = rand::rngs::StdRng::seed_from_u64(7);
        let proof =
            ark_groth16::Groth16::<Bn254>::prove(pk, PayoutBindCircuit { x: Some(x) }, &mut rng)
                .expect("prove");
        let mut buf = Vec::new();
        proof.serialize_compressed(&mut buf).unwrap();
        buf
    }

    /// Live-node ABI: ark 0.6 compressed VK/proof round-trip, tamper reject, arity error.
    #[test]
    fn groth16_ark06_payout_bind_round_trip_and_tampering_rejects() {
        use rand::SeedableRng;
        let mut rng = rand::rngs::StdRng::seed_from_u64(42);
        let (pk, vk) = ark_groth16::Groth16::<Bn254>::circuit_specific_setup(
            PayoutBindCircuit { x: None },
            &mut rng,
        )
        .expect("setup");
        let x = Fr::from(7u64);
        let proof =
            ark_groth16::Groth16::<Bn254>::prove(&pk, PayoutBindCircuit { x: Some(x) }, &mut rng)
                .expect("prove");
        let mut vk_bytes = Vec::new();
        vk.serialize_compressed(&mut vk_bytes).unwrap();
        let mut proof_bytes = Vec::new();
        proof.serialize_compressed(&mut proof_bytes).unwrap();
        assert_eq!(
            verify_groth16(&vk_bytes, &proof_bytes, &[x]),
            Ok(true),
            "ark 0.6 payout-bind proof must verify"
        );
        let mut bad = proof_bytes.clone();
        bad[40] ^= 0x01;
        assert_ne!(
            verify_groth16(&vk_bytes, &bad, &[x]),
            Ok(true),
            "a flipped proof byte must not verify"
        );
        assert_eq!(
            verify_groth16(&vk_bytes, &proof_bytes, &[Fr::from(8u64)]),
            Ok(false),
            "a different public input must not verify"
        );
        let e = verify_groth16(&vk_bytes, &proof_bytes, &[]).unwrap_err();
        assert!(
            e.contains("public inputs"),
            "the error names the vk's arity: {e}"
        );
    }

    /// The full proof-submission contract, graded cryptographically end to end: a proof bound
    /// to payout A verifies and is stored; the SAME proof submitted with payout B is rejected
    /// (the binding is the whole point); a tampered proof is rejected; the second valid proof
    /// loses the race; a spent escrow refuses submissions.
    #[sqlx::test(migrations = false)]
    async fn proof_submission_verifies_the_payout_binding_before_storing(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        use rand::SeedableRng;
        let db = seed_pool(pool_opts, conn_opts).await;
        let mut rng = rand::rngs::StdRng::seed_from_u64(42);
        let (pk, vk) = ark_groth16::Groth16::<Bn254>::circuit_specific_setup(
            PayoutBindCircuit { x: None },
            &mut rng,
        )
        .expect("setup");
        let mut vk_bytes = Vec::new();
        vk.serialize_compressed(&mut vk_bytes).unwrap();
        let vk_hex = hex::encode(&vk_bytes);

        let addr_a = Address::new(Prefix::Testnet, Version::PubKey, &[0xA1; 32]).to_string();
        let addr_b = Address::new(Prefix::Testnet, Version::PubKey, &[0xB2; 32]).to_string();
        let x_a = payout_binding_fr(&zk_market_payout_spk_from_address(&addr_a).unwrap());
        let proof_a = prove_payout(&pk, x_a);

        let job = "zkmcrypto0000001";
        seed_p2sh(&db, job, "zk_market_escrow:720", None).await;
        seed_job(&db, job, &vk_hex, "[]").await;

        let submit = |proof_hex: String, payout: String| {
            let db = db.clone();
            async move {
                submit_proof_handler(
                    Extension(db),
                    Path(job.to_string()),
                    Json(SubmitProofRequest {
                        proof_hex,
                        public_inputs_hex: None,
                        prover_payout_addr: payout,
                    }),
                )
                .await
                .0
            }
        };

        // The same valid proof, submitted with a DIFFERENT payout address: the derived
        // binding input changes and verification must fail. This is the front-run defense.
        let v = submit(hex::encode(&proof_a), addr_b.clone()).await;
        assert_eq!(v["ok"], false, "{v}");
        assert!(
            v["error"].as_str().unwrap().contains("does not verify"),
            "the refusal names the verification: {v}"
        );

        // A tampered proof is rejected.
        let mut bad = proof_a.clone();
        bad[10] ^= 0x40;
        let v = submit(hex::encode(&bad), addr_a.clone()).await;
        assert_eq!(v["ok"], false, "a tampered proof must be rejected: {v}");

        // A mainnet-prefixed payout address on a testnet job is refused before any crypto.
        let mainnet_addr = Address::new(Prefix::Mainnet, Version::PubKey, &[0xA1; 32]).to_string();
        let v = submit(hex::encode(&proof_a), mainnet_addr).await;
        assert_eq!(v["ok"], false);
        assert!(
            v["error"].as_str().unwrap().contains("wrong network"),
            "{v}"
        );

        // The genuine submission verifies, stores, and flips the job to proved.
        let v = submit(hex::encode(&proof_a), addr_a.clone()).await;
        assert_eq!(v["ok"], true, "{v}");
        assert_eq!(v["state"], "proved");
        assert_eq!(v["prover_addr"], addr_a);
        // The stored input vector is the payout binding alone (no baked inputs on this job).
        assert_eq!(v["public_inputs_hex"].as_array().unwrap().len(), 1);

        // Second valid proof (another prover, addr B): the race is decided by the DB.
        let x_b = payout_binding_fr(&zk_market_payout_spk_from_address(&addr_b).unwrap());
        let proof_b = prove_payout(&pk, x_b);
        let v = submit(hex::encode(&proof_b), addr_b.clone()).await;
        assert_eq!(v["ok"], false);
        assert!(
            v["error"].as_str().unwrap().contains("already proved"),
            "the first valid proof won: {v}"
        );

        // The detail page now carries the proof material (public data) and the proved state.
        let v = get_job_handler(Extension(db.clone()), Path(job.to_string()))
            .await
            .0;
        assert_eq!(v["job"]["state"], "proved");
        assert_eq!(v["job"]["prover_addr"], addr_a);
        assert_eq!(v["job"]["proof"]["proof_hex"], hex::encode(&proof_a));

        // The spend-plan route: wrong prover refused; the bound prover reaches the prepare
        // machinery, which honestly refuses without a node route (mainnet-only selector) -
        // ok:false with the reason, plus the proof the wallet will need attached.
        let mut q = HashMap::new();
        q.insert("prover_addr".to_string(), addr_b.clone());
        let v = spend_plan_handler(Extension(db.clone()), Path(job.to_string()), Query(q))
            .await
            .0;
        assert_eq!(v["ok"], false);
        assert!(
            v["error"].as_str().unwrap().contains("different address"),
            "{v}"
        );
        let mut q = HashMap::new();
        q.insert("prover_addr".to_string(), addr_a.clone());
        let v = spend_plan_handler(Extension(db.clone()), Path(job.to_string()), Query(q))
            .await
            .0;
        assert_eq!(
            v["ok"], false,
            "no node in tests: the plan must refuse, not invent"
        );
        assert_eq!(
            v["proof_hex"],
            hex::encode(&proof_a),
            "the proof rides along"
        );

        // A spent escrow refuses further proofs.
        let job2 = "zkmcrypto0000002";
        seed_p2sh(&db, job2, "zk_market_escrow:720", Some("spent1")).await;
        seed_job(&db, job2, &vk_hex, "[]").await;
        let v = submit_proof_handler(
            Extension(db.clone()),
            Path(job2.to_string()),
            Json(SubmitProofRequest {
                proof_hex: hex::encode(&proof_a),
                public_inputs_hex: None,
                prover_payout_addr: addr_a.clone(),
            }),
        )
        .await
        .0;
        assert_eq!(v["ok"], false);
        assert!(
            v["error"].as_str().unwrap().contains("already spent"),
            "{v}"
        );

        // The prover directory counts the win.
        let v = provers_handler(Extension(db.clone()), Query(HashMap::new()))
            .await
            .0;
        assert_eq!(v["ok"], true);
        let provers = v["provers"].as_array().unwrap();
        assert_eq!(provers.len(), 1);
        assert_eq!(provers[0]["addr"], addr_a);
        assert_eq!(provers[0]["solved"], 1);
    }

    /// Job creation fail-closed paths, offline: no deploy record, wrong kind, spent escrow,
    /// body claims that contradict the deployed script, and the on-node gate refusing when no
    /// node route exists (the mainnet-only selector in tests). The happy path needs a live
    /// node and is the testnet-12 end-to-end run (rollout step 3).
    #[sqlx::test(migrations = false)]
    async fn create_job_fails_closed_offline(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let db = seed_pool(pool_opts, conn_opts).await;
        let create = |body: Value| {
            let db = db.clone();
            async move {
                let req: CreateJobRequest = serde_json::from_value(body).unwrap();
                create_job_handler(Extension(db), Json(req)).await.0
            }
        };
        // No deploy record.
        let v = create(json!({"network": "testnet-12", "deploy_tx_id": "zkmnodeploy00001"})).await;
        assert_eq!(v["ok"], false);
        assert!(
            v["error"]
                .as_str()
                .unwrap()
                .contains("no zk_market_escrow deploy record"),
            "{v}"
        );
        // Wrong kind.
        seed_p2sh(&db, "zkmwrongkind0001", "singlesig", None).await;
        let v = create(json!({"network": "testnet-12", "deploy_tx_id": "zkmwrongkind0001"})).await;
        assert_eq!(v["ok"], false);
        assert!(
            v["error"]
                .as_str()
                .unwrap()
                .contains("not a zk_market_escrow"),
            "{v}"
        );
        // Spent escrow.
        seed_p2sh(
            &db,
            "zkmspent00000001",
            "zk_market_escrow:720",
            Some("gone"),
        )
        .await;
        let v = create(json!({"network": "testnet-12", "deploy_tx_id": "zkmspent00000001"})).await;
        assert_eq!(v["ok"], false);
        assert!(
            v["error"].as_str().unwrap().contains("already spent"),
            "{v}"
        );
        // A REAL zk_market_escrow redeem in the record: body cross-checks run against the
        // script, and a contradicting claim is refused BEFORE the node gate. The vk is a
        // GENERATED 1-public-input VerifyingKey so the script (zero baked inputs + the payout
        // binding) passes the arity check and the flow reaches the later gates.
        use rand::SeedableRng;
        let mut rng = rand::rngs::StdRng::seed_from_u64(99);
        let (pk, vk) = ark_groth16::Groth16::<Bn254>::circuit_specific_setup(
            PayoutBindCircuit { x: None },
            &mut rng,
        )
        .expect("setup");
        let mut vk_bytes = Vec::new();
        vk.serialize_compressed(&mut vk_bytes).unwrap();
        let fee_to = [0x33u8; 32];
        let refund = [0x44u8; 32];
        let redeem = covenant_builder::redeem_zk_market_escrow(
            &vk_bytes,
            &[],
            &fee_to,
            10_000,
            720,
            &refund,
        )
        .unwrap();
        sqlx::query(
            "INSERT INTO p2sh_covenants (tx_id, network, p2sh_address, redeem_script_hex, \
             redeem_kind, amount_sompi, outpoint_index, owner_addr, spent_tx_id, created_at) \
             VALUES ('zkmreal000000001', 'testnet-12', 'kaspatest:qzkmreal', $1, \
             'zk_market_escrow:720', 1000000000, 0, 'kaspatest:qzkmowner', NULL, \
             extract(epoch from now())::bigint)",
        )
        .bind(hex::encode(&redeem))
        .execute(&db)
        .await
        .unwrap();
        let v = create(json!({
            "network": "testnet-12",
            "deploy_tx_id": "zkmreal000000001",
            "deadline_daa": 999
        }))
        .await;
        assert_eq!(v["ok"], false);
        assert!(
            v["error"]
                .as_str()
                .unwrap()
                .contains("does not match the deployed refund deadline"),
            "{v}"
        );
        let v = create(json!({
            "network": "testnet-12",
            "deploy_tx_id": "zkmreal000000001",
            "public_inputs_hex": [hex::encode([0x02u8; 32])]
        }))
        .await;
        assert_eq!(v["ok"], false);
        assert!(
            v["error"]
                .as_str()
                .unwrap()
                .contains("does not match the inputs baked"),
            "{v}"
        );
        // All claims consistent: the ON-NODE gate is next, and with no node route configured
        // in tests (the mainnet-only wRPC selector refuses testnet-12) creation REFUSES.
        // Fail-closed is the contract: a job row must never exist without a node-verified
        // escrow (AGENTS.md rule 7: cannot-verify is not a pass).
        let v = create(json!({"network": "testnet-12", "deploy_tx_id": "zkmreal000000001"})).await;
        assert_eq!(v["ok"], false);
        assert!(
            v["error"]
                .as_str()
                .unwrap()
                .contains("could not verify the escrow on-node"),
            "{v}"
        );
        // And no row leaked from any refused attempt.
        let n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM zkmarket_jobs")
            .fetch_one(&db)
            .await
            .unwrap();
        assert_eq!(n, 0, "a refused create must write nothing");
    }
}
