//! The admin console's read-only role, proven powerless against a REAL Postgres.
//!
//! deploy/pg-console-role.sql is generated from the exposure budget's phase 1 grant plan
//! (docs/admin-console/exposure-budget.json) by scripts/generate-console-grants.mjs. The drift
//! gate proves the SQL matches the budget; this suite proves the DATABASE matches the SQL: it
//! applies the generated file to a fresh, fully migrated database under a per-test role name and
//! then asks Postgres, as that role, to do every single thing the budget says it cannot.
//!
//! What is asserted, each individually and each as SQLSTATE 42501 (insufficient_privilege), so a
//! syntax error, a missing table or a connection fault can never pass as a refusal:
//!   - INSERT, UPDATE and DELETE on each of the three money tables (nine assertions);
//!   - every refusal the budget lists (every never-read column, the bearer credential, both dead
//!     tables, a scratch table created AFTER the grants, and the migrator's bookkeeping table plus
//!     a view created after the grants: the relations the budget does not list);
//!   - SELECT * on a table with a refused column.
//!
//! And, on the green side, every granted column list reads successfully, so the refusals above
//! cannot be a role that simply cannot reach the schema at all.
//!
//! Finally the catalog is read back: the role is NOLOGIN with no attribute above that, belongs to
//! no role and has no member, holds no default privilege, has no table-level ACL entry anywhere in
//! schema app, and its column-level ACL entries are exactly the budget's granted columns with
//! read as the only privilege letter. That last check is the budget compared with pg_attribute.
//!
//! Roles are cluster-global while #[sqlx::test] databases are per test, so every test creates its
//! own uniquely named role from the committed SQL (the role name is substituted whole-word) and
//! drops it in teardown. Compiled only under `cargo test`; needs the DATABASE_URL the full local
//! gate exports (AGENTS.md rule 5). Watched red for the phase 1 oracle by planting
//! `GRANT UPDATE ON app.accounts` into the committed file (evidence archived with the phase report).

use std::collections::BTreeSet;
use std::sync::atomic::{AtomicU32, Ordering};

/// Embedded at compile time so the suite grades the committed grants of THIS tree.
const GRANTS_SQL: &str = include_str!("../../deploy/pg-console-role.sql");
const BUDGET: &str = include_str!("../../docs/admin-console/exposure-budget.json");

/// The three tables the master prompt names for the phase 1 oracle, and the three writes.
const MONEY_TABLES: [&str; 3] = ["accounts", "payments", "events"];

/// The one SQLSTATE that means "you may not": every refusal below must be exactly this.
const INSUFFICIENT_PRIVILEGE: &str = "42501";

static COUNTER: AtomicU32 = AtomicU32::new(0);

/// The role the committed file names in its header.
fn committed_role() -> String {
    GRANTS_SQL
        .lines()
        .map(|l| l.trim_end_matches('\r'))
        .find_map(|l| l.strip_prefix("-- nologin: "))
        .map(|r| r.trim().to_string())
        .expect("deploy/pg-console-role.sql names its role in a '-- nologin:' header line")
}

/// A role name no other test (or leftover) can share: the committed name, the pid, a counter
/// and the clock. Plain identifier, under Postgres's 63-character limit.
fn unique_role() -> String {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.subsec_nanos())
        .unwrap_or(0);
    let name = format!(
        "{}_t{:x}_{}_{:x}",
        committed_role(),
        std::process::id(),
        COUNTER.fetch_add(1, Ordering::SeqCst),
        nanos
    );
    assert!(name.len() <= 63, "role name too long for Postgres: {name}");
    name
}

/// Replace the committed role name with the per-test name, whole word only, so a longer
/// identifier that merely starts with the role name is left alone.
fn rename_role(sql: &str, from: &str, to: &str) -> String {
    let boundary = |c: Option<char>| c.is_none_or(|c| !(c.is_ascii_alphanumeric() || c == '_'));
    let mut out = String::with_capacity(sql.len() + 64);
    let mut rest = sql;
    while let Some(i) = rest.find(from) {
        out.push_str(&rest[..i]);
        let before = rest[..i].chars().next_back();
        let after = rest[i + from.len()..].chars().next();
        if boundary(before) && boundary(after) {
            out.push_str(to);
        } else {
            out.push_str(from);
        }
        rest = &rest[i + from.len()..];
    }
    out.push_str(rest);
    out
}

fn budget() -> serde_json::Value {
    serde_json::from_str(BUDGET).expect("the exposure budget parses")
}

/// (table, [columns]) for every table the budget grants, in the budget's order.
fn granted() -> Vec<(String, Vec<String>)> {
    let b = budget();
    let grants = b["phase_1_grant_plan"]["select_grants"]
        .as_object()
        .expect("select_grants is an object");
    let out: Vec<(String, Vec<String>)> = grants
        .iter()
        .map(|(t, cols)| {
            (
                t.clone(),
                cols.as_array()
                    .expect("column list")
                    .iter()
                    .map(|c| c.as_str().expect("column name").to_string())
                    .collect(),
            )
        })
        .collect();
    assert!(
        !out.is_empty(),
        "the budget grants nothing, so this suite would grade nothing"
    );
    out
}

/// (table, column, reason) for every refusal the budget lists; table/column may be None.
fn refusals() -> Vec<(Option<String>, Option<String>, String)> {
    let b = budget();
    let out: Vec<_> = b["phase_1_grant_plan"]["refusals_to_assert"]
        .as_array()
        .expect("refusals_to_assert is an array")
        .iter()
        .map(|r| {
            (
                r["table"].as_str().map(str::to_string),
                r["column"].as_str().map(str::to_string),
                r["reason"].as_str().expect("reason").to_string(),
            )
        })
        .collect();
    assert!(
        !out.is_empty(),
        "the budget lists no refusals, so this suite would grade nothing"
    );
    out
}

fn sqlstate(err: &sqlx::Error) -> Option<String> {
    err.as_database_error()
        .and_then(|d| d.code().map(|c| c.to_string()))
}

/// A migrated database plus one uniquely named console role built from the committed SQL.
struct RoleFixture {
    pool: sqlx::PgPool,
    role: String,
}

impl RoleFixture {
    async fn new(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) -> Self {
        let conn_opts = conn_opts.options([("search_path", "app,public")]);
        // Two connections: one for the superuser side, one that takes SET ROLE. Every
        // #[sqlx::test] case gets its own database and cargo runs them in parallel, so a
        // bigger pool per case multiplies into the server's connection limit.
        let pool = pool_opts
            .max_connections(2)
            .connect_with(conn_opts)
            .await
            .expect("connect test pool");
        sqlx::query("CREATE SCHEMA IF NOT EXISTS app")
            .execute(&pool)
            .await
            .expect("create schema app");
        crate::db::apply_test_migrations(&pool).await;
        let role = unique_role();
        let sql = rename_role(GRANTS_SQL, &committed_role(), &role);
        assert!(
            sql.contains(&format!("CREATE ROLE {role} NOLOGIN;")),
            "the renamed SQL must create the per-test role"
        );
        assert!(
            !sql.contains(&format!("TO {};", committed_role())),
            "every grant must have been renamed to the per-test role"
        );
        sqlx::raw_sql(&sql)
            .execute(&pool)
            .await
            .expect("apply the generated console grants to a fresh database");
        Self { pool, role }
    }

    /// Run one statement AS the console role on one connection, then reset the connection's
    /// role before it goes back to the pool. Returns the statement's own result.
    async fn as_role(&self, sql: &str) -> Result<(), sqlx::Error> {
        let mut conn = self.pool.acquire().await?;
        sqlx::query(&format!("SET ROLE {}", self.role))
            .execute(&mut *conn)
            .await?;
        let result = sqlx::query(sql).execute(&mut *conn).await.map(|_| ());
        sqlx::query("RESET ROLE").execute(&mut *conn).await?;
        result
    }

    /// The statement must fail with insufficient_privilege and nothing else.
    async fn refused(&self, sql: &str, what: &str) {
        match self.as_role(sql).await {
            Ok(()) => panic!("{what}: SUCCEEDED as the console role; it must be refused with SQLSTATE {INSUFFICIENT_PRIVILEGE}. statement: {sql}"),
            Err(e) => {
                let code = sqlstate(&e);
                assert_eq!(
                    code.as_deref(),
                    Some(INSUFFICIENT_PRIVILEGE),
                    "{what}: refused for the WRONG reason (SQLSTATE {code:?}, not {INSUFFICIENT_PRIVILEGE}); a refusal that is not a privilege refusal proves nothing. error: {e}. statement: {sql}"
                );
            }
        }
    }

    /// The statement must succeed as the console role.
    async fn allowed(&self, sql: &str, what: &str) {
        if let Err(e) = self.as_role(sql).await {
            panic!("{what}: FAILED as the console role but the budget grants it: {e}. statement: {sql}");
        }
    }

    async fn teardown(self) {
        sqlx::query(&format!("DROP OWNED BY {}", self.role))
            .execute(&self.pool)
            .await
            .expect("drop what the per-test role owns (its grants)");
        sqlx::query(&format!("DROP ROLE {}", self.role))
            .execute(&self.pool)
            .await
            .expect("drop the per-test role");
    }
}

/// The phase 1 oracle as the master prompt states it: INSERT, UPDATE and DELETE against
/// accounts, payments and events each FAIL, asserted individually, with the Postgres error code.
#[sqlx::test(migrations = false)]
async fn the_console_role_cannot_write_the_money_tables(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    let fx = RoleFixture::new(pool_opts, conn_opts).await;
    // The money tables must be tables the role can READ, or a write refusal here would only
    // prove the role cannot reach them at all.
    let granted_tables: BTreeSet<String> = granted().into_iter().map(|(t, _)| t).collect();
    for t in MONEY_TABLES {
        assert!(
            granted_tables.contains(t),
            "{t} must be a table the budget grants SELECT on"
        );
    }
    let writes: [(&str, [&str; 3]); 3] = [
        (
            "accounts",
            [
                "INSERT INTO app.accounts (address, network) VALUES ('kaspa:planted_by_the_suite', 'mainnet')",
                "UPDATE app.accounts SET tier = 'MAX' WHERE address = 'kaspa:planted_by_the_suite'",
                "DELETE FROM app.accounts WHERE address = 'kaspa:planted_by_the_suite'",
            ],
        ),
        (
            "payments",
            [
                "INSERT INTO app.payments (tx_id, from_address, to_address, amount_sompi, tier) VALUES ('planted', 'kaspa:a', 'kaspa:b', 1, 'MAX')",
                "UPDATE app.payments SET status = 'confirmed' WHERE tx_id = 'planted'",
                "DELETE FROM app.payments WHERE tx_id = 'planted'",
            ],
        ),
        (
            "events",
            [
                "INSERT INTO app.events (event_type) VALUES ('planted_by_the_suite')",
                "UPDATE app.events SET detail = 'planted' WHERE event_type = 'planted_by_the_suite'",
                "DELETE FROM app.events WHERE event_type = 'planted_by_the_suite'",
            ],
        ),
    ];
    let mut asserted = 0;
    for (table, statements) in writes {
        for (verb, sql) in ["INSERT", "UPDATE", "DELETE"].iter().zip(statements) {
            fx.refused(sql, &format!("{verb} on {table}")).await;
            asserted += 1;
        }
    }
    assert_eq!(asserted, 9, "nine write refusals must have been asserted");
    // The same rows the role could not touch are reachable to the superuser side, so the
    // statements themselves are well formed: a refusal for a typo would have been 42601.
    sqlx::query("INSERT INTO app.events (event_type) VALUES ('planted_by_the_suite')")
        .execute(&fx.pool)
        .await
        .expect("the superuser side can write, so the statement shape is valid");
    fx.teardown().await;
}

/// Every refusal the budget lists, each as SQLSTATE 42501: never-read columns, the bearer
/// credential, both dead tables, a scratch table created after the grants, and the relations the
/// budget does not list (the migrator's bookkeeping table, a view created after the grants).
#[sqlx::test(migrations = false)]
async fn the_console_role_is_refused_every_listed_refusal(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    let fx = RoleFixture::new(pool_opts, conn_opts).await;
    let listed = refusals();
    // Created AFTER the grants ran, as the superuser: the budget says no default privilege may
    // make either readable.
    sqlx::query("CREATE TABLE app.console_scratch_after_grants (id bigint PRIMARY KEY, note text)")
        .execute(&fx.pool)
        .await
        .expect("create the scratch table");
    sqlx::query("CREATE VIEW app.console_scratch_view AS SELECT address, tier FROM app.accounts")
        .execute(&fx.pool)
        .await
        .expect("create the scratch view");
    let mut asserted = 0;
    for (table, column, reason) in &listed {
        match (table, column) {
            (Some(t), Some(c)) => {
                fx.refused(
                    &format!("SELECT {c} FROM app.{t} LIMIT 1"),
                    &format!("SELECT {t}.{c} ({reason})"),
                )
                .await;
            }
            (Some(t), None) => {
                fx.refused(
                    &format!("SELECT * FROM app.{t} LIMIT 1"),
                    &format!("SELECT * FROM {t} ({reason})"),
                )
                .await;
            }
            (None, _) if reason.contains("scratch table") => {
                fx.refused(
                    "SELECT * FROM app.console_scratch_after_grants LIMIT 1",
                    "SELECT on a table created after the grants",
                )
                .await;
            }
            (None, _) => {
                assert!(
                    reason.contains("does not list"),
                    "unrecognised table-less refusal in the budget: {reason}"
                );
                fx.refused(
                    "SELECT * FROM app._sqlx_migrations LIMIT 1",
                    "SELECT on the migrator bookkeeping table",
                )
                .await;
                fx.refused(
                    "SELECT * FROM app.console_scratch_view LIMIT 1",
                    "SELECT on a view created after the grants",
                )
                .await;
            }
        }
        asserted += 1;
    }
    assert_eq!(
        asserted,
        listed.len(),
        "every refusal the budget lists must have been asserted"
    );
    assert!(
        asserted >= 20,
        "the budget lists only {asserted} refusals; the phase 1 plan had 22, so the budget has shrunk"
    );
    // A column-level grant also means SELECT * fails wherever a column is refused: the bearer
    // credential lives on a table the role can otherwise read.
    let cred_table = listed
        .iter()
        .find(|(_, _, reason)| reason.contains("bearer credential"))
        .and_then(|(t, _, _)| t.clone())
        .expect("the budget marks a bearer credential");
    fx.refused(
        &format!("SELECT * FROM app.{cred_table} LIMIT 1"),
        "SELECT * on the table holding the bearer credential",
    )
    .await;
    fx.teardown().await;
}

/// The green half: every granted column list reads, so the refusals above are refusals of
/// specific privileges, not a role that cannot see the schema.
#[sqlx::test(migrations = false)]
async fn the_console_role_reads_every_granted_column_list(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    let fx = RoleFixture::new(pool_opts, conn_opts).await;
    let grants = granted();
    for (table, cols) in &grants {
        fx.allowed(
            &format!("SELECT {} FROM app.{table} LIMIT 1", cols.join(", ")),
            &format!("granted column list of {table}"),
        )
        .await;
    }
    assert!(
        grants.len() >= 10,
        "only {} tables granted; the phase 1 plan had 11",
        grants.len()
    );
    fx.teardown().await;
}

/// THE CONSOLE PROVES ITS OWN ROLE IS POWERLESS, and refuses to serve when it is not.
///
/// Everything else in this file proves that the role the committed SQL BUILDS is powerless. It
/// says nothing about the role a running console actually CONNECTED as, and until the hostile
/// critic of 2026-09-07 (A2) nothing did: the process read `current_user`, printed it, and
/// served four panels. A login role created `IN ROLE` a writer group, or the writer connection
/// string pasted into `COVEX_CONSOLE_DATABASE_URL`, both walk past a name.
///
/// This drives the REAL handler over a pool pinned to the per-test role (`-c role=` in the
/// startup packet, so every connection in it runs as that role, exactly as production's console
/// pool runs as `covex_console`), green and red, with the critic's own planted grant:
///
///   1. as generated: `/healthz` is 200 and says the role holds no write and cannot read the
///      bearer credential;
///   2. with `GRANT UPDATE ON app.accounts` planted: 503, naming the table. This is the case
///      that was invisible before;
///   3. with the grant revoked: 200 again, so it is the grant that moves the verdict and not
///      the order of the calls.
#[sqlx::test(migrations = false)]
async fn the_console_refuses_to_serve_through_a_role_that_can_write(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    use axum::body::Body;
    use axum::http::{Request, StatusCode};
    use tower::ServiceExt;

    let fx = RoleFixture::new(pool_opts.clone(), conn_opts.clone()).await;
    let role_pool = pool_opts
        .max_connections(2)
        .connect_with(conn_opts.options([("search_path", "app,public"), ("role", &fx.role)]))
        .await
        .expect("connect a pool pinned to the per-test console role");

    // The pool really is the role, not the owner: otherwise every assertion below would be
    // about the wrong identity and all three would pass for the wrong reason.
    let who = crate::console::current_role(&role_pool)
        .await
        .expect("read current_user through the pinned pool");
    assert_eq!(
        who, fx.role,
        "the pinned pool must run as the per-test role"
    );

    let router = crate::console::console_router(crate::console::ConsoleState::new(
        role_pool.clone(),
        fx.role.clone(),
        "http://127.0.0.1:1/status".to_string(),
    ));
    let healthz = |router: axum::Router| async move {
        let resp = router
            .oneshot(
                Request::builder()
                    .uri("/healthz")
                    .body(Body::empty())
                    .expect("request"),
            )
            .await
            .expect("infallible");
        let status = resp.status();
        let body = axum::body::to_bytes(resp.into_body(), 1 << 20)
            .await
            .expect("body");
        (status, String::from_utf8(body.to_vec()).expect("utf8"))
    };

    // 1. green
    let powers = crate::console::role_powers(&role_pool)
        .await
        .expect("the probe runs as the console role");
    assert_eq!(
        powers.refusal(&fx.role),
        None,
        "the generated role must hold none of the powers the probe asks about: {powers:?}"
    );
    let (status, body) = healthz(router.clone()).await;
    assert_eq!(status, StatusCode::OK, "healthz as generated: {body}");
    assert!(
        body.contains("write=none") && body.contains(&fx.role),
        "healthz names the role and says it cannot write: {body}"
    );

    // 2. the planted grant, made by the OWNER side, exactly as a mis-provisioned box would have
    // it. Nothing about the console changes; only the database's answer does.
    sqlx::query(&format!("GRANT UPDATE ON app.accounts TO {}", fx.role))
        .execute(&fx.pool)
        .await
        .expect("plant GRANT UPDATE ON app.accounts");
    let powers = crate::console::role_powers(&role_pool)
        .await
        .expect("the probe still runs");
    let refusal = powers
        .refusal(&fx.role)
        .expect("a role holding UPDATE on app.accounts must be refused");
    assert!(
        refusal.contains("app.accounts") && refusal.contains(&fx.role),
        "the refusal names the table and the role: {refusal}"
    );
    let (status, body) = healthz(router.clone()).await;
    assert_eq!(
        status,
        StatusCode::SERVICE_UNAVAILABLE,
        "healthz with a planted write grant must be 503, not 200: {body}"
    );
    assert!(
        body.contains("app.accounts"),
        "the 503 says what was found: {body}"
    );

    // 3. revoked: green again.
    sqlx::query(&format!("REVOKE UPDATE ON app.accounts FROM {}", fx.role))
        .execute(&fx.pool)
        .await
        .expect("revoke the planted grant");
    let (status, body) = healthz(router).await;
    assert_eq!(
        status,
        StatusCode::OK,
        "healthz after the revoke must be green again: {body}"
    );

    role_pool.close().await;
    fx.teardown().await;
}

/// The catalog agrees with the budget: no membership either way, no default privilege, no
/// attribute above NOLOGIN, no table-level ACL entry in schema app, and the column ACL entries
/// are exactly the granted columns with read as the only letter.
#[sqlx::test(migrations = false)]
async fn the_console_role_holds_exactly_the_budget_and_nothing_else(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
    let fx = RoleFixture::new(pool_opts, conn_opts).await;
    let role = fx.role.clone();

    let attrs: (bool, bool, bool, bool, bool, bool) = sqlx::query_as(
        "SELECT rolcanlogin, rolsuper, rolcreaterole, rolcreatedb, rolreplication, rolbypassrls \
         FROM pg_roles WHERE rolname = $1",
    )
    .bind(&role)
    .fetch_one(&fx.pool)
    .await
    .expect("the role exists");
    assert_eq!(
        attrs,
        (false, false, false, false, false, false),
        "the role must be NOLOGIN with no attribute above that (canlogin, super, createrole, createdb, replication, bypassrls)"
    );

    let (members_of,): (i64,) = sqlx::query_as(
        "SELECT count(*) FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.member WHERE r.rolname = $1",
    )
    .bind(&role)
    .fetch_one(&fx.pool)
    .await
    .expect("read pg_auth_members");
    assert_eq!(
        members_of, 0,
        "the console role must be a member of no role (pg_auth_members)"
    );
    let (has_members,): (i64,) = sqlx::query_as(
        "SELECT count(*) FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.roleid WHERE r.rolname = $1",
    )
    .bind(&role)
    .fetch_one(&fx.pool)
    .await
    .expect("read pg_auth_members");
    assert_eq!(
        has_members, 0,
        "nothing in the generated SQL may grant the console role to anyone"
    );

    let (defaults,): (i64,) = sqlx::query_as(
        "SELECT count(*) FROM pg_default_acl WHERE defaclacl::text LIKE '%' || $1 || '=%'",
    )
    .bind(&role)
    .fetch_one(&fx.pool)
    .await
    .expect("read pg_default_acl");
    assert_eq!(
        defaults, 0,
        "no default privilege may name the console role"
    );

    let (table_acls,): (i64,) = sqlx::query_as(
        "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace \
         WHERE n.nspname = 'app' AND c.relacl::text LIKE '%' || $1 || '=%'",
    )
    .bind(&role)
    .fetch_one(&fx.pool)
    .await
    .expect("read relacl");
    assert_eq!(table_acls, 0, "no table-level ACL entry in schema app may name the console role: every grant is column-level");

    let acl_rows: Vec<(String, String, String)> = sqlx::query_as(
        "SELECT c.relname, a.attname, a.attacl::text FROM pg_attribute a \
         JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace \
         WHERE n.nspname = 'app' AND a.attnum > 0 AND NOT a.attisdropped AND a.attacl IS NOT NULL \
         ORDER BY c.relname, a.attnum",
    )
    .fetch_all(&fx.pool)
    .await
    .expect("read attacl");
    let mut in_catalog: BTreeSet<(String, String)> = BTreeSet::new();
    for (table, column, acl) in acl_rows {
        // An aclitem list renders as {grantee=letters/grantor,...}; find this role's entry.
        for item in acl.trim_matches(|c| c == '{' || c == '}').split(',') {
            let Some(rest) = item.strip_prefix(&format!("{role}=")) else {
                continue;
            };
            let letters = rest.split('/').next().unwrap_or("");
            assert_eq!(
                letters, "r",
                "{table}.{column}: the console role's column privilege must be read only, found '{letters}'"
            );
            in_catalog.insert((table.clone(), column.clone()));
        }
    }
    let in_budget: BTreeSet<(String, String)> = granted()
        .into_iter()
        .flat_map(|(t, cols)| cols.into_iter().map(move |c| (t.clone(), c)))
        .collect();
    assert!(!in_budget.is_empty());
    assert_eq!(
        in_catalog, in_budget,
        "the column ACL entries naming the console role must be exactly the budget's granted columns"
    );
    fx.teardown().await;
}

#[cfg(test)]
mod pure {
    use super::*;

    #[test]
    fn rename_role_is_whole_word_only() {
        let sql = "CREATE ROLE covex_console NOLOGIN; GRANT x TO covex_console; -- covex_console_login stays";
        let out = rename_role(sql, "covex_console", "covex_console_t1");
        assert_eq!(
            out,
            "CREATE ROLE covex_console_t1 NOLOGIN; GRANT x TO covex_console_t1; -- covex_console_login stays"
        );
    }

    #[test]
    fn the_committed_sql_names_a_role_and_grants_only_column_selects() {
        let role = committed_role();
        assert!(!role.is_empty());
        let mut grants = 0;
        for line in GRANTS_SQL.lines().map(|l| l.trim_end_matches('\r')) {
            if line.starts_with("--") || line.trim().is_empty() {
                continue;
            }
            if line.starts_with("GRANT ") {
                grants += 1;
                let usage = line == format!("GRANT USAGE ON SCHEMA app TO {role};");
                let select = line.starts_with("GRANT SELECT (")
                    && line.contains(") ON app.")
                    && line.ends_with(&format!(" TO {role};"));
                assert!(
                    usage || select,
                    "a GRANT line outside the two allowed shapes: {line}"
                );
                assert!(
                    !line.contains("ALL TABLES"),
                    "ON ALL TABLES in the committed grants: {line}"
                );
            }
            assert!(
                !line.contains("ALTER DEFAULT PRIVILEGES"),
                "default privileges in the committed grants"
            );
            for word in [
                "INSERT",
                "UPDATE",
                "DELETE",
                "TRUNCATE",
                "SUPERUSER",
                "CREATEDB",
                "CREATEROLE",
            ] {
                assert!(
                    !line.contains(word),
                    "'{word}' in the committed grants: {line}"
                );
            }
        }
        assert!(
            grants >= 11,
            "only {grants} GRANT lines; the plan grants 11 tables plus the schema"
        );
    }
}
