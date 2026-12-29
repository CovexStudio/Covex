//! Shared Kaspa Chess table documents.
//!
//! A table link is an unguessable 64-hex id. The stored document is the board
//! people reload and join. It is not a spend authority: host, stake, and an
//! accepted joiner stay fixed, and moves only grow.

use axum::extract::Path;
use axum::http::StatusCode;
use axum::routing::get;
use axum::{Extension, Json, Router};
use serde_json::value::RawValue;
use serde_json::{json, Value};

use crate::db::Db;

const MAX_BODY: usize = 16_384;
const MAX_MOVES: usize = 400;
const START_FEN: &str = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

pub fn routes() -> Router {
    Router::new().route("/chess-table/:id", get(get_table).post(save_table))
}

// Inspect numeric tokens before parsing the remaining fields into a Value.
// An f64 can round a fractional sompi or DAA score to an acceptable integer.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct TableNumbers<'a> {
    #[serde(borrow)]
    stake_kas: &'a RawValue,
    #[serde(borrow)]
    fee_bps: Option<&'a RawValue>,
    #[serde(borrow)]
    lock_daa: Option<&'a RawValue>,
    #[serde(borrow)]
    deadline_daa: Option<&'a RawValue>,
}

fn admit_document(id: &str, previous: Option<&Value>, raw: &str) -> Result<Value, String> {
    let id = normalize_id(id)?;
    let numbers: TableNumbers<'_> = serde_json::from_str(raw)
        .map_err(|_| "chess table requires a stake and unique numeric fields")?;
    let incoming: Value = serde_json::from_str(raw).map_err(|_| "invalid chess table")?;
    let row = incoming
        .as_object()
        .ok_or("chess table must be an object")?;
    let host_tx = required_string(row.get("hostTx"), "hostTx")?;
    if host_tx != id {
        return Err("table id does not match this link".into());
    }
    let status = required_string(row.get("status"), "status")?;
    if !matches!(
        status.as_str(),
        "seeking" | "matched" | "live" | "white_win" | "black_win" | "draw"
    ) {
        return Err("chess table status is not a known seat".into());
    }
    let host = required_address(row.get("host"), "host")?;
    let owner = required_address(row.get("owner"), "owner")?;
    if owner != host {
        return Err("the table owner must be the host".into());
    }
    let host_xonly = required_xonly(row.get("hostXonly"), "hostXonly")?;
    let stake = required_stake(numbers.stake_kas)?;
    if row.contains_key("feeBps") && numbers.fee_bps.and_then(|v| exact_units(v, 0)) != Some(200) {
        return Err("chess table fee must stay at 200 basis points (2 percent)".into());
    }
    let redeem_kind = row
        .get("redeemKind")
        .and_then(Value::as_str)
        .unwrap_or("channel");
    if redeem_kind != "channel" {
        return Err("chess table kind must stay a channel".into());
    }
    let joiner = optional_address(row.get("joiner"), "joiner")?;
    let joiner_xonly = optional_xonly(row.get("joinerXonly"), "joinerXonly")?;
    let white = optional_address(row.get("white"), "white")?;
    let black = optional_address(row.get("black"), "black")?;
    let fen =
        optional_bounded(row.get("fen"), "fen", 120)?.unwrap_or_else(|| START_FEN.to_string());
    let turn = optional_bounded(row.get("turn"), "turn", 1)?.unwrap_or_else(|| "w".to_string());
    if turn != "w" && turn != "b" {
        return Err("chess turn must be w or b".into());
    }
    let moves = moves_of(row.get("moves"))?;
    let host_p2sh = optional_address(row.get("hostP2sh"), "hostP2sh")?;
    let deploy_tx = optional_xonly(row.get("deployTx"), "deployTx")?;
    let redeem_hex = optional_hex(row.get("redeemHex"), "redeemHex", 4096)?;
    let lock_daa = optional_u64(numbers.lock_daa, "lockDaa")?;
    let deadline_daa = optional_u64(numbers.deadline_daa, "deadlineDaa")?;
    let joiner_funded = row
        .get("joinerFunded")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let ready = ready_of(row.get("ready"), &host, joiner.as_deref())?;

    if status == "seeking" {
        if joiner.is_some() || white.is_some() || black.is_some() || !moves.is_empty() {
            return Err("a new table is seeking and has no joiner and no moves".into());
        }
        if fen != START_FEN || host_p2sh.is_some() || deploy_tx.is_some() {
            return Err("a seeking table has not locked a covenant".into());
        }
    } else if joiner.is_none() {
        return Err("a seated table names its joiner".into());
    } else if joiner.as_deref() == Some(host.as_str()) {
        return Err("the joiner must be a different wallet".into());
    }

    let next = json!({
        "hostTx": id,
        "status": status,
        "host": host,
        "owner": owner,
        "hostXonly": host_xonly,
        "joiner": joiner,
        "joinerXonly": joiner_xonly,
        "white": white,
        "black": black,
        "stakeKas": stake,
        "feeBps": 200,
        "redeemKind": "channel",
        "fen": fen,
        "turn": turn,
        "moves": moves,
        "ready": ready,
        "hostP2sh": host_p2sh,
        "deployTx": deploy_tx,
        "redeemHex": redeem_hex,
        "lockDaa": lock_daa,
        "deadlineDaa": deadline_daa,
        "joinerFunded": joiner_funded,
    });

    if let Some(prev) = previous {
        same_field(prev, &next, "host")?;
        same_field(prev, &next, "owner")?;
        same_field(prev, &next, "hostXonly")?;
        same_field(prev, &next, "stakeKas")?;
        frozen_optional(prev, &next, "joiner")?;
        frozen_optional(prev, &next, "white")?;
        frozen_optional(prev, &next, "black")?;
        frozen_optional(prev, &next, "hostP2sh")?;
        frozen_optional(prev, &next, "deployTx")?;
        frozen_optional(prev, &next, "redeemHex")?;
        frozen_optional(prev, &next, "lockDaa")?;
        let prev_funded = prev
            .get("joinerFunded")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        if prev_funded && !joiner_funded {
            return Err("a recorded joiner stake cannot be cleared".into());
        }
        let prev_status = prev.get("status").and_then(Value::as_str).unwrap_or("");
        if !status_allowed(prev_status, &status) {
            return Err("this chess table cannot move back to an earlier seat".into());
        }
        let prev_moves = prev
            .get("moves")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let next_moves = next
            .get("moves")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        if next_moves.len() < prev_moves.len() || next_moves[..prev_moves.len()] != prev_moves[..] {
            return Err("recorded chess moves cannot be rewritten".into());
        }
        if matches!(prev_status, "white_win" | "black_win" | "draw") && next != *prev {
            return Err("a finished chess table stays as recorded".into());
        }
    } else if status != "seeking" {
        return Err("a chess link starts as an open seat".into());
    }

    Ok(next)
}

fn status_allowed(previous: &str, next: &str) -> bool {
    let rank = |s: &str| match s {
        "seeking" => 0,
        "matched" => 1,
        "live" => 2,
        "white_win" | "black_win" | "draw" => 3,
        _ => 9,
    };
    let from = rank(previous);
    let to = rank(next);
    from != 9 && to != 9 && to >= from && (from < 3 || previous == next)
}

fn same_field(previous: &Value, next: &Value, key: &str) -> Result<(), String> {
    if previous.get(key) == next.get(key) {
        Ok(())
    } else {
        Err(format!("the chess {key} cannot change"))
    }
}

fn frozen_optional(previous: &Value, next: &Value, key: &str) -> Result<(), String> {
    match previous.get(key) {
        None | Some(Value::Null) => Ok(()),
        Some(prev) if next.get(key) == Some(prev) => Ok(()),
        Some(_) => Err(format!("the recorded chess {key} cannot change")),
    }
}

fn normalize_id(id: &str) -> Result<String, String> {
    let id = id.trim().trim_start_matches("0x").to_lowercase();
    if id.len() == 64 && id.chars().all(|c| c.is_ascii_hexdigit()) {
        Ok(id)
    } else {
        Err("chess table id must be 64 hex characters".into())
    }
}

fn required_string(value: Option<&Value>, label: &str) -> Result<String, String> {
    let text = value
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("chess table {label} is missing"))?;
    Ok(text.to_lowercase())
}

fn required_address(value: Option<&Value>, label: &str) -> Result<String, String> {
    optional_address(value, label)?.ok_or_else(|| format!("chess table {label} is missing"))
}

fn optional_address(value: Option<&Value>, label: &str) -> Result<Option<String>, String> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(text)) => {
            let text = text.trim().to_lowercase();
            if text.is_empty() {
                Ok(None)
            } else if is_kaspa(&text) {
                Ok(Some(text))
            } else {
                Err(format!("chess table {label} is not a Kaspa address"))
            }
        }
        _ => Err(format!("chess table {label} is not a Kaspa address")),
    }
}

fn is_kaspa(text: &str) -> bool {
    let Some(rest) = text.strip_prefix("kaspa:") else {
        return false;
    };
    (20..=80).contains(&rest.len()) && rest.chars().all(|c| c.is_ascii_alphanumeric())
}

fn required_xonly(value: Option<&Value>, label: &str) -> Result<String, String> {
    optional_xonly(value, label)?.ok_or_else(|| format!("chess table {label} is missing"))
}

fn optional_xonly(value: Option<&Value>, label: &str) -> Result<Option<String>, String> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(text)) => {
            let text = text.trim().trim_start_matches("0x").to_lowercase();
            if text.is_empty() {
                Ok(None)
            } else if text.len() == 64 && text.chars().all(|c| c.is_ascii_hexdigit()) {
                Ok(Some(text))
            } else {
                Err(format!("chess table {label} must be 64 hex characters"))
            }
        }
        _ => Err(format!("chess table {label} must be 64 hex characters")),
    }
}

fn optional_hex(value: Option<&Value>, label: &str, max: usize) -> Result<Option<String>, String> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(text)) => {
            let text = text.trim().to_lowercase();
            if text.is_empty() {
                Ok(None)
            } else if text.len() <= max
                && text.len() % 2 == 0
                && text.chars().all(|c| c.is_ascii_hexdigit())
            {
                Ok(Some(text))
            } else {
                Err(format!("chess table {label} is not hex"))
            }
        }
        _ => Err(format!("chess table {label} is not hex")),
    }
}

fn optional_bounded(
    value: Option<&Value>,
    label: &str,
    max: usize,
) -> Result<Option<String>, String> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(text)) => {
            let text = text.trim();
            if text.is_empty() {
                Ok(None)
            } else if text.len() <= max && text.chars().all(|c| c.is_ascii() && !c.is_control()) {
                Ok(Some(text.to_string()))
            } else {
                Err(format!("chess table {label} is too long"))
            }
        }
        _ => Err(format!("chess table {label} is invalid")),
    }
}

// Only numeric JSON is accepted. Scale the original decimal exactly, including
// exponent notation and insignificant trailing zeroes, with no epsilon or cast.
fn exact_units(raw: &RawValue, places: i32) -> Option<u64> {
    let text = raw.get();
    let (mantissa, power) = match text.split_once(['e', 'E']) {
        Some((base, exp)) => (base, i32::from(exp.parse::<i16>().ok()?)),
        None => (text, 0),
    };
    let (whole, fraction) = mantissa.split_once('.').unwrap_or((mantissa, ""));
    if whole.is_empty()
        || !whole
            .bytes()
            .chain(fraction.bytes())
            .all(|b| b.is_ascii_digit())
    {
        return None;
    }
    let digits = format!("{whole}{fraction}");
    let significant = digits.trim_end_matches('0');
    if significant.is_empty() {
        return Some(0);
    }
    let zeroes = digits.len() - significant.len();
    let scale = places + power + zeroes as i32 - fraction.len() as i32;
    let factor = 10_u64.checked_pow(u32::try_from(scale).ok()?)?;
    significant.parse::<u64>().ok()?.checked_mul(factor)
}

fn optional_u64(value: Option<&RawValue>, label: &str) -> Result<Option<u64>, String> {
    value
        .map(|v| {
            exact_units(v, 0).ok_or_else(|| format!("chess table {label} is not a whole number"))
        })
        .transpose()
}

fn required_stake(value: &RawValue) -> Result<f64, String> {
    const PER_KAS: u64 = 100_000_000;
    let sompi = exact_units(value, 8)
        .filter(|n| (PER_KAS..=1_000 * PER_KAS).contains(n))
        .ok_or("chess stake must be a whole sompi amount from 1 to 1000 KAS")?;
    // Keep the original display-number contract. The range is below 2^53 sompi.
    Ok(sompi as f64 / PER_KAS as f64)
}

fn moves_of(value: Option<&Value>) -> Result<Vec<Value>, String> {
    let Some(value) = value else {
        return Ok(Vec::new());
    };
    if value.is_null() {
        return Ok(Vec::new());
    }
    let arr = value.as_array().ok_or("chess moves must be a list")?;
    if arr.len() > MAX_MOVES {
        return Err("chess table has too many moves".into());
    }
    let mut out = Vec::with_capacity(arr.len());
    for mv in arr {
        let from = mv.get("from").and_then(Value::as_str).unwrap_or("");
        let to = mv.get("to").and_then(Value::as_str).unwrap_or("");
        let color = mv.get("color").and_then(Value::as_str).unwrap_or("");
        let san = mv.get("san").and_then(Value::as_str).unwrap_or("");
        if !is_square(from)
            || !is_square(to)
            || (color != "w" && color != "b")
            || san.is_empty()
            || san.len() > 8
        {
            return Err("a chess move is not a board move".into());
        }
        out.push(json!({ "san": san, "from": from, "to": to, "color": color }));
    }
    Ok(out)
}

fn is_square(text: &str) -> bool {
    let b = text.as_bytes();
    b.len() == 2 && (b'a'..=b'h').contains(&b[0]) && (b'1'..=b'8').contains(&b[1])
}

fn ready_of(value: Option<&Value>, host: &str, joiner: Option<&str>) -> Result<Value, String> {
    let Some(value) = value.filter(|v| !v.is_null()) else {
        return Ok(json!({}));
    };
    let obj = value
        .as_object()
        .ok_or("chess ready marks must be an object")?;
    if obj.len() > 2 {
        return Err("chess ready marks are only the two seats".into());
    }
    let mut ready = serde_json::Map::new();
    for (key, mark) in obj {
        let seat = key.trim().to_lowercase();
        let allowed = seat == host || joiner == Some(seat.as_str());
        if !allowed || !mark.as_bool().unwrap_or(false) && mark != &Value::Bool(false) {
            return Err("a chess ready mark is not one of the two seats".into());
        }
        if !matches!(mark, Value::Bool(_)) {
            return Err("a chess ready mark must be yes or no".into());
        }
        ready.insert(seat, mark.clone());
    }
    Ok(Value::Object(ready))
}

async fn get_table(
    Extension(db): Extension<Db>,
    Path(id): Path<String>,
) -> (StatusCode, Json<Value>) {
    let id = match normalize_id(&id) {
        Ok(id) => id,
        Err(error) => return fail(StatusCode::BAD_REQUEST, error),
    };
    match sqlx::query_as::<_, (Value,)>("SELECT document FROM chess_tables WHERE id = $1")
        .bind(&id)
        .fetch_optional(&db)
        .await
    {
        Ok(Some((document,))) => (
            StatusCode::OK,
            Json(json!({ "success": true, "chess": document })),
        ),
        Ok(None) => fail(
            StatusCode::NOT_FOUND,
            "No chess table is saved for this link.".into(),
        ),
        Err(_) => fail(
            StatusCode::SERVICE_UNAVAILABLE,
            "Chess table storage is unavailable.".into(),
        ),
    }
}

async fn save_table(
    Extension(db): Extension<Db>,
    Path(id): Path<String>,
    Json(incoming): Json<Box<RawValue>>,
) -> (StatusCode, Json<Value>) {
    let raw = incoming.get();
    if raw.len() > MAX_BODY {
        return fail(StatusCode::BAD_REQUEST, "Chess table is too large.".into());
    }
    let id = match normalize_id(&id) {
        Ok(id) => id,
        Err(error) => return fail(StatusCode::BAD_REQUEST, error),
    };
    let mut tx = match db.begin().await {
        Ok(tx) => tx,
        Err(_) => {
            return fail(
                StatusCode::SERVICE_UNAVAILABLE,
                "Chess table storage is unavailable.".into(),
            )
        }
    };
    let previous = match sqlx::query_as::<_, (Value,)>(
        "SELECT document FROM chess_tables WHERE id = $1 FOR UPDATE",
    )
    .bind(&id)
    .fetch_optional(&mut *tx)
    .await
    {
        Ok(row) => row.map(|row| row.0),
        Err(_) => {
            return fail(
                StatusCode::SERVICE_UNAVAILABLE,
                "Chess table storage is unavailable.".into(),
            )
        }
    };
    let next = match admit_document(&id, previous.as_ref(), raw) {
        Ok(next) => next,
        Err(error) => return fail(StatusCode::BAD_REQUEST, error),
    };
    // FOR UPDATE only locks existing rows. Two creators can both observe
    // absence. Only the transaction that locked a row may update its owner-bound
    // document. A competing insert must re-read the winner before trying again.
    let statement = if previous.is_some() {
        "UPDATE chess_tables SET document = $2, updated_at = now() WHERE id = $1"
    } else {
        "INSERT INTO chess_tables (id, document, updated_at)
         VALUES ($1, $2, now())
         ON CONFLICT (id) DO NOTHING"
    };
    let saved = sqlx::query(statement)
        .bind(&id)
        .bind(&next)
        .execute(&mut *tx)
        .await;
    if matches!(&saved, Ok(done) if done.rows_affected() != 1) {
        return fail(
            StatusCode::CONFLICT,
            "This chess table changed. Reload it before saving.".into(),
        );
    }
    if saved.is_err() || tx.commit().await.is_err() {
        return fail(
            StatusCode::SERVICE_UNAVAILABLE,
            "Chess table storage is unavailable.".into(),
        );
    }
    (
        StatusCode::OK,
        Json(json!({ "success": true, "chess": next })),
    )
}

fn fail(status: StatusCode, error: String) -> (StatusCode, Json<Value>) {
    (status, Json(json!({ "success": false, "error": error })))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn admit(id: &str, previous: Option<&Value>, value: &Value) -> Result<Value, String> {
        admit_document(id, previous, &value.to_string())
    }

    #[test]
    fn original_decimal_tokens_are_checked_before_float_rounding() {
        let id = "ab".repeat(32);
        let mut row = open_seat();
        row["lockDaa"] = json!(1);
        for (field, value) in [
            ("stakeKas", "1.00000000000000000001"),
            ("stakeKas", "100000001.0000000001e-8"),
            ("stakeKas", "1e-9999"),
            ("stakeKas", "true"),
            ("stakeKas", "\"1\""),
            ("feeBps", "200.00000000000000000001"),
            ("lockDaa", "1.0000000000000000001"),
            ("lockDaa", "18446744073709551616"),
        ] {
            let mut input = row.clone();
            input[field] = json!("TOKEN");
            let raw = input.to_string().replace("\"TOKEN\"", value);
            assert!(admit_document(&id, None, &raw).is_err(), "{field} {value}");
        }
        let raw = row
            .to_string()
            .replace("\"stakeKas\":1", "\"stakeKas\":1000000001e-8");
        assert_eq!(
            admit_document(&id, None, &raw).unwrap()["stakeKas"],
            10.00000001
        );
    }

    fn open_seat() -> Value {
        json!({
            "hostTx": "ab".repeat(32),
            "status": "seeking",
            "host": "kaspa:qzndvzfdmma2q9zce0fszuencaqpjlds5h09xngrhkj0qav92rtzswaygcmk4",
            "owner": "kaspa:qzndvzfdmma2q9zce0fszuencaqpjlds5h09xngrhkj0qav92rtzswaygcmk4",
            "hostXonly": "a6d6092ddefaa01458cbd3017333c740197db0a5de534d03bda4f0758550d628",
            "stakeKas": 1,
            "feeBps": 200,
            "redeemKind": "channel",
            "fen": START_FEN,
            "turn": "w",
            "moves": [],
            "ready": {}
        })
    }

    #[test]
    fn stake_must_represent_whole_sompi_at_either_limit() {
        let id = "ab".repeat(32);
        for stake in [1.0, 1.00000001, 10.00000001, 999.99999999, 1000.0] {
            let mut row = open_seat();
            row["stakeKas"] = json!(stake);
            let saved = admit(&id, None, &row).unwrap();
            assert_eq!(saved["stakeKas"], stake);
            assert_eq!(admit(&id, Some(&saved), &row).unwrap(), saved);
        }
        for stake in [
            1.000000000001,
            999.9999999999999,
            0.99999999,
            1000.00000001,
            0.0,
        ] {
            let mut row = open_seat();
            row["stakeKas"] = json!(stake);
            assert!(admit(&id, None, &row).is_err(), "{stake}");
        }
    }

    #[test]
    fn only_a_missing_fee_selects_the_default() {
        let id = "ab".repeat(32);
        let mut row = open_seat();
        row.as_object_mut().unwrap().remove("feeBps");
        assert_eq!(admit(&id, None, &row).unwrap()["feeBps"], 200);
        for fee in [json!(200.0), json!(200)] {
            row["feeBps"] = fee;
            assert_eq!(admit(&id, None, &row).unwrap()["feeBps"], 200);
        }
        for fee in [
            json!(200.5),
            json!(0),
            json!("200"),
            json!(null),
            json!(false),
        ] {
            row["feeBps"] = fee;
            assert!(admit(&id, None, &row).is_err(), "{}", row["feeBps"]);
        }
    }

    #[test]
    fn optional_daa_distinguishes_zero_from_missing_and_rejects_fractional_scores() {
        let id = "ab".repeat(32);
        for name in ["lockDaa", "deadlineDaa"] {
            let mut row = open_seat();
            assert_eq!(admit(&id, None, &row).unwrap()[name], Value::Null);
            row[name] = Value::Null;
            assert_eq!(admit(&id, None, &row).unwrap()[name], Value::Null);
            for value in [0_u64, 1, 352_894_001] {
                row[name] = json!(value);
                assert_eq!(admit(&id, None, &row).unwrap()[name], value);
            }
            for value in [
                json!(0.000001),
                json!(352894001.000001),
                json!(-1),
                json!("0"),
                json!(false),
            ] {
                row[name] = value;
                assert!(admit(&id, None, &row).is_err(), "{name} {}", row[name]);
            }
        }
    }

    #[test]
    fn an_open_seat_is_saved_and_a_joiner_cannot_replace_the_host() {
        let id = "ab".repeat(32);
        let saved = admit(&id, None, &open_seat()).expect("open seat");
        assert_eq!(saved["status"], "seeking");
        assert!(saved["joiner"].is_null());

        let mut hijack = open_seat();
        hijack["host"] =
            json!("kaspa:qqk2dpznjnt2qsf9k4jh24sux8t54djk4d53zap6wda2ntga5zmhz3l2rccua");
        assert!(admit(&id, Some(&saved), &hijack)
            .unwrap_err()
            .contains("host"));
    }

    #[test]
    fn moves_grow_and_a_finished_table_stays_finished() {
        let id = "ab".repeat(32);
        let saved = admit(&id, None, &open_seat()).unwrap();
        let mut seated = saved.clone();
        seated["status"] = json!("matched");
        seated["joiner"] =
            json!("kaspa:qqk2dpznjnt2qsf9k4jh24sux8t54djk4d53zap6wda2ntga5zmhz3l2rccua");
        seated["joinerXonly"] = json!("11".repeat(32));
        seated["white"] =
            json!("kaspa:qzndvzfdmma2q9zce0fszuencaqpjlds5h09xngrhkj0qav92rtzswaygcmk4");
        seated["black"] =
            json!("kaspa:qqk2dpznjnt2qsf9k4jh24sux8t54djk4d53zap6wda2ntga5zmhz3l2rccua");
        let seated = admit(&id, Some(&saved), &seated).unwrap();

        let mut played = seated.clone();
        played["status"] = json!("live");
        played["moves"] = json!([{ "san": "e4", "from": "e2", "to": "e4", "color": "w" }]);
        let played = admit(&id, Some(&seated), &played).unwrap();

        let mut rewind = played.clone();
        rewind["moves"] = json!([]);
        assert!(admit(&id, Some(&played), &rewind).is_err());

        let mut done = played.clone();
        done["status"] = json!("white_win");
        let done = admit(&id, Some(&played), &done).unwrap();
        let mut rewritten = done.clone();
        rewritten["status"] = json!("live");
        assert!(admit(&id, Some(&done), &rewritten).is_err());
    }
}
