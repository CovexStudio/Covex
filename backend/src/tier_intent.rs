//! Pay for placement from ANY Kaspa wallet, for ANY address.
//!
//! A buyer names the address the placement is for (the beneficiary) and a tier. Covex issues a
//! PERMANENT payment tag for that pair: the tier price plus a unique sompi tag (1 to 9,999,999
//! sompi, so under 0.1 KAS extra). The same request always returns the same amount. Whenever a
//! treasury output of exactly that amount arrives, today or a year from now, it credits the
//! beneficiary instead of the sender, once per transaction, after the usual confirmations.
//!
//! PAYMENT NOTE, the main path. Covex Wallet pays the PLAIN price and writes
//! `covex:tier:v1:<TIER>:<address>` into the transaction payload (native transactions may carry
//! payload bytes since Crescendo, KIP-14; Toccata keeps that for version 0 and 1). A treasury
//! payment whose payload parses, names a valid mainnet address that is not the treasury, and
//! names exactly the tier its amount buys, credits that address. Anything else in the payload
//! is ignored and the amount tag and sender rules below apply as before.
//!
//! Guards that stay:
//! * The plain price is never a tag amount (the tag is never zero), so an untagged payment is
//!   credited to its sender exactly as before and can never be redirected.
//! * Every amount belongs to exactly one tag, forever (unique index), so a payment maps to one
//!   beneficiary only.
//! * Each transaction is recorded once (primary key on tx_id) and credited once (the verifier's
//!   own idempotence on the payments row).
//! * A payment confirmed in a block older than the tag itself is never claimed by it.
//! * It signs nothing and moves no funds; it only decides WHICH address a verified payment credits.

use std::sync::OnceLock;
use std::time::{SystemTime, UNIX_EPOCH};

use axum::extract::Path;
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Extension, Json, Router};
use kaspa_rpc_core::api::rpc::RpcApi;
use kaspa_wrpc_client::KaspaRpcClient;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::db::Db;

/// Tags run 1..=TAG_MAX sompi, so the most a tag adds to the price is 0.09999999 KAS.
pub const TAG_MAX: u64 = 9_999_999;
/// A payment may sit in a block whose DAA score is a little behind the virtual score the tag
/// was stamped with. One minute of slack.
pub const DAA_SLACK: u64 = 600;
/// Ceiling on tags per tier and price, keeping most of the tag space free so random picks stay
/// cheap and a flood of requests cannot use it up.
pub const MAX_TAGS_PER_PRICE: i64 = 2_000_000;

const DDL: &str = "CREATE TABLE IF NOT EXISTS app.tier_tags (
    intent_id text PRIMARY KEY,
    beneficiary text NOT NULL,
    network text NOT NULL,
    tier text NOT NULL,
    base_sompi bigint NOT NULL,
    amount_sompi bigint NOT NULL,
    created_at bigint NOT NULL,
    created_daa bigint NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS tier_tags_amount ON app.tier_tags (network, amount_sompi);
CREATE UNIQUE INDEX IF NOT EXISTS tier_tags_owner ON app.tier_tags (beneficiary, network, tier, base_sompi);
CREATE TABLE IF NOT EXISTS app.tier_tag_payments (
    tx_id text PRIMARY KEY,
    intent_id text NOT NULL,
    payer text NOT NULL,
    amount_sompi bigint NOT NULL,
    block_daa bigint NOT NULL,
    confirmations bigint NOT NULL DEFAULT 0,
    status text NOT NULL DEFAULT 'seen',
    seen_at bigint NOT NULL,
    paid_at bigint
);
CREATE INDEX IF NOT EXISTS tier_tag_payments_intent ON app.tier_tag_payments (intent_id, seen_at);
CREATE TABLE IF NOT EXISTS app.tier_note_payments (
    tx_id text PRIMARY KEY,
    beneficiary text NOT NULL,
    network text NOT NULL,
    tier text NOT NULL,
    payer text NOT NULL,
    amount_sompi bigint NOT NULL,
    block_daa bigint NOT NULL,
    confirmations bigint NOT NULL DEFAULT 0,
    status text NOT NULL DEFAULT 'seen',
    seen_at bigint NOT NULL,
    paid_at bigint
);";

static READY: tokio::sync::OnceCell<()> = tokio::sync::OnceCell::const_new();

pub async fn ensure(db: &Db) -> Result<(), String> {
    READY
        .get_or_try_init(|| async {
            sqlx::raw_sql(DDL).execute(db).await.map(|_| ()).map_err(|e| e.to_string())
        })
        .await
        .map(|_| ())
}

/// (treasury, network) the running backend serves. Set once by main before the router starts.
static CONTEXT: OnceLock<(String, String)> = OnceLock::new();

pub fn set_context(treasury: &str, network: &str) {
    let _ = CONTEXT.set((treasury.to_string(), network.to_string()));
}

pub fn context() -> (String, String) {
    CONTEXT.get().cloned().unwrap_or_else(|| {
        (crate::dev_wallets::TREASURY_ADDRESS_MAINNET.to_string(), "mainnet".to_string())
    })
}

fn now_unix() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

/// Sompi to a KAS string with no trailing zeros: 5001234567 -> "50.01234567".
pub fn sompi_to_kas(sompi: u64) -> String {
    let whole = sompi / 100_000_000;
    let frac = sompi % 100_000_000;
    if frac == 0 {
        return whole.to_string();
    }
    let f = format!("{frac:08}");
    format!("{whole}.{}", f.trim_end_matches('0'))
}

/// Validate a beneficiary for this treasury. Returns the canonical lowercase address.
pub fn validate_beneficiary(raw: &str, treasury: &str) -> Result<String, String> {
    let a = raw.trim().to_ascii_lowercase();
    if a.is_empty() {
        return Err("Type the Kaspa address the placement is for.".into());
    }
    let want_prefix = treasury.split(':').next().unwrap_or("kaspa");
    let Some((prefix, _)) = a.split_once(':') else {
        return Err(format!("The address must start with {want_prefix}:"));
    };
    if prefix != want_prefix {
        return Err(format!(
            "That is a {prefix}: address. Placement is sold on {want_prefix}: addresses only."
        ));
    }
    kaspa_addresses::Address::try_from(a.as_str())
        .map_err(|_| "That is not a valid Kaspa address. Check it and try again.".to_string())?;
    if a == treasury.trim().to_ascii_lowercase() {
        return Err("The treasury cannot buy placement for itself.".into());
    }
    Ok(a)
}

/// The tier's current sompi price from the same catalogue /tiers serves.
pub fn tier_price_sompi(tier: &str) -> Option<u64> {
    price_from_payload(&crate::covenant_types::tiers_payload(), tier)
}

pub fn price_from_payload(payload: &Value, tier: &str) -> Option<u64> {
    let want = tier.trim().to_ascii_uppercase();
    payload["tiers"].as_array()?.iter().find_map(|t| {
        if t["name"].as_str()? != want || !t["unavailable_reason"].is_null() {
            return None;
        }
        t["price_sompi"].as_u64().filter(|p| *p > 0)
    })
}

fn random_tag() -> u64 {
    use rand::Rng;
    rand::thread_rng().gen_range(1..=TAG_MAX)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Intent {
    pub intent_id: String,
    pub beneficiary: String,
    pub network: String,
    pub tier: String,
    pub base_sompi: i64,
    pub amount_sompi: i64,
    pub created_at: i64,
    pub created_daa: i64,
}

type Row = (String, String, String, String, i64, i64, i64, i64);
const COLS: &str = "intent_id, beneficiary, network, tier, base_sompi, amount_sompi, created_at, created_daa";

fn from_row(r: Row) -> Intent {
    Intent {
        intent_id: r.0,
        beneficiary: r.1,
        network: r.2,
        tier: r.3,
        base_sompi: r.4,
        amount_sompi: r.5,
        created_at: r.6,
        created_daa: r.7,
    }
}

/// The latest payment of a tag seen at or after `since`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TagPayment {
    pub tx_id: String,
    pub payer: String,
    pub confirmations: i64,
    pub status: String,
    pub seen_at: i64,
}

/// Get the permanent tag for (beneficiary, tier, price), creating it the first time.
pub async fn create_intent(
    db: &Db,
    beneficiary: &str,
    tier: &str,
    base_sompi: u64,
    virtual_daa: u64,
    now: i64,
) -> Result<Intent, (StatusCode, String)> {
    let (_, network) = context();
    let internal = |e: String| {
        tracing::error!("tier tags: {e}");
        (StatusCode::SERVICE_UNAVAILABLE, "Payment amounts are unavailable right now. Try again in a minute.".to_string())
    };
    ensure(db).await.map_err(internal)?;
    let tier = tier.trim().to_ascii_uppercase();
    let find = || async {
        sqlx::query_as::<_, Row>(&format!(
            "SELECT {COLS} FROM app.tier_tags WHERE beneficiary = $1 AND network = $2 AND tier = $3 AND base_sompi = $4"
        ))
        .bind(beneficiary)
        .bind(&network)
        .bind(&tier)
        .bind(base_sompi as i64)
        .fetch_optional(db)
        .await
    };
    if let Some(r) = find().await.map_err(|e| internal(e.to_string()))? {
        return Ok(from_row(r));
    }
    let (used,): (i64,) = sqlx::query_as("SELECT count(*) FROM app.tier_tags WHERE network = $1 AND base_sompi = $2")
        .bind(&network)
        .bind(base_sompi as i64)
        .fetch_one(db)
        .await
        .map_err(|e| internal(e.to_string()))?;
    if used >= MAX_TAGS_PER_PRICE {
        return Err((StatusCode::SERVICE_UNAVAILABLE, "No new payment amounts can be issued for this tier right now.".into()));
    }
    for _ in 0..32 {
        let amount = base_sompi + random_tag();
        let id = uuid::Uuid::new_v4().simple().to_string();
        sqlx::query(
            "INSERT INTO app.tier_tags (intent_id, beneficiary, network, tier, base_sompi, amount_sompi, created_at, created_daa) \
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING",
        )
        .bind(&id)
        .bind(beneficiary)
        .bind(&network)
        .bind(&tier)
        .bind(base_sompi as i64)
        .bind(amount as i64)
        .bind(now)
        .bind(virtual_daa as i64)
        .execute(db)
        .await
        .map_err(|e| internal(e.to_string()))?;
        // Whoever won is THE tag.
        if let Some(r) = find().await.map_err(|e| internal(e.to_string()))? {
            return Ok(from_row(r));
        }
    }
    Err((StatusCode::SERVICE_UNAVAILABLE, "Could not reserve a unique amount right now. Try again in a minute.".into()))
}

pub async fn get_intent(db: &Db, id: &str) -> Result<Option<Intent>, String> {
    ensure(db).await?;
    let r: Option<Row> = sqlx::query_as(&format!("SELECT {COLS} FROM app.tier_tags WHERE intent_id = $1"))
        .bind(id)
        .fetch_optional(db)
        .await
        .map_err(|e| e.to_string())?;
    Ok(r.map(from_row))
}

pub async fn latest_payment(db: &Db, id: &str, since: i64) -> Result<(Option<TagPayment>, i64), String> {
    ensure(db).await?;
    let r: Option<(String, String, i64, String, i64)> = sqlx::query_as(
        "SELECT tx_id, payer, confirmations, status, seen_at FROM app.tier_tag_payments \
         WHERE intent_id = $1 AND seen_at >= $2 ORDER BY seen_at DESC LIMIT 1",
    )
    .bind(id)
    .bind(since)
    .fetch_optional(db)
    .await
    .map_err(|e| e.to_string())?;
    let (paid,): (i64,) = sqlx::query_as("SELECT count(*) FROM app.tier_tag_payments WHERE intent_id = $1 AND status = 'paid'")
        .bind(id)
        .fetch_one(db)
        .await
        .map_err(|e| e.to_string())?;
    Ok((
        r.map(|(tx_id, payer, confirmations, status, seen_at)| TagPayment { tx_id, payer, confirmations, status, seen_at }),
        paid,
    ))
}

/// A block at `block_daa` is not older than the tag (with slack). There is no upper bound:
/// a tag never expires.
pub fn not_before_tag(created_daa: i64, block_daa: u64) -> bool {
    block_daa as i64 + DAA_SLACK as i64 >= created_daa
}

/// A verified payment tag match carrying the exact tier recorded on the order.
/// Honoring `tag.tier` prevents a price change (such as old 100 KAS PRO vs new 100 KAS Builder)
/// from crediting a late payment to the wrong tier.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MatchedTag {
    pub intent_id: String,
    pub beneficiary: String,
    pub tier: String,
    pub base_sompi: u64,
}

/// Read-only lookup of a permanent amount tag by `(network, amount_sompi)` without recording a payment.
/// Used by the verifier before payer attribution so legacy orders (e.g. old 50 KAS BUILDER or
/// old 100 KAS PRO tags) are recognized by their recorded order tier even after prices change.
pub async fn lookup_tag_order(
    db: &Db,
    network: &str,
    amount_sompi: u64,
    block_daa: u64,
) -> Option<MatchedTag> {
    if ensure(db).await.is_err() {
        return None;
    }
    let r: Option<Row> = sqlx::query_as(&format!(
        "SELECT {COLS} FROM app.tier_tags WHERE network = $1 AND amount_sompi = $2"
    ))
    .bind(network)
    .bind(amount_sompi as i64)
    .fetch_optional(db)
    .await
    .ok()?;
    let tag = from_row(r?);
    if !matches!(tag.tier.as_str(), "BUILDER" | "PRO" | "MAX")
        || !not_before_tag(tag.created_daa, block_daa)
    {
        return None;
    }
    Some(MatchedTag {
        intent_id: tag.intent_id,
        beneficiary: tag.beneficiary,
        tier: tag.tier,
        base_sompi: tag.base_sompi.max(0) as u64,
    })
}

/// Match and record a payment against its permanent `app.tier_tags` order, returning the
/// order's recorded `tier` and `beneficiary`. Idempotent on `tx_id`.
#[allow(clippy::too_many_arguments)]
pub async fn match_tag_order(
    db: &Db,
    network: &str,
    tx_id: &str,
    amount_sompi: u64,
    block_daa: u64,
    payer: &str,
    confirmations: u64,
) -> Option<MatchedTag> {
    if ensure(db).await.is_err() {
        return None;
    }
    let known: Option<(String, String, String, i64)> = sqlx::query_as(
        "UPDATE app.tier_tag_payments p SET confirmations = GREATEST(p.confirmations, $2)          FROM app.tier_tags t WHERE p.tx_id = $1 AND t.intent_id = p.intent_id          RETURNING t.intent_id, t.beneficiary, t.tier, t.base_sompi",
    )
    .bind(tx_id)
    .bind(confirmations as i64)
    .fetch_optional(db)
    .await
    .ok()
    .flatten();
    if let Some((intent_id, beneficiary, tier, base_sompi)) = known {
        return Some(MatchedTag {
            intent_id,
            beneficiary,
            tier,
            base_sompi: base_sompi.max(0) as u64,
        });
    }
    let tag = lookup_tag_order(db, network, amount_sompi, block_daa).await?;
    let res = sqlx::query(
        "INSERT INTO app.tier_tag_payments (tx_id, intent_id, payer, amount_sompi, block_daa, confirmations, seen_at)          VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (tx_id) DO NOTHING",
    )
    .bind(tx_id)
    .bind(&tag.intent_id)
    .bind(payer)
    .bind(amount_sompi as i64)
    .bind(block_daa as i64)
    .bind(confirmations as i64)
    .bind(now_unix())
    .execute(db)
    .await
    .ok()?;
    if res.rows_affected() == 1 {
        tracing::info!(
            "Tier tag {} matched payment {}: crediting {} for recorded order tier {}",
            &tag.intent_id[..8.min(tag.intent_id.len())],
            &tx_id[..16.min(tx_id.len())],
            &tag.beneficiary[..24.min(tag.beneficiary.len())],
            tag.tier
        );
    }
    Some(tag)
}

/// THE ATTRIBUTION STEP the verifier runs for every tier sized treasury output.
///
/// `Some(beneficiary)` when this output pays a tag (recorded before, or recorded now), `None`
/// when it matches no tag and must be credited to its sender as before.
#[allow(clippy::too_many_arguments)]
pub async fn beneficiary_for(
    db: &Db,
    network: &str,
    tx_id: &str,
    amount_sompi: u64,
    block_daa: u64,
    credit_tier: &str,
    payer: &str,
    confirmations: u64,
) -> Option<String> {
    if ensure(db).await.is_err() {
        return None;
    }
    let known: Option<(String,)> = sqlx::query_as(
        "UPDATE app.tier_tag_payments p SET confirmations = GREATEST(p.confirmations, $2) \
         FROM app.tier_tags t WHERE p.tx_id = $1 AND t.intent_id = p.intent_id RETURNING t.beneficiary",
    )
    .bind(tx_id)
    .bind(confirmations as i64)
    .fetch_optional(db)
    .await
    .ok()
    .flatten();
    if let Some((b,)) = known {
        return Some(b);
    }
    let r: Option<Row> = sqlx::query_as(&format!(
        "SELECT {COLS} FROM app.tier_tags WHERE network = $1 AND amount_sompi = $2"
    ))
    .bind(network)
    .bind(amount_sompi as i64)
    .fetch_optional(db)
    .await
    .ok()?;
    let tag = from_row(r?);
    if tag.tier != credit_tier || !not_before_tag(tag.created_daa, block_daa) {
        return None;
    }
    let res = sqlx::query(
        "INSERT INTO app.tier_tag_payments (tx_id, intent_id, payer, amount_sompi, block_daa, confirmations, seen_at) \
         VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (tx_id) DO NOTHING",
    )
    .bind(tx_id)
    .bind(&tag.intent_id)
    .bind(payer)
    .bind(amount_sompi as i64)
    .bind(block_daa as i64)
    .bind(confirmations as i64)
    .bind(now_unix())
    .execute(db)
    .await
    .ok()?;
    if res.rows_affected() == 1 {
        tracing::info!(
            "Tier tag {} matched payment {}: crediting {} instead of the sender",
            &tag.intent_id[..8.min(tag.intent_id.len())],
            &tx_id[..16.min(tx_id.len())],
            &tag.beneficiary[..24.min(tag.beneficiary.len())]
        );
    }
    Some(tag.beneficiary)
}

/// The note prefix Covex Wallet writes. Versioned so a later format can never be misread.
pub const NOTE_PREFIX: &str = "covex:tier:v1:";
/// A note longer than this is not ours (ours is about 90 bytes); it is ignored unread.
pub const NOTE_MAX_BYTES: usize = 200;

fn hex_to_bytes(hex: &str) -> Option<Vec<u8>> {
    if hex.len() % 2 != 0 || hex.len() > NOTE_MAX_BYTES * 2 || !hex.is_ascii() {
        return None;
    }
    (0..hex.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).ok())
        .collect()
}

/// Parse a payment note from a transaction payload (hex). `Some((TIER, beneficiary))` only for
/// `covex:tier:v1:<BUILDER|PRO|MAX>:<valid mainnet address that is not the treasury>`, exactly,
/// with nothing before or after. Everything else is `None`.
pub fn parse_tier_note(payload_hex: &str, treasury: &str) -> Option<(String, String)> {
    let bytes = hex_to_bytes(payload_hex.trim())?;
    let text = std::str::from_utf8(&bytes).ok()?;
    let rest = text.strip_prefix(NOTE_PREFIX)?;
    let (tier, addr) = rest.split_once(':')?;
    let tier = tier.to_ascii_uppercase();
    if !matches!(tier.as_str(), "BUILDER" | "PRO" | "MAX") {
        return None;
    }
    if addr.chars().any(|c| c.is_whitespace()) {
        return None;
    }
    let beneficiary = validate_beneficiary(addr, treasury).ok()?;
    Some((tier, beneficiary))
}

/// THE NOTE STEP the verifier runs before the tag step. `Some(beneficiary)` when this output's
/// transaction carries a valid note for exactly `credit_tier`; recorded once per transaction.
#[allow(clippy::too_many_arguments)]
pub async fn beneficiary_from_note(
    db: &Db,
    network: &str,
    tx_id: &str,
    payload_hex: &str,
    amount_sompi: u64,
    block_daa: u64,
    credit_tier: &str,
    payer: &str,
    confirmations: u64,
) -> Option<String> {
    let (treasury, _) = context();
    let (tier, beneficiary) = parse_tier_note(payload_hex, &treasury)?;
    if tier != credit_tier {
        return None;
    }
    if ensure(db).await.is_err() {
        return None;
    }
    let res = sqlx::query(
        "INSERT INTO app.tier_note_payments (tx_id, beneficiary, network, tier, payer, amount_sompi, block_daa, confirmations, seen_at) \
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) \
         ON CONFLICT (tx_id) DO UPDATE SET confirmations = GREATEST(app.tier_note_payments.confirmations, EXCLUDED.confirmations)",
    )
    .bind(tx_id)
    .bind(&beneficiary)
    .bind(network)
    .bind(&tier)
    .bind(payer)
    .bind(amount_sompi as i64)
    .bind(block_daa as i64)
    .bind(confirmations as i64)
    .bind(now_unix())
    .execute(db)
    .await
    .ok()?;
    if res.rows_affected() == 1 {
        tracing::debug!("Tier note on {} names {}", &tx_id[..16.min(tx_id.len())], &beneficiary[..24.min(beneficiary.len())]);
    }
    // The first record of a transaction is the one that counts, even if a later read differed.
    let (b,): (String,) = sqlx::query_as("SELECT beneficiary FROM app.tier_note_payments WHERE tx_id = $1")
        .bind(tx_id)
        .fetch_one(db)
        .await
        .ok()?;
    Some(b)
}

/// Status of one treasury payment by transaction id, for the sheet after a Covex Wallet send.
pub async fn payment_status(db: &Db, tx_id: &str) -> Result<Value, String> {
    ensure(db).await?;
    let required = crate::payment_verifier::MIN_CONFIRMATIONS as i64;
    let note: Option<(String, String, i64, String)> = sqlx::query_as(
        "SELECT beneficiary, tier, confirmations, status FROM app.tier_note_payments WHERE tx_id = $1",
    )
    .bind(tx_id)
    .fetch_optional(db)
    .await
    .map_err(|e| e.to_string())?;
    let tag: Option<(String, String, i64, String)> = if note.is_none() {
        sqlx::query_as(
            "SELECT t.beneficiary, t.tier, p.confirmations, p.status FROM app.tier_tag_payments p \
             JOIN app.tier_tags t ON t.intent_id = p.intent_id WHERE p.tx_id = $1",
        )
        .bind(tx_id)
        .fetch_optional(db)
        .await
        .map_err(|e| e.to_string())?
    } else {
        None
    };
    let via = if note.is_some() { "note" } else if tag.is_some() { "tag" } else { "" };
    Ok(match note.or(tag) {
        Some((beneficiary, tier, confs, status)) => json!({
            "ok": true, "tx_id": tx_id, "via": via, "beneficiary": beneficiary, "tier": tier,
            "status": if status == "paid" { "confirmed" } else { "seen" },
            "confirmations": confs.min(required), "required_confirmations": required,
        }),
        None => json!({
            "ok": true, "tx_id": tx_id, "status": "waiting", "confirmations": 0,
            "required_confirmations": required,
        }),
    })
}

/// The payment recorded for a tag or a note was credited.
pub async fn mark_paid(db: &Db, tx_id: &str, confirmations: u64) {
    let _ = sqlx::query(
        "UPDATE app.tier_tag_payments SET status = 'paid', paid_at = $2, confirmations = GREATEST(confirmations, $3) \
         WHERE tx_id = $1 AND status <> 'paid'",
    )
    .bind(tx_id)
    .bind(now_unix())
    .bind(confirmations as i64)
    .execute(db)
    .await;
    let _ = sqlx::query(
        "UPDATE app.tier_note_payments SET status = 'paid', paid_at = $2, confirmations = GREATEST(confirmations, $3) \
         WHERE tx_id = $1 AND status <> 'paid'",
    )
    .bind(tx_id)
    .bind(now_unix())
    .bind(confirmations as i64)
    .execute(db)
    .await;
}

/// The public face of a tag: what to send, where, and what the latest payment did.
pub fn intent_json(i: &Intent, last: Option<&TagPayment>, paid_count: i64, treasury: &str) -> Value {
    let amount_kas = sompi_to_kas(i.amount_sompi as u64);
    let required = crate::payment_verifier::MIN_CONFIRMATIONS;
    let status = match last.map(|p| p.status.as_str()) {
        Some("paid") => "confirmed",
        Some(_) => "seen",
        None => "waiting",
    };
    json!({
        "ok": true,
        "intent_id": i.intent_id,
        "beneficiary": i.beneficiary,
        "network": i.network,
        "tier": i.tier,
        "price_sompi": i.base_sompi,
        "price_kas": sompi_to_kas(i.base_sompi as u64),
        "amount_sompi": i.amount_sompi,
        "amount_kas": amount_kas,
        "treasury_address": treasury,
        "payment_uri": format!("{treasury}?amount={amount_kas}"),
        "permanent": true,
        "created_at": i.created_at,
        "status": status,
        "tx_id": last.map(|p| p.tx_id.clone()),
        "payer": last.map(|p| p.payer.clone()),
        "seen_at": last.map(|p| p.seen_at),
        "confirmations": last.map(|p| p.confirmations.min(required as i64)).unwrap_or(0),
        "required_confirmations": required,
        "paid_count": paid_count,
        "as_of": now_unix(),
        "how": "Send exactly amount_kas to treasury_address from any Kaspa wallet, at any time. \
                This amount never expires and always credits beneficiary after the required confirmations. \
                Or send price_kas with the transaction payload set to payment_note (UTF-8).",
        "payment_note": format!("{NOTE_PREFIX}{}:{}", i.tier, i.beneficiary),
    })
}

#[derive(Deserialize)]
struct CreateReq {
    beneficiary: Option<String>,
    address: Option<String>,
    tier: Option<String>,
    network: Option<String>,
}

type Reply = (StatusCode, Json<Value>);
fn fail(code: StatusCode, msg: impl Into<String>) -> Reply {
    (code, Json(json!({"ok": false, "error": msg.into()})))
}

async fn create_handler(
    Extension(db): Extension<Db>,
    Extension(client): Extension<std::sync::Arc<KaspaRpcClient>>,
    Json(req): Json<CreateReq>,
) -> Reply {
    let (treasury, network) = context();
    if let Some(n) = req.network.as_deref().filter(|n| !n.trim().is_empty()) {
        if n.trim() != network {
            return fail(StatusCode::BAD_REQUEST, format!("Placement is sold on {network} only."));
        }
    }
    let raw = req.beneficiary.or(req.address).unwrap_or_default();
    let beneficiary = match validate_beneficiary(&raw, &treasury) {
        Ok(b) => b,
        Err(e) => return fail(StatusCode::BAD_REQUEST, e),
    };
    let tier = req.tier.unwrap_or_default().trim().to_ascii_uppercase();
    let Some(base) = tier_price_sompi(&tier) else {
        return fail(StatusCode::BAD_REQUEST, "Pick a paid tier that is on sale: BUILDER, PRO or MAX.");
    };
    let daa = match tokio::time::timeout(std::time::Duration::from_secs(8), client.get_block_dag_info()).await {
        Ok(Ok(d)) => d.virtual_daa_score,
        _ => return fail(StatusCode::SERVICE_UNAVAILABLE, "The Kaspa node is not answering. Try again in a minute."),
    };
    let now = now_unix();
    let i = match create_intent(&db, &beneficiary, &tier, base, daa, now).await {
        Ok(i) => i,
        Err((code, msg)) => return fail(code, msg),
    };
    // A new request only reports payments from now on, so a renewal starts at waiting.
    match latest_payment(&db, &i.intent_id, now).await {
        Ok((last, paid)) => (StatusCode::OK, Json(intent_json(&i, last.as_ref(), paid, &treasury))),
        Err(_) => (StatusCode::OK, Json(intent_json(&i, None, 0, &treasury))),
    }
}

async fn get_handler(
    Extension(db): Extension<Db>,
    Path(id): Path<String>,
    axum::extract::Query(q): axum::extract::Query<std::collections::HashMap<String, String>>,
) -> Reply {
    let (treasury, _) = context();
    if id.len() > 64 || !id.chars().all(|c| c.is_ascii_alphanumeric()) {
        return fail(StatusCode::BAD_REQUEST, "Unknown payment.");
    }
    let since = q.get("since").and_then(|s| s.parse::<i64>().ok()).unwrap_or(0);
    match get_intent(&db, &id).await {
        Ok(Some(i)) => match latest_payment(&db, &id, since).await {
            Ok((last, paid)) => (StatusCode::OK, Json(intent_json(&i, last.as_ref(), paid, &treasury))),
            Err(e) => {
                tracing::error!("tier tags read: {e}");
                fail(StatusCode::SERVICE_UNAVAILABLE, "Payment status is unavailable right now.")
            }
        },
        Ok(None) => fail(StatusCode::NOT_FOUND, "Unknown payment."),
        Err(e) => {
            tracing::error!("tier tags read: {e}");
            fail(StatusCode::SERVICE_UNAVAILABLE, "Payment status is unavailable right now.")
        }
    }
}

async fn payment_handler(Extension(db): Extension<Db>, Path(tx_id): Path<String>) -> Reply {
    let tx_id = tx_id.trim().to_ascii_lowercase();
    if tx_id.len() != 64 || !tx_id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return fail(StatusCode::BAD_REQUEST, "That is not a transaction id.");
    }
    match payment_status(&db, &tx_id).await {
        Ok(v) => (StatusCode::OK, Json(v)),
        Err(e) => {
            tracing::error!("tier payment read: {e}");
            fail(StatusCode::SERVICE_UNAVAILABLE, "Payment status is unavailable right now.")
        }
    }
}

pub fn routes() -> Router {
    Router::new()
        .route("/tier-intents", post(create_handler))
        .route("/tier-intents/:id", get(get_handler))
        .route("/tier-payments/:tx_id", get(payment_handler))
}

#[cfg(test)]
mod tests {
    use super::*;

    const T: &str = "kaspa:pz5s23pwq579m8g5u74kfpata42da6du6qpkks0ueg407nqa4a0ryr8myctq7";
    fn good() -> String {
        kaspa_addresses::Address::new(kaspa_addresses::Prefix::Mainnet, kaspa_addresses::Version::PubKey, &[7u8; 32]).to_string()
    }

    fn hex(s: &str) -> String {
        s.bytes().map(|b| format!("{b:02x}")).collect()
    }

    #[test]
    fn a_payment_note_parses_only_in_its_exact_form() {
        let b = good();
        assert_eq!(parse_tier_note(&hex(&format!("covex:tier:v1:BUILDER:{b}")), T), Some(("BUILDER".into(), b.clone())));
        assert_eq!(parse_tier_note(&hex(&format!("covex:tier:v1:pro:{}", b.to_uppercase())), T), Some(("PRO".into(), b.clone())));
        assert_eq!(parse_tier_note(&hex(&format!("covex:tier:v1:MAX:{b}")).to_uppercase(), T).map(|x| x.0), Some("MAX".into()));
        for bad in [
            format!("covex:tier:v2:BUILDER:{b}"),
            format!("covex:tier:v1:EXPLORER:{b}"),
            format!("covex:tier:v1:BUILDER: {b}"),
            format!("covex:tier:v1:BUILDER:{b} "),
            format!(" covex:tier:v1:BUILDER:{b}"),
            format!("covex:tier:v1:BUILDER:{b}x"),
            format!("covex:tier:v1:BUILDER:{T}"),
            format!("covex:tier:v1:BUILDER:kaspatest:{}", b.trim_start_matches("kaspa:")),
            "covex:tier:v1:BUILDER:".to_string(),
            "covex-p2sh-spend".to_string(),
        ] {
            assert_eq!(parse_tier_note(&hex(&bad), T), None, "{bad}");
        }
        assert_eq!(parse_tier_note("zz", T), None);
        assert_eq!(parse_tier_note("abc", T), None);
        assert_eq!(parse_tier_note("é1", T), None);
        assert_eq!(parse_tier_note(&"61".repeat(NOTE_MAX_BYTES + 1), T), None, "oversized");
        assert_eq!(parse_tier_note(&format!("{}ff", hex("covex:tier:v1:PRO:")), T), None, "not UTF-8");
    }

    #[test]
    fn kas_strings_are_exact() {
        assert_eq!(sompi_to_kas(5_000_000_000), "50");
        assert_eq!(sompi_to_kas(5_001_234_567), "50.01234567");
        assert_eq!(sompi_to_kas(5_000_000_001), "50.00000001");
    }

    #[test]
    fn the_tag_is_never_zero_and_never_reaches_another_tier() {
        assert!(TAG_MAX < 10_000_000, "tag stays under 0.1 KAS");
        for _ in 0..5000 {
            let t = random_tag();
            assert!((1..=TAG_MAX).contains(&t), "a zero tag would be the plain price");
        }
    }

    #[test]
    fn beneficiary_validation() {
        let good = good();
        assert!(validate_beneficiary(&good, T).is_ok());
        assert_eq!(validate_beneficiary(&format!("  {}  ", good.to_uppercase()), T).unwrap(), good);
        assert!(validate_beneficiary("", T).is_err());
        let body = good.trim_start_matches("kaspa:").to_string();
        assert!(validate_beneficiary(&body, T).is_err());
        assert!(validate_beneficiary(&format!("kaspatest:{body}"), T).is_err());
        let last = body.chars().last().unwrap();
        let bad = format!("kaspa:{}{}", &body[..body.len() - 1], if last == 'q' { 'p' } else { 'q' });
        assert!(validate_beneficiary(&bad, T).is_err());
        assert!(validate_beneficiary(T, T).unwrap_err().contains("treasury"));
    }

    #[test]
    fn a_tag_never_expires_but_never_claims_an_older_block() {
        assert!(not_before_tag(1_000_000, 1_000_000));
        assert!(not_before_tag(1_000_000, 999_400));
        assert!(!not_before_tag(1_000_000, 999_399));
        assert!(not_before_tag(1_000_000, u32::MAX as u64 * 4), "no upper bound");
    }

    #[test]
    fn price_comes_from_the_catalogue_and_only_for_paid_tiers_on_sale() {
        let p = json!({"tiers":[
            {"name":"EXPLORER","price_sompi":0,"unavailable_reason":null},
            {"name":"BUILDER","price_sompi":5_000_000_000u64,"unavailable_reason":null},
            {"name":"PRO","price_sompi":10_000_000_000u64,"unavailable_reason":"no rate"}]});
        assert_eq!(price_from_payload(&p, "builder"), Some(5_000_000_000));
        assert_eq!(price_from_payload(&p, "EXPLORER"), None);
        assert_eq!(price_from_payload(&p, "PRO"), None);
        assert_eq!(price_from_payload(&p, "MAX"), None);
    }

    #[test]
    fn the_json_has_no_expiry_and_tells_an_agent_what_to_send() {
        let i = Intent { intent_id: "abc".into(), beneficiary: good(), network: "mainnet".into(), tier: "BUILDER".into(),
            base_sompi: 5_000_000_000, amount_sompi: 5_001_234_567, created_at: 100, created_daa: 1 };
        let v = intent_json(&i, None, 0, T);
        assert_eq!(v["amount_kas"], "50.01234567");
        assert_eq!(v["payment_uri"], format!("{T}?amount=50.01234567"));
        assert_eq!(v["status"], "waiting");
        assert_eq!(v["permanent"], true);
        assert!(v.get("expires_at").is_none() && v.get("expires_daa").is_none());
        assert_eq!(v["payment_note"], format!("covex:tier:v1:BUILDER:{}", good()));
        assert!(v["as_of"].as_i64().unwrap() > 0);
        let p = TagPayment { tx_id: "t".into(), payer: "p".into(), confirmations: 40, status: "paid".into(), seen_at: 5 };
        let v = intent_json(&i, Some(&p), 1, T);
        assert_eq!((v["status"].as_str(), v["confirmations"].as_i64()), (Some("confirmed"), Some(6)));
    }
}

#[cfg(test)]
mod intent_db_tests {
    use super::*;
    use crate::db::PaidTierStatus;
    use crate::payment_verifier::{credit_observed_payment, credit_table, CreditOutcome, MIN_CONFIRMATIONS};

    const TREASURY: &str = crate::dev_wallets::TREASURY_ADDRESS_MAINNET;
    const NET: &str = "mainnet";
    const DAA: u64 = 400_000_000;

    fn addr(b: u8) -> String {
        kaspa_addresses::Address::new(kaspa_addresses::Prefix::Mainnet, kaspa_addresses::Version::PubKey, &[b; 32]).to_string()
    }

    async fn pool(po: sqlx::postgres::PgPoolOptions, co: sqlx::postgres::PgConnectOptions) -> sqlx::PgPool {
        let co = co.options([("search_path", "app,public")]);
        let pool = po.max_connections(1).connect_with(co).await.expect("connect");
        sqlx::query("CREATE SCHEMA IF NOT EXISTS app").execute(&pool).await.expect("schema");
        crate::db::apply_test_migrations(&pool).await;
        sqlx::raw_sql(DDL).execute(&pool).await.expect("ddl");
        pool
    }

    async fn tier_of(pool: &sqlx::PgPool, a: &str) -> Option<String> {
        match crate::db::get_paid_tier_status(pool, a, NET).await.expect("status") {
            PaidTierStatus::Active { tier, .. } => Some(tier),
            _ => None,
        }
    }

    async fn observe(pool: &sqlx::PgPool, tx: &str, payer: &str, amount: u64, block_daa: u64, confs: u64) -> (String, CreditOutcome) {
        let table = credit_table(pool).await;
        let tier = table.tier_for_amount(amount).expect("tier sized");
        let credited = beneficiary_for(pool, NET, tx, amount, block_daa, tier, payer, confs)
            .await
            .unwrap_or_else(|| payer.to_string());
        let out = credit_observed_payment(pool, &table, tx, &credited, TREASURY, amount, confs, tier, None, None, NET, 0).await;
        if out == CreditOutcome::Credited {
            mark_paid(pool, tx, confs).await;
        }
        (credited, out)
    }

    async fn setup(pool: &sqlx::PgPool) -> (u64, &'static str) {
        let table = credit_table(pool).await;
        let base = table.all().into_iter().find(|(n, _)| *n == "BUILDER").unwrap().1;
        (base, table.tier_for_amount(base).unwrap())
    }

    #[sqlx::test(migrations = false)]
    async fn a_tag_is_permanent_and_credits_the_named_address_on_every_payment(
        po: sqlx::postgres::PgPoolOptions,
        co: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = pool(po, co).await;
        let (beneficiary, payer, other) = (addr(1), addr(2), addr(5));
        let (base, tier) = setup(&pool).await;
        let i = create_intent(&pool, &beneficiary, tier, base, DAA, 1_000).await.expect("tag");
        assert!(i.amount_sompi as u64 > base && (i.amount_sompi as u64) < base + 10_000_000);

        // The same request, much later, returns the same amount.
        let again = create_intent(&pool, &beneficiary, &tier.to_lowercase(), base, DAA + 9_000_000, 99_000_000).await.unwrap();
        assert_eq!((again.intent_id.as_str(), again.amount_sompi), (i.intent_id.as_str(), i.amount_sompi));

        // Seen with 2 confirmations: recorded, nobody credited yet.
        let (c, out) = observe(&pool, "aa01", &payer, i.amount_sompi as u64, DAA + 100, 2).await;
        assert_eq!(c, beneficiary);
        assert!(matches!(out, CreditOutcome::Refused(_)));
        assert_eq!(tier_of(&pool, &beneficiary).await, None);

        // Final: granted as soon as it confirms.
        let (c, out) = observe(&pool, "aa01", &payer, i.amount_sompi as u64, DAA + 100, MIN_CONFIRMATIONS).await;
        assert_eq!((c.as_str(), out), (beneficiary.as_str(), CreditOutcome::Credited));
        assert_eq!(tier_of(&pool, &beneficiary).await.as_deref(), Some(tier));
        assert_eq!(tier_of(&pool, &payer).await, None);

        // The same tx again is never a second credit.
        let (_, out) = observe(&pool, "aa01", &payer, i.amount_sompi as u64, DAA + 100, MIN_CONFIRMATIONS + 50).await;
        assert_eq!(out, CreditOutcome::AlreadySettled);

        // A renewal months later, from yet another wallet, still credits the named address.
        let far = DAA + 10 * 86_400 * 100;
        let (c, out) = observe(&pool, "aa02", &other, i.amount_sompi as u64, far, MIN_CONFIRMATIONS).await;
        assert_eq!((c.as_str(), out), (beneficiary.as_str(), CreditOutcome::Credited));
        assert_eq!(tier_of(&pool, &other).await, None);

        let (last, paid) = latest_payment(&pool, &i.intent_id, 0).await.unwrap();
        assert_eq!((last.unwrap().status.as_str(), paid), ("paid", 2));
        // A fresh request reports only payments from its own start.
        let (none, _) = latest_payment(&pool, &i.intent_id, i64::MAX).await.unwrap();
        assert!(none.is_none());
    }

    #[sqlx::test(migrations = false)]
    async fn the_plain_price_an_older_block_and_a_wrong_tier_stay_with_the_sender(
        po: sqlx::postgres::PgPoolOptions,
        co: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = pool(po, co).await;
        let (beneficiary, payer) = (addr(3), addr(4));
        let (base, tier) = setup(&pool).await;
        let i = create_intent(&pool, &beneficiary, tier, base, DAA, 1_000).await.unwrap();

        let (c, out) = observe(&pool, "bb01", &beneficiary, base, DAA + 10, MIN_CONFIRMATIONS).await;
        assert_eq!((c.as_str(), out), (beneficiary.as_str(), CreditOutcome::Credited));
        let (c, _) = observe(&pool, "bb02", &payer, base, DAA + 10, MIN_CONFIRMATIONS).await;
        assert_eq!(c, payer, "an untagged price never redirects");

        assert_eq!(beneficiary_for(&pool, NET, "bb03", i.amount_sompi as u64, DAA - DAA_SLACK - 1, tier, &payer, 6).await, None);
        let wrong = if tier == "PRO" { "MAX" } else { "PRO" };
        assert_eq!(beneficiary_for(&pool, NET, "bb04", i.amount_sompi as u64, DAA + 5, wrong, &payer, 6).await, None);
    }

    fn note(tier: &str, b: &str) -> String {
        format!("covex:tier:v1:{tier}:{b}").bytes().map(|x| format!("{x:02x}")).collect()
    }

    /// What the verifier runs for one output: note first, then tag, then the sender.
    async fn observe_note(pool: &sqlx::PgPool, table: &crate::pricing::CreditTable, tx: &str, payload: Option<&str>, payer: &str, amount: u64, confs: u64) -> (String, CreditOutcome) {
        let tier = table.tier_for_amount(amount).expect("tier sized");
        let noted = match payload {
            Some(h) => beneficiary_from_note(pool, NET, tx, h, amount, DAA, tier, payer, confs).await,
            None => None,
        };
        let credited = match noted {
            Some(b) => Some(b),
            None => beneficiary_for(pool, NET, tx, amount, DAA, tier, payer, confs).await,
        }
        .unwrap_or_else(|| payer.to_string());
        let out = credit_observed_payment(pool, table, tx, &credited, TREASURY, amount, confs, tier, None, None, NET, 0).await;
        if out == CreditOutcome::Credited {
            mark_paid(pool, tx, confs).await;
        }
        (credited, out)
    }

    #[sqlx::test(migrations = false)]
    async fn a_payment_note_credits_the_named_address_once_and_only_for_its_tier(
        po: sqlx::postgres::PgPoolOptions,
        co: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = pool(po, co).await;
        let (beneficiary, payer, other) = (addr(21), addr(22), addr(23));
        let (base, tier) = setup(&pool).await;
        let table = credit_table(&pool).await;

        let good = note(tier, &beneficiary);
        // Plain price plus the note: pending at 2, credited to the named address at 6.
        let (c, out) = observe_note(&pool, &table, "cc01", Some(&good), &payer, base, 2).await;
        assert_eq!(c, beneficiary);
        assert!(matches!(out, CreditOutcome::Refused(_)));
        let st = payment_status(&pool, "cc01").await.unwrap();
        assert_eq!((st["status"].as_str(), st["via"].as_str()), (Some("seen"), Some("note")));
        let (c, out) = observe_note(&pool, &table, "cc01", Some(&good), &payer, base, MIN_CONFIRMATIONS).await;
        assert_eq!((c.as_str(), out), (beneficiary.as_str(), CreditOutcome::Credited));
        assert_eq!(tier_of(&pool, &beneficiary).await.as_deref(), Some(tier));
        assert_eq!(tier_of(&pool, &payer).await, None);
        assert_eq!(payment_status(&pool, "cc01").await.unwrap()["status"], "confirmed");

        // The same transaction again is never a second credit, even if a later read differed.
        let (c, out) = observe_note(&pool, &table, "cc01", Some(&note(tier, &other)), &payer, base, MIN_CONFIRMATIONS + 9).await;
        assert_eq!((c.as_str(), out), (beneficiary.as_str(), CreditOutcome::AlreadySettled));

        // A note for another tier, a note naming the treasury, or junk: the sender, as always.
        let wrong = if tier == "PRO" { "MAX" } else { "PRO" };
        let (c, _) = observe_note(&pool, &table, "cc02", Some(&note(wrong, &other)), &payer, base, MIN_CONFIRMATIONS).await;
        assert_eq!(c, payer);
        let (c, _) = observe_note(&pool, &table, "cc03", Some(&note(tier, TREASURY)), &other, base, MIN_CONFIRMATIONS).await;
        assert_eq!(c, other);
        let (c, _) = observe_note(&pool, &table, "cc04", Some("00ff"), &addr(24), base, MIN_CONFIRMATIONS).await;
        assert_eq!(c, addr(24));
        // No payload and the plain price: the sender.
        let (c, _) = observe_note(&pool, &table, "cc05", None, &addr(25), base, MIN_CONFIRMATIONS).await;
        assert_eq!(c, addr(25));
        assert_eq!(payment_status(&pool, "cc09").await.unwrap()["status"], "waiting");
    }

    #[sqlx::test(migrations = false)]
    async fn a_note_wins_over_a_tag_and_a_tag_still_works_without_a_note(
        po: sqlx::postgres::PgPoolOptions,
        co: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = pool(po, co).await;
        let (tagged, noted, payer) = (addr(31), addr(32), addr(33));
        let (base, tier) = setup(&pool).await;
        let table = credit_table(&pool).await;
        let i = create_intent(&pool, &tagged, tier, base, DAA, 1_000).await.unwrap();
        let (c, _) = observe_note(&pool, &table, "dd01", Some(&note(tier, &noted)), &payer, i.amount_sompi as u64, MIN_CONFIRMATIONS).await;
        assert_eq!(c, noted, "the note is the primary method");
        let (c, out) = observe_note(&pool, &table, "dd02", None, &payer, i.amount_sompi as u64, MIN_CONFIRMATIONS).await;
        assert_eq!((c.as_str(), out), (tagged.as_str(), CreditOutcome::Credited));
        assert_eq!(payment_status(&pool, "dd02").await.unwrap()["via"], "tag");
    }

    #[sqlx::test(migrations = false)]
    async fn amounts_are_unique_per_price_forever(
        po: sqlx::postgres::PgPoolOptions,
        co: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = pool(po, co).await;
        let base = 5_000_000_000u64;
        let mut seen = std::collections::HashSet::new();
        for b in 10..90u8 {
            let i = create_intent(&pool, &addr(b), "BUILDER", base, DAA, 1_000).await.unwrap();
            assert!(seen.insert(i.amount_sompi), "two tags share an amount");
            let pro = create_intent(&pool, &addr(b), "PRO", base * 2, DAA, 1_000).await.unwrap();
            assert_ne!(pro.intent_id, i.intent_id, "one tag per address and tier");
        }
    }
}
