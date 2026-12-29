//! Exercise the real Axum handlers and migrated tables in an empty private
//! working directory. Nothing connects to a node or external service. No
//! real accounts, signatures, funding or settlement actions are involved.
use super::{fields, record, Report, Service};
use crate::db::Db;
use serde_json::{json, Value};
use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use std::{env, fs, path::Path, process::Command, time::Duration};

const OUTCOMES: &str = "api_probe::additional::additional_outcomes";
const INTEGRITY: &str = "api_probe::additional::additional_integrity";
const PERSISTENCE: &str = "api_probe::additional::additional_persistence";
const OWNER: &str = "kaspa:fixture00000000000000000000000000001";
const OTHER: &str = "kaspa:fixture00000000000000000000000000002";
const EVENT: &str = "00000000-0000-4000-8000-000000000001";
const INTENT: &str = "00000000-0000-4000-8000-000000000002";

async fn database(socket: &Path, token: &str) -> Db {
    let opts = PgConnectOptions::new()
        .socket(socket)
        .port(58945)
        .username("covex_fixture")
        .database("postgres")
        .options([("search_path", "app,public")]);
    let db = PgPoolOptions::new()
        .max_connections(4)
        .connect_with(opts)
        .await
        .unwrap();
    let ours: bool = sqlx::query_scalar(
        "SELECT current_setting('cluster_name') = $1 AND current_user = 'covex_fixture'
         AND current_database() = 'postgres' AND inet_server_addr() IS NULL
         AND current_setting('listen_addresses') = ''",
    )
    .bind(token)
    .fetch_one(&db)
    .await
    .unwrap();
    assert!(ours, "wrong test database");
    sqlx::query("CREATE SCHEMA app").execute(&db).await.unwrap();
    crate::db::apply_test_migrations(&db).await;
    db
}

async fn isolated(name: &str) {
    let token = env::var("COVEX_INDEXED_FIXTURE").expect("use the isolated release command");
    let suffix = token.strip_prefix("covex_idx_").unwrap();
    assert_eq!(suffix.len(), 32);
    assert!(suffix.bytes().all(|c| c.is_ascii_hexdigit()));
    let root = std::path::PathBuf::from(env::var_os("COVEX_INDEXED_ROOT").unwrap());
    assert_eq!(root.file_name().unwrap().to_str(), Some(token.as_str()));
    assert_eq!(root.canonicalize().unwrap(), root);
    let work = root.join("work");
    let vars = [
        ("COVEX_PLATFORM_DIR", "./data"),
        ("COVEX_TIER_PRICING_FILE", "./absent-prices.json"),
        ("KASPA_NETWORK", "mainnet"),
        ("PATH", ""),
    ];
    if env::var_os("COVEX_ADDITIONAL_CHILD").is_some() {
        assert_eq!(env::current_dir().unwrap(), work);
        assert!(work.read_dir().unwrap().next().is_none());
        for key in ["DATABASE_URL", "ATTESTOR_BASE_URL", "SQLX_DATABASE_URL"] {
            assert!(env::var_os(key).is_none());
        }
        for (k, v) in vars {
            assert_eq!(env::var(k).unwrap(), v);
        }
        fs::create_dir("data").unwrap();
        let db = database(&root.parent().unwrap().join("socket"), &token).await;
        let api = Service(crate::app_router(
            db.clone(),
            crate::wrpc::direct_client("ws://127.0.0.1:1").unwrap(),
        ));
        let result = if name == INTEGRITY {
            challenge(&api, &db).await
        } else if name == PERSISTENCE {
            persistence(&api).await
        } else {
            assert_eq!(name, OUTCOMES);
            Value::Object(inspect(&api, &db).await)
        };
        println!("COVEX_ADDITIONAL {result}");
        return;
    }
    fs::create_dir(&work).unwrap();
    let out = Command::new(env::current_exe().unwrap())
        .args([
            "--exact",
            name,
            "--ignored",
            "--nocapture",
            "--test-threads=1",
        ])
        .env_clear()
        .env("COVEX_INDEXED_FIXTURE", &token)
        .env("COVEX_INDEXED_ROOT", &root)
        .env("COVEX_ADDITIONAL_CHILD", "yes")
        .envs(vars)
        .current_dir(&work)
        .output()
        .unwrap();
    let actual = String::from_utf8(out.stdout).unwrap();
    assert!(
        out.status.success(),
        "{actual}\n{}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert_eq!(actual.matches("COVEX_ADDITIONAL ").count(), 1);
    let (_, raw) = actual.split_once("COVEX_ADDITIONAL ").unwrap();
    let result: Value = serde_json::from_str(raw.lines().next().unwrap()).unwrap();
    assert!(result.as_object().is_some_and(|o| !o.is_empty()));
    println!("COVEX_ADDITIONAL {result}");
}

#[tokio::test]
#[ignore = "requires isolated PostgreSQL via scripts/feature-evidence/api_additional.py"]
async fn additional_outcomes() {
    isolated(OUTCOMES).await;
}

#[tokio::test]
#[ignore = "requires isolated PostgreSQL via scripts/feature-evidence/api_additional.py --challenge"]
async fn additional_integrity() {
    isolated(INTEGRITY).await;
}

#[tokio::test]
#[ignore = "requires isolated PostgreSQL via scripts/feature-evidence/api_additional.py --persistence"]
async fn additional_persistence() {
    isolated(PERSISTENCE).await;
}

fn new_table(id: &str, owner: &str) -> Value {
    // Invalid as a public-network key. This legacy document is display data.
    json!({"hostTx":id,"status":"seeking","host":owner,"owner":owner,
        "hostXonly":"ff".repeat(32),"stakeKas":10.00000001,"feeBps":200})
}

async fn simultaneous_creates(api: &Service, db: &Db) -> Value {
    // Hold the writer lock until both requests have reached their database
    // synchronization point. No delay or scheduler lottery decides which wins.
    let mut tx = db.begin().await.unwrap();
    sqlx::query("LOCK TABLE app.chess_tables IN SHARE MODE")
        .execute(&mut *tx)
        .await
        .unwrap();
    let id = "ec".repeat(32);
    let path = format!("/chess-table/{id}");
    let release = async {
        tokio::time::timeout(Duration::from_secs(2), async {
            loop {
                let blocked:i64 = sqlx::query_scalar(
                    "SELECT COUNT(DISTINCT pid) FROM pg_locks WHERE NOT granted AND pid<>pg_backend_pid()"
                ).fetch_one(&mut *tx).await.unwrap();
                if blocked == 2 {break;}
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        }).await.expect("both table operations must reach the database");
        tx.commit().await.unwrap();
    };
    let (a, b, ()) = tokio::join!(
        api.send("POST", &path, new_table(&id, OWNER), ""),
        api.send("POST", &path, new_table(&id, OTHER), ""),
        release
    );
    let reread = api.get(&path).await;
    let mut replies = [a.status, b.status];
    replies.sort();
    let winner = if a.status == 200 { a.json() } else { b.json() };
    json!({"statuses":replies,"retained":reread==winner})
}

async fn challenge(api: &Service, db: &Db) -> Value {
    let partial = partial_reads(api, db).await;
    let concurrent = simultaneous_creates(api, db).await;
    let fractional = api
        .send(
            "POST",
            &format!("/chess-table/{}", "be".repeat(32)),
            {
                let mut row = new_table(&"be".repeat(32), OWNER);
                row["stakeKas"] = json!(1.000000000001);
                row
            },
            "",
        )
        .await;
    db.close().await;
    let mut failures = Vec::new();
    for (path, names) in [
        (
            "/stats?network=mainnet",
            &["summary", "tvl_kas", "verified_balance_kas"][..],
        ),
        (
            "/status",
            &[
                "total_covenants",
                "indexed_covenants",
                "verified_covenants",
                "paid_covenants",
                "active_utxo_covenants",
            ][..],
        ),
        (
            "/analytics?network=mainnet",
            &[
                "total_covenants",
                "verified_balance_kas",
                "tvl_kas",
                "paid_covenants",
            ][..],
        ),
        (
            "/analytics?creator=holder&network=mainnet",
            &[
                "total_covenants",
                "verified_balance_kas",
                "tvl_kas",
                "funded_covenants",
            ][..],
        ),
        ("/events/attestor-monitor", &["counts", "alerts"][..]),
    ] {
        let reply = api.send("GET", path, Value::Null, "").await;
        let body = reply.json();
        let claimed = names
            .iter()
            .filter(|name| body.get(**name).is_some_and(|v| !v.is_null()))
            .collect::<Vec<_>>();
        let accepted = reply.status != 503
            || body["ok"] != false
            || body["status"] != "unavailable"
            || (path.starts_with("/stats?") && !sanitized_stats(&body))
            || !body["error"].as_str().is_some_and(|s| !s.trim().is_empty());
        if !claimed.is_empty() || accepted {
            failures.push(
                json!({"path":path,"status":reply.status,"claims":claimed,"accepted":accepted}),
            );
        }
    }
    let report = json!({"concurrent":concurrent,"sub_sompi":fractional.status,"read_outages":failures,"partial":partial});
    assert!(
        failures.is_empty()
            && partial == json!([])
            && fractional.status == 400
            && concurrent["retained"] == true
            && concurrent["statuses"] == json!([200, 409]),
        "integrity failures {report}"
    );
    report
}

async fn chess(api: &Service, db: &Db, report: &mut Report) {
    let id = "e8".repeat(32);
    let path = format!("/chess-table/{id}");
    let missing = api.call("GET", &path, Value::Null, "", 404).await.json();
    let invalid = api
        .call("GET", "/chess-table/bad", Value::Null, "", 400)
        .await
        .json();
    let original = new_table(&id, OWNER);
    // Distinguish the old document with no fee field from an explicitly
    // malformed or different fee. Refusals must not occupy this table ID.
    let mut invalid_fees = json!({});
    for (name, fee) in [
        ("below", json!(199)),
        ("above", json!(201)),
        ("fractional", json!(200.5)),
        ("quoted", json!("200")),
        ("null", Value::Null),
        ("boolean", json!(false)),
    ] {
        let mut row = original.clone();
        row["feeBps"] = fee;
        invalid_fees[name] = api.call("POST", &path, row, "", 400).await.json();
    }
    let absent = api.call("GET", &path, Value::Null, "", 404).await.json();
    assert_eq!(absent, missing);
    let mut legacy = original.clone();
    legacy.as_object_mut().unwrap().remove("feeBps");
    let created = api.call("POST", &path, legacy, "", 200).await.json();
    assert_eq!(api.get(&path).await, created);
    let mut decimal = original.clone();
    decimal["feeBps"] = json!(200.0);
    let normalized = api.call("POST", &path, decimal, "", 200).await.json();
    assert_eq!(normalized["chess"], created["chess"]);
    let mut matched = original.clone();
    matched["status"] = json!("matched");
    matched["joiner"] = json!(OTHER);
    let next = api.call("POST", &path, matched, "", 200).await.json();
    let mut failed = json!({"invalid_fees":invalid_fees,"still_absent":absent==missing});
    for (name, body) in [
        ("other", new_table(&id, OTHER)),
        ("fee", {
            let mut v = original.clone();
            v["feeBps"] = json!(201);
            v
        }),
        ("amount", {
            let mut v = original.clone();
            v["stakeKas"] = json!(10.00000002);
            v
        }),
        ("sub_sompi", {
            let mut v = original.clone();
            v["stakeKas"] = json!(10.000000005);
            v
        }),
        ("backwards", original),
    ] {
        let reply = api.call("POST", &path, body, "", 400).await;
        failed[name] = reply.json();
    }
    let got = api
        .get(&format!("/chess-table/0x{}", id.to_ascii_uppercase()))
        .await;
    assert_eq!(next, got);
    let stored: Value = sqlx::query_scalar("SELECT document FROM app.chess_tables WHERE id=$1")
        .bind(&id)
        .fetch_one(db)
        .await
        .unwrap();
    assert_eq!(stored, got["chess"]);
    let mut summary = fields(
        &stored,
        &[
            "hostTx",
            "owner",
            "host",
            "joiner",
            "status",
            "turn",
            "moves",
            "joinerFunded",
            "feeBps",
            "redeemKind",
        ],
    );
    summary["stakeKas"] = json!(stored["stakeKas"].to_string());
    record(
        report,
        "GET /chess-table/:id",
        json!({"success":got["success"],"same_record":got==next,"chess":summary}),
        json!({"missing":missing,"invalid":invalid}),
    );
    record(
        report,
        "POST /chess-table/:id",
        json!({"created":created["success"],"from":created["chess"]["status"],
        "legacy_fee":created["chess"]["feeBps"],"decimal_fee":normalized["chess"]["feeBps"],
        "matched":next["success"],"to":next["chess"]["status"],"joiner":next["chess"]["joiner"],
        "stakeKas":next["chess"]["stakeKas"].to_string(),"feeBps":next["chess"]["feeBps"]}),
        failed,
    );
}

async fn inspect(api: &Service, db: &Db) -> Report {
    let mut report = Report::new();
    chess(api, db, &mut report).await;
    events(api, db, &mut report).await;
    pending(api, &mut report).await;
    privacy(api, db, &mut report).await;
    metrics(api, db, &mut report).await;
    report
}

// A former event with one unconfirmed, unspendable intent. There are no
// locked outputs, secrets, valid addresses or settlement requests.
async fn events(api: &Service, db: &Db, report: &mut Report) {
    sqlx::query("INSERT INTO app.markets(id,request_id,question,hash_a,hash_b,fee_xonly,creator_address,
        request_claimed,attestor_status,fee_bps,tx_fee_sompi) VALUES
        ($1,repeat('e',64),'Saved event',repeat('1',64),repeat('2',64),repeat('f',64),$2,true,'pending',200,1234567),
        ('hidden',repeat('d',64),'Unclaimed',repeat('3',64),repeat('4',64),repeat('f',64),'',false,'pending',200,1111111)")
        .bind(EVENT).bind(OWNER).execute(db).await.unwrap();
    sqlx::query(
        "INSERT INTO app.market_bids(id,market_id,side,xonly_hex,stake_sompi)
        VALUES($1,$2,0,repeat('f',64),1000000001)",
    )
    .bind(INTENT)
    .bind(EVENT)
    .execute(db)
    .await
    .unwrap();
    let closed = |value: &Value| {
        assert_eq!(value["roster_funding_closed"], true);
        assert!(value["capability_reason"]
            .as_str()
            .is_some_and(|s| !s.trim().is_empty()));
        fields(
            value,
            &[
                "id",
                "event_id",
                "state",
                "question",
                "fee_bps",
                "attestor_status",
                "request_claimed",
                "roster_funding_closed",
                "capability_code",
                "has_locked_tickets",
                "ticket_chain_status_verified",
            ],
        )
    };
    let list = api.get("/markets").await;
    assert_eq!(list["ok"], true);
    let rows = ["markets", "legacy_markets"]
        .into_iter()
        .flat_map(|key| list[key].as_array().unwrap())
        .collect::<Vec<_>>();
    assert_eq!(rows.len(), 1);
    let catalog = closed(rows[0]);
    let index = api.get("/event-index").await;
    assert_eq!(index["events"].as_array().unwrap().len(), 1);
    assert_eq!(index["events"][0], *rows[0]);
    let shown = api.get(&format!("/markets/{EVENT}")).await;
    assert_eq!(closed(&shown), catalog);
    assert_eq!(shown["bids"].as_array().unwrap().len(), 1);
    let intent = fields(
        &shown["bids"][0],
        &[
            "id",
            "state",
            "side",
            "stake_sompi",
            "chain_spent",
            "deploy_tx_id",
        ],
    );
    record(
        report,
        "GET /markets/:id",
        json!({"ok":shown["ok"],"record":catalog,"intent":intent,
        "fee_sompi":shown["tx_fee_sompi"]}),
        api.get("/markets/missing").await,
    );

    let detail = format!("/markets/{EVENT}/bids");
    let refusal = api.get(&format!("{detail}/{INTENT}/spec")).await;
    record(
        report,
        "GET /markets/:id/bids/:bid_id/spec",
        recovery(&refusal),
        api.get(&format!("{detail}/absent/spec")).await,
    );
    // The test checks policy closure on structurally complete requests.
    // The empty strings cannot authorize a write, even if a flag changes.
    let identity = json!({"signer_address":OWNER,"signature":"","nonce":""});
    let mut create = identity.clone();
    create["request_id"] = json!("d4".repeat(32));
    let mut freeze = identity.clone();
    freeze["bid_ids"] = json!([INTENT]);
    let mut join = identity;
    join["side"] = json!(0);
    join["stake_sompi"] = json!(1_000_000_001);
    join["xonly_hex"] = json!("ff".repeat(32));
    for (method, route, query, input) in [
        ("POST", "/markets", String::new(), create),
        ("POST", "/markets/:id/join", String::new(), join),
        ("POST", "/markets/:id/freeze", String::new(), freeze),
        (
            "GET",
            "/markets/create-challenge/:request_id",
            String::new(),
            Value::Null,
        ),
        (
            "GET",
            "/markets/:id/join-challenge",
            format!(
                "?side=0&stake_sompi=1000000001&xonly_hex={}",
                "ff".repeat(32)
            ),
            Value::Null,
        ),
        (
            "GET",
            "/markets/:id/freeze-challenge",
            format!("?bid_ids={INTENT}"),
            Value::Null,
        ),
    ] {
        let path = route
            .replace(":request_id", &"d4".repeat(32))
            .replace(":id", EVENT);
        let got = api
            .call(method, &format!("{path}{query}"), input, "", 200)
            .await
            .json();
        let bad = if method == "POST" {
            let r = api.call(method, &path, json!({}), "", 422).await;
            json!({"status":r.status,"body":!r.bytes.is_empty()})
        } else if query.is_empty() {
            api.unsupported("POST", &path).await
        } else {
            let r = api.call(method, &path, Value::Null, "", 400).await;
            json!({"status":r.status,"body":!r.bytes.is_empty()})
        };
        assert_eq!(api.get(&format!("/markets/{EVENT}")).await, shown);
        record(report, &format!("{method} {route}"), recovery(&got), bad);
    }
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM app.markets")
        .fetch_one(db)
        .await
        .unwrap();
    assert_eq!(count, 2);
    let available = api.get("/events/attestor-monitor").await;
    assert_eq!(available["ok"], true);
    // A real query failure must differ from an empty successful list.
    sqlx::query("ALTER TABLE app.markets RENAME TO held_events")
        .execute(db)
        .await
        .unwrap();
    let missing = api.get("/markets").await;
    let missing_index = api.get("/event-index").await;
    let check = api
        .send("GET", "/events/attestor-monitor", Value::Null, "")
        .await;
    sqlx::query("ALTER TABLE app.held_events RENAME TO markets")
        .execute(db)
        .await
        .unwrap();
    assert_eq!(api.get("/markets").await, list);
    record(
        report,
        "GET /markets",
        json!({"ok":list["ok"],"record":catalog,"visible":rows.len()}),
        missing,
    );
    record(
        report,
        "GET /event-index",
        json!({"ok":index["ok"],"same_record":index["events"][0]==*rows[0],
        "count":index["events"].as_array().unwrap().len(),"event_id":index["events"][0]["event_id"],
        "roster_funding_closed":index["roster_funding_closed"]}),
        fields(&missing_index, &["ok", "events"]),
    );
    record(
        report,
        "GET /events/attestor-monitor",
        available,
        unavailable(check),
    );
}

fn recovery(data: &Value) -> Value {
    assert!(data["error"].as_str().is_some_and(|s| !s.trim().is_empty()));
    assert_eq!(data.as_object().unwrap().len(), 4);
    fields(data, &["ok", "code", "recovery_only"])
}

fn sanitized_stats(body: &Value) -> bool {
    body == &json!({"ok":false,"status":"unavailable","error":"Platform statistics are temporarily unavailable."})
}

fn unavailable(reply: super::Reply) -> Value {
    let v = reply.json();
    let reason = v["error"]
        .as_str()
        .is_some_and(|text| !text.trim().is_empty());
    let claims = [
        "total_covenants",
        "indexed_covenants",
        "funded_covenants",
        "active_covenants",
        "verified_covenants",
        "verified_balance_kas",
        "total_value_kas",
        "paid_covenants",
        "tvl_kas",
        "alerts",
        "counts",
        "summary",
    ]
    .into_iter()
    .filter(|name| v.get(*name).is_some_and(|value| !value.is_null()))
    .collect::<Vec<_>>();
    json!({"http":reply.status,"status":v["status"],"ok":v["ok"],"reason":reason,"claims":claims})
}

// A fixed interoperability record made by the client test's fake server.
// Refuse any replacement. Do not generate any approval or expose the
// fixture's signature payloads in the receipts, including on failure.
fn approval_fixture() -> Value {
    let source = include_bytes!("../pending_spend_fixture.json");
    assert_eq!(
        crate::platform::sha256_hex(source),
        "7a3a05cd6b87acc50fd2a5e50ae7f0bb757bed698fc44730140defdb53cc0dd1"
    );
    let fixture: Value = serde_json::from_slice(source).unwrap();
    let unsigned = fixture["partial"]["unsigned"].as_str().unwrap();
    let data: Value = serde_json::from_str(unsigned).unwrap();
    assert_eq!(data["meta"]["project"], "Escrow test");
    assert_eq!(data["tx"]["inputs"][0]["utxo"]["blockDaaScore"], "5");
    assert_eq!(data["tx"]["inputs"][0]["utxo"]["amount"], "1000000000");
    assert_eq!(data["tx"]["outputs"][0]["value"], "990000000");
    assert_eq!(data["slots"].as_array().unwrap().len(), 2);
    fixture
}

fn pending_body(fx: &Value) -> Value {
    json!({"partial":fx["partial"],"digests":fx["digests"],"hours":3})
}

fn additions(fx: &Value) -> Value {
    json!({"sigs":fx["seller_sigs"],"digests":fx["seller_digests"]})
}

fn pending_summary(entry: &Value, fx: &Value, index: &str) -> Value {
    let expected = &fx[index];
    let row = &entry["spend"];
    let valid = row["id"] == fx["partial"]["id"] && row["unsigned"] == fx["partial"]["unsigned"];
    let stored = if index == "partial" {
        &expected["sigs"]
    } else {
        expected
    };
    let expiry = row["expires_ms"].as_i64().unwrap() - row["created_ms"].as_i64().unwrap();
    assert!(row["updated_ms"].as_i64().unwrap() >= row["created_ms"].as_i64().unwrap());
    json!({"ok":entry["ok"],"original":valid,"matching_slots":row["sigs"]==*stored,
        "signed":row["sigs"].as_object().unwrap().len(),"lifetime_ms":expiry})
}

async fn pending(api: &Service, report: &mut Report) {
    let fx = approval_fixture();
    let path = "/platform/pending";
    let item = format!("{path}/{}", fx["partial"]["id"].as_str().unwrap());
    let partial = format!("{item}/signatures");
    let mut unsigned = pending_body(&fx);
    unsigned["partial"]["sigs"] = json!({});
    let absent = api.call("POST", path, unsigned, "", 400).await.failure();
    let mut mismatched = pending_body(&fx);
    mismatched["partial"]["id"] = json!("ab".repeat(32));
    let wrong = api.call("POST", path, mismatched, "", 400).await.failure();
    let missing = api.call("GET", &item, Value::Null, "", 404).await.failure();
    let invalid = api
        .call("GET", "/platform/pending/bad", Value::Null, "", 400)
        .await
        .failure();
    let first = api
        .call("POST", path, pending_body(&fx), "", 200)
        .await
        .json();
    let before = api.get(&item).await;
    assert!(before["spend"] == first["spend"]);
    let stored = Path::new("data/pending/spends.json");
    let initial = super::read(stored);
    assert!(initial.as_array().unwrap().len() == 1 && initial[0] == before["spend"]);
    record(
        report,
        "POST /platform/pending",
        json!({"created":first["created"],"refused":first["refused"],
        "stored":initial[0]==before["spend"],"record":pending_summary(&first,&fx,"partial")}),
        json!({"unsigned":absent,"mismatch":wrong}),
    );

    let nofilter = api.call("GET", path, Value::Null, "", 400).await.failure();
    let badsigner = api
        .call(
            "GET",
            &format!("{path}?signer=unknown"),
            Value::Null,
            "",
            400,
        )
        .await
        .failure();
    let different = api.get(&format!("{path}?project=different")).await;
    let project = api.get(&format!("{path}?project=P1")).await;
    let unsigned: Value =
        serde_json::from_str(fx["partial"]["unsigned"].as_str().unwrap()).unwrap();
    let key = unsigned["slots"][1]["signer"].as_str().unwrap();
    let signer = api
        .get(&format!("{path}?signer={key}&project=p1&limit=1"))
        .await;
    assert!(signer["spends"] == project["spends"]);
    assert_eq!(project["spends"].as_array().unwrap().len(), 1);
    let summary = &project["spends"][0];
    assert!(summary.get("unsigned").is_none() && summary.get("sigs").is_none());
    record(
        report,
        "GET /platform/pending",
        json!({"ok":project["ok"],"same_record":summary["id"]==before["spend"]["id"],
        "signer_matches":signer["spends"]==project["spends"],
        "public":fields(summary,&["project_id","project","entry","slots","signed","size"])}),
        json!({"need_filter":nofilter,"invalid":badsigner,"other":different["spends"]}),
    );

    // A refused-only update is reported explicitly by the API, but must
    // leave the original record, timestamps and disk unchanged.
    let malformed = api
        .call(
            "POST",
            "/platform/pending/bad/signatures",
            json!({"sigs":{},"digests":{}}),
            "",
            400,
        )
        .await
        .failure();
    tokio::time::sleep(Duration::from_millis(4)).await;
    let rejected = api
        .call(
            "POST",
            &partial,
            json!({"sigs":{"0":"not-an-approval"},"digests":{}}),
            "",
            200,
        )
        .await
        .json();
    let bad = fields(&rejected, &["ok", "added", "refused"]);
    assert_eq!(bad, json!({"ok":true,"added":0,"refused":1}));
    let stale = api.get(&item).await;
    assert!(
        stale == before && rejected["spend"] == before["spend"] && super::read(stored) == initial
    );
    let update = api
        .call("POST", &partial, additions(&fx), "", 200)
        .await
        .json();
    let after = api.get(&item).await;
    let final_store = super::read(stored);
    assert!(final_store.as_array().unwrap().len() == 1 && final_store[0] == after["spend"]);
    tokio::time::sleep(Duration::from_millis(4)).await;
    let replay = api
        .call("POST", &partial, additions(&fx), "", 200)
        .await
        .json();
    let repeated = api.get(&item).await;
    assert!(
        repeated == after
            && replay["spend"] == after["spend"]
            && super::read(stored) == final_store
    );
    record(
        report,
        "POST /platform/pending/:id/signatures",
        json!({"added":update["added"],"refused":update["refused"],
        "record":pending_summary(&update,&fx,"seller_sigs"),"replay":fields(&replay,&["added","refused"]),
        "persisted":after["spend"]==update["spend"],"idempotent":repeated==after}),
        json!({"malformed":malformed,"bad":bad,"unchanged":stale==before}),
    );
    record(
        report,
        "GET /platform/pending/:id",
        json!({"before":pending_summary(&before,&fx,"partial"),
        "after":pending_summary(&after,&fx,"seller_sigs"),"same_expiry":after["spend"]["expires_ms"]==before["spend"]["expires_ms"]}),
        json!({"missing":missing,"bad":invalid}),
    );
}

// A directory at the JSON destination forces the final filesystem commit
// to fail in this isolated directory even when run as a privileged user.
async fn persistence(api: &Service) -> Value {
    let path = "/platform/pending";
    let fx = approval_fixture();
    let item = format!("{path}/{}", fx["partial"]["id"].as_str().unwrap());
    let partial = format!("{item}/signatures");
    let stored = Path::new("data/pending/spends.json");
    fs::create_dir_all(stored).unwrap();
    let create = api.send("POST", path, pending_body(&fx), "").await;
    fs::remove_dir(stored).unwrap();
    let phantom = api.send("GET", &item, Value::Null, "").await;
    let retry = api
        .call("POST", path, pending_body(&fx), "", 200)
        .await
        .json();
    let before = api.get(&item).await;
    let kept = stored.with_extension("before");
    fs::rename(stored, &kept).unwrap();
    fs::create_dir(stored).unwrap();
    let update = api.send("POST", &partial, additions(&fx), "").await;
    fs::remove_dir(stored).unwrap();
    fs::rename(&kept, stored).unwrap();
    let after = api.get(&item).await;
    let result = json!({"initial_http":create.status,"initial_ok":create.json()["ok"],
      "after_failure":phantom.status,"retry_created":retry["created"],"update_http":update.status,
      "update_ok":update.json()["ok"],"prior_record_visible":before==after});
    assert!(
        create.status == 503
            && create.json()["ok"] == false
            && phantom.status == 404
            && retry["created"] == true
            && update.status == 503
            && update.json()["ok"] == false
            && before == after,
        "approval persistence failed {result}"
    );
    result
}

async fn privacy(api: &Service, db: &Db, report: &mut Report) {
    // Different private URLs for the same event page must coalesce into
    // one category. Neither the database nor any summary can keep the raw body.
    let path = "/csp-report";
    let stale = "INSERT INTO app.csp_reports(received_at,body_kind,report_disposition,
        effective_directive,blocked,document_path,report_json) VALUES
        (1,'report-uri','enforce','script-src','inline','/old','{}')";
    sqlx::query(stale).execute(db).await.unwrap();
    let legacy = json!({"csp-report":{"document-uri":"https://visitor.invalid/studio/c/private-event?private-query#private-fragment",
        "blocked-uri":"https://assets.invalid/private-path?private-query","source-file":"https://visitor.invalid/private-asset",
        "effective-directive":"img-src","report_disposition":"enforce","script-sample":"private-sample"}});
    let modern = json!([{"type":"csp-violation","body":{
        "documentURL":"https://visitor.invalid/c/private-event-2?private-note","blockedURL":"https://assets.invalid/private-path-2",
        "effectiveDirective":"img-src","sourceFile":"https://visitor.invalid/private-source",
        "report_disposition":"enforce","sample":"private-sample"}},{"type":"deprecation","body":{"sample":"private-sample"}}]);
    let first = api.call("POST", path, legacy, "", 204).await;
    let second = api.call("POST", path, modern, "", 204).await;
    let large = api
        .call("POST", path, json!({"padding":"x".repeat(16384)}), "", 413)
        .await;
    let media = api.call("POST", path, Value::Null, "", 415).await;
    let malformed = api
        .call("POST", path, json!({"other":"private-unknown"}), "", 204)
        .await;
    let rows: Vec<Value> = sqlx::query_scalar(
        "SELECT to_jsonb(r)-'received_at'-'id' FROM app.csp_reports r ORDER BY body_kind",
    )
    .fetch_all(db)
    .await
    .unwrap();
    assert_eq!(rows.len(), 2);
    for row in &rows {
        assert!(!row.to_string().contains("private-"));
        assert_eq!(row["report_json"], "{}");
    }
    record(
        report,
        "POST /csp-report",
        json!({"accepted":[first.status,second.status],
        "empty_body":first.bytes.is_empty()&&second.bytes.is_empty(),"stored":rows}),
        json!({"large":large.status,"media_type":media.status,"ignored":malformed.status,"remaining":rows.len()}),
    );
    let query = "/csp-reports/summary";
    let recap = api.get(&format!("{query}?days=999")).await;
    assert!(!recap.to_string().contains("private-"));
    let row = &recap["rows"][0];
    assert!(row["last_seen"].as_i64().unwrap() > 0);
    let minimum = api.get(&format!("{query}?days=0")).await;
    assert_eq!(minimum["rows"], recap["rows"]);
    sqlx::query("ALTER TABLE app.csp_reports RENAME TO held_reports")
        .execute(db)
        .await
        .unwrap();
    let err = api.get(query).await;
    sqlx::query("ALTER TABLE app.held_reports RENAME TO csp_reports")
        .execute(db)
        .await
        .unwrap();
    record(
        report,
        "GET /csp-reports/summary",
        json!({"summary":fields(&recap,&["ok","days","total_reports","distinct_rows","max_rows"]),
        "min_days":minimum["days"],"group":fields(row,&["effective_directive","blocked","document_path","report_disposition","count"])}),
        err,
    );
}

// Mix a verified amount, a verified empty record and an unchecked record.
// The unrelated network is a filter control only. Nothing here is an outpoint.
fn figures(body: &Value) -> Value {
    let mut result = fields(
        body,
        &[
            "total_covenants",
            "active_covenants",
            "funded_covenants",
            "verified_empty_covenants",
            "unverified_covenants",
            "verified_covenants",
        ],
    );
    for key in ["verified_balance_kas", "tvl_kas"] {
        assert!(body[key].is_number(), "missing display figure {key}");
        result[key] = json!(body[key].to_string());
    }
    result
}

async fn metrics(api: &Service, db: &Db, report: &mut Report) {
    let stats_path = "/stats?network=mainnet";
    let all = "/analytics?network=mainnet";
    let own = format!("{all}&creator={OWNER}");
    let empty = api.get(stats_path).await;
    assert_eq!(empty["summary"]["total_covenants"], 0);
    sqlx::query("INSERT INTO app.covenants(tx_id,address,creator_addr,amount_kaspa,deploy_amount_sompi,
        network,classification_source,covenant_type,block_daa_score,timestamp,balance_checked_at,current_balance_kas)
        VALUES (repeat('1',64),'alpha',$1,6.50012345,650012345,'mainnet','deploy-record','Alpha',500008811,103,103,1.23999999),
        (repeat('2',64),'beta',$1,3.25,325000000,'mainnet','deploy-record','Beta',500008812,104,104,0),
        (repeat('3',64),'gamma',$2,1.50000001,150000001,'mainnet','deploy-record','Gamma',500008813,105,0,NULL),
        (repeat('4',64),'control',$1,55.25,5525000000,'testnet-10','deploy-record','Control',500008814,106,106,7.0)")
        .bind(OWNER).bind(OTHER).execute(db).await.unwrap();
    let stats = api.get(stats_path).await;
    let status = api.get("/status").await;
    let analytics = api.get(all).await;
    let creator = api.get(&own).await;
    let every = api
        .get(&format!("/analytics?creator={OWNER}&network=all"))
        .await;
    let unfiltered = api.get(&format!("/analytics?creator={OWNER}")).await;
    assert_eq!(every, unfiltered);
    assert_eq!(every["total_covenants"], 3);
    let none = api.get(&format!("{all}&creator=no-matching-records")).await;
    let summary = figures(&stats["summary"]);
    assert_eq!(figures(&status), summary);
    assert_eq!(figures(&analytics), summary);
    assert_eq!(
        stats["summary"]["funded_at_deploy_kas"],
        stats["summary"]["tvl_kas"]
    );
    assert_eq!(analytics["value_at_deploy_kas"], analytics["tvl_kas"]);
    assert_eq!(creator["value_at_deploy_kas"], creator["tvl_kas"]);
    assert_eq!(status["funded_at_deploy_kas"], status["tvl_kas"]);
    assert_eq!(status["network"], "mainnet");
    db.close().await;
    let gone = api.send("GET", stats_path, Value::Null, "").await;
    let unavailable_stats = gone.json();
    let down = unavailable(api.send("GET", "/status", Value::Null, "").await);
    let account = unavailable(api.send("GET", &own, Value::Null, "").await);
    let overall = unavailable(api.send("GET", all, Value::Null, "").await);
    record(
        report,
        "GET /stats",
        json!({"summary":summary,"network":stats["network"],
        "empty":figures(&empty["summary"]),"indexed":stats["summary"]["indexed_covenants"],
        "confirmed_payments":stats["summary"]["confirmed_payments"]}),
        json!({"http":gone.status,"sanitized":sanitized_stats(&unavailable_stats),
        "summary_exposed":unavailable_stats.get("summary").is_some()}),
    );
    record(
        report,
        "GET /status",
        json!({"figures":figures(&status),"indexed":status["indexed_covenants"],
        "network":status["network"],"ready":status["status"],"node_connected":status["node_connected"]}),
        down,
    );
    record(
        report,
        "GET /analytics",
        json!({"overview":figures(&analytics),"owner":figures(&creator),
        "network":analytics["network"],"absent":figures(&none),"all_networks":figures(&every),
        "same_unfiltered":every==unfiltered}),
        json!({"owner":account,"overview":overall}),
    );
}

async fn partial_reads(api: &Service, db: &Db) -> Value {
    // All unrelated queries can still run. The fixture only withholds one
    // dependency at a time and restores it before checking any result.
    let mut failures = Vec::new();
    for (withhold, restore, paths) in [
        (
            "ALTER TABLE app.market_studio RENAME TO held_market_studio",
            "ALTER TABLE app.held_market_studio RENAME TO market_studio",
            &["/events/attestor-monitor"][..],
        ),
        (
            "ALTER TABLE app.covenants RENAME COLUMN current_balance_kas TO held_balance",
            "ALTER TABLE app.covenants RENAME COLUMN held_balance TO current_balance_kas",
            &[
                "/status",
                "/stats?network=mainnet",
                "/analytics?network=mainnet",
                "/analytics?creator=holder&network=mainnet",
            ][..],
        ),
    ] {
        sqlx::query(withhold).execute(db).await.unwrap();
        for path in paths {
            let reply = api.send("GET", path, Value::Null, "").await;
            let sanitized = !path.starts_with("/stats?") || sanitized_stats(&reply.json());
            let result = unavailable(reply);
            if !sanitized
                || result
                    != json!({"http":503,"ok":false,"status":"unavailable","reason":true,"claims":[]})
            {
                failures.push(json!({"path":path,"observed":result}));
            }
        }
        sqlx::query(restore).execute(db).await.unwrap();
        for path in paths {
            let recovered = api.get(path).await;
            if *path == "/events/attestor-monitor" {
                assert_eq!(recovered["ok"], true);
                assert_eq!(recovered["counts"]["pending"], 0);
            } else if path.starts_with("/stats?") {
                assert_eq!(recovered["summary"]["total_covenants"], 0);
                assert_eq!(recovered["summary"]["funded_covenants"], 0);
            } else {
                assert_eq!(recovered["total_covenants"], 0);
                assert_eq!(recovered["funded_covenants"], 0);
            }
        }
    }
    Value::Array(failures)
}
