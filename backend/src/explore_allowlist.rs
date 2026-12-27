//! GET /explore/events: the server-side Explore allowlist.
//!
//! Only covenants that went through the normal Covex flow any person goes through:
//! a deploy record (classification_source = 'deploy-record'), a TERMINAL page published
//! by the deployer (generated_uis.owner_address = covenants.creator_addr, is_published = 1,
//! with HTML or Puck content), still unspent. Covex's own house rooms, creators and room
//! kinds stay out. The test wallet is NOT excluded: its events went through the same flow.
//! Sent with Cache-Control: no-store so Explore always shows the latest state.
//!
//! Generic layer item 5: a bound covenant moves, so its deploy coin is spent while the covenant
//! lives on at a successor coin. A row whose deploy coin is spent still counts while the node shows an
//! unspent coin of the SAME covenant id (app.covenant_current_coin, proven through
//! POST /covenant-coin/:id/observe), checked against the shared node reader for each request. A node that
//! cannot be read drops the row (fail closed). The previous query stays as the fallback.

use axum::http::{header, StatusCode};
use axum::response::IntoResponse;
use axum::routing::get;
use axum::{Extension, Json, Router};
use kaspa_wrpc_client::KaspaRpcClient;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Arc;

use crate::chain_reads::{ChainRead, NodeChain};
use crate::db::Db;
use crate::genesis_record::{coin_json, live_coins, read_current, CurrentCoin};

/// Mirrors frontend/src/lib/houseCovenants.js HOUSE_CREATOR_ADDRESSES.
pub const HOUSE_CREATOR_ADDRESSES: &[&str] = &[
    "kaspa:qzndvzfdmma2q9zce0fszuencaqpjlds5h09xngrhkj0qav92rtzswaygcmk4",
    "kaspa:qzy92k0zrazjjlahckaqlkt00xavrlr6kmms4fxtwm95adrsphmjv2wd2eszv",
    "kaspa:qqqjgag2snma4p3fmyw4j009map06e2m2ykzrhyelvfrzxcrvv3s7fl5x9ewh",
];

/// Mirrors frontend/src/lib/houseCovenants.js HOUSE_COVENANT_IDS, plus the third-party
/// "Test" covenant 343fd0dc that Explore already hides.
pub const HOUSE_COVENANT_IDS: &[&str] = &[
    "25e200bd041340aaa2b7c2f05ac74e749b2670635135e9c68a1355ead0c13991",
    "9e0adfc4b674d88bc990266303d13402eb2c79dd3466be00f11878589fc3d92b",
    "add45ee6e37a2a8afa0967feacbf5d23591e08ea96d426cd6e3f0665fe443724",
    "3fa4bb8b2f8d0bf613eff8e891389d14e9c528137fcb1bcf64b047e0c3ea435d",
    "7a5541c6d9a2dab78d0ac834ceb677a97d2dcea089456749a7d6ab6d7956c53f",
    "84918a3a51eb190604859316de39e2f88bdcee751d7a08dbdb4730adafba6a35",
    "a07fbdbec3c4589303dc2c8f8af68b7aae11df3b8198111e0f02ea7770d4d960",
    "37752a3340e89fe257cb64d33eb001d449f72504d3286ec2e2cee57ef81df2f6",
    "b296139e539a298736131ca983470af44fdaca5c2af4a43e71eb203d67058237",
    "1c4e1c3f7a5c673d98e6b13fb7616f17da2cb08b44458c2f75e340041e54b929",
    "6fedfc58cd64d7147af887cd481958bd3f97c4be5d4f0d965ac944936e2f3779",
    "02fa8e5d680dedeead3d00b6b8a838057c5b8d91f266de451fefdd47deaabc6c",
    "75cd72554f9fe55560fe7a547d6cd8fef23ce3a03540e5f3d723fee069cf411c",
    "06989b50cb9e0b1ebadd87820ed375dc610cab63eaa5466588ca412ecc64bf78",
    "7dcf49a0fef9c4ab545ef14d4d0eafc4fee0d202f027c318127007979d346636",
    "d294126399a145e3d21281f85e8af1d42457fb735ed889320077fe7c27c4fcf1",
    "2a351f689231b3d4895ec7af8cce5eaa52b9fdd250f5f1f65b96438a1743d026",
    "f010c76cf04ac928cfcaa3d359c52047fd53b42c203a1a521a1698586166cd2c",
    "41e94b872c9bab17aadc4f2c9abba248f123709144902c5c1da05014ab811737",
    "db9dfe76b4270411f47bb03d7da2107f5890b6cb4c9fa92a4b2ec9970fe75ba6",
    "100b20f93b35900a1acd37c331f78d1fd015b404c4d67671b046bf98922794be",
    "c758dc803c3689c08603aa6dcf72a71ae80b9576e35f9dfdf4842596dbdc935d",
    "f0e1daba64cd7101eb68beb12d685db164bd4f5b897b50fda71e56433631553f",
    "cdbc5b9dd81b0bfc0b15e63e7dc5319093677f6c23d60e22e1fe3798fc081cf4",
    "554f84fb36e9a504e2d59b87d1f5c234d2f4dc662df3e1243c5eb607abf9c976",
    "343fd0dc12fadc4ab896a7a29dea83e1291b5e1a00c427cbdd5aea27509fe963",
];

pub const HOUSE_KINDS: &[&str] = &[
    "chess_clock",
    "tictactoe_grid",
    "raffle_lucky",
    "raffle_ten",
];

// The generated page and the custody record must describe the same output.
// Support older deploys published with the bare transaction ID only for :0.
// An existing exact terminal document, including a withdrawn one, takes
// precedence over the old alias. Apply this same join to page suppression.
macro_rules! published_deployment {
    () => {
        concat!(
            " FROM app.covenants c
  JOIN app.p2sh_covenants p ON ", crate::db::p2sh_match!("c"),
            "
  JOIN app.generated_uis g ON (
       g.covenant_id = c.tx_id OR (
           p.outpoint_index = 0 AND c.tx_id = p.tx_id || ':0'
           AND p.tx_id ~ '^[0-9a-f]{64}$' AND g.covenant_id = p.tx_id
           AND NOT EXISTS (SELECT 1 FROM app.generated_uis exact_page
                           WHERE exact_page.covenant_id = c.tx_id AND exact_page.tier = 'TERMINAL')))
 WHERE c.classification_source = 'deploy-record'
   AND g.tier = 'TERMINAL' AND g.is_published = 1
   AND g.owner_address = c.creator_addr AND c.creator_addr <> ''"
        )
    };
}
pub(crate) use published_deployment;

const SQL_SELECT: &str = concat!(
    "SELECT DISTINCT ON (c.tx_id) c.tx_id, c.covenant_type, coalesce(p.redeem_kind,''), c.creator_addr,
       coalesce(p.amount_sompi, 0), g.slug, g.revision, c.block_daa_score,
       coalesce(c.genesis_covenant_id,''), (g.ui_html <> ''), (p.spent_tx_id IS NULL), p.outpoint_index",
    published_deployment!(),
    "
   AND (p.spent_tx_id IS NULL OR (c.genesis_covenant_id <> '' AND EXISTS (
          SELECT 1 FROM app.covenant_current_coin cc WHERE cc.covenant_id = c.genesis_covenant_id)))
   AND (g.ui_html <> '' OR (CASE WHEN g.ui_config ~ '^\\s*\\{' THEN
          coalesce(jsonb_array_length(CASE WHEN jsonb_typeof(g.ui_config::jsonb #> '{puck_data,content}') = 'array'
                                           THEN g.ui_config::jsonb #> '{puck_data,content}' END), 0) ELSE 0 END) > 0)
 ORDER BY c.tx_id, g.revision DESC, g.ui_generated_at DESC, g.id DESC"
);

const SQL_LEGACY: &str = concat!(
    "SELECT DISTINCT ON (c.tx_id) c.tx_id, c.covenant_type, coalesce(p.redeem_kind,''), c.creator_addr,
       coalesce(p.amount_sompi, 0), g.slug, g.revision, c.block_daa_score,
       coalesce(c.genesis_covenant_id,''), (g.ui_html <> ''), p.outpoint_index",
    published_deployment!(),
    "
   AND p.spent_tx_id IS NULL
   AND (g.ui_html <> '' OR (CASE WHEN g.ui_config ~ '^\\s*\\{' THEN
          coalesce(jsonb_array_length(CASE WHEN jsonb_typeof(g.ui_config::jsonb #> '{puck_data,content}') = 'array'
                                           THEN g.ui_config::jsonb #> '{puck_data,content}' END), 0) ELSE 0 END) > 0)
 ORDER BY c.tx_id, g.revision DESC, g.ui_generated_at DESC, g.id DESC"
);

pub fn is_house(tx_id: &str, creator: &str, kind: &str, covenant_type: &str) -> bool {
    let bare = tx_id
        .split(':')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let kind = kind.split(':').next().unwrap_or("").to_ascii_lowercase();
    let ctype = covenant_type.to_ascii_lowercase();
    HOUSE_COVENANT_IDS.contains(&bare.as_str())
        || HOUSE_CREATOR_ADDRESSES.contains(&creator.trim())
        || HOUSE_KINDS.contains(&kind.as_str())
        || ctype.contains("chess_clock")
        || ctype.contains("tictactoe")
        || ctype.contains("raffle")
        || kind.starts_with("raffle")
}

pub fn routes() -> Router {
    Router::new().route("/explore/events", get(handler))
}

type ExploreRow = (
    String,
    String,
    String,
    String,
    i64,
    String,
    i64,
    i64,
    String,
    bool,
    bool,
    i64,
);
type LegacyRow = (
    String,
    String,
    String,
    String,
    i64,
    String,
    i64,
    i64,
    String,
    bool,
    i64,
);

/// A row counts while its deploy coin is unspent (the rule before item 5), or while the node shows
/// an unspent coin of its covenant id (item 5). `live` holds only coins the node showed unspent
/// during this very request.
pub fn row_counts(
    deploy_unspent: bool,
    genesis_id: &str,
    live: &HashMap<String, CurrentCoin>,
) -> bool {
    deploy_unspent || (!genesis_id.is_empty() && live.contains_key(genesis_id))
}

pub fn build_events(rows: Vec<ExploreRow>, live: &HashMap<String, CurrentCoin>) -> Vec<Value> {
    rows.into_iter()
        .filter(|r| !is_house(&r.0, &r.3, &r.2, &r.1))
        .filter(|r| row_counts(r.10, &r.8, live))
        .map(|r| {
            let followed = if r.10 { None } else { live.get(&r.8) };
            json!({
                "tx_id": r.0, "outpoint_index": r.11, "covenant_type": r.1, "redeem_kind": r.2, "creator_addr": r.3,
                "amount_sompi": r.4, "slug": r.5, "revision": r.6, "block_daa_score": r.7,
                "genesis_covenant_id": if r.8.is_empty() { Value::Null } else { json!(r.8) },
                "page": if r.9 { "html" } else { "puck" },
                "current_coin": followed.map(|c| coin_json(c, Some(true))),
            })
        })
        .collect()
}

async fn live_for(
    db: &Db,
    chain: &dyn ChainRead,
    rows: &[ExploreRow],
) -> HashMap<String, CurrentCoin> {
    let mut coins = Vec::new();
    for r in rows.iter().filter(|r| !r.10 && !r.8.is_empty()) {
        if let Ok(Some(c)) = read_current(db, &r.8).await {
            coins.push(c);
        }
    }
    live_coins(chain, coins).await
}

async fn handler(
    Extension(db): Extension<Db>,
    Extension(client): Extension<Arc<KaspaRpcClient>>,
) -> impl IntoResponse {
    let no_store = [(header::CACHE_CONTROL, "no-store")];
    let rule = "deploy-record + TERMINAL page published by the deployer + an unspent coin of the covenant, no house rooms";
    let followed = match crate::genesis_record::ensure_store(&db).await {
        Ok(()) => sqlx::query_as::<_, ExploreRow>(SQL_SELECT)
            .fetch_all(&db)
            .await
            .map_err(|e| e.to_string()),
        Err(e) => Err(e),
    };
    match followed {
        Ok(rows) => {
            let live = live_for(&db, &NodeChain(client), &rows).await;
            let events = build_events(rows, &live);
            return (
                StatusCode::OK,
                no_store,
                Json(
                    json!({ "success": true, "rule": rule, "coin_rule": "covenant-id", "events": events }),
                ),
            );
        }
        Err(e) => tracing::warn!(
            "explore allowlist: current coin query failed, using the deploy coin rule: {e}"
        ),
    }
    let rows = sqlx::query_as::<_, LegacyRow>(SQL_LEGACY)
        .fetch_all(&db)
        .await;
    match rows {
        Ok(rows) => {
            let rows = rows
                .into_iter()
                .map(|r| (r.0, r.1, r.2, r.3, r.4, r.5, r.6, r.7, r.8, r.9, true, r.10))
                .collect();
            let events = build_events(rows, &HashMap::new());
            (
                StatusCode::OK,
                no_store,
                Json(
                    json!({ "success": true, "rule": rule, "coin_rule": "deploy-coin", "events": events }),
                ),
            )
        }
        Err(e) => (
            StatusCode::SERVICE_UNAVAILABLE,
            no_store,
            Json(json!({ "success": false, "error": format!("storage unavailable: {e}") })),
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn house_rows_are_dropped_and_the_test_wallet_stays() {
        let tw = "kaspa:qrmft2yka0q9h2ajvf3u9q4mhrtjds89gx86wu5c6uyhwv29uh9wkx3aekhwm";
        assert!(!is_house(
            "2b20f536627a7554be076f6bc81705fdfa8e61a4d0e5c708577be6a3e4b5ed22:0",
            tw,
            "singlesig",
            "p2sh-singlesig"
        ));
        assert!(!is_house(
            "725ffa3076d999dcf5521e2934f612b17a6be8ad09fafe6c86ddd2f9a33e9f2e",
            tw,
            "hashlock",
            "p2sh-hashlock"
        ));
        assert!(is_house(
            "25e200bd041340aaa2b7c2f05ac74e749b2670635135e9c68a1355ead0c13991:0",
            tw,
            "silverscript",
            "x"
        ));
        assert!(is_house(
            "aa:0",
            HOUSE_CREATOR_ADDRESSES[0],
            "singlesig",
            "x"
        ));
        assert!(is_house("aa:0", tw, "chess_clock", "x"));
        assert!(is_house("aa:0", tw, "raffle_ten:5", "x"));
        assert!(is_house("aa:0", tw, "singlesig", "p2sh-tictactoe_grid"));
        assert!(is_house(
            "343FD0DC12fadc4ab896a7a29dea83e1291b5e1a00c427cbdd5aea27509fe963:0",
            "kaspa:qpt",
            "singlesig",
            "x"
        ));
    }

    fn row(tx: &str, gid: &str, deploy_unspent: bool) -> ExploreRow {
        let tw = "kaspa:qrmft2yka0q9h2ajvf3u9q4mhrtjds89gx86wu5c6uyhwv29uh9wkx3aekhwm".to_string();
        (
            tx.to_string(),
            "p2sh-bound_genesis".into(),
            "bound_genesis".into(),
            tw,
            100,
            "s".into(),
            1,
            5,
            gid.to_string(),
            false,
            deploy_unspent,
            0,
        )
    }

    fn coin(gid: &str) -> CurrentCoin {
        CurrentCoin {
            covenant_id: gid.into(),
            tx_id: "bb".repeat(32),
            index: 0,
            redeem_hex: "51".into(),
            address: "kaspa:x".into(),
            value_sompi: 7,
        }
    }

    #[test]
    fn a_covenant_follows_its_id_past_the_spent_deploy_coin() {
        let gid = "cd".repeat(32);
        let mut live = HashMap::new();
        // deploy coin spent, no live coin of the id: gone (item 5 does not resurrect it)
        assert!(build_events(vec![row("aa:0", &gid, false)], &live).is_empty());
        // deploy coin spent, node shows an unspent coin of the same id: stays, with the coin named
        live.insert(gid.clone(), coin(&gid));
        let ev = build_events(vec![row("aa:0", &gid, false)], &live);
        assert_eq!(ev.len(), 1);
        assert_eq!(ev[0]["current_coin"]["value_sompi"], 7);
        assert_eq!(ev[0]["current_coin"]["unspent"], true);
        // deploy coin still unspent: stays as before, no followed coin
        let ev = build_events(vec![row("aa:0", &gid, true)], &HashMap::new());
        assert_eq!(ev.len(), 1);
        assert!(ev[0]["current_coin"].is_null());
        // a live coin of ANOTHER id never keeps a row
        let other = "ef".repeat(32);
        assert!(build_events(vec![row("aa:0", &other, false)], &live).is_empty());
        // a row with no genesis id cannot follow anything
        assert!(build_events(vec![row("aa:0", "", false)], &live).is_empty());
    }

    #[test]
    fn house_rows_stay_out_even_when_they_have_a_live_coin() {
        let gid = "cd".repeat(32);
        let mut live = HashMap::new();
        live.insert(gid.clone(), coin(&gid));
        let mut r = row(
            "25e200bd041340aaa2b7c2f05ac74e749b2670635135e9c68a1355ead0c13991:0",
            &gid,
            false,
        );
        r.3 = "kaspa:qrmft2yka0q9h2ajvf3u9q4mhrtjds89gx86wu5c6uyhwv29uh9wkx3aekhwm".into();
        assert!(build_events(vec![r], &live).is_empty());
    }

    #[sqlx::test(migrations = false)]
    async fn published_pages_bind_the_stored_output_and_network_in_both_queries(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = pool_opts
            .max_connections(1)
            .connect_with(conn_opts.options([("search_path", "app,public")]))
            .await
            .unwrap();
        sqlx::query("CREATE SCHEMA IF NOT EXISTS app")
            .execute(&pool)
            .await
            .unwrap();
        crate::db::apply_test_migrations(&pool).await;
        sqlx::query(crate::genesis_record::DDL)
            .execute(&pool)
            .await
            .unwrap();

        // One nonzero deployment, a sibling, and an unrelated high-revision
        // bare page. Only the exact published page can speak for output 7.
        sqlx::query(
            "INSERT INTO app.covenants(tx_id, address, creator_addr, network, classification_source)
             SELECT repeat('a',64) || suffix, 'test', 'creator', 'mainnet-1', 'deploy-record'
               FROM (VALUES (':0'), (':7'), (':07')) AS outputs(suffix)",
        ).execute(&pool).await.unwrap();
        sqlx::query(
            "INSERT INTO app.p2sh_covenants(tx_id, network, p2sh_address, redeem_script_hex, redeem_kind,
                    amount_sompi, outpoint_index, owner_addr, created_at)
             VALUES (repeat('a',64), 'mainnet', 'test', '51', 'kind', 1, 7, 'creator', 1)",
        ).execute(&pool).await.unwrap();
        sqlx::query(
            "INSERT INTO app.generated_uis(covenant_id,owner_address,tier,ui_html,slug,revision)
             VALUES (repeat('a',64), 'creator','TERMINAL','old','legacy',99),
                    (repeat('a',64)||':7', 'creator','TERMINAL','exact','matched',1)",
        )
        .execute(&pool)
        .await
        .unwrap();
        let followed = || sqlx::query_as::<_, ExploreRow>(SQL_SELECT).fetch_all(&pool);
        let legacy = || sqlx::query_as::<_, LegacyRow>(SQL_LEGACY).fetch_all(&pool);
        let rows = followed().await.unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].0, format!("{}:7", "a".repeat(64)));
        assert_eq!(rows[0].5, "matched");
        assert_eq!(build_events(rows, &HashMap::new())[0]["outpoint_index"], 7);
        let old = legacy().await.unwrap();
        assert_eq!(old.len(), 1);
        assert_eq!(old[0].5, "matched");
        assert_eq!(old[0].10, 7);

        sqlx::query("UPDATE app.generated_uis SET is_published=0 WHERE slug='matched'")
            .execute(&pool)
            .await
            .unwrap();
        assert!(followed().await.unwrap().is_empty());
        assert!(legacy().await.unwrap().is_empty());
        // Output zero can still use a genuinely historical bare page.
        sqlx::query("UPDATE app.p2sh_covenants SET outpoint_index=0")
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(followed().await.unwrap()[0].5, "legacy");
        assert_eq!(legacy().await.unwrap()[0].10, 0);
        for (network, index) in [
            ("testnet-12", 0i64),
            ("mainnet", -1),
            ("mainnet", 4294967296),
        ] {
            sqlx::query("UPDATE app.p2sh_covenants SET network=$1, outpoint_index=$2")
                .bind(network)
                .bind(index)
                .execute(&pool)
                .await
                .unwrap();
            assert!(followed().await.unwrap().is_empty());
            assert!(legacy().await.unwrap().is_empty());
        }
    }

    #[test]
    fn the_followed_query_keeps_the_legacy_filters() {
        for needle in [
            "classification_source = 'deploy-record'",
            "g.tier = 'TERMINAL' AND g.is_published = 1",
            "g.owner_address = c.creator_addr",
            "app.covenant_current_coin",
            "(p.spent_tx_id IS NULL)",
        ] {
            assert!(SQL_SELECT.contains(needle), "{needle}");
        }
        assert!(SQL_LEGACY.contains("AND p.spent_tx_id IS NULL"));
    }
}
