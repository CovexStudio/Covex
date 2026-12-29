//! HTTP-level integration tests for the Covex backend router.
//!
//! These are the first tests that drive the REAL axum router (`crate::app_router`)
//! end to end: routing, extractors, middleware, and status codes on the money paths.
//! They use `tower::ServiceExt::oneshot`, so no socket is bound and no background
//! worker runs - the router is exercised purely in-process over a fresh test DB.
//!
//! Coverage is added in two waves: this file starts with the harness plus a few
//! self-tests that prove the harness itself works (router builds and serves, the
//! JSON extractor is reached, and the BIP340 test signer produces signatures the
//! backend's own verify path accepts). The money-path suite builds on top of it.

use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::Router;
use serde_json::{json, Value};
use tower::ServiceExt; // for `oneshot`

use crate::db;

/// A fully-migrated, per-test Postgres database.
///
/// Every DB-touching test below is `#[sqlx::test]`: the macro creates one EPHEMERAL
/// database per test (via `DATABASE_URL`, which CI exports for a service container)
/// and hands us its `PgPoolOptions` + `PgConnectOptions`. This helper then connects
/// EXACTLY the way production `db::open_db` does - `search_path=app,public` pinned in
/// the startup packet (load-bearing: every query uses unqualified table names) - and
/// applies `backend/migrations/*.sql` idempotently, so stateful flows (write on one
/// request, read on the next) run against the real shipping schema.
async fn test_pool(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) -> db::Db {
    let conn_opts = conn_opts.options([("search_path", "app,public")]);
    // ONE CONNECTION PER CASE. Each #[sqlx::test] case gets its own ephemeral
    // database and its own pool, and cargo runs them across every core, so a
    // default-sized pool per case multiplies into the server connection limit
    // and cases begin failing during SETUP, having graded nothing.
    let pool = pool_opts
        .max_connections(1)
        .connect_with(conn_opts)
        .await
        .expect("connect test pool");
    sqlx::query("CREATE SCHEMA IF NOT EXISTS app")
        .execute(&pool)
        .await
        .expect("create schema app");
    crate::db::apply_test_migrations(&pool).await;
    pool
}

/// Build the wRPC client the router needs for the broadcast routes. `direct_client`
/// only constructs the client; it performs no network I/O until `connect` is called
/// (which these tests never do), so no live Kaspa node is required.
fn test_client() -> std::sync::Arc<kaspa_wrpc_client::KaspaRpcClient> {
    crate::wrpc::direct_client("ws://127.0.0.1:17217").expect("build wRPC client")
}

/// The real router over a test DB (the pool handle is a cheap clone).
fn test_app(db: &db::Db) -> Router {
    crate::app_router(db.clone(), test_client())
}

/// A BIP340 test signer: mints a schnorr P2PK `kaspatest:` address and signs the
/// backend's ownership challenge exactly as a real wallet (KasWare) would, namely
/// `hash = PersonalMessageSigningHash(message)` then a schnorr signature over that
/// digest. This mirrors the verify path in `crate::kaspa_msg::verify_message`.
struct TestSigner {
    keypair: secp256k1::Keypair,
    address: String,
}

impl TestSigner {
    fn new(secret_byte: u8) -> Self {
        Self::for_network(secret_byte, "testnet-12")
    }

    fn for_network(secret_byte: u8, network: &str) -> Self {
        let sk = [secret_byte; 32];
        let keypair = secp256k1::Keypair::from_seckey_slice(secp256k1::SECP256K1, &sk)
            .expect("valid secret key");
        let xonly = keypair.x_only_public_key().0.serialize();
        let address = kaspa_addresses::Address::new(
            crate::covenant_builder::prefix_for_network(network),
            kaspa_addresses::Version::PubKey,
            &xonly,
        )
        .to_string();
        Self { keypair, address }
    }

    /// Sign a message string with the backend's personal-message scheme; returns hex.
    fn sign(&self, message: &str) -> String {
        let mut hasher = kaspa_hashes::PersonalMessageSigningHash::new();
        hasher.write(message.as_bytes());
        let hash = hasher.finalize();
        let msg = secp256k1::Message::from_digest(hash.as_bytes());
        let sig: [u8; 64] = *self.keypair.sign_schnorr(msg).as_ref();
        hex::encode(sig)
    }
}

/// Read a oneshot response into `(status, parsed-json-body)`.
async fn read_json(resp: axum::response::Response) -> (StatusCode, Value) {
    let status = resp.status();
    let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX)
        .await
        .expect("collect body");
    let json = if bytes.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&bytes).unwrap_or(Value::Null)
    };
    (status, json)
}

/// Attach `ConnectInfo` for `ip`, the way a real server does.
///
/// `oneshot` binds no socket, so nothing populates `ConnectInfo` unless a test puts it there. That
/// matters since the limiter started keying on the real TCP peer by default and treating `X-Real-IP`
/// as untrusted unless `COVEX_TRUST_PROXY` is set: without this, every simulated client collapses
/// into the single fallback bucket, they share one process-global token bucket, and tests interfere
/// with each other. Setting the env var instead would be worse - the flag is read through a
/// `OnceLock`, so whichever test touched it first would decide the behaviour for the whole binary.
///
/// The `x-real-ip` header is still set deliberately: it keeps each request carrying a header that
/// the limiter must IGNORE, so the untrusted-header path is exercised on every call rather than
/// only in the unit tests.
fn with_peer(mut req: Request<Body>, ip: &str) -> Request<Body> {
    let addr: std::net::SocketAddr = format!("{ip}:40000")
        .parse()
        .expect("test client ip must parse as an address");
    req.extensions_mut()
        .insert(axum::extract::ConnectInfo(addr));
    req
}

/// POST a JSON body to `uri` as client `ip`. Every test passes a UNIQUE `ip` so its requests get a
/// fresh limiter bucket and never collide with other tests running in parallel.
async fn post_json(app: &Router, uri: &str, ip: &str, body: Value) -> (StatusCode, Value) {
    let req = Request::builder()
        .method("POST")
        .uri(uri)
        .header("content-type", "application/json")
        .header("x-real-ip", ip)
        .body(Body::from(
            serde_json::to_vec(&body).expect("serialize body"),
        ))
        .expect("build request");
    let resp = app
        .clone()
        .oneshot(with_peer(req, ip))
        .await
        .expect("router response");
    read_json(resp).await
}

/// GET `uri` as client `ip`.
async fn get_json(app: &Router, uri: &str, ip: &str) -> (StatusCode, Value) {
    let req = Request::builder()
        .method("GET")
        .uri(uri)
        .header("x-real-ip", ip)
        .body(Body::empty())
        .expect("build request");
    let resp = app
        .clone()
        .oneshot(with_peer(req, ip))
        .await
        .expect("router response");
    read_json(resp).await
}

// ─────────────────────────── harness self-tests ───────────────────────────

#[sqlx::test(migrations = false)]
async fn harness_router_serves_health(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    let db = test_pool(pool_opts, conn_opts).await;
    let app = test_app(&db);
    let (status, body) = get_json(&app, "/health", "198.51.100.1").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["status"], "ok");
}

#[sqlx::test(migrations = false)]
async fn harness_post_extractor_reaches_handler(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    // Drives the POST path + JSON extractor end to end over the real router: an
    // unknown address gets the free tier with no token (the paywall default).
    let db = test_pool(pool_opts, conn_opts).await;
    let app = test_app(&db);
    let (status, body) = post_json(
        &app,
        "/auth-session",
        "198.51.100.2",
        json!({ "address": "kaspatest:qharness", "network": "testnet-12" }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["tier"], "FREE");
    assert!(body["token"].is_null());
}

#[test]
fn harness_test_signer_matches_backend_verify() {
    // The test signer must produce signatures the backend's own verify path accepts,
    // otherwise the covenant-metadata signing tests below would prove nothing.
    let signer = TestSigner::new(0x11);
    let covenant_id = "harnesscovenantid";
    let nonce = "harness-nonce-1234";
    let message = format!("covex-config:{covenant_id}:{nonce}");
    let sig = signer.sign(&message);
    let ok =
        crate::verify_deployer_address_control_signature(&signer.address, &sig, nonce, covenant_id)
            .expect("well-formed signature");
    assert!(ok, "backend must accept the test signer's signature");
}

// ─────────────────────────── money-path seed helpers ───────────────────────────

/// Seed a confirmed paid account through the real DB path so the paywall reads it
/// exactly as production would. Paid tiers share the same deployment grant.
async fn seed_paid_account(db: &db::Db, address: &str, tier: &str) {
    crate::db::upgrade_account(db, address, tier, "test-payment-tx", "testnet-12")
        .await
        .expect("seed paid account");
}

/// Force an account to have spent all its deployment credits.
async fn exhaust_deploys(db: &db::Db, address: &str) {
    sqlx::query(
        "UPDATE accounts SET deployments_used = max_deployments
         WHERE address = $1 AND network = 'testnet-12'",
    )
    .bind(address)
    .execute(db)
    .await
    .expect("exhaust deploys");
}

/// How many deployment credits the account has spent.
async fn deployments_used(db: &db::Db, address: &str) -> i64 {
    sqlx::query_scalar(
        "SELECT deployments_used FROM accounts WHERE address = $1 AND network = 'testnet-12'",
    )
    .bind(address)
    .fetch_one(db)
    .await
    .expect("read deployments_used")
}

/// Insert a token row that is already EXPIRED and never used, bypassing create_auth_token
/// (which always issues a live token). Used to prove the expired-token consume fails closed.
async fn insert_expired_token(db: &db::Db, token: &str, address: &str) {
    sqlx::query(
        "INSERT INTO auth_tokens
             (token, address, network, tier, used_for_deploy, created_at, expires_at)
         VALUES ($1, $2, 'testnet-12', 'PRO', 0,
                 extract(epoch from now())::bigint - 7200,
                 extract(epoch from now())::bigint - 3600)",
    )
    .bind(token)
    .bind(address)
    .execute(db)
    .await
    .expect("insert expired token");
}

/// Seed a covenant row with a known on-chain creator so the metadata handler takes the
/// "indexed covenant with a known creator" branch.
async fn seed_covenant_with_creator(db: &db::Db, tx_id: &str, creator: &str) {
    sqlx::query(
        "INSERT INTO covenants (tx_id, address, creator_addr, network)
         VALUES ($1, 'kaspatest:qcovaddr', $2, 'testnet-12')",
    )
    .bind(tx_id)
    .bind(creator)
    .execute(db)
    .await
    .expect("seed covenant");
}

/// Count persisted metadata/UI rows for a covenant (used to prove fail-closed = no write).
async fn generated_ui_count(db: &db::Db, covenant_id: &str) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM generated_uis WHERE covenant_id = $1")
        .bind(covenant_id)
        .fetch_one(db)
        .await
        .expect("count generated_uis")
}

// ─────────────────────────── paywall: auth-session / consume ───────────────────────────

// (1) An unpaid / unknown address gets the free tier and no token.
#[sqlx::test(migrations = false)]
async fn paywall_unpaid_address_gets_free_tier_no_token(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    let db = test_pool(pool_opts, conn_opts).await;
    let app = test_app(&db);
    let (status, body) = post_json(
        &app,
        "/auth-session",
        "203.0.113.11",
        json!({ "address": "kaspatest:qunpaid", "network": "testnet-12" }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["tier"], "FREE");
    assert!(body["token"].is_null());
    assert!(body["error"]
        .as_str()
        .unwrap()
        .contains("No verified payment"));
}

// (2) A seeded paid account is issued a one-time token with the documented shape/expiry.
#[sqlx::test(migrations = false)]
async fn paywall_paid_account_issues_token(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    let db = test_pool(pool_opts, conn_opts).await;
    let addr = "kaspatest:qpaidpro";
    seed_paid_account(&db, addr, "PRO").await;
    let app = test_app(&db);
    let (status, body) = post_json(
        &app,
        "/auth-session",
        "203.0.113.12",
        json!({ "address": addr, "network": "testnet-12" }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["tier"], "PRO");
    assert!(body["token"].is_string());
    assert!(!body["token"].as_str().unwrap().is_empty());
    assert_eq!(body["expires_in_secs"], 3600);
    // An in-window customer: the tier is active and the route says when it ends, so nothing has
    // to guess. This is the same value /api/paid-status serves for the same wallet.
    assert_eq!(body["tier_status"], "active");
    assert!(
        body["tier_expires_at"].is_i64(),
        "an active tier must carry its expiry alongside the label"
    );
}

/// Backdate an account's `paid_at` so the read-side validity window (30 days) has closed on it.
/// Nothing else changes: the tier, the active flag and the unused deployment credit all stay,
/// which is exactly the production shape of a lapsed customer who never spent what they bought.
async fn expire_paid_account(db: &db::Db, address: &str) {
    sqlx::query(
        // The WINDOW is expires_at, so an expiry fixture has to move it. Backdating only
        // paid_at stopped meaning "expired" when upgrade_account started stamping the
        // window explicitly, and a fixture that no longer expires anything would leave
        // the assertions below passing over a live account. paid_at and created_at move
        // too, so the row still looks exactly like an old payment from every angle.
        "UPDATE accounts SET paid_at = extract(epoch from now())::bigint - $2 - 10,
                             created_at = extract(epoch from now())::bigint - $2 - 10,
                             expires_at = extract(epoch from now())::bigint - 10
         WHERE address = $1",
    )
    .bind(address)
    .bind(db::PAID_TIER_VALIDITY_SECS)
    .execute(db)
    .await
    .expect("expire paid account");
}

/// The tier label persisted with a minted token, which `consume` echoes back to the client.
async fn stored_token_tier(db: &db::Db, token: &str) -> String {
    sqlx::query_scalar("SELECT tier FROM auth_tokens WHERE token = $1")
        .bind(token)
        .fetch_one(db)
        .await
        .expect("read auth_tokens.tier")
}

/// (2b) THE TIER ORACLE IS CLOSED. `/api/auth-session` mints its token off the ANY-AGE tier read
/// on purpose - a purchased deployment credit must survive the visibility window - but the value
/// it REPORTS and STORES must be the bounded one. Otherwise a client can ask this route "what
/// tier is this wallet" and get an answer `/api/paid-status` has already expired, which is a
/// 30-day window with a documented way around it.
///
/// The account here is lapsed and has an unused credit, so both halves are visible at once.
#[sqlx::test(migrations = false)]
async fn auth_session_reports_the_bounded_tier_and_still_honours_the_purchased_credit(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    let db = test_pool(pool_opts, conn_opts).await;
    let customer = TestSigner::new(0x71);
    let addr = customer.address.as_str();
    seed_paid_account(&db, addr, "MAX").await;
    expire_paid_account(&db, addr).await;
    let app = test_app(&db);
    let ip = "203.0.113.31";

    // The row is untouched by expiry: still MAX, still active, credit unspent. This is what the
    // any-age read sees, and what a naive handler would have echoed onto the wire.
    let (tier, active): (String, i16) =
        sqlx::query_as("SELECT tier, is_active FROM accounts WHERE address = $1")
            .bind(addr)
            .fetch_one(&db)
            .await
            .expect("account row");
    assert_eq!(tier, "MAX");
    assert_eq!(active, 1);

    let (status, body) = post_json(
        &app,
        "/auth-session",
        ip,
        json!({ "address": addr, "network": "testnet-12" }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    // THE CREDIT SURVIVES: a token is still issued, because credits are bought by count and are
    // never revoked by the clock.
    let token = body["token"]
        .as_str()
        .expect("a lapsed customer with an unused credit must still be issued a token")
        .to_string();

    // THE TIER DOES NOT: the wire value is the BOUNDED read, so an expired MAX cannot be read
    // back through this route as a current MAX.
    assert_eq!(
        body["tier"], "FREE",
        "an expired tier must NOT come back as current through /api/auth-session; that is the \
         oracle this split closes"
    );
    assert_ne!(
        body["tier"], "MAX",
        "the any-age tier must never reach the client as 'tier'"
    );
    // The route explains itself instead of just going quiet: same status vocabulary as
    // /api/paid-status, and a date. `tier_expires_at` is the TIER's clock, not the token's -
    // `expires_in_secs` is still the one-hour token TTL.
    assert_eq!(body["tier_status"], "lapsed");
    assert!(body["tier_expires_at"].is_i64());
    assert_eq!(body["expires_in_secs"], 3600);

    //...and it is not smuggled out through the stored label either, which consume echoes.
    assert_eq!(
        stored_token_tier(&db, &token).await,
        "FREE",
        "auth_tokens.tier is a reported label, so it must carry the bounded tier"
    );
    let (_s, consumed) =
        post_json(&app, "/auth-session/consume", ip, json!({ "token": token })).await;
    assert_eq!(
        consumed["consumed"], true,
        "the purchased credit is spendable"
    );
    assert_eq!(
        consumed["tier"], "FREE",
        "the consume echo must not resurrect the expired tier either"
    );

    // And the two endpoints now agree about the customer instead of contradicting each other.
    let (_s, paid) = get_json(
        &app,
        &format!("/paid-status?address={addr}&network=testnet-12"),
        "203.0.113.32",
    )
    .await;
    assert!(paid["highest_tier"].is_null());
    assert_eq!(paid["status"], "lapsed");
    assert_eq!(paid["lapsed_tier"], "MAX");
}

// ─────────────────────────── /paid-status: the expiry contract ───────────────────────────

/// The storefront sells a tier; this endpoint is the only thing that can tell a customer when it
/// ends. It must serve an ACTIVE tier with an absolute expiry, and it must distinguish a lapse
/// from "never paid" and from "we could not answer", because a UI that fails closed to FREE
/// otherwise shows all three as the same silent downgrade.
#[sqlx::test(migrations = false)]
async fn paid_status_serves_the_expiry_and_separates_lapsed_free_and_unavailable(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    let db = test_pool(pool_opts, conn_opts).await;
    let app = test_app(&db);
    let customer = TestSigner::new(0x72);
    let paid = customer.address.as_str();
    seed_paid_account(&db, paid, "BUILDER").await;

    // ACTIVE: the tier, the date it ends, and how long is left.
    let (status, body) = get_json(
        &app,
        &format!("/paid-status?address={paid}&network=testnet-12"),
        "203.0.113.33",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["highest_tier"], "BUILDER");
    assert_eq!(body["status"], "active");
    assert_eq!(body["validity_secs"], db::PAID_TIER_VALIDITY_SECS);
    let paid_at = body["paid_at"].as_i64().expect("paid_at");
    let expires_at = body["expires_at"].as_i64().expect("expires_at");
    assert_eq!(
        expires_at,
        paid_at + db::PAID_TIER_VALIDITY_SECS,
        "expires_at must be exactly one validity period after the payment that bought the tier"
    );
    let left = body["expires_in_secs"].as_i64().expect("expires_in_secs");
    // The upper bound carries deliberate slack, and the reason is a real property of the pair of
    // clocks involved rather than test flakiness: `paid_at` is written by Postgres as
    // `extract(epoch from now())::bigint`, and that cast ROUNDS to the nearest second, while the
    // countdown subtracts a process clock read that TRUNCATES. So a payment made moments ago can
    // legitimately report one second MORE than the nominal window. Asserting `<= validity` here
    // failed on 3 of 5 consecutive runs for exactly that reason and would have been a false
    // alarm in CI forever. See the note on `paid_status_json`.
    assert!(
        left > db::PAID_TIER_VALIDITY_SECS - 60 && left <= db::PAID_TIER_VALIDITY_SECS + 2,
        "a payment made moments ago must have nearly the whole window left, got {left}"
    );
    assert!(body["expires_at_iso"].is_string());

    // LAPSED: same wallet, window closed. highest_tier is null exactly as before, but the caller
    // can now name the tier and the date instead of showing an unexplained FREE.
    expire_paid_account(&db, paid).await;
    let (_s, lapsed) = get_json(
        &app,
        &format!("/paid-status?address={paid}&network=testnet-12"),
        "203.0.113.34",
    )
    .await;
    assert!(lapsed["highest_tier"].is_null());
    assert_eq!(lapsed["status"], "lapsed");
    assert_eq!(lapsed["lapsed_tier"], "BUILDER");
    assert_eq!(lapsed["expires_in_secs"], 0);
    assert!(lapsed["expires_at"].as_i64().expect("expires_at") < paid_at + 1);

    // FREE: a wallet that never paid. Same null tier, DIFFERENT status.
    let (_s, free) = get_json(
        &app,
        &format!(
            "/paid-status?address={}&network=testnet-12",
            TestSigner::new(0x73).address
        ),
        "203.0.113.35",
    )
    .await;
    assert!(free["highest_tier"].is_null());
    assert_eq!(free["status"], "free");
    assert!(free["lapsed_tier"].is_null());
    assert!(free["expires_at"].is_null());

    // UNAVAILABLE: we graded nothing, so we claim nothing. Never reported as "free".
    let (_s, unavailable) = get_json(&app, "/paid-status", "203.0.113.36").await;
    assert!(unavailable["highest_tier"].is_null());
    assert_eq!(unavailable["status"], "unavailable");
    assert_ne!(
        unavailable["status"], free["status"],
        "an answer we could not compute must not look like a computed FREE"
    );
    assert!(unavailable["error"].is_string());

    // Malformed or cross-network input cannot return a free tier, a receipt
    // or an arbitrary value reflected into the public response.
    for query in [
        "address=kaspatest:qneverpaid&network=testnet-12".to_string(),
        format!("address={paid}&network=mainnet"),
        format!("address={paid}&network=other"),
    ] {
        let (_, other) = get_json(&app, &format!("/paid-status?{query}"), "203.0.113.237").await;
        assert_eq!(other["status"], "unavailable");
        assert!(other["address"].is_null());
        assert!(other["network"].is_null());
        assert!(other["renewal"].is_null());
    }

    // The three null-tier answers are distinguishable pairwise, which is the whole finding.
    assert_ne!(lapsed["status"], free["status"]);
    assert_ne!(lapsed["status"], unavailable["status"]);
}

// (3) A paid account that has spent all its credits is refused (deployments_exhausted).
#[sqlx::test(migrations = false)]
async fn paywall_exhausted_credits_refuses(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    let db = test_pool(pool_opts, conn_opts).await;
    let addr = "kaspatest:qexhausted";
    seed_paid_account(&db, addr, "BUILDER").await;
    exhaust_deploys(&db, addr).await;
    let app = test_app(&db);
    let (status, body) = post_json(
        &app,
        "/auth-session",
        "203.0.113.13",
        json!({ "address": addr, "network": "testnet-12" }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["deployments_exhausted"], true);
    assert!(body["token"].is_null());
    // Exhausting credits does not change the paid visibility window.
    assert_eq!(body["tier"], "BUILDER");
    assert_eq!(body["tier_status"], "active");
    assert!(body["tier_expires_at"].as_i64().is_some_and(|t| t > 0));
}

// (4) Consume a token once (success + credit spent); replaying the SAME token is rejected;
//     capacity reflects the spend; and an EXPIRED token fails closed without spending a
//     credit (the consume_auth_token Ok(None) fix).
#[sqlx::test(migrations = false)]
async fn paywall_consume_once_then_replay_and_expired_are_rejected(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    let db = test_pool(pool_opts, conn_opts).await;
    let addr = "kaspatest:qconsumepro";
    seed_paid_account(&db, addr, "PRO").await;
    let app = test_app(&db);
    let ip = "203.0.113.14";

    // Issue a real token.
    let (_s, issued) = post_json(
        &app,
        "/auth-session",
        ip,
        json!({ "address": addr, "network": "testnet-12" }),
    )
    .await;
    let token = issued["token"].as_str().expect("token issued").to_string();

    // Consume once: success, and EXACTLY one credit spent. Asserted relative to the grant
    // rather than against a hardcoded figure: the grant is now identical for every tier and
    // far above any real use, because the pricing promise is that a paid tier never buys a
    // higher limit. What this case is really pinning is "one consume spends one", which is
    // the double-spend property, so it must not be coupled to the size of the grant.
    let (status, c1) =
        post_json(&app, "/auth-session/consume", ip, json!({ "token": token })).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(c1["consumed"], true);
    assert_eq!(
        c1["deployments_remaining"],
        db::PAID_TIER_DEPLOYMENT_GRANT - 1,
        "one consume must spend exactly one credit out of the tier-independent grant"
    );

    // Replaying the SAME token is rejected (double-spend guard).
    let (_s, c2) = post_json(&app, "/auth-session/consume", ip, json!({ "token": token })).await;
    assert_eq!(c2["consumed"], false);
    assert!(c2["error"].as_str().unwrap().contains("already used"));

    // Capacity reflects the single spend.
    let (_s, cap) = get_json(
        &app,
        &format!("/deploy-capacity?address={addr}&network=testnet-12"),
        ip,
    )
    .await;
    assert_eq!(cap["deployments_used"], 1);
    assert_eq!(
        cap["deployments_remaining"],
        db::PAID_TIER_DEPLOYMENT_GRANT - 1
    );

    // Bug-fix regression: an EXPIRED (never-used) token must be rejected and must NOT
    // spend a credit. Against the old Ok(0) collapse this returned consumed:true.
    let used_before = deployments_used(&db, addr).await;
    insert_expired_token(&db, "expired-token-0001", addr).await;
    let (_s, ce) = post_json(
        &app,
        "/auth-session/consume",
        ip,
        json!({ "token": "expired-token-0001" }),
    )
    .await;
    assert_eq!(
        ce["consumed"], false,
        "expired token must not be consumable"
    );
    assert!(ce["error"].as_str().unwrap().contains("expired"));
    let used_after = deployments_used(&db, addr).await;
    assert_eq!(
        used_before, used_after,
        "expired consume must not spend a credit"
    );
}

// The request and the blocker use two connections to the same ephemeral
// database. Observe an actual wait before releasing the lock.
async fn wait_for_blocked_request(lock: &mut sqlx::PgConnection) {
    use std::time::Duration;
    tokio::time::timeout(Duration::from_secs(8), async {
        loop {
            let waiting: bool = sqlx::query_scalar(
                "SELECT EXISTS(SELECT 1 FROM pg_locks WHERE NOT granted
                 AND pg_backend_pid() = ANY(pg_blocking_pids(pid)))",
            )
            .fetch_one(&mut *lock)
            .await
            .unwrap();
            if waiting {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("request must reach the held database lock");
}

async fn short_lived_token(db: &db::Db, address: &str, token: &str) -> i64 {
    seed_paid_account(db, address, "BUILDER").await;
    sqlx::query_scalar(
        "INSERT INTO auth_tokens
             (token, address, network, tier, used_for_deploy, created_at, expires_at)
         VALUES ($1, $2, 'testnet-12', 'BUILDER', 0,
                 floor(extract(epoch from now()))::bigint,
                 floor(extract(epoch from now()))::bigint + 2)
         RETURNING expires_at",
    )
    .bind(token)
    .bind(address)
    .fetch_one(db)
    .await
    .unwrap()
}

async fn wait_through_expiry(conn: &mut sqlx::PgConnection, expiry: i64) {
    sqlx::query(
        "SELECT pg_sleep(GREATEST(0, $1::bigint - extract(epoch FROM clock_timestamp()))::float8)",
    )
    .bind(expiry)
    .execute(&mut *conn)
    .await
    .unwrap();
    let expired: bool =
        sqlx::query_scalar("SELECT extract(epoch FROM clock_timestamp()) >= $1::bigint")
            .bind(expiry)
            .fetch_one(conn)
            .await
            .unwrap();
    assert!(expired);
}

async fn assert_no_debit(db: &db::Db, address: &str) {
    let used: i16 = sqlx::query_scalar("SELECT used_for_deploy FROM auth_tokens WHERE address=$1")
        .bind(address)
        .fetch_one(db)
        .await
        .unwrap();
    assert_eq!(used, 0, "expired token cannot be marked used");
    assert_eq!(deployments_used(db, address).await, 0);
}

#[sqlx::test(migrations = false)]
async fn paywall_expiry_during_account_lock_rolls_back_both_rows(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    use sqlx::Connection;
    let db = test_pool(pool_opts, conn_opts.clone()).await;
    let app = test_app(&db);
    let addr = "kaspatest:qheldaccount";
    let token = "local-account-lock";
    let mut blocker = sqlx::PgConnection::connect_with(&conn_opts).await.unwrap();
    let expiry = short_lived_token(&db, addr, token).await;
    let mut lock = blocker.begin().await.unwrap();
    sqlx::query("SELECT 1 FROM app.accounts WHERE address=$1 FOR UPDATE")
        .bind(addr)
        .fetch_one(&mut *lock)
        .await
        .unwrap();
    let ((status, body), ()) = tokio::join!(
        post_json(
            &app,
            "/auth-session/consume",
            "203.0.113.201",
            json!({"token":token})
        ),
        async {
            wait_for_blocked_request(&mut lock).await;
            wait_through_expiry(&mut lock, expiry).await;
            lock.commit().await.unwrap();
        }
    );
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["consumed"], false);
    assert_no_debit(&db, addr).await;
}

#[sqlx::test(migrations = false)]
async fn paywall_expiry_while_waiting_for_pool_refuses_validation_and_debit(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    let db = test_pool(pool_opts, conn_opts).await;
    let addr = "kaspatest:qheldpool";
    let token = "local-pool-wait";
    let expiry = short_lived_token(&db, addr, token).await;
    let mut held = db.acquire().await.unwrap();
    // Both operations must begin before the only connection is released.
    let (valid, debit, ()) = tokio::join!(
        biased;
        db::validate_auth_token(&db, token, addr, "testnet-12"),
        db::consume_auth_token(&db, token, addr, "testnet-12"),
        async {
            wait_through_expiry(&mut held, expiry).await;
            drop(held);
        }
    );
    assert_eq!((valid.unwrap(), debit.unwrap()), (None, None));
    assert_no_debit(&db, addr).await;
}

#[sqlx::test(migrations = false)]
async fn paid_status_renewal_committed_between_reads_is_active(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    use sqlx::Connection;
    let db = test_pool(pool_opts, conn_opts.clone()).await;
    let app = test_app(&db);
    let addr = kaspa_addresses::Address::new(
        kaspa_addresses::Prefix::Testnet,
        kaspa_addresses::Version::PubKey,
        &[255; 32],
    )
    .to_string();
    seed_paid_account(&db, &addr, "BUILDER").await;
    expire_paid_account(&db, &addr).await;
    let mut blocker = sqlx::PgConnection::connect_with(&conn_opts).await.unwrap();
    let mut lock = blocker.begin().await.unwrap();
    sqlx::query("LOCK TABLE app.payments IN ACCESS EXCLUSIVE MODE")
        .execute(&mut *lock)
        .await
        .unwrap();
    let expires: i64 = sqlx::query_scalar(
        "UPDATE app.accounts SET tier='PRO', paid_at=floor(extract(epoch FROM now()))::bigint,
         expires_at=floor(extract(epoch FROM now()))::bigint + $1 WHERE address=$2 RETURNING expires_at",
    )
    .bind(db::PAID_TIER_VALIDITY_SECS)
    .bind(&addr)
    .fetch_one(&mut *lock)
    .await
    .unwrap();
    let uri = format!("/paid-status?address={addr}&network=testnet-12");
    let ((status, body), ()) = tokio::join!(get_json(&app, &uri, "203.0.113.202"), async {
        wait_for_blocked_request(&mut lock).await;
        lock.commit().await.unwrap();
    });
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["status"], "active");
    assert_eq!(body["highest_tier"], "PRO");
    assert_eq!(body["expires_at"], expires);
    assert!(body["lapsed_tier"].is_null());
}

#[sqlx::test(migrations = false)]
async fn paywall_unavailable_token_read_is_distinct_from_unknown_token(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    let db = test_pool(pool_opts, conn_opts).await;
    let app = test_app(&db);
    db.close().await;
    let (status, body) = post_json(
        &app,
        "/auth-session/consume",
        "203.0.113.203",
        json!({"token":"local-outage"}),
    )
    .await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(body["consumed"], false);
    assert_eq!(body["status"], "unavailable");
    assert!(body["error"].as_str().is_some_and(|s| !s.is_empty()));
    assert!(body.get("deployments_remaining").is_none());
    assert!(!body.to_string().contains("local-outage"));
}

// (5) Consuming an unknown token is rejected.
#[sqlx::test(migrations = false)]
async fn paywall_consume_unknown_token_rejected(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    let db = test_pool(pool_opts, conn_opts).await;
    let app = test_app(&db);
    let (status, body) = post_json(
        &app,
        "/auth-session/consume",
        "203.0.113.15",
        json!({ "token": "does-not-exist-000" }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["consumed"], false);
    assert!(body["error"].as_str().unwrap().contains("not found"));
}

// ──────────────── the server-side signer is GONE, not guarded ────────────────

// (6) POST /sign-and-broadcast is not a route any more.
//
// Two cases used to live here. They posted a mainnet dev-mode request and a mainnet raw-key
// request and asserted the handler answered `success:false` with an explanation, which is the
// weakest form of safety: the route existed, it accepted the body, and the two gates that
// refused it were three files away inside one function. On the paths those gates did NOT
// refuse, the handler credited a paid tier by calling `db::confirm_payment(.., 1)` the instant
// `submit_transaction` returned - a confirmation nobody had counted - and discarded the result.
//
// The route was deleted on 2026-09-07 rather than hardened. One case replaces the two, and it
// asserts the only thing worth asserting about a deleted route: the router does not know it.
// A 404 here cannot be produced by a gate that stopped matching, an env var, or a network
// string; only by the route being absent from `app_router`. If someone re-registers the
// handler, this goes red on the status line alone.
#[sqlx::test(migrations = false)]
async fn the_sign_and_broadcast_route_is_gone(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    let db = test_pool(pool_opts, conn_opts).await;
    let app = test_app(&db);
    let (status, body) = post_json(
        &app,
        "/sign-and-broadcast",
        "203.0.113.16",
        json!({
            "deployer_addr": "kaspa:qzmainnetdeployer",
            "script_hex": "aa20",
            "network": "mainnet",
            "private_key_hex":
                "1111111111111111111111111111111111111111111111111111111111111111"
        }),
    )
    .await;
    assert_eq!(
        status,
        StatusCode::NOT_FOUND,
        "a POST to the deleted signer route must be unrouted, not answered: got {status} {body:?}"
    );
    // And nothing answered it: axum's fallback for an unmatched path has an empty body, which
    // `read_json` reports as JSON null. A handler that returned an error body would fail here
    // even if it somehow returned 404 as well.
    assert_eq!(
        body,
        Value::Null,
        "an unrouted path must produce no body at all"
    );

    // The route the wallet actually uses is still there. Without this the case above would
    // pass just as well on a router that failed to build any money route at all, which is the
    // vacuous shape this repo keeps catching.
    let (broadcast_status, _) = post_json(
        &app,
        "/broadcast",
        "203.0.113.17",
        json!({ "transaction": {} }),
    )
    .await;
    assert_ne!(
        broadcast_status,
        StatusCode::NOT_FOUND,
        "/broadcast must still be routed, or this case proves only that the router is empty"
    );
}

// ──────────────── the list is mainnet only, and says so ────────────────

// (7) A non-mainnet network filter is REFUSED, not answered with an empty page.
//
// db::query_covenants serves only mainnet rows at or above the Toccata activation, so without
// this refusal `?network=testnet-10` would return an ordinary page with zero rows and a total of
// zero. That reads as "this network has no covenants", which is a claim about the chain, and it
// is false: the table holds thousands of testnet-10 rows that this service simply does not
// serve. An empty page is the failure mode this case exists to prevent, so the mainnet control
// at the end matters as much as the refusals: without it the whole case would pass just as well
// against a handler that refused everything.
#[sqlx::test(migrations = false)]
async fn the_covenant_list_refuses_a_non_mainnet_network_filter(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    let db = test_pool(pool_opts, conn_opts).await;
    let app = test_app(&db);

    // Including the empty string, which is what `?network=` sends and which is not mainnet.
    for net in ["testnet-10", "testnet-12", "simnet", "devnet", ""] {
        let (status, body) =
            get_json(&app, &format!("/covenants?network={net}"), "203.0.113.19").await;
        assert_eq!(
            status,
            StatusCode::OK,
            "{net:?}: the refusal is a body, not a status"
        );
        assert_eq!(
            body["ok"], false,
            "{net:?} must be refused outright: got {body}"
        );
        assert_eq!(
            body["error"], "network_unsupported",
            "{net:?} must name the reason a client can act on: got {body}"
        );
        assert!(
            body["covenants"].is_null(),
            "{net:?}: a refusal must carry no page at all, not an empty one: got {body}"
        );
    }

    // THE CONTROL. Mainnet is served normally, so the refusals above are about the network and
    // not about a handler that stopped answering.
    let (status, body) = get_json(&app, "/covenants?network=mainnet", "203.0.113.20").await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        body["covenants"].is_array(),
        "mainnet must still be served: got {body}"
    );
    assert!(
        body["ok"].is_null(),
        "a served page carries no refusal flag: got {body}"
    );
}

// ──────────────── covenant-metadata nonce + signature gate ────────────────

// (8) An unsigned metadata write is rejected AND leaves no DB row (fail-closed).
#[sqlx::test(migrations = false)]
async fn metadata_unsigned_write_rejected_and_no_row(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    let db = test_pool(pool_opts, conn_opts).await;
    let app = test_app(&db);
    let tx_id = "unsignedtxid0001";
    let (status, body) = post_json(
        &app,
        "/covenant-metadata",
        "203.0.113.18",
        json!({ "tx_id": tx_id, "network": "testnet-12", "name": "Should Not Persist" }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["success"], false);
    // Unknown / unindexed tx_id with no signer -> the case (b) rejection.
    assert!(body["error"].as_str().unwrap().contains("not yet indexed"));
    // Fail-closed: no generated_uis row was written.
    assert_eq!(generated_ui_count(&db, tx_id).await, 0);
}

// (9) A valid challenge -> sign -> submit succeeds; replaying the same nonce is rejected
//     (proves the single-use nonce is consumed).
#[sqlx::test(migrations = false)]
async fn metadata_valid_sign_succeeds_then_nonce_replay_rejected(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    let db = test_pool(pool_opts, conn_opts).await;
    let app = test_app(&db);
    let signer = TestSigner::new(0x22);
    let tx_id = "signedtxid00001";
    let ip = "203.0.113.19";

    // 1. Fetch a challenge nonce bound to this covenant id (GET, unthrottled).
    let (cs, chal) = get_json(&app, &format!("/terminal-config-challenge/{tx_id}"), ip).await;
    assert_eq!(cs, StatusCode::OK);
    let message = chal["message"]
        .as_str()
        .expect("challenge message")
        .to_string();
    let nonce = chal["nonce"].as_str().expect("challenge nonce").to_string();

    // 2. Sign the exact server-issued message and submit.
    let sig = signer.sign(&message);
    let body = json!({
        "tx_id": tx_id,
        "network": "testnet-12",
        "signer_address": signer.address,
        "signature": sig,
        "nonce": nonce,
        "name": "Signed Covenant"
    });
    let (status, ok) = post_json(&app, "/covenant-metadata", ip, body.clone()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(ok["success"], true);

    // 3. Replaying the same nonce is rejected (single-use consume).
    let (_s, replay) = post_json(&app, "/covenant-metadata", ip, body).await;
    assert_eq!(replay["success"], false);
    assert!(replay["error"]
        .as_str()
        .unwrap()
        .to_lowercase()
        .contains("nonce"));
}

// (10) A signature from the wrong creator is rejected (signer != on-chain creator), before
//      any signature check and without consuming a nonce.
#[sqlx::test(migrations = false)]
async fn metadata_wrong_creator_rejected(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    let db = test_pool(pool_opts, conn_opts).await;
    let tx_id = "creatortxid0001";
    let creator = "kaspatest:qrealcreatoraaa";
    seed_covenant_with_creator(&db, tx_id, creator).await;
    let app = test_app(&db);
    let (status, body) = post_json(
        &app,
        "/covenant-metadata",
        "203.0.113.20",
        json!({
            "tx_id": tx_id,
            "network": "testnet-12",
            "signer_address": "kaspatest:qimpostorbbb",
            "signature": "00",
            "nonce": "irrelevant"
        }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["success"], false);
    assert!(body["error"]
        .as_str()
        .unwrap()
        .contains("original covenant deployer"));
}

// ──────────────── POST /covenant/p2sh/claim: authorization + the spend marker ────────────────
//
// The claim route rests on a hash match: recompute the P2SH lock from the supplied redeem script
// and compare it to the covenant's on-chain commitment. That proves the caller knows a preimage
// of the commitment and nothing more, and the preimage is public (the deploy path embeds the
// redeem script in the transaction payload and the covenant detail response serves it), so it
// cannot be the authorization for overwriting a custody record that already exists.

/// A redeem script for a claim test. The bytes are arbitrary; only their hash matters, because
/// the covenant row below is seeded with the REAL P2SH lock derived from them.
fn claim_redeem(seed: u8) -> Vec<u8> {
    vec![0x51, seed, 0x75]
}

/// A covenant row whose `script_hex` is the genuine P2SH lock for `redeem`, so the claim
/// handler's hash check passes and the test exercises the AUTHORIZATION path, not the hash path.
async fn seed_claimable_covenant(db: &db::Db, tx_id: &str, redeem: &[u8]) {
    let lock = hex::encode(crate::covenant_builder::p2sh_script_pubkey(redeem).script());
    let address = crate::covenant_builder::p2sh_address(redeem, kaspa_addresses::Prefix::Testnet)
        .unwrap()
        .to_string();
    sqlx::query(
        "INSERT INTO covenants (tx_id, address, script_hex, network, creator_addr, amount_kaspa, deploy_amount_sompi)
         VALUES ($1, $3, $2, 'testnet-12', '', 1.0, 100000000)",
    )
    .bind(tx_id)
    .bind(lock)
    .bind(address)
    .execute(db)
    .await
    .expect("seed claimable covenant");
}

/// An EXISTING custody record, the state that makes a claim an overwrite rather than a first
/// sighting. `redeem_script_hex` is seeded as "00" so any rewrite by the handler is visible.
async fn seed_p2sh_record(db: &db::Db, tx_id: &str, owner: &str, spent: Option<&str>) {
    sqlx::query(
        "INSERT INTO p2sh_covenants
         (tx_id, network, p2sh_address, redeem_script_hex, redeem_kind, amount_sompi,
          outpoint_index, owner_addr, spent_tx_id, created_at)
         SELECT tx_id, network, address, '00', 'singlesig', 100000000,
                0, $2, $3, extract(epoch from now())::bigint FROM covenants WHERE tx_id = $1",
    )
    .bind(tx_id)
    .bind(owner)
    .bind(spent)
    .execute(db)
    .await
    .expect("seed p2sh record");
}

/// (owner_addr, spent_tx_id, redeem_script_hex) as the row stands now.
async fn p2sh_record(db: &db::Db, tx_id: &str) -> (String, Option<String>, String) {
    sqlx::query_as(
        "SELECT owner_addr, spent_tx_id, redeem_script_hex FROM p2sh_covenants WHERE tx_id = $1",
    )
    .bind(db::p2sh_key_for(tx_id))
    .fetch_one(db)
    .await
    .expect("read p2sh record")
}

/// Fetch a challenge nonce for `covenant_id` and sign it as a real wallet would.
async fn signed_challenge(
    app: &Router,
    signer: &TestSigner,
    covenant_id: &str,
    ip: &str,
) -> (String, String) {
    let (status, chal) = get_json(
        app,
        &format!("/terminal-config-challenge/{covenant_id}"),
        ip,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let message = chal["message"].as_str().expect("challenge message");
    let nonce = chal["nonce"].as_str().expect("challenge nonce").to_string();
    (signer.sign(message), nonce)
}

/// Build the exact v2 Terminal/Studio request a browser sends: load the current
/// revision, hash only editable fields, request a challenge bound to both, sign
/// it, then attach the proof to the original payload.
async fn signed_terminal_payload(
    app: &Router,
    signer: &TestSigner,
    covenant_id: &str,
    ip: &str,
    mut payload: serde_json::Value,
) -> serde_json::Value {
    let (status, current) = get_json(app, &format!("/terminal-config/{covenant_id}"), ip).await;
    assert_eq!(status, StatusCode::OK);
    let revision = current["revision"].as_i64().expect("terminal revision");
    let typed: crate::TerminalConfigInput =
        serde_json::from_value(payload.clone()).expect("valid terminal payload");
    let digest = crate::terminal_config_digest(&typed);
    let (status, challenge) = get_json(
        app,
        &format!("/terminal-config-challenge/{covenant_id}?digest={digest}&revision={revision}"),
        ip,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let nonce = challenge["nonce"].as_str().expect("challenge nonce");
    let message = challenge["message"].as_str().expect("challenge message");
    let body = payload.as_object_mut().expect("terminal payload object");
    body.insert("signer_address".into(), json!(signer.address));
    body.insert("signature".into(), json!(signer.sign(message)));
    body.insert("nonce".into(), json!(nonce));
    body.insert("expected_revision".into(), json!(revision));
    body.insert("content_digest".into(), json!(digest));
    payload
}

// (13) An UNSIGNED claim against a covenant that already has a custody record is refused, and
// that record is untouched. This is the takeover: before the fix, any stranger could post a
//      publicly readable redeem script and overwrite owner_addr, which is the address the spend
//      builder resolves a signing key for.
#[sqlx::test(migrations = false)]
async fn claim_unsigned_on_an_existing_row_is_refused(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    let db = test_pool(pool_opts, conn_opts).await;
    let tx_id = "claimexisting001";
    let redeem = claim_redeem(0x01);
    seed_claimable_covenant(&db, tx_id, &redeem).await;
    seed_p2sh_record(&db, tx_id, "kaspatest:qtherealowner", None).await;
    let app = test_app(&db);

    let (status, body) = post_json(
        &app,
        "/covenant/p2sh/claim",
        "203.0.113.30",
        json!({
            "covenant_id": tx_id,
            "redeem_script_hex": hex::encode(&redeem),
            "owner_addr": "kaspatest:qattacker"
        }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["ok"], false);
    assert!(
        body["error"].as_str().unwrap().contains("signed"),
        "unexpected error: {}",
        body["error"]
    );

    let (owner, spent, redeem_hex) = p2sh_record(&db, tx_id).await;
    assert_eq!(owner, "kaspatest:qtherealowner", "owner must not move");
    assert_eq!(spent, None);
    assert_eq!(redeem_hex, "00", "the record must not be rewritten");
}

// (14) A signature from a wallet that is not the recorded owner is refused. A valid signature
//      proves control of the signer's OWN address, which is not the same thing as owning this
//      covenant, so it must be bound to the recorded owner or the takeover just needs one extra
//      round trip.
#[sqlx::test(migrations = false)]
async fn claim_signed_by_a_stranger_is_refused(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    let db = test_pool(pool_opts, conn_opts).await;
    let tx_id = "claimstranger001";
    let redeem = claim_redeem(0x02);
    seed_claimable_covenant(&db, tx_id, &redeem).await;
    seed_p2sh_record(&db, tx_id, "kaspatest:qtherealowner", None).await;
    let app = test_app(&db);
    let stranger = TestSigner::new(0x31);
    let ip = "203.0.113.31";
    let (sig, nonce) = signed_challenge(&app, &stranger, tx_id, ip).await;

    let (_status, body) = post_json(
        &app,
        "/covenant/p2sh/claim",
        ip,
        json!({
            "covenant_id": tx_id,
            "redeem_script_hex": hex::encode(&redeem),
            "signer_address": stranger.address,
            "signature": sig,
            "nonce": nonce
        }),
    )
    .await;
    assert_eq!(body["ok"], false);
    assert!(
        body["error"].as_str().unwrap().contains("owner"),
        "unexpected error: {}",
        body["error"]
    );
    let (owner, _spent, redeem_hex) = p2sh_record(&db, tx_id).await;
    assert_eq!(owner, "kaspatest:qtherealowner");
    assert_eq!(redeem_hex, "00");
}

// (15) The owner's own signed claim, over a server-issued single-use nonce, succeeds and
//      rewrites the record. The happy path has to keep working or the fix is just a wall.
#[sqlx::test(migrations = false)]
async fn claim_signed_by_the_recorded_owner_succeeds(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    let db = test_pool(pool_opts, conn_opts).await;
    let tx_id = "claimowner000001";
    let redeem = claim_redeem(0x03);
    seed_claimable_covenant(&db, tx_id, &redeem).await;
    let owner = TestSigner::new(0x32);
    seed_p2sh_record(&db, tx_id, &owner.address, None).await;
    // A pre-migration deploy with a matching, independently recorded P2SH amount.
    // Reclassifying the script must not truncate that amount or reset its output.
    sqlx::query("UPDATE covenants SET amount_kaspa = 1.00000005, deploy_amount_sompi = NULL")
        .execute(&db)
        .await
        .unwrap();
    sqlx::query("UPDATE p2sh_covenants SET redeem_script_hex = $1, amount_sompi = 100000005, outpoint_index = 7")
        .bind(hex::encode(&redeem)).execute(&db).await.unwrap();
    let app = test_app(&db);
    let ip = "203.0.113.32";
    let (sig, nonce) = signed_challenge(&app, &owner, tx_id, ip).await;

    let (status, body) = post_json(
        &app,
        "/covenant/p2sh/claim",
        ip,
        json!({
            "covenant_id": tx_id,
            "redeem_script_hex": hex::encode(&redeem),
            "kind": "singlesig",
            "signer_address": owner.address,
            "signature": sig,
            "nonce": nonce
        }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["ok"], true, "unexpected body: {body}");

    let (stored_owner, spent, redeem_hex) = p2sh_record(&db, tx_id).await;
    assert_eq!(stored_owner, owner.address);
    assert_eq!(spent, None, "a claim never invents a spend either");
    assert_eq!(redeem_hex, hex::encode(&redeem));
    let row = db::try_get_p2sh_covenant(&db, tx_id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        row.redeem_kind, "non-standard",
        "the authorized update was applied"
    );
    assert_eq!((row.amount_sompi, row.outpoint_index), (100000005, 7));
}

#[sqlx::test(migrations = false)]
async fn claim_precision_historical_network_keeps_the_original_record(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    let db = test_pool(pool_opts, conn_opts).await;
    let app = test_app(&db);
    let id = "3".repeat(64);
    let redeem = claim_redeem(0x10);
    let address = crate::covenant_builder::p2sh_address(&redeem, kaspa_addresses::Prefix::Mainnet)
        .unwrap()
        .to_string();
    let owner = TestSigner::new(0x45);
    seed_claimable_covenant(&db, &id, &redeem).await;
    db::insert_p2sh_covenant(
        &db,
        &id,
        "mainnet-1",
        &address,
        &hex::encode(&redeem),
        "unknown",
        100_000_000,
        7,
        &owner.address,
    )
    .await
    .unwrap();
    for (network, valid, ip) in [
        ("mainnet-fake", false, "203.0.113.69"),
        ("mainnet", true, "203.0.113.70"),
    ] {
        sqlx::query("UPDATE covenants SET network=$1, address=$2")
            .bind(network)
            .bind(&address)
            .execute(&db)
            .await
            .unwrap();
        let (sig, nonce) = signed_challenge(&app, &owner, &id, ip).await;
        let (_, body) = post_json(
            &app,
            "/covenant/p2sh/claim",
            ip,
            json!({
                "covenant_id": id,
                "redeem_script_hex": hex::encode(&redeem),
                "signer_address": owner.address,
                "signature": sig,
                "nonce": nonce,
            }),
        )
        .await;
        assert_eq!(body["ok"], valid, "{body}");
        let record = db::try_get_p2sh_covenant(&db, &id).await.unwrap().unwrap();
        assert_eq!(record.network, "mainnet-1");
        assert_eq!(
            (record.amount_sompi, record.outpoint_index),
            (100_000_000, 7)
        );
    }
}

// (16) A claim against a SPENT record is refused even with a perfectly valid signature, and the
//      spend marker survives. The old path shared the deploy upsert, which sets
//      spent_tx_id = excluded (NULL) for reorg handling, so a claim on a spent covenant made it
//      advertise as spendable again.
#[sqlx::test(migrations = false)]
async fn claim_on_a_spent_record_is_refused_even_when_signed(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    let db = test_pool(pool_opts, conn_opts).await;
    let tx_id = "claimspent000001";
    let redeem = claim_redeem(0x04);
    seed_claimable_covenant(&db, tx_id, &redeem).await;
    let owner = TestSigner::new(0x33);
    seed_p2sh_record(&db, tx_id, &owner.address, Some("spendtxid0000001")).await;
    let app = test_app(&db);
    let ip = "203.0.113.33";
    let (sig, nonce) = signed_challenge(&app, &owner, tx_id, ip).await;

    let (_status, body) = post_json(
        &app,
        "/covenant/p2sh/claim",
        ip,
        json!({
            "covenant_id": tx_id,
            "redeem_script_hex": hex::encode(&redeem),
            "signer_address": owner.address,
            "signature": sig,
            "nonce": nonce
        }),
    )
    .await;
    assert_eq!(body["ok"], false);
    assert!(
        body["error"].as_str().unwrap().contains("already spent"),
        "unexpected error: {}",
        body["error"]
    );
    let (_owner, spent, redeem_hex) = p2sh_record(&db, tx_id).await;
    assert_eq!(
        spent.as_deref(),
        Some("spendtxid0000001"),
        "a claim must never clear a spend marker"
    );
    assert_eq!(redeem_hex, "00");
}

#[sqlx::test(migrations = false)]
async fn claim_precision_legacy_float_and_cached_balance_cannot_authorize_a_new_record(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    let db = test_pool(pool_opts, conn_opts).await;
    let tx_id = format!("{}:3", "7".repeat(64));
    let redeem = claim_redeem(0x0a);
    let lock = crate::covenant_builder::p2sh_script_pubkey(&redeem);
    let address = crate::covenant_builder::p2sh_address(&redeem, kaspa_addresses::Prefix::Mainnet)
        .unwrap()
        .to_string();
    sqlx::query(
        "INSERT INTO covenants (tx_id, address, script_hex, network, creator_addr, amount_kaspa,
          current_balance_kas, balance_checked_at, description)
         VALUES ($1, $2, $3, 'mainnet', '', 1.00000005, 2.0, extract(epoch from now())::bigint, 'unchanged')",
    )
    .bind(&tx_id)
    .bind(address)
    .bind(hex::encode(lock.script()))
    .execute(&db)
    .await
    .unwrap();
    let (status, body) = post_json(
        &test_app(&db),
        "/covenant/p2sh/claim",
        "203.0.113.51",
        json!({
            "covenant_id": tx_id,
            "redeem_script_hex": hex::encode(&redeem),
            "amount_sompi": "100000005",
            "description": "changed"
        }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let recorded: Option<i64> = sqlx::query_scalar("SELECT amount_sompi FROM p2sh_covenants")
        .fetch_optional(&db)
        .await
        .unwrap();
    assert_eq!(
        recorded, None,
        "no spend evidence may be inferred from display data"
    );
    assert_eq!(body["ok"], false, "unexpected body: {body}");
    assert!(body["error"].as_str().unwrap().contains("exact"));
    let description: String =
        sqlx::query_scalar("SELECT description FROM covenants WHERE tx_id = $1")
            .bind(&tx_id)
            .fetch_one(&db)
            .await
            .unwrap();
    assert_eq!(description, "unchanged");
}

#[sqlx::test(migrations = false)]
async fn claim_precision_alias_uses_the_canonical_output_and_exact_integer_on_both_mainnet_names(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    let db = test_pool(pool_opts, conn_opts).await;
    let app = test_app(&db);
    let redeem = claim_redeem(0x0b);
    let address = crate::covenant_builder::p2sh_address(&redeem, kaspa_addresses::Prefix::Mainnet)
        .unwrap()
        .to_string();
    for (network, txid, alias, amount) in [
        ("mainnet", "1".repeat(64), "a".repeat(64), 100_000_005i64),
        (
            "mainnet-1",
            "2".repeat(64),
            "b".repeat(64),
            9_007_199_254_740_993,
        ),
    ] {
        let id = format!("{txid}:7");
        seed_claimable_covenant(&db, &id, &redeem).await;
        sqlx::query(
            "UPDATE covenants SET network = $1, address = $2, genesis_covenant_id = $3,
             deploy_amount_sompi = $4, amount_kaspa = $4::bigint / 100000000.0,
             current_balance_kas = 33.0 WHERE tx_id = $5",
        )
        .bind(network)
        .bind(&address)
        .bind(&alias)
        .bind(amount)
        .bind(&id)
        .execute(&db)
        .await
        .unwrap();
        let (_, body) = post_json(
            &app,
            "/covenant/p2sh/claim",
            "203.0.113.52",
            json!({
                "covenant_id": alias,
                "redeem_script_hex": hex::encode(&redeem),
                "amount_sompi": "999",
                "description": "verified public copy"
            }),
        )
        .await;
        assert_eq!(body["ok"], true, "{body}");
        assert_eq!(body["amount_sompi"], amount.to_string());
        assert_eq!(body["outpoint_index"], 7);
        let row = db::try_get_p2sh_covenant(&db, &txid)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(row.network, network);
        assert_eq!(row.outpoint_index, 7);
        assert_eq!(row.amount_sompi, amount as u64);
        assert!(db::try_get_p2sh_covenant(&db, &alias)
            .await
            .unwrap()
            .is_none());
        let cov = db::get_covenant_by_txid(&db, &id).await.unwrap().unwrap();
        assert_eq!(cov.description, "verified public copy");
    }
}

#[sqlx::test(migrations = false)]
async fn claim_precision_unreadable_record_stops_claim_and_both_spend_paths(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    let db = test_pool(pool_opts, conn_opts).await;
    let app = test_app(&db);
    let id = format!("{}:0", "6".repeat(64));
    let redeem = claim_redeem(0x0c);
    seed_claimable_covenant(&db, &id, &redeem).await;
    sqlx::query("ALTER TABLE p2sh_covenants RENAME TO unavailable_for_this_test")
        .execute(&db)
        .await
        .unwrap();
    for (path, field) in [
        ("claim", "ok"),
        ("spend", "success"),
        ("prepare-spend", "success"),
    ] {
        let (status, body) = post_json(
            &app,
            &format!("/covenant/p2sh/{path}"),
            "203.0.113.53",
            json!({
                "network": "testnet-12",
                "covenant_id": id,
                "deploy_tx_id": db::p2sh_key_for(&id),
                "redeem_script_hex": hex::encode(&redeem),
                "destination_addr": "kaspatest:unreachable"
            }),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{path}: {body}");
        assert_eq!(body[field], false, "{path}: {body}");
        assert!(
            body["error"]
                .as_str()
                .unwrap()
                .contains("recovery record could not be read"),
            "{path}: {body}"
        );
    }
}

#[sqlx::test(migrations = false)]
async fn claim_precision_signed_reclaim_refuses_conflicting_funding_evidence(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    let db = test_pool(pool_opts, conn_opts).await;
    let app = test_app(&db);
    let id = "8".repeat(64);
    let requested = format!("{id}:0");
    let redeem = claim_redeem(0x0d);
    let owner = TestSigner::new(0x33);
    seed_claimable_covenant(&db, &id, &redeem).await;
    seed_p2sh_record(&db, &id, &owner.address, None).await;
    let cov = db::get_covenant_by_txid(&db, &id).await.unwrap().unwrap();
    let script = hex::encode(&redeem);
    for (n, conflict) in ["index", "amount", "network", "script", "address"]
        .iter()
        .enumerate()
    {
        let index = if *conflict == "index" { 7i64 } else { 0 };
        let amount = if *conflict == "amount" {
            100000001i64
        } else {
            100000000
        };
        let network = if *conflict == "network" {
            "mainnet"
        } else {
            "testnet-12"
        };
        let stored = if *conflict == "script" {
            "00"
        } else {
            script.as_str()
        };
        let address = if *conflict == "address" {
            "other"
        } else {
            cov.address.as_str()
        };
        sqlx::query(
            "UPDATE p2sh_covenants SET outpoint_index = $1, amount_sompi = $2, network = $3,
             redeem_script_hex = $4, p2sh_address = $5 WHERE tx_id = $6",
        )
        .bind(index)
        .bind(amount)
        .bind(network)
        .bind(stored)
        .bind(address)
        .bind(&id)
        .execute(&db)
        .await
        .unwrap();
        let ip = format!("203.0.113.{}", 54 + n);
        let (sig, nonce) = signed_challenge(&app, &owner, &requested, &ip).await;
        let (_, body) = post_json(
            &app,
            "/covenant/p2sh/claim",
            &ip,
            json!({
                "covenant_id": requested, "redeem_script_hex": script,
                "signer_address": owner.address, "signature": sig, "nonce": nonce
            }),
        )
        .await;
        assert_eq!(body["ok"], false, "{conflict}: {body}");
        assert!(
            body["error"].as_str().unwrap().contains("conflicts"),
            "{conflict}: {body}"
        );
        let row = db::try_get_p2sh_covenant(&db, &id).await.unwrap().unwrap();
        assert_eq!(row.redeem_kind, "singlesig");
        assert_eq!(row.network, network);
        assert_eq!(row.amount_sompi, amount as u64);
        assert_eq!(row.outpoint_index, index as u32);
        assert_eq!(row.redeem_script_hex, stored);
        assert_eq!(row.p2sh_address, address);
    }
}

// (17) A FIRST claim, with no record held, still works unsigned. The hash match is weak proof
//      (it shows only that the caller knows a preimage of a public commitment) but there is
//      nothing to overwrite, and without it an elsewhere-created covenant could never be made
//      interactable at all.
#[sqlx::test(migrations = false)]
async fn a_first_claim_with_no_existing_record_still_works(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    let db = test_pool(pool_opts, conn_opts).await;
    let tx_id = "claimfirst000001:0";
    let redeem = claim_redeem(0x05);
    seed_claimable_covenant(&db, tx_id, &redeem).await;
    let app = test_app(&db);

    let (status, body) = post_json(
        &app,
        "/covenant/p2sh/claim",
        "203.0.113.34",
        json!({
            "covenant_id": tx_id,
            "redeem_script_hex": hex::encode(&redeem),
            "kind": "singlesig",
            "owner_addr": "kaspatest:qfirstclaimer"
        }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["ok"], true, "unexpected body: {body}");

    let (owner, spent, redeem_hex) = p2sh_record(&db, tx_id).await;
    assert_eq!(owner, "kaspatest:qfirstclaimer");
    assert_eq!(spent, None);
    assert_eq!(redeem_hex, hex::encode(&redeem));
}

// (18) A wrong redeem script is still refused before any of the above, so the hash check has not
//      been weakened by adding authorization on top of it.
#[sqlx::test(migrations = false)]
async fn a_claim_whose_script_does_not_hash_to_the_commitment_is_refused(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    let db = test_pool(pool_opts, conn_opts).await;
    let tx_id = "claimwrong000001";
    seed_claimable_covenant(&db, tx_id, &claim_redeem(0x06)).await;
    let app = test_app(&db);

    let (_status, body) = post_json(
        &app,
        "/covenant/p2sh/claim",
        "203.0.113.35",
        json!({
            "covenant_id": tx_id,
            "redeem_script_hex": hex::encode(claim_redeem(0x07))
        }),
    )
    .await;
    assert_eq!(body["ok"], false);
    assert!(body["error"].as_str().unwrap().contains("lock mismatch"));
    let none: Option<i64> = sqlx::query_scalar("SELECT 1 FROM p2sh_covenants WHERE tx_id = $1")
        .bind(tx_id)
        .fetch_optional(&db)
        .await
        .expect("query");
    assert!(none.is_none(), "a failed claim writes no custody record");
}

// (23) A record with NO recorded owner cannot be re-claimed by anyone, and the whole route to
//      that state is walked here rather than seeded, because the route is the point. The owner
//      binding used to be written `!recorded_owner.is_empty() && signer != recorded_owner`, so an
//      empty owner skipped the binding entirely and any wallet's signature over its own address
// took the record, repeatedly. It is not exotic: a first claim that omits owner_addr falls
//      back to `covenants.creator_addr`, which the indexer now honestly leaves empty for
// everything it discovers. So: first claim with no owner_addr, then a stranger tries.
#[sqlx::test(migrations = false)]
async fn a_re_claim_of_a_record_with_no_recorded_owner_is_refused(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    let db = test_pool(pool_opts, conn_opts).await;
    let tx_id = "claimnoowner0001:0";
    let redeem = claim_redeem(0x08);
    // seed_claimable_covenant writes creator_addr = '' - an indexer-discovered covenant.
    seed_claimable_covenant(&db, tx_id, &redeem).await;
    let app = test_app(&db);

    // A first claim that names no owner. It succeeds (nothing to overwrite) and records none.
    let (_status, body) = post_json(
        &app,
        "/covenant/p2sh/claim",
        "203.0.113.36",
        json!({
            "covenant_id": tx_id,
            "redeem_script_hex": hex::encode(&redeem),
            "kind": "singlesig"
        }),
    )
    .await;
    assert_eq!(body["ok"], true, "unexpected body: {body}");
    let (owner, _spent, _redeem_hex) = p2sh_record(&db, tx_id).await;
    assert_eq!(owner, "", "the reachable state this test exists for");

    // Now a wallet with no relationship to the covenant signs a genuine challenge for it.
    let stranger = TestSigner::new(0x37);
    let ip = "203.0.113.37";
    let (sig, nonce) = signed_challenge(&app, &stranger, tx_id, ip).await;
    let (_status, body) = post_json(
        &app,
        "/covenant/p2sh/claim",
        ip,
        json!({
            "covenant_id": tx_id,
            "redeem_script_hex": hex::encode(&redeem),
            "kind": "attacker-kind",
            "owner_addr": stranger.address,
            "signer_address": stranger.address,
            "signature": sig,
            "nonce": nonce
        }),
    )
    .await;
    assert_eq!(body["ok"], false, "unexpected body: {body}");
    assert!(
        body["error"].as_str().unwrap().contains("no owner address"),
        "unexpected error: {}",
        body["error"]
    );

    let (owner, _spent, _redeem_hex) = p2sh_record(&db, tx_id).await;
    assert_eq!(
        owner, "",
        "a signature from a stranger must not install an owner"
    );
    let kind: String =
        sqlx::query_scalar("SELECT redeem_kind FROM p2sh_covenants WHERE tx_id = $1")
            .bind(db::p2sh_key_for(tx_id))
            .fetch_one(&db)
            .await
            .expect("read redeem_kind");
    // "non-standard", not "singlesig". `claim_redeem` is a synthetic 3-byte script
    // (OP_1 <seed> OP_DROP) chosen so the hash check passes; it is not a covenant template, so
    // the decompiler honestly reports it as unrecognised. Before 2026-08-10 the handler recorded
    // whatever `kind` the request claimed, which is what let an oracle covenant be relabelled
    // on-chain, so the value here used to be the request's "singlesig". What this test is
    // actually about is unchanged and still asserted: the REFUSED re-claim rewrote nothing.
    assert_eq!(
        kind, "non-standard",
        "the record must not be rewritten at all"
    );
}

// (24) The unauthenticated FIRST claim writes description and type, and does NOT re-activate or
//      recategorize. Its only proof is a preimage of a PUBLIC commitment, and `is_active = 0` is
// always something the service observed: the 30-day archiver, or a reorg that took the
//      discovery block off the selected chain (which also sets reorged = 1). A claim is an
//      assertion, not an observation, so it cannot undo either - least of all leave reorged = 1
//      standing beside is_active = 1.
#[sqlx::test(migrations = false)]
async fn a_first_claim_does_not_reactivate_or_recategorize_a_hidden_covenant(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    let db = test_pool(pool_opts, conn_opts).await;
    let tx_id = "claimhidden00001:0";
    let redeem = claim_redeem(0x09);
    seed_claimable_covenant(&db, tx_id, &redeem).await;
    sqlx::query(
        "UPDATE covenants SET is_active = 0, reorged = 1, category = 'Reorged Out',
           description = 'hidden by a reorg' WHERE tx_id = $1",
    )
    .bind(tx_id)
    .execute(&db)
    .await
    .expect("seed hidden covenant");
    let app = test_app(&db);

    let (_status, body) = post_json(
        &app,
        "/covenant/p2sh/claim",
        "203.0.113.38",
        json!({
            "covenant_id": tx_id,
            "redeem_script_hex": hex::encode(&redeem),
            "kind": "singlesig",
            "description": "claimed by a stranger with a public script"
        }),
    )
    .await;
    assert_eq!(body["ok"], true, "unexpected body: {body}");

    let (active, reorged, category, description): (i16, i16, String, String) = sqlx::query_as(
        "SELECT is_active, reorged, category, description FROM covenants WHERE tx_id = $1",
    )
    .bind(tx_id)
    .fetch_one(&db)
    .await
    .expect("read covenant");
    assert_eq!(
        active, 0,
        "an unauthenticated claim must not un-hide a covenant"
    );
    assert_eq!(reorged, 1, "and must not touch the reorg flag either");
    assert_eq!(category, "Reorged Out", "nor relabel the category");
    // Non-vacuity: the metadata write DID run, so the three assertions above are about a
    // deliberate omission and not about a write that never happened.
    assert!(
        description.contains("claimed by a stranger"),
        "the description write must still land, got: {description}"
    );
}

// ──────────────── terminal-config: publish requires an on-chain deployer ────────────────
//
// A terminal-config save publishes raw HTML that renders to EVERY visitor of the covenant page.
// A signed challenge proves control of the signer's own address and nothing about the covenant,
// so it can only authorize this publish once the server has an on-chain deployer to compare it
// against. Without one, there is no publish.

/// Seed a covenant row with an EMPTY creator_addr: indexed, but with no on-chain deployer known.
/// This is what the live indexer now writes (it only ever held the covenant's own P2SH script
/// address, which can never sign), and it is also the pre-crawl shape of any covenant.
async fn seed_covenant_without_creator(db: &db::Db, tx_id: &str) {
    sqlx::query(
        "INSERT INTO covenants (tx_id, address, creator_addr, network)
         VALUES ($1, 'kaspatest:qcovaddr', '', 'testnet-12')",
    )
    .bind(tx_id)
    .execute(db)
    .await
    .expect("seed covenant without creator");
}

// (19) A covenant that is not indexed at all cannot have a page published for it, even by a
// caller holding a perfectly valid signed challenge. This is the hole: the old code asked
//      only that a signer string be PRESENT here, so any wallet could publish HTML on any id,
//      including ids that had not indexed yet.
#[sqlx::test(migrations = false)]
async fn terminal_config_refused_for_an_unindexed_covenant_even_when_signed(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    let db = test_pool(pool_opts, conn_opts).await;
    let app = test_app(&db);
    let tx_id = "unindexedcfg0001";
    let anyone = TestSigner::new(0x41);
    let ip = "203.0.113.40";
    let (sig, nonce) = signed_challenge(&app, &anyone, tx_id, ip).await;

    let (status, body) = post_json(
        &app,
        &format!("/terminal-config/{tx_id}"),
        ip,
        json!({
            "signer_address": anyone.address,
            "signature": sig,
            "nonce": nonce,
            "custom_ui_code": "<h1>anyone can write this</h1>"
        }),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["success"], false);
    assert!(
        body["error"]
            .as_str()
            .unwrap()
            .contains("no known on-chain deployer"),
        "unexpected error: {}",
        body["error"]
    );
    // Fail-closed: nothing was published.
    assert_eq!(generated_ui_count(&db, tx_id).await, 0);
}

// (20) Same refusal for a covenant that IS indexed but carries an empty creator_addr. This is
//      the shape the live indexer produces now that it no longer records the covenant's own
// script address as its creator, and it is the interaction worth pinning: an unknown
//      deployer is a fact, and the honest response to it is a refusal with a reason, not a
//      publish by whoever asked first.
#[sqlx::test(migrations = false)]
async fn terminal_config_refused_when_the_indexed_creator_is_empty(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    let db = test_pool(pool_opts, conn_opts).await;
    let tx_id = "nocreatorcfg0001";
    seed_covenant_without_creator(&db, tx_id).await;
    let app = test_app(&db);
    let anyone = TestSigner::new(0x42);
    let ip = "203.0.113.41";
    let (sig, nonce) = signed_challenge(&app, &anyone, tx_id, ip).await;

    let (status, body) = post_json(
        &app,
        &format!("/terminal-config/{tx_id}"),
        ip,
        json!({
            "signer_address": anyone.address,
            "signature": sig,
            "nonce": nonce,
            "custom_ui_code": "<h1>not mine</h1>"
        }),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["success"], false);
    assert!(
        body["error"]
            .as_str()
            .unwrap()
            .contains("no known on-chain deployer"),
        "unexpected error: {}",
        body["error"]
    );
    assert_eq!(generated_ui_count(&db, tx_id).await, 0);
}

// (21) The other half of the same change, and the one that proves it is not a blanket lockout:
//      a covenant indexed WITH its real deployer address still publishes for that deployer.
//      Both Covex deploy handlers record the signing wallet and land here (the server-side
//      signer route recorded it too, until it was deleted on 2026-09-07 - the deploy handlers
//      are now the only writers). The crawler lands here ONLY for a deploy whose output[0] is a
//      Schnorr P2PK naming a wallet; for the P2SH shape this repo builds it records no creator
//      and its covenants take case (20) above instead. An earlier version of this comment
//      claimed the crawler always records a real deployer, which was false.
#[sqlx::test(migrations = false)]
async fn terminal_config_still_publishes_for_the_indexed_deployer(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    let db = test_pool(pool_opts, conn_opts).await;
    let tx_id = "realdeployercfg1";
    let deployer = TestSigner::new(0x43);
    seed_covenant_with_creator(&db, tx_id, &deployer.address).await;
    let app = test_app(&db);
    let ip = "203.0.113.42";
    let request = signed_terminal_payload(
        &app,
        &deployer,
        tx_id,
        ip,
        json!({ "custom_ui_code": "<h1>my covenant</h1>" }),
    )
    .await;

    let (status, body) = post_json(&app, &format!("/terminal-config/{tx_id}"), ip, request).await;
    assert_eq!(status, StatusCode::OK, "unexpected body: {body}");
    assert_eq!(body["success"], true);
    assert_eq!(generated_ui_count(&db, tx_id).await, 1);
}

// (22) A wallet that is not the deployer is still refused on an indexed covenant, and with the
//      FORBIDDEN status rather than the "wait for indexing" one, so the two refusals stay
//      distinguishable to a client.
#[sqlx::test(migrations = false)]
async fn terminal_config_refused_for_a_signer_who_is_not_the_deployer(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    let db = test_pool(pool_opts, conn_opts).await;
    let tx_id = "wrongsignercfg01";
    let deployer = TestSigner::new(0x44);
    let stranger = TestSigner::new(0x45);
    seed_covenant_with_creator(&db, tx_id, &deployer.address).await;
    let app = test_app(&db);
    let ip = "203.0.113.43";
    let (sig, nonce) = signed_challenge(&app, &stranger, tx_id, ip).await;

    let (status, body) = post_json(
        &app,
        &format!("/terminal-config/{tx_id}"),
        ip,
        json!({
            "signer_address": stranger.address,
            "signature": sig,
            "nonce": nonce,
            "custom_ui_code": "<h1>not mine either</h1>"
        }),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(body["success"], false);
    assert_eq!(generated_ui_count(&db, tx_id).await, 0);
}

// ──────────────── size + rate-limit middleware ────────────────

// (11) An oversize custom-UI body returns the handler's size-limit status (413).
#[sqlx::test(migrations = false)]
async fn terminal_config_oversize_body_returns_413(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    let db = test_pool(pool_opts, conn_opts).await;
    let app = test_app(&db);
    let tx_id = "oversizetxid0001";
    // MAX_CUSTOM_UI_BYTES is 256 KB; exceed it by one byte. The size gate runs before
    // the ownership check, so no signature is needed to trip it.
    let big = "a".repeat(256 * 1024 + 1);
    let (status, body) = post_json(
        &app,
        &format!("/terminal-config/{tx_id}"),
        "203.0.113.21",
        json!({ "custom_ui_code": big }),
    )
    .await;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(body["success"], false);
    assert!(body["error"].as_str().unwrap().contains("too large"));
}

// (12) The per-IP rate limiter trips after its bucket capacity on an expensive POST.
#[sqlx::test(migrations = false)]
async fn middleware_rate_limiter_trips_after_capacity(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    let db = test_pool(pool_opts, conn_opts).await;
    let app = test_app(&db);
    // A unique client IP gives this test its own fresh token bucket (capacity 20, refill
    // 2/sec). The limiter keys on the real TCP peer, which post_json supplies via ConnectInfo;
    // the X-Real-IP header it also sets is deliberately IGNORED without COVEX_TRUST_PROXY.
    let ip = "203.0.113.99";
    let body = json!({ "address": "kaspatest:qratelimit", "network": "testnet-12" });

    let mut allowed = 0;
    let mut limited = 0;
    let mut first_status = None;
    // Body captured from the FIRST throttled response, checked after the burst. Grabbing it
    // inside the loop keeps the assertion off
    // the token-bucket refill clock, so slow/contended CI can never let the bucket top back
    // up before we inspect a 429.
    let mut throttled_body = None;
    for _ in 0..40 {
        let (status, resp) = post_json(&app, "/auth-session", ip, body.clone()).await;
        if first_status.is_none() {
            first_status = Some(status);
        }
        if status == StatusCode::TOO_MANY_REQUESTS {
            limited += 1;
            if throttled_body.is_none() {
                throttled_body = Some(resp);
            }
        } else {
            allowed += 1;
        }
    }

    // The first request must be allowed (bucket starts full).
    assert_ne!(first_status.unwrap(), StatusCode::TOO_MANY_REQUESTS);
    // The bucket capacity is 20, so at least the first 20 pass...
    assert!(allowed >= 20, "expected >= 20 allowed, got {allowed}");
    //...and the burst remainder trips the limiter with HTTP 429 + its JSON error body.
    assert!(
        limited >= 1,
        "limiter should trip after capacity, got {limited}"
    );
    let throttled = throttled_body.expect("a 429 response was captured");
    assert!(throttled["error"].as_str().unwrap().contains("rate limit"));
}

// ─────────────────── /status declares one network and counts one network ───────────────────

/// Seed one covenant on a named network, checked or never checked.
///
/// `is_active = 1` and a non-zero `amount_kaspa` on every row on purpose: the point is that
/// scoping is what excludes a row here, not liveness.
async fn seed_covenant_on(db: &db::Db, tx_id: &str, network: &str, balance: Option<f64>) {
    sqlx::query(
        "INSERT INTO covenants (tx_id, address, verified_tier, amount_kaspa, timestamp,
                                is_active, tier_rank, network, balance_checked_at,
                                current_balance_kas)
         VALUES ($1, 'kaspa:qstatusscope', 'FREE', 1000.0, 1, 1, 0, $2, $3, $4)",
    )
    .bind(tx_id)
    .bind(network)
    .bind(if balance.is_some() {
        1_786_000_000i64
    } else {
        0i64
    })
    .bind(balance)
    .execute(db)
    .await
    .expect("seed covenant row");
}

/// A payload that names one network must not carry another network's rows.
///
/// THE REGRESSION THIS PINS. `status_handler` resolves the network once and scopes every
/// covenant figure to it, except that the `liveness` block was built with `None`. The
/// 2026-08-08 pass that introduced the scoping fixed the line above it and missed this one.
/// Live on 2026-08-09 that served `covenants_total` 88,117 beside `indexed_covenants` 78,536:
/// a 9,581-row difference that reads as missing data and is really leftover testnet-10 rows
/// the mainnet-scoped balance refresher never touches. The same rows drove
/// `balance_unverified` to 9,581 against a mainnet corpus that was fully checked.
///
/// This test drives the real router, so it fails on the CALL SITE. A unit test of
/// `balance_verification_summary` cannot catch it: that function was always correct.
///
/// No env var is set here. `status_handler` falls back to `DEFAULT_KASPA_NETWORK`, which is
/// MAINNET, so this test now exercises the chain that actually holds money. Reading the default
/// rather than setting the variable also keeps it safe to run in parallel with every other test,
/// since `std::env::set_var` is process-wide.
#[sqlx::test(migrations = false)]
async fn status_liveness_counts_only_the_network_the_payload_declares(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    let db = test_pool(pool_opts, conn_opts).await;
    // Two rows on the declared network, both checked. Three on another network, none checked,
    // which is the shape production is actually in.
    seed_covenant_on(&db, "main_funded", "mainnet", Some(12.5)).await;
    seed_covenant_on(&db, "main_empty", "mainnet", Some(0.0)).await;
    seed_covenant_on(&db, "tn12_a", "testnet-12", None).await;
    seed_covenant_on(&db, "tn12_b", "testnet-12", None).await;
    seed_covenant_on(&db, "tn12_c", "testnet-12", None).await;

    let app = test_app(&db);
    let (status, body) = get_json(&app, "/status", "198.51.100.77").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        body["network"], "mainnet",
        "the default network is mainnet: this product is mainnet-only, and a silent testnet          fallback is the defect this asserts against"
    );

    let liveness = &body["liveness"];
    assert!(!liveness.is_null(), "liveness block must be served");
    assert_eq!(
        liveness["covenants_total"], 2,
        "liveness must count only the declared network; got the whole table"
    );
    assert_eq!(
        liveness["balance_unverified"], 0,
        "the three unchecked rows are on another network and must not appear here"
    );
    assert_eq!(liveness["currently_funded"], 1);
    assert_eq!(liveness["verified_empty"], 1);

    // And the two figures a reader compares side by side must agree on their basis.
    assert_eq!(
        body["indexed_covenants"], liveness["covenants_total"],
        "indexed_covenants and liveness.covenants_total must share one network basis"
    );
}

// ───────── F1: the enforcement badge is derived from the script, not from the request ─────────

/// A REAL oracle_escrow redeem script: `<oracle> OpCheckSigVerify` gates every branch, so no
/// branch can release funds without an external resolver's signature. Its honest badge is
/// resolver-attested, never on-chain.
fn oracle_escrow_redeem() -> Vec<u8> {
    crate::covenant_builder::redeem_oracle_escrow(&[0x11u8; 32], &[0x22u8; 32], &[0x33u8; 32])
        .expect("build oracle escrow redeem")
}

/// The attack the hostile critic proved on 2026-08-10, refused.
///
/// The claim handler took `kind` verbatim from the request body and never compared it to the
/// redeem script it had JUST hash-verified against the on-chain commitment. `kind` becomes
/// `covenant_type`, and `covenant_type` is what the classifier string-matches to pick one of the
/// four enforcement badges.
///
/// So an oracle_escrow covenant could be claimed as `"kind": "htlc"`: the oracle substring match
/// misses, the classifier falls through to the generic P2SH lock every covenant shares, and the
/// covenant is published wearing `on-chain`, the badge reserved for "consensus enforces this, no
/// oracle, no trust". A covenant labelled more trustworthy than it is, is a lie that moves money.
///
/// This is the ANONYMOUS variant, and it is the cheap one: a covenant with no custody row yet
/// takes the first-claim branch, which requires no signature at all. The redeem script is public
/// (it is in the deploy payload and this API serves it as `redeem_script_hex`), so any reader of
/// the chain could relabel any unclaimed covenant with one unauthenticated POST.
#[sqlx::test(migrations = false)]
async fn a_claim_cannot_relabel_an_oracle_covenant_as_on_chain(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    let db = test_pool(pool_opts, conn_opts).await;
    let tx_id = "f1relabelattempt";
    let redeem = oracle_escrow_redeem();
    seed_claimable_covenant(&db, tx_id, &redeem).await;

    let app = test_app(&db);
    let (_status, body) = post_json(
        &app,
        "/covenant/p2sh/claim",
        "203.0.113.90",
        json!({
            "covenant_id": tx_id,
            "redeem_script_hex": hex::encode(&redeem),
            // The lie. The script says oracle_escrow.
            "kind": "htlc"
        }),
    )
    .await;

    let err = body["error"].as_str().unwrap_or("");
    assert!(
        !err.is_empty(),
        "a claim whose declared kind contradicts the verified script must be refused, got: {body}"
    );
    assert!(
        err.contains("oracle_escrow") && err.contains("htlc"),
        "the refusal must name both the real kind and the declared one, got: {err}"
    );

    // And nothing was written: the covenant must not be sitting in the database mislabelled.
    let ctype: Option<String> =
        sqlx::query_scalar("SELECT covenant_type FROM covenants WHERE tx_id = $1")
            .bind(tx_id)
            .fetch_one(&db)
            .await
            .expect("read covenant_type");
    assert_ne!(
        ctype.as_deref(),
        Some("p2sh-htlc"),
        "the refused claim must not have written the false type"
    );
}

/// An HONEST claim still works. Without this, the test above could pass because claims are broken
/// rather than because the relabelling is refused.
#[sqlx::test(migrations = false)]
async fn an_honest_claim_records_the_kind_the_script_actually_is(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    let db = test_pool(pool_opts, conn_opts).await;
    let tx_id = "f1honestclaim:0";
    let redeem = oracle_escrow_redeem();
    seed_claimable_covenant(&db, tx_id, &redeem).await;

    let app = test_app(&db);
    let (status, body) = post_json(
        &app,
        "/covenant/p2sh/claim",
        "203.0.113.91",
        json!({
            "covenant_id": tx_id,
            "redeem_script_hex": hex::encode(&redeem),
            "kind": "oracle_escrow"
        }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        body["error"].as_str().unwrap_or("").is_empty(),
        "an honest claim must succeed, got: {body}"
    );

    let ctype: Option<String> =
        sqlx::query_scalar("SELECT covenant_type FROM covenants WHERE tx_id = $1")
            .bind(tx_id)
            .fetch_one(&db)
            .await
            .expect("read covenant_type");
    assert_eq!(
        ctype.as_deref(),
        Some("p2sh-oracle_escrow"),
        "the recorded type must be what the script is"
    );
}

/// Omitting `kind` entirely must not silently become `singlesig`.
///
/// The old code defaulted a missing kind to "singlesig", which is the same relabelling by another
/// route: an oracle covenant claimed with no kind at all would have been recorded as singlesig and
/// badged on-chain.
#[sqlx::test(migrations = false)]
async fn a_claim_that_omits_the_kind_still_records_the_script_kind(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    let db = test_pool(pool_opts, conn_opts).await;
    let tx_id = "f1omittedkind:0";
    let redeem = oracle_escrow_redeem();
    seed_claimable_covenant(&db, tx_id, &redeem).await;

    let app = test_app(&db);
    let (_status, body) = post_json(
        &app,
        "/covenant/p2sh/claim",
        "203.0.113.92",
        json!({ "covenant_id": tx_id, "redeem_script_hex": hex::encode(&redeem) }),
    )
    .await;
    assert!(body["error"].as_str().unwrap_or("").is_empty(), "{body}");

    let ctype: Option<String> =
        sqlx::query_scalar("SELECT covenant_type FROM covenants WHERE tx_id = $1")
            .bind(tx_id)
            .fetch_one(&db)
            .await
            .expect("read covenant_type");
    assert_eq!(
        ctype.as_deref(),
        Some("p2sh-oracle_escrow"),
        "an omitted kind must resolve from the script, never default to singlesig"
    );
}

// (15) THE CONFIG IS MERGED, NEVER REPLACED.
//
// /terminal-config/:id has three independent callers and each sends only its own slice:
//      the Studio sends { name, description, theme, puck_data }, the Terminal sends the
//      economics plus the resolution fields plus custom_ui_code, and the covenant page
//      transparency publisher sends { custom_ui_code, name, description }. The handler used to
//      rebuild the stored config from the REQUEST ALONE, so whichever surface saved last erased
// the fields the other two own. The two failures this test pins:
//
//        - a Terminal save carries no puck_data, so the PUBLISHED STUDIO PAGE was set to null
//          and vanished from the covenant page, unrecoverably;
//        - a Studio publish carries no economics, so fee_percent and pot_return_percent snapped
//          back to 2.0, reusable to true, allow_topups to false, and game_type went to null.
//
//      Both directions are asserted here, in the order a real creator hits them.
#[sqlx::test(migrations = false)]
async fn terminal_config_merges_across_the_studio_and_terminal_instead_of_clobbering(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    let db = test_pool(pool_opts, conn_opts).await;
    let tx_id = "mergecfgcovenant";
    let deployer = TestSigner::new(0x51);
    seed_covenant_with_creator(&db, tx_id, &deployer.address).await;
    let app = test_app(&db);
    let ip = "203.0.113.61";

    // 1. The Terminal configures the economics and binds a game type, the way the Build
    //    workspace does. Note it sends NO puck_data and NO theme.
    let request = signed_terminal_payload(
        &app,
        &deployer,
        tx_id,
        ip,
        json!({
            "game_type": "escrow",
            "fee_percent": 5.5,
            "pot_return_percent": 1.25,
            "reusable": false,
            "allow_topups": true,
            "custom_ui_code": "<h1>terminal ui</h1>",
        }),
    )
    .await;
    let (status, _) = post_json(&app, &format!("/terminal-config/{tx_id}"), ip, request).await;
    assert_eq!(status, StatusCode::OK);

    // 2. The creator opens the Studio and publishes a page. It sends ONLY the page fields.
    let request = signed_terminal_payload(
        &app,
        &deployer,
        tx_id,
        ip,
        json!({
            "name": "Meridian Vault",
            "description": "A real human description.",
            "theme": { "default_stake": 250 },
            "puck_data": { "content": [{ "type": "Heading" }], "root": { "props": {} } },
            "disclosure": { "purpose": "A vault holding the treasury reserve until the cliff." },
        }),
    )
    .await;
    let (status, _) = post_json(&app, &format!("/terminal-config/{tx_id}"), ip, request).await;
    assert_eq!(status, StatusCode::OK);

    // The page landed AND every Terminal-owned field survived it.
    let (status, body) = get_json(&app, &format!("/terminal-config/{tx_id}"), ip).await;
    assert_eq!(status, StatusCode::OK);
    let cfg = &body["config"];
    assert_eq!(cfg["name"], "Meridian Vault", "the Studio name must land");
    assert_eq!(cfg["puck_data"]["content"][0]["type"], "Heading");
    assert_eq!(cfg["theme"]["default_stake"], 250);
    // The transparency answers are the only place a covenant page can carry what the chain
    // cannot prove, so they round-trip like any other field.
    assert_eq!(
        cfg["disclosure"]["purpose"],
        "A vault holding the treasury reserve until the cliff."
    );
    assert_eq!(
        cfg["game_type"], "escrow",
        "a Studio publish must not null game_type"
    );
    assert_eq!(
        cfg["fee_percent"], 5.5,
        "a Studio publish must not reset fee_percent to 2.0"
    );
    assert_eq!(cfg["pot_return_percent"], 1.25);
    assert_eq!(
        cfg["reusable"], false,
        "a Studio publish must not reset reusable to true"
    );
    assert_eq!(cfg["allow_topups"], true);
    // An absent custom_ui_code preserves the stored document rather than blanking it.
    assert_eq!(
        body["ui_html"], "<h1>terminal ui</h1>",
        "a Studio publish must not wipe a Terminal-published custom UI"
    );

    // 3. THE REGRESSION THAT DELETED PUBLISHED PAGES: the creator goes back to the Terminal
    //    and saves again. That request carries no puck_data at all.
    let request = signed_terminal_payload(
        &app,
        &deployer,
        tx_id,
        ip,
        json!({
            "game_type": "escrow",
            "fee_percent": 6.0,
            "custom_ui_code": "<h1>terminal ui v2</h1>",
        }),
    )
    .await;
    let (status, _) = post_json(&app, &format!("/terminal-config/{tx_id}"), ip, request).await;
    assert_eq!(status, StatusCode::OK);

    let (_, body) = get_json(&app, &format!("/terminal-config/{tx_id}"), ip).await;
    let cfg = &body["config"];
    assert_eq!(
        cfg["puck_data"]["content"][0]["type"], "Heading",
        "a Terminal save must NOT delete the published Studio page"
    );
    assert_eq!(cfg["theme"]["default_stake"], 250, "nor the page theme");
    assert_eq!(
        cfg["disclosure"]["purpose"], "A vault holding the treasury reserve until the cliff.",
        "nor the transparency answers"
    );
    assert_eq!(cfg["name"], "Meridian Vault", "nor the creator name");
    assert_eq!(
        cfg["fee_percent"], 6.0,
        "the field it DID send still updates"
    );
    assert_eq!(body["ui_html"], "<h1>terminal ui v2</h1>");
}

#[sqlx::test(migrations = false)]
async fn terminal_config_rejects_stale_tabs_and_ignores_newer_non_terminal_rows(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    let db = test_pool(pool_opts, conn_opts).await;
    let tx_id = "revisionguardcfg";
    let deployer = TestSigner::new(0x53);
    seed_covenant_with_creator(&db, tx_id, &deployer.address).await;
    let app = test_app(&db);
    let ip = "203.0.113.63";

    // Both tabs loaded revision zero. Each gets a distinct nonce and signs its
    // own exact content, but only the first conditional insert may win.
    let first =
        signed_terminal_payload(&app, &deployer, tx_id, ip, json!({ "name": "First tab" })).await;
    let stale =
        signed_terminal_payload(&app, &deployer, tx_id, ip, json!({ "name": "Stale tab" })).await;

    let (status, body) = post_json(&app, &format!("/terminal-config/{tx_id}"), ip, first).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["revision"], 1);

    let (status, body) = post_json(&app, &format!("/terminal-config/{tx_id}"), ip, stale).await;
    assert_eq!(status, StatusCode::CONFLICT, "{body}");
    assert!(body["error"].as_str().unwrap().contains("another tab"));

    // A newer TRUSTED row must not mask the creator's Terminal configuration.
    crate::db::save_ui_trust_config(
        &db,
        tx_id,
        &deployer.address,
        "https://example.invalid/source",
        "reviewed",
        "{}",
        "",
    )
    .await
    .expect("save trust row");
    let (_, current) = get_json(&app, &format!("/terminal-config/{tx_id}"), ip).await;
    assert_eq!(current["config"]["name"], "First tab");
    assert_eq!(current["revision"], 1);
}

// (16) The resolution block moves as one unit, so switching away from a mode really clears it.
//      `Option<String>` cannot distinguish an absent field from an explicit null, and the
// Terminal sends custom_oracle_key: null when the creator leaves that
//      mode. If the merge treated those nulls as "leave alone", a covenant would keep a stale
//      resolver key forever. So a request that NAMES a resolution_mode is authoritative over
//      the whole block, and one that does not name a mode (every Studio publish) leaves it be.
#[sqlx::test(migrations = false)]
async fn terminal_config_resolution_block_clears_with_its_mode_but_survives_a_studio_publish(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    let db = test_pool(pool_opts, conn_opts).await;
    let tx_id = "resolutionblock1";
    let deployer = TestSigner::new(0x52);
    seed_covenant_with_creator(&db, tx_id, &deployer.address).await;
    let app = test_app(&db);
    let ip = "203.0.113.62";

    // Bind a custom resolver key through the Terminal.
    let request = signed_terminal_payload(
        &app,
        &deployer,
        tx_id,
        ip,
        json!({
            "resolution_mode": "custom",
            "custom_oracle_key": "kaspa:qresolverkeyhere",
        }),
    )
    .await;
    let (status, _) = post_json(&app, &format!("/terminal-config/{tx_id}"), ip, request).await;
    assert_eq!(status, StatusCode::OK);
    let (_, body) = get_json(&app, &format!("/terminal-config/{tx_id}"), ip).await;
    assert_eq!(
        body["config"]["custom_oracle_key"],
        "kaspa:qresolverkeyhere"
    );

    // A Studio publish names no mode, so the resolution block is untouched.
    let request = signed_terminal_payload(
        &app,
        &deployer,
        tx_id,
        ip,
        json!({
            "name": "Named", "description": "Described",
            "puck_data": { "content": [], "root": { "props": {} } },
        }),
    )
    .await;
    let (status, _) = post_json(&app, &format!("/terminal-config/{tx_id}"), ip, request).await;
    assert_eq!(status, StatusCode::OK);
    let (_, body) = get_json(&app, &format!("/terminal-config/{tx_id}"), ip).await;
    assert_eq!(
        body["config"]["custom_oracle_key"], "kaspa:qresolverkeyhere",
        "a Studio publish must not disturb the resolution block"
    );
    assert_eq!(body["config"]["resolution_mode"], "custom");

    // The Terminal switches to signature mode and nulls the key: that DOES clear it.
    let request = signed_terminal_payload(
        &app,
        &deployer,
        tx_id,
        ip,
        json!({
            "resolution_mode": "signature",
            "custom_oracle_key": serde_json::Value::Null,
        }),
    )
    .await;
    let (status, _) = post_json(&app, &format!("/terminal-config/{tx_id}"), ip, request).await;
    assert_eq!(status, StatusCode::OK);
    let (_, body) = get_json(&app, &format!("/terminal-config/{tx_id}"), ip).await;
    assert_eq!(body["config"]["resolution_mode"], "signature");
    assert!(
        body["config"]["custom_oracle_key"].is_null(),
        "leaving custom mode must clear the stale resolver key, got {}",
        body["config"]["custom_oracle_key"]
    );
    // And the page is still there through all of it.
    assert_eq!(body["config"]["name"], "Named");
}

// ──────────────── uploaded images only: both save endpoints refuse a linked image ────────────────
//
// The page editor stores what it is sent (theme and puck_data verbatim), so the rule that a
// covenant page renders uploaded images and never a remote one has to hold at the door as well.
// These prove the door on the real router: a remote image is refused with 400 and the offending
// path BEFORE any ownership check runs, no row is written, the nonce is not consumed, and a
// request carrying only uploads falls through to the ordinary refusal, so the rule refuses
// nothing it should not. creator_images.rs holds the rule's own oracle.

#[sqlx::test(migrations = false)]
async fn image_rule_terminal_config_linked_page_image_refused_with_400(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    let db = test_pool(pool_opts, conn_opts).await;
    let app = test_app(&db);
    let tx_id = "linkedimgtxid001";
    let (status, body) = post_json(
        &app,
        &format!("/terminal-config/{tx_id}"),
        "203.0.113.41",
        json!({ "puck_data": { "root": { "props": { "pageLogo": "" } }, "content": [
            { "type": "ImageBlock", "props": { "id": "i1", "url": "https://example.com/a.png", "caption": "", "rounded": "yes" } }
        ], "zones": {} } }),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["success"], false);
    let err = body["error"].as_str().expect("error string");
    assert!(
        err.contains("uploaded") && err.contains("ImageBlock.url"),
        "{err}"
    );
    assert_eq!(generated_ui_count(&db, tx_id).await, 0);
}

#[sqlx::test(migrations = false)]
async fn image_rule_terminal_config_linked_theme_background_refused_with_400(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    let db = test_pool(pool_opts, conn_opts).await;
    let app = test_app(&db);
    let tx_id = "linkedimgtxid002";
    let (status, body) = post_json(
        &app,
        &format!("/terminal-config/{tx_id}"),
        "203.0.113.42",
        json!({ "theme": { "accent": "#49EACB", "background_image": "//example.com/bg.jpg" } }),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["success"], false);
    let err = body["error"].as_str().expect("error string");
    assert!(
        err.contains("uploaded") && err.contains("theme.background_image"),
        "{err}"
    );
    assert_eq!(generated_ui_count(&db, tx_id).await, 0);
}

// Control: uploads and same-origin paths everywhere. The request is still refused, but for the
// reason an unsigned save of an unindexed covenant is always refused (no known deployer), which
// is how we know the image rule let it through rather than the refusal being the same one.
#[sqlx::test(migrations = false)]
async fn image_rule_terminal_config_uploaded_images_pass_through_to_ownership(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    let db = test_pool(pool_opts, conn_opts).await;
    let app = test_app(&db);
    let tx_id = "uploadedimgtxid1";
    let uploaded = "data:image/png;base64,iVBORw0KGgo=";
    let (status, body) = post_json(
        &app,
        &format!("/terminal-config/{tx_id}"),
        "203.0.113.43",
        json!({
            "theme": { "accent": "#49EACB", "background_image": uploaded },
            "puck_data": { "root": { "props": { "pageLogo": "/covex-logo-192.png" } }, "content": [
                { "type": "ImageBlock", "props": { "id": "i1", "url": uploaded, "caption": "", "rounded": "yes" } },
                { "type": "ImageGallery", "props": { "id": "g1", "columns": "3", "images": [{ "url": uploaded, "caption": "" }, { "url": "", "caption": "" }] } }
            ], "zones": {} }
        }),
    )
    .await;
    assert_eq!(body["success"], false);
    let err = body["error"].as_str().expect("error string");
    assert!(
        !err.contains("uploaded"),
        "the image rule must not fire: {err}"
    );
    assert!(
        err.contains("deployer"),
        "expected the ownership refusal, got: {err}"
    );
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(generated_ui_count(&db, tx_id).await, 0);
}

// A fully signed metadata write naming a linked background image is refused with 400 before the
// signature is looked at, and the single-use nonce survives the refusal: the SAME signed request
// with the image replaced by an upload then succeeds, which is the ordering the creator needs
// (fix the page, resend) and the proof that the refusal ran first.
#[sqlx::test(migrations = false)]
async fn image_rule_metadata_linked_theme_background_refused_before_signature(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    let db = test_pool(pool_opts, conn_opts).await;
    let app = test_app(&db);
    let signer = TestSigner::new(0x33);
    let tx_id = "linkedmetatxid01";
    let ip = "203.0.113.44";

    let (cs, chal) = get_json(&app, &format!("/terminal-config-challenge/{tx_id}"), ip).await;
    assert_eq!(cs, StatusCode::OK);
    let message = chal["message"]
        .as_str()
        .expect("challenge message")
        .to_string();
    let nonce = chal["nonce"].as_str().expect("challenge nonce").to_string();
    let sig = signer.sign(&message);
    let signed = |background_image: &str| {
        json!({
            "tx_id": tx_id,
            "network": "testnet-12",
            "signer_address": signer.address,
            "signature": sig,
            "nonce": nonce,
            "name": "Linked background",
            "theme": { "accent": "#49EACB", "background_image": background_image }
        })
    };

    let (status, body) = post_json(
        &app,
        "/covenant-metadata",
        ip,
        signed("https://example.com/bg.jpg"),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["success"], false);
    let err = body["error"].as_str().expect("error string");
    assert!(
        err.contains("uploaded") && err.contains("theme.background_image"),
        "{err}"
    );
    assert_eq!(generated_ui_count(&db, tx_id).await, 0);

    // The nonce was not consumed by the refusal: the corrected request, same signature, lands.
    let (status, body) = post_json(
        &app,
        "/covenant-metadata",
        ip,
        signed("data:image/png;base64,iVBORw0KGgo="),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["success"], true, "{body}");
    assert_eq!(generated_ui_count(&db, tx_id).await, 1);
}

// ─── Renewal prompt: the wire object and the signed setting ──────────────────────────────────
//
// WHAT THESE PIN. /api/paid-status now carries a `renewal` object saying whether this wallet
// should be ASKED to renew, and a signed POST lets the wallet turn that question off. Asking is
// the entire scope: no case here creates a payment, and the last case proves that turning the
// prompt off leaves the tier answer byte-identical.
//
// The setting is a per-address WRITE, so it is authorised the way every per-address write in
// this file is: a server-minted nonce, signed by the wallet, spent once. A wrong signer is
// refused, and a replayed nonce is refused, because a preference anyone could flip for anyone
// else is not a preference.

#[sqlx::test(migrations = false)]
async fn paid_status_carries_a_renewal_object_that_tracks_the_window(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    let db = test_pool(pool_opts, conn_opts).await;
    let app = test_app(&db);
    let ip = "203.0.113.41";
    let customer = TestSigner::new(0x74);
    let addr = customer.address.as_str();

    // Never paid: not due, and the reason says why.
    let (s, free) = get_json(
        &app,
        &format!("/paid-status?address={addr}&network=testnet-12"),
        ip,
    )
    .await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(free["status"], "free");
    assert_eq!(free["renewal"]["prompt"], "not_due");
    assert_eq!(free["renewal"]["reason"], "no_paid_tier");
    assert_eq!(
        free["renewal"]["prompt_enabled"], true,
        "on by default, even with no row"
    );

    // Freshly paid: thirty days out is not yet due, and the object names the end.
    seed_paid_account(&db, addr, "PRO").await;
    let (_, active) = get_json(
        &app,
        &format!("/paid-status?address={addr}&network=testnet-12"),
        ip,
    )
    .await;
    assert_eq!(active["status"], "active");
    assert_eq!(active["renewal"]["prompt"], "not_due");
    assert_eq!(active["renewal"]["reason"], "not_yet");
    assert!(
        active["renewal"]["ends_at"].is_i64(),
        "the end is named even when not yet due"
    );

    // Lapsed: due, about the tier that ended, with the instant it ended.
    expire_paid_account(&db, addr).await;
    let (_, lapsed) = get_json(
        &app,
        &format!("/paid-status?address={addr}&network=testnet-12"),
        ip,
    )
    .await;
    assert_eq!(lapsed["status"], "lapsed");
    assert_eq!(lapsed["renewal"]["prompt"], "due");
    assert_eq!(lapsed["renewal"]["tier"], "PRO");
    assert!(lapsed["renewal"]["reason"].is_null());
    assert!(
        lapsed["renewal"]["ends_at_iso"].as_str().is_some(),
        "a due prompt carries a renderable instant"
    );
}

#[sqlx::test(migrations = false)]
async fn the_unavailable_body_carries_renewal_as_an_explicit_null(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    let db = test_pool(pool_opts, conn_opts).await;
    let app = test_app(&db);
    // No address: graded nothing, so the renewal key is present and null, never "not_due".
    let (s, body) = get_json(&app, "/paid-status", "203.0.113.42").await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(body["status"], "unavailable");
    assert!(body.get("renewal").is_some(), "the key is always present");
    assert!(
        body["renewal"].is_null(),
        "and null means not asked, not not-due"
    );
}

#[sqlx::test(migrations = false)]
async fn a_wallet_can_turn_its_own_prompt_off_with_a_signature_and_nothing_else_moves(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    let db = test_pool(pool_opts, conn_opts).await;
    let app = test_app(&db);
    let ip = "203.0.113.43";
    let signer = TestSigner::for_network(0x51, &crate::covenant_builder::default_network());
    let addr = signer.address.clone();
    // The handler writes on the product default network; seed the row there.
    crate::db::upgrade_account(
        &db,
        &addr,
        "MAX",
        "renewal-test-tx",
        &crate::covenant_builder::default_network(),
    )
    .await
    .expect("seed paid account");
    let q = format!(
        "/paid-status?address={addr}&network={}",
        crate::covenant_builder::default_network()
    );

    let (_, before) = get_json(&app, &q, ip).await;
    assert_eq!(before["renewal"]["prompt_enabled"], true);

    // 1. Challenge, sign, submit.
    let (cs, chal) = get_json(
        &app,
        &format!("/paid-status/renewal-prompt-challenge/{addr}"),
        ip,
    )
    .await;
    assert_eq!(cs, StatusCode::OK);
    let message = chal["message"]
        .as_str()
        .expect("challenge message")
        .to_string();
    let nonce = chal["nonce"].as_str().expect("nonce").to_string();
    assert!(
        message.starts_with("covex-renewal-prompt:"),
        "the prefix is this setting's own, so no other challenge can be spent here"
    );
    let body = json!({
        "address": addr,
        "enabled": false,
        "signature": signer.sign(&message),
        "nonce": nonce,
    });
    let (s, ok) = post_json(&app, "/paid-status/renewal-prompt", ip, body.clone()).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(ok["ok"], true, "{ok}");
    assert_eq!(ok["renewal_prompt_enabled"], false);

    // 2. The wire reflects it, and reports the customer's choice as the reason.
    let (_, after) = get_json(&app, &q, ip).await;
    assert_eq!(after["renewal"]["prompt_enabled"], false);
    assert_eq!(after["renewal"]["prompt"], "not_due");
    assert_eq!(after["renewal"]["reason"], "turned_off");

    // 3. AND NOTHING ELSE MOVED. Every tier field is byte-identical to before the setting changed:
    //    the prompt is a preference about being asked, not about what was bought.
    for key in [
        "highest_tier",
        "status",
        "paid_at",
        "expires_at",
        "lapsed_tier",
        "validity_secs",
    ] {
        assert_eq!(
            before[key], after[key],
            "field {key} must not move when the prompt is turned off"
        );
    }

    // 4. The nonce was spent: replaying the same signed body is refused.
    let (_, replay) = post_json(&app, "/paid-status/renewal-prompt", ip, body).await;
    assert_eq!(replay["ok"], false);
    assert!(
        replay["error"]
            .as_str()
            .unwrap_or("")
            .contains("already used")
            || replay["error"].as_str().unwrap_or("").contains("unknown"),
        "replay must be refused as a spent challenge, got {replay}"
    );
}

#[sqlx::test(migrations = false)]
async fn a_stranger_cannot_change_another_wallets_prompt(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    let db = test_pool(pool_opts, conn_opts).await;
    let app = test_app(&db);
    let ip = "203.0.113.44";
    let owner = TestSigner::new(0x61);
    let stranger = TestSigner::new(0x62);
    let net = crate::covenant_builder::default_network();
    crate::db::upgrade_account(&db, &owner.address, "PRO", "owner-tx", &net)
        .await
        .expect("seed owner");

    // The stranger fetches a challenge FOR THE OWNER'S ADDRESS and signs it with their own key.
    let (_, chal) = get_json(
        &app,
        &format!("/paid-status/renewal-prompt-challenge/{}", owner.address),
        ip,
    )
    .await;
    let message = chal["message"].as_str().expect("message").to_string();
    let nonce = chal["nonce"].as_str().expect("nonce").to_string();
    let (s, refused) = post_json(
        &app,
        "/paid-status/renewal-prompt",
        ip,
        json!({
            "address": owner.address,
            "enabled": false,
            "signature": stranger.sign(&message),
            "nonce": nonce,
        }),
    )
    .await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(
        refused["ok"], false,
        "a signature from the wrong key must be refused"
    );

    // The owner's setting is untouched.
    assert!(
        crate::db::renewal_prompt_enabled(&db, &owner.address, &net)
            .await
            .expect("read"),
        "the owner's prompt stays on"
    );
}
