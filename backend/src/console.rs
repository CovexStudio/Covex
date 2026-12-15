//! The admin console: `covex-backend --console`, phase 2 of the admin console track.
//!
//! A SECOND process of this binary, started with the `--console` flag, serving four read-only
//! HTML panels for the operator: subscriptions by tier (active or lapsed), the expiry horizon,
//! the last fifty payments, and pipeline health. It is reached over an SSH tunnel and nowhere
//! else (deploy/CONSOLE-TUNNEL.md); owner decision 16 of 2026-09-06 chose loopback over any
//! public hostname, and everything below is shaped by that choice:
//!
//! * LOOPBACK ONLY, AND NEVER THE BACKEND'S PORT, refused at boot. [`DEFAULT_CONSOLE_BIND`] is
//!   `127.0.0.1:3007`, and any `COVEX_CONSOLE_BIND` that is not a loopback IP literal, or that
//!   names the backend's own port, is a FATAL refusal before the database, before the listener,
//!   before anything (tests/console_loopback.rs spawns the real binary and proves it). The
//!   second half of that rule was added by the hostile critic of 2026-09-07 (A1): a loopback
//!   bind on the backend's port is the one loopback address that IS reachable from the
//!   internet, because nginx proxies it. The unit adds the kernel's opinion
//!   (`IPAddressDeny=any`), nginx never proxies the console's own port
//!   (scripts/check-console-port-not-proxied.sh), and the box selfcheck reads the configured
//!   bind out of console.env and fails on a wide one or on the backend's port. Four independent
//!   holds, each with a test.
//! * THE READ-ONLY ROLE, and nothing else, PROVEN AGAINST THE SERVER. The pool is built from
//!   `COVEX_CONSOLE_DATABASE_URL` only. The backend's `DATABASE_URL` present in this process's
//!   environment is itself a FATAL refusal: that URL carries the writer role, and the console
//!   must never be one typo away from it. What the role can and cannot read is decided by
//!   deploy/pg-console-role.sql, generated from the exposure budget and proven by
//!   console_role_tests.rs; every query here names only columns the budget grants. And because
//!   a role's NAME proves nothing about its powers, [`role_powers`] asks Postgres at boot and
//!   on every `/healthz` whether the role this process actually connected as can write the
//!   money tables or read the bearer credential; either answer is a FATAL refusal and a 503
//!   (hostile critic, 2026-09-07, A2, which walked in as a login role created IN ROLE a writer
//!   group).
//! * NO SCRIPT, EVERY VALUE ESCAPED. The panels are plain server-rendered HTML with one
//!   stylesheet served from this process. `Content-Security-Policy: default-src 'none';
//!   style-src 'self'` is set on every response, so even a value that slipped past [`esc`]
//!   could not run; nothing does slip past it, because every cell of every table goes through
//!   it unconditionally.
//! * ROUTE-LEVEL ACCESS LOG ONLY (owner decision 20). One journal line per request: method,
//!   route TEMPLATE, status, duration, loopback peer port. Never a path value, never a query
//!   value, never an address, never a transaction id. A test renders a request carrying both
//!   and asserts the line carries neither. There is no query log, by design: a log of what
//!   was read is a second copy of the data.
//! * NO WIDENING. The backend's default bind and CORS allowlist are pinned by tests here
//!   because the console must not move them: `no_backend_setting_moved`.
//!
//! What the pipeline panel can honestly say, and what it cannot: the verifier writes only
//! `pending` and `confirmed`, and a payment it refuses stays `pending` and is retried. The
//! reasons shown are re-derived from the recorded row by the verifier's OWN classifier
//! (`payment_verifier::classify_tier_upgrade`), never guessed here, and the pricing source that
//! classifier judged against is printed next to them AND COMPARED with the backend's own, from
//! `/status`. That comparison is not decoration: the pricing file is mode 0640 root:covex and
//! this process is neither, so it silently prices from the defaults while the backend prices
//! from the file, and the below-smallest-tier counts are then about prices nobody is charging.
//! When the two sources differ, or the backend's could not be read, the panel says NOT
//! COMPARABLE rather than printing a number that looks like a fact (hostile critic, 2026-09-07,
//! A3). The payer resolver's reachability is read
//! from the backend's `/status` over loopback, because this process's sandbox allows loopback
//! only and a probe that could never succeed would be decoration.

use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::{
    extract::{ConnectInfo, MatchedPath, Request, State},
    http::{header, HeaderValue, StatusCode},
    middleware::{self, Next},
    response::{Html, IntoResponse, Response},
    routing::get,
    Json, Router,
};
use serde_json::{json, Value};
use tracing::info;

use crate::db::PAID_TIER_VALIDITY_SECS;
use crate::payment_verifier::classify_tier_upgrade;

/// Where the console listens when `COVEX_CONSOLE_BIND` is unset. Loopback, a port of its own:
/// never the backend's port, never proxied. scripts/check-console-port-not-proxied.sh reads
/// this line by its exact shape, so keep it on one line.
pub const DEFAULT_CONSOLE_BIND: &str = "127.0.0.1:3007";
/// The backend's own `/status`, read over loopback by the pipeline panel.
pub const DEFAULT_BACKEND_STATUS_URL: &str = "http://127.0.0.1:3006/status";
pub const BIND_VAR: &str = "COVEX_CONSOLE_BIND";
pub const DATABASE_URL_VAR: &str = "COVEX_CONSOLE_DATABASE_URL";
pub const BACKEND_STATUS_URL_VAR: &str = "COVEX_CONSOLE_BACKEND_STATUS_URL";
/// The backend's writer URL, which must NEVER be present in the console's environment.
pub const BACKEND_DATABASE_URL_VAR: &str = "DATABASE_URL";
/// Set on every response. `default-src 'none'` forbids script, images, fonts, frames and
/// connections outright; the one stylesheet comes from this process.
pub const CONTENT_SECURITY_POLICY: &str =
    "default-src 'none'; style-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
/// The `tracing` target of the access log, so the journal can be filtered to it.
pub const ACCESS_LOG_TARGET: &str = "console_access";
/// Every route the console serves, with the summary its OpenAPI document carries. The router
/// below and the document are both held to this table by tests.
pub const ROUTE_TABLE: [(&str, &str); 8] = [
    ("/", "The console index: what each panel shows and what the console cannot do."),
    ("/subscriptions", "Paid accounts by tier, active or lapsed, with the window derived at read time from paid_at plus the validity constant."),
    ("/expiry", "Active windows ending within 7, 14 and 30 days, soonest first."),
    ("/payments", "The last 50 treasury payments as the verifier recorded them: pending or confirmed, never folded into a total."),
    ("/pipeline", "Aggregate pipeline counts: payments by status, pending payments by the verifier's own refusal reason, token counters, crawler watermarks, and the backend's /status read over loopback."),
    ("/style.css", "The one stylesheet, served from this process so style-src 'self' can be the whole style policy."),
    ("/healthz", "200 when the console reaches its database AND the role it reached it as holds no write on the money tables and cannot read the bearer credential; 503 otherwise, including when that could not be established. Names the role."),
    ("/openapi.json", "This document. The PUBLIC API's /openapi.json lists none of these routes."),
];
const NETWORK: &str = crate::DEFAULT_KASPA_NETWORK;
const PAYMENT_HISTORY_ROWS: i64 = 50;
const HORIZON_DAYS: [i64; 3] = [7, 14, 30];
const BACKEND_PROBE_TIMEOUT: Duration = Duration::from_secs(3);
const SECS_PER_DAY: i64 = 86_400;

/// True when the process was started as the console.
pub fn requested<I: IntoIterator<Item = String>>(args: I) -> bool {
    args.into_iter().any(|a| a == "--console")
}

/// The port the BACKEND binds by default, and therefore the one port on this box that nginx
/// proxies to the internet. Read from `crate::DEFAULT_BIND_ADDR` rather than typed again, so a
/// change to the backend's default moves this refusal with it.
pub fn backend_default_port() -> u16 {
    crate::DEFAULT_BIND_ADDR
        .parse::<SocketAddr>()
        .expect("DEFAULT_BIND_ADDR is a socket address literal (no_backend_setting_moved pins it)")
        .port()
}

/// Parse a bind address and refuse anything that is not loopback, and anything on the backend's
/// own port. The value is named in the error: a bind address is configuration, not a secret.
///
/// THE SECOND REFUSAL IS NOT REDUNDANT (hostile critic, 2026-09-07, A1). `127.0.0.1:3006` is a
/// loopback literal, so the first rung accepted it, and nginx proxies exactly that port to the
/// internet. The console unit is `PartOf=covex-backend.service`, so on the next restart of the
/// pair whichever process reaches the port first holds it, and if that is the console then the
/// operator's four panels are being served to the world through the public vhost. Nothing else
/// in the ladder catches it: the port-not-proxied gate reads nginx (which is configured
/// correctly), and the box selfcheck grades whether the console's port is bound off-loopback,
/// which it is not. So the refusal belongs here, at the parse boundary, before the listener.
pub fn parse_loopback_bind(raw: &str) -> Result<SocketAddr, String> {
    let addr: SocketAddr = raw.trim().parse().map_err(|_| {
        format!(
            "{BIND_VAR}={} is not an IP literal with a port (the default is {DEFAULT_CONSOLE_BIND})",
            raw.trim()
        )
    })?;
    if !addr.ip().is_loopback() {
        return Err(format!(
            "{BIND_VAR}={addr} is not a loopback address. The console is loopback only, reached over an SSH tunnel (deploy/CONSOLE-TUNNEL.md), and never binds anywhere else; loopback is the only address this process will take, and the port is judged separately below"
        ));
    }
    let backend_port = backend_default_port();
    if addr.port() == backend_port {
        return Err(format!(
            "{BIND_VAR}={addr} names port {backend_port}, which is the BACKEND's port and the one port nginx proxies to the internet. It is loopback, and that is exactly why it is dangerous: the console unit is PartOf the backend, so on the next restart this process could win the port and the panels would be served publicly. Give the console a port of its own (the default is {DEFAULT_CONSOLE_BIND})"
        ));
    }
    Ok(addr)
}

/// The backend status URL must be plain http to a loopback IP literal: the console reads its
/// own box over loopback and nothing else.
///
/// AN AUTHORITY CARRYING `@` IS REFUSED OUTRIGHT (hostile critic, 2026-09-07, A5). The host
/// parsing below reads the part before `]` for a bracketed IPv6 literal, which means
/// `http://[::1]@somewhere.example/status` handed it `::1`, a loopback literal, while the host a
/// client would actually connect to is `somewhere.example`. Rather than teach the parser about
/// userinfo, the whole shape is refused: this URL names a loopback address on this box, and
/// there is no reason for it to carry credentials at all (AGENTS.md rule 10).
pub fn check_loopback_http_url(raw: &str) -> Result<(), String> {
    let rest = raw.trim().strip_prefix("http://").ok_or_else(|| {
        format!("{BACKEND_STATUS_URL_VAR} must start with http:// and name a loopback IP literal")
    })?;
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if authority.contains('@') {
        return Err(format!(
            "{BACKEND_STATUS_URL_VAR} carries userinfo (an '@' before the host). The console reads its own box over loopback and never authenticates to it, and an authority like [::1]@elsewhere.example reads as loopback to a careless parser while a client connects to elsewhere.example. Give it a bare loopback address"
        ));
    }
    let host = match authority.strip_prefix('[') {
        Some(v6) => v6.split(']').next().unwrap_or(""),
        None => authority
            .rsplit_once(':')
            .map(|(h, _)| h)
            .unwrap_or(authority),
    };
    let ip: IpAddr = host.parse().map_err(|_| {
        format!("{BACKEND_STATUS_URL_VAR} must name a loopback IP literal, not a hostname")
    })?;
    if !ip.is_loopback() {
        return Err(format!(
            "{BACKEND_STATUS_URL_VAR} names {ip}, which is not loopback; the console reads the backend over loopback only"
        ));
    }
    Ok(())
}

/// The boot-refusal ladder of console mode, as a pure function of the environment so every
/// rung is unit-testable. Returns the FATAL message, which never carries a URL value.
///
/// Order is the guarantee: the bind is judged first, so a wide bind is refused before the
/// database is even looked at (tests/console_loopback.rs pins that against the real binary);
/// then the writer URL's presence; then the console URL's absence; then the status URL.
pub fn boot_refusal(get: impl Fn(&str) -> Option<String>) -> Option<String> {
    let set = |name: &str| get(name).filter(|v| !v.trim().is_empty());
    let bind = set(BIND_VAR).unwrap_or_else(|| DEFAULT_CONSOLE_BIND.to_string());
    if let Err(e) = parse_loopback_bind(&bind) {
        return Some(e);
    }
    if set(BACKEND_DATABASE_URL_VAR).is_some() {
        return Some(format!(
            "{BACKEND_DATABASE_URL_VAR} is set, but the console connects through {DATABASE_URL_VAR} only. {BACKEND_DATABASE_URL_VAR} carries the writer role and must never reach this process; remove it from the console's environment (/etc/covex/console.env holds only the console's own variables)"
        ));
    }
    if set(DATABASE_URL_VAR).is_none() {
        return Some(format!(
            "{DATABASE_URL_VAR} is not set. The console needs the READ-ONLY role's connection string (deploy/CONSOLE-PROVISIONING.md); there is no default and no fallback to the backend's database"
        ));
    }
    let status_url =
        set(BACKEND_STATUS_URL_VAR).unwrap_or_else(|| DEFAULT_BACKEND_STATUS_URL.to_string());
    if let Err(e) = check_loopback_http_url(&status_url) {
        return Some(e);
    }
    None
}

/// Connect through the console URL: `search_path` pinned like the backend's pool, a small
/// pool (four panels, one operator), and NO migration step. The role could not run one, and a
/// console that tried would be a console that thought it owned the schema.
pub async fn open_console_pool(url: &str) -> Result<sqlx::PgPool, sqlx::Error> {
    let opts = url
        .parse::<sqlx::postgres::PgConnectOptions>()?
        .options([("search_path", "app,public")]);
    sqlx::postgres::PgPoolOptions::new()
        .max_connections(4)
        .acquire_timeout(Duration::from_secs(10))
        .connect_with(opts)
        .await
}

/// The role the connection actually runs as, from the server, not from the URL.
pub async fn current_role(pool: &sqlx::PgPool) -> Result<String, sqlx::Error> {
    sqlx::query_scalar::<_, String>("SELECT current_user::text")
        .fetch_one(pool)
        .await
}

/// The one question that decides whether this process is what it claims to be: does the role
/// this connection actually runs as hold any power the console must not have?
///
/// WHY THE ROLE NAME IS NOT ENOUGH (hostile critic, 2026-09-07, A2). Until this existed, the
/// console read `current_user`, printed it, and believed it. Nothing anywhere asked Postgres
/// what that role could DO. Two configurations walk straight through a name check: a LOGIN role
/// created `IN ROLE covex_app_readonly` (or in any writer group) inherits every privilege of the
/// group while answering with its own harmless name, and the writer connection string simply
/// pasted into `COVEX_CONSOLE_DATABASE_URL` is refused only when the BACKEND's variable is also
/// set, which an operator fixing "the console will not start" would remove. Either one gives
/// four read-only panels a role that can move money.
///
/// So the question is asked of the server, in the server's own terms. `has_table_privilege`
/// and `has_column_privilege` account for role inheritance, which is exactly the hole: an
/// inherited privilege answers true here however the role got it.
pub const ROLE_POWER_PROBE_SQL: &str = "SELECT \
     has_table_privilege('app.accounts', 'INSERT,UPDATE,DELETE'), \
     has_table_privilege('app.payments', 'INSERT,UPDATE,DELETE'), \
     has_table_privilege('app.events', 'INSERT,UPDATE,DELETE'), \
     has_column_privilege('app.auth_tokens', 'token', 'SELECT')";

/// What the probe found. Every field TRUE is a power the console must not have.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct RolePowers {
    pub accounts_write: bool,
    pub payments_write: bool,
    pub events_write: bool,
    pub token_read: bool,
}

impl RolePowers {
    /// The FATAL message, or `None` when the role is as powerless as the console promises.
    /// Pure, so a test can drive every combination without a database.
    pub fn refusal(&self, role: &str) -> Option<String> {
        let found: Vec<&str> = [
            (
                self.accounts_write,
                "INSERT, UPDATE or DELETE on app.accounts",
            ),
            (
                self.payments_write,
                "INSERT, UPDATE or DELETE on app.payments",
            ),
            (self.events_write, "INSERT, UPDATE or DELETE on app.events"),
            (
                self.token_read,
                "SELECT on app.auth_tokens.token, the bearer credential",
            ),
        ]
        .into_iter()
        .filter_map(|(held, what)| held.then_some(what))
        .collect();
        if found.is_empty() {
            return None;
        }
        Some(format!(
            "the database role this console connected as ({role}) HOLDS a power the console must never have: {}. The console is read-only by construction (deploy/pg-console-role.sql, generated from the exposure budget), so this is a provisioning fault, not a configuration choice: either {DATABASE_URL_VAR} carries a writer role, or the login role inherits one through a group. Fix the role, not this check",
            found.join("; ")
        ))
    }
}

/// Ask the server. Takes any executor so a test can run it on a connection that has already
/// taken `SET ROLE`, which is how the planted-grant case is proven.
pub async fn role_powers<'e, E>(exec: E) -> Result<RolePowers, sqlx::Error>
where
    E: sqlx::Executor<'e, Database = sqlx::Postgres>,
{
    let (accounts_write, payments_write, events_write, token_read): (bool, bool, bool, bool) =
        sqlx::query_as(ROLE_POWER_PROBE_SQL).fetch_one(exec).await?;
    Ok(RolePowers {
        accounts_write,
        payments_write,
        events_write,
        token_read,
    })
}

/// A connect failure described without the connection string. sqlx's own Display is used
/// only for the shapes that cannot carry the URL.
fn describe_connect_error(e: &sqlx::Error) -> String {
    match e {
        sqlx::Error::Configuration(_) => {
            "the connection string could not be parsed (its value is not printed)".to_string()
        }
        sqlx::Error::Database(db) => format!("the server refused the connection: {}", db.message()),
        sqlx::Error::Io(io) => format!("I/O error reaching the server: {io}"),
        sqlx::Error::PoolTimedOut => "timed out waiting for a connection".to_string(),
        other => format!("{other}"),
    }
}

/// Console mode's `main`. Refuses, connects, binds loopback, serves until SIGTERM.
pub async fn run() {
    if let Some(msg) = boot_refusal(|name| std::env::var(name).ok()) {
        eprintln!("FATAL: {msg}");
        std::process::exit(1);
    }
    let filter = tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| {
        tracing_subscriber::EnvFilter::new(format!("covex_backend=info,{ACCESS_LOG_TARGET}=info"))
    });
    tracing_subscriber::fmt().with_env_filter(filter).init();

    let set = |name: &str| std::env::var(name).ok().filter(|v| !v.trim().is_empty());
    let bind =
        parse_loopback_bind(&set(BIND_VAR).unwrap_or_else(|| DEFAULT_CONSOLE_BIND.to_string()))
            .expect("the bind was accepted by boot_refusal above");
    let url = set(DATABASE_URL_VAR).expect("presence was checked by boot_refusal above");
    let backend_status_url =
        set(BACKEND_STATUS_URL_VAR).unwrap_or_else(|| DEFAULT_BACKEND_STATUS_URL.to_string());

    let pool = match open_console_pool(&url).await {
        Ok(p) => p,
        Err(e) => {
            eprintln!(
                "FATAL: the console could not connect through {DATABASE_URL_VAR}: {}",
                describe_connect_error(&e)
            );
            std::process::exit(1);
        }
    };
    let role = match current_role(&pool).await {
        Ok(r) => r,
        Err(e) => {
            eprintln!(
                "FATAL: the console connected but could not read its own role: {}",
                describe_connect_error(&e)
            );
            std::process::exit(1);
        }
    };
    // The role's NAME proves nothing (A2). Ask the server what it can do, and refuse to serve
    // a single panel through a role that can write. A probe that cannot run is not a pass.
    match role_powers(&pool).await {
        Ok(powers) => {
            if let Some(msg) = powers.refusal(&role) {
                eprintln!("FATAL: {msg}");
                std::process::exit(1);
            }
        }
        Err(e) => {
            eprintln!(
                "FATAL: the console could not ask the server what its role may do, so it cannot prove it is powerless: {}",
                describe_connect_error(&e)
            );
            std::process::exit(1);
        }
    }
    let state = ConsoleState::new(pool, role.clone(), backend_status_url);
    let listener = match tokio::net::TcpListener::bind(bind).await {
        Ok(l) => l,
        Err(e) => {
            eprintln!("FATAL: the console could not bind {bind}: {e}");
            std::process::exit(1);
        }
    };
    info!("console: listening on {bind} as database role {role} (loopback only; reached over an SSH tunnel, deploy/CONSOLE-TUNNEL.md)");
    axum::serve(
        listener,
        console_router(state).into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(crate::shutdown_signal())
    .await
    .expect("console server");
}

// ─── State and router ────────────────────────────────────────────────────────────────────

struct Inner {
    pool: sqlx::PgPool,
    role: String,
    backend_status_url: String,
    http: reqwest::Client,
}

/// What every handler gets: the read-only pool, the role it proved at boot, and the loopback
/// status URL. Cheap to clone.
#[derive(Clone)]
pub struct ConsoleState {
    inner: Arc<Inner>,
}

impl ConsoleState {
    pub fn new(pool: sqlx::PgPool, role: String, backend_status_url: String) -> Self {
        let http = reqwest::Client::builder()
            .timeout(BACKEND_PROBE_TIMEOUT)
            .build()
            .expect("static reqwest client options cannot fail to build");
        Self {
            inner: Arc::new(Inner {
                pool,
                role,
                backend_status_url,
                http,
            }),
        }
    }
    pub fn pool(&self) -> &sqlx::PgPool {
        &self.inner.pool
    }
    pub fn role(&self) -> &str {
        &self.inner.role
    }
}

fn header_layer(
    name: header::HeaderName,
    value: &'static str,
) -> tower_http::set_header::SetResponseHeaderLayer<HeaderValue> {
    tower_http::set_header::SetResponseHeaderLayer::overriding(
        name,
        HeaderValue::from_static(value),
    )
}

/// The console router: eight routes, five headers on every response (the fallback included),
/// a small concurrency limit, and the access log outermost so it times everything.
pub fn console_router(state: ConsoleState) -> Router {
    Router::new()
        .route("/", get(index_handler))
        .route("/subscriptions", get(subscriptions_handler))
        .route("/expiry", get(expiry_handler))
        .route("/payments", get(payments_handler))
        .route("/pipeline", get(pipeline_handler))
        .route("/style.css", get(style_handler))
        .route("/healthz", get(healthz_handler))
        .route("/openapi.json", get(openapi_handler))
        .with_state(state)
        .layer(header_layer(
            header::CONTENT_SECURITY_POLICY,
            CONTENT_SECURITY_POLICY,
        ))
        .layer(header_layer(header::X_CONTENT_TYPE_OPTIONS, "nosniff"))
        .layer(header_layer(header::REFERRER_POLICY, "no-referrer"))
        .layer(header_layer(header::X_FRAME_OPTIONS, "DENY"))
        .layer(header_layer(header::CACHE_CONTROL, "no-store"))
        .layer(tower::limit::ConcurrencyLimitLayer::new(8))
        .layer(middleware::from_fn(access_log))
}

// ─── The access log ──────────────────────────────────────────────────────────────────────

/// Everything one access-log line carries. There is no field for the path, the query, the
/// body or any header: a value that is not in this struct cannot reach the line.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AccessRecord {
    pub method: String,
    /// The route TEMPLATE as registered (`/subscriptions`, or `(no route)` for a 404), never the
    /// request path.
    pub route: String,
    pub status: u16,
    pub duration_ms: u128,
    /// The loopback peer's ephemeral port: enough to tell one tunnel session's requests apart,
    /// nothing more.
    pub peer_port: Option<u16>,
}

pub fn format_access_line(r: &AccessRecord) -> String {
    let port = r
        .peer_port
        .map_or_else(|| "-".to_string(), |p| p.to_string());
    format!(
        "access method={} route={} status={} duration_ms={} peer_port={}",
        r.method, r.route, r.status, r.duration_ms, port
    )
}

async fn access_log(
    peer: Option<ConnectInfo<SocketAddr>>,
    matched: Option<MatchedPath>,
    req: Request,
    next: Next,
) -> Response {
    let started = Instant::now();
    let method = req.method().to_string();
    let route = matched.map_or_else(|| "(no route)".to_string(), |m| m.as_str().to_string());
    let response = next.run(req).await;
    let record = AccessRecord {
        method,
        route,
        status: response.status().as_u16(),
        duration_ms: started.elapsed().as_millis(),
        peer_port: peer.map(|ConnectInfo(a)| a.port()),
    };
    info!(target: "console_access", "{}", format_access_line(&record));
    response
}

// ─── HTML ────────────────────────────────────────────────────────────────────────────────

/// HTML-escape a value for text or attribute position. Every cell of every table goes through
/// this, unconditionally, in [`table`].
pub fn esc(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(c),
        }
    }
    out
}

/// A table whose every cell is escaped here, so a caller cannot forget.
fn table(headers: &[&str], rows: &[Vec<String>]) -> String {
    let mut s = String::from("<table><thead><tr>");
    for h in headers {
        s.push_str(&format!("<th>{}</th>", esc(h)));
    }
    s.push_str("</tr></thead><tbody>");
    if rows.is_empty() {
        s.push_str(&format!(
            "<tr><td class=\"empty\" colspan=\"{}\">none</td></tr>",
            headers.len()
        ));
    }
    for row in rows {
        s.push_str("<tr>");
        for cell in row {
            s.push_str(&format!("<td>{}</td>", esc(cell)));
        }
        s.push_str("</tr>");
    }
    s.push_str("</tbody></table>");
    s
}

fn fmt_time(secs: i64) -> String {
    chrono::DateTime::from_timestamp(secs, 0)
        .map(|d| d.format("%Y-%m-%d %H:%M UTC").to_string())
        .unwrap_or_else(|| format!("{secs} (unix)"))
}

fn fmt_age(now: i64, then: i64) -> String {
    let d = now - then;
    if d < 0 {
        return "in the future".to_string();
    }
    if d < 3600 {
        format!("{}m", d / 60)
    } else if d < SECS_PER_DAY {
        format!("{}h {}m", d / 3600, (d % 3600) / 60)
    } else {
        format!("{}d {}h", d / SECS_PER_DAY, (d % SECS_PER_DAY) / 3600)
    }
}

fn now_unix() -> i64 {
    chrono::Utc::now().timestamp()
}

fn page(st: &ConsoleState, title: &str, body: &str) -> Html<String> {
    let mut nav = String::new();
    for (route, _) in ROUTE_TABLE.iter().take(5) {
        let label = if *route == "/" { "index" } else { &route[1..] };
        nav.push_str(&format!("<a href=\"{}\">{}</a> ", esc(route), esc(label)));
    }
    Html(format!(
        "<!doctype html>\n<html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><title>Covex console: {t}</title><link rel=\"stylesheet\" href=\"/style.css\"></head><body><header><p class=\"brand\">Covex console</p><nav>{nav}</nav></header><main><h1>{t}</h1>{body}</main><footer><p>Read-only, connected as database role <code>{role}</code>: no INSERT, UPDATE or DELETE exists for it on any table. Loopback only, reached over an SSH tunnel. Access log: one line per request (method, route template, status, duration, peer port), kept 90 days in journal namespace <code>console</code>; no path value, no query value, no query log.</p></footer></body></html>",
        t = esc(title),
        nav = nav,
        body = body,
        role = esc(st.role()),
    ))
}

fn error_page(st: &ConsoleState, title: &str, e: &sqlx::Error) -> Response {
    let body = format!(
        "<p class=\"error\">The console could not read the database as role <code>{}</code>: {}</p><p>If this is a permission refusal, the read-only role does not hold a grant this panel needs; the grants are generated from the exposure budget and applied by hand (deploy/CONSOLE-PROVISIONING.md).</p>",
        esc(st.role()),
        esc(&e.to_string())
    );
    (StatusCode::INTERNAL_SERVER_ERROR, page(st, title, &body)).into_response()
}

const STYLESHEET: &str = "\
:root { color-scheme: light dark; }
body { font: 14px/1.45 system-ui, sans-serif; margin: 0; padding: 0 1.25rem 2rem; max-width: 72rem; }
header { display: flex; gap: 1rem; align-items: baseline; padding: 0.75rem 0; border-bottom: 1px solid #8884; }
.brand { font-weight: 600; margin: 0; }
nav a { margin-right: 0.75rem; }
h1 { font-size: 1.35rem; margin: 1rem 0 0.5rem; }
h2 { font-size: 1.05rem; margin: 1.25rem 0 0.4rem; }
table { border-collapse: collapse; margin: 0.5rem 0 1rem; width: 100%; }
th, td { text-align: left; padding: 0.25rem 0.5rem; border-bottom: 1px solid #8883; font-variant-numeric: tabular-nums; vertical-align: top; }
th { font-weight: 600; }
td.empty { color: #888; font-style: italic; }
code { font-family: ui-monospace, monospace; font-size: 0.92em; }
.error { color: #b00020; }
.note { color: #666; font-size: 0.92em; }
footer { border-top: 1px solid #8884; margin-top: 2rem; padding-top: 0.5rem; color: #666; font-size: 0.85em; }
";

// ─── Query layer: every SELECT names only columns the budget grants ─────────────────────

/// One paid account, as the accounts table holds it. `paid_at` is the write the verifier makes;
/// the window end is derived, because `accounts.expires_at` is never written (the account
/// lifecycle truth table says so), exactly as GET /paid-status derives it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PaidAccount {
    pub address: String,
    pub tier: String,
    pub paid_at: i64,
    pub payment_tx_id: Option<String>,
}

impl PaidAccount {
    pub fn window_end(&self) -> i64 {
        self.paid_at + PAID_TIER_VALIDITY_SECS
    }
    pub fn is_active(&self, now: i64) -> bool {
        self.window_end() > now
    }
}

/// How many paid accounts the subscriptions panel will read. A cap, because this is a page and
/// not an export; the point of [`PaidAccountsPage::capped`] is that reaching it is SAID.
pub const PAID_ACCOUNT_ROWS: i64 = 1000;

/// The rows, and whether there were more of them than the cap allowed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PaidAccountsPage {
    pub accounts: Vec<PaidAccount>,
    /// True when the query found at least one row beyond the cap. The heading and the tier
    /// tally then describe THESE rows, not every paid account.
    pub capped: bool,
}

pub async fn paid_accounts(pool: &sqlx::PgPool) -> Result<PaidAccountsPage, sqlx::Error> {
    paid_accounts_limited(pool, PAID_ACCOUNT_ROWS).await
}

/// The cap is a parameter so a test can drive the truncated branch with three rows instead of a
/// thousand and one.
///
/// ONE ROW MORE THAN THE CAP IS FETCHED, and that extra row is thrown away (hostile critic,
/// 2026-09-07, A9). Before that, the panel wrote "Every paid account (1000)" whenever there were
/// a thousand or more, and the tier tally above it counted the same thousand: two numbers that
/// looked like facts about the whole customer base and were facts about a page of it. There is
/// no second COUNT query, because a count taken separately from the rows is a second read of a
/// moving table and would disagree with them for its own reasons.
pub async fn paid_accounts_limited(
    pool: &sqlx::PgPool,
    cap: i64,
) -> Result<PaidAccountsPage, sqlx::Error> {
    let mut rows: Vec<(String, String, i64, Option<String>)> = sqlx::query_as(
        "SELECT address, tier, paid_at, payment_tx_id FROM app.accounts \
         WHERE network = $1 AND paid_at IS NOT NULL \
         ORDER BY paid_at DESC, address ASC LIMIT $2",
    )
    .bind(NETWORK)
    .bind(cap.saturating_add(1))
    .fetch_all(pool)
    .await?;
    let capped = i64::try_from(rows.len()).unwrap_or(i64::MAX) > cap;
    if capped {
        rows.truncate(usize::try_from(cap).unwrap_or(usize::MAX));
    }
    Ok(PaidAccountsPage {
        accounts: rows
            .into_iter()
            .map(|(address, tier, paid_at, payment_tx_id)| PaidAccount {
                address,
                tier,
                paid_at,
                payment_tx_id,
            })
            .collect(),
        capped,
    })
}

/// The heading over the account list, and the sentence under it. Pure, so both branches are
/// driven by a test: the capped branch must never read as a count of every paid account.
pub fn paid_accounts_heading(shown: usize, capped: bool, cap: i64) -> (String, String) {
    if capped {
        (
            format!("The {shown} most recently paid accounts, and there are MORE"),
            format!(
                "This list is CAPPED at {cap} rows and the cap was reached, so it is not every paid account, and the tier tally above counts only these {shown}. Ask the database directly for a total."
            ),
        )
    } else {
        (
            format!("Every paid account ({shown})"),
            format!("Under the {cap} row cap, so this is every paid account on this network."),
        )
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TierTally {
    pub tier: String,
    pub active: usize,
    pub lapsed: usize,
}

/// Active and lapsed counts per tier, tiers in name order.
pub fn tally_by_tier(accounts: &[PaidAccount], now: i64) -> Vec<TierTally> {
    let mut out: Vec<TierTally> = Vec::new();
    for a in accounts {
        let entry = match out.iter_mut().position(|t| t.tier == a.tier) {
            Some(i) => &mut out[i],
            None => {
                out.push(TierTally {
                    tier: a.tier.clone(),
                    active: 0,
                    lapsed: 0,
                });
                out.last_mut().expect("just pushed")
            }
        };
        if a.is_active(now) {
            entry.active += 1;
        } else {
            entry.lapsed += 1;
        }
    }
    out.sort_by(|x, y| x.tier.cmp(&y.tier));
    out
}

/// Active accounts whose window ends within `days` of `now`.
pub fn expiring_within(accounts: &[PaidAccount], now: i64, days: i64) -> usize {
    accounts
        .iter()
        .filter(|a| a.is_active(now) && a.window_end() <= now + days * SECS_PER_DAY)
        .count()
}

/// Active accounts, soonest window end first.
pub fn soonest_ending(accounts: &[PaidAccount], now: i64) -> Vec<&PaidAccount> {
    let mut v: Vec<&PaidAccount> = accounts.iter().filter(|a| a.is_active(now)).collect();
    v.sort_by_key(|a| (a.window_end(), a.address.clone()));
    v
}

/// One payment as the verifier recorded it. `timestamp` is when the verifier first wrote the
/// row (the insert stamps it); the status flips in place, so there is no separate confirmed
/// time in the schema and none is invented here.
#[derive(Debug, Clone, PartialEq)]
pub struct PaymentRow {
    pub tx_id: String,
    pub from_address: String,
    pub amount_kaspa: f64,
    pub tier: String,
    pub status: String,
    pub confirmations: i64,
    pub timestamp: i64,
    pub covenant_id: Option<String>,
}

type PaymentTuple = (
    String,
    String,
    f64,
    String,
    String,
    i64,
    i64,
    Option<String>,
);

pub async fn recent_payments(pool: &sqlx::PgPool) -> Result<Vec<PaymentRow>, sqlx::Error> {
    let rows: Vec<PaymentTuple> = sqlx::query_as(
        "SELECT tx_id, from_address, amount_kaspa, tier, status, confirmations, timestamp, covenant_id \
         FROM app.payments WHERE network = $1 \
         ORDER BY timestamp DESC, id DESC LIMIT $2",
    )
    .bind(NETWORK)
    .bind(PAYMENT_HISTORY_ROWS)
    .fetch_all(pool)
    .await?;
    Ok(rows
        .into_iter()
        .map(
            |(
                tx_id,
                from_address,
                amount_kaspa,
                tier,
                status,
                confirmations,
                timestamp,
                covenant_id,
            )| {
                PaymentRow {
                    tx_id,
                    from_address,
                    amount_kaspa,
                    tier,
                    status,
                    confirmations,
                    timestamp,
                    covenant_id,
                }
            },
        )
        .collect())
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StatusTally {
    pub status: String,
    pub count: i64,
    pub oldest: Option<i64>,
}

pub async fn payments_by_status(pool: &sqlx::PgPool) -> Result<Vec<StatusTally>, sqlx::Error> {
    let rows: Vec<(String, i64, Option<i64>)> = sqlx::query_as(
        "SELECT status, count(*), min(timestamp) FROM app.payments WHERE network = $1 \
         GROUP BY status ORDER BY status",
    )
    .bind(NETWORK)
    .fetch_all(pool)
    .await?;
    Ok(rows
        .into_iter()
        .map(|(status, count, oldest)| StatusTally {
            status,
            count,
            oldest,
        })
        .collect())
}

/// The columns the verifier's classifier needs, for the pending rows only. Never rendered per
/// row: they feed [`pending_reasons`], which shows counts.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PendingRow {
    pub from_address: String,
    pub to_address: String,
    pub amount_sompi: i64,
    pub confirmations: i64,
}

pub async fn pending_payments(pool: &sqlx::PgPool) -> Result<Vec<PendingRow>, sqlx::Error> {
    let rows: Vec<(String, String, i64, i64)> = sqlx::query_as(
        "SELECT from_address, to_address, amount_sompi, confirmations FROM app.payments \
         WHERE network = $1 AND status = 'pending' ORDER BY timestamp ASC LIMIT 1000",
    )
    .bind(NETWORK)
    .fetch_all(pool)
    .await?;
    Ok(rows
        .into_iter()
        .map(
            |(from_address, to_address, amount_sompi, confirmations)| PendingRow {
                from_address,
                to_address,
                amount_sompi,
                confirmations,
            },
        )
        .collect())
}

/// The reason each pending payment is still pending, from the verifier's OWN classifier run
/// over the recorded row (the recorded `to_address` is the treasury the verifier compared
/// against), counted per reason. A row the classifier now accepts is awaiting the next tick.
pub fn pending_reasons(rows: &[PendingRow]) -> Vec<(String, usize)> {
    let mut out: Vec<(String, usize)> = Vec::new();
    // Prices are EUR-tracked and KAS-charged, so the classifier needs the credit table built from
    // THIS process's pricing. The panel therefore states what this process would decide, which
    // matches the backend only when both read the same price source. That is what the
    // tier_pricing.source comparison beside this panel exists to surface.
    let table = crate::pricing::CreditTable::from_quoted(&crate::pricing::quoted());
    for r in rows {
        let reason = match classify_tier_upgrade(
            &table,
            u64::try_from(r.amount_sompi).unwrap_or(0),
            u64::try_from(r.confirmations).unwrap_or(0),
            &r.from_address,
            &r.to_address,
        ) {
            Ok(_) => "accepted by the classifier, awaiting the next verifier tick".to_string(),
            Err(rejection) => rejection.as_str().to_string(),
        };
        match out.iter_mut().find(|(k, _)| *k == reason) {
            Some((_, n)) => *n += 1,
            None => out.push((reason, 1)),
        }
    }
    out.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    out
}

/// Whether the pricing this process classified against is the pricing the BACKEND actually
/// charges. Three answers, and two of them mean the reason counts cannot be read as facts.
///
/// WHY THIS IS NOT PARANOIA (hostile critic, 2026-09-07, A3). The classifier's
/// below-smallest-tier axis is judged against `pricing::current()` IN THIS PROCESS. The prices
/// come from `/etc/covex/tier-pricing.json`, which is mode 0640 root:covex; the console runs as
/// `covex-console`, which is in neither, so this process cannot read it and silently prices from
/// the built-in DEFAULTS while the backend prices from the file. Whenever the operator has
/// edited that file, every "amount below the smallest tier" count on this panel was computed
/// against prices nobody is charging, and the panel said so only in the sense that it printed
/// `defaults` next to them with nothing to compare that against.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PricingComparability {
    /// Both sides price from the same source. The counts mean what they say.
    Same,
    /// The sources differ. The counts were computed against prices the backend is not using.
    Different,
    /// The backend's `/status` was not read, or carries no pricing source, so nothing says
    /// either way. Never rendered as agreement (AGENTS.md rule 7).
    Unknown,
}

impl PricingComparability {
    pub fn judge(console: &str, backend: Option<&str>) -> Self {
        match backend {
            Some(b) if b == "-" || b.trim().is_empty() => PricingComparability::Unknown,
            Some(b) if b == console => PricingComparability::Same,
            Some(_) => PricingComparability::Different,
            None => PricingComparability::Unknown,
        }
    }

    /// The sentence rendered beside the reason counts. Pure, so a test drives every branch.
    pub fn note(self, console: &str, backend: Option<&str>) -> String {
        match self {
            PricingComparability::Same => format!(
                "Comparable: this process and the backend both price from {console}, so the below-smallest-tier axis was judged against the prices the backend charges."
            ),
            PricingComparability::Different => format!(
                "NOT COMPARABLE: this process prices from {console} and the backend prices from {}, so the below-smallest-tier count below was judged against prices the backend is NOT charging. The console cannot read the pricing file (it is mode 0640 root:covex and this process is neither), so it falls back to the built-in defaults. Read this count as unknown until the two agree.",
                backend.unwrap_or("-")
            ),
            PricingComparability::Unknown => format!(
                "NOT COMPARABLE: this process prices from {console}, and the backend's pricing source could not be read from its /status, so nothing says the below-smallest-tier count below was judged against the prices the backend charges. Read it as unknown."
            ),
        }
    }

    pub fn is_comparable(self) -> bool {
        matches!(self, PricingComparability::Same)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TokenTally {
    pub issued: i64,
    pub spent: i64,
    pub unexpired: i64,
}

pub async fn token_tally(pool: &sqlx::PgPool, now: i64) -> Result<TokenTally, sqlx::Error> {
    let (issued, spent, unexpired): (i64, i64, i64) = sqlx::query_as(
        "SELECT count(*), count(*) FILTER (WHERE used_for_deploy <> 0), count(*) FILTER (WHERE expires_at > $2) \
         FROM app.auth_tokens WHERE network = $1",
    )
    .bind(NETWORK)
    .bind(now)
    .fetch_one(pool)
    .await?;
    Ok(TokenTally {
        issued,
        spent,
        unexpired,
    })
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CrawlerMarks {
    pub last_scanned_daa: i64,
    pub backfill_cursor_daa: i64,
    pub backfill_covered_top: i64,
}

pub async fn crawler_marks(pool: &sqlx::PgPool) -> Result<Option<CrawlerMarks>, sqlx::Error> {
    let row: Option<(i64, i64, i64)> = sqlx::query_as(
        "SELECT last_scanned_daa, backfill_cursor_daa, backfill_covered_top FROM app.crawler_state \
         WHERE network = $1 LIMIT 1",
    )
    .bind(NETWORK)
    .fetch_optional(pool)
    .await?;
    Ok(row.map(
        |(last_scanned_daa, backfill_cursor_daa, backfill_covered_top)| CrawlerMarks {
            last_scanned_daa,
            backfill_cursor_daa,
            backfill_covered_top,
        },
    ))
}

/// Tier upgrades the verifier recorded since `since` (events.event_type = 'tier_upgraded').
pub async fn upgrades_since(pool: &sqlx::PgPool, since: i64) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar::<_, i64>(
        "SELECT count(*) FROM app.events WHERE network = $1 AND event_type = 'tier_upgraded' AND timestamp > $2",
    )
    .bind(NETWORK)
    .bind(since)
    .fetch_one(pool)
    .await
}

/// The backend's own `/status`, over loopback. An outage is an `Err` naming the transport, never
/// a shape that resembles a healthy backend.
pub async fn backend_status(http: &reqwest::Client, url: &str) -> Result<Value, String> {
    let resp = http
        .get(url)
        .send()
        .await
        .map_err(|e| format!("unreachable: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("answered HTTP {}", resp.status()));
    }
    resp.json::<Value>()
        .await
        .map_err(|e| format!("body was not JSON: {e}"))
}

fn jstr(v: &Value, path: &[&str]) -> String {
    let mut cur = v;
    for key in path {
        match cur.get(key) {
            Some(next) => cur = next,
            None => return "-".to_string(),
        }
    }
    match cur {
        Value::Null => "-".to_string(),
        Value::String(s) => s.clone(),
        other => other.to_string(),
    }
}

// ─── Handlers ────────────────────────────────────────────────────────────────────────────

async fn index_handler(State(st): State<ConsoleState>) -> Html<String> {
    let mut body = String::from("<p>Four read-only panels over the accounts and payments this service already holds. Nothing here can change anything: the database role has no write privilege on any table, and there is no form, no script and no button.</p><table><thead><tr><th>Panel</th><th>What it shows</th></tr></thead><tbody>");
    for (route, summary) in ROUTE_TABLE.iter().take(5).skip(1) {
        body.push_str(&format!(
            "<tr><td><a href=\"{r}\">{r}</a></td><td>{s}</td></tr>",
            r = esc(route),
            s = esc(summary)
        ));
    }
    body.push_str("</tbody></table><h2>What the console does not do</h2><ul><li>It reads no customer balance and asks no chain index for one (owner decision 18).</li><li>It reads no bearer credential: the token column is refused to its role and the refusal is asserted by a test.</li><li>It is not reachable from the internet: loopback bind, a sandbox that denies every non-local packet, an nginx configuration a gate keeps free of its port, and a selfcheck that fails on a wide bind.</li><li>It keeps no query log. The access log records that a route was read, not what was read.</li></ul>");
    page(&st, "Index", &body)
}

async fn subscriptions_handler(State(st): State<ConsoleState>) -> Response {
    let PaidAccountsPage { accounts, capped } = match paid_accounts(st.pool()).await {
        Ok(a) => a,
        Err(e) => return error_page(&st, "Subscriptions", &e),
    };
    let now = now_unix();
    let tally = tally_by_tier(&accounts, now);
    let tally_rows: Vec<Vec<String>> = tally
        .iter()
        .map(|t| vec![t.tier.clone(), t.active.to_string(), t.lapsed.to_string()])
        .collect();
    let active_total: usize = tally.iter().map(|t| t.active).sum();
    let lapsed_total: usize = tally.iter().map(|t| t.lapsed).sum();
    let rows: Vec<Vec<String>> = accounts
        .iter()
        .map(|a| {
            vec![
                a.address.clone(),
                a.tier.clone(),
                fmt_time(a.paid_at),
                fmt_time(a.window_end()),
                if a.is_active(now) {
                    "active".to_string()
                } else {
                    "lapsed".to_string()
                },
                a.payment_tx_id.clone().unwrap_or_else(|| "-".to_string()),
            ]
        })
        .collect();
    let (heading, cap_note) = paid_accounts_heading(accounts.len(), capped, PAID_ACCOUNT_ROWS);
    let body = format!(
        "<p class=\"note\">A window is <code>paid_at</code> plus {days} days, derived at read time exactly as the public <code>/paid-status</code> derives it; <code>accounts.expires_at</code> is never written. Active means the window has not ended at {now}. One row per address: the accounts table keeps no history, so a renewal moves <code>paid_at</code> rather than adding a row.</p><h2>By tier: {active} active, {lapsed} lapsed</h2>{tally}<h2>{heading}</h2><p class=\"note\">{cap_note}</p>{rows}",
        days = PAID_TIER_VALIDITY_SECS / SECS_PER_DAY,
        now = esc(&fmt_time(now)),
        active = active_total,
        lapsed = lapsed_total,
        tally = table(&["tier", "active", "lapsed"], &tally_rows),
        heading = esc(&heading),
        cap_note = esc(&cap_note),
        rows = table(
            &["address", "tier", "paid at", "window ends", "state", "payment tx"],
            &rows
        ),
    );
    page(&st, "Subscriptions", &body).into_response()
}

async fn expiry_handler(State(st): State<ConsoleState>) -> Response {
    let PaidAccountsPage { accounts, capped } = match paid_accounts(st.pool()).await {
        Ok(a) => a,
        Err(e) => return error_page(&st, "Expiry horizon", &e),
    };
    let now = now_unix();
    let horizon_rows: Vec<Vec<String>> = HORIZON_DAYS
        .iter()
        .map(|d| {
            vec![
                format!("within {d} days"),
                expiring_within(&accounts, now, *d).to_string(),
            ]
        })
        .collect();
    let soonest = soonest_ending(&accounts, now);
    let rows: Vec<Vec<String>> = soonest
        .iter()
        .take(200)
        .map(|a| {
            vec![
                a.address.clone(),
                a.tier.clone(),
                fmt_time(a.window_end()),
                fmt_age(a.window_end(), now),
            ]
        })
        .collect();
    // A9: the horizon is derived from the same capped read, so when the cap was reached these
    // counts are about a page of the accounts and must not be read as the whole horizon.
    let cap_note = if capped {
        format!(
            " The account read was CAPPED at {PAID_ACCOUNT_ROWS} rows and the cap was reached, so every count below is a lower bound, not a total."
        )
    } else {
        String::new()
    };
    let body = format!(
        "<p class=\"note\">Active windows only, soonest end first, at {now}.{cap_note}</p><h2>Horizon</h2>{h}<h2>Soonest ending ({n} active)</h2>{rows}",
        now = esc(&fmt_time(now)),
        cap_note = esc(&cap_note),
        h = table(&["horizon", "windows ending"], &horizon_rows),
        n = soonest.len(),
        rows = table(&["address", "tier", "window ends", "time left"], &rows),
    );
    page(&st, "Expiry horizon", &body).into_response()
}

async fn payments_handler(State(st): State<ConsoleState>) -> Response {
    let payments = match recent_payments(st.pool()).await {
        Ok(p) => p,
        Err(e) => return error_page(&st, "Payment history", &e),
    };
    let rows: Vec<Vec<String>> = payments
        .iter()
        .map(|p| {
            vec![
                p.tx_id.clone(),
                p.from_address.clone(),
                p.tier.clone(),
                format!("{:.8}", p.amount_kaspa),
                p.status.clone(),
                p.confirmations.to_string(),
                fmt_time(p.timestamp),
                p.covenant_id.clone().unwrap_or_else(|| "-".to_string()),
            ]
        })
        .collect();
    let body = format!(
        "<p class=\"note\">The last {n} treasury payments as the verifier recorded them. Status is the verifier's own word, <code>pending</code> or <code>confirmed</code> (the only two it writes), shown as it stands and never folded into a total. <code>recorded at</code> is when the verifier first wrote the row; the status flips in place, so there is no separate confirmation time in the schema and none is invented here.</p>{rows}",
        n = PAYMENT_HISTORY_ROWS,
        rows = table(
            &[
                "payment tx",
                "payer",
                "tier",
                "amount (KAS)",
                "status",
                "confirmations",
                "recorded at",
                "covenant"
            ],
            &rows
        ),
    );
    page(&st, "Payment history", &body).into_response()
}

async fn pipeline_handler(State(st): State<ConsoleState>) -> Response {
    let now = now_unix();
    let by_status = match payments_by_status(st.pool()).await {
        Ok(v) => v,
        Err(e) => return error_page(&st, "Pipeline health", &e),
    };
    let pending = match pending_payments(st.pool()).await {
        Ok(v) => v,
        Err(e) => return error_page(&st, "Pipeline health", &e),
    };
    let tokens = match token_tally(st.pool(), now).await {
        Ok(v) => v,
        Err(e) => return error_page(&st, "Pipeline health", &e),
    };
    let marks = match crawler_marks(st.pool()).await {
        Ok(v) => v,
        Err(e) => return error_page(&st, "Pipeline health", &e),
    };
    let up_day = match upgrades_since(st.pool(), now - SECS_PER_DAY).await {
        Ok(v) => v,
        Err(e) => return error_page(&st, "Pipeline health", &e),
    };
    let up_week = match upgrades_since(st.pool(), now - 7 * SECS_PER_DAY).await {
        Ok(v) => v,
        Err(e) => return error_page(&st, "Pipeline health", &e),
    };

    let status_rows: Vec<Vec<String>> = by_status
        .iter()
        .map(|s| {
            vec![
                s.status.clone(),
                s.count.to_string(),
                s.oldest.map_or_else(
                    || "-".to_string(),
                    |t| format!("{} ({})", fmt_time(t), fmt_age(now, t)),
                ),
            ]
        })
        .collect();
    let reasons = pending_reasons(&pending);
    let reason_rows: Vec<Vec<String>> = reasons
        .iter()
        .map(|(reason, n)| vec![reason.clone(), n.to_string()])
        .collect();
    let pricing = crate::pricing::health();
    let pricing_note = match pricing.detail {
        Some(d) => format!("{} ({})", pricing.source.as_str(), d),
        None => pricing.source.as_str().to_string(),
    };
    let token_rows = vec![
        vec!["issued".to_string(), tokens.issued.to_string()],
        vec!["spent on a deploy".to_string(), tokens.spent.to_string()],
        vec!["unexpired now".to_string(), tokens.unexpired.to_string()],
    ];
    let mark_rows = match marks {
        Some(m) => vec![
            vec![
                "last scanned DAA".to_string(),
                m.last_scanned_daa.to_string(),
            ],
            vec![
                "backfill cursor DAA".to_string(),
                m.backfill_cursor_daa.to_string(),
            ],
            vec![
                "backfill covered top".to_string(),
                m.backfill_covered_top.to_string(),
            ],
        ],
        None => vec![],
    };
    let upgrade_rows = vec![
        vec!["last 24 hours".to_string(), up_day.to_string()],
        vec!["last 7 days".to_string(), up_week.to_string()],
    ];

    let backend = backend_status(&st.inner.http, &st.inner.backend_status_url).await;
    let backend_rows: Vec<Vec<String>> = match &backend {
        Ok(v) => vec![
            vec!["backend".to_string(), "reachable".to_string()],
            vec!["git commit".to_string(), jstr(v, &["git_commit"])],
            vec![
                "tier pricing source (backend)".to_string(),
                jstr(v, &["tier_pricing", "source"]),
            ],
            vec!["node connected".to_string(), jstr(v, &["node_connected"])],
            vec![
                "node stalled".to_string(),
                jstr(v, &["node_sync", NETWORK, "stalled"]),
            ],
            vec![
                "node behind (DAA)".to_string(),
                jstr(v, &["node_sync", NETWORK, "behind_daa"]),
            ],
            vec![
                "tip unchanged (s)".to_string(),
                jstr(v, &["node_sync", NETWORK, "tip_unchanged_secs"]),
            ],
            vec![
                "payer resolver asked since boot".to_string(),
                jstr(v, &["payer_resolver", "asked_since_boot"]),
            ],
            vec![
                "payer resolver last ok".to_string(),
                jstr(v, &["payer_resolver", "last_ok_at"]),
            ],
            vec![
                "payer resolver last error".to_string(),
                jstr(v, &["payer_resolver", "last_error_at"]),
            ],
            vec![
                "payer resolver consecutive failures".to_string(),
                jstr(v, &["payer_resolver", "consecutive_failures"]),
            ],
        ],
        Err(e) => vec![vec![
            "backend".to_string(),
            format!("unreachable over loopback: {e}"),
        ]],
    };
    // A3: is the pricing this process classified against the pricing the backend charges?
    let backend_pricing_source = backend
        .as_ref()
        .ok()
        .map(|v| jstr(v, &["tier_pricing", "source"]));
    let comparability =
        PricingComparability::judge(pricing.source.as_str(), backend_pricing_source.as_deref());
    let reasons_heading = if comparability.is_comparable() {
        format!(
            "Pending payments by the verifier's reason ({} pending)",
            pending.len()
        )
    } else {
        format!(
            "Pending payments by the verifier's reason ({} pending) - PRICING NOT COMPARABLE",
            pending.len()
        )
    };
    let body = format!(
        "<p class=\"note\">Aggregate counts only, at {now}; never a per-address row.</p>\
         <h2>Payments by status</h2>{status}\
         <h2>{reasons_heading}</h2><p class=\"note\">Re-derived from each recorded row by the verifier's own classifier, not guessed here: an empty payer, the treasury crediting itself, an amount below the smallest tier, or not yet final. A refused payment stays <code>pending</code> and is retried every tick; the verifier records no refusal of its own. This process's pricing source is <code>{pricing}</code>. {comparability_note}</p>{reasons}\
         <h2>Tier upgrades recorded</h2>{upgrades}\
         <h2>Deploy tokens (attacker-influenceable)</h2><p class=\"note\">Anyone can mint a token for any address through the public token routes, so these are counters of public activity, not customer facts.</p>{tokens}\
         <h2>Crawler watermarks</h2>{marks}\
         <h2>Backend /status over loopback</h2><p class=\"note\">Read from <code>{url}</code> with a {t}s timeout. The payer resolver is a third party the verifier asks once per pending payment; this process's sandbox allows loopback only, so its reachability is what the verifier last saw, as the backend reports it (unix seconds; <code>-</code> means never since the backend booted).</p>{backend}",
        now = esc(&fmt_time(now)),
        status = table(&["status", "count", "oldest (age)"], &status_rows),
        reasons_heading = esc(&reasons_heading),
        pricing = esc(&pricing_note),
        comparability_note = esc(&comparability
            .note(pricing.source.as_str(), backend_pricing_source.as_deref())),
        reasons = table(&["reason", "count"], &reason_rows),
        upgrades = table(&["window", "tier_upgraded events"], &upgrade_rows),
        tokens = table(&["counter", "count"], &token_rows),
        marks = table(&["watermark", "value"], &mark_rows),
        url = esc(&st.inner.backend_status_url),
        t = BACKEND_PROBE_TIMEOUT.as_secs(),
        backend = table(&["item", "value"], &backend_rows),
    );
    page(&st, "Pipeline health", &body).into_response()
}

async fn style_handler() -> Response {
    (
        [(header::CONTENT_TYPE, "text/css; charset=utf-8")],
        STYLESHEET,
    )
        .into_response()
}

/// 200 only when the console reaches its database AND the role it reached it as is still
/// powerless. The second half is not decoration: the boot check runs once, and a `GRANT` made
/// against a running console would otherwise never be noticed by anything (A2). A probe that
/// could not run is 503, never 200 (AGENTS.md rule 7).
async fn healthz_handler(State(st): State<ConsoleState>) -> Response {
    let plain = [(header::CONTENT_TYPE, "text/plain; charset=utf-8")];
    let role = match current_role(st.pool()).await {
        Ok(role) => role,
        Err(e) => {
            return (
                StatusCode::SERVICE_UNAVAILABLE,
                plain,
                format!("unavailable: {}\n", describe_connect_error(&e)),
            )
                .into_response()
        }
    };
    match role_powers(st.pool()).await {
        Ok(powers) => match powers.refusal(&role) {
            Some(msg) => (
                StatusCode::SERVICE_UNAVAILABLE,
                plain,
                format!("unavailable: {msg}\n"),
            )
                .into_response(),
            None => (
                StatusCode::OK,
                plain,
                format!("ok role={role} write=none token=no\n"),
            )
                .into_response(),
        },
        Err(e) => (
            StatusCode::SERVICE_UNAVAILABLE,
            plain,
            format!(
                "unavailable: the role's powers could not be read, so nothing proves it is powerless: {}\n",
                describe_connect_error(&e)
            ),
        )
            .into_response(),
    }
}

/// The console's own OpenAPI document. Every path comes from [`ROUTE_TABLE`], so the document
/// and the router are held to the same list.
pub fn console_openapi() -> Value {
    let mut paths = serde_json::Map::new();
    for (route, summary) in ROUTE_TABLE {
        let content = match route {
            "/style.css" => "text/css",
            "/healthz" => "text/plain",
            "/openapi.json" => "application/json",
            _ => "text/html",
        };
        paths.insert(
            route.to_string(),
            json!({"get": {"summary": summary, "responses": {"200": {"description": "OK", "content": {content: {}}}}}}),
        );
    }
    json!({
        "openapi": "3.0.3",
        "info": {
            "title": "Covex admin console",
            "version": "1.0.0",
            "description": "Read-only operator panels served on loopback only and reached over an SSH tunnel (deploy/CONSOLE-TUNNEL.md). Not part of the public API: the public /openapi.json lists none of these routes. Every response carries Content-Security-Policy default-src 'none'; style-src 'self'."
        },
        "servers": [{"url": format!("http://{DEFAULT_CONSOLE_BIND}")}],
        "paths": Value::Object(paths)
    })
}

async fn openapi_handler() -> Json<Value> {
    Json(console_openapi())
}

// ─── Tests ───────────────────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::Request as HttpRequest;
    use std::collections::BTreeSet;
    use std::sync::Mutex;
    use tower::ServiceExt;

    /// A state over a pool that never connects (the lazy pool) so the router can be exercised
    /// without a database. Handlers that need one answer 500, with the headers still on.
    fn offline_state() -> ConsoleState {
        // A short acquire timeout: the pool retries a refused connection until it, and every
        // panel that touches the database would otherwise wait the default thirty seconds.
        let pool = sqlx::postgres::PgPoolOptions::new()
            .acquire_timeout(Duration::from_millis(500))
            .connect_lazy("postgresql://nobody@127.0.0.1:1/nowhere")
            .expect("a lazy pool builds without connecting");
        ConsoleState::new(
            pool,
            "test_role".to_string(),
            "http://127.0.0.1:1/status".to_string(),
        )
    }

    async fn fetch(router: &Router, path: &str) -> Response {
        let req = HttpRequest::builder()
            .uri(path)
            .body(Body::empty())
            .expect("request");
        router.clone().oneshot(req).await.expect("infallible")
    }

    async fn body_string(resp: Response) -> String {
        let bytes = axum::body::to_bytes(resp.into_body(), 1 << 20)
            .await
            .expect("body");
        String::from_utf8(bytes.to_vec()).expect("utf8")
    }

    #[test]
    fn escape_covers_every_metacharacter_and_leaves_the_rest_alone() {
        assert_eq!(
            esc("<b a=\"x\">&'</b>"),
            "&lt;b a=&quot;x&quot;&gt;&amp;&#39;&lt;/b&gt;"
        );
        assert_eq!(esc("kaspa:qq plain-text_1.2"), "kaspa:qq plain-text_1.2");
        assert_eq!(esc(""), "");
    }

    #[test]
    fn the_default_bind_is_loopback_on_its_own_port() {
        assert_eq!(DEFAULT_CONSOLE_BIND, "127.0.0.1:3007");
        let console = parse_loopback_bind(DEFAULT_CONSOLE_BIND).expect("the default is loopback");
        let backend: SocketAddr = crate::DEFAULT_BIND_ADDR
            .parse()
            .expect("the backend default parses");
        assert!(backend.ip().is_loopback());
        assert_ne!(
            console.port(),
            backend.port(),
            "the console must be a second listener, never the backend's port"
        );
    }

    /// The backend settings the console must not move (phase 2 oracle: "assertions on the CORS
    /// allowlist and BIND_ADDR prove neither was modified").
    #[test]
    fn no_backend_setting_moved() {
        assert_eq!(crate::DEFAULT_BIND_ADDR, "127.0.0.1:3006");
        assert_eq!(
            crate::site_config::DEFAULT_CORS_ORIGINS,
            &[
                "https://covex.studio",
                "https://www.covex.studio",
                "http://localhost:5173",
                "http://127.0.0.1:5173",
            ]
        );
        assert!(
            !crate::site_config::DEFAULT_CORS_ORIGINS
                .iter()
                .any(|o| o.contains("3007")),
            "no CORS origin may name the console port"
        );
    }

    #[test]
    fn bind_refusal_table() {
        for ok in [
            "127.0.0.1:3007",
            "127.0.0.1:0",
            "[::1]:3007",
            "127.1.2.3:9",
            "  127.0.0.1:3007  ",
        ] {
            assert!(parse_loopback_bind(ok).is_ok(), "{ok} must be accepted");
        }
        for bad in [
            "0.0.0.0:3007",
            "[::]:3007",
            "10.0.0.1:3007",
            "203.0.113.5:80",
            "localhost:3007",
            "127.0.0.1",
            "",
            "3007",
            "not-an-address",
            // The backend's own port. Loopback, so the loopback rung accepts it; refused by
            // the port rung, because nginx proxies exactly this port to the internet and the
            // console unit is PartOf the backend (hostile critic 2026-09-07, A1).
            "127.0.0.1:3006",
            "[::1]:3006",
            "  127.0.0.1:3006  ",
            "127.5.6.7:3006",
        ] {
            let err = parse_loopback_bind(bad).expect_err(&format!("{bad:?} must be refused"));
            assert!(
                err.contains(BIND_VAR),
                "the refusal names the variable: {err}"
            );
        }
        // The port rung is the one that refuses the backend's port, and it says so: a message
        // that only said "not loopback" would send the operator looking in the wrong place.
        for backend_bind in ["127.0.0.1:3006", "[::1]:3006"] {
            let err = parse_loopback_bind(backend_bind).expect_err("the backend's port");
            assert!(
                err.contains(&backend_default_port().to_string())
                    && err.contains("BACKEND")
                    && !err.contains("is not a loopback address"),
                "{backend_bind} must be refused for naming the backend's port, not for its address: {err}"
            );
        }
        assert_eq!(
            backend_default_port(),
            3006,
            "the backend's default port moved; no_backend_setting_moved pins it too"
        );
    }

    /// The account-list heading, both branches (A9). The capped branch must never read as a
    /// count of every paid account, and must say the tally above it is partial too.
    #[test]
    fn paid_accounts_heading_says_when_the_cap_was_reached() {
        let (h, note) = paid_accounts_heading(7, false, PAID_ACCOUNT_ROWS);
        assert_eq!(h, "Every paid account (7)");
        assert!(note.contains("every paid account"), "{note}");
        let (h, note) = paid_accounts_heading(1000, true, PAID_ACCOUNT_ROWS);
        assert!(
            !h.contains("Every paid account") && h.contains("MORE") && h.contains("1000"),
            "the capped heading must not claim to be every account: {h}"
        );
        assert!(
            note.contains("CAPPED") && note.contains("tier tally above counts only these"),
            "the capped note must say the tally is partial too: {note}"
        );
        assert_eq!(PAID_ACCOUNT_ROWS, 1000, "the cap the note quotes");
    }

    /// The pricing comparison, every branch, with no database and no backend (A3). Agreement is
    /// the ONLY branch that reads as comparable: a backend that could not be read is unknown,
    /// never agreement.
    #[test]
    fn pricing_comparability_table() {
        use PricingComparability as P;
        let cases = [
            ("file", Some("file"), P::Same),
            ("defaults", Some("defaults"), P::Same),
            ("refused", Some("refused"), P::Same),
            // The real production shape: the console cannot read the file, the backend can.
            ("defaults", Some("file"), P::Different),
            ("file", Some("defaults"), P::Different),
            ("defaults", Some("refused"), P::Different),
            // Nothing to compare against.
            ("defaults", None, P::Unknown),
            ("file", Some("-"), P::Unknown),
            ("file", Some(""), P::Unknown),
        ];
        for (console, backend, want) in cases {
            let got = P::judge(console, backend);
            assert_eq!(got, want, "console={console} backend={backend:?}");
            let note = got.note(console, backend);
            assert_eq!(
                got.is_comparable(),
                want == P::Same,
                "only agreement is comparable: {console}/{backend:?}"
            );
            if want == P::Same {
                assert!(
                    !note.contains("NOT COMPARABLE") && note.contains(console),
                    "{console}/{backend:?}: {note}"
                );
            } else {
                assert!(
                    note.contains("NOT COMPARABLE") && note.contains(console),
                    "{console}/{backend:?}: {note}"
                );
            }
        }
        // The mismatch note names BOTH sides, so the operator knows which one to fix.
        let note = P::Different.note("defaults", Some("file"));
        assert!(
            note.contains("defaults") && note.contains("file") && note.contains("0640"),
            "the mismatch note names both sources and why it happens: {note}"
        );
    }

    /// The powerless verdict, every combination, with no database. The probe SQL that produces
    /// these booleans is driven against a real Postgres by
    /// `console_role_tests::the_console_refuses_to_serve_through_a_role_that_can_write`.
    #[test]
    fn role_power_refusal_table() {
        assert_eq!(
            RolePowers::default().refusal("covex_console"),
            None,
            "a role holding none of them is what the console promises"
        );
        let cases: [(RolePowers, &str); 4] = [
            (
                RolePowers {
                    accounts_write: true,
                    ..Default::default()
                },
                "app.accounts",
            ),
            (
                RolePowers {
                    payments_write: true,
                    ..Default::default()
                },
                "app.payments",
            ),
            (
                RolePowers {
                    events_write: true,
                    ..Default::default()
                },
                "app.events",
            ),
            (
                RolePowers {
                    token_read: true,
                    ..Default::default()
                },
                "app.auth_tokens.token",
            ),
        ];
        for (powers, named) in cases {
            let msg = powers
                .refusal("some_login_role")
                .unwrap_or_else(|| panic!("{powers:?} must be refused"));
            assert!(
                msg.contains(named) && msg.contains("some_login_role"),
                "{powers:?}: the refusal must name what was found and the role: {msg}"
            );
        }
        // All four at once names all four: an operator fixing this needs the whole list, not
        // the first item of it.
        let all = RolePowers {
            accounts_write: true,
            payments_write: true,
            events_write: true,
            token_read: true,
        };
        let msg = all.refusal("writer").expect("refused");
        for named in [
            "app.accounts",
            "app.payments",
            "app.events",
            "app.auth_tokens.token",
        ] {
            assert!(msg.contains(named), "{named} missing from: {msg}");
        }
        // The probe asks the SERVER, in the server's terms: the three money tables by verb and
        // the bearer credential by column. Pinned so a rewrite that dropped one is a red test.
        for fragment in [
            "has_table_privilege('app.accounts', 'INSERT,UPDATE,DELETE')",
            "has_table_privilege('app.payments', 'INSERT,UPDATE,DELETE')",
            "has_table_privilege('app.events', 'INSERT,UPDATE,DELETE')",
            "has_column_privilege('app.auth_tokens', 'token', 'SELECT')",
        ] {
            assert!(
                ROLE_POWER_PROBE_SQL.contains(fragment),
                "the probe no longer asks about {fragment}"
            );
        }
    }

    #[test]
    fn status_url_refusal_table() {
        for ok in [
            "http://127.0.0.1:3006/status",
            "http://[::1]:3006/status",
            "http://127.0.0.1/status",
            "http://127.0.0.1:3006",
        ] {
            assert!(check_loopback_http_url(ok).is_ok(), "{ok} must be accepted");
        }
        for bad in [
            "https://127.0.0.1:3006/status",
            "http://0.0.0.0:3006/status",
            "http://localhost:3006/status",
            "http://10.0.0.2:3006/status",
            "http://api.example/status",
            "",
            "127.0.0.1:3006",
            // An authority carrying userinfo (A5). The first of these was ACCEPTED until
            // 2026-09-07: the bracket parser read `::1` out of `[::1]@somewhere.example` and
            // called it loopback, while a client would connect to somewhere.example.
            "http://[::1]@somewhere.example/status",
            "http://[::1]@somewhere.example:3006/status",
            "http://127.0.0.1@somewhere.example/status",
            "http://user:pass@127.0.0.1/status",
            "http://user@[::1]:3006/status",
            "http://@127.0.0.1/status",
        ] {
            let err = check_loopback_http_url(bad).expect_err(&format!("{bad:?} must be refused"));
            assert!(
                err.contains(BACKEND_STATUS_URL_VAR),
                "the refusal names the variable: {err}"
            );
        }
        // The userinfo cases are refused for BEING userinfo, so the message sends the operator
        // to the right place instead of arguing about the address.
        for with_userinfo in [
            "http://[::1]@somewhere.example/status",
            "http://user:pass@127.0.0.1/status",
        ] {
            let err = check_loopback_http_url(with_userinfo).expect_err("userinfo");
            assert!(err.contains("userinfo"), "{with_userinfo}: {err}");
        }
        // A '@' AFTER the authority is part of the path and is nobody's business here.
        assert!(check_loopback_http_url("http://127.0.0.1:3006/status?x=a@b").is_ok());
    }

    /// The ladder, rung by rung, with a fake environment. Values never leak into messages.
    #[test]
    fn boot_refusal_ladder() {
        const SECRET: &str = "not-a-real-password-just-a-canary";
        let env = |pairs: &[(&str, &str)]| {
            let owned: Vec<(String, String)> = pairs
                .iter()
                .map(|(k, v)| (k.to_string(), v.to_string()))
                .collect();
            move |name: &str| {
                owned
                    .iter()
                    .find(|(k, _)| k == name)
                    .map(|(_, v)| v.clone())
            }
        };
        // A wide bind is refused first, before the database variables are even looked at.
        let msg = boot_refusal(env(&[
            (BIND_VAR, "0.0.0.0:3007"),
            (BACKEND_DATABASE_URL_VAR, SECRET),
        ]))
        .expect("refused");
        assert!(msg.contains(BIND_VAR) && msg.contains("0.0.0.0:3007"));
        assert!(
            !msg.contains(DATABASE_URL_VAR) && !msg.contains(SECRET),
            "stopped at the bind rung: {msg}"
        );
        // The writer URL present, even with a valid console URL, is refused and never echoed.
        let msg = boot_refusal(env(&[
            (BACKEND_DATABASE_URL_VAR, SECRET),
            (DATABASE_URL_VAR, "postgresql:///x"),
        ]))
        .expect("refused");
        assert!(
            msg.contains(BACKEND_DATABASE_URL_VAR) && !msg.contains(SECRET),
            "{msg}"
        );
        // A cleared writer URL is not a set one.
        let msg = boot_refusal(env(&[(BACKEND_DATABASE_URL_VAR, "  ")]))
            .expect("refused for the next reason");
        assert!(
            msg.contains(DATABASE_URL_VAR) && msg.contains("not set"),
            "{msg}"
        );
        // No console URL, or a blank one, is refused by name.
        let msg = boot_refusal(env(&[])).expect("refused");
        assert!(
            msg.contains(DATABASE_URL_VAR) && msg.contains("not set"),
            "{msg}"
        );
        let msg = boot_refusal(env(&[(DATABASE_URL_VAR, "")])).expect("refused");
        assert!(msg.contains("not set"), "{msg}");
        // A non-loopback status URL is refused after the database rungs.
        let msg = boot_refusal(env(&[
            (DATABASE_URL_VAR, "postgresql:///x"),
            (BACKEND_STATUS_URL_VAR, "http://0.0.0.0:3006/status"),
        ]))
        .expect("refused");
        assert!(msg.contains(BACKEND_STATUS_URL_VAR), "{msg}");
        // Everything in order boots.
        assert_eq!(
            boot_refusal(env(&[(DATABASE_URL_VAR, "postgresql:///x")])),
            None
        );
        assert_eq!(
            boot_refusal(env(&[
                (BIND_VAR, "[::1]:3007"),
                (DATABASE_URL_VAR, "postgresql:///x"),
                (BACKEND_STATUS_URL_VAR, "http://[::1]:3006/status")
            ])),
            None
        );
    }

    #[test]
    fn the_console_openapi_lists_exactly_the_route_table() {
        let doc = console_openapi();
        let paths: BTreeSet<String> = doc["paths"]
            .as_object()
            .expect("paths")
            .keys()
            .cloned()
            .collect();
        let table: BTreeSet<String> = ROUTE_TABLE.iter().map(|(r, _)| r.to_string()).collect();
        assert_eq!(paths, table);
        assert_eq!(
            doc["servers"][0]["url"],
            format!("http://{DEFAULT_CONSOLE_BIND}")
        );
    }

    /// The PUBLIC API's document lists no console route. `/openapi.json` is the one name both
    /// documents necessarily share (each describes itself); every panel, the stylesheet and the
    /// health route must be absent from the public one.
    #[tokio::test]
    async fn the_public_openapi_lists_no_console_route() {
        let public = crate::openapi_handler().await.0;
        let public_paths: BTreeSet<String> = public["paths"]
            .as_object()
            .expect("public paths")
            .keys()
            .cloned()
            .collect();
        assert!(
            public_paths.len() > 10,
            "the public document must be the real one, not an empty stub"
        );
        for (route, _) in ROUTE_TABLE {
            if route == "/openapi.json" || route == "/" {
                continue;
            }
            assert!(
                !public_paths.contains(route),
                "the public API document must not list the console route {route}"
            );
        }
        // And the console document lists none of the public API's routes.
        let console_paths: BTreeSet<String> = console_openapi()["paths"]
            .as_object()
            .expect("paths")
            .keys()
            .cloned()
            .collect();
        let shared: Vec<&String> = console_paths.intersection(&public_paths).collect();
        assert!(
            shared.iter().all(|p| *p == "/openapi.json" || *p == "/"),
            "the two documents may share only their own name: {shared:?}"
        );
    }

    /// Every route in the table is served by the router (no 404), a route outside it is not,
    /// and every response, the 404 included, carries the five headers.
    #[tokio::test]
    async fn every_response_carries_the_console_headers_and_the_table_matches_the_router() {
        let router = console_router(offline_state());
        let mut checked = 0;
        for (route, _) in ROUTE_TABLE
            .iter()
            .copied()
            .chain([("/definitely-not-a-route", "")])
        {
            let resp = fetch(&router, route).await;
            if route == "/definitely-not-a-route" {
                assert_eq!(resp.status(), StatusCode::NOT_FOUND);
            } else {
                assert_ne!(
                    resp.status(),
                    StatusCode::NOT_FOUND,
                    "{route} is in ROUTE_TABLE but the router does not serve it"
                );
            }
            let h = resp.headers();
            let text = |name: header::HeaderName| h.get(name).and_then(|v| v.to_str().ok());
            assert_eq!(
                text(header::CONTENT_SECURITY_POLICY),
                Some(CONTENT_SECURITY_POLICY),
                "{route}"
            );
            assert_eq!(
                text(header::X_CONTENT_TYPE_OPTIONS),
                Some("nosniff"),
                "{route}"
            );
            assert_eq!(
                text(header::REFERRER_POLICY),
                Some("no-referrer"),
                "{route}"
            );
            assert_eq!(text(header::X_FRAME_OPTIONS), Some("DENY"), "{route}");
            assert_eq!(text(header::CACHE_CONTROL), Some("no-store"), "{route}");
            checked += 1;
        }
        assert_eq!(checked, ROUTE_TABLE.len() + 1);
        assert!(CONTENT_SECURITY_POLICY.starts_with("default-src 'none'; style-src 'self'"));
    }

    /// The pages that need no database render, contain no script, and the index links every
    /// panel; a panel that needs the database answers 500 with the error escaped.
    #[tokio::test]
    async fn offline_pages_render_without_script() {
        let router = console_router(offline_state());
        let index = body_string(fetch(&router, "/").await).await;
        assert!(index.starts_with("<!doctype html>"));
        assert!(
            !index.to_ascii_lowercase().contains("<script"),
            "no script anywhere in a console page"
        );
        assert!(
            !index.contains(" style=\""),
            "no inline style attribute: style-src 'self' would block it"
        );
        for (route, _) in ROUTE_TABLE.iter().take(5).skip(1) {
            assert!(
                index.contains(&format!("href=\"{route}\"")),
                "the index links {route}"
            );
        }
        assert!(index.contains("test_role"));
        let resp = fetch(&router, "/subscriptions").await;
        assert_eq!(resp.status(), StatusCode::INTERNAL_SERVER_ERROR);
        let body = body_string(resp).await;
        assert!(body.contains("could not read the database as role <code>test_role</code>"));
        assert!(!body.to_ascii_lowercase().contains("<script"));
        let css = fetch(&router, "/style.css").await;
        assert_eq!(
            css.headers()
                .get(header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok()),
            Some("text/css; charset=utf-8")
        );
        let health = fetch(&router, "/healthz").await;
        assert_eq!(health.status(), StatusCode::SERVICE_UNAVAILABLE);
        let doc: Value =
            serde_json::from_str(&body_string(fetch(&router, "/openapi.json").await).await)
                .expect("json");
        assert_eq!(doc["openapi"], "3.0.3");
    }

    #[derive(Clone, Default)]
    struct Sink(Arc<Mutex<Vec<u8>>>);
    impl std::io::Write for Sink {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.0.lock().expect("sink").extend_from_slice(buf);
            Ok(buf.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    impl<'a> tracing_subscriber::fmt::MakeWriter<'a> for Sink {
        type Writer = Sink;
        fn make_writer(&'a self) -> Sink {
            self.clone()
        }
    }

    /// THE CONTENT TEST (owner decision 20): a request whose path and query both carry an
    /// address and a transaction id produces an access-log line carrying the route template and
    /// neither value. Watched red by logging the request path instead of the template (evidence
    /// archived with the phase report).
    // current_thread: a multi-thread runtime can poll the request on a worker
    // that never saw this subscriber, and the access lines then never arrive.
    #[tokio::test(flavor = "current_thread")]
    async fn the_access_log_carries_the_template_and_never_a_value() {
        const ADDRESS: &str = "kaspa:qpesnkr4hedyj4qedmkpjf8k9pamfywfa249a7ehz05ekhhvw8vfjazlu3q6m";
        const TXID: &str = "054daa4a12d780eaeabcb34266e3fe17cb711d7dbcd2d4e65425a8010b9142ea";
        let sink = Sink::default();
        let subscriber = tracing_subscriber::fmt()
            .with_max_level(tracing::Level::TRACE)
            .with_writer(sink.clone())
            .with_ansi(false)
            .finish();
        let _guard = tracing::subscriber::set_default(subscriber);

        let router = Router::new()
            .route("/t/:id", get(|| async { "ok" }))
            .layer(middleware::from_fn(access_log));
        let mut req = HttpRequest::builder()
            .uri(format!("/t/{ADDRESS}?tx={TXID}&address={ADDRESS}"))
            .body(Body::empty())
            .expect("request");
        req.extensions_mut()
            .insert(ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 51234))));
        let resp = router.clone().oneshot(req).await.expect("infallible");
        assert_eq!(resp.status(), StatusCode::OK);
        // A 404 too: the fallback has no template and must log none of the path.
        let mut miss = HttpRequest::builder()
            .uri(format!("/{ADDRESS}/{TXID}"))
            .body(Body::empty())
            .expect("request");
        miss.extensions_mut()
            .insert(ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 51235))));
        let resp = router.oneshot(miss).await.expect("infallible");
        assert_eq!(resp.status(), StatusCode::NOT_FOUND);

        let captured = String::from_utf8(sink.0.lock().expect("sink").clone()).expect("utf8");
        let lines: Vec<&str> = captured
            .lines()
            .filter(|l| l.contains("access method="))
            .collect();
        assert_eq!(lines.len(), 2, "two requests, two lines: {captured}");
        assert!(
            lines[0].contains("method=GET route=/t/:id status=200 duration_ms=")
                && lines[0].contains("peer_port=51234"),
            "{}",
            lines[0]
        );
        assert!(
            lines[1].contains("method=GET route=(no route) status=404")
                && lines[1].contains("peer_port=51235"),
            "{}",
            lines[1]
        );
        let hex64 = regex::Regex::new("[0-9a-f]{64}").expect("regex");
        for line in &lines {
            assert!(
                !line.contains("kaspa:"),
                "an address reached the access log: {line}"
            );
            assert!(
                !hex64.is_match(line),
                "a transaction id reached the access log: {line}"
            );
            assert!(
                !line.contains('?') && !line.contains("tx="),
                "a query reached the access log: {line}"
            );
        }
        assert!(
            captured.contains(ACCESS_LOG_TARGET),
            "the lines carry the access-log target"
        );
    }

    #[test]
    fn pure_derivations_over_the_validity_constant() {
        let now = 1_800_000_000;
        let day = SECS_PER_DAY;
        let acct = |address: &str, tier: &str, paid_at: i64| PaidAccount {
            address: address.into(),
            tier: tier.into(),
            paid_at,
            payment_tx_id: None,
        };
        let accounts = vec![
            acct("a", "PRO", now - 5 * day),
            acct("b", "MAX", now - 40 * day),
            acct("c", "BUILDER", now - 27 * day),
            acct("d", "PRO", now - 31 * day),
        ];
        assert_eq!(
            tally_by_tier(&accounts, now),
            vec![
                TierTally {
                    tier: "BUILDER".into(),
                    active: 1,
                    lapsed: 0
                },
                TierTally {
                    tier: "MAX".into(),
                    active: 0,
                    lapsed: 1
                },
                TierTally {
                    tier: "PRO".into(),
                    active: 1,
                    lapsed: 1
                },
            ]
        );
        assert_eq!(expiring_within(&accounts, now, 7), 1);
        assert_eq!(expiring_within(&accounts, now, 14), 1);
        assert_eq!(expiring_within(&accounts, now, 30), 2);
        let soonest: Vec<&str> = soonest_ending(&accounts, now)
            .iter()
            .map(|a| a.address.as_str())
            .collect();
        assert_eq!(soonest, vec!["c", "a"]);
        // The boundary: a window that ends exactly now is lapsed, not active (strict >).
        let edge = acct("e", "PRO", now - PAID_TIER_VALIDITY_SECS);
        assert!(!edge.is_active(now));
    }

    #[test]
    fn pending_reasons_are_the_verifier_classifier_verbatim() {
        let treasury = "kaspa:treasury";
        let row = |from: &str, amount_sompi: i64, confirmations: i64| PendingRow {
            from_address: from.into(),
            to_address: treasury.into(),
            amount_sompi,
            confirmations,
        };
        let big = 1_000_000_000_000;
        let rows = vec![
            row("", big, 10),
            row(treasury, big, 10),
            row("kaspa:payer", 1, 10),
            row("kaspa:payer", big, 2),
            row("kaspa:payer", big, 2),
            row("kaspa:payer", big, 10),
        ];
        let reasons = pending_reasons(&rows);
        assert_eq!(
            reasons,
            vec![
                ("not yet final".to_string(), 2),
                (
                    "accepted by the classifier, awaiting the next verifier tick".to_string(),
                    1
                ),
                ("below the smallest tier".to_string(), 1),
                ("the treasury crediting itself".to_string(), 1),
                ("unknown payer".to_string(), 1),
            ]
        );
        assert!(pending_reasons(&[]).is_empty());
    }

    #[test]
    fn access_line_shape_is_fixed() {
        let r = AccessRecord {
            method: "GET".into(),
            route: "/payments".into(),
            status: 200,
            duration_ms: 7,
            peer_port: Some(40000),
        };
        assert_eq!(
            format_access_line(&r),
            "access method=GET route=/payments status=200 duration_ms=7 peer_port=40000"
        );
        let r = AccessRecord {
            peer_port: None,
            ..r
        };
        assert!(format_access_line(&r).ends_with("peer_port=-"));
    }

    /// The panels over a REAL migrated database: seeded rows, derived values asserted through
    /// the rendered HTML, and a planted markup value in every displayed column escaped.
    #[sqlx::test(migrations = false)]
    async fn panels_render_seeded_rows_and_escape_every_value(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let conn_opts = conn_opts.options([("search_path", "app,public")]);
        let pool = pool_opts
            .max_connections(2)
            .connect_with(conn_opts)
            .await
            .expect("connect");
        sqlx::query("CREATE SCHEMA IF NOT EXISTS app")
            .execute(&pool)
            .await
            .expect("schema");
        crate::db::apply_test_migrations(&pool).await;
        let now = now_unix();
        let day = SECS_PER_DAY;
        let planted = "<b onmouseover=\"x\">planted</b>";
        for (address, tier, paid_at, tx, network) in [
            (
                format!("kaspa:active{planted}"),
                "PRO",
                Some(now - 5 * day),
                Some(format!("tx{planted}")),
                "mainnet",
            ),
            (
                "kaspa:lapsed".to_string(),
                "MAX",
                Some(now - 40 * day),
                None,
                "mainnet",
            ),
            (
                "kaspa:soon".to_string(),
                "BUILDER",
                Some(now - 27 * day),
                None,
                "mainnet",
            ),
            ("kaspa:free".to_string(), "FREE", None, None, "mainnet"),
            (
                "kaspatest:other".to_string(),
                "PRO",
                Some(now),
                None,
                "testnet-10",
            ),
        ] {
            sqlx::query("INSERT INTO app.accounts (address, tier, paid_at, payment_tx_id, network) VALUES ($1, $2, $3, $4, $5)")
                .bind(address).bind(tier).bind(paid_at).bind(tx).bind(network)
                .execute(&pool).await.expect("seed account");
        }
        let treasury = "kaspa:treasury";
        let big: i64 = 1_000_000_000_000;
        for (tx, from, amount, conf, status, ts) in [
            (
                format!("pay{planted}"),
                format!("payer{planted}"),
                big,
                10_i64,
                "confirmed",
                now - 100,
            ),
            (
                "pay-notfinal".to_string(),
                "kaspa:payer2".to_string(),
                big,
                2,
                "pending",
                now - 200,
            ),
            (
                "pay-self".to_string(),
                treasury.to_string(),
                big,
                10,
                "pending",
                now - 300,
            ),
            (
                "pay-unknown".to_string(),
                String::new(),
                big,
                10,
                "pending",
                now - 400,
            ),
            (
                "pay-testnet".to_string(),
                "kaspatest:x".to_string(),
                big,
                10,
                "pending",
                now - 500,
            ),
        ] {
            let network = if tx == "pay-testnet" {
                "testnet-10"
            } else {
                "mainnet"
            };
            sqlx::query("INSERT INTO app.payments (tx_id, from_address, to_address, amount_sompi, amount_kaspa, tier, confirmations, status, network, timestamp) VALUES ($1, $2, $3, $4, $5, 'MAX', $6, $7, $8, $9)")
                .bind(tx).bind(from).bind(treasury).bind(amount).bind(amount as f64 / 100_000_000.0).bind(conf).bind(status).bind(network).bind(ts)
                .execute(&pool).await.expect("seed payment");
        }
        sqlx::query("INSERT INTO app.events (event_type, covenant_id, network, amount_kaspa, detail, timestamp) VALUES ('tier_upgraded', 'c', 'mainnet', 1, 'x', $1)")
            .bind(now - 3600).execute(&pool).await.expect("seed event");

        // The query layer, asserted directly.
        let page = paid_accounts(&pool).await.expect("accounts");
        let accounts = page.accounts;
        assert!(
            !page.capped,
            "three rows is under the {PAID_ACCOUNT_ROWS} row cap"
        );
        assert_eq!(
            accounts.len(),
            3,
            "mainnet paid accounts only: the FREE row and the testnet row are excluded"
        );
        // A9: the cap is real and is SAID. Driven with a cap of two against the same three
        // rows, so the truncated branch is exercised without seeding a thousand accounts.
        let capped_page = paid_accounts_limited(&pool, 2).await.expect("capped read");
        assert!(capped_page.capped, "three rows against a cap of two");
        assert_eq!(
            capped_page.accounts.len(),
            2,
            "the extra row fetched to detect the cap is thrown away"
        );
        let (heading, note) = paid_accounts_heading(capped_page.accounts.len(), true, 2);
        assert!(
            !heading.contains("Every paid account") && note.contains("CAPPED"),
            "a capped read must not render as every paid account: {heading} / {note}"
        );
        assert_eq!(expiring_within(&accounts, now, 7), 1);
        assert_eq!(
            recent_payments(&pool).await.expect("payments").len(),
            4,
            "mainnet payments only"
        );
        let reasons = pending_reasons(&pending_payments(&pool).await.expect("pending"));
        assert_eq!(reasons.iter().map(|(_, n)| n).sum::<usize>(), 3);
        assert!(
            reasons.iter().any(|(r, n)| r == "not yet final" && *n == 1),
            "{reasons:?}"
        );
        assert!(
            reasons
                .iter()
                .any(|(r, n)| r == "the treasury crediting itself" && *n == 1),
            "{reasons:?}"
        );
        assert!(
            reasons.iter().any(|(r, n)| r == "unknown payer" && *n == 1),
            "{reasons:?}"
        );
        assert_eq!(upgrades_since(&pool, now - day).await.expect("upgrades"), 1);

        // The rendered panels.
        let state = ConsoleState::new(
            pool.clone(),
            "console_test_role".to_string(),
            "http://127.0.0.1:1/status".to_string(),
        );
        let router = console_router(state);
        let escaped = esc(planted);
        for route in ["/subscriptions", "/expiry", "/payments", "/pipeline"] {
            let resp = fetch(&router, route).await;
            assert_eq!(resp.status(), StatusCode::OK, "{route}");
            let html = body_string(resp).await;
            assert!(
                !html.contains(planted),
                "{route}: a planted value was rendered raw"
            );
            assert!(
                !html.to_ascii_lowercase().contains("<script"),
                "{route}: no script tag"
            );
            assert!(
                !html.contains("onmouseover=\"x\""),
                "{route}: an attribute was rendered raw (its name may appear as escaped text, its quotes may not)"
            );
            if route != "/pipeline" {
                assert!(
                    html.contains(&escaped),
                    "{route}: the planted value must appear escaped"
                );
            }
        }
        let subs = body_string(fetch(&router, "/subscriptions").await).await;
        assert!(
            subs.contains("<h2>By tier: 2 active, 1 lapsed</h2>"),
            "{subs}"
        );
        assert!(subs.contains("<td>MAX</td><td>0</td><td>1</td>"));
        let expiry = body_string(fetch(&router, "/expiry").await).await;
        assert!(
            expiry.contains("<td>within 7 days</td><td>1</td>")
                && expiry.contains("<td>within 30 days</td><td>2</td>"),
            "{expiry}"
        );
        let payments = body_string(fetch(&router, "/payments").await).await;
        assert!(
            payments.contains("<td>pay-notfinal</td>")
                && payments.contains("<td>pending</td>")
                && !payments.contains("pay-testnet")
        );
        let pipeline = body_string(fetch(&router, "/pipeline").await).await;
        assert!(
            pipeline.contains("<td>not yet final</td><td>1</td>"),
            "{pipeline}"
        );
        assert!(
            pipeline.contains("<td>pending</td><td>3</td>")
                && pipeline.contains("<td>confirmed</td><td>1</td>"),
            "{pipeline}"
        );
        assert!(
            pipeline.contains("unreachable over loopback"),
            "an unreachable backend is said, not hidden"
        );
        assert!(
            !pipeline.contains("kaspa:payer2"),
            "the pipeline panel shows counts, never a per-address row"
        );
        // This test's pool is the OWNING role, which really can write these tables, so 503 is
        // the true answer and a 200 here would mean the powerless probe is not looking (A2).
        // The green side, over a pool pinned to the generated console role, and the planted
        // GRANT that turns it red, are in
        // console_role_tests::the_console_refuses_to_serve_through_a_role_that_can_write.
        let health = fetch(&router, "/healthz").await;
        assert_eq!(health.status(), StatusCode::SERVICE_UNAVAILABLE);
        let health_body = body_string(health).await;
        assert!(
            health_body.contains("app.accounts") && health_body.contains("HOLDS a power"),
            "healthz says which power the connected role holds: {health_body}"
        );
    }
}
