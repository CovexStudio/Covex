//! Koracle signing keys published at https://koracle.xyz/api/keys (koracle-keys:v1).
//!
//! Koracle may rotate its round signing key or move to a 2-of-3 group key. The
//! keys document lists every key with a status. Covex accepts a Koracle round
//! signature when it verifies under a key that is listed as "active" or in its
//! grace period ("grace", "grace-period", "grace_period", "retiring").
//!
//! The list is cached for KEYS_TTL. When the endpoint cannot be read, the last
//! good list stays in use for up to KEYS_STALE_MAX, then only the built-in key
//! is trusted. The built-in key 579fc9cd...83f2ac stays accepted at least
//! through 5 January 2027 (UTC), so the open covenants that pin it keep
//! verifying whatever the endpoint says. Nothing here signs or holds a key.

use serde_json::Value;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

pub const LEGACY_PUBKEY_HEX: &str =
    "579fc9cd25c7f61a52f44739fbba5db6fa4bd8fd6e29737698324c518d83f2ac";
pub const KEYS_URL: &str = "https://koracle.xyz/api/keys";
pub const KEYS_SCHEMA: &str = "koracle-keys:v1";
/// How long a fetched key list is used before it is fetched again.
pub const KEYS_TTL: Duration = Duration::from_secs(300);
/// How long the last good list is kept after the endpoint stops answering.
pub const KEYS_STALE_MAX: Duration = Duration::from_secs(24 * 3600);
/// 2027-01-06T00:00:00Z: the built-in key is kept through all of 5 January 2027 UTC.
pub const LEGACY_KEEP_UNTIL: u64 = 1_799_193_600;
const MAX_KEYS_BYTES: usize = 64 * 1024;

fn legacy_kept(now_unix: u64) -> bool {
    now_unix < LEGACY_KEEP_UNTIL
}

fn status_accepted(status: &str) -> bool {
    matches!(
        status.trim().to_ascii_lowercase().as_str(),
        "active" | "grace" | "grace-period" | "grace_period" | "graceperiod" | "retiring"
    )
}

fn is_xonly_hex(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

/// Reads a koracle-keys:v1 document and returns the accepted pubkeys (lower
/// case, no duplicates). Err when the document is not koracle-keys:v1.
pub fn parse_keys_document(body: &str) -> Result<Vec<String>, String> {
    let v: Value = serde_json::from_str(body).map_err(|e| format!("keys json: {e}"))?;
    if v.get("schema").and_then(Value::as_str) != Some(KEYS_SCHEMA) {
        return Err("keys document is not koracle-keys:v1".to_string());
    }
    let rows = v
        .get("keys")
        .and_then(Value::as_array)
        .ok_or("keys document has no keys list")?;
    let mut out: Vec<String> = Vec::new();
    for row in rows {
        let status = row.get("status").and_then(Value::as_str).unwrap_or("");
        if !status_accepted(status) {
            continue;
        }
        if let Some(alg) = row.get("algorithm").and_then(Value::as_str) {
            if alg.trim() != "bip340-schnorr-blake2b256" {
                continue;
            }
        }
        let Some(pk) = row.get("pubkey").and_then(Value::as_str) else {
            continue;
        };
        let pk = pk.trim().to_ascii_lowercase();
        if is_xonly_hex(&pk) && !out.contains(&pk) {
            out.push(pk);
        }
    }
    Ok(out)
}

/// The keys to trust given the last good published list (None = never read or
/// too stale) at a unix time.
pub fn accepted_from(published: Option<&[String]>, now_unix: u64) -> Vec<String> {
    let mut out: Vec<String> = published.map(|p| p.to_vec()).unwrap_or_default();
    let legacy = LEGACY_PUBKEY_HEX.to_string();
    if (published.is_none() || legacy_kept(now_unix)) && !out.contains(&legacy) {
        out.push(legacy);
    }
    out
}

struct Cache {
    published: Option<Vec<String>>,
    fetched: Option<Instant>,
    attempted: Option<Instant>,
}

fn cache() -> &'static Mutex<Cache> {
    static C: OnceLock<Mutex<Cache>> = OnceLock::new();
    C.get_or_init(|| {
        Mutex::new(Cache {
            published: None,
            fetched: None,
            attempted: None,
        })
    })
}

fn now_unix() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Stores a freshly read keys document. Returns the accepted list on success.
pub fn store_document(body: &str) -> Result<Vec<String>, String> {
    let keys = parse_keys_document(body)?;
    let mut c = cache().lock().unwrap_or_else(|e| e.into_inner());
    c.published = Some(keys.clone());
    c.fetched = Some(Instant::now());
    Ok(keys)
}

/// The Koracle pubkeys accepted right now. Never touches the network.
pub fn accepted_pubkeys() -> Vec<String> {
    let c = cache().lock().unwrap_or_else(|e| e.into_inner());
    let fresh_enough = c
        .fetched
        .map(|t| t.elapsed() <= KEYS_STALE_MAX)
        .unwrap_or(false);
    let published = if fresh_enough {
        c.published.as_deref()
    } else {
        None
    };
    accepted_from(published, now_unix())
}

/// True when this pubkey (any case) is an accepted Koracle key right now.
pub fn is_accepted(pubkey_hex: &str) -> bool {
    let k = pubkey_hex.trim().to_ascii_lowercase();
    accepted_pubkeys().contains(&k)
}

async fn fetch_once() {
    {
        let mut c = cache().lock().unwrap_or_else(|e| e.into_inner());
        c.attempted = Some(Instant::now());
    }
    let url = std::env::var("COVEX_KORACLE_KEYS_URL").unwrap_or_else(|_| KEYS_URL.to_string());
    let client = match reqwest::Client::builder()
        .timeout(Duration::from_secs(8))
        .user_agent("covex-backend (+https://covex.studio)")
        .build()
    {
        Ok(c) => c,
        Err(_) => return,
    };
    let body = match client.get(&url).send().await {
        Ok(r) if r.status().is_success() => match r.bytes().await {
            Ok(b) if b.len() <= MAX_KEYS_BYTES => String::from_utf8_lossy(&b).to_string(),
            _ => return,
        },
        _ => return,
    };
    if let Err(e) = store_document(&body) {
        tracing::warn!("koracle keys: {e}");
    }
}

/// Refreshes the cached key list in the background every KEYS_TTL.
pub fn spawn_refresher() {
    if std::env::var("COVEX_KORACLE_KEYS_REFRESH")
        .map(|v| v == "0")
        .unwrap_or(false)
    {
        return;
    }
    tokio::spawn(async move {
        loop {
            fetch_once().await;
            tokio::time::sleep(KEYS_TTL).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    const LIVE: &str = r#"{"schema":"koracle-keys:v1","active_key_id":"k1-legacy","keys":[{"id":"k1-legacy","pubkey":"579fc9cd25c7f61a52f44739fbba5db6fa4bd8fd6e29737698324c518d83f2ac","algorithm":"bip340-schnorr-blake2b256","status":"active","role":"signing","formats":["koracle-price:v2"],"valid_from":"2026-11-10T00:00:00Z","valid_until":null}]}"#;
    const NEXT: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa01";

    #[test]
    fn live_document_lists_the_current_key() {
        assert_eq!(
            parse_keys_document(LIVE).unwrap(),
            vec![LEGACY_PUBKEY_HEX.to_string()]
        );
    }

    #[test]
    fn active_and_grace_keys_are_accepted_and_retired_keys_are_not() {
        let doc = format!(
            r#"{{"schema":"koracle-keys:v1","keys":[
              {{"pubkey":"{NEXT}","status":"active","algorithm":"bip340-schnorr-blake2b256"}},
              {{"pubkey":"{}","status":"grace-period"}},
              {{"pubkey":"{}","status":"retired"}},
              {{"pubkey":"{}","status":"revoked"}},
              {{"pubkey":"{}","status":"active","algorithm":"ed25519"}},
              {{"pubkey":"not-hex","status":"active"}}]}}"#,
            LEGACY_PUBKEY_HEX,
            "bb".repeat(32),
            "cc".repeat(32),
            "dd".repeat(32)
        );
        let keys = parse_keys_document(&doc).unwrap();
        assert_eq!(keys, vec![NEXT.to_string(), LEGACY_PUBKEY_HEX.to_string()]);
    }

    #[test]
    fn other_schemas_are_refused() {
        assert!(parse_keys_document(r#"{"schema":"other","keys":[]}"#).is_err());
        assert!(parse_keys_document("not json").is_err());
    }

    #[test]
    fn legacy_key_stays_accepted_through_5_january_2027() {
        let published = vec![NEXT.to_string()];
        let before = accepted_from(Some(&published), LEGACY_KEEP_UNTIL - 1);
        assert!(before.contains(&LEGACY_PUBKEY_HEX.to_string()));
        assert!(before.contains(&NEXT.to_string()));
        let after = accepted_from(Some(&published), LEGACY_KEEP_UNTIL + 1);
        assert!(!after.contains(&LEGACY_PUBKEY_HEX.to_string()));
        assert_eq!(after, published);
        // still listed after the date: still accepted
        let listed = vec![LEGACY_PUBKEY_HEX.to_string()];
        assert_eq!(accepted_from(Some(&listed), LEGACY_KEEP_UNTIL + 1), listed);
    }

    #[test]
    fn unreachable_endpoint_falls_back_to_the_built_in_key() {
        assert_eq!(
            accepted_from(None, LEGACY_KEEP_UNTIL + 10),
            vec![LEGACY_PUBKEY_HEX.to_string()]
        );
        assert_eq!(LEGACY_KEEP_UNTIL, 1_799_193_600);
    }
}
