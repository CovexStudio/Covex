//! Public creator records and retired routes. Everything runs in an empty
//! working directory with a private migrated PostgreSQL instance and a
//! disconnected client. Nothing in this probe signs, broadcasts or dials.
use super::{fields, record, write, Report, Service};
use crate::db::Db;
use serde_json::{json, Value};
use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use std::{env, fs, path::Path, process::Command};

const TEST: &str = "api_probe::creator::creator_outcomes";
const PIN: &str = "1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f";

async fn database(socket: &Path, token: &str) -> Db {
    let opts = PgConnectOptions::new()
        .socket(socket)
        .port(58945)
        .username("covex_fixture")
        .database("postgres")
        .options([("search_path", "app,public")]);
    let db = PgPoolOptions::new()
        .max_connections(2)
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

// Intentionally inert metadata for the legacy table layouts. No playable
// script, wallet, genesis or recorded output is required for discovery.
fn registries() {
    let shape = |id: u8| {
        json!({"template_hash":hex::encode([id;32]),
        "prefix_hex":"00","suffix_hex":"00","state_len":9,
        "state_fields":[{"name":"phase","type":{"kind":"int"}}]})
    };
    let mut opening = shape(0x10);
    opening["state_len"] = json!(51);
    opening["state_fields"] = json!([
        {"name":"opener_pk","type":{"kind":"fixed_bytes","len":32}},
        {"name":"color","type":{"kind":"int"}},
        {"name":"deposit","type":{"kind":"int"}}]);
    let workers: Vec<_> = (0..8u8)
        .map(|i| {
            let mut item = shape(0x20 + i);
            item["selector"] = json!(i);
            item["role"] = json!(format!("worker-{i}"));
            item
        })
        .collect();
    let joined = workers
        .iter()
        .map(|w| w["template_hash"].as_str().unwrap())
        .collect::<String>();
    write(
        "tables.json",
        &json!({
            "schema":"covex-chess-table-registry/1", "compiler":{"silverc_sha256":PIN},
            "tables":[{"template_hash":opening["template_hash"], "name":"Archive table",
                "listed":false,"clock_initial":6000,"open":opening,"mux":shape(0x11),
                "routes":workers,"route_templates_hex":joined}]
        }),
    );
    let mut game = shape(0x30);
    let more = json!({
        "kind":"checkers","title":"Archive checkers","contract":"Checkers",
        "listed":false, "moved_to":"/studio","shared_template":true,
        "ctor_params":[],"join_entry":"join","move_entries":["play"],
        "entries":{"join":{"dispatch_tag":"01000000"},"play":{"dispatch_tag":"02000000"}},
        "fee":{"default_bps":200,"listing":{
            "title":"Field notes","listing_id_hex":"a1".repeat(32),"fee_bps":175,
            "owner_pk_hex":"ff".repeat(32),"house":false,"vault_redeem_hex":"00",
            "vault_hash_hex":crate::compiler::blake2b256_hex(&[0]),
            "listing_cid_hex":"a2".repeat(32),"listing_open_redeem_hex":"00","listing_closed_redeem_hex":"0000"}}
    });
    game.as_object_mut()
        .unwrap()
        .extend(more.as_object().unwrap().clone());
    write(
        "events.json",
        &json!({"schema":"covex-event-template-registry/1",
        "compiler":{"silverc_sha256":PIN},"kinds":[game]}),
    );
}

fn claim() -> (String, String) {
    use kaspa_addresses::{Address, Prefix, Version};
    let address = Address::new(Prefix::Mainnet, Version::ScriptHash, &[0x41; 32]).to_string();
    let hash = "41".repeat(32);
    let id = "42".repeat(32);
    write(
        "claims/claims.json",
        &json!({(&hash):{
            "address":address,"script_hash":hash,"covenant_id":id,"site":{"name":"Field notes"},
            "claimed_at":200,"source":"contract FieldNotes() {}",
            "coin_at_claim":{"value_sompi":9007199254740993_u64},
            "proof_signature":"private-placeholder-must-not-leak"
        }}),
    );
    (hash, id)
}

// Expose the operation, intent and binding. A UUID exists only in this test
// process. Neither a challenge nor its nonce is copied into a receipt.
fn challenge(body: &Value, binding: &str, keys: &[&str]) -> Value {
    let nonce = body["nonce"].as_str().unwrap();
    assert_eq!(uuid::Uuid::parse_str(nonce).unwrap().get_version_num(), 4);
    let message = body["message"].as_str().unwrap();
    assert_eq!(message.matches(nonce).count(), 1);
    let mut observation = fields(body, keys);
    observation["message"] = json!(message.replace(nonce, "{nonce}"));
    observation["other_owner"] = json!(crate::consume_ownership_nonce(nonce, "wrong-fixture"));
    observation["first"] = json!(crate::consume_ownership_nonce(nonce, binding));
    observation["again"] = json!(crate::consume_ownership_nonce(nonce, binding));
    observation
}

fn denied(body: &Value) -> Value {
    assert!(body.get("nonce").is_none() && body.get("message").is_none());
    assert!(body["error"].as_str().is_some_and(|s| !s.trim().is_empty()));
    fields(body, &["ok"])
}

async fn refused(api: &Service, path: &str, status: u16) -> Value {
    let response = api.call("GET", path, Value::Null, "", status).await;
    let data = response.json();
    assert!(data["error"].as_str().is_some_and(|s| !s.trim().is_empty()));
    assert!(
        data.get("nonce").is_none() && data.get("claim").is_none() && data.get("coins").is_none()
    );
    json!({"status":response.status,"body":fields(&data,&["ok","code"])})
}

async fn challenges(api: &Service, report: &mut Report) {
    use kaspa_addresses::{Address, Prefix, Version};
    // An all-ones x-coordinate has no corresponding public key.
    let who = Address::new(Prefix::Mainnet, Version::PubKey, &[0xff; 32]).to_string();
    for (route, key, accepted, invalid) in [
        (
            "name-challenge",
            "display_name",
            "Field%20Notes",
            "%21%21%21",
        ),
        (
            "attest-challenge",
            "kas_domain",
            "field-notes.kas",
            "not-a-name.invalid",
        ),
    ] {
        let path = format!("/profile/{route}/{who}");
        let accept = api.get(&format!("{path}?{key}={accepted}")).await;
        let clear = api.get(&path).await;
        assert_ne!(accept["nonce"], clear["nonce"]);
        let items = ["ok", "expires_in_secs", "intent", key];
        let positive =
            json!({"set":challenge(&accept,&who,&items),"clear":challenge(&clear,&who,&items)});
        let reject = api.get(&format!("{path}?{key}={invalid}")).await;
        record(
            report,
            &format!("GET /profile/{route}/:address"),
            positive,
            denied(&reject),
        );
    }

    let path = format!("/paid-status/renewal-prompt-challenge/{who}");
    let first = api.get(&path).await;
    let second = api.get(&path).await;
    let keys = ["expires_in_secs"];
    let result = challenge(&first, &who, &keys);
    assert_eq!(challenge(&second, &who, &keys), result);
    assert_ne!(first["nonce"], second["nonce"]);
    record(
        report,
        "GET /paid-status/renewal-prompt-challenge/:address",
        result,
        api.unsupported("POST", &path).await,
    );

    let cid = "42".repeat(32);
    let digest = "ab".repeat(32);
    let config = format!("/terminal-config-challenge/{cid}");
    let old = api.get(&config).await;
    let current = api
        .get(&format!("{config}?revision=7&digest={digest}"))
        .await;
    let binding = format!("config-v2:{cid}:7:{digest}");
    let positive = json!({"legacy":challenge(&old,&cid,&["version"]),
        "current":challenge(&current,&binding,&["version"])});
    let mut failures = Vec::new();
    for query in [
        "revision=7".to_owned(),
        format!("digest={digest}"),
        format!("revision=-1&digest={digest}"),
        format!("revision=7&digest={}", digest.to_uppercase()),
    ] {
        let invalid = api
            .call("GET", &format!("{config}?{query}"), Value::Null, "", 400)
            .await;
        let data = invalid.json();
        assert!(data.get("nonce").is_none() && data["error"].is_string());
        failures.push(json!({"status":invalid.status,"success":data["success"]}));
    }
    record(
        report,
        "GET /terminal-config-challenge/:covenant_id",
        positive,
        json!({"invalid":failures}),
    );

    let hash = "41".repeat(32);
    let path = format!("/claim/challenge/{hash}");
    let tx = "9d".repeat(32);
    let simple = api.get(&path).await;
    let site = api
        .get(&format!("{path}?purpose=site&digest={digest}"))
        .await;
    let output = api
        .get(&format!("{path}?purpose=output&tx_id={tx}&index=3"))
        .await;
    let keys = ["ok", "ttl_secs"];
    let positive = json!({"proof":challenge(&simple,&format!("claim:{hash}"),&keys),
        "site":challenge(&site,&format!("claim-site:{hash}:{digest}"),&keys),
        "output":challenge(&output,&format!("claim-output:{hash}:{tx}:3"),&keys)});
    let incomplete = refused(api, &format!("{path}?purpose=output&tx_id={tx}"), 400).await;
    let extra = refused(api, &format!("{path}?index=3"), 400).await;
    let wrong = refused(api, &format!("{path}?purpose=site&digest=short"), 400).await;
    record(
        report,
        "GET /claim/challenge/:hash",
        positive,
        json!({"incomplete":incomplete,"extra":extra,"wrong":wrong}),
    );
    assert!(crate::ownership_nonce_store().lock().unwrap().is_empty());
}

async fn claims(api: &Service, report: &mut Report) {
    let (hash, id) = claim();
    let known = api.get(&format!("/claims/{hash}")).await;
    let by_id = api.get(&format!("/claims/by-cid/{id}")).await;
    assert_eq!(known, by_id);
    assert_eq!(known, api.get(&format!("/claims/{id}")).await);
    for (key, value, base) in [
        ("GET /claims/:hash", known, "/claims"),
        ("GET /claims/by-cid/:cid", by_id, "/claims/by-cid"),
    ] {
        let mut data = fields(
            &value,
            &[
                "ok",
                "key",
                "covenant_id",
                "latest_script_hash",
                "latest_script_hex",
                "live_status",
                "coins",
                "balance_sompi",
            ],
        );
        let c = &value["claim"];
        assert!(c.get("proof_signature").is_none());
        assert_eq!(value["latest_address"], c["address"]);
        assert_eq!(
            crate::covenant_claim::resolve_target(value["latest_address"].as_str().unwrap())
                .unwrap()
                .0,
            hash
        );
        data["claim"] = fields(c, &["script_hash", "source", "coin_at_claim", "site"]);
        data["node_error"] = json!(value["node_error"].as_str().is_some_and(|v| !v.is_empty()));
        let absent = refused(api, &format!("{base}/{}", "ee".repeat(32)), 404).await;
        let malformed = refused(api, &format!("{base}/short"), 400).await;
        record(
            report,
            key,
            data,
            json!({"absent":absent,"malformed":malformed}),
        );
    }
    // A valid request in a disconnected process must not report a zero balance.
    let unavailable = refused(api, &format!("/claim/lookup?q={hash}"), 503).await;
    let bad = refused(api, "/claim/lookup?q=invalid", 400).await;
    assert_eq!(unavailable["body"]["code"], "node_unavailable");
    assert_eq!(bad["body"]["code"], "bad_target");
}

async fn malformed(api: &Service, path: &str) -> Value {
    let response = api
        .call("POST", path, json!({"state":false}), "", 422)
        .await;
    assert!(!response.bytes.is_empty());
    assert!(response.headers[axum::http::header::CONTENT_TYPE]
        .to_str()
        .unwrap()
        .starts_with("text/plain"));
    json!({"status":response.status,"message":!response.bytes.is_empty()})
}

async fn retired(api: &Service, report: &mut Report) {
    // No funding inputs. The retired handlers must refuse structurally valid
    // legacy submissions before invoking any preparation or recording logic.
    assert!(crate::event_templates::RETIRE_CREATE);
    let point = json!({"covenant_id":"42".repeat(32),"coin_tx_id":"ff".repeat(32),
        "coin_value_sompi":1_020_000_000,"redeem_hex":"00"});
    let mut deposit = point.clone();
    deposit["choice"] = json!(0);
    deposit["amount"] = json!(123);
    deposit["owner_pk_hex"] = json!("ff".repeat(32));
    let opening = json!({"opener_pk_hex":"ff".repeat(32),"deposit_sompi":1_020_000_000,
        "outpoint_hex":"ff".repeat(32),"input_amount":1_020_600_000,"spender_script_hex":"00"});
    for (route, input) in [
        (
            "/events/templates/:kind/prepare-create",
            json!({"state":{"phase":1}}),
        ),
        (
            "/events/templates/:kind/instances",
            json!({"genesis_tx_id":"ff".repeat(32),
             "redeem_hex":"00","value_sompi":1_020_000_000}),
        ),
        ("/events/templates/:kind/prepare-join", point.clone()),
        ("/events/templates/:kind/prepare-deposit", deposit),
        ("/chess/table/:hash/prepare-open", opening),
        ("/chess/table/:hash/prepare-join", point),
        (
            "/games/:kind/prepare-create",
            json!({"creator_pk":"ff".repeat(32),"stake_sompi":1_000_000_000}),
        ),
    ] {
        let path = route
            .replace(":kind", "checkers")
            .replace(":hash", &"10".repeat(32));
        let result = api.call("POST", &path, input, "", 410).await;
        record(
            report,
            &format!("POST {route}"),
            json!({"status":result.status,"body":result.json()}),
            malformed(api, &path).await,
        );
    }
}

fn catalog_summary(body: &Value) -> Value {
    let rows = body["templates"].as_array().unwrap();
    let mut by_reality = std::collections::BTreeMap::new();
    let mut ids = std::collections::BTreeSet::new();
    for row in rows {
        assert_eq!(row["official"], true);
        assert_eq!(row["price_kas"], 0);
        assert!(ids.insert(row["id"].as_str().unwrap()));
        *by_reality
            .entry(row["reality"].as_str().unwrap())
            .or_insert(0_u32) += 1;
    }
    use sha2::Digest;
    json!({"total":body["total"],"unique":ids.len(),"reality":by_reality,
           "digest":hex::encode(sha2::Sha256::digest(serde_json::to_vec(body).unwrap()))})
}

async fn marketplace(api: &Service, report: &mut Report) {
    let before = api.get("/marketplace/templates").await;
    record(
        report,
        "GET /marketplace/templates",
        catalog_summary(&before),
        api.unsupported("POST", "/marketplace/templates").await,
    );
    let path = "/marketplace/publish";
    let result = api
        .call(
            "POST",
            path,
            json!({"name":"Field notes","author":"Fixture","price_kas":1}),
            "",
            501,
        )
        .await;
    let message = result.json();
    assert!(message["error"]
        .as_str()
        .is_some_and(|s| !s.trim().is_empty()));
    let failure = malformed(api, path).await;
    let after = api.get("/marketplace/templates").await;
    let disabled =
        json!({"status":result.status,"success":message["success"],"unchanged":before==after});
    record(report, "POST /marketplace/publish", disabled, failure);
}

async fn rejected(api: &Service, path: &str, status: u16) -> Value {
    let response = api.call("GET", path, Value::Null, "", status).await;
    let data = response.json();
    assert!(data["error"].as_str().is_some_and(|s| !s.trim().is_empty()));
    assert!(data.get("games").is_none() && data.get("source").is_none());
    json!({"status":response.status,"success":data["success"]})
}

fn amount(row: &Value) -> Value {
    let mut result = fields(row, &["tvl_sompi", "tvl_kas"]);
    result["instances_error"] = json!(row["instances_error"]
        .as_str()
        .is_some_and(|s| !s.is_empty()));
    result
}

fn table(row: &Value) -> Value {
    fields(
        row,
        &[
            "name",
            "template_hash",
            "clock_initial_daa",
            "listed",
            "mux_template",
            "route_templates",
            "fee",
        ],
    )
}

fn template(row: &Value) -> Value {
    let mut t = fields(
        row,
        &[
            "title",
            "kind",
            "contract",
            "listed",
            "template_hash",
            "instances",
        ],
    );
    t["amount"] = amount(row);
    t["create"] = fields(&row["create"], &["open", "retired", "route"]);
    t
}

fn templates(data: &Value) -> Value {
    let mut out = fields(data, &["success", "registry_error", "virtual_daa_score"]);
    out["templates"] = json!(data["templates"]
        .as_array()
        .unwrap()
        .iter()
        .map(template)
        .collect::<Vec<_>>());
    out
}

fn only<'a>(data: &'a Value, k: &str) -> &'a Value {
    let rows = data[k].as_array().unwrap();
    assert_eq!(rows.len(), 1);
    &rows[0]
}

async fn discovery(api: &Service, db: &Db, report: &mut Report) {
    let tables = api.get("/chess/tables").await;
    let mut all = fields(&tables, &["success", "compiler_sha256"]);
    all["table"] = table(only(&tables, "tables"));
    let hash = "10".repeat(32);
    let path = format!("/chess/table/{hash}");
    let opened = api.get(&path).await;
    assert_eq!(opened["family"]["template_hash"], hash);
    assert_eq!(opened["family"]["routes"].as_array().unwrap().len(), 8);
    let unknown = rejected(api, &format!("/chess/table/{}", "99".repeat(32)), 404).await;
    record(
        report,
        "GET /chess/table/:hash",
        json!({"success":opened["success"],"table":table(&opened["table"])}),
        unknown,
    );
    let games = api.get(&format!("{path}/games?limit=1")).await;
    assert_eq!(games["table"], opened["table"]);
    let list = api.get("/events/templates").await;
    assert_eq!(api.get("/events/templates").await, list);
    let one = api.get("/events/templates/checkers").await;
    assert_eq!(list["templates"][1], *only(&one, "templates"));
    let kinds = api.get("/games/kinds").await;
    let game = only(&kinds, "kinds");
    let mut known = fields(
        game,
        &[
            "kind",
            "title",
            "contract",
            "template_hash",
            "entries",
            "fee",
        ],
    );
    known["limits"] = fields(
        &game["limits"],
        &[
            "min_stake_sompi",
            "move_fee_cap_sompi",
            "payout_fee_cap_sompi",
        ],
    );
    known["vault"] = fields(&game["vault"], &["hash_hex", "listing_id_hex", "house"]);
    let entries = api.get("/games/listings").await;
    let listing_keys = [
        "kind",
        "listing_id_hex",
        "fee_bps",
        "house",
        "vault_hash_hex",
        "listing_cid_hex",
        "on_chain_close",
        "legacy",
        "title",
    ];
    let mut listings = fields(
        &entries,
        &["success", "house_fee_bps", "publish_fee_range_bps"],
    );
    listings["listing"] = fields(only(&entries, "listings"), &listing_keys);
    let events_path = "/events/listings?kind=checkers";
    let events = api.get(events_path).await;
    let event = only(&events, "listings");
    assert_eq!(fields(event, &listing_keys), listings["listing"]);
    assert_eq!(
        event["vault_address"],
        only(&entries, "listings")["vault_address"]
    );
    let mut selected = fields(
        event,
        &["status", "source_sha256", "source_verified", "source_url"],
    );
    selected["listing"] = fields(event, &listing_keys);
    selected["amount"] = amount(event);
    let hidden = api
        .get("/events/listings?kind=checkers&owner=unrelated")
        .await;
    let source = api
        .get(&format!("/events/listing/{}/source", "a1".repeat(32)))
        .await;
    let not_found = rejected(
        api,
        &format!("/events/listing/{}/source", "a0".repeat(32)),
        404,
    )
    .await;
    assert!(source.get("source").is_none() && source.get("proof").is_none());
    record(
        report,
        "GET /events/listing/:lid/source",
        fields(
            &source,
            &[
                "success",
                "kind",
                "listing_id_hex",
                "verified",
                "constructor",
            ],
        ),
        not_found,
    );

    // Invalidate a warm snapshot with one failing table. Neither consumer
    // should cache failed reads or keep the old zero during the interruption.
    sqlx::query("ALTER TABLE app.event_template_instances RENAME TO paused_instances")
        .execute(db)
        .await
        .unwrap();
    let failure = api.get("/events/templates/checkers").await;
    let partial = api.get(events_path).await;
    let partial_full = api.get("/events/templates").await;
    assert_eq!(partial_full["templates"][1], *only(&failure, "templates"));
    assert_eq!(list["templates"][0], partial_full["templates"][0]);
    sqlx::query("ALTER TABLE app.paused_instances RENAME TO event_template_instances")
        .execute(db)
        .await
        .unwrap();
    assert_eq!(api.get("/events/templates").await, list);
    assert_eq!(api.get(events_path).await, events);
    let missing = rejected(api, "/events/templates/unknown", 404).await;
    record(
        report,
        "GET /events/templates/:kind",
        templates(&one),
        json!({"unknown":missing,"unreadable":amount(only(&failure,"templates"))}),
    );

    db.close().await;
    let game_error = rejected(api, &format!("{path}/games"), 503).await;
    record(
        report,
        "GET /chess/table/:hash/games",
        fields(&games, &["success", "games", "next_cursor"]),
        game_error,
    );
    let outage = api.get("/events/templates").await;
    let down = api.get("/events/templates/chess").await;
    assert_eq!(outage["templates"][0], *only(&down, "templates"));
    let unavailable = api.get(events_path).await;
    record(
        report,
        "GET /events/templates",
        templates(&list),
        templates(&outage),
    );
    record(
        report,
        "GET /events/listings",
        selected,
        json!({
            "filtered":fields(&hidden,&["success","listings"]),
            "interrupted":amount(only(&partial,"listings")),"closed":amount(only(&unavailable,"listings"))
        }),
    );

    fs::remove_file("tables.json").unwrap();
    record(
        report,
        "GET /chess/tables",
        all,
        rejected(api, "/chess/tables", 503).await,
    );
    // Keep an installed event registry but replace the game with an
    // unrelated kind and a vault whose script does not match its digest.
    let mut unrelated = super::read(Path::new("events.json"));
    unrelated["kinds"][0]["kind"] = json!("field-notes");
    unrelated["kinds"][0]["fee"]["listing"]["vault_hash_hex"] = json!("aa".repeat(32));
    write("events.json", &unrelated);
    fs::File::open("events.json")
        .unwrap()
        .set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_secs(60))
        .unwrap();
    assert!(crate::event_templates::load_registry()
        .unwrap()
        .kind("field-notes")
        .is_some());
    let missing_kinds = api.get("/games/kinds").await;
    let missing_listings = api.get("/games/listings").await;
    record(
        report,
        "GET /games/kinds",
        json!({"success":kinds["success"],"kind":known}),
        missing_kinds,
    );
    record(
        report,
        "GET /games/listings",
        listings,
        fields(&missing_listings, &["success", "listings"]),
    );
}

async fn inspect(db: &Db) -> Report {
    let api = Service(crate::app_router(
        db.clone(),
        crate::wrpc::direct_client("ws://127.0.0.1:1").unwrap(),
    ));
    registries();
    let mut report = Report::new();
    challenges(&api, &mut report).await;
    claims(&api, &mut report).await;
    marketplace(&api, &mut report).await;
    retired(&api, &mut report).await;
    discovery(&api, db, &mut report).await;
    report
}

#[tokio::test]
#[ignore = "requires isolated PostgreSQL via scripts/feature-evidence/api_creator.py"]
async fn creator_outcomes() {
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
        ("COVEX_CLAIMS_DIR", "./claims"),
        ("COVEX_TIER_PRICING_FILE", "./absent-prices.json"),
        ("COVEX_EVENT_TEMPLATE_REGISTRY", "./events.json"),
        ("COVEX_CHESS_TABLE_REGISTRY", "./tables.json"),
    ];
    if env::var_os("COVEX_CREATOR_CHILD").is_some() {
        assert_eq!(env::current_dir().unwrap(), work);
        assert!(work.read_dir().unwrap().next().is_none() && env::var_os("DATABASE_URL").is_none());
        for (k, v) in vars {
            assert_eq!(env::var(k).unwrap(), v);
        }
        fs::create_dir("data").unwrap();
        fs::create_dir("claims").unwrap();
        write("data/projects.json", &json!({}));
        write("data/coins.json", &json!({}));
        let db = database(&root.parent().unwrap().join("socket"), &token).await;
        let result = inspect(&db).await;
        println!("COVEX_CREATOR {}", Value::Object(result));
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
        .env("COVEX_INDEXED_FIXTURE", &token)
        .env("COVEX_INDEXED_ROOT", &root)
        .env("COVEX_CREATOR_CHILD", "yes")
        .envs(vars)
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
        .split_once("COVEX_CREATOR ")
        .expect("missing creator results");
    let result: Value = serde_json::from_str(raw.lines().next().unwrap()).unwrap();
    println!("COVEX_CREATOR {result}");
}
