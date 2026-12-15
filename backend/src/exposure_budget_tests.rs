//! The admin console exposure budget (docs/admin-console/exposure-budget.json) is generated
//! by a script that PARSES the migration SQL. This is the cross-check against the REAL schema:
//! apply the migrations to a fresh database and assert that (a) the set of relations in schema
//! `app` (tables, views, materialized views, partitioned and foreign tables alike) is exactly
//! the set of tables the budget lists, and (b) per table, the columns the budget lists are
//! exactly what Postgres reports, in declaration order, with the same type and nullability.
//!
//! Why it matters: a parser that silently skipped a column, or a migration shape the parser
//! does not model (a materialized view holding a copy of a credential column, say), would make
//! the budget SMALLER than the schema, and a field nobody classified is precisely the failure
//! the budget exists to prevent. The drift gate (scripts/check-exposure-budget-drift.sh) proves
//! the budget matches the generator; this test proves the generator matches the database.
//! Compiled only under `cargo test`; needs the DATABASE_URL the full local gate exports
//! (AGENTS.md rule 5). What it does NOT compare: column defaults and key kinds; the budget says so.

use std::collections::BTreeMap;

/// Embedded at compile time so the test grades the committed budget of THIS tree.
const BUDGET: &str = include_str!("../../docs/admin-console/exposure-budget.json");

/// (column name, information_schema data_type, nullable) in ordinal order.
type Columns = Vec<(String, String, bool)>;

#[sqlx::test(migrations = false)]
async fn exposure_budget_matches_the_migrated_schema(
    pool_opts: sqlx::postgres::PgPoolOptions,
    conn_opts: sqlx::postgres::PgConnectOptions,
) {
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

    // (a) The relation set. pg_class rather than information_schema.tables, because
    // information_schema does not list materialized views and the budget must never be
    // smaller than what a role could SELECT from. The migrator's own bookkeeping table lives
    // in `app` too (db::open_db explains why); it is not application data and the budget does
    // not list it.
    let relations: Vec<(String,)> = sqlx::query_as(
        "SELECT c.relname FROM pg_class c \
         JOIN pg_namespace n ON n.oid = c.relnamespace \
         WHERE n.nspname = 'app' AND c.relkind IN ('r', 'v', 'm', 'p', 'f') \
         AND c.relname <> '_sqlx_migrations' \
         ORDER BY c.relname",
    )
    .fetch_all(&pool)
    .await
    .expect("read pg_class");
    // Sorted in Rust, not by the database collation, so both sides order identically.
    let mut live_relations: Vec<String> = relations.into_iter().map(|(n,)| n).collect();
    live_relations.sort();
    assert!(
        !live_relations.is_empty(),
        "pg_class reported no relations in schema app, so this test graded nothing"
    );

    // (b) The columns, per table, in ordinal order.
    let rows: Vec<(String, String, String, String)> = sqlx::query_as(
        "SELECT table_name, column_name, data_type, is_nullable \
         FROM information_schema.columns \
         WHERE table_schema = 'app' AND table_name <> '_sqlx_migrations' \
         ORDER BY table_name, ordinal_position",
    )
    .fetch_all(&pool)
    .await
    .expect("read information_schema.columns");
    assert!(
        !rows.is_empty(),
        "information_schema reported no columns in schema app, so this test graded nothing"
    );
    let mut live: BTreeMap<String, Columns> = BTreeMap::new();
    for (table, column, data_type, is_nullable) in rows {
        live.entry(table)
            .or_default()
            .push((column, data_type, is_nullable == "YES"));
    }

    let budget: serde_json::Value = serde_json::from_str(BUDGET).expect("the budget parses");
    let tables = budget["tables"]
        .as_array()
        .expect("budget.tables is an array");
    assert!(!tables.is_empty(), "the budget lists no tables");
    let mut listed: BTreeMap<String, Columns> = BTreeMap::new();
    for t in tables {
        let name = t["name"].as_str().expect("table name").to_string();
        let cols = t["columns"].as_array().expect("table columns");
        let parsed: Columns = cols
            .iter()
            .map(|c| {
                (
                    c["name"].as_str().expect("column name").to_string(),
                    c["type"].as_str().expect("column type").to_string(),
                    c["nullable"].as_bool().expect("column nullable"),
                )
            })
            .collect();
        assert!(
            listed.insert(name.clone(), parsed).is_none(),
            "table {name} is listed twice in the budget"
        );
    }

    let listed_names: Vec<String> = listed.keys().cloned().collect();
    assert_eq!(
        listed_names, live_relations,
        "the budget's table set must equal every relation in schema app (tables, views, \
         materialized views, partitioned and foreign tables)"
    );
    for (name, live_cols) in &live {
        let listed_cols = &listed[name];
        assert_eq!(
            listed_cols, live_cols,
            "table {name}: the budget's columns (name, type, nullable), in declaration order, \
             must equal what Postgres reports"
        );
    }
}
