//! Chain facts and the internal effects Covex claims from them.
//!
//! A chain fact is committed before the effect. If the effect write fails, the
//! fact stays and the caller reports `local_record = unsaved` together with the
//! transaction id. A retry posts the same effect once. A treasury transaction
//! with two outputs credits a second tier only when a second signed quote names
//! that output.

use crate::db::Db;

pub const LOCAL_SAVED: &str = "saved";
pub const LOCAL_UNSAVED: &str = "unsaved";

pub const EFFECT_TIER_WINDOW: &str = "tier_window";
pub const EFFECT_COVENANT_SPENT: &str = "covenant_spent";
pub const EFFECT_COVENANT_INDEXED: &str = "covenant_indexed";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BroadcastRecord {
    pub tx_id: String,
    pub local_record: &'static str,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SignedQuote {
    pub output_index: i32,
    pub amount_sompi: i64,
    pub tier: String,
    pub signer_address: String,
}

/// Which quotes credit which outputs. A quote is consumed once. An output with
/// no unused quote naming its index and amount is not credited.
pub fn select_quoted_credits<'a>(
    outputs: &[(i32, i64)],
    quotes: &'a [SignedQuote],
) -> Vec<&'a SignedQuote> {
    let mut used = vec![false; quotes.len()];
    let mut credited = Vec::new();
    for (index, amount) in outputs {
        if let Some((slot, quote)) = quotes.iter().enumerate().find(|(slot, quote)| {
            !used[*slot] && quote.output_index == *index && quote.amount_sompi == *amount
        }) {
            used[slot] = true;
            credited.push(quote);
        }
    }
    credited
}

pub fn tier_effect_key(tx_id: &str, outpoint_index: i32) -> String {
    format!("tier:{tx_id}:{outpoint_index}")
}

#[allow(dead_code)]
pub fn quote_statement(nonce: &str, output_index: i32, amount_sompi: i64, tier: &str) -> String {
    format!("covex-tier:{nonce}:{output_index}:{amount_sompi}:{tier}")
}

/// Record one accepted outpoint. Repeating the same outpoint returns the same row.
pub async fn record_chain_fact(
    db: &Db,
    tx_id: &str,
    outpoint_index: i32,
    amount_sompi: i64,
    address: Option<&str>,
    accept_response: &str,
    daa_score: Option<i64>,
) -> Result<i64, sqlx::Error> {
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO chain_facts
            (tx_id, outpoint_index, amount_sompi, address, accept_response, daa_score)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (tx_id, outpoint_index)
         DO UPDATE SET tx_id = chain_facts.tx_id
         RETURNING id",
    )
    .bind(tx_id)
    .bind(outpoint_index)
    .bind(amount_sompi)
    .bind(address)
    .bind(accept_response)
    .bind(daa_score)
    .fetch_one(db)
    .await?;
    Ok(id)
}

/// Post one effect. `Ok(false)` means this effect key was already posted.
pub async fn post_effect(
    db: &Db,
    chain_fact_id: i64,
    effect_kind: &str,
    effect_key: &str,
    covenant_id: Option<&str>,
    wallet_account_id: Option<&str>,
) -> Result<bool, sqlx::Error> {
    let inserted: Option<i64> = sqlx::query_scalar(
        "INSERT INTO internal_effects
            (chain_fact_id, effect_kind, effect_key, covenant_id, wallet_account_id)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (effect_kind, effect_key) DO NOTHING
         RETURNING id",
    )
    .bind(chain_fact_id)
    .bind(effect_kind)
    .bind(effect_key)
    .bind(covenant_id)
    .bind(wallet_account_id)
    .fetch_optional(db)
    .await?;
    Ok(inserted.is_some())
}

pub async fn effect_exists(
    db: &Db,
    effect_kind: &str,
    effect_key: &str,
) -> Result<bool, sqlx::Error> {
    let found: Option<i64> = sqlx::query_scalar(
        "SELECT id FROM internal_effects WHERE effect_kind = $1 AND effect_key = $2",
    )
    .bind(effect_kind)
    .bind(effect_key)
    .fetch_optional(db)
    .await?;
    Ok(found.is_some())
}

/// Commit the chain fact, then the effect. A fact-write failure and an
/// effect-write failure both return the transaction id with `unsaved`.
#[allow(clippy::too_many_arguments)]
pub async fn record_effect_after_accept(
    db: &Db,
    tx_id: &str,
    outpoint_index: i32,
    amount_sompi: i64,
    address: Option<&str>,
    effect_kind: &str,
    effect_key: &str,
    covenant_id: Option<&str>,
) -> BroadcastRecord {
    let fact_id = match record_chain_fact(
        db,
        tx_id,
        outpoint_index,
        amount_sompi,
        address,
        "accepted",
        None,
    )
    .await
    {
        Ok(id) => id,
        Err(error) => {
            tracing::error!(%error, %tx_id, "chain fact was not saved after the node accepted");
            return BroadcastRecord {
                tx_id: tx_id.to_string(),
                local_record: LOCAL_UNSAVED,
            };
        }
    };
    match post_effect(db, fact_id, effect_kind, effect_key, covenant_id, None).await {
        Ok(_) => BroadcastRecord {
            tx_id: tx_id.to_string(),
            local_record: LOCAL_SAVED,
        },
        Err(error) => {
            tracing::error!(%error, %tx_id, "internal effect was not saved after the node accepted");
            BroadcastRecord {
                tx_id: tx_id.to_string(),
                local_record: LOCAL_UNSAVED,
            }
        }
    }
}

/// Store a quote only when the hosted wallet's signature matches the statement.
#[allow(dead_code)]
pub async fn store_signed_quote(
    db: &Db,
    nonce: &str,
    signer_address: &str,
    output_index: i32,
    amount_sompi: i64,
    tier: &str,
    signature_hex: &str,
) -> Result<(), String> {
    let statement = quote_statement(nonce, output_index, amount_sompi, tier);
    match crate::kaspa_msg::verify_message(signer_address, &statement, signature_hex) {
        Ok(true) => {}
        Ok(false) => return Err("quote signature does not match the statement".into()),
        Err(error) => return Err(error),
    }
    sqlx::query(
        "INSERT INTO effect_authorizations
            (nonce, signer_address, signed_statement, signature_hex, output_index, amount_sompi, tier)
         VALUES ($1, $2, $3, $4, $5, $6, $7)",
    )
    .bind(nonce)
    .bind(signer_address)
    .bind(&statement)
    .bind(signature_hex)
    .bind(output_index)
    .bind(amount_sompi)
    .bind(tier)
    .execute(db)
    .await
    .map_err(|error| format!("could not store signed quote: {error}"))?;
    Ok(())
}

async fn open_quotes(db: &Db, tx_id: &str) -> Result<Vec<(i64, SignedQuote)>, sqlx::Error> {
    let rows: Vec<(i64, i32, i64, String, String)> = sqlx::query_as(
        "SELECT id, output_index, amount_sompi, tier, signer_address
         FROM effect_authorizations
         WHERE consumed_effect_id IS NULL AND (tx_id IS NULL OR tx_id = $1)
         ORDER BY id",
    )
    .bind(tx_id)
    .fetch_all(db)
    .await?;
    Ok(rows
        .into_iter()
        .map(|(id, output_index, amount_sompi, tier, signer_address)| {
            (
                id,
                SignedQuote {
                    output_index,
                    amount_sompi,
                    tier,
                    signer_address,
                },
            )
        })
        .collect())
}

/// Write a chain fact for every output. Post a tier effect only for an output
/// that has its own unused signed quote. Returns how many effects were posted
/// by this call, not counting effects that were already there.
pub async fn apply_output_credits(
    db: &Db,
    tx_id: &str,
    outputs: &[(i32, i64)],
    network: &str,
) -> Result<usize, sqlx::Error> {
    let open = open_quotes(db, tx_id).await?;
    let quotes: Vec<SignedQuote> = open.iter().map(|(_, quote)| quote.clone()).collect();
    let chosen = select_quoted_credits(outputs, &quotes);
    let mut posted = 0usize;
    for (index, amount) in outputs {
        let fact_id = record_chain_fact(db, tx_id, *index, *amount, None, "accepted", None).await?;
        let Some(quote) = chosen.iter().find(|quote| quote.output_index == *index) else {
            continue;
        };
        let key = tier_effect_key(tx_id, *index);
        if effect_exists(db, EFFECT_TIER_WINDOW, &key).await? {
            continue;
        }
        let Some((quote_id, _)) = open.iter().find(|(_, candidate)| {
            candidate.output_index == quote.output_index
                && candidate.amount_sompi == quote.amount_sompi
                && candidate.signer_address == quote.signer_address
                && candidate.tier == quote.tier
        }) else {
            continue;
        };
        // The account change and the effect commit together. A failure leaves
        // the chain fact and does not extend the tier window.
        let mut tx = db.begin().await?;
        if let Err(error) = crate::db::upgrade_account_exec(
            &mut *tx,
            &quote.signer_address,
            &quote.tier,
            tx_id,
            network,
        )
        .await
        {
            tracing::error!(%error, %tx_id, "tier credit rolled back");
            tx.rollback().await?;
            continue;
        }
        let effect_id: Option<i64> = sqlx::query_scalar(
            "INSERT INTO internal_effects
                (chain_fact_id, effect_kind, effect_key, wallet_account_id)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (effect_kind, effect_key) DO NOTHING
             RETURNING id",
        )
        .bind(fact_id)
        .bind(EFFECT_TIER_WINDOW)
        .bind(&key)
        .bind(&quote.signer_address)
        .fetch_optional(&mut *tx)
        .await?;
        let Some(effect_id) = effect_id else {
            tx.rollback().await?;
            continue;
        };
        sqlx::query(
            "UPDATE effect_authorizations
             SET consumed_effect_id = $2, tx_id = $3
             WHERE id = $1 AND consumed_effect_id IS NULL",
        )
        .bind(quote_id)
        .bind(effect_id)
        .bind(tx_id)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        posted += 1;
    }
    Ok(posted)
}

/// A further output of a transaction that already credited one tier.
/// No quote for this index means no second credit.
pub async fn credit_further_output(
    db: &Db,
    tx_id: &str,
    outpoint_index: i32,
    amount_sompi: i64,
    network: &str,
) -> Result<usize, sqlx::Error> {
    let key = tier_effect_key(tx_id, outpoint_index);
    if effect_exists(db, EFFECT_TIER_WINDOW, &key).await? {
        return Ok(0);
    }
    apply_output_credits(db, tx_id, &[(outpoint_index, amount_sompi)], network).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn quote(index: i32, amount: i64, tier: &str) -> SignedQuote {
        SignedQuote {
            output_index: index,
            amount_sompi: amount,
            tier: tier.to_string(),
            signer_address: format!("kaspa:signer-{index}"),
        }
    }

    #[test]
    fn a_second_output_is_not_credited_without_its_own_quote() {
        let outputs = [(0, 100_000_000), (1, 100_000_000)];
        let one = vec![quote(0, 100_000_000, "BUILDER")];
        let credited = select_quoted_credits(&outputs, &one);
        assert_eq!(credited.len(), 1);
        assert_eq!(credited[0].output_index, 0);

        let none = select_quoted_credits(&outputs, &[]);
        assert!(none.is_empty());

        let two = vec![
            quote(0, 100_000_000, "BUILDER"),
            quote(1, 100_000_000, "PRO"),
        ];
        let both = select_quoted_credits(&outputs, &two);
        assert_eq!(both.len(), 2);
        assert_eq!(both[1].tier, "PRO");
    }

    #[test]
    fn one_quote_cannot_credit_two_outputs_of_the_same_shape() {
        let outputs = [(0, 50), (1, 50)];
        let quotes = vec![quote(0, 50, "BUILDER"), quote(0, 50, "PRO")];
        let credited = select_quoted_credits(&outputs, &quotes);
        assert_eq!(credited.len(), 1);
        assert_eq!(credited[0].tier, "BUILDER");
    }

    async fn test_pool(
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

    #[sqlx::test(migrations = false)]
    async fn a_forced_effect_failure_keeps_the_chain_fact_and_reports_unsaved(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let db = test_pool(pool_opts, conn_opts).await;
        sqlx::query(
            "CREATE OR REPLACE FUNCTION app.ledger_test_fail() RETURNS trigger
             LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'forced effect failure'; END $$",
        )
        .execute(&db)
        .await
        .expect("fail function");
        sqlx::query(
            "CREATE TRIGGER ledger_test_fail BEFORE INSERT ON app.internal_effects
             FOR EACH ROW EXECUTE FUNCTION app.ledger_test_fail()",
        )
        .execute(&db)
        .await
        .expect("fail trigger");

        let first = record_effect_after_accept(
            &db,
            "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            0,
            100_000_000,
            None,
            EFFECT_COVENANT_SPENT,
            "spent:deploy-1",
            Some("deploy-1:0"),
        )
        .await;
        assert_eq!(first.local_record, LOCAL_UNSAVED);
        assert_eq!(
            first.tx_id,
            "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
        );
        let facts: i64 = sqlx::query_scalar("SELECT count(*) FROM chain_facts")
            .fetch_one(&db)
            .await
            .expect("count facts");
        let effects: i64 = sqlx::query_scalar("SELECT count(*) FROM internal_effects")
            .fetch_one(&db)
            .await
            .expect("count effects");
        assert_eq!(facts, 1);
        assert_eq!(effects, 0);

        sqlx::query("DROP TRIGGER ledger_test_fail ON app.internal_effects")
            .execute(&db)
            .await
            .expect("drop trigger");
        let second = record_effect_after_accept(
            &db,
            "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            0,
            100_000_000,
            None,
            EFFECT_COVENANT_SPENT,
            "spent:deploy-1",
            Some("deploy-1:0"),
        )
        .await;
        assert_eq!(second.local_record, LOCAL_SAVED);
        let third = record_effect_after_accept(
            &db,
            "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            0,
            100_000_000,
            None,
            EFFECT_COVENANT_SPENT,
            "spent:deploy-1",
            Some("deploy-1:0"),
        )
        .await;
        assert_eq!(third.local_record, LOCAL_SAVED);
        let effects: i64 = sqlx::query_scalar("SELECT count(*) FROM internal_effects")
            .fetch_one(&db)
            .await
            .expect("count effects after retry");
        let facts: i64 = sqlx::query_scalar("SELECT count(*) FROM chain_facts")
            .fetch_one(&db)
            .await
            .expect("count facts after retry");
        assert_eq!(effects, 1, "a retry posts one effect");
        assert_eq!(facts, 1, "a retry does not duplicate the chain fact");
    }

    #[sqlx::test(migrations = false)]
    async fn two_outputs_credit_a_second_tier_only_when_a_second_quote_exists(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let db = test_pool(pool_opts, conn_opts).await;
        let tx_id = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
        sqlx::query(
            "INSERT INTO effect_authorizations
                (nonce, signer_address, signed_statement, signature_hex, output_index, amount_sompi, tier)
             VALUES ('n1', 'kaspa:one', 'stmt-1', 'sig', 0, 100000000, 'BUILDER')",
        )
        .execute(&db)
        .await
        .expect("one quote");
        let outputs = [(0, 100_000_000), (1, 100_000_000)];
        let posted = apply_output_credits(&db, tx_id, &outputs, "mainnet")
            .await
            .expect("apply one quote");
        assert_eq!(posted, 1);
        let again = apply_output_credits(&db, tx_id, &outputs, "mainnet")
            .await
            .expect("retry");
        assert_eq!(again, 0);
        let effects: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM internal_effects WHERE effect_kind = 'tier_window'",
        )
        .fetch_one(&db)
        .await
        .expect("count");
        assert_eq!(effects, 1);

        sqlx::query(
            "INSERT INTO effect_authorizations
                (nonce, signer_address, signed_statement, signature_hex, output_index, amount_sompi, tier)
             VALUES ('n2', 'kaspa:two', 'stmt-2', 'sig', 1, 100000000, 'PRO')",
        )
        .execute(&db)
        .await
        .expect("second quote");
        let posted = apply_output_credits(&db, tx_id, &outputs, "mainnet")
            .await
            .expect("apply second quote");
        assert_eq!(posted, 1);
        let effects: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM internal_effects WHERE effect_kind = 'tier_window'",
        )
        .fetch_one(&db)
        .await
        .expect("count both");
        assert_eq!(effects, 2);
        let tiers: Vec<String> = sqlx::query_scalar(
            "SELECT tier FROM accounts WHERE network = 'mainnet' ORDER BY address",
        )
        .fetch_all(&db)
        .await
        .expect("tiers");
        assert_eq!(tiers, vec!["BUILDER".to_string(), "PRO".to_string()]);
    }
}
