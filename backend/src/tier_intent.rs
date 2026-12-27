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
            sqlx::raw_sql(DDL)
                .execute(db)
                .await
                .map(|_| ())
                .map_err(|e| e.to_string())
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
        (
            crate::dev_wallets::TREASURY_ADDRESS_MAINNET.to_string(),
            "mainnet".to_string(),
        )
    })
}

fn now_unix() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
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
        if let Some(exact) = t.get("price_sompi_exact") {
            let raw = exact.as_str()?;
            let n = raw.parse::<u64>().ok()?;
            if n.to_string() != raw
                || sompi_to_kas(n) != t["price_kas_exact"].as_str()?
                || (!t["price_sompi"].is_null() && t["price_sompi"].as_u64()? != n)
            {
                return None;
            }
            return (n > 0).then_some(n);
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
const COLS: &str =
    "intent_id, beneficiary, network, tier, base_sompi, amount_sompi, created_at, created_daa";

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
        (
            StatusCode::SERVICE_UNAVAILABLE,
            "Payment amounts are unavailable right now. Try again in a minute.".to_string(),
        )
    };
    if base_sompi == 0 || base_sompi > i64::MAX as u64 - TAG_MAX || virtual_daa > i64::MAX as u64 {
        return Err(internal(
            "Payment amount or score outside storage range".to_string(),
        ));
    }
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
    let (used,): (i64,) =
        sqlx::query_as("SELECT count(*) FROM app.tier_tags WHERE network = $1 AND base_sompi = $2")
            .bind(&network)
            .bind(base_sompi as i64)
            .fetch_one(db)
            .await
            .map_err(|e| internal(e.to_string()))?;
    if used >= MAX_TAGS_PER_PRICE {
        return Err((
            StatusCode::SERVICE_UNAVAILABLE,
            "No new payment amounts can be issued for this tier right now.".into(),
        ));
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
    Err((
        StatusCode::SERVICE_UNAVAILABLE,
        "Could not reserve a unique amount right now. Try again in a minute.".into(),
    ))
}

pub async fn get_intent(db: &Db, id: &str) -> Result<Option<Intent>, String> {
    ensure(db).await?;
    let r: Option<Row> = sqlx::query_as(&format!(
        "SELECT {COLS} FROM app.tier_tags WHERE intent_id = $1"
    ))
    .bind(id)
    .fetch_optional(db)
    .await
    .map_err(|e| e.to_string())?;
    Ok(r.map(from_row))
}

pub async fn latest_payment(
    db: &Db,
    id: &str,
    since: i64,
) -> Result<(Option<TagPayment>, i64), String> {
    ensure(db).await?;
    // The marker is best effort. A committed payment is the durable proof of
    // credit, even when the process stopped before updating the display marker.
    let row: Option<(String, String, i64, bool, i64, i64)> = sqlx::query_as(
        "SELECT r.tx_id, r.payer, GREATEST(r.confirmations, p.confirmations),
                p.tx_id IS NOT NULL, r.seen_at, count(p.tx_id) OVER ()
         FROM app.tier_tag_payments r JOIN app.tier_tags t ON t.intent_id = r.intent_id
         LEFT JOIN payments p ON p.tx_id = r.tx_id AND p.status = 'confirmed'
           AND p.from_address = t.beneficiary AND p.to_address = $2
           AND p.network = t.network AND p.tier = t.tier
           AND p.amount_sompi = r.amount_sompi AND p.confirmations >= $3
         WHERE r.intent_id = $1 AND r.amount_sompi = t.amount_sompi
         ORDER BY r.seen_at DESC, r.tx_id DESC LIMIT 1",
    )
    .bind(id)
    .bind(context().0)
    .bind(crate::payment_verifier::MIN_CONFIRMATIONS as i64)
    .fetch_optional(db)
    .await
    .map_err(|e| e.to_string())?;
    let Some((tx_id, payer, confirmations, credited, seen_at, paid)) = row else {
        return Ok((None, 0));
    };
    let status = if credited { "paid" } else { "seen" }.to_owned();
    Ok((
        (seen_at >= since).then_some(TagPayment {
            tx_id,
            payer,
            confirmations,
            status,
            seen_at,
        }),
        paid,
    ))
}

/// A block at `block_daa` is not older than the tag (with slack). There is no upper bound:
/// a tag never expires.
pub fn not_before_tag(created_daa: i64, block_daa: u64) -> bool {
    block_daa <= i64::MAX as u64
        && (block_daa as i64).saturating_add(DAA_SLACK as i64) >= created_daa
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
) -> Result<Option<MatchedTag>, String> {
    ensure(db).await?;
    let r: Option<Row> = sqlx::query_as(&format!(
        "SELECT {COLS} FROM app.tier_tags WHERE network = $1 AND amount_sompi = $2"
    ))
    .bind(network)
    .bind(i64::try_from(amount_sompi).map_err(|e| e.to_string())?)
    .fetch_optional(db)
    .await
    .map_err(|e| e.to_string())?;
    let Some(r) = r else { return Ok(None) };
    let tag = from_row(r);
    if !matches!(tag.tier.as_str(), "BUILDER" | "PRO" | "MAX")
        || !not_before_tag(tag.created_daa, block_daa)
    {
        return Ok(None);
    }
    Ok(Some(MatchedTag {
        intent_id: tag.intent_id,
        beneficiary: tag.beneficiary,
        tier: tag.tier,
        base_sompi: tag.base_sompi.max(0) as u64,
    }))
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
    let tag = lookup_tag_order(db, network, amount_sompi, block_daa)
        .await
        .ok()??;
    let res = sqlx::query(
        "INSERT INTO app.tier_tag_payments AS p
         (tx_id, intent_id, payer, amount_sompi, block_daa, confirmations, seen_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (tx_id) DO UPDATE SET confirmations = GREATEST(p.confirmations, EXCLUDED.confirmations)
         WHERE p.intent_id = EXCLUDED.intent_id AND p.amount_sompi = EXCLUDED.amount_sompi
           AND p.payer = EXCLUDED.payer AND p.block_daa = EXCLUDED.block_daa",
    )
    .bind(tx_id)
    .bind(&tag.intent_id)
    .bind(payer)
    .bind(i64::try_from(amount_sompi).ok()?)
    .bind(i64::try_from(block_daa).ok()?)
    .bind(i64::try_from(confirmations).ok()?)
    .bind(now_unix())
    .execute(db)
    .await
    .ok()?;
    (res.rows_affected() == 1).then_some(tag)
}

/// THE ATTRIBUTION STEP the verifier runs for every tier sized treasury output.
///
/// `Some(beneficiary)` when this output pays a tag (recorded before, or recorded now), `None`
/// when it matches no tag and must be credited to its sender as before.
#[allow(clippy::too_many_arguments)]
#[cfg(test)]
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
    if !hex.len().is_multiple_of(2) || hex.len() > NOTE_MAX_BYTES * 2 || !hex.is_ascii() {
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
        "INSERT INTO app.tier_note_payments AS p (tx_id, beneficiary, network, tier, payer, amount_sompi, block_daa, confirmations, seen_at) \
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) \
         ON CONFLICT (tx_id) DO UPDATE SET confirmations = GREATEST(p.confirmations, EXCLUDED.confirmations)
         WHERE p.amount_sompi = EXCLUDED.amount_sompi AND p.network = EXCLUDED.network
           AND p.payer = EXCLUDED.payer AND p.block_daa = EXCLUDED.block_daa AND p.tier = EXCLUDED.tier",
    )
    .bind(tx_id)
    .bind(&beneficiary)
    .bind(network)
    .bind(&tier)
    .bind(payer)
    .bind(i64::try_from(amount_sompi).ok()?)
    .bind(i64::try_from(block_daa).ok()?)
    .bind(i64::try_from(confirmations).ok()?)
    .bind(now_unix())
    .execute(db)
    .await
    .ok()?;
    if res.rows_affected() != 1 {
        return None;
    }
    tracing::debug!(
        "Tier note on {} names {}",
        &tx_id[..16.min(tx_id.len())],
        &beneficiary[..24.min(beneficiary.len())]
    );
    // The first record of a transaction is the one that counts, even if a later read differed.
    let (b,): (String,) =
        sqlx::query_as("SELECT beneficiary FROM app.tier_note_payments WHERE tx_id = $1")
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
    let (treasury, _) = context();
    type Receipt = (
        String,
        String,
        i64,
        String,
        String,
        i64,
        String,
        Option<String>,
        bool,
    );
    let mut receipts: Vec<Receipt> = sqlx::query_as(
        "WITH receipt AS (
            SELECT beneficiary, tier, confirmations, payer, network, amount_sompi,
                   'note'::text AS via, NULL::text AS intent_id
            FROM app.tier_note_payments WHERE tx_id = $1
            UNION ALL
            SELECT t.beneficiary, t.tier, r.confirmations, r.payer, t.network, r.amount_sompi,
                   'tag', t.intent_id
            FROM app.tier_tag_payments r JOIN app.tier_tags t ON t.intent_id = r.intent_id
            WHERE r.tx_id = $1 AND t.amount_sompi = r.amount_sompi
         )
         SELECT r.beneficiary, r.tier, GREATEST(r.confirmations, p.confirmations),
                r.payer, r.network, r.amount_sompi, r.via, r.intent_id, p.tx_id IS NOT NULL
         FROM receipt r LEFT JOIN payments p ON p.tx_id = $1 AND p.status = 'confirmed'
           AND p.from_address = r.beneficiary AND p.to_address = $2
           AND p.network = r.network AND p.tier = r.tier
           AND p.amount_sompi = r.amount_sompi AND p.confirmations >= $3",
    )
    .bind(tx_id)
    .bind(&treasury)
    .bind(required)
    .fetch_all(db)
    .await
    .map_err(|e| e.to_string())?;
    if receipts.len() > 1 {
        return Err("Ambiguous payment reference".into());
    }
    Ok(match receipts.pop() {
        Some((beneficiary, tier, confs, payer, network, amount, via, intent_id, credited)) => {
            json!({
                "ok": true, "tx_id": tx_id, "via": via, "beneficiary": beneficiary, "tier": tier,
                "network": network, "treasury_address": treasury, "intent_id": intent_id,
                "payer": payer, "amount_sompi_exact": amount.to_string(),
                "status": if credited { "confirmed" } else { "seen" },
                "confirmations": confs.min(required), "required_confirmations": required,
            })
        }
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
pub fn intent_json(
    i: &Intent,
    last: Option<&TagPayment>,
    paid_count: i64,
    treasury: &str,
) -> Value {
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
        "price_sompi": (0..=9_007_199_254_740_991).contains(&i.base_sompi).then_some(i.base_sompi),
        "price_sompi_exact": i.base_sompi.to_string(),
        "price_kas": sompi_to_kas(i.base_sompi as u64),
        "amount_sompi": (0..=9_007_199_254_740_991).contains(&i.amount_sompi).then_some(i.amount_sompi),
        "amount_sompi_exact": i.amount_sompi.to_string(),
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
            return fail(
                StatusCode::BAD_REQUEST,
                format!("Placement is sold on {network} only."),
            );
        }
    }
    let raw = req.beneficiary.or(req.address).unwrap_or_default();
    let beneficiary = match validate_beneficiary(&raw, &treasury) {
        Ok(b) => b,
        Err(e) => return fail(StatusCode::BAD_REQUEST, e),
    };
    let tier = req.tier.unwrap_or_default().trim().to_ascii_uppercase();
    let Some(base) = tier_price_sompi(&tier) else {
        return fail(
            StatusCode::BAD_REQUEST,
            "Pick a paid tier that is on sale: BUILDER, PRO or MAX.",
        );
    };
    let daa = match tokio::time::timeout(
        std::time::Duration::from_secs(8),
        client.get_block_dag_info(),
    )
    .await
    {
        Ok(Ok(d)) => d.virtual_daa_score,
        _ => {
            return fail(
                StatusCode::SERVICE_UNAVAILABLE,
                "The Kaspa node is not answering. Try again in a minute.",
            )
        }
    };
    let now = now_unix();
    let i = match create_intent(&db, &beneficiary, &tier, base, daa, now).await {
        Ok(i) => i,
        Err((code, msg)) => return fail(code, msg),
    };
    // A new request only reports payments from now on, so a renewal starts at waiting.
    match latest_payment(&db, &i.intent_id, now).await {
        Ok((last, paid)) => (
            StatusCode::OK,
            Json(intent_json(&i, last.as_ref(), paid, &treasury)),
        ),
        Err(_) => fail(
            StatusCode::SERVICE_UNAVAILABLE,
            "Payment history is unavailable. Try again shortly.",
        ),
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
    let since = q
        .get("since")
        .and_then(|s| s.parse::<i64>().ok())
        .unwrap_or(0);
    match get_intent(&db, &id).await {
        Ok(Some(i)) => match latest_payment(&db, &id, since).await {
            Ok((last, paid)) => (
                StatusCode::OK,
                Json(intent_json(&i, last.as_ref(), paid, &treasury)),
            ),
            Err(e) => {
                tracing::error!("tier tags read: {e}");
                fail(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "Payment status is unavailable right now.",
                )
            }
        },
        Ok(None) => fail(StatusCode::NOT_FOUND, "Unknown payment."),
        Err(e) => {
            tracing::error!("tier tags read: {e}");
            fail(
                StatusCode::SERVICE_UNAVAILABLE,
                "Payment status is unavailable right now.",
            )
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
            fail(
                StatusCode::SERVICE_UNAVAILABLE,
                "Payment status is unavailable right now.",
            )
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

    const T: &str = "kaspa:ppdasck4wy4wtn7p8fht0g4hjyzf57yzqrahvqdvg8707sjevhtvxpwqv8e5a";
    fn good() -> String {
        kaspa_addresses::Address::new(
            kaspa_addresses::Prefix::Mainnet,
            kaspa_addresses::Version::PubKey,
            &[7u8; 32],
        )
        .to_string()
    }

    fn hex(s: &str) -> String {
        s.bytes().map(|b| format!("{b:02x}")).collect()
    }

    #[test]
    fn a_payment_note_parses_only_in_its_exact_form() {
        let b = good();
        assert_eq!(
            parse_tier_note(&hex(&format!("covex:tier:v1:BUILDER:{b}")), T),
            Some(("BUILDER".into(), b.clone()))
        );
        assert_eq!(
            parse_tier_note(&hex(&format!("covex:tier:v1:pro:{}", b.to_uppercase())), T),
            Some(("PRO".into(), b.clone()))
        );
        assert_eq!(
            parse_tier_note(&hex(&format!("covex:tier:v1:MAX:{b}")).to_uppercase(), T).map(|x| x.0),
            Some("MAX".into())
        );
        for bad in [
            format!("covex:tier:v2:BUILDER:{b}"),
            format!("covex:tier:v1:EXPLORER:{b}"),
            format!("covex:tier:v1:BUILDER: {b}"),
            format!("covex:tier:v1:BUILDER:{b} "),
            format!(" covex:tier:v1:BUILDER:{b}"),
            format!("covex:tier:v1:BUILDER:{b}x"),
            format!("covex:tier:v1:BUILDER:{T}"),
            format!(
                "covex:tier:v1:BUILDER:kaspatest:{}",
                b.trim_start_matches("kaspa:")
            ),
            "covex:tier:v1:BUILDER:".to_string(),
            "covex-p2sh-spend".to_string(),
        ] {
            assert_eq!(parse_tier_note(&hex(&bad), T), None, "{bad}");
        }
        assert_eq!(parse_tier_note("zz", T), None);
        assert_eq!(parse_tier_note("abc", T), None);
        assert_eq!(parse_tier_note("é1", T), None);
        assert_eq!(
            parse_tier_note(&"61".repeat(NOTE_MAX_BYTES + 1), T),
            None,
            "oversized"
        );
        assert_eq!(
            parse_tier_note(&format!("{}ff", hex("covex:tier:v1:PRO:")), T),
            None,
            "not UTF-8"
        );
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
            assert!(
                (1..=TAG_MAX).contains(&t),
                "a zero tag would be the plain price"
            );
        }
    }

    #[test]
    fn beneficiary_validation() {
        let good = good();
        assert!(validate_beneficiary(&good, T).is_ok());
        assert_eq!(
            validate_beneficiary(&format!("  {}  ", good.to_uppercase()), T).unwrap(),
            good
        );
        assert!(validate_beneficiary("", T).is_err());
        let body = good.trim_start_matches("kaspa:").to_string();
        assert!(validate_beneficiary(&body, T).is_err());
        assert!(validate_beneficiary(&format!("kaspatest:{body}"), T).is_err());
        let last = body.chars().last().unwrap();
        let bad = format!(
            "kaspa:{}{}",
            &body[..body.len() - 1],
            if last == 'q' { 'p' } else { 'q' }
        );
        assert!(validate_beneficiary(&bad, T).is_err());
        assert!(validate_beneficiary(T, T).unwrap_err().contains("treasury"));
    }

    #[test]
    fn a_tag_never_expires_but_never_claims_an_older_block() {
        assert!(not_before_tag(1_000_000, 1_000_000));
        assert!(not_before_tag(1_000_000, 999_400));
        assert!(!not_before_tag(1_000_000, 999_399));
        assert!(
            not_before_tag(1_000_000, u32::MAX as u64 * 4),
            "no upper bound"
        );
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
    fn exact_tier_price_pair_must_agree() {
        let mut p = json!({"tiers":[{"name":"PRO","price_kas_exact":"90071992.54740993",
            "price_sompi_exact":"9007199254740993","price_sompi":null}]});
        assert_eq!(price_from_payload(&p, "PRO"), Some(9_007_199_254_740_993));
        p["tiers"][0]["price_kas_exact"] = json!("90071992.54740992");
        assert_eq!(price_from_payload(&p, "PRO"), None);
    }

    #[test]
    fn the_json_has_no_expiry_and_tells_an_agent_what_to_send() {
        let i = Intent {
            intent_id: "abc".into(),
            beneficiary: good(),
            network: "mainnet".into(),
            tier: "BUILDER".into(),
            base_sompi: 5_000_000_000,
            amount_sompi: 5_001_234_567,
            created_at: 100,
            created_daa: 1,
        };
        let v = intent_json(&i, None, 0, T);
        assert_eq!(v["amount_kas"], "50.01234567");
        assert_eq!(v["payment_uri"], format!("{T}?amount=50.01234567"));
        assert_eq!(v["status"], "waiting");
        assert_eq!(v["permanent"], true);
        assert!(v.get("expires_at").is_none() && v.get("expires_daa").is_none());
        assert_eq!(
            v["payment_note"],
            format!("covex:tier:v1:BUILDER:{}", good())
        );
        assert!(v["as_of"].as_i64().unwrap() > 0);
        let p = TagPayment {
            tx_id: "t".into(),
            payer: "p".into(),
            confirmations: 40,
            status: "paid".into(),
            seen_at: 5,
        };
        let v = intent_json(&i, Some(&p), 1, T);
        assert_eq!(
            (v["status"].as_str(), v["confirmations"].as_i64()),
            (Some("confirmed"), Some(6))
        );
    }
}

#[cfg(test)]
mod intent_db_tests {
    use super::*;
    use crate::db::PaidTierStatus;
    use crate::payment_verifier::{
        credit_observed_payment, credit_table, CreditOutcome, MIN_CONFIRMATIONS,
    };

    const TREASURY: &str = crate::dev_wallets::TREASURY_ADDRESS_MAINNET;
    const NET: &str = "mainnet";
    const DAA: u64 = 400_000_000;

    fn addr(b: u8) -> String {
        kaspa_addresses::Address::new(
            kaspa_addresses::Prefix::Mainnet,
            kaspa_addresses::Version::PubKey,
            &[b; 32],
        )
        .to_string()
    }

    async fn pool(
        po: sqlx::postgres::PgPoolOptions,
        co: sqlx::postgres::PgConnectOptions,
    ) -> sqlx::PgPool {
        let co = co.options([("search_path", "app,public")]);
        let pool = po
            .max_connections(1)
            .connect_with(co)
            .await
            .expect("connect");
        sqlx::query("CREATE SCHEMA IF NOT EXISTS app")
            .execute(&pool)
            .await
            .expect("schema");
        crate::db::apply_test_migrations(&pool).await;
        sqlx::raw_sql(DDL).execute(&pool).await.expect("ddl");
        pool
    }

    async fn tier_of(pool: &sqlx::PgPool, a: &str) -> Option<String> {
        match crate::db::get_paid_tier_status(pool, a, NET)
            .await
            .expect("status")
        {
            PaidTierStatus::Active { tier, .. } => Some(tier),
            _ => None,
        }
    }

    async fn observe(
        pool: &sqlx::PgPool,
        tx: &str,
        payer: &str,
        amount: u64,
        block_daa: u64,
        confs: u64,
    ) -> (String, CreditOutcome) {
        let table = credit_table(pool).await;
        let tier = table.tier_for_amount(amount).expect("tier sized");
        let credited = beneficiary_for(pool, NET, tx, amount, block_daa, tier, payer, confs)
            .await
            .unwrap_or_else(|| payer.to_string());
        let out = credit_observed_payment(
            pool, &table, tx, &credited, TREASURY, amount, confs, tier, None, None, NET, 0,
        )
        .await;
        if out == CreditOutcome::Credited {
            mark_paid(pool, tx, confs).await;
        }
        (credited, out)
    }

    async fn setup(pool: &sqlx::PgPool) -> (u64, &'static str) {
        let table = credit_table(pool).await;
        let base = table
            .all()
            .into_iter()
            .find(|(n, _)| *n == "BUILDER")
            .unwrap()
            .1;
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
        let i = create_intent(&pool, &beneficiary, tier, base, DAA, 1_000)
            .await
            .expect("tag");
        assert!(i.amount_sompi as u64 > base && (i.amount_sompi as u64) < base + 10_000_000);

        // The same request, much later, returns the same amount.
        let again = create_intent(
            &pool,
            &beneficiary,
            &tier.to_lowercase(),
            base,
            DAA + 9_000_000,
            99_000_000,
        )
        .await
        .unwrap();
        assert_eq!(
            (again.intent_id.as_str(), again.amount_sompi),
            (i.intent_id.as_str(), i.amount_sompi)
        );

        // Seen with 2 confirmations: recorded, nobody credited yet.
        let (c, out) = observe(&pool, "aa01", &payer, i.amount_sompi as u64, DAA + 100, 2).await;
        assert_eq!(c, beneficiary);
        assert!(matches!(out, CreditOutcome::Refused(_)));
        assert_eq!(tier_of(&pool, &beneficiary).await, None);

        // Final: granted as soon as it confirms.
        let (c, out) = observe(
            &pool,
            "aa01",
            &payer,
            i.amount_sompi as u64,
            DAA + 100,
            MIN_CONFIRMATIONS,
        )
        .await;
        assert_eq!(
            (c.as_str(), out),
            (beneficiary.as_str(), CreditOutcome::Credited)
        );
        assert_eq!(tier_of(&pool, &beneficiary).await.as_deref(), Some(tier));
        assert_eq!(tier_of(&pool, &payer).await, None);

        // The same tx again is never a second credit.
        let (_, out) = observe(
            &pool,
            "aa01",
            &payer,
            i.amount_sompi as u64,
            DAA + 100,
            MIN_CONFIRMATIONS + 50,
        )
        .await;
        assert_eq!(out, CreditOutcome::AlreadySettled);

        // A renewal months later, from yet another wallet, still credits the named address.
        let far = DAA + 10 * 86_400 * 100;
        let (c, out) = observe(
            &pool,
            "aa02",
            &other,
            i.amount_sompi as u64,
            far,
            MIN_CONFIRMATIONS,
        )
        .await;
        assert_eq!(
            (c.as_str(), out),
            (beneficiary.as_str(), CreditOutcome::Credited)
        );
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
        let i = create_intent(&pool, &beneficiary, tier, base, DAA, 1_000)
            .await
            .unwrap();

        let (c, out) = observe(
            &pool,
            "bb01",
            &beneficiary,
            base,
            DAA + 10,
            MIN_CONFIRMATIONS,
        )
        .await;
        assert_eq!(
            (c.as_str(), out),
            (beneficiary.as_str(), CreditOutcome::Credited)
        );
        let (c, _) = observe(&pool, "bb02", &payer, base, DAA + 10, MIN_CONFIRMATIONS).await;
        assert_eq!(c, payer, "an untagged price never redirects");

        assert_eq!(
            beneficiary_for(
                &pool,
                NET,
                "bb03",
                i.amount_sompi as u64,
                DAA - DAA_SLACK - 1,
                tier,
                &payer,
                6
            )
            .await,
            None
        );
        let wrong = if tier == "PRO" { "MAX" } else { "PRO" };
        assert_eq!(
            beneficiary_for(
                &pool,
                NET,
                "bb04",
                i.amount_sompi as u64,
                DAA + 5,
                wrong,
                &payer,
                6
            )
            .await,
            None
        );
    }

    fn note(tier: &str, b: &str) -> String {
        format!("covex:tier:v1:{tier}:{b}")
            .bytes()
            .map(|x| format!("{x:02x}"))
            .collect()
    }

    /// What the verifier runs for one output: note first, then tag, then the sender.
    async fn observe_note(
        pool: &sqlx::PgPool,
        table: &crate::pricing::CreditTable,
        tx: &str,
        payload: Option<&str>,
        payer: &str,
        amount: u64,
        confs: u64,
    ) -> (String, CreditOutcome) {
        let tier = table.tier_for_amount(amount).expect("tier sized");
        let noted = match payload {
            Some(h) => {
                beneficiary_from_note(pool, NET, tx, h, amount, DAA, tier, payer, confs).await
            }
            None => None,
        };
        let credited = match noted {
            Some(b) => Some(b),
            None => beneficiary_for(pool, NET, tx, amount, DAA, tier, payer, confs).await,
        }
        .unwrap_or_else(|| payer.to_string());
        let out = credit_observed_payment(
            pool, table, tx, &credited, TREASURY, amount, confs, tier, None, None, NET, 0,
        )
        .await;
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
        assert_eq!(
            (st["status"].as_str(), st["via"].as_str()),
            (Some("seen"), Some("note"))
        );
        let (c, out) = observe_note(
            &pool,
            &table,
            "cc01",
            Some(&good),
            &payer,
            base,
            MIN_CONFIRMATIONS,
        )
        .await;
        assert_eq!(
            (c.as_str(), out),
            (beneficiary.as_str(), CreditOutcome::Credited)
        );
        assert_eq!(tier_of(&pool, &beneficiary).await.as_deref(), Some(tier));
        assert_eq!(tier_of(&pool, &payer).await, None);
        assert_eq!(
            payment_status(&pool, "cc01").await.unwrap()["status"],
            "confirmed"
        );

        // The same transaction again is never a second credit, even if a later read differed.
        let (c, out) = observe_note(
            &pool,
            &table,
            "cc01",
            Some(&note(tier, &other)),
            &payer,
            base,
            MIN_CONFIRMATIONS + 9,
        )
        .await;
        assert_eq!(
            (c.as_str(), out),
            (beneficiary.as_str(), CreditOutcome::AlreadySettled)
        );

        // A note for another tier, a note naming the treasury, or junk: the sender, as always.
        let wrong = if tier == "PRO" { "MAX" } else { "PRO" };
        let (c, _) = observe_note(
            &pool,
            &table,
            "cc02",
            Some(&note(wrong, &other)),
            &payer,
            base,
            MIN_CONFIRMATIONS,
        )
        .await;
        assert_eq!(c, payer);
        let (c, _) = observe_note(
            &pool,
            &table,
            "cc03",
            Some(&note(tier, TREASURY)),
            &other,
            base,
            MIN_CONFIRMATIONS,
        )
        .await;
        assert_eq!(c, other);
        let (c, _) = observe_note(
            &pool,
            &table,
            "cc04",
            Some("00ff"),
            &addr(24),
            base,
            MIN_CONFIRMATIONS,
        )
        .await;
        assert_eq!(c, addr(24));
        // No payload and the plain price: the sender.
        let (c, _) = observe_note(
            &pool,
            &table,
            "cc05",
            None,
            &addr(25),
            base,
            MIN_CONFIRMATIONS,
        )
        .await;
        assert_eq!(c, addr(25));
        assert_eq!(
            payment_status(&pool, "cc09").await.unwrap()["status"],
            "waiting"
        );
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
        let i = create_intent(&pool, &tagged, tier, base, DAA, 1_000)
            .await
            .unwrap();
        let (c, _) = observe_note(
            &pool,
            &table,
            "dd01",
            Some(&note(tier, &noted)),
            &payer,
            i.amount_sompi as u64,
            MIN_CONFIRMATIONS,
        )
        .await;
        assert_eq!(c, noted, "the note is the primary method");
        let (c, out) = observe_note(
            &pool,
            &table,
            "dd02",
            None,
            &payer,
            i.amount_sompi as u64,
            MIN_CONFIRMATIONS,
        )
        .await;
        assert_eq!(
            (c.as_str(), out),
            (tagged.as_str(), CreditOutcome::Credited)
        );
        assert_eq!(payment_status(&pool, "dd02").await.unwrap()["via"], "tag");
    }

    #[sqlx::test(migrations = false)]
    async fn d3_paid_status_only_echoes_the_validated_account(
        po: sqlx::postgres::PgPoolOptions,
        co: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = pool(po, co).await;
        let address = addr(78);
        let read = |account: &str, network: &str| {
            let params = std::collections::HashMap::from([
                ("address".to_owned(), account.to_owned()),
                ("network".to_owned(), network.to_owned()),
            ]);
            crate::paid_status_handler(axum::extract::Query(params), axum::Extension(pool.clone()))
        };
        let ok = read(&address, NET).await.0;
        assert_eq!(ok["address"], address);
        assert_eq!(ok["network"], NET);
        assert_eq!(ok["status"], "free");
        for bad in [
            read("untrusted", NET).await.0,
            read(&address, "other").await.0,
        ] {
            assert_eq!(bad["status"], "unavailable");
            assert!(bad["address"].is_null());
            assert!(bad["network"].is_null());
            assert_eq!(bad["validity_secs"], crate::db::PAID_TIER_VALIDITY_SECS);
        }
    }

    #[sqlx::test(migrations = false)]
    async fn d3_duplicate_delivery_grants_one_window_then_lapses(
        po: sqlx::postgres::PgPoolOptions,
        co: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = pool(po, co).await;
        let (beneficiary, payer) = (addr(71), addr(72));
        let (base, tier) = setup(&pool).await;
        let i = create_intent(&pool, &beneficiary, tier, base, DAA, now_unix())
            .await
            .unwrap();
        let amount = i.amount_sompi as u64;
        let order = match_tag_order(&pool, NET, "d301", amount, DAA, &payer, MIN_CONFIRMATIONS)
            .await
            .unwrap();
        assert_eq!(order.beneficiary, beneficiary);
        let table = credit_table(&pool).await;
        let deliver = || {
            crate::payment_verifier::credit_observed_payment_with_order(
                &pool,
                &table,
                "d301",
                &beneficiary,
                TREASURY,
                amount,
                MIN_CONFIRMATIONS,
                tier,
                Some(&order.tier),
                None,
                None,
                NET,
                0,
            )
        };
        let (a, b) = tokio::join!(deliver(), deliver());
        assert!(matches!(
            (a, b),
            (CreditOutcome::Credited, CreditOutcome::AlreadySettled)
                | (CreditOutcome::AlreadySettled, CreditOutcome::Credited)
        ));
        assert_eq!(tier_of(&pool, &beneficiary).await.as_deref(), Some(tier));
        assert_eq!(tier_of(&pool, &payer).await, None);
        let events: i64 =
            sqlx::query_scalar("SELECT count(*) FROM events WHERE event_type = 'tier_upgraded'")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(events, 1);

        // A crash between the account transaction and the presentation marker
        // must not prompt the payer to send the same order again.
        let receipt = payment_status(&pool, "d301").await.unwrap();
        assert_eq!(receipt["status"], "confirmed");
        assert_eq!(receipt["via"], "tag");
        assert_eq!(receipt["tier"], tier);
        assert_eq!(receipt["beneficiary"], beneficiary);
        assert_eq!(receipt["payer"], payer);
        assert_eq!(receipt["amount_sompi_exact"], amount.to_string());
        assert_eq!(receipt["intent_id"], i.intent_id);
        assert_eq!(latest_payment(&pool, &i.intent_id, 0).await.unwrap().1, 1);
        let expired = now_unix() - crate::db::PAID_TIER_VALIDITY_SECS - 90;
        sqlx::query("UPDATE accounts SET paid_at = $1, expires_at = $2 WHERE address = $3")
            .bind(expired)
            .bind(now_unix() - 90)
            .bind(&beneficiary)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("UPDATE payments SET timestamp = $1 WHERE tx_id = 'd301'")
            .bind(expired)
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(deliver().await, CreditOutcome::AlreadySettled);
        assert!(matches!(
            crate::db::get_paid_tier_status(&pool, &beneficiary, NET)
                .await
                .unwrap(),
            PaidTierStatus::Lapsed { .. }
        ));
        assert_eq!(
            get_intent(&pool, &i.intent_id)
                .await
                .unwrap()
                .unwrap()
                .amount_sompi,
            i.amount_sompi
        );
        assert_eq!(
            payment_status(&pool, "d301").await.unwrap()["status"],
            "confirmed"
        );
    }

    #[sqlx::test(migrations = false)]
    async fn d3_duplicate_placement_moves_rank_once_then_restores_the_original_funds_order(
        po: sqlx::postgres::PgPoolOptions,
        co: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = pool(po, co).await;
        let (beneficiary, payer) = (addr(81), addr(82));
        let (funding, other) = ("a1".repeat(32), "a2".repeat(32));
        // Two existing contracts. The payer owns the larger one. Placement
        // belongs only to the smaller contract's designated beneficiary.
        for (id, owner, sompi, redeem) in [
            (&funding, &beneficiary, 100_000_001_u64, 0x51_u8),
            (&other, &payer, 200_000_002_u64, 0x52_u8),
        ] {
            let address = crate::chain_reads::p2sh_address(&[redeem]);
            let script = hex::encode([redeem]);
            crate::db::insert_p2sh_covenant(
                &pool, id, NET, &address, &script, "fixture", sompi, 3, owner,
            )
            .await
            .unwrap();
            sqlx::query(
                "INSERT INTO covenants (tx_id,address,creator_addr,network,script_hex,
                  amount_kaspa,deploy_amount_sompi,current_balance_kas,balance_checked_at)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$6,$8)",
            )
            .bind(id)
            .bind(&address)
            .bind(owner)
            .bind(NET)
            .bind(&script)
            .bind(sompi as f64 / 100_000_000.0)
            .bind(sompi as i64)
            .bind(now_unix())
            .execute(&pool)
            .await
            .unwrap();
        }
        async fn order(pool: &sqlx::PgPool) -> Vec<String> {
            crate::db::get_all_covenants(pool, Some(NET))
                .await
                .unwrap()
                .into_iter()
                .map(|r| r.tx_id)
                .collect()
        }
        // Capture every coin field including spent markers and the original
        // balance, lock, owner, network and exact nonzero outpoint index.
        async fn funds(pool: &sqlx::PgPool) -> Vec<String> {
            sqlx::query_scalar(
                "SELECT jsonb_build_array(to_jsonb(p),to_jsonb(c) - 'tier_rank')::text
                 FROM p2sh_covenants p JOIN covenants c USING (tx_id) ORDER BY tx_id",
            )
            .fetch_all(pool)
            .await
            .unwrap()
        }
        let original = funds(&pool).await;
        assert_eq!(original.len(), 2);
        let free = vec![other.clone(), funding.clone()];
        assert_eq!(order(&pool).await, free);
        let table = credit_table(&pool).await;
        let (tier, base) = table.all().into_iter().find(|(t, _)| *t == "PRO").unwrap();
        let intent = create_intent(&pool, &beneficiary, tier, base, DAA, now_unix())
            .await
            .unwrap();
        let amount = intent.amount_sompi as u64;
        let tx = "a3".repeat(32);
        let tagged = match_tag_order(&pool, NET, &tx, amount, DAA, &payer, MIN_CONFIRMATIONS)
            .await
            .unwrap();
        assert_eq!(tagged.beneficiary, beneficiary);
        let deliver = || {
            crate::payment_verifier::credit_observed_payment_with_order(
                &pool,
                &table,
                &tx,
                &tagged.beneficiary,
                TREASURY,
                amount,
                MIN_CONFIRMATIONS,
                tier,
                Some(&tagged.tier),
                None,
                None,
                NET,
                0,
            )
        };
        let reconcile = || crate::db::reconcile_placement_with_paid_window(&pool);
        assert_eq!(deliver().await, CreditOutcome::Credited);
        assert_eq!(reconcile().await.unwrap().restored, 1);
        assert_eq!(order(&pool).await, [funding.clone(), other.clone()]);
        assert_eq!(deliver().await, CreditOutcome::AlreadySettled);
        assert!(reconcile().await.unwrap().is_noop());
        assert_eq!(order(&pool).await, [funding, other]);
        assert_eq!(funds(&pool).await, original);
        let receipt = payment_status(&pool, &tx).await.unwrap();
        assert_eq!(receipt["beneficiary"], beneficiary);
        assert_eq!(receipt["payer"], payer);
        assert_eq!(receipt["amount_sompi_exact"], amount.to_string());
        assert_eq!(receipt["status"], "confirmed");
        assert_eq!(tier_of(&pool, &payer).await, None);

        let expired = now_unix() - crate::db::PAID_TIER_VALIDITY_SECS - 90;
        sqlx::query("UPDATE accounts SET paid_at=$1,expires_at=$2 WHERE address=$3")
            .bind(expired)
            .bind(now_unix() - 90)
            .bind(&beneficiary)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("UPDATE payments SET timestamp=$1 WHERE tx_id=$2")
            .bind(expired)
            .bind(&tx)
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(reconcile().await.unwrap().demoted, 1);
        assert_eq!(deliver().await, CreditOutcome::AlreadySettled);
        assert!(reconcile().await.unwrap().is_noop());
        assert_eq!(order(&pool).await, free);
        assert_eq!(funds(&pool).await, original);
        assert_eq!(tier_of(&pool, &beneficiary).await, None);
        assert_eq!(
            payment_status(&pool, &tx).await.unwrap()["status"],
            "confirmed"
        );
        let events: i64 =
            sqlx::query_scalar("SELECT count(*) FROM events WHERE event_type='tier_upgraded'")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(events, 1);
    }

    #[sqlx::test(migrations = false)]
    async fn d3_receipt_marker_cannot_replace_the_actual_credit(
        po: sqlx::postgres::PgPoolOptions,
        co: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = pool(po, co).await;
        let (base, tier) = setup(&pool).await;
        let (beneficiary, payer) = (addr(73), addr(74));
        let i = create_intent(&pool, &beneficiary, tier, base, DAA, now_unix())
            .await
            .unwrap();
        let amount = i.amount_sompi as u64;
        match_tag_order(&pool, NET, "d302", amount, DAA, &payer, 2)
            .await
            .unwrap();
        mark_paid(&pool, "d302", MIN_CONFIRMATIONS).await;
        assert_eq!(
            payment_status(&pool, "d302").await.unwrap()["status"],
            "seen"
        );
        assert_eq!(latest_payment(&pool, &i.intent_id, 0).await.unwrap().1, 0);
        assert!(match_tag_order(
            &pool,
            NET,
            "d302",
            amount + 1,
            DAA,
            &payer,
            MIN_CONFIRMATIONS
        )
        .await
        .is_none());
        assert!(match_tag_order(
            &pool,
            NET,
            "d302",
            amount,
            DAA,
            &addr(75),
            MIN_CONFIRMATIONS
        )
        .await
        .is_none());
        assert!(match_tag_order(
            &pool,
            "testnet",
            "d302",
            amount,
            DAA,
            &payer,
            MIN_CONFIRMATIONS
        )
        .await
        .is_none());
    }

    #[sqlx::test(migrations = false)]
    async fn d3_pending_payment_cannot_switch_beneficiary_or_grade(
        po: sqlx::postgres::PgPoolOptions,
        co: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = pool(po, co).await;
        let (base, tier) = setup(&pool).await;
        let (a, b) = (addr(76), addr(77));
        let table = credit_table(&pool).await;
        crate::db::insert_payment(&pool, "d303", &a, TREASURY, base, tier, None, NET)
            .await
            .unwrap();
        let wrong = credit_observed_payment(
            &pool,
            &table,
            "d303",
            &b,
            TREASURY,
            base,
            MIN_CONFIRMATIONS,
            tier,
            None,
            None,
            NET,
            0,
        )
        .await;
        assert_ne!(wrong, CreditOutcome::Credited);
        assert_eq!(tier_of(&pool, &a).await, None);
        assert_eq!(tier_of(&pool, &b).await, None);
        let bad_tier = if tier == "MAX" { "BUILDER" } else { "MAX" };
        let wrong = credit_observed_payment(
            &pool,
            &table,
            "d304",
            &a,
            TREASURY,
            base,
            MIN_CONFIRMATIONS,
            bad_tier,
            None,
            None,
            NET,
            0,
        )
        .await;
        assert_ne!(wrong, CreditOutcome::Credited);
        assert_eq!(tier_of(&pool, &a).await, None);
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
            let i = create_intent(&pool, &addr(b), "BUILDER", base, DAA, 1_000)
                .await
                .unwrap();
            assert!(seen.insert(i.amount_sompi), "two tags share an amount");
            let pro = create_intent(&pool, &addr(b), "PRO", base * 2, DAA, 1_000)
                .await
                .unwrap();
            assert_ne!(pro.intent_id, i.intent_id, "one tag per address and tier");
        }
    }
}
