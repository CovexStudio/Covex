//! Public recovery reads and the relayer share the existing indexed client.
//! A lookup never holds a database connection while waiting for the node.
use super::{prefix_for_network, require_market_chain_truth_ready};
use crate::db::Db;
use kaspa_addresses::{Address, Version};
use kaspa_consensus_core::tx::TransactionId;
use kaspa_rpc_core::RpcUtxosByAddressesEntry;
use kaspa_txscript::pay_to_address_script;
use kaspa_wrpc_client::{prelude::RpcApi, KaspaRpcClient};
use sqlx::Row;
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use tokio::time::{sleep, timeout};

pub(super) static INDEXED_NODE: OnceLock<Arc<KaspaRpcClient>> = OnceLock::new();
// One relayer pass and one interactive refresh at most. Reject excess work
// promptly instead of allowing an unbounded line of waiting requests.
static BACKGROUND: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
static INTERACTIVE: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
const BATCH: i64 = 64;
const REFRESH_LIMIT: Duration = Duration::from_secs(5);

struct Ticket {
    id: String,
    tx: String,
    index: i64,
    p2sh: String,
    stake: i64,
    last_checked: Option<String>,
    address: Address,
}

async fn read_tickets(db: &Db, market_id: Option<&str>) -> Result<Vec<Ticket>, String> {
    let rows = sqlx::query(
        "SELECT id, deploy_tx_id, p2sh, deploy_outpoint_index, stake_sompi, chain_spent_checked_at::text
         FROM app.market_bids
         WHERE state='locked' AND ($1::text IS NULL OR market_id=$1)
         ORDER BY chain_spent_checked_at ASC NULLS FIRST, id LIMIT $2",
    )
    .bind(market_id)
    .bind(BATCH + 1)
    .fetch_all(db)
    .await
    .map_err(|_| "Could not read ticket references.")?;
    // A single market is limited by the roster. Never verify an incomplete
    // detail page. The background pass rotates through the oldest checks.
    if market_id.is_some() && rows.len() > BATCH as usize {
        return Err("The ticket list is too large to verify in one request.".into());
    }
    rows.into_iter()
        .take(BATCH as usize)
        .map(|row| {
            let tx = row
                .get::<Option<String>, _>(1)
                .ok_or("Missing ticket transaction.")?;
            let p2sh = row
                .get::<Option<String>, _>(2)
                .ok_or("Missing ticket address.")?;
            let index = row
                .get::<Option<i64>, _>(3)
                .ok_or("Missing ticket output index.")?;
            let stake = row.get::<i64, _>(4);
            let address =
                Address::try_from(p2sh.as_str()).map_err(|_| "Invalid ticket address.")?;
            if address.prefix != prefix_for_network("mainnet")
                || address.version != Version::ScriptHash
                || tx.parse::<TransactionId>().is_err()
                || u32::try_from(index).is_err()
                || stake <= 0
            {
                return Err("A ticket reference does not identify a valid mainnet output.".into());
            }
            Ok(Ticket {
                id: row.get(0),
                tx,
                index,
                p2sh,
                stake,
                last_checked: row.get(5),
                address,
            })
        })
        .collect()
}

// The indexer and node advance independently. A small gap may close while a
// user waits. No stale snapshot is ever accepted, including on the last try.
async fn wait_for_alignment(snapshot: impl Fn() -> serde_json::Value) -> Result<(), String> {
    for attempt in 0..=4 {
        let view = snapshot();
        let result = require_market_chain_truth_ready(&view);
        if result.is_ok()
            || attempt == 4
            || view["mainnet"]["connected"].as_bool() != Some(true)
            || view["mainnet"]["stalled"].as_bool() != Some(false)
            || !matches!(view["mainnet"]["behind_daa"].as_u64(), Some(1..=20))
        {
            return result;
        }
        sleep(Duration::from_millis(150)).await;
    }
    unreachable!()
}

fn match_tickets(
    tickets: &[Ticket],
    outputs: &[RpcUtxosByAddressesEntry],
) -> Result<Vec<bool>, String> {
    let mut by_point = HashMap::new();
    for output in outputs {
        let point = (output.outpoint.transaction_id, output.outpoint.index);
        if by_point.insert(point, output).is_some() {
            return Err("The node returned a duplicate ticket outpoint.".into());
        }
    }
    tickets
        .iter()
        .map(|ticket| {
            let tx = ticket
                .tx
                .parse::<TransactionId>()
                .map_err(|_| "Invalid ticket transaction.")?;
            let index = u32::try_from(ticket.index).map_err(|_| "Invalid ticket output index.")?;
            let Some(output) = by_point.get(&(tx, index)) else {
                return Ok(true);
            };
            if output.utxo_entry.amount != ticket.stake as u64
                || output.utxo_entry.script_public_key != pay_to_address_script(&ticket.address)
                || output
                    .address
                    .as_ref()
                    .is_some_and(|a| a != &ticket.address)
            {
                return Err(
                    "The node output does not match the ticket amount and locking script.".into(),
                );
            }
            Ok(false)
        })
        .collect()
}

async fn store_checks(
    db: &Db,
    tickets: &[Ticket],
    spent: &[bool],
    ready: impl Fn() -> Result<(), String>,
) -> Result<(), String> {
    if spent.len() != tickets.len() {
        return Err("Incomplete ticket observation.".into());
    }
    let mut tx = db
        .begin()
        .await
        .map_err(|_| "Ticket storage unavailable.")?;
    ready()?;
    // Compare the entire observed ticket identity and revision. A late reply
    // must not overwrite a newer check or label a replacement output spent.
    let result = sqlx::query(
        "UPDATE app.market_bids b SET chain_spent=o.spent, chain_spent_checked_at=now()
         FROM unnest($1::text[], $2::bool[], $3::text[], $4::text[], $5::bigint[], $6::bigint[], $7::text[])
             AS o(id, spent, tx, p2sh, idx, stake, previous)
         WHERE b.id=o.id AND b.state='locked' AND b.deploy_tx_id=o.tx AND b.p2sh=o.p2sh
           AND b.deploy_outpoint_index=o.idx AND b.stake_sompi=o.stake
           AND b.chain_spent_checked_at IS NOT DISTINCT FROM o.previous::timestamptz",
    )
    .bind(tickets.iter().map(|t| t.id.as_str()).collect::<Vec<_>>())
    .bind(spent)
    .bind(tickets.iter().map(|t| t.tx.as_str()).collect::<Vec<_>>())
    .bind(tickets.iter().map(|t| t.p2sh.as_str()).collect::<Vec<_>>())
    .bind(tickets.iter().map(|t| t.index).collect::<Vec<_>>())
    .bind(tickets.iter().map(|t| t.stake).collect::<Vec<_>>())
    .bind(tickets.iter().map(|t| t.last_checked.as_deref()).collect::<Vec<_>>())
    .execute(&mut *tx).await.map_err(|_| "Could not update ticket observations.")?;
    if result.rows_affected() != tickets.len() as u64 {
        return Err("A ticket changed while checking the node. Refresh to check again.".into());
    }
    ready()?;
    tx.commit()
        .await
        .map_err(|_| "Ticket observation commit could not be confirmed.".into())
}

pub(super) async fn refresh(db: &Db, market_id: Option<&str>) -> Result<(), String> {
    let limiter = if market_id.is_some() {
        &INTERACTIVE
    } else {
        &BACKGROUND
    };
    let _permit = limiter
        .try_acquire()
        .map_err(|_| "A ticket check is already in progress. Try again shortly.")?;
    timeout(REFRESH_LIMIT, async {
        let tickets = read_tickets(db, market_id).await?;
        if tickets.is_empty() {
            return Ok(());
        }
        let client = INDEXED_NODE
            .get()
            .ok_or("The indexed node is unavailable.")?;
        wait_for_alignment(crate::node_status::snapshot).await?;
        let info = client
            .get_server_info()
            .await
            .map_err(|_| "Could not confirm the ticket network.")?;
        if info.network_id.to_string() != "mainnet" || !info.has_utxo_index || !info.is_synced {
            return Err(
                "Ticket checks require a synchronized mainnet node with its UTXO index.".into(),
            );
        }
        let addresses = tickets
            .iter()
            .map(|t| t.address.clone())
            .collect::<HashSet<_>>();
        let outputs = client
            .get_utxos_by_addresses(addresses.into_iter().collect())
            .await
            .map_err(|_| "Could not check the ticket outputs on mainnet.")?;
        let spent = match_tickets(&tickets, &outputs)?;
        store_checks(db, &tickets, &spent, || {
            if !client.is_connected() {
                return Err("The node disconnected before the ticket check finished.".into());
            }
            require_market_chain_truth_ready(&crate::node_status::snapshot())
        })
        .await
    })
    .await
    .map_err(|_| "Checking the ticket outputs timed out.".to_string())?
}

#[cfg(test)]
mod tests {
    use super::super::tests::{insert_test_market, test_pool};
    use super::*;
    use kaspa_rpc_core::{RpcTransactionOutpoint, RpcUtxoEntry};
    use serde_json::json;
    use std::cell::Cell;

    #[tokio::test(start_paused = true)]
    async fn alignment_is_bounded_and_only_successful_at_the_tip() {
        let polls = Cell::new(0);
        let view = |behind| {
            polls.set(polls.get() + 1);
            json!({"mainnet":{"connected":true,"stalled":false,"behind_daa":behind}})
        };
        wait_for_alignment(|| view(if polls.get() < 2 { 3 } else { 0 }))
            .await
            .unwrap();
        assert_eq!(polls.get(), 3);
        assert!(wait_for_alignment(|| view(1)).await.is_err());
        assert_eq!(polls.get(), 8);
        assert!(wait_for_alignment(|| view(21)).await.is_err());
        assert_eq!(polls.get(), 9);
        let start = tokio::time::Instant::now();
        for bad in [
            json!({"connected":false,"stalled":false,"behind_daa":1}),
            json!({"connected":true,"stalled":true,"behind_daa":1}),
            json!({}),
        ] {
            assert!(wait_for_alignment(|| json!({"mainnet":bad})).await.is_err());
        }
        assert_eq!(start.elapsed(), Duration::ZERO);
    }

    fn ticket(n: u8) -> Ticket {
        let address = Address::new(prefix_for_network("mainnet"), Version::ScriptHash, &[n; 32]);
        Ticket {
            id: format!("ticket-{n}"),
            tx: hex::encode([n; 32]),
            index: n.into(),
            p2sh: address.to_string(),
            stake: 50_000_000,
            last_checked: None,
            address,
        }
    }

    fn output(t: &Ticket) -> RpcUtxosByAddressesEntry {
        RpcUtxosByAddressesEntry {
            address: Some(t.address.clone()),
            outpoint: RpcTransactionOutpoint {
                transaction_id: t.tx.parse().unwrap(),
                index: t.index as u32,
            },
            utxo_entry: RpcUtxoEntry::new(
                t.stake as u64,
                pay_to_address_script(&t.address),
                100,
                false,
            ),
        }
    }

    #[test]
    fn exact_ticket_output_and_amount_are_required_even_in_a_shared_batch() {
        let tickets = [ticket(1), ticket(2)];
        let first = output(&tickets[0]);
        let second = output(&tickets[1]);
        assert_eq!(
            match_tickets(&tickets, &[second.clone(), first.clone()]).unwrap(),
            vec![false, false]
        );
        assert_eq!(
            match_tickets(&tickets, std::slice::from_ref(&second)).unwrap(),
            vec![true, false]
        );
        assert!(match_tickets(&tickets, &[first.clone(), first.clone()]).is_err());
        let mut wrong = first.clone();
        wrong.utxo_entry.amount -= 1;
        assert!(match_tickets(&tickets, &[wrong]).is_err());
        let mut wrong = first.clone();
        wrong.address = second.address.clone();
        assert!(match_tickets(&tickets, &[wrong]).is_err());
        let mut wrong = first;
        wrong.utxo_entry.script_public_key = second.utxo_entry.script_public_key;
        assert!(match_tickets(&tickets, &[wrong]).is_err());
    }

    #[sqlx::test(migrations = false)]
    async fn ticket_batch_aborts_on_race_or_disconnect_and_keeps_stale_reads_unverified(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let db = test_pool(pool_opts, conn_opts).await;
        insert_test_market(&db, "a", "fixture", "funded").await;
        for n in 1..=2 {
            let t = ticket(n);
            sqlx::query("INSERT INTO app.market_bids
              (id, market_id, side, xonly_hex, stake_sompi, state, deploy_tx_id, p2sh, deploy_outpoint_index)
               VALUES ($1,'a',$2,$3,50000000,'locked',$4,$5,$6)")
                .bind(&t.id).bind(i32::from(n - 1)).bind(&t.tx).bind(&t.tx).bind(&t.p2sh).bind(t.index)
                .execute(&db).await.unwrap();
        }
        let tickets = read_tickets(&db, Some("a")).await.unwrap();
        let calls = Cell::new(0);
        let late = store_checks(&db, &tickets, &[true, true], || {
            calls.set(calls.get() + 1);
            if calls.get() > 1 {
                Err("disconnected".into())
            } else {
                Ok(())
            }
        })
        .await;
        assert!(late.is_err());
        assert_eq!(calls.get(), 2);
        let clean = read_tickets(&db, None).await.unwrap();
        assert!(clean.iter().all(|t| t.last_checked.is_none()));
        store_checks(&db, &tickets[0..1], &[true], || Ok(()))
            .await
            .unwrap();
        assert!(store_checks(&db, &tickets, &[false, true], || Ok(()))
            .await
            .is_err());
        let after = read_tickets(&db, Some("a")).await.unwrap();
        assert_eq!(after.iter().filter(|t| t.last_checked.is_some()).count(), 1);
        assert!(sqlx::query_scalar::<_, bool>(
            "SELECT chain_spent FROM app.market_bids WHERE id='ticket-1'"
        )
        .fetch_one(&db)
        .await
        .unwrap());
        store_checks(&db, &after, &[false, false], || Ok(()))
            .await
            .unwrap();

        // Simulate historical/future clock drift and a missing node. An old
        // cached flag cannot enable a refund or make a spent claim.
        for offset in ["-3 minutes", "10 minutes"] {
            sqlx::query(
                "UPDATE app.market_bids SET chain_spent_checked_at=now()+$1::text::interval",
            )
            .bind(offset)
            .execute(&db)
            .await
            .unwrap();
            let index = super::super::list_handler(axum::Extension(db.clone()))
                .await
                .0;
            assert_eq!(index["markets"][0]["ticket_chain_status_verified"], false);
            assert_eq!(index["markets"][0]["has_locked_tickets"], false);
            let market = super::super::load_market(&db, "a").await.unwrap();
            assert_eq!(market["ticket_chain_status_verified"], false);
            assert_eq!(market["bids"][0]["state"], "unverified");
            assert!(market["bids"][0]["chain_spent"].is_null());
        }
    }

    #[sqlx::test(migrations = false)]
    async fn recorded_settlement_needs_matching_finalized_outbox_receipt(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let db = test_pool(pool_opts, conn_opts).await;
        insert_test_market(&db, "market", "settlement-fixture", "settled").await;
        let tx = "54".repeat(32);
        sqlx::query("UPDATE app.markets SET settle_tx_id=$1 WHERE id='market'")
            .bind(&tx)
            .execute(&db)
            .await
            .unwrap();
        for (status, id, expected) in [
            ("absent", tx.clone(), "unverified"),
            ("submitted", tx.clone(), "unverified"),
            ("finalized", "33".repeat(32), "unverified"),
            ("finalized", tx, "settled_on_chain"),
        ] {
            if status != "absent" {
                sqlx::query("INSERT INTO app.market_settlement_outbox
                    (market_id, status, claim_token, claim_expires_at, tx_id, transaction_json,
                     input_outpoints, output_outpoints, winning_side, revealed_secret)
                    VALUES ('market',$1,'fixture',now(),$2,'{}','[{}]','[{}]',0,'fixture')
                    ON CONFLICT (market_id) DO UPDATE SET status=EXCLUDED.status,tx_id=EXCLUDED.tx_id")
                    .bind(status).bind(&id).execute(&db).await.unwrap();
            }
            let index = super::super::list_handler(axum::Extension(db.clone()))
                .await
                .0;
            let detail = super::super::load_market(&db, "market").await.unwrap();
            for row in [&index["markets"][0], &detail] {
                assert_eq!(row["event"]["settlement_state"], expected);
                assert_eq!(row["event"]["publication_section"], "history");
                assert_eq!(row["event"]["buy_actions_enabled"], false);
            }
        }
    }
}
