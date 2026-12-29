//! Migrated, synthetic read models. This probe cannot consume DATABASE_URL.
//! Run with scripts/feature-evidence/api_more_indexed.py in an isolated
//! network namespace with a new private Unix-socket cluster for each run.
use super::{fields, record, write, Report, Service};
use crate::db::Db;
use serde_json::{json, Value};
use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use std::env;
use std::fs;
use std::path::Path;
use std::process::Command;

const TEST: &str = "api_probe::indexed::indexed_outcomes";
const RUN: &str = "COVEX_INDEXED_FIXTURE";
const PORT: u16 = 58945;
const PERIOD: i64 = 30 * 24 * 60 * 60;

fn local_address(byte: u8) -> String {
    // All-ones and similar x coordinates are invalid public keys. They are
    // valid address encodings to exercise the parser without any keys.
    use kaspa_addresses::{Address, Prefix, Version};
    Address::new(Prefix::Mainnet, Version::PubKey, &[byte; 32]).to_string()
}

async fn connect(socket: &Path, token: &str, user: &str) -> Db {
    let opts = PgConnectOptions::new()
        .socket(socket)
        .port(PORT)
        .username(user)
        .database("postgres")
        .options([("search_path", "app,public")]);
    let pool = PgPoolOptions::new()
        .min_connections(1)
        .max_connections(2)
        .connect_with(opts)
        .await
        .unwrap();
    let identity: (String, String, String, bool, String) = sqlx::query_as(
        "SELECT current_setting('cluster_name'), current_user::text, current_database()::text,
         inet_server_addr() IS NULL, current_setting('listen_addresses')",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        identity,
        (
            token.to_owned(),
            user.to_owned(),
            "postgres".to_owned(),
            true,
            String::new()
        )
    );
    pool
}

fn service(db: &Db) -> Service {
    Service(crate::app_router(
        db.clone(),
        crate::wrpc::direct_client("ws://127.0.0.1:1").unwrap(),
    ))
}

fn current_time() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs() as i64
}

async fn partial_failure(db: &Db, socket: &Path, token: &str, address: &str) -> Value {
    // A readable payments fallback must never turn an unreadable membership
    // record into an apparently verified Free plan.
    sqlx::raw_sql(
        "CREATE ROLE partial_reads LOGIN;
         GRANT USAGE ON SCHEMA app TO partial_reads;
         GRANT SELECT ON app.payments TO partial_reads;",
    )
    .execute(db)
    .await
    .unwrap();
    let limited = connect(socket, token, "partial_reads").await;
    assert!(sqlx::query("SELECT tier FROM app.accounts")
        .fetch_all(&limited)
        .await
        .is_err());
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM app.payments")
        .fetch_one(&limited)
        .await
        .unwrap();
    assert_eq!(count, 0);
    let api = service(&limited);
    let path = format!("/platform/storage?address={address}&network=mainnet");
    let storage = api.send("GET", &path, Value::Null, "").await;
    let status = api
        .get(&format!("/paid-status?address={address}&network=mainnet"))
        .await;
    let claims = fields(
        &status,
        &[
            "highest_tier",
            "status",
            "lapsed_tier",
            "expires_at",
            "renewal",
        ],
    );
    let capacity = api
        .call(
            "GET",
            &format!("/deploy-capacity?address={address}&network=mainnet"),
            Value::Null,
            "",
            503,
        )
        .await
        .json();
    let session = api
        .call(
            "POST",
            "/auth-session",
            json!({"address":address,"network":"mainnet"}),
            "",
            503,
        )
        .await
        .json();
    assert!(session["token"].is_null());
    // The local role cannot read tokens. A failed lookup must be
    // distinguishable from a successful lookup finding no such token.
    let consume = api
        .call(
            "POST",
            "/auth-session/consume",
            json!({"token":"synthetic-read-failure"}),
            "",
            503,
        )
        .await;
    let unavailable = consume.json();
    assert_eq!(unavailable["consumed"], false);
    assert_eq!(unavailable["status"], "unavailable");
    assert_eq!(
        unavailable["error"],
        "Deployment access could not be verified. Check your credit balance before retrying."
    );
    assert_eq!(unavailable.as_object().unwrap().len(), 3);
    assert!(crate::db::can_deploy(&limited, address, "mainnet")
        .await
        .is_err());
    limited.close().await;
    assert_eq!(
        storage.status,
        503,
        "unreadable accounts produced storage={} paid={claims}",
        storage.json()
    );
    assert_eq!(status["status"], "unavailable");
    assert_eq!(status["error"], "paid status is temporarily unavailable");
    assert_eq!(storage.json()["error"], "tier_unavailable");
    for response in [&capacity, &session] {
        assert!(response["error"]
            .as_str()
            .is_some_and(|s| !s.trim().is_empty()));
        assert_eq!(response["address"], address);
        assert_eq!(response["network"], "mainnet");
        for key in [
            "tier",
            "deployments_remaining",
            "deployments_used",
            "max_deployments",
            "deployments_exhausted",
        ] {
            assert!(response.get(key).is_none());
        }
    }
    assert_eq!(capacity["can_deploy"], false);
    assert_eq!(capacity["status"], "unavailable");
    assert_eq!(session["tier_status"], "unavailable");
    json!({"membership":claims,"storage":storage.failure(),
        "consume":{"http":consume.status,"consumed":unavailable["consumed"],"status":unavailable["status"]},
        "capacity":fields(&capacity,&["status","can_deploy"]),"session":fields(&session,&["token","tier_status"])})
}

// Two legitimate reviews can overlap before the final paid credit is used.
// Keep each generated, throwaway test token local to this function.
async fn final_credit(
    db: &Db,
    api: &Service,
    address: &str,
    expiry: i64,
    report: &mut Report,
) -> Value {
    sqlx::query("UPDATE app.accounts SET deployments_used=7 WHERE address=$1")
        .bind(address)
        .execute(db)
        .await
        .unwrap();
    let issue = json!({"address":address,"network":"mainnet"});
    let first = api
        .call("POST", "/auth-session", issue.clone(), "", 200)
        .await
        .json();
    let second = api
        .call("POST", "/auth-session", issue.clone(), "", 200)
        .await
        .json();
    for answer in [&first, &second] {
        assert!(answer["token"].as_str().is_some_and(|s| s.len() == 64));
        assert_eq!(answer["tier_status"], "active");
        assert_eq!(answer["tier"], "PRO");
        assert_eq!(answer["tier_expires_at"], expiry);
    }
    assert!(first["token"] != second["token"]);
    let consume = |token: &Value| {
        api.call(
            "POST",
            "/auth-session/consume",
            json!({"token":token}),
            "",
            200,
        )
    };
    let used = consume(&first["token"]).await.json();
    let repeated = consume(&first["token"]).await.json();
    let other = consume(&second["token"]).await.json();
    let counts: (i64, i64) = sqlx::query_as(
        "SELECT max_deployments,deployments_used FROM app.accounts WHERE address=$1",
    )
    .bind(address)
    .fetch_one(db)
    .await
    .unwrap();
    assert_eq!(used["consumed"], true);
    assert_eq!(used["deployments_remaining"], 0);
    assert_eq!(repeated["consumed"], false);
    assert!(
        other["consumed"] == false && counts == (8, 8),
        "two reviews of the last credit yielded consumed={} and consumed={}, allowed={}, used={}",
        used["consumed"],
        other["consumed"],
        counts.0,
        counts.1
    );
    let exhausted = api
        .call("POST", "/auth-session", issue, "", 200)
        .await
        .json();
    assert!(exhausted["token"].is_null());
    assert_eq!(exhausted["tier_status"], "active");
    assert_eq!(exhausted["tier"], "PRO");
    assert_eq!(exhausted["tier_expires_at"], expiry);
    record(
        report,
        "POST /auth-session/consume",
        used,
        json!({"repeat":repeated["consumed"],"other":other["consumed"],
               "limit":counts.0,"used":counts.1}),
    );
    json!({"issued":fields(&first,&["address","network","tier","tier_status","expires_in_secs"]),
           "exhausted":fields(&exhausted,&["token","tier","tier_status","deployments_exhausted"])})
}

async fn memberships(db: &Db, api: &Service, report: &mut Report, socket: &Path, token: &str) {
    let address = local_address(255);
    let paid = format!("/paid-status?address={address}&network=mainnet");
    let usage = format!("/platform/storage?address={address}&network=mainnet");
    let capacity = format!("/deploy-capacity?address={address}&network=mainnet");
    let free = api.get(&usage).await;
    let fresh = api.get(&paid).await;
    let before = api.get(&capacity).await;
    let paid_at = current_time() - 86_400;
    let expiry = paid_at + PERIOD;
    sqlx::query(
        "INSERT INTO app.accounts (address,tier,paid_at,expires_at,max_deployments,deployments_used,network)
         VALUES ($1,'PRO',$2,$3,8,2,'mainnet')"
    ).bind(&address).bind(paid_at).bind(expiry).execute(db).await.unwrap();
    let mut active = api.get(&usage).await;
    let start = current_time();
    let verified = api.get(&paid).await;
    let end = current_time();
    assert_eq!(verified["address"], address);
    assert_eq!(verified["network"], "mainnet");
    assert_eq!(verified["paid_at"], paid_at);
    assert_eq!(verified["expires_at"], expiry);
    assert_eq!(active["expires_at"], expiry);
    assert!(
        (expiry - end..=expiry - start).contains(&verified["expires_in_secs"].as_i64().unwrap())
    );
    active.as_object_mut().unwrap().remove("expires_at");
    let available = api.get(&capacity).await;
    assert_eq!(available["address"], address);
    let auth = final_credit(db, api, &address, expiry, report).await;
    let failed = partial_failure(db, socket, token, &address).await;
    report.get_mut("api:POST /auth-session/consume").unwrap()["negative"]["failed"] =
        failed["consume"].clone();
    record(
        report,
        "GET /deploy-capacity",
        available,
        json!({"none":before,"failed":failed["capacity"]}),
    );
    let ended = paid_at;
    sqlx::query("UPDATE app.accounts SET paid_at=$1,expires_at=$2 WHERE address=$3")
        .bind(ended - PERIOD)
        .bind(ended)
        .bind(&address)
        .execute(db)
        .await
        .unwrap();
    let mut lapsed = api.get(&usage).await;
    let over = api.get(&paid).await;
    let expired = api
        .call(
            "POST",
            "/auth-session",
            json!({"address":address,"network":"mainnet"}),
            "",
            200,
        )
        .await
        .json();
    assert!(expired["token"].is_null());
    assert_eq!(expired["tier_status"], "lapsed");
    assert_eq!(expired["tier_expires_at"], ended);
    record(
        report,
        "POST /auth-session",
        auth["issued"].clone(),
        json!({
            "exhausted":auth["exhausted"],"failed":failed["session"],
            "expired":fields(&expired,&["token","tier","tier_status","deployments_exhausted"])
        }),
    );
    assert_eq!(lapsed["expires_at"], ended);
    assert_eq!(over["expires_at"], ended);
    assert_eq!(over["paid_at"], ended - PERIOD);
    assert_eq!(over["expires_in_secs"], 0);
    lapsed.as_object_mut().unwrap().remove("expires_at");
    let pick = |v: &Value| {
        fields(
            v,
            &[
                "highest_tier",
                "status",
                "lapsed_tier",
                "validity_secs",
                "network",
            ],
        )
    };
    let wrong = api
        .get(&format!(
            "/paid-status?address={address}&network=testnet-12"
        ))
        .await;
    record(
        report,
        "GET /paid-status",
        json!({"free":pick(&fresh),"active":pick(&verified)}),
        json!({"expired":pick(&over),"failed":failed["membership"],"wrong":wrong}),
    );
    record(
        report,
        "GET /platform/storage",
        json!({"free":free,"active":active}),
        json!({"expired":lapsed,"failed":failed["storage"]}),
    );
}

// Stored accounting fixtures only. There is no transaction, wallet, chain
// or valid destination associated with these records.
async fn payment_fallback(db: &Db, api: &Service, report: &mut Report) {
    let tx = "93".repeat(32);
    let intent = "readfixture";
    let beneficiary = local_address(0);
    let payment = format!("/tier-payments/{tx}");
    let tag = format!("/tier-intents/{intent}");
    let treasury = "offline-fixture-treasury";
    crate::tier_intent::set_context(treasury, "mainnet");
    let waiting = api.get(&payment).await;
    assert_eq!(waiting["status"], "waiting");
    sqlx::query(
        "INSERT INTO app.tier_tags (intent_id,beneficiary,network,tier,base_sompi,amount_sompi,created_at,created_daa)
         VALUES ($1,$2,'mainnet','BUILDER',325000000,325012345,101,9900)"
    ).bind(intent).bind(&beneficiary).execute(db).await.unwrap();
    // A display marker alone, even if its status says paid, is not credit.
    sqlx::query(
        "INSERT INTO app.tier_tag_payments (tx_id,intent_id,payer,amount_sompi,block_daa,confirmations,status,seen_at)
         VALUES ($1,$2,'offline-fixture-payer',325012345,9910,4,'paid',111)"
    ).bind(&tx).bind(intent).execute(db).await.unwrap();
    let seen = api.get(&payment).await;
    let marked = api.get(&tag).await;
    for response in [&seen, &marked] {
        assert_eq!(response["status"], "seen");
        assert_eq!(response["confirmations"], 4);
    }
    let paid_at = current_time() - 300;
    sqlx::query(
        "INSERT INTO app.payments(tx_id,from_address,to_address,network,tier,amount_sompi,confirmations,status,timestamp)
         VALUES ($1,$2,$3,'mainnet','BUILDER',325012345,8,'confirmed',$4)"
    ).bind(&tx).bind(&beneficiary).bind(treasury).bind(paid_at).execute(db).await.unwrap();
    let credited = api.get(&payment).await;
    let mut confirmed = api.get(&tag).await;
    assert_eq!(credited["status"], "confirmed");
    assert_eq!(confirmed["status"], "confirmed");
    assert!(confirmed
        .as_object_mut()
        .unwrap()
        .remove("as_of")
        .unwrap()
        .as_i64()
        .is_some_and(|v| v >= paid_at));
    assert!(!confirmed
        .as_object_mut()
        .unwrap()
        .remove("how")
        .unwrap()
        .as_str()
        .unwrap()
        .is_empty());
    let future = api.get(&format!("{tag}?since=112")).await;
    let pick = |v: &Value| {
        fields(
            v,
            &[
                "status",
                "paid_count",
                "confirmations",
                "required_confirmations",
                "payer",
                "tx_id",
            ],
        )
    };
    record(
        report,
        "GET /tier-intents/:id",
        confirmed,
        json!({"marker":pick(&marked),"earlier":pick(&future)}),
    );
    record(
        report,
        "GET /tier-payments/:tx_id",
        credited,
        json!({"waiting":waiting,"marker":seen}),
    );

    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM app.accounts WHERE address=$1")
        .bind(&beneficiary)
        .fetch_one(db)
        .await
        .unwrap();
    assert_eq!(count, 0);
    for direct in [false, true] {
        if direct {
            sqlx::query(
                "INSERT INTO app.accounts (address,tier,network) VALUES ($1,'FREE','mainnet')",
            )
            .bind(&beneficiary)
            .execute(db)
            .await
            .unwrap();
        }
        let status = api
            .get(&format!("/paid-status?address={beneficiary}"))
            .await;
        let usage = api
            .get(&format!("/platform/storage?address={beneficiary}"))
            .await;
        assert_eq!(status["status"], "active");
        assert_eq!(status["highest_tier"], "BUILDER");
        assert_eq!(status["paid_at"], paid_at);
        assert_eq!(status["expires_at"], paid_at + PERIOD);
        assert_eq!(usage["tier"], "BUILDER");
        assert_eq!(usage["paid_status"], "active");
        assert_eq!(usage["quota_bytes"], 25_000_000);
        assert_eq!(usage["expires_at"], paid_at + PERIOD);
        let case = if direct { "free_account" } else { "no_account" };
        report.get_mut("api:GET /paid-status").unwrap()["positive"][case] =
            fields(&status, &["status", "highest_tier", "validity_secs"]);
        report.get_mut("api:GET /platform/storage").unwrap()["positive"][case] =
            fields(&usage, &["paid_status", "tier", "quota_bytes"]);
    }
}

// An existing creator deployment at a nonzero output, one older event and
// one unrelated record. No fixture has a spendable input or signing secret.
async fn creator_rows(db: &Db, owner: &str) {
    sqlx::query(
        "INSERT INTO app.covenants (
        tx_id,address,creator_addr,amount_kaspa,deploy_amount_sompi,network,classification_source,
        covenant_type,description,block_daa_score,timestamp)
        VALUES (repeat('8',64)||':7','fixture-lock',$1,6.50012345,650012345,
        'mainnet','deploy-record','Field & record','Independent report',500008811,101)",
    )
    .bind(owner)
    .execute(db)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO app.p2sh_covenants (
        tx_id,network,p2sh_address,redeem_script_hex,redeem_kind,amount_sompi,
        outpoint_index,owner_addr,created_at)
        VALUES (repeat('8',64),'mainnet','fixture-lock','00','demo',650012345,7,$1,101)",
    )
    .bind(owner)
    .execute(db)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO app.generated_uis (
        covenant_id,owner_address,tier,ui_html,ui_config,slug,revision,content_digest)
        VALUES (repeat('8',64)||':7',$1,'TERMINAL','<h1>Field report</h1>',
        '{\"theme\":\"mint\"}','field-report',3,repeat('9',64))",
    )
    .bind(owner)
    .execute(db)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO app.events(event_type,covenant_id,network,amount_kaspa,detail,timestamp)
        VALUES ('created',repeat('8',64)||':7','mainnet',6.50012345,'Created locally',102),
               ('updated',repeat('8',64)||':7','mainnet',0,'Page updated',103),
               ('other',repeat('f',64),'mainnet',1,'Unrelated',104)",
    )
    .execute(db)
    .await
    .unwrap();
}

fn metadata(reply: super::Reply) -> Value {
    assert_eq!(reply.headers["content-type"], "text/html; charset=utf-8");
    let html = String::from_utf8(reply.bytes).unwrap();
    let attr = |prefix: &str| {
        let (_, value) = html.split_once(prefix).unwrap();
        assert!(!value.contains(prefix));
        value.split_once('"').unwrap().0.to_string()
    };
    let url = attr("<link rel=\"canonical\" href=\"");
    let title = attr("<meta property=\"og:title\" content=\"");
    let image = attr("<meta property=\"og:image\" content=\"");
    assert_eq!(attr("<meta property=\"og:url\" content=\""), url);
    assert_eq!(attr("<meta name=\"twitter:image\" content=\""), image);
    assert_eq!(attr("<meta name=\"twitter:title\" content=\""), title);
    assert!(!html.contains("Field & record"));
    json!({"title":title,"canonical":url,"image":image})
}

async fn sharing(api: &Service, report: &mut Report, id: &str) {
    let known = format!("/og/covenant/{id}");
    let missing = "ff".repeat(32);
    let unknown = format!("/og/covenant/{missing}");
    let event = api.call("GET", &known, Value::Null, "", 200).await;
    let fallback = api.call("GET", &unknown, Value::Null, "", 200).await;
    record(
        report,
        "GET /og/covenant/:covenant_id",
        metadata(event),
        metadata(fallback),
    );
    let image = api
        .call("GET", &format!("/og-card/{id}"), Value::Null, "", 200)
        .await;
    let png = resvg::tiny_skia::Pixmap::decode_png(&image.bytes).unwrap();
    let first = png.pixels()[0];
    assert!(
        png.pixels()
            .iter()
            .filter(|p| **p != first && p.alpha() > 0)
            .count()
            > 1000
    );
    let absent = api
        .call("GET", &format!("/og-card/{missing}"), Value::Null, "", 307)
        .await;
    record(
        report,
        "GET /og-card/:covenant_id",
        json!({
            "width":png.width(),"height":png.height(),"type":image.headers["content-type"].to_str().unwrap()
        }),
        json!({"status":absent.status,"to":absent.headers["location"].to_str().unwrap()}),
    );
}

async fn activity(api: &Service, report: &mut Report, owner: &str, id: &str) {
    let url = format!("/events?address={owner}&network=mainnet&limit=1");
    let first = api.get(&url).await;
    let next = first["next_before_id"].as_str().unwrap();
    let second = api.get(&format!("{url}&before_id={next}")).await;
    let conflict = api
        .call(
            "GET",
            &format!("{url}&before_id={next}&offset=1"),
            Value::Null,
            "",
            400,
        )
        .await;
    record(
        report,
        "GET /events",
        json!({"latest":first,"earlier":second}),
        conflict.json(),
    );
    let actions = api.get(&format!("/covenants/{id}/actions")).await;
    let empty = api
        .get(&format!("/covenants/{}/actions", "fe".repeat(32)))
        .await;
    record(
        report,
        "GET /covenants/:covenant_id/actions",
        actions,
        empty,
    );
}

async fn indexed_reads(db: &Db, api: &Service, report: &mut Report) {
    let owner = local_address(255);
    let id = format!("{}:7", "8".repeat(64));
    let missing = "fe".repeat(32);
    creator_rows(db, &owner).await;
    activity(api, report, &owner, &id).await;
    sharing(api, report, &id).await;
    let explore = api.get("/explore/events").await;
    let visible = fields(&explore, &["success", "events", "coin_rule"]);
    let config = api.get(&format!("/terminal-config/{id}")).await;
    let no_page = api.get(&format!("/terminal-config/{missing}")).await;
    record(report, "GET /terminal-config/:covenant_id", config, no_page);
    let portfolio_url = format!("/address/{owner}?network=mainnet");
    let portfolio = api.get(&portfolio_url).await;
    let revision = portfolio["portfolio_revision"].as_str().unwrap();
    assert_eq!(revision.len(), 64);
    assert_eq!(
        api.get(&format!("{portfolio_url}&portfolio_revision={revision}"))
            .await,
        portfolio
    );
    let changed = api
        .call(
            "GET",
            &format!("{portfolio_url}&portfolio_revision={}", "0".repeat(64)),
            Value::Null,
            "",
            409,
        )
        .await;
    record(
        report,
        "GET /address/:addr",
        fields(
            &portfolio,
            &[
                "address",
                "total_covenants",
                "summary_scope",
                "paid_covenants",
                "value_at_deploy_kas",
                "verified_balance_kas",
                "funded_covenants",
                "unverified_covenants",
            ],
        ),
        changed.json(),
    );
    let claims = api.get(&format!("/address/{owner}/claimed")).await;
    let names_path = format!("/profile/{owner}/names");
    let unnamed = api.get(&names_path).await;
    crate::db::set_display_name(db, &owner, "Field reader", "mainnet")
        .await
        .unwrap();
    let named = api.get(&names_path).await;
    record(report, "GET /profile/:address/names", named, unnamed);

    let page = api
        .get(&format!(
            "/covenants?creator={owner}&network=mainnet&limit=5"
        ))
        .await;
    let other = api.get("/covenants?network=testnet-12").await;
    let summary = |c: &Value| {
        fields(
            c,
            &[
                "tx_id",
                "interactive",
                "amount_sompi_at_deploy",
                "funding_state",
                "current_balance_kas",
                "creator_addr",
                "has_custom_ui",
                "classification_source",
            ],
        )
    };
    assert_eq!(page["covenants"].as_array().unwrap().len(), 1);
    let listing = summary(&page["covenants"][0]);
    assert_eq!(summary(&portfolio["covenants"][0]), listing);
    record(
        report,
        "GET /covenants",
        json!({"total":page["total"],"row":listing}),
        other,
    );
    let path = format!("/covenants/{id}");
    let detail = api.get(&path).await;
    let absent = api
        .call(
            "GET",
            &format!("/covenants/{missing}"),
            Value::Null,
            "",
            404,
        )
        .await;
    assert_eq!(summary(&detail["covenant"]), listing);
    let full = fields(
        &detail["covenant"],
        &[
            "tx_id",
            "owner_addr",
            "redeem_script_hex",
            "outpoint_index",
            "interactive",
            "spendable",
            "custom_ui_html",
            "custom_ui_source",
            "amount_sompi_at_deploy",
        ],
    );
    // Re-read the same route immediately after retirement, without waiting
    // out a cache. Report the spent marker, never the previous live state.
    sqlx::query("UPDATE app.p2sh_covenants SET spent_tx_id=repeat('2',64)")
        .execute(db)
        .await
        .unwrap();
    let spent = api.get(&path).await;
    let retired = fields(
        &spent["covenant"],
        &["spent_tx_id", "interactive", "spendable"],
    );
    record(
        report,
        "GET /covenants/:covenant_id",
        full,
        json!({"missing":absent.json(),"retired":retired}),
    );
    let closed = api.get(&format!("/address/{owner}/claimed")).await;
    record(report, "GET /address/:addr/claimed", claims, closed);
    let hidden = api.get("/explore/events").await;
    record(
        report,
        "GET /explore/events",
        visible,
        fields(&hidden, &["success", "coin_rule", "events"]),
    );
}

async fn competing_reviews(db: &Db, api: &Service, report: &mut Report) {
    let address = local_address(255);
    let issue = json!({"address":address,"network":"mainnet"});
    let paid = current_time() - 86_400;
    let set_remaining = || {
        sqlx::query(
            "UPDATE app.accounts SET deployments_used=7,
        paid_at=$1,expires_at=$2 WHERE address=$3",
        )
        .bind(paid)
        .bind(paid + PERIOD)
        .bind(&address)
        .execute(db)
    };
    set_remaining().await.unwrap();
    let open = || api.call("POST", "/auth-session", issue.clone(), "", 200);
    let left = open().await.json();
    let right = open().await.json();
    assert!(
        left["token"].is_string() && right["token"].is_string() && left["token"] != right["token"]
    );
    let consume = |b: &Value| {
        api.call(
            "POST",
            "/auth-session/consume",
            json!({"token":b["token"]}),
            "",
            200,
        )
    };
    let (a, b) = tokio::join!(consume(&left), consume(&right));
    let consumed = [a, b]
        .into_iter()
        .filter(|reply| reply.json()["consumed"] == true)
        .count();
    let used = || {
        sqlx::query_scalar::<_, i64>("SELECT deployments_used FROM app.accounts WHERE address=$1")
            .bind(&address)
            .fetch_optional(db)
    };
    let final_count = used().await.unwrap();
    assert_eq!(consumed, 1);
    assert_eq!(final_count, Some(8));

    set_remaining().await.unwrap();
    let pending = open().await.json();
    assert!(pending["token"].is_string());
    sqlx::query("UPDATE app.accounts SET is_active=0 WHERE address=$1")
        .bind(&address)
        .execute(db)
        .await
        .unwrap();
    let inactive = consume(&pending).await.json();
    assert_eq!(inactive["consumed"], false);
    assert_eq!(used().await.unwrap(), Some(7));

    sqlx::query("UPDATE app.accounts SET is_active=1 WHERE address=$1")
        .bind(&address)
        .execute(db)
        .await
        .unwrap();
    let pending = open().await.json();
    assert!(pending["token"].is_string());
    sqlx::query("DELETE FROM app.accounts WHERE address=$1")
        .bind(&address)
        .execute(db)
        .await
        .unwrap();
    let absent = consume(&pending).await.json();
    assert_eq!(absent["consumed"], false);
    assert!(used().await.unwrap().is_none());
    report.get_mut("api:POST /auth-session/consume").unwrap()["negative"]["race"] = json!({
        "successes":consumed,"used":final_count,"inactive":inactive["consumed"],"absent":absent["consumed"]
    });
}

async fn inspect(socket: &Path, token: &str) -> Report {
    let db = connect(socket, token, "covex_fixture").await;
    sqlx::query("CREATE SCHEMA app").execute(&db).await.unwrap();
    crate::db::apply_test_migrations(&db).await;
    let api = service(&db);
    let mut report = Report::new();
    memberships(&db, &api, &mut report, socket, token).await;
    competing_reviews(&db, &api, &mut report).await;
    payment_fallback(&db, &api, &mut report).await;
    indexed_reads(&db, &api, &mut report).await;
    db.close().await;
    report
}

#[tokio::test]
#[ignore = "requires isolated PostgreSQL via scripts/feature-evidence/api_more_indexed.py"]
async fn indexed_outcomes() {
    let token = env::var(RUN).expect("use the isolated release command");
    let suffix = token.strip_prefix("covex_idx_").unwrap();
    assert_eq!(suffix.len(), 32);
    assert!(suffix.bytes().all(|c| c.is_ascii_hexdigit()));
    let root = std::path::PathBuf::from(env::var_os("COVEX_INDEXED_ROOT").unwrap());
    assert_eq!(root.file_name().unwrap().to_str(), Some(token.as_str()));
    assert_eq!(root.canonicalize().unwrap(), root);
    let work = root.join("work");
    if env::var_os("COVEX_INDEXED_CHILD").is_some() {
        assert_eq!(env::current_dir().unwrap(), work);
        assert!(env::var_os("DATABASE_URL").is_none());
        assert_eq!(env::var("COVEX_PLATFORM_DIR").unwrap(), "./data");
        assert!(work.read_dir().unwrap().next().is_none());
        fs::create_dir("data").unwrap();
        write("data/projects.json", &json!({}));
        write("data/coins.json", &json!({}));
        let report = inspect(&root.parent().unwrap().join("socket"), &token).await;
        println!("COVEX_INDEXED {}", Value::Object(report));
        return;
    }
    fs::create_dir(&work).unwrap();
    let out = Command::new(env::current_exe().unwrap())
        .args([
            "--exact",
            TEST,
            "--ignored",
            "--nocapture",
            "--test-threads=1",
        ])
        .env_clear()
        .env(RUN, &token)
        .env("COVEX_INDEXED_ROOT", &root)
        .env("COVEX_INDEXED_CHILD", "yes")
        .env("COVEX_PLATFORM_DIR", "./data")
        .env("COVEX_CLAIMS_DIR", "./claims")
        .env("COVEX_TIER_PRICING_FILE", "./absent-prices.json")
        .current_dir(&work)
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let actual = String::from_utf8(out.stdout).unwrap();
    let (_, raw) = actual
        .split_once("COVEX_INDEXED ")
        .expect("missing indexed results");
    let result: Value = serde_json::from_str(raw.lines().next().unwrap()).unwrap();
    println!("COVEX_INDEXED {result}");
}
