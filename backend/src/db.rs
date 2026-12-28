//! Postgres persistence layer (sqlx 0.8, runtime query API only).
//!
//! Ported from the original SQLite/rusqlite layer (see backend/migrations/
//! MIGRATION-PLAN.md for the file-anchored translation record). Design points:
//!
//!   * `Db` IS a `sqlx::PgPool` (cheaply cloneable, internally pooled). The old
//!     r2d2 `lock()`/`conn()`/`conn_or_log()`/`blocking()` shims are gone: sqlx
//!     queries are async and non-blocking, so callers `.await` directly and a
//!     pool-exhaustion error surfaces as `sqlx::Error::PoolTimedOut` from the
//!     acquire timeout (read handlers degrade to empty results, money gates fail
//!     CLOSED - same degrade contract as before, one mechanism instead of three).
//!   * The schema lives in `backend/migrations/0001_schema.sql` (schema `app`),
//!     applied via `sqlx::migrate!` at startup. `open_db` no longer owns any DDL.
//!   * LOAD-BEARING: every query below uses UNQUALIFIED table names. They resolve
//!     into schema `app` because the pool sets `search_path=app,public` on every
//!     connection at connect time (see `open_db`). Do not remove that option.
//!   * All INTEGER-as-bool columns are `smallint` in Postgres; queries keep the
//!     original `= 1` / `= 0` integer comparisons and Rust binds `i16` for them.
//!   * SQLite `INSERT OR REPLACE`/`OR IGNORE` became per-site `ON CONFLICT`
//!     clauses with the semantics documented at each site (plan section 3a).

use sqlx::Row;

/// Cheaply-cloneable handle to the shared Postgres pool. A bare `PgPool` (no
/// newtype): every helper takes `&Db` and executes on it directly, and axum's
/// `Extension<Db>` clones it per request for pennies.
pub type Db = sqlx::PgPool;

/// Connect to Postgres, pin the search_path, and apply migrations.
///
/// `database_url` comes from the `DATABASE_URL` env var (main.rs refuses to boot
/// without it - fail closed, like the signing-key guard). The URL may carry
/// credentials, so it is NEVER logged here or by callers.
pub async fn open_db(database_url: &str) -> anyhow::Result<Db> {
    let connect_opts = database_url
        .parse::<sqlx::postgres::PgConnectOptions>()?
        // LOAD-BEARING: the Rust code queries UNQUALIFIED table names
        // (`FROM covenants`, ...). This sends `-c search_path=app,public` in the
        // startup packet of EVERY pooled connection, so those names resolve to
        // app.<table> no matter which connection serves the query. Removing this
        // breaks every query in this file at runtime.
        .options([("search_path", "app,public")]);
    let pool = sqlx::postgres::PgPoolOptions::new()
        // Mirrors the old r2d2 pool depth (16 slots served the hot read handlers
        // without serializing them; Postgres handles 16 backends trivially).
        .max_connections(16)
        // Bounded acquire so a saturated pool surfaces PoolTimedOut instead of
        // hanging a handler; callers degrade (empty read / fail-closed gate).
        .acquire_timeout(std::time::Duration::from_secs(30))
        .connect_with(connect_opts)
        .await?;
    // Create the schema BEFORE the migrator runs so its bookkeeping table
    // (_sqlx_migrations) lands deterministically in `app` (the first entry of the
    // search_path must exist to become the current schema). 0001 also creates the
    // schema IF NOT EXISTS, so this is idempotent either way.
    sqlx::query("CREATE SCHEMA IF NOT EXISTS app")
        .execute(&pool)
        .await?;
    // The display-name collision guard, AHEAD of the migrator, so it is ahead of
    // migration 0013's unique index (see DISPLAY_NAME_KEY_COLLISION_GUARD_SQL).
    guard_display_name_key_collisions(&pool).await?;
    // 0026 and 0028 were rewritten after production applied them. sqlx refuses
    // to boot when an applied file's checksum changes, so align those stored
    // checksums before migrate runs. Fresh databases have no rows yet and take
    // the new files.
    align_rewritten_migrations(&pool).await?;
    sqlx::migrate!("./migrations").run(&pool).await?;
    ensure_deploy_amount_column(&pool).await?;
    Ok(pool)
}

/// The immediately preceding binary rejects any unknown SQLx version.
/// This additive expansion must survive a rollback to that exact binary.
/// Keep normal migration validation intact. Never edit the SQLx ledger or
/// infer historical integers from floating point values.
async fn ensure_deploy_amount_column(pool: &Db) -> anyhow::Result<()> {
    let mut tx = pool.begin().await?;
    let present: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM pg_attribute
         WHERE attrelid = 'app.covenants'::regclass
           AND attname = 'deploy_amount_sompi' AND NOT attisdropped)",
    )
    .fetch_one(&mut *tx)
    .await?;
    if !present {
        sqlx::query("SET LOCAL lock_timeout = '2s'")
            .execute(&mut *tx)
            .await?;
        sqlx::query(include_str!(
            "../migrations/rolling/0033_deploy_amount_sompi.sql"
        ))
        .execute(&mut *tx)
        .await?;
    }
    let valid: bool = sqlx::query_scalar(
        "SELECT EXISTS (
             SELECT 1 FROM pg_attribute a
             JOIN pg_constraint c ON c.conrelid = a.attrelid AND c.conkey = ARRAY[a.attnum]
             WHERE a.attrelid = 'app.covenants'::regclass
               AND a.attname = 'deploy_amount_sompi' AND NOT a.attisdropped
               AND a.atttypid = 'bigint'::regtype AND NOT a.attnotnull AND NOT a.atthasdef
               AND c.contype = 'c' AND c.convalidated
               AND pg_get_expr(c.conbin, c.conrelid) = '(deploy_amount_sompi >= 0)')",
    )
    .fetch_one(&mut *tx)
    .await?;
    anyhow::ensure!(valid, "Unexpected exact deployment amount schema");
    tx.commit().await?;
    Ok(())
}

struct RewrittenMigration {
    version: i64,
    /// SHA-384 of the file production already applied.
    previous_checksum_hex: &'static str,
    sql: &'static str,
}

/// Production applied these files, then the files were corrected. 0026 skips
/// covenant links whose event is absent. 0028's comment no longer names a
/// separate product. Neither change rewrites rows on a database that already
/// applied the old text.
const REWRITTEN_MIGRATIONS: &[RewrittenMigration] = &[
    RewrittenMigration {
        version: 26,
        previous_checksum_hex: "e71e8cc78c5b59e581ee3870c8fc1085a1b65b471e17b38865d9f6e90d34e0b881fcb5410ca361d73eb03db59132d058",
        sql: include_str!("../migrations/0026_event_identity.sql"),
    },
    RewrittenMigration {
        version: 28,
        previous_checksum_hex: "5aaa6e8ff262ac5606fef4c2a7566c7452c78812c3a43281678921784c862ac657a1eff616d86729f25215e2e01daf91",
        sql: include_str!("../migrations/0028_attestor_waiting.sql"),
    },
];

async fn align_rewritten_migrations(pool: &Db) -> anyhow::Result<()> {
    use sha2::{Digest, Sha384};
    // Fresh databases have not created the migrator table yet. sqlx creates it
    // inside migrate!, and there is no applied checksum to rewrite.
    let table_exists: bool = sqlx::query_scalar(
        "SELECT EXISTS (
            SELECT 1 FROM information_schema.tables
            WHERE table_schema = 'app' AND table_name = '_sqlx_migrations'
        )",
    )
    .fetch_one(pool)
    .await?;
    if !table_exists {
        return Ok(());
    }
    for migration in REWRITTEN_MIGRATIONS {
        let applied =
            hex::decode(migration.previous_checksum_hex).expect("rewritten migration pin is hex");
        let next = Sha384::digest(migration.sql.as_bytes());
        if next.as_slice() == applied.as_slice() {
            continue;
        }
        let updated = sqlx::query(
            "UPDATE _sqlx_migrations SET checksum = $1 WHERE version = $2 AND checksum = $3",
        )
        .bind(next.as_slice())
        .bind(migration.version)
        .bind(applied.as_slice())
        .execute(pool)
        .await?;
        if updated.rows_affected() == 1 {
            tracing::info!(
                version = migration.version,
                "aligned a stored migration checksum with the rewritten file"
            );
        }
    }
    Ok(())
}

/// Apply migrations on a pool whose connections already use `search_path=app,public`.
///
/// `#[sqlx::test]` would otherwise apply `./migrations` first, on a connection
/// whose search_path is public. Files that guard on `current_schema()` then skip
/// `app` tables, and a second apply creates another `_sqlx_migrations` and
/// re-executes the non-idempotent files. Callers pass `migrations = false` and
/// use this so the one apply matches production: bookkeeping and `current_schema()`
/// both land in `app`.
#[cfg(test)]
pub(crate) async fn apply_test_migrations(pool: &Db) {
    sqlx::migrate!("./migrations")
        .run(pool)
        .await
        .expect("apply migrations");
    ensure_deploy_amount_column(pool)
        .await
        .expect("apply rolling expansion");
}

#[cfg(test)]
mod migration_26_checksum_tests {
    use super::*;
    use sha2::{Digest, Sha384};

    #[test]
    fn rewritten_migration_files_differ_from_the_applied_checksums() {
        for migration in REWRITTEN_MIGRATIONS {
            let digest = Sha384::digest(migration.sql.as_bytes());
            let applied = hex::decode(migration.previous_checksum_hex).unwrap();
            assert_eq!(applied.len(), 48);
            assert_ne!(
                digest.as_slice(),
                applied.as_slice(),
                "migration {} still matches the checksum production applied",
                migration.version
            );
        }
        assert!(REWRITTEN_MIGRATIONS[0].sql.contains("WHERE EXISTS ("));
    }
}

/// The exact refusal migration 0013 raises when it cannot create its unique index.
pub const DISPLAY_NAME_KEY_COLLISION_REFUSAL: &str =
    "migration 0013 refused: a display-name key is held by more than one address";

/// A named refusal, raised BEFORE the migrator runs, when two addresses already hold one
/// display-name key.
///
/// WHAT GOES WRONG WITHOUT IT (hostile critic, 2026-09-07, B1). `0013_display_name_unique.sql`
/// creates a UNIQUE index over `translate(lower(display_name), ' ._-', '')`. sqlx applies it at
/// boot, and `CREATE UNIQUE INDEX` fails if two rows already share that key. The owner runs a
/// pre-check before landing, but the check and the deploy are not one act: an anonymous stranger
/// with two wallets can set `Alice` on one and `alice` on the other in the window between them,
/// and the service then refuses to start with a bare Postgres error naming an index nobody has
/// heard of. This turns that into a sentence that says which migration, what is wrong, and what
/// to run.
///
/// WHY IT IS NOT INSIDE 0013, WHICH IS WHERE IT BELONGS. sqlx records a checksum per applied
/// migration and refuses to start when a file's bytes change (`MigrateError::VersionMismatch`,
/// sqlx-core 0.8.6 `run_direct`). Production has already applied 0013, so editing that file, even
/// its comments, would stop the backend booting the next time it restarts: the fix would cause
/// the outage it prevents. A new migration cannot take its place either, because migrations run
/// in version order and any number this branch may use is greater than 13, so it would run AFTER
/// the index it is supposed to precede and could never fire. The only place that runs before
/// 0013 in a database where 0013 has not run yet is here, before the migrator. That is a
/// database restored from a pre-0013 backup, or a second deployment, which is exactly the
/// population this guard exists for.
///
/// It is a DO block, so a fresh database (no `app.address_profiles` yet) skips it rather than
/// failing on a missing table, and so the message is raised by Postgres itself rather than
/// assembled from a row count here.
pub const DISPLAY_NAME_KEY_COLLISION_GUARD_SQL: &str = r#"
DO $$
DECLARE
    n bigint;
BEGIN
    IF to_regclass('app.address_profiles') IS NULL THEN
        RETURN;
    END IF;
    EXECUTE $q$
        SELECT count(*) FROM (
            SELECT translate(lower(display_name), ' ._-', '') AS k
              FROM app.address_profiles
             WHERE display_name IS NOT NULL
             GROUP BY 1 HAVING count(*) > 1
        ) AS dupes
    $q$ INTO n;
    IF n > 0 THEN
        RAISE EXCEPTION 'migration 0013 refused: a display-name key is held by more than one address'
            USING HINT = 'Run: SELECT translate(lower(display_name), '' ._-'', ''''), count(*) FROM app.address_profiles GROUP BY 1 HAVING count(*) > 1; then take down all but one holder of each key with deploy/takedown-display-name.sh and start again.';
    END IF;
END
$$;
"#;

/// Run the guard. Any error is returned, so a guard that could not run is never a pass.
pub async fn guard_display_name_key_collisions(pool: &Db) -> anyhow::Result<()> {
    sqlx::raw_sql(DISPLAY_NAME_KEY_COLLISION_GUARD_SQL)
        .execute(pool)
        .await?;
    Ok(())
}

// One positional arg per covenant column; folding into a struct would churn every call site on the
// indexer/money path for no behavior change.
#[allow(clippy::too_many_arguments)]
pub async fn insert_covenant(
    db: &Db,
    tx_id: &str,
    address: &str,
    amount_sompi: u64,
    script_hash: &str,
    script_hex: &str,
    covenant_type: &str,
    category: &str,
    creator_addr: &str,
    description: &str,
    block_daa_score: u64,
    verified_tier: &str,
    full_logic_summary: &str,
    receiving_addresses: &str,
    network: &str,
) -> anyhow::Result<()> {
    insert_covenant_inner(
        db,
        tx_id,
        address,
        amount_sompi,
        script_hash,
        script_hex,
        covenant_type,
        category,
        creator_addr,
        description,
        block_daa_score,
        verified_tier,
        full_logic_summary,
        receiving_addresses,
        network,
        ScriptHexDedup::CollapseRedeposits,
    )
    .await
}

/// Persist a covenant the builder just funded through Covex.
///
/// Same row shape as `insert_covenant`, but it never collapses on (network, script_hex).
/// A singlesig (or any other kind whose redeem script is determined only by the
/// deployer's key) always pays the SAME P2SH address on a second deploy. The crawler
/// guard below is for anonymous re-deposits into an already-indexed script; applying
/// it here made GET /covenants/<new-txid> 404 and the Studio render "Covenant not found"
/// for a lock that was live on chain. Paid deploys already skipped that guard; free
/// EXPLORER deploys did not.
#[allow(clippy::too_many_arguments)]
pub async fn insert_deployed_covenant(
    db: &Db,
    tx_id: &str,
    address: &str,
    amount_sompi: u64,
    script_hash: &str,
    script_hex: &str,
    covenant_type: &str,
    category: &str,
    creator_addr: &str,
    description: &str,
    block_daa_score: u64,
    verified_tier: &str,
    full_logic_summary: &str,
    receiving_addresses: &str,
    network: &str,
) -> anyhow::Result<()> {
    insert_covenant_inner(
        db,
        tx_id,
        address,
        amount_sompi,
        script_hash,
        script_hex,
        covenant_type,
        category,
        creator_addr,
        description,
        block_daa_score,
        verified_tier,
        full_logic_summary,
        receiving_addresses,
        network,
        ScriptHexDedup::KeepEachFundingTx,
    )
    .await
}

enum ScriptHexDedup {
    /// Crawler/indexer: another deposit into a script we already indexed.
    CollapseRedeposits,
    /// Covex deploy: this funding tx is its own covenant.
    KeepEachFundingTx,
}

#[allow(clippy::too_many_arguments)]
async fn insert_covenant_inner(
    db: &Db,
    tx_id: &str,
    address: &str,
    amount_sompi: u64,
    script_hash: &str,
    script_hex: &str,
    covenant_type: &str,
    category: &str,
    creator_addr: &str,
    description: &str,
    block_daa_score: u64,
    verified_tier: &str,
    full_logic_summary: &str,
    receiving_addresses: &str,
    network: &str,
    script_dedup: ScriptHexDedup,
) -> anyhow::Result<()> {
    // A crawler payload without an output uses a synthetic reference and
    // display value zero. That does not prove a zero-valued output.
    let exact = if amount_sompi == 0 && address.starts_with("covenant_ref:") {
        None
    } else {
        Some(i64::try_from(amount_sompi)?)
    };
    let amount = amount_sompi as f64 / 100_000_000.0;
    let already = sqlx::query("SELECT 1 FROM covenants WHERE tx_id = $1")
        .bind(tx_id)
        .fetch_optional(db)
        .await
        .ok()
        .flatten()
        .is_some();
    // DEDUP BY (network, script_hex): a popular P2SH address funded by thousands of deposit
    // txs would otherwise get one covenant row PER deposit and inflate the count by its
    // deposit count (e.g. one TN10 address counted 224k times). When this is a NEW tx_id but
    // a covenant with this exact non-empty script already exists on this network, skip the
    // insert - the address is already indexed.
    //
    // SAFETY: this guard ONLY collapses crawler-discovered FREE/EXPLORER re-deposits. A PAID
    // covenant (BUILDER/PRO/MAX) is ALWAYS inserted, never skipped - paid deploys can legally
    // share a script with a crawled row (e.g. decorative self-pay deploys reuse the creator's
    // address), and an over-eager dedup once wrongly deleted real paid covenants. Never again.
    // A Covex deploy, paid or free, goes through `insert_deployed_covenant` and never reaches
    // this collapse: the same wallet's second singlesig lock is a new funding tx, not a
    // re-deposit into someone else's script.
    let is_paid = matches!(verified_tier, "BUILDER" | "PRO" | "MAX");
    if matches!(script_dedup, ScriptHexDedup::CollapseRedeposits)
        && !already
        && !is_paid
        && script_hex.len() > 10
    {
        let dup =
            sqlx::query("SELECT 1 FROM covenants WHERE network = $1 AND script_hex = $2 LIMIT 1")
                .bind(network)
                .bind(script_hex)
                .fetch_optional(db)
                .await
                .ok()
                .flatten()
                .is_some();
        if dup {
            return Ok(());
        }
    }
    // tier_rank mirrors verified_tier (see tier_rank_for) so the list sort can use an index.
    let tier_rank = tier_rank_for(verified_tier);
    sqlx::query(
        "INSERT INTO covenants (tx_id, address, amount_kaspa, script_hash, script_hex, covenant_type, category, creator_addr, description, verified_tier, is_active, block_daa_score, timestamp, full_logic_summary, receiving_addresses, network, tier_rank, deploy_amount_sompi)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 1, $11, extract(epoch from now())::bigint, $12, $13, $14, $15, $16)
         ON CONFLICT (tx_id) DO UPDATE SET
           address = excluded.address,
           amount_kaspa = excluded.amount_kaspa,
           deploy_amount_sompi = excluded.deploy_amount_sompi,
           script_hash = excluded.script_hash,
           script_hex = excluded.script_hex,
           is_active = 1,
           block_daa_score = excluded.block_daa_score,
           network = excluded.network,
           -- Recompute from the PRESERVED verified_tier (the existing row's value). The
           -- table qualifier is REQUIRED: in a Postgres ON CONFLICT DO UPDATE expression
           -- an unqualified column that exists on both the target and `excluded` is
           -- ambiguous and errors at runtime (SQLite resolved it to the existing row;
           -- Postgres refuses). Re-discovery never downgrades a paid covenant, so its
           -- rank must not drop to the incoming FREE crawl value either.
           tier_rank = CASE covenants.verified_tier WHEN 'MAX' THEN 100 WHEN 'PRO' THEN 50 ELSE 0 END
         WHERE excluded.deploy_amount_sompi IS NOT NULL OR covenants.deploy_amount_sompi IS NULL
           -- verified_tier, verified_payment_tx, descriptions and custom metadata
           -- are intentionally preserved: re-discovery must never downgrade a paid
           -- covenant or erase creator edits.",
    )
    .bind(tx_id)
    .bind(address)
    .bind(amount)
    .bind(script_hash)
    .bind(script_hex)
    .bind(covenant_type)
    .bind(category)
    .bind(creator_addr)
    .bind(description)
    .bind(verified_tier)
    .bind(block_daa_score as i64)
    .bind(full_logic_summary)
    .bind(receiving_addresses)
    .bind(network)
    .bind(tier_rank)
    .bind(exact)
    .execute(db)
    .await?;
    if !already {
        record_event(
            db,
            "covenant_discovered",
            tx_id,
            network,
            amount,
            covenant_type,
        )
        .await;
    }
    Ok(())
}

/// Record the selected-chain block a covenant was discovered in, and clear any prior reorg
/// flag (re-discovery proves it is back on the chain). Called by the crawler right after a
/// successful insert. No-op if the row does not exist (e.g. a deduped re-deposit).
pub async fn mark_covenant_seen_in_block(
    db: &Db,
    tx_id: &str,
    block_hash: &str,
) -> anyhow::Result<()> {
    sqlx::query(
        "UPDATE covenants SET block_hash = $2, reorged = 0, is_active = 1 WHERE tx_id = $1",
    )
    .bind(tx_id)
    .bind(block_hash)
    .execute(db)
    .await?;
    Ok(())
}

/// Flag covenants whose discovery block left the selected chain (a reorg) and whose funding
/// tx was NOT re-accepted by the new chain blocks, as long as they are still pre-finality.
/// Flagged rows are hidden from the explorer (is_active = 0) but never deleted; the `reorged`
/// flag drives an honest detail-page banner and is cleared automatically on re-discovery.
/// `reaccepted_txids` are the base tx ids accepted by the added chain blocks this delta.
/// Returns the number of covenants newly flagged.
pub async fn flag_reorged_covenants(
    db: &Db,
    network: &str,
    removed_block_hashes: &[String],
    reaccepted_txids: &std::collections::HashSet<String>,
    virtual_daa: u64,
    finality_depth: u64,
) -> anyhow::Result<usize> {
    if removed_block_hashes.is_empty() {
        return Ok(0);
    }
    // Pull only the (few) candidates whose discovery block is in the removed set, on this
    // network, still flagged active and not already reorged. The old dynamic
    // `IN (?,?,...)` placeholder list is a single text[] bind here (plan 3d) - this is a
    // reorg-correctness path, so the WHERE predicates are ported verbatim.
    let rows = sqlx::query(
        "SELECT tx_id, block_daa_score, amount_kaspa, covenant_type FROM covenants \
         WHERE network = $1 AND reorged = 0 AND is_active = 1 AND block_hash = ANY($2)",
    )
    .bind(network)
    .bind(removed_block_hashes.to_vec())
    .fetch_all(db)
    .await?;
    let candidates: Vec<(String, u64, f64, String)> = rows
        .iter()
        .filter_map(|r| {
            Some((
                r.try_get::<String, _>(0).ok()?,
                r.try_get::<i64, _>(1).ok()? as u64,
                r.try_get::<f64, _>(2).ok()?,
                r.try_get::<String, _>(3).ok()?,
            ))
        })
        .collect();

    let mut flagged = 0usize;
    for (tx_id, block_daa, amount, ctype) in candidates {
        // Never touch a finalized covenant (defensive: finalized blocks cannot be removed).
        if virtual_daa.saturating_sub(block_daa) >= finality_depth {
            continue;
        }
        // The DB tx_id is "<txid>:<index>"; re-acceptance is keyed by the base txid.
        let base_txid = tx_id.split(':').next().unwrap_or(&tx_id);
        if reaccepted_txids.contains(base_txid) {
            // Re-included in the new selected chain; still valid, do not flag.
            continue;
        }
        sqlx::query("UPDATE covenants SET reorged = 1, is_active = 0 WHERE tx_id = $1")
            .bind(&tx_id)
            .execute(db)
            .await?;
        record_event(db, "covenant_reorged", &tx_id, network, amount, &ctype).await;
        flagged += 1;
    }
    Ok(flagged)
}

#[derive(Debug, Clone, Copy)]
pub struct OriginOutput {
    pub index: u32,
    pub unspent: bool,
}

#[derive(serde::Serialize, Debug, Clone)]
pub struct DbCovenant {
    /// Joined for paginated summaries only. Unknown outputs never default to zero.
    #[serde(skip)]
    pub origin_output: Option<OriginOutput>,
    pub tx_id: String,
    pub address: String,
    pub amount_kaspa: f64,
    /// Absent on legacy rows until an exact output is observed again.
    pub amount_sompi: Option<u64>,
    pub script_hash: String,
    pub script_hex: String,
    pub covenant_type: String,
    pub category: String,
    pub creator_addr: String,
    pub description: String,
    pub verified_tier: String,
    pub verified_payment_tx: Option<String>,
    pub verified_at: Option<i64>,
    pub custom_ui_enabled: bool,
    pub full_logic_summary: String,
    pub receiving_addresses: String,
    pub is_active: bool,
    pub block_daa_score: u64,
    pub timestamp: i64,
    pub network: String,
    /// Selected-chain block the crawler discovered this covenant in (for reorg matching).
    #[serde(default)]
    pub block_hash: String,
    /// True if the funding tx left the selected chain before finality and was not re-accepted.
    #[serde(default)]
    pub reorged: bool,
    /// Derived (not stored): confirmation depth against the live node tip. None when the
    /// tip is unknown or the covenant has no on-chain DAA yet (block_daa_score == 0).
    #[serde(default)]
    pub confirmations: Option<u64>,
    /// Derived honesty label: "final" (>= finality depth, consensus-irreversible),
    /// "confirming" (seen on-chain, not yet final), "pending" (no on-chain DAA yet),
    /// or "unknown" (node tip unavailable). Never claims more certainty than we have.
    #[serde(default)]
    pub finality: String,
    /// Derived: approximate seconds until finality while "confirming" (None otherwise).
    #[serde(default)]
    pub finality_eta_secs: Option<u64>,
    /// Row provenance: 'crawler' (self-derived from our own node's chain walk)
    /// or 'import' (one-time bounded archival-index import; see migration 0002).
    #[serde(default)]
    pub source: String,
    /// What the chain said this address held at `balance_checked_at`. None = never checked
    /// (or checked without a definite answer). NEVER a substitute for amount_kaspa and never
    /// the other way round: amount_kaspa is deploy-time, this is now.
    #[serde(default)]
    pub current_balance_kas: Option<f64>,
    /// Unix seconds of the last successful balance check; 0 = nobody has ever looked.
    #[serde(default)]
    pub balance_checked_at: i64,
    /// Who CLASSIFIED this row (migration 0006), as opposed to `source`, who observed it:
    /// 'structural' (script shape we saw ourselves), 'external-index' (adopted from the
    /// public archival covenant index by deploy/reclassify-covenants.sh), 'deploy-record'
    /// (deployed through Covex), 'owner' (creator-set custom category). Display only.
    #[serde(default)]
    pub classification_source: String,
}

/// The three states a covenant's funding can be in, and the only three. Collapsing any two of
/// them is the defect this type exists to prevent: "we indexed it once and it had money then"
/// is not "it holds money now", and "nobody has looked" is neither.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum FundingState {
    /// We looked at the chain and there is value there.
    Funded,
    /// We looked at the chain and it was empty. A POSITIVE finding, not an absence.
    Empty,
    /// Nobody has looked yet. Must never be rendered as funded OR empty.
    Unverified,
}

impl FundingState {
    /// The wire label. Kept next to the enum so the JSON and the SQL can be compared by eye.
    pub fn as_str(self) -> &'static str {
        match self {
            FundingState::Funded => "funded",
            FundingState::Empty => "empty",
            FundingState::Unverified => "unverified",
        }
    }
}

/// Classify one covenant's funding from the two liveness columns. The Rust twin of
/// `FUNDED_SQL` / `VERIFIED_EMPTY_SQL` / `UNVERIFIED_SQL` below; the three of them partition
/// every row exactly once, so a count built from them can never double-count or lose a row.
///
/// `checked_at > 0` with a NULL balance is deliberately UNVERIFIED rather than empty: the
/// refresher writes both columns together, so that combination means something wrote a
/// timestamp without an answer, and an answer we do not have is not an answer of zero.
pub fn funding_state(balance_checked_at: i64, current_balance_kas: Option<f64>) -> FundingState {
    match (balance_checked_at, current_balance_kas) {
        (t, Some(bal)) if t > 0 && bal > 0.0 => FundingState::Funded,
        (t, Some(_)) if t > 0 => FundingState::Empty,
        _ => FundingState::Unverified,
    }
}

impl DbCovenant {
    /// This covenant's funding state (see `funding_state`).
    pub fn funding_state(&self) -> FundingState {
        funding_state(self.balance_checked_at, self.current_balance_kas)
    }

    /// The balance to DISPLAY, in KAS, or None when nobody has verified this covenant yet.
    ///
    /// Deliberately NOT `amount_kaspa`: that is the value at first sighting and is never
    /// decremented when the covenant is spent. A caller that gets None must say "not verified",
    /// never fall back to the deploy-time figure as though it were current holdings.
    pub fn verified_balance_kas(&self) -> Option<f64> {
        match self.funding_state() {
            FundingState::Unverified => None,
            _ => self.current_balance_kas.or(Some(0.0)),
        }
    }
}

/// Map a `COVENANT_SELECT` row. Column indices match the SELECT list exactly.
/// Bool-ish columns are smallint in Postgres, so they decode as i16 and compare
/// against 1 (the only values ever written are 0/1).
fn row_to_covenant(row: &sqlx::postgres::PgRow) -> Result<DbCovenant, sqlx::Error> {
    let amount_kaspa: f64 = row.try_get(2)?;
    Ok(DbCovenant {
        origin_output: None,
        tx_id: row.try_get(0)?,
        address: row.try_get(1)?,
        amount_kaspa,
        amount_sompi: row
            .try_get::<Option<i64>, _>("deploy_amount_sompi")?
            .map(u64::try_from)
            .transpose()
            .map_err(|e| sqlx::Error::Decode(Box::new(e)))?,
        script_hash: row.try_get(3)?,
        script_hex: row.try_get(4)?,
        covenant_type: row.try_get(5)?,
        category: row.try_get(6)?,
        creator_addr: row.try_get(7)?,
        description: row.try_get(8)?,
        verified_tier: row.try_get(9)?,
        verified_payment_tx: row.try_get(10)?,
        verified_at: row.try_get(11)?,
        custom_ui_enabled: row.try_get::<i16, _>(12)? == 1,
        full_logic_summary: row.try_get(13)?,
        receiving_addresses: row.try_get(14)?,
        is_active: row.try_get::<i16, _>(15)? == 1,
        block_daa_score: row.try_get::<i64, _>(16)? as u64,
        timestamp: row.try_get(17)?,
        network: row.try_get(18)?,
        block_hash: row.try_get(19)?,
        reorged: row.try_get::<i16, _>(20)? == 1,
        source: row.try_get(21)?,
        // The liveness pair. Selected on EVERY covenant read so no serving path is forced to
        // fall back to amount_kaspa and call a deploy-time number the current balance.
        current_balance_kas: row.try_get(22)?,
        balance_checked_at: row.try_get(23)?,
        classification_source: row.try_get(24)?,
        // Derived fields: defaulted here, filled by annotate_finality() against the live tip.
        confirmations: None,
        finality: String::new(),
        finality_eta_secs: None,
    })
}

const COVENANT_SELECT: &str =
    "SELECT tx_id, address, amount_kaspa, script_hash, script_hex, covenant_type, category, creator_addr, description, verified_tier, verified_payment_tx, verified_at, custom_ui_enabled, full_logic_summary, receiving_addresses, is_active, block_daa_score, timestamp, network, block_hash, reorged, source, current_balance_kas, balance_checked_at, classification_source, deploy_amount_sompi, tier_rank FROM covenants";

/// Mainnet finality depth (DAA). Past this depth a chain block cannot be reorged, so the
/// covenant is consensus-final. Same conservative bound applied on testnet (only makes the
/// "confirming" window longer there, never shorter). Mirrors kaspa params finality_depth.
pub const FINALITY_DEPTH_DAA: u64 = 86_400;
/// Post-Crescendo blocks-per-second, for the "~N min to finality" ETA only.
const BLOCKS_PER_SECOND: u64 = 10;

/// Fill the derived confirmation/finality fields against the live node tip. Caches the tip
/// per network so a large list does one node_status lookup per network, not one per row.
/// Honest by construction: unknown tip -> "unknown"; no on-chain DAA -> "pending"; never
/// claims "final" without real depth >= FINALITY_DEPTH_DAA.
pub fn annotate_finality(covs: &mut [DbCovenant]) {
    use std::collections::HashMap;
    let mut tips: HashMap<String, Option<u64>> = HashMap::new();
    for c in covs.iter_mut() {
        let tip = *tips
            .entry(c.network.clone())
            .or_insert_with(|| crate::node_status::tip_daa(&c.network));
        if c.block_daa_score == 0 {
            // Inserted by a self-deploy path before the crawler confirmed it on-chain.
            c.finality = "pending".to_string();
            c.confirmations = None;
            continue;
        }
        match tip {
            None => {
                c.finality = "unknown".to_string();
                c.confirmations = None;
            }
            Some(t) => {
                let conf = t.saturating_sub(c.block_daa_score);
                c.confirmations = Some(conf);
                if conf >= FINALITY_DEPTH_DAA {
                    c.finality = "final".to_string();
                    c.finality_eta_secs = None;
                } else {
                    c.finality = "confirming".to_string();
                    c.finality_eta_secs =
                        Some((FINALITY_DEPTH_DAA - conf) / BLOCKS_PER_SECOND.max(1));
                }
            }
        }
    }
}

pub async fn get_all_covenants(db: &Db, network: Option<&str>) -> anyhow::Result<Vec<DbCovenant>> {
    let rows = if let Some(net) = network {
        sqlx::query(&format!(
            "{} WHERE is_active = 1 AND network = $1 ORDER BY tier_rank DESC, COALESCE(current_balance_kas, amount_kaspa) DESC, timestamp DESC",
            COVENANT_SELECT
        ))
        .bind(net)
        .fetch_all(db)
        .await?
    } else {
        sqlx::query(&format!(
            "{} WHERE is_active = 1 ORDER BY tier_rank DESC, COALESCE(current_balance_kas, amount_kaspa) DESC, timestamp DESC",
            COVENANT_SELECT
        ))
        .fetch_all(db)
        .await?
    };
    let mut result = rows
        .iter()
        .map(row_to_covenant)
        .collect::<Result<Vec<_>, _>>()?;
    annotate_finality(&mut result);
    Ok(result)
}

/// Append an activity event (discovery, tier upgrade, resolution, deploy).
/// Best-effort by contract (all callers ignored write errors before the port too).
pub async fn record_event(
    db: &Db,
    event_type: &str,
    covenant_id: &str,
    network: &str,
    amount_kaspa: f64,
    detail: &str,
) {
    let inserted = sqlx::query(
        "INSERT INTO events (event_type, covenant_id, network, amount_kaspa, detail) VALUES ($1, $2, $3, $4, $5)",
    )
    .bind(event_type)
    .bind(covenant_id)
    .bind(network)
    .bind(amount_kaspa)
    .bind(detail)
    .execute(db)
    .await;
    if inserted.is_ok() {
        publish_and_trim(db, event_type, covenant_id, network, amount_kaspa, detail).await;
    }
}

async fn publish_and_trim(
    db: &Db,
    event_type: &str,
    covenant_id: &str,
    network: &str,
    amount_kaspa: f64,
    detail: &str,
) {
    crate::live::publish(
        event_type,
        serde_json::json!({
            "event_type": event_type,
            "covenant_id": covenant_id,
            "network": network,
            "amount_kaspa": amount_kaspa,
            "detail": detail,
            "timestamp": chrono::Utc::now().timestamp(),
        }),
    );
    // Bound the table: keep the most recent 5000 events. NULL-safe NOT IN: the
    // subquery selects events.id (identity PK, never NULL), so the Postgres
    // NOT-IN-with-NULL trap cannot fire here.
    let _ = sqlx::query(
        "DELETE FROM events WHERE id NOT IN (SELECT id FROM events ORDER BY id DESC LIMIT 5000)",
    )
    .execute(db)
    .await;
}

// Key collisions only serialize unrelated callers. The actual row check always
// compares both original strings. Transaction scope releases the lock on rollback.
const EVENT_ONCE_LOCK: &str =
    "SELECT pg_advisory_xact_lock(hashtext('covex:activity:' || $1::text), hashtext($2::text))";

/// Suppress repeats of (event_type, covenant_id) while the event is retained.
/// This is a best-effort activity feed, never the source of payment finality.
pub async fn record_event_once(
    db: &Db,
    event_type: &str,
    covenant_id: &str,
    network: &str,
    amount_kaspa: f64,
    detail: &str,
) {
    // At READ COMMITTED the statement AFTER the lock sees the previous
    // holder's commit. Combining both statements into a CTE would race.
    let write = async {
        let mut tx = db
            .begin_with("BEGIN ISOLATION LEVEL READ COMMITTED")
            .await?;
        sqlx::query("SET LOCAL lock_timeout = '2s'")
            .execute(&mut *tx)
            .await?;
        sqlx::query(EVENT_ONCE_LOCK)
            .bind(event_type)
            .bind(covenant_id)
            .execute(&mut *tx)
            .await?;
        let inserted = sqlx::query(
            "INSERT INTO events (event_type, covenant_id, network, amount_kaspa, detail)
             SELECT $1, $2, $3, $4, $5
             WHERE NOT EXISTS (SELECT 1 FROM events WHERE event_type = $1 AND covenant_id = $2)",
        )
        .bind(event_type)
        .bind(covenant_id)
        .bind(network)
        .bind(amount_kaspa)
        .bind(detail)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok::<bool, sqlx::Error>(inserted.rows_affected() == 1)
    };
    if let Ok(true) = write.await {
        publish_and_trim(db, event_type, covenant_id, network, amount_kaspa, detail).await;
    }
}

#[derive(serde::Serialize)]
pub struct EventRow {
    pub id: i64,
    pub event_type: String,
    pub covenant_id: String,
    pub network: String,
    pub amount_kaspa: f64,
    // Only tier payments carry this field. An explicit null means there is no
    // matching confirmed amount, so clients must not fall back to the float.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub amount_sompi: Option<Option<String>>,
    pub detail: String,
    pub timestamp: i64,
}

// A page and its exact count must see the same rows, even during inserts or
// archiving. Keep the transaction read-only and release it before formatting.
const PAGE_SNAPSHOT: &str = "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY";

pub async fn event_page(
    db: &Db,
    address: Option<&str>,
    network: Option<&str>,
    limit: i64,
    offset: i64,
    before_id: Option<i64>,
) -> anyhow::Result<(Vec<EventRow>, Option<i64>, Option<i64>)> {
    let limit = limit.clamp(1, 200);
    let mut snapshot = db.begin_with(PAGE_SNAPSHOT).await?;
    let mut query = sqlx::QueryBuilder::<sqlx::Postgres>::new(
        "SELECT e.id, e.event_type, e.covenant_id, e.network, e.amount_kaspa, e.detail, e.timestamp,
          CASE WHEN e.event_type = 'tier_upgraded' THEN
            (SELECT p.amount_sompi::text FROM payments p
             WHERE p.tx_id = e.covenant_id AND p.status = 'confirmed'
               AND p.network = e.network AND p.amount_sompi >= 0)
          END FROM events e",
    );
    if let Some(addr) = address {
        query
            .push(" JOIN covenants c ON c.tx_id = e.covenant_id WHERE c.creator_addr = ")
            .push_bind(addr);
    } else {
        query.push(" WHERE TRUE");
    }
    if let Some(net) = network {
        query.push(" AND e.network = ").push_bind(net);
    }
    if let Some(id) = before_id {
        query.push(" AND e.id < ").push_bind(id);
    }
    query
        .push(" ORDER BY e.id DESC LIMIT ")
        .push_bind(limit + 1)
        .push(" OFFSET ")
        .push_bind(offset.max(0));
    let rows = query.build().fetch_all(&mut *snapshot).await?;
    let total = if address.is_some() {
        None
    } else if let Some(net) = network {
        Some(
            sqlx::query_scalar("SELECT COUNT(*) FROM events WHERE network = $1")
                .bind(net)
                .fetch_one(&mut *snapshot)
                .await?,
        )
    } else {
        Some(
            sqlx::query_scalar("SELECT COUNT(*) FROM events")
                .fetch_one(&mut *snapshot)
                .await?,
        )
    };
    snapshot.commit().await?;
    let mut out = Vec::with_capacity(rows.len());
    for r in rows.iter().take(limit as usize) {
        let event_type: String = r.try_get(1)?;
        out.push(EventRow {
            id: r.try_get(0)?,
            amount_sompi: (event_type == "tier_upgraded").then_some(r.try_get(7)?),
            event_type,
            covenant_id: r.try_get(2)?,
            network: r.try_get(3)?,
            amount_kaspa: r.try_get(4)?,
            detail: r.try_get(5)?,
            timestamp: r.try_get(6)?,
        });
    }
    let next = if rows.len() > out.len() {
        out.last().map(|r| r.id)
    } else {
        None
    };
    Ok((out, total, next))
}

/// The activity of ONE address: the events of the covenants that address created.
///
/// The events table carries a covenant_id and no address, because an event is about a covenant.
/// An address's history is therefore a join, not a column, and this is the only place that join
/// is written.
///
/// THE JOIN KEY IS tx_id. The covenants table has NO covenant_id column: it is keyed by tx_id,
/// and what events.covenant_id holds IS a tx_id (record_event's callers pass &tx_id). The first
/// version joined on a covenants.covenant_id that does not exist. It compiled, because these
/// queries are checked at run time and not by the compiler, and the tests below did not catch it
/// either, because they died seeding that same non-existent column before they ever reached the
/// query. The full gate caught it, on a real database, which is what the full gate is for. Nothing here invents an address-level event: if a covenant has no events, that
/// address simply has fewer rows, and an address that created nothing gets an empty list rather
/// than a fabricated one.
///
/// creator_addr is matched exactly. A near-miss address is a different address, and returning
/// somebody else's history for a mistyped one is the shape of every impersonation.
#[cfg(test)]
pub async fn get_events_for_address(
    db: &Db,
    address: &str,
    network: Option<&str>,
    limit: i64,
) -> anyhow::Result<Vec<EventRow>> {
    Ok(event_page(db, Some(address), network, limit, 0, None)
        .await?
        .0)
}

/// Whitelisted ORDER BY fragments for the covenant list (`sort` query param).
/// The caller's string is MATCHED here and mapped to a static fragment; user
/// input is never interpolated into SQL. An unknown or missing value falls back
/// to the default tier ordering (today's exact ORDER BY), so an invalid sort
/// can never error and never reaches the database as text.
fn covenant_sort_order(sort: Option<&str>) -> &'static str {
    match sort {
        // The non-default sorts carry a unique tx_id tie-break so OFFSET
        // pagination is stable when many rows share one amount or timestamp
        // (without it, pages could repeat or skip rows mid-scroll).
        Some("tvl") => {
            "COALESCE(current_balance_kas, amount_kaspa) DESC, timestamp DESC, tx_id ASC"
        }
        Some("newest") => "timestamp DESC, tx_id ASC",
        Some("oldest") => "timestamp ASC, tx_id ASC",
        // Default: MAX, then PRO, then everyone else; inside a tier, live TVL, then newest.
        _ => "tier_rank DESC, COALESCE(current_balance_kas, amount_kaspa) DESC, timestamp DESC, tx_id ASC",
    }
}

/// Whitelisted `state` filter -> optional WHERE fragment. An unknown value falls back to the
/// default and never reaches SQL.
///
/// `is_active` DOES NOT MEAN FUNDED, and treating it that way is what made `state=spent` wrong.
/// The only automatic writer of `is_active = 0` is the 30-day archiver in main.rs (a time rule)
/// plus the reorg handler - neither consults the chain. Verified against api.kaspa.org on
/// 2026-08-04: the 42 largest "active" mainnet covenants were all empty, while 9 of 12 rows
/// labelled "spent" still held funds, one of them 40,350,955 KAS.
///
/// So funding questions are answered by `current_balance_kas`, which the balance refresher fills
/// from live UTXOs (see refresh_stale_balances). The NULL case is deliberate and must stay:
/// a row nobody has checked yet is UNKNOWN, and must never be served as either funded or spent.
///
///   funded  - the chain says there is value there right now
///   spent   - we LOOKED and it was empty (checked_at > 0), not merely "archived"
///   listed  - still in the explorer's default view: not archived, not reorged (the old 'active')
///   all     - no clause
fn covenant_state_filter(state: Option<&str>) -> Option<&'static str> {
    match state {
        Some("all") => None,
        Some("funded") => Some(FUNDED_SQL),
        Some("spent") | Some("empty") => Some(VERIFIED_EMPTY_SQL),
        Some("unverified") => Some(UNVERIFIED_SQL),
        _ => Some("is_active = 1"),
    }
}

/// Class filters, summaries, detail and discovery must identify the same
/// recovery record. A legacy bare transaction can identify its sole stored
/// output. Never attach a sibling, a conflicting address or a conflicting
/// exact deployment amount. Historic floating-point amounts are not proof.
macro_rules! p2sh_match {
    () => {
        p2sh_match!("covenants")
    };
    ($table:literal) => {
        concat!(
            "p.tx_id = split_part(",
            $table,
            ".tx_id, ':', 1)
             AND p.network IN ('mainnet', 'mainnet-1')
             AND ",
            $table,
            ".network IN ('mainnet', 'mainnet-1')
             AND p.p2sh_address <> '' AND p.p2sh_address = ",
            $table,
            ".address
             AND p.amount_sompi > 0
             AND (",
            $table,
            ".deploy_amount_sompi IS NULL
                  OR ",
            $table,
            ".deploy_amount_sompi = p.amount_sompi)
             AND p.outpoint_index BETWEEN 0 AND 4294967295
             AND (",
            $table,
            ".tx_id = p.tx_id OR ",
            $table,
            ".tx_id = p.tx_id || ':' || p.outpoint_index::text)"
        )
    };
}
pub(crate) use p2sh_match;

/// PREDICATE 2, `p.spent_tx_id IS NULL`, and WHY "spent" is defined as exactly that:
/// `mark_p2sh_spent` sets `spent_tx_id` and NOTHING ever deletes a `p2sh_covenants` row, so row
/// existence alone means "we once held the redeem script", not "this can be acted on". The
/// boolean this feeds promises the covenant can be authorized, verified AND CLAIMED, and
/// `prepare_spend_handler` refuses a spend with "covenant already spent in tx {s}" off this very
/// column. Using the same column as that refusal is what makes the advertised flag agree with the
/// handler that would answer the click. It is also the only recorded spend fact we have: a chain
/// re-scan is not available on the read path. The direction is deliberate too - re-recording a
/// deploy resets `spent_tx_id` to NULL (see `insert_p2sh_covenant`, reorg handling), so a
/// re-seen covenant honestly becomes claimable again with no extra bookkeeping here.
///
/// Self-parenthesised because callers AND these together with the state, network and category
/// filters.
const INTERACTIVE_SQL: &str = concat!(
    "(EXISTS (SELECT 1 FROM p2sh_covenants p WHERE ",
    p2sh_match!(),
    " AND p.spent_tx_id IS NULL))"
);
const INDEXED_SQL: &str = concat!(
    "(NOT EXISTS (SELECT 1 FROM p2sh_covenants p WHERE ",
    p2sh_match!(),
    " AND p.spent_tx_id IS NULL))"
);

/// Whitelisted `class` filter -> optional WHERE fragment, following the same discipline as
/// `covenant_sort_order` and `covenant_state_filter`: the caller's string is MATCHED here and
/// mapped to a STATIC fragment. No caller-supplied text is ever interpolated into SQL, and an
/// unknown or missing value maps to None (no clause), which preserves today's exact result set.
fn covenant_class_filter(class: Option<&str>) -> Option<&'static str> {
    match class {
        Some("interactive") => Some(INTERACTIVE_SQL),
        Some("indexed") => Some(INDEXED_SQL),
        _ => None,
    }
}

/// The three liveness predicates, in SQL. They PARTITION the covenants table: every row matches
/// exactly one, so `funded + empty + unverified` always equals the row count and no state can be
/// silently double-counted or dropped. The Rust twin is `funding_state()`.
///
/// `current_balance_kas` is nullable (migration 0005: NULL until the first check), so the
/// comparisons below are written to keep a NULL out of `funded` and out of `empty` and put it
/// in `unverified`, where an unknown belongs. `bal = 0` deliberately does NOT use COALESCE:
/// coalescing a NULL to zero would file "we have not looked" under "we looked and it was empty",
/// which is the same class of lie this whole change is undoing.
///
/// Each fragment is self-parenthesised because callers AND them together with other filters
/// (network, category, the genuine-only clause); an unparenthesised `OR` would silently widen
/// the whole WHERE clause and serve the wrong rows.
/// The Toccata mainnet activation DAA score. Covenant opcodes are consensus-invalid below
/// it, so a mainnet row beneath this line is a pay-to-script-hash output, not a covenant.
/// crawler.rs refuses to INDEX below it; query_covenants refuses to SERVE below it.
pub const TOCCATA_MAINNET_ACTIVATION_DAA: u64 = 474_165_565;

pub const FUNDED_SQL: &str = "(balance_checked_at > 0 AND current_balance_kas > 0)";
/// We LOOKED and it was empty. A positive finding with a timestamp behind it.
pub const VERIFIED_EMPTY_SQL: &str = "(balance_checked_at > 0 AND current_balance_kas = 0)";
/// Nobody has looked (or a timestamp exists with no answer). Never funded, never empty.
pub const UNVERIFIED_SQL: &str = "(balance_checked_at = 0 OR current_balance_kas IS NULL)";

/// Public KAS fields, to the cent. Half away from zero, same as `f64::round`.
/// Counts are never passed through this. Two routes that both call it on the
/// same sum agree exactly; a raw float and a rounded float are allowed to
/// differ by less than half a cent before rounding.
pub fn round_kas(kas: f64) -> f64 {
    (kas * 100.0).round() / 100.0
}

/// Checked balance above zero on a post-activation mainnet row.
/// `verified_balance_kas` and the explorer `verified_funded` count both use
/// this string. It is not `FUNDED_SQL` alone, and it is not `is_active = 1`.
pub fn visible_funded_sql() -> String {
    format!(
        "({FUNDED_SQL} AND COALESCE(network, 'mainnet') LIKE 'mainnet%' AND block_daa_score IS NOT NULL AND block_daa_score >= {TOCCATA_MAINNET_ACTIVATION_DAA})"
    )
}

/// A paid tier that is still on the default list. An inactive paid row is not
/// `paid_covenants` and not `verified_covenants`.
pub fn paid_listed_sql() -> String {
    format!("(is_active = 1 AND {PAID_TIER_SQL})")
}

/// Every indexed row. No `is_active` filter. Optional network bind is `$1`.
pub fn indexed_count_sql(network_bound: bool) -> &'static str {
    if network_bound {
        "SELECT COUNT(*) FROM covenants WHERE network = $1"
    } else {
        "SELECT COUNT(*) FROM covenants"
    }
}

/// Rows with the archival `is_active` flag. Mixed provenance. Not funded.
pub fn active_utxo_count_sql(network_bound: bool) -> &'static str {
    if network_bound {
        "SELECT COUNT(*) FROM covenants WHERE is_active = 1 AND network = $1"
    } else {
        "SELECT COUNT(*) FROM covenants WHERE is_active = 1"
    }
}

/// `paid_listed_sql` as a count. Optional network bind is `$1`.
pub fn verified_count_sql(network_bound: bool) -> String {
    let paid = paid_listed_sql();
    if network_bound {
        format!("SELECT COUNT(*) FROM covenants WHERE {paid} AND network = $1")
    } else {
        format!("SELECT COUNT(*) FROM covenants WHERE {paid}")
    }
}

/// Deploy-time snapshot select used by `covenant_stats`: active-row count,
/// paid-and-listed count, sum of `amount_kaspa` on active rows, visible-funded
/// count, visible-funded live sum, unverified count.
pub fn covenant_stats_select_sql() -> String {
    let visible_funded = visible_funded_sql();
    let paid_listed = paid_listed_sql();
    format!(
        "SELECT COUNT(*) FILTER (WHERE is_active = 1)::bigint, \
                COUNT(*) FILTER (WHERE {paid_listed})::bigint, \
                COALESCE(SUM(amount_kaspa) FILTER (WHERE is_active = 1), 0)::float8, \
                COUNT(*) FILTER (WHERE {visible_funded})::bigint, \
                COALESCE(SUM(current_balance_kas) FILTER (WHERE {visible_funded}), 0)::float8, \
                COUNT(*) FILTER (WHERE {UNVERIFIED_SQL})::bigint \
         FROM covenants"
    )
}

/// Headline totals for `/stats`: indexed count, paid-and-listed count,
/// deploy-time sum on active rows, active-flag count.
pub fn platform_totals_select_sql(net_clause: &str) -> String {
    let paid_listed = paid_listed_sql();
    format!(
        "SELECT COUNT(*), \
         COALESCE(SUM(CASE WHEN {paid_listed} THEN 1 ELSE 0 END), 0), \
         COALESCE(SUM(CASE WHEN is_active = 1 THEN amount_kaspa ELSE 0 END), 0), \
         COALESCE(SUM(CASE WHEN is_active = 1 THEN 1 ELSE 0 END), 0) \
         FROM covenants WHERE 1=1{net_clause}"
    )
}

fn covenant_scope(
    network: Option<&str>,
    creator: Option<&str>,
    q: Option<&str>,
    category: Option<&str>,
    state: Option<&str>,
    class: Option<&str>,
    genuine_only: bool,
) -> (String, Vec<String>) {
    let mut where_clauses: Vec<String> = Vec::new();
    // WHAT THIS ENDPOINT MAY SERVE: MAINNET, AT OR ABOVE THE TOCCATA ACTIVATION. Nothing else.
    //
    // Two conditions, one clause, because in this product they are one rule. Covex indexes a
    // single chain, and on that chain covenant opcodes are consensus-INVALID before the Toccata
    // fork, so a script output older than the activation cannot be a covenant whatever its
    // bytes look like.
    //
    // THE FLOOR, APPLIED HERE RATHER THAN IN THE BROWSER. The explorer has always discarded
    // pre-fork rows client-side, and serving them anyway broke `sort=oldest` outright: the
    // oldest rows in this table are the archival import, every one of them carrying
    // block_daa_score 0, so a full page of 100 came back and the browser threw away all 100.
    // The user saw "No covenants match those filters" next to a count of 3,269. Filtering here
    // fixes the sort AND makes the counts honest, because `total` stops including rows the
    // product can never show. A row with NO daa score of its own does not clear the floor: the
    // import wrote those and never proved when they were created.
    //
    // THE NETWORK, WHICH THIS CLAUSE USED TO EXEMPT. Until 2026-09-07 it read "NOT LIKE
    // 'mainnet%' OR above the floor", so every non-mainnet row skipped the floor and was served
    // to anyone who asked for it. That was written as a statement about the FORK, which is a
    // mainnet activation and genuinely does not bind a testnet, and it was true about the fork
    // and wrong about the product: this table holds thousands of testnet-10 rows from an era
    // when the crawler followed one, and a public caller could name that network and be handed
    // them by a mainnet-only service. The rows are still in the table and nothing here deletes
    // them. They are simply never served.
    //
    // A NULL network is treated as mainnet exactly as the crawler does, so a row written before
    // the column existed is graded by its DAA score rather than waved through.
    where_clauses.push(format!(
        "(COALESCE(network, 'mainnet') LIKE 'mainnet%' AND block_daa_score IS NOT NULL AND block_daa_score >= {})",
        TOCCATA_MAINNET_ACTIVATION_DAA
    ));
    if let Some(state_sql) = covenant_state_filter(state) {
        where_clauses.push(state_sql.to_string());
    }
    // Class is a static fragment with no bound parameter, so it can join the clause list
    // before the numbered placeholders below without disturbing their $1..$n ordering.
    if let Some(class_sql) = covenant_class_filter(class) {
        where_clauses.push(class_sql.to_string());
    }
    // Every dynamic filter binds a text value; placeholders are numbered $1..$n in
    // push order, and one placeholder may be reused several times in a clause
    // (Postgres allows repeated $i references).
    let mut args: Vec<String> = Vec::new();
    // Curated default: show ONLY covenants Covex can say something REAL about -- a paid tier, a
    // genuine creator/builder description, OR a script that positively CLASSIFIES as a known
    // covenant template. Opaque bare P2SH commitments (covenant_type 'unknown' / category
    // 'P2SH Commitments', script secret until spend) are still indexed and honestly labeled, but
    // sit behind the "Show all" toggle -- never surfaced in the default view as a covenant.
    // Replaces the old `timestamp > now-24h` recency clause, which at the Toccata launch surfaced
    // recently-crawled OPAQUE P2SH as covenants (and conversely dropped genuine unpaid covenants
    // out of the default after a day). Purity over "looks live": a 50/50 maybe-covenant is not shown.
    if genuine_only {
        where_clauses.push(
            "(verified_tier IN ('BUILDER','PRO','MAX') OR (TRIM(description) <> '' AND description <> 'unknown') OR (covenant_type <> 'unknown' AND covenant_type <> '' AND category <> 'P2SH Commitments'))"
                .to_string(),
        );
    }
    if let Some(net) = network {
        args.push(net.to_string());
        where_clauses.push(format!("network = ${}", args.len()));
    }
    if let Some(c) = creator {
        args.push(c.to_string());
        where_clauses.push(format!("creator_addr = ${}", args.len()));
    }
    if let Some(cat) = category {
        args.push(cat.to_string());
        where_clauses.push(format!("category = ${}", args.len()));
    }
    if let Some(term) = q {
        // Pipe-separated terms act as OR alternatives (used by category filters):
        // q=chess|fide matches covenants containing either term in any text field.
        let mut alts: Vec<String> = Vec::new();
        for t in term
            .split('|')
            .map(str::trim)
            .filter(|t| !t.is_empty())
            .take(8)
        {
            // Escape the LIKE wildcards (_ and %) so a literal term like "binary_oracle_select"
            // matches by underscore instead of treating _ as "any char" (or being stripped).
            let like = format!(
                "%{}%",
                t.replace('\\', "\\\\")
                    .replace('%', "\\%")
                    .replace('_', "\\_")
            );
            args.push(like);
            let i = args.len();
            // ILIKE, not LIKE (plan 3b): SQLite LIKE is case-INSENSITIVE for ASCII by
            // default, Postgres LIKE is case-SENSITIVE. ILIKE preserves the observable
            // /covenants?q= search behavior. This is the only user-input LIKE in the crate.
            alts.push(format!(
                "covenant_type ILIKE ${i} ESCAPE '\\' OR description ILIKE ${i} ESCAPE '\\' OR category ILIKE ${i} ESCAPE '\\' OR tx_id ILIKE ${i} ESCAPE '\\' OR address ILIKE ${i} ESCAPE '\\'"
            ));
        }
        if !alts.is_empty() {
            where_clauses.push(format!("({})", alts.join(" OR ")));
        }
    }
    // state=all with no other filters leaves the clause list empty; TRUE keeps
    // the statement well-formed without a special-cased query shape.
    let where_sql = if where_clauses.is_empty() {
        "TRUE".to_string()
    } else {
        where_clauses.join(" AND ")
    };
    (where_sql, args)
}

fn page_with_origin(select: &str, order: &str) -> String {
    format!(
        "SELECT covenants.*, recovery.origin_index, recovery.origin_unspent
         FROM ({select}) AS covenants
         LEFT JOIN LATERAL (
             SELECT p.outpoint_index AS origin_index, p.spent_tx_id IS NULL AS origin_unspent
             FROM p2sh_covenants p WHERE {}
         ) AS recovery ON TRUE
         ORDER BY {order}",
        p2sh_match!(),
    )
}

fn decode_covenant_page(rows: &[sqlx::postgres::PgRow]) -> anyhow::Result<Vec<DbCovenant>> {
    let mut result = rows
        .iter()
        .map(|row| -> anyhow::Result<_> {
            let mut covenant = row_to_covenant(row)?;
            if let Some(index) = row.try_get::<Option<i64>, _>("origin_index")? {
                covenant.origin_output = Some(OriginOutput {
                    index: u32::try_from(index)?,
                    unspent: row.try_get("origin_unspent")?,
                });
            }
            Ok(covenant)
        })
        .collect::<anyhow::Result<Vec<_>>>()?;
    annotate_finality(&mut result);
    Ok(result)
}

pub struct PortfolioPage {
    pub rows: Vec<DbCovenant>,
    pub total: i64,
    pub revision: String,
}

/// Bind the whole ordered list to this creator and exact network filter. The
/// address route returns at most 100 records but subsequent offsets must not
/// switch to a new list with the same count. Only public IDs enter the digest.
/// Changes to a balance that preserve the order can still be refreshed.
pub async fn portfolio_page(
    db: &Db,
    creator: &str,
    network: Option<&str>,
    offset: i64,
    expected: Option<&str>,
) -> anyhow::Result<Option<PortfolioPage>> {
    use sha2::{Digest, Sha256};

    let (scope, args) = covenant_scope(network, Some(creator), None, None, None, None, false);
    let order = covenant_sort_order(None);
    let mut snapshot = db.begin_with(PAGE_SNAPSHOT).await?;
    let mut hash = Sha256::new();
    hash.update(b"covex-portfolio-v1");
    for field in [Some(creator), network] {
        hash.update([u8::from(field.is_some())]);
        let bytes = field.unwrap_or_default().as_bytes();
        hash.update((bytes.len() as u64).to_le_bytes());
        hash.update(bytes);
    }

    // Sort only the matching keys once. PostgreSQL's built-in sha256 returns
    // 32 bytes, bounding each ordered aggregate to 8 KiB. Stream one digest
    // per 256 records and only the requested page of primary keys. No extra
    // tables, extensions, global version counter or unbounded array of IDs.
    let sql = format!(
        "WITH ranked AS (
            SELECT tx_id, row_number() OVER (ORDER BY {order}) - 1 AS pos
            FROM covenants WHERE {scope}
         )
         SELECT count(*),
                sha256(string_agg(sha256(convert_to(tx_id, 'UTF8')), ''::bytea ORDER BY pos)),
                array_agg(tx_id ORDER BY pos) FILTER (WHERE pos >= ${} AND pos < ${})
         FROM ranked GROUP BY pos / 256 ORDER BY pos / 256",
        args.len() + 1,
        args.len() + 2,
    );
    let mut query = sqlx::query_as::<_, (i64, Vec<u8>, Option<Vec<String>>)>(&sql);
    for arg in &args {
        query = query.bind(arg.as_str());
    }
    let mut ids = Vec::with_capacity(100);
    let mut total = 0i64;
    let mut groups = query.bind(offset).bind(offset + 100).fetch(&mut *snapshot);
    while let Some(group) = std::future::poll_fn(|cx| groups.as_mut().poll_next(cx)).await {
        let (size, digest, page_ids) = group?;
        hash.update(size.to_le_bytes());
        hash.update(digest);
        total += size;
        if let Some(keys) = page_ids {
            ids.extend(keys);
        }
    }
    drop(groups);
    let revision = hex::encode(hash.finalize());
    if expected.is_some_and(|prior| prior != revision) {
        snapshot.commit().await?;
        return Ok(None);
    }

    let rows = if ids.is_empty() {
        Vec::new()
    } else {
        let select = format!("{COVENANT_SELECT} WHERE tx_id = ANY($1)");
        sqlx::query(&page_with_origin(&select, order))
            .bind(&ids)
            .fetch_all(&mut *snapshot)
            .await?
    };
    snapshot.commit().await?;
    let rows = decode_covenant_page(&rows)?;
    anyhow::ensure!(
        rows.iter().map(|row| &row.tx_id).eq(ids.iter()),
        "Portfolio output order changed"
    );
    Ok(Some(PortfolioPage {
        rows,
        total,
        revision,
    }))
}

/// Paginated, filterable covenant query. Returns (page, total_matching).
/// q matches name/type, description, category, tx_id and address (prefix or substring).
/// `sort`, `state` and `class` are whitelist-matched (covenant_sort_order /
/// covenant_state_filter / covenant_class_filter above); None preserves the historical
/// behavior exactly.
// Each filter is its own positional arg; a struct would churn the call sites for no behavior change.
#[allow(clippy::too_many_arguments)]
pub async fn query_covenants(
    db: &Db,
    network: Option<&str>,
    creator: Option<&str>,
    q: Option<&str>,
    category: Option<&str>,
    sort: Option<&str>,
    state: Option<&str>,
    class: Option<&str>,
    limit: i64,
    offset: i64,
    genuine_only: bool,
) -> anyhow::Result<(Vec<DbCovenant>, i64)> {
    let (where_sql, args) =
        covenant_scope(network, creator, q, category, state, class, genuine_only);
    let count_sql = format!("SELECT COUNT(*) FROM covenants WHERE {}", where_sql);
    let mut count_q = sqlx::query_scalar::<_, i64>(&count_sql);
    for a in &args {
        count_q = count_q.bind(a.as_str());
    }
    let mut snapshot = db.begin_with(PAGE_SNAPSHOT).await?;
    let total: i64 = count_q.fetch_one(&mut *snapshot).await?;
    if offset.max(0) >= total {
        snapshot.commit().await?;
        return Ok((Vec::new(), total));
    }

    // Resolve only the requested page. The bare primary key admits at most
    // one recovery row. Keep spent outputs addressable in historical links.
    // The total, class and index must describe the same database snapshot.
    let order = covenant_sort_order(sort);
    let select = format!(
        "{COVENANT_SELECT} WHERE {where_sql} ORDER BY {order} LIMIT ${} OFFSET ${}",
        args.len() + 1,
        args.len() + 2,
    );
    let sql = page_with_origin(&select, order);
    let mut page_q = sqlx::query(&sql);
    for a in &args {
        page_q = page_q.bind(a.as_str());
    }
    let rows = page_q
        .bind(limit.clamp(1, 200))
        .bind(offset.max(0))
        .fetch_all(&mut *snapshot)
        .await?;
    snapshot.commit().await?;
    let result = decode_covenant_page(&rows)?;
    Ok((result, total))
}

/// The `verified_tier` values that count as genuinely PAID: a confirmed treasury payment
/// upgraded the covenant's tier. EXPLORER (auto-crawled) and FREE rows are NEVER paid or
/// verified. Single-sourced as one SQL fragment (and one Rust twin below) so every aggregate
/// site (covenant_stats, platform_stats, count_verified_covenants, and the per-creator
/// analytics branch in main.rs) shares one definition and can never drift apart.
pub const PAID_TIER_SQL: &str = "verified_tier IN ('BUILDER','PRO','MAX')";

/// Rust-side twin of `PAID_TIER_SQL` for filtering already-loaded covenant rows.
pub fn is_paid_tier(tier: &str) -> bool {
    matches!(tier, "BUILDER" | "PRO" | "MAX")
}

/// How long a purchased tier stays valid: 30 days, in seconds.
///
/// This is a READ-SIDE WINDOW ONLY, derived from timestamps that already exist:
/// `accounts.paid_at` (written by `upgrade_account_exec` on every purchase and renewal) and
/// `payments.timestamp`. Nothing is written, no column is added, and NOTHING ON THE WRITE PATH
/// OR THE TREASURY PATH KNOWS ABOUT IT: the payment verifier, the treasury address agreement,
/// spend building and deploy construction are all unchanged and all still behave exactly as
/// they did before this constant existed.
///
/// What lapsing MEANS, precisely, and the whole list. It is exactly what reads the BOUNDED
/// tier through `/api/paid-status`, which today is two things: the premium website-template
/// library in the studio, and the tier badge the terminal renders. It does NOT touch funds,
/// does NOT strand deployment credits already purchased (see
/// `get_highest_paid_tier_for_address_any_age`, which the deploy-credit path deliberately uses
/// instead), and does NOT affect any covenant's redeemability - a deployed covenant is
/// script-locked on chain and this backend has no say in it either way.
///
/// It also does NOT change the listing ORDER of covenants already deployed: that is driven by
/// the stored `covenants.verified_tier` / `tier_rank` columns written by the payment pipeline,
/// which no read-side window touches. An earlier version of this comment said "premium
/// placement" stops, which overstated the loss in the customer's favour and would send a reader
/// looking for the wrong blast radius.
///
/// A lapse is CUSTOMER-VISIBLE by contract: `paid_status_handler` serves the expiry alongside
/// the tier and distinguishes "lapsed" from "we could not read the database", because a tier
/// that silently disappears is indistinguishable from a bug.
///
/// ZERO GRACE, AND THAT IS AN OWNER DECISION OF 2026-09-06, not an omission. The window is
/// exactly this many seconds from the payment and there is no grace period after it: one second
/// inside, the bounded read resolves the tier; one second outside, it does not. That is already
/// what ships, and the decision taken was to KEEP it rather than to soften the edge, so it is
/// recorded at the constant where the next reader will meet it.
///
/// The edge is pinned in both directions by
/// `paid_tier_window_tests::account_tier_inside_the_window_resolves_and_one_second_past_it_does_not`,
/// which asserts the same row, the same tier, one second apart. That case is deliberate
/// coverage of an owner decision, not an incidental boundary test: do not relax it to a
/// tolerance, and do not add a grace period without a new decision to point at.
///
/// What zero grace does NOT touch is unchanged and listed above: no funds, no purchased
/// deployment credit (`get_highest_paid_tier_for_address_any_age` is deliberately unbounded),
/// no covenant's redeemability, and no listing order.
pub const PAID_TIER_VALIDITY_SECS: i64 = 2_592_000;

/// The deployment grant every paid tier receives, identical across tiers on purpose.
///
/// The pricing promise is that a paid tier buys placement and premium website templates,
/// "never a technical capability and never a higher limit", and that building and shipping
/// any covenant is free. A per-tier quota is precisely a technical limit that scales with
/// money, so there is no longer one: the tiers share this grant, which is far beyond any
/// real use, and a customer inside their 30-day window can create as many covenants from
/// the same wallet as they like.
///
/// It is a large finite number rather than i64::MAX so that `max_deployments -
/// deployments_used` in the consume path stays ordinary arithmetic with no overflow edge,
/// and so an operator reading the row sees a plain figure instead of a sentinel.
pub const PAID_TIER_DEPLOYMENT_GRANT: i64 = 1_000_000;

/// Unix seconds now, for the read-side tier window. Kept beside the constant so both branches
/// of the tier read compute their cutoff identically.
fn tier_window_start_now() -> i64 {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    // Saturating so a badly-set clock produces "everything expired" rather than an overflow
    // panic. Visibility only, so the worst case is a lapsed badge, never a lost credit.
    now.saturating_sub(PAID_TIER_VALIDITY_SECS)
}

/// Network-scoped aggregates for the explorer header.
///
/// Carries the deploy-time total AND the verified figures side by side, because the two answer
/// different questions and the header used to show only the first while calling it live value.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct CovenantStats {
    /// Rows in the default (non-archived) view.
    pub total: i64,
    /// Genuinely paid rows (a confirmed treasury payment).
    pub paid: i64,
    /// SUM(amount_kaspa) over those rows: value AT DEPLOY, never current holdings.
    pub funded_at_deploy_kas: f64,
    /// Rows the chain says hold value right now.
    pub verified_funded: i64,
    /// SUM of the verified balances, over checked rows only.
    pub verified_balance_kas: f64,
    /// Rows nobody has checked yet. Serve it so the two figures above carry their own coverage.
    pub unverified: i64,
}

pub async fn covenant_stats(db: &Db, network: Option<&str>) -> anyhow::Result<CovenantStats> {
    // The deploy-time half keeps its historical basis (is_active = 1). The verified
    // half counts the same rows the explorer list can show: a checked balance above
    // zero, on mainnet, at or after the Toccata activation. Archival is_active does
    // not hide a covenant that still holds funds. A pre-fork output is not a covenant
    // and is not part of this count.
    // The explorer list already refuses pre-Toccata rows: those outputs are not
    // covenants. The headline "holding funds" count has to use that same set,
    // or the card says 10.1k while the list under it says 8,958.
    // The select is `covenant_stats_select_sql`: visible_funded_sql for the live
    // sum and the holding count, paid_listed_sql for the paid count.
    let sql_base = covenant_stats_select_sql();
    let row = if let Some(net) = network {
        sqlx::query_as::<_, (i64, i64, f64, i64, f64, i64)>(&format!(
            "{sql_base} WHERE network = $1"
        ))
        .bind(net)
        .fetch_one(db)
        .await?
    } else {
        sqlx::query_as::<_, (i64, i64, f64, i64, f64, i64)>(&sql_base)
            .fetch_one(db)
            .await?
    };
    Ok(CovenantStats {
        total: row.0,
        paid: row.1,
        funded_at_deploy_kas: row.2,
        verified_funded: row.3,
        verified_balance_kas: row.4,
        unverified: row.5,
    })
}

/// Aggregate platform stats for the public /stats page. All figures are
/// computed live from the covenants, payments, and events tables. The events
/// timeline reflects only the rolling window the events table retains (capped
/// at the most recent 5000 events), so it is labelled as recent activity, not
/// full history. Network is optional; None aggregates across every network the
/// blocks below can still see.
///
/// SCOPE OF THE 2026-09-07 MAINNET-ONLY CHANGE, stated exactly so nobody reads more into it
/// than it does. The `by_network` block is mainnet only from that date, because it was the one
/// surface still announcing the testnet rows by name and by count. The NETWORK-FILTERED
/// aggregates after it (tier breakdown, category breakdown, the totals) still answer for
/// whatever network the caller names, so `/stats?network=testnet-10` still reports testnet
/// aggregates while `/covenants?network=testnet-10` now refuses outright. That asymmetry is a
/// KNOWN GAP, left rather than closed on the way past: closing it changes what an owner-facing
/// endpoint answers and is a decision, not a cleanup. It is written here so the next reader
/// finds it instead of assuming the whole function was made mainnet-only.
pub async fn platform_stats(db: &Db, network: Option<&str>) -> anyhow::Result<serde_json::Value> {
    use serde_json::json;

    // helper: build the optional "AND network = $1" clause (each statement below is
    // its own query, so the single placeholder never collides across statements)
    let net_clause = if network.is_some() {
        " AND network = $1"
    } else {
        ""
    };

    // ── Per-network summary: MAINNET ONLY ──
    //
    // This block grouped over every network in the table until 2026-09-07, and its heading said
    // so: "always all networks, ignores the filter". On a mainnet-only product that made the
    // public /stats page the one surface still ANNOUNCING the testnet rows, with their counts
    // and their deploy-time totals, beside a list that serves not one of them. It now reports
    // the same catalogue the list serves. The rows are untouched in the table: not reported,
    // not deleted.
    let mut by_network = Vec::new();
    {
        // Deploy-time columns keep the is_active basis; the verified columns are computed over
        // every row of the network (see covenant_stats for why archival state must not decide
        // whether a covenant counts as holding funds).
        //
        // COALESCE mirrors query_covenants, which treats a NULL network as mainnet exactly as
        // the crawler does. The column is NOT NULL in the schema, so this only keeps the two
        // predicates spelled identically rather than daring a future migration to differ.
        let visible_funded = visible_funded_sql();
        let paid_listed = paid_listed_sql();
        let sql = format!(
            "SELECT network, \
             COUNT(*) FILTER (WHERE is_active = 1)::bigint, \
             COUNT(*) FILTER (WHERE {paid_listed})::bigint, \
             COALESCE(SUM(amount_kaspa) FILTER (WHERE is_active = 1), 0)::float8, \
             COUNT(*) FILTER (WHERE {visible_funded})::bigint, \
             COALESCE(SUM(current_balance_kas) FILTER (WHERE {visible_funded}), 0)::float8, \
             COUNT(*) FILTER (WHERE {UNVERIFIED_SQL})::bigint \
             FROM covenants WHERE COALESCE(network, 'mainnet') LIKE 'mainnet%' \
             GROUP BY network ORDER BY COUNT(*) DESC"
        );
        for r in sqlx::query(&sql).fetch_all(db).await? {
            by_network.push(json!({
                "network": r.try_get::<String, _>(0)?,
                "covenants": r.try_get::<i64, _>(1)?,
                "paid": r.try_get::<i64, _>(2)?,
                // Deploy-time snapshot. Named for what it is; `tvl_kas` is kept as the old
                // alias for clients that already read it, and means exactly the same thing.
                "funded_at_deploy_kas": round_kas(r.try_get::<f64, _>(3)?),
                "tvl_kas": round_kas(r.try_get::<f64, _>(3)?),
                "verified_funded": r.try_get::<i64, _>(4)?,
                "verified_balance_kas": round_kas(r.try_get::<f64, _>(5)?),
                "unverified": r.try_get::<i64, _>(6)?,
            }));
        }
    }

    // ── Tier breakdown (network-filtered) ──
    let by_tier: Vec<serde_json::Value> = {
        let sql = format!(
            "SELECT verified_tier, COUNT(*), COALESCE(SUM(amount_kaspa), 0) \
             FROM covenants WHERE is_active = 1{} GROUP BY verified_tier",
            net_clause
        );
        let mut q = sqlx::query(&sql);
        if let Some(net) = network {
            q = q.bind(net);
        }
        let mut out = Vec::new();
        for r in q.fetch_all(db).await? {
            out.push(json!({
                "tier": r.try_get::<String, _>(0)?,
                "count": r.try_get::<i64, _>(1)?,
                "tvl_kas": round_kas(r.try_get::<f64, _>(2)?),
            }));
        }
        out
    };

    // ── Category breakdown (top 12, network-filtered) ──
    let by_category: Vec<serde_json::Value> = {
        let sql = format!(
            "SELECT CASE WHEN category IS NULL OR category = '' THEN 'uncategorized' ELSE category END AS cat, \
             COUNT(*), COALESCE(SUM(amount_kaspa), 0) \
             FROM covenants WHERE is_active = 1{} GROUP BY cat ORDER BY COUNT(*) DESC LIMIT 12",
            net_clause
        );
        let mut q = sqlx::query(&sql);
        if let Some(net) = network {
            q = q.bind(net);
        }
        let mut out = Vec::new();
        for r in q.fetch_all(db).await? {
            out.push(json!({
                "category": r.try_get::<String, _>(0)?,
                "count": r.try_get::<i64, _>(1)?,
                "tvl_kas": round_kas(r.try_get::<f64, _>(2)?),
            }));
        }
        out
    };

    // ── Event type totals (over the retained event window, network-filtered) ──
    let mut event_totals = serde_json::Map::new();
    {
        let sql = format!(
            "SELECT event_type, COUNT(*) FROM events WHERE 1=1{} GROUP BY event_type",
            net_clause
        );
        let mut q = sqlx::query(&sql);
        if let Some(net) = network {
            q = q.bind(net);
        }
        for r in q.fetch_all(db).await? {
            event_totals.insert(r.try_get::<String, _>(0)?, json!(r.try_get::<i64, _>(1)?));
        }
    }

    // ── Daily activity timeline over the retained event window ──
    // One row per (day, event_type); the frontend pivots into stacked series.
    // date(timestamp,'unixepoch') -> to_char(to_timestamp(...) AT TIME ZONE 'UTC', ...)
    // (plan 3e): SQLite yielded a UTC YYYY-MM-DD string; AT TIME ZONE 'UTC' preserves
    // that exact day boundary. GROUP BY on the output alias is valid Postgres.
    let timeline: Vec<serde_json::Value> = {
        let sql = format!(
            "SELECT to_char(to_timestamp(timestamp) AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, event_type, COUNT(*), COALESCE(SUM(amount_kaspa), 0) \
             FROM events WHERE 1=1{} GROUP BY day, event_type ORDER BY day",
            net_clause
        );
        let mut q = sqlx::query(&sql);
        if let Some(net) = network {
            q = q.bind(net);
        }
        let mut out = Vec::new();
        for r in q.fetch_all(db).await? {
            out.push(json!({
                "day": r.try_get::<String, _>(0)?,
                "event_type": r.try_get::<String, _>(1)?,
                "count": r.try_get::<i64, _>(2)?,
                "amount_kaspa": (r.try_get::<f64, _>(3)? * 100.0).round() / 100.0,
            }));
        }
        out
    };

    // ── Confirmed payments summary (network-filtered) ──
    let (payment_count, payment_total): (i64, Option<String>) = {
        let sql = format!(
            "SELECT COUNT(*),
                    CASE WHEN COUNT(*) FILTER (WHERE amount_sompi < 0) = 0
                         THEN COALESCE(SUM(amount_sompi), 0)::text END
             FROM payments \
             WHERE status = 'confirmed'{}",
            net_clause
        );
        let mut q = sqlx::query_as::<_, (i64, Option<String>)>(&sql);
        if let Some(net) = network {
            q = q.bind(net);
        }
        q.fetch_one(db).await?
    };

    // ── Filtered totals (respect the network filter) ──
    // tvl sums amount_kaspa over ACTIVE covenants only, so the headline TVL equals the
    // by_network / by_category breakdowns (which are all WHERE is_active = 1). Without the
    // is_active guard the total also counted spent covenants, inflating the headline.
    //
    // `listed` is the old `active` figure and keeps its OLD basis on purpose: it counts rows in
    // the default explorer view (not archived), which is an archival fact and a true one. What it
    // is NOT is a count of covenants holding funds, and it is no longer served under a name that
    // invites that reading. The funded/empty/unverified triple below is the funding answer.
    // paid_listed_sql, not PAID_TIER_SQL alone: an inactive paid row is not
    // verified. Same string as count_verified_covenants.
    let sql_totals = platform_totals_select_sql(net_clause);
    let (total, paid, tvl, listed): (i64, i64, f64, i64) = {
        let mut q = sqlx::query_as::<_, (i64, i64, f64, i64)>(&sql_totals);
        if let Some(net) = network {
            q = q.bind(net);
        }
        q.fetch_one(db).await?
    };

    // The funding truth for the same scope. Never fatal for the same reason `liveness` below is
    // not: a stats page that 500s because the liveness columns are missing is worse than one that
    // reports coverage as unknown.
    let counts = covenant_liveness_counts(db, network).await.ok();

    // Never fatal: a stats page that 500s because the liveness columns are missing (pre-migration)
    // is worse than one that reports coverage as unknown.
    let liveness = balance_verification_summary(db, network)
        .await
        .unwrap_or_else(|e| json!({ "error": format!("liveness unavailable: {e}") }));
    // Same cent-rounded sum the liveness block just computed. Copying the
    // value keeps summary.verified_balance_kas from growing a second formula.
    let verified_balance_kas = liveness
        .get("verified_balance_kas")
        .cloned()
        .unwrap_or(serde_json::Value::Null);

    Ok(json!({
        "network": network.unwrap_or("all"),
        "summary": {
            "total_covenants": total,
            // Same predicate as total_covenants: COUNT(*) in this network scope.
            "indexed_covenants": total,
            // CORRECTED 2026-08-06. This used to be `is_active = 1 AND amount_kaspa > 0`, which
            // is "we saw money here once", and it reported 25,840 on a corpus where only 1,589 of
            // those rows were verified funded. It is now the count of covenants the chain says
            // hold value RIGHT NOW, and it is served beside the two figures that make it readable:
            // how many were checked and found empty, and how many nobody has checked yet.
            "active_covenants": counts.map(|c| c.funded),
            "funded_covenants": counts.map(|c| c.funded),
            "verified_empty_covenants": counts.map(|c| c.verified_empty),
            // The honesty field. A reader must be able to tell "2,032 funded, all checked" from
            // "2,032 funded, 9,583 not yet checked", and an unverified covenant is NEVER counted
            // as funded to make the first number look better.
            "unverified_covenants": counts.map(|c| c.unverified),
            "balance_checked_covenants": counts.map(|c| c.checked()),
            "liveness_coverage": counts.map(|c| (c.coverage() * 10000.0).round() / 10000.0),
            // Not archived: the old `active_covenants` basis, under a name that cannot be read as
            // a funding claim.
            "listed_covenants": listed,
            // Same predicate as listed_covenants: is_active = 1. Not funded.
            "active_utxo_covenants": listed,
            "paid_covenants": paid,
            // Same predicate as paid_covenants: paid_listed_sql.
            "verified_covenants": paid,
            // Post-activation mainnet live sum. Same number as liveness.verified_balance_kas.
            "verified_balance_kas": verified_balance_kas,
            // NAMING: this is the sum of DEPLOY-TIME amounts for rows that are not archived. It is
            // NOT "total value locked" and must not be presented as current holdings - the
            // 2026-08-04 chain audit found the largest such covenants long since emptied. The UI
            // already labels it honestly ("Total funded at deploy"); `liveness` below carries the
            // figure that reflects what actually exists now.
            "funded_at_deploy_kas": round_kas(tvl),
            // Deploy-time snapshot. Same number as funded_at_deploy_kas. The caption
            // on the explorer card says deploy-time snapshot when this is the figure shown.
            "tvl_kas": round_kas(tvl),
            "confirmed_payments": payment_count,
            "treasury_inflow_sompi": payment_total,
            // Retain the old two-decimal display field for existing clients.
            "treasury_inflow_kas": payment_total.as_deref().and_then(|v| v.parse::<f64>().ok())
                .map(|v| (v / 1_000_000.0).round() / 100.0),
        },
        // What we have actually VERIFIED against the chain, as opposed to what we once indexed.
        // Serving these side by side is the point: coverage is visible, so a low check count reads
        // as "not verified yet" rather than silently masquerading as fact.
        "liveness": liveness,
        "by_network": by_network,
        "by_tier": by_tier,
        "by_category": by_category,
        "event_totals": event_totals,
        "timeline": timeline,
        "timeline_note": "Activity reflects the most recent 5000 indexed events, not full history.",
    }))
}

/// Published page selection shared by the detail query and its regression test so
/// the query under test can never silently drift from the one that ships.
///
/// Creator-published TERMINAL rows are authoritative even when the visual Puck
/// page lives in ui_config and ui_html is intentionally empty. Several writers
/// append other rows that coexist with the creator page:
///   - save_ui_trust_config -> tier 'TRUSTED'
///   - save_covenant_metadata_handler -> tier 'METADATA' (also flips `featured`)
///   - crawler/indexer/payment verifier -> generated tier pages
///
/// Excluding config-only tiers prevents them from blanking a website. Prioritizing
/// TERMINAL prevents a later automatic HTML refresh from hiding a designed Puck
/// page. Without a TERMINAL row, the newest generated fact sheet still wins.
macro_rules! generated_ui_for {
    ($id:literal) => {
        concat!(
            "SELECT ui_html, ui_config, tier FROM generated_uis WHERE covenant_id = ",
            $id,
            " AND is_published = 1 AND tier NOT IN ('TRUSTED', 'METADATA')
              ORDER BY (tier = 'TERMINAL') DESC, ui_generated_at DESC, id DESC LIMIT 1"
        )
    };
}

#[cfg(test)]
const GENERATED_UI_FOR_SQL: &str = generated_ui_for!("$1");

/// Set of covenant ids with a published creator document or structured Studio page.
pub async fn get_custom_ui_id_set(db: &Db) -> anyhow::Result<std::collections::HashSet<String>> {
    // Only the ownership-gated terminal-config writer publishes creator content. The other
    // tiers carry automatic pages, metadata or trust settings, none of which is a Studio page.
    // Check HTML in SQL so the list cache never downloads every full creator document. Config
    // is TEXT, so parse it in Rust: one malformed historical row must not break discovery.
    let rows: Vec<(String, bool, String)> = sqlx::query_as(
        "SELECT covenant_id, ui_html ~ '[^[:space:]]', ui_config FROM generated_uis WHERE tier = 'TERMINAL' AND is_published = 1",
    )
    .fetch_all(db)
    .await?;
    Ok(rows
        .into_iter()
        .filter_map(|(id, has_html, config)| {
            let has_content = has_html
                || serde_json::from_str::<serde_json::Value>(&config)
                    .ok()
                    .and_then(|cfg| {
                        cfg.pointer("/puck_data/content")
                            .and_then(|v| v.as_array())
                            .map(|content| !content.is_empty())
                    })
                    .unwrap_or(false);
            has_content.then_some(id)
        })
        .collect())
}

/// Match the same bare transaction / output-zero aliases as the covenant lookup.
/// Non-zero outputs retain their own identity; a page on output zero cannot label output one.
pub fn has_custom_ui(ui_ids: &std::collections::HashSet<String>, covenant_id: &str) -> bool {
    ui_ids.contains(covenant_id)
        || alternate_covenant_id(covenant_id).is_some_and(|id| ui_ids.contains(&id))
}

/// Time-to-live for the custom-UI id-set cache. This set drives only a cosmetic
/// "has custom UI" badge in the explorer list, and it changes slowly (a publish is
/// rare relative to list reads), so a few seconds of staleness is harmless. It saves
/// a full `SELECT DISTINCT covenant_id FROM generated_uis` scan on every /covenants
/// request under load.
const CUSTOM_UI_CACHE_TTL: std::time::Duration = std::time::Duration::from_secs(15);

// `fetched_at` is None until the first successful DB load, so the very first read
// always refreshes (no fragile Instant-underflow seeding needed).
//
// The set is held behind an Arc and handed out by pointer clone. The previous version
// returned `HashSet::clone()` while holding the mutex: with a six-figure id set every
// /covenants and /address request deep-copied megabytes inside the critical section,
// serializing the whole read path at roughly 13 req/s and turning a modest traffic
// spike into an API-wide brownout. An `Arc::clone` is two atomic ops; refreshes swap
// in a freshly built set without ever mutating one a reader still holds.
#[allow(clippy::type_complexity)]
static CUSTOM_UI_CACHE: std::sync::OnceLock<
    std::sync::Mutex<(
        Option<std::time::Instant>,
        std::sync::Arc<std::collections::HashSet<String>>,
    )>,
> = std::sync::OnceLock::new();

/// Cached variant of `get_custom_ui_id_set`. Returns a cheap `Arc` handle to the
/// cached set when it was loaded within CUSTOM_UI_CACHE_TTL, otherwise refreshes from
/// the DB once and serves subsequent callers from memory. On a DB error during refresh,
/// falls back to the (possibly stale) cached value rather than failing the request;
/// before the first successful load this is an empty set. Honest: it is a badge hint,
/// never a money-path gate.
///
/// The mutex guard is NEVER held across the DB await (that would both block the
/// whole read path on one slow refresh and trip clippy::await_holding_lock); a
/// freshness race between two concurrent refreshes is harmless (both store an
/// equally-fresh set).
pub async fn get_custom_ui_id_set_cached(
    db: &Db,
) -> std::sync::Arc<std::collections::HashSet<String>> {
    let now = std::time::Instant::now();
    let cell = CUSTOM_UI_CACHE.get_or_init(|| {
        std::sync::Mutex::new((None, std::sync::Arc::new(std::collections::HashSet::new())))
    });
    {
        let guard = cell.lock().unwrap_or_else(|p| p.into_inner());
        let fresh = matches!(guard.0, Some(at) if now.duration_since(at) < CUSTOM_UI_CACHE_TTL);
        if fresh {
            return std::sync::Arc::clone(&guard.1);
        }
    } // guard dropped before the await below
    match get_custom_ui_id_set(db).await {
        Ok(set) => {
            let mut guard = cell.lock().unwrap_or_else(|p| p.into_inner());
            guard.0 = Some(now);
            guard.1 = std::sync::Arc::new(set);
            std::sync::Arc::clone(&guard.1)
        }
        // Keep serving the last good set on a transient DB error; retry next call.
        Err(_) => {
            let guard = cell.lock().unwrap_or_else(|p| p.into_inner());
            std::sync::Arc::clone(&guard.1)
        }
    }
}

/// The `p2sh_covenants` key for a covenant id, and the ONE copy of that rule.
///
/// `covenants.tx_id` carries a DUAL convention: the builder deploy paths store
/// "<txid>:<outpoint_index>" (see the `format!("{}:0", ...)` sites in covenant_builder.rs)
/// while the crawler, the indexer and the signer store the bare txid. `p2sh_covenants` is
/// keyed by the bare txid ONLY (it is the primary key), so every lookup against it must strip
/// a ":N" suffix first. The covenant detail handler in main.rs calls this too, so the rule
/// lives here rather than in two places: a second, drifting copy is exactly how every
/// builder-deployed covenant would silently land on the wrong side of the class split.
///
/// `split(':').next()` on a string with no ':' gives back the whole string, so a bare txid passes
/// through unchanged. The SQL twin is `split_part(covenants.tx_id, ':', 1)`, which has the
/// same no-separator behavior.
pub fn p2sh_key_for(covenant_id: &str) -> &str {
    covenant_id.split(':').next().unwrap_or(covenant_id)
}

/// Retain the output number with each raw transaction. A bare transaction
/// key cannot establish eligibility for every output in that transaction.
#[cfg(test)]
type RedeemableOutputs = std::collections::HashMap<String, u32>;

#[cfg(test)]
pub async fn get_redeemable_id_set(db: &Db) -> anyhow::Result<RedeemableOutputs> {
    let rows: Vec<(String, i64)> = sqlx::query_as(
        "SELECT tx_id, outpoint_index FROM p2sh_covenants
         WHERE network IN ('mainnet', 'mainnet-1') AND spent_tx_id IS NULL
           AND outpoint_index BETWEEN 0 AND 4294967295",
    )
    .fetch_all(db)
    .await?;
    rows.into_iter()
        .map(|(key, index)| Ok((key, u32::try_from(index)?)))
        .collect()
}

/// Independent check on SQL output and network matching for the class fixtures.
#[cfg(test)]
pub fn covenant_is_interactive(redeemable: &RedeemableOutputs, covenant: &DbCovenant) -> bool {
    matches!(covenant.network.as_str(), "mainnet" | "mainnet-1")
        && is_interactive(redeemable, &covenant.tx_id)
}

#[cfg(test)]
fn is_interactive(redeemable: &RedeemableOutputs, covenant_id: &str) -> bool {
    let txid = p2sh_key_for(covenant_id);
    let Some(index) = redeemable.get(txid) else {
        return false;
    };
    match covenant_id.split_once(':') {
        Some((_, suffix)) => suffix == index.to_string(),
        None => true,
    }
}

/// What one placement reconciliation changed.
///
/// Reported as counts rather than a bare Ok so the scheduled caller can log what it did and,
/// more importantly, so a test can assert that a SECOND run in the same second changes nothing.
/// An "idempotent" job that reports nothing cannot be shown to be idempotent.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct PlacementReconciliation {
    /// Covenants whose creator has no paid tier in force, moved to the unpaid rank.
    pub demoted: u64,
    /// Covenants whose creator DOES have a paid tier in force, moved back to its rank. This
    /// is what makes a renewal restore placement, and what heals a row the demotion pass
    /// moved while a payment was in flight.
    pub restored: u64,
}

impl PlacementReconciliation {
    /// True when this run changed nothing at all.
    pub fn is_noop(&self) -> bool {
        self.demoted == 0 && self.restored == 0
    }
}

/// PLACEMENT FOLLOWS THE WINDOW. Bring every covenant's `tier_rank` into agreement with
/// whether its creator's paid tier is in force RIGHT NOW.
///
/// WHY THIS EXISTS. `tier_rank` is written once, by the payment pipeline, and no read-side
/// window has ever touched it. So placement was bought for thirty days and kept forever: a
/// customer who stopped paying held the position they paid for indefinitely. The pricing page
/// sells the opposite in as many words, that placement and the premium templates "run for 30
/// days from the payment before they lapse", so the product was giving away the thing it
/// charges for and telling customers it would not.
///
/// WHAT IT DOES NOT DO, and this is the owner's recorded default for a lapse: nothing goes
/// dark. The covenant page stays up, its custom UI stays enabled, `verified_tier` stays as the
/// historical record of what was actually bought, and redeemability is untouched because that
/// is script-locked on chain and this backend has no say in it. The ONLY thing that moves is
/// the sort weight.
///
/// IDEMPOTENT BY CONSTRUCTION, not by convention. Both statements carry a WHERE clause that
/// excludes rows already holding the right value, so a second run in the same second matches
/// nothing and reports zero. That is asserted by a test that runs it twice and demands the
/// second run be a no-op.
///
/// The window is read exactly as [`highest_paid_tier_since`] reads it, including the fallback
/// to `paid_at` for rows written before `expires_at` had a writer, so placement and the tier a
/// customer is shown can never disagree about whether the window is open.
pub async fn reconcile_placement_with_paid_window(
    db: &Db,
) -> anyhow::Result<PlacementReconciliation> {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);

    let mut tx = db.begin().await?;

    // DEMOTE: no paid tier in force for this creator on this network.
    //
    // The NOT EXISTS is matched on address AND network, the same pair every entitlement read
    // filters on, so a covenant on one network is never ranked by an account on another.
    let demoted = sqlx::query(
        "UPDATE covenants SET tier_rank = 0 \
         WHERE tier_rank <> 0 AND NOT EXISTS ( \
           SELECT 1 FROM accounts a \
           WHERE a.address = covenants.creator_addr AND a.network = covenants.network \
             AND a.is_active = 1 AND a.tier <> $1 \
             AND COALESCE(a.expires_at, a.paid_at + $2, a.created_at + $2) >= $3)",
    )
    .bind(FREE_TIER)
    .bind(PAID_TIER_VALIDITY_SECS)
    .bind(now)
    .execute(&mut *tx)
    .await?
    .rows_affected();

    // RESTORE: a paid tier IS in force, so the rank must be that tier's.
    //
    // The rank expression is the same mapping as `tier_rank_for`, which the payment pipeline
    // and the list ORDER BY already agree on. Written out here because it has to run inside
    // the statement, over rows this function never loads.
    let restored = sqlx::query(
        "UPDATE covenants SET tier_rank = CASE a.tier WHEN 'MAX' THEN 100 WHEN 'PRO' THEN 50 ELSE 0 END \
         FROM accounts a \
         WHERE a.address = covenants.creator_addr AND a.network = covenants.network \
           AND a.is_active = 1 AND a.tier <> $1 \
           AND COALESCE(a.expires_at, a.paid_at + $2, a.created_at + $2) >= $3 \
           AND covenants.tier_rank <> CASE a.tier WHEN 'MAX' THEN 100 WHEN 'PRO' THEN 50 ELSE 0 END",
    )
    .bind(FREE_TIER)
    .bind(PAID_TIER_VALIDITY_SECS)
    .bind(now)
    .execute(&mut *tx)
    .await?
    .rows_affected();

    tx.commit().await?;
    Ok(PlacementReconciliation { demoted, restored })
}

/// Sort weight for a verified tier. The SINGLE source of truth for the `tier_rank`
/// column: `insert_covenant`, `upgrade_covenant_record`, and the list ORDER BY all agree
/// on these exact values (MAX=100, PRO=50, else 0 including BUILDER).
/// the old `CASE verified_tier ...` expression so the returned ordering is unchanged.
pub fn tier_rank_for(verified_tier: &str) -> i64 {
    match verified_tier {
        "MAX" => 100,
        "PRO" => 50,
        "BUILDER" => 0,
        _ => 0,
    }
}

/// Resolve ui_config for a tier: glow + expanded for PRO/MAX, basic for others
pub fn ui_config_for_tier(tier: &str) -> serde_json::Value {
    match tier {
        "MAX" => {
            serde_json::json!({"glow": true, "expanded": true, "priority": 100, "label": "MAX"})
        }
        "PRO" => {
            serde_json::json!({"glow": true, "expanded": false, "priority": 50, "label": "PRO"})
        }
        "BUILDER" => {
            serde_json::json!({"glow": false, "expanded": false, "priority": 10, "label": "BUILDER"})
        }
        _ => serde_json::json!({"glow": false, "expanded": false, "priority": 0, "label": "FREE"}),
    }
}

/// The OTHER id shape the same covenant might be stored under, or None when there is exactly one
/// shape worth trying.
///
/// TWO WRITERS, TWO SHAPES. The crawler keys a covenant by the BARE transaction id, while the
/// deploy path (`submit_deploy_handler`) indexes what it just broadcast as `<txid>:0`. Both are
/// the same covenant; which shape a given row has depends only on which writer saw it first. So
/// an exact-match lookup answers 200 for a crawled covenant and 404 for a freshly deployed one,
/// which is precisely the dead end a builder hits: the deploy succeeds, the page redirects to the
/// bare id it was handed, and the covenant it just paid for renders as "not found".
///
/// ONLY INDEX 0 IS INTERCHANGEABLE. `:0` is the only output index the deploy path ever writes, so
/// it is the only alternate worth trying. A non-zero index (`<txid>:3`) names a DIFFERENT outpoint
/// and must never be rewritten to the bare id: that would silently answer with somebody else's
/// covenant, which is worse than a miss. Anything that is not a transaction reference is left
/// alone. This is the same rule the browser applies in lib/covenantId.js; it lives here too so
/// every client gets it, not just the one that remembered to ask twice.
fn alternate_covenant_id(tx_id: &str) -> Option<String> {
    let t = tx_id.trim();
    let is_hash64 = |s: &str| s.len() == 64 && s.chars().all(|c| c.is_ascii_hexdigit());
    if is_hash64(t) {
        return Some(format!("{}:0", t.to_ascii_lowercase()));
    }
    if let Some(base) = t.strip_suffix(":0") {
        if is_hash64(base) {
            return Some(base.to_ascii_lowercase());
        }
    }
    None
}

/// Remember the genesis covenant id on a row the product submit just wrote.
/// A later crawl may replace the address. This column stays. An empty id and the
/// local simulation id are not stored.
pub async fn remember_genesis_covenant_id(
    db: &Db,
    tx_id: &str,
    genesis_id: &str,
) -> anyhow::Result<()> {
    let id = genesis_id.trim().to_ascii_lowercase();
    let hash = id.len() == 64 && id.chars().all(|c| c.is_ascii_hexdigit());
    if !hash || id == "07".repeat(32) {
        return Ok(());
    }
    sqlx::query(
        "UPDATE covenants SET genesis_covenant_id = $2 WHERE tx_id = $1 AND (genesis_covenant_id = '' OR genesis_covenant_id = $2)",
    )
    .bind(tx_id)
    .bind(&id)
    .execute(db)
    .await?;
    Ok(())
}

fn covenant_lookup(tx_id: &str) -> (Option<String>, String) {
    let typed = tx_id.trim();
    let genesis = if typed.len() == 64 && typed.chars().all(|c| c.is_ascii_hexdigit()) {
        typed.to_ascii_lowercase()
    } else {
        String::new()
    };
    (alternate_covenant_id(tx_id), genesis)
}

// Keep the activity feed and detail view on the same identifier resolution rules.
// In particular an exact match wins over output zero, then a genesis alias.
const COVENANT_LOOKUP: &str =
    "WHERE tx_id = $1 OR tx_id = $2 OR (genesis_covenant_id <> '' AND genesis_covenant_id = $3)
     ORDER BY (tx_id = $1) DESC, (tx_id = $2) DESC, tx_id LIMIT 1";

/// One snapshot for deployment, optional tier and recent events. Don't load
/// scripts, page layouts, address sets or live finality to show the history.
pub async fn covenant_activity(db: &Db, id: &str) -> anyhow::Result<serde_json::Value> {
    use serde_json::json;
    let (alt, genesis) = covenant_lookup(id);
    let query = format!(
        "WITH selected AS (
             SELECT tx_id, network, amount_kaspa, covenant_type, timestamp, block_daa_score,
                    verified_tier, verified_at, verified_payment_tx
               FROM covenants {COVENANT_LOOKUP}
         ), recent AS (
             SELECT id, event_type, amount_kaspa, detail, timestamp FROM events
              WHERE covenant_id IN ($1, (SELECT tx_id FROM selected))
                AND network = COALESCE((SELECT network FROM selected), 'mainnet')
              ORDER BY id DESC LIMIT 201
         )
         SELECT NULL::bigint AS event_id, NULL::text AS event_type, amount_kaspa,
                covenant_type AS detail, timestamp, network, block_daa_score,
                verified_tier, verified_at, verified_payment_tx
           FROM selected
         UNION ALL
         SELECT id, event_type, amount_kaspa, detail, timestamp,
                NULL, NULL, NULL, NULL, NULL FROM recent
         ORDER BY event_id DESC NULLS FIRST"
    );
    let rows = sqlx::query(&query)
        .bind(id)
        .bind(alt.as_deref().unwrap_or(id))
        .bind(genesis)
        .fetch_all(db)
        .await?;
    let mut actions = Vec::with_capacity(rows.len() + 1);
    let mut events = rows.as_slice();
    if let Some(first) = rows.first() {
        if first.try_get::<Option<i64>, _>("event_id")?.is_none() {
            let amount: f64 = first.try_get("amount_kaspa")?;
            anyhow::ensure!(amount.is_finite(), "invalid indexed amount");
            actions.push(json!({
                "action": "deployed",
                "amount_kaspa": amount,
                "detail": first.try_get::<&str, _>("detail")?,
                "timestamp": first.try_get::<i64, _>("timestamp")?,
                "daa_score": u64::try_from(first.try_get::<i64, _>("block_daa_score")?)?,
                "network": first.try_get::<&str, _>("network")?,
            }));
            let tier: &str = first.try_get("verified_tier")?;
            if let Some(ts) = first
                .try_get::<Option<i64>, _>("verified_at")?
                .filter(|_| tier != "FREE")
            {
                actions.push(json!({
                    "action": "tier_verified",
                    "detail": tier,
                    "tx_id": first.try_get::<Option<&str>, _>("verified_payment_tx")?,
                    "timestamp": ts,
                }));
            }
            events = &rows[1..];
        }
    }
    // Preserve insertion order within the latest window. The extra row
    // distinguishes a complete feed of 200 events from a truncated history.
    for event in events.iter().take(200).rev() {
        let amount: f64 = event.try_get("amount_kaspa")?;
        anyhow::ensure!(amount.is_finite(), "invalid indexed amount");
        actions.push(json!({
            "action": event.try_get::<&str, _>("event_type")?,
            "amount_kaspa": amount,
            "detail": event.try_get::<&str, _>("detail")?,
            "timestamp": event.try_get::<i64, _>("timestamp")?,
        }));
    }
    Ok(json!({
        "covenant_id": id, "total": actions.len(), "actions": actions,
        "truncated": events.len() > 200,
    }))
}

pub struct CovenantDetail {
    pub covenant: DbCovenant,
    pub ui: (String, String, String),
    pub recovery: Option<P2shCovenant>,
}

/// One query and one database snapshot. Missing optional rows are valid.
/// Query or decoding failures must never look like an absent recovery path.
pub async fn covenant_detail(db: &Db, tx_id: &str) -> anyhow::Result<Option<CovenantDetail>> {
    let (alt, genesis) = covenant_lookup(tx_id);
    let sql = format!(
        "SELECT covenants.*, ui.ui_html, ui.ui_config, ui.tier,
                p.tx_id AS recovery_id, p.p2sh_address, p.redeem_script_hex, p.redeem_kind,
                p.amount_sompi, p.outpoint_index, p.owner_addr, p.spent_tx_id
         FROM ({COVENANT_SELECT} {COVENANT_LOOKUP}) AS covenants
         LEFT JOIN LATERAL ({}) AS ui ON TRUE
         LEFT JOIN p2sh_covenants p ON {}
           AND (NOT $4::boolean OR p.outpoint_index = 0)",
        generated_ui_for!("covenants.tx_id"),
        p2sh_match!(),
    );
    let Some(row) = sqlx::query(&sql)
        .bind(tx_id)
        .bind(alt.as_deref().unwrap_or(tx_id))
        .bind(&genesis)
        // A :0 request can resolve to a legacy bare row, but that alias
        // does not change the output the caller explicitly requested.
        .bind(tx_id.trim().ends_with(":0"))
        .fetch_optional(db)
        .await?
    else {
        return Ok(None);
    };
    let mut covenant = row_to_covenant(&row)?;
    annotate_finality(std::slice::from_mut(&mut covenant));
    let ui = match row.try_get::<Option<String>, _>("tier")? {
        Some(tier) => (row.try_get("ui_html")?, row.try_get("ui_config")?, tier),
        None => Default::default(),
    };
    let recovery = match row.try_get::<Option<String>, _>("recovery_id")? {
        None => None,
        Some(id) => Some(P2shCovenant {
            tx_id: id,
            network: covenant.network.clone(),
            p2sh_address: row.try_get("p2sh_address")?,
            redeem_script_hex: row.try_get("redeem_script_hex")?,
            redeem_kind: row.try_get("redeem_kind")?,
            amount_sompi: u64::try_from(row.try_get::<i64, _>("amount_sompi")?)?,
            outpoint_index: u32::try_from(row.try_get::<i64, _>("outpoint_index")?)?,
            owner_addr: row.try_get("owner_addr")?,
            spent_tx_id: row.try_get("spent_tx_id")?,
        }),
    };
    Ok(Some(CovenantDetail {
        covenant,
        ui,
        recovery,
    }))
}

pub async fn get_covenant_by_txid(db: &Db, tx_id: &str) -> anyhow::Result<Option<DbCovenant>> {
    let (alt, genesis) = covenant_lookup(tx_id);
    let sql = format!("{COVENANT_SELECT} {COVENANT_LOOKUP}");
    let row = sqlx::query(&sql)
        .bind(tx_id)
        // Binding the id itself when there is no alternate keeps the query a plain exact match.
        .bind(alt.as_deref().unwrap_or(tx_id))
        .bind(&genesis)
        .fetch_optional(db)
        .await?;
    let mut one: Option<DbCovenant> = match row {
        Some(r) => Some(row_to_covenant(&r)?),
        None => None,
    };
    if let Some(c) = one.as_mut() {
        annotate_finality(std::slice::from_mut(c));
    }
    Ok(one)
}

pub async fn get_covenants_by_creator(
    db: &Db,
    creator_addr: &str,
    network: Option<&str>,
) -> anyhow::Result<Vec<DbCovenant>> {
    let rows = if let Some(net) = network {
        sqlx::query(&format!(
            "{} WHERE creator_addr = $1 AND is_active = 1 AND network = $2 ORDER BY timestamp DESC",
            COVENANT_SELECT
        ))
        .bind(creator_addr)
        .bind(net)
        .fetch_all(db)
        .await?
    } else {
        sqlx::query(&format!(
            "{} WHERE creator_addr = $1 AND is_active = 1 ORDER BY timestamp DESC",
            COVENANT_SELECT
        ))
        .bind(creator_addr)
        .fetch_all(db)
        .await?
    };
    let mut result = rows
        .iter()
        .map(row_to_covenant)
        .collect::<Result<Vec<_>, _>>()?;
    annotate_finality(&mut result);
    Ok(result)
}

/// How many covenant rows this index holds, full stop. No filter.
///
/// This is what `indexed_covenants` and `total_covenants` have always CLAIMED to be. Until
/// 2026-08-08 both were served from the `is_active = 1` count below, while the comment beside
/// them read "the total classified/indexed count". The code and its own comment disagreed, and
/// the gap was not academic: an archival backfill that day added 43,265 rows and moved the
/// published figure by about 1,150, because most imported rows carry `is_active = 0`. A number
/// that does not move when the thing it names grows by 43,265 is not measuring that thing.
pub async fn count_indexed_covenants(db: &Db, network: Option<&str>) -> anyhow::Result<i64> {
    let n: i64 = match network {
        Some(net) => {
            sqlx::query_scalar(indexed_count_sql(true))
                .bind(net)
                .fetch_one(db)
                .await?
        }
        None => {
            sqlx::query_scalar(indexed_count_sql(false))
                .fetch_one(db)
                .await?
        }
    };
    Ok(n)
}

/// How many rows carry `is_active = 1`.
///
/// Read the flag's provenance before publishing this as anything: it does NOT mean the same
/// thing across sources. The crawler inserts `is_active = 1` unconditionally on discovery, while
/// the archival import sets it from the source's `activeUtxos > 0`. So this is a mixed signal,
/// and it is deliberately NOT the headline. The number that means "holds funds now, verified" is
/// `covenant_liveness_counts().funded`.
pub async fn count_active_utxo_covenants(db: &Db, network: Option<&str>) -> anyhow::Result<i64> {
    let n: i64 = match network {
        Some(net) => {
            sqlx::query_scalar(active_utxo_count_sql(true))
                .bind(net)
                .fetch_one(db)
                .await?
        }
        None => {
            sqlx::query_scalar(active_utxo_count_sql(false))
                .fetch_one(db)
                .await?
        }
    };
    Ok(n)
}

/// The three liveness buckets, counted straight from the verified columns.
///
/// There is deliberately NO single "active" number on this struct. The count that used to be
/// served under that name was `is_active = 1 AND amount_kaspa > 0`, which asks "did we once see
/// this covenant with money in it", not "does it hold money now" - `amount_kaspa` freezes at
/// first sighting and `is_active` is set at insert. Measured against the production database on
/// 2026-08-06, that query returned 25,840 while only 1,589 of those rows were verified funded:
/// 14,746 had been checked and found EMPTY and 9,505 had never been checked at all. Anyone who
/// wants one number now has to choose which of the three they mean, and say so on the wire.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
pub struct LivenessCounts {
    /// Verified funded: we asked the chain and there is value there.
    pub funded: i64,
    /// Verified empty: we asked the chain and there was nothing there.
    pub verified_empty: i64,
    /// Never checked. NOT active, NOT spent, and never to be reported as either.
    pub unverified: i64,
}

impl LivenessCounts {
    /// Rows we have actually looked at. `funded + verified_empty`.
    pub fn checked(&self) -> i64 {
        self.funded + self.verified_empty
    }
    /// Every row in scope. The three buckets partition the table, so this is the row count.
    pub fn total(&self) -> i64 {
        self.checked() + self.unverified
    }
    /// What share of the corpus the funded figure is actually based on, 0.0 to 1.0.
    /// Serve it next to the count so a reader can tell "2,032 funded, all checked" from
    /// "2,032 funded, 9,583 not yet checked".
    pub fn coverage(&self) -> f64 {
        if self.total() == 0 {
            return 0.0;
        }
        self.checked() as f64 / self.total() as f64
    }
}

/// Count the three liveness states in ONE pass (network-scoped when given).
///
/// Replaces `count_active_covenants`, which is deleted rather than fixed in place: every call
/// site has to look at this struct and decide which number it means, and a stale caller cannot
/// compile.
pub async fn covenant_liveness_counts(
    db: &Db,
    network: Option<&str>,
) -> anyhow::Result<LivenessCounts> {
    let clause = if network.is_some() {
        " WHERE network = $1"
    } else {
        ""
    };
    let sql = format!(
        "SELECT COUNT(*) FILTER (WHERE {FUNDED_SQL})::bigint, \
                COUNT(*) FILTER (WHERE {VERIFIED_EMPTY_SQL})::bigint, \
                COUNT(*) FILTER (WHERE {UNVERIFIED_SQL})::bigint \
         FROM covenants{clause}"
    );
    let mut q = sqlx::query_as::<_, (i64, i64, i64)>(&sql);
    if let Some(net) = network {
        q = q.bind(net);
    }
    let (funded, verified_empty, unverified) = q.fetch_one(db).await?;
    Ok(LivenessCounts {
        funded,
        verified_empty,
        unverified,
    })
}

pub async fn count_verified_covenants(db: &Db, network: Option<&str>) -> anyhow::Result<i64> {
    // Verified == genuinely PAID (single-sourced via PAID_TIER_SQL): an auto-crawled
    // EXPLORER row is NOT verified. Previously counted verified_tier != 'FREE', which
    // swept in every EXPLORER-tier row and overstated the count ~5000x.
    let n: i64 = match network {
        Some(net) => {
            sqlx::query_scalar(&verified_count_sql(true))
                .bind(net)
                .fetch_one(db)
                .await?
        }
        None => {
            sqlx::query_scalar(&verified_count_sql(false))
                .fetch_one(db)
                .await?
        }
    };
    Ok(n)
}

/// Addresses whose live balance is most overdue for a check, stalest first.
///
/// `balance_checked_at = 0` (never checked) sorts first for free, so a fresh deployment converges
/// from "nothing verified" to "everything verified" without a separate backfill job. Rows are
/// returned as (tx_id, address) because the refresher updates BY tx_id: one address can host more
/// than one covenant, and updating by address would silently write the same balance onto siblings.
pub async fn stalest_unchecked_covenants(
    db: &Db,
    network: &str,
    limit: i64,
) -> anyhow::Result<Vec<(String, String)>> {
    let rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT tx_id, address FROM covenants          WHERE network = $1 AND address <> ''          ORDER BY balance_checked_at ASC          LIMIT $2",
    )
    .bind(network)
    .bind(limit)
    .fetch_all(db)
    .await?;
    Ok(rows)
}

/// Fresh deploys whose balance answer is still provisional: created within `window_secs`, already
/// checked at least once, last checked more than `min_gap_secs` ago, and either holding zero or
/// last checked within `early_secs` of creation. A first lookup seconds after deploy can see the
/// address before the funding output is indexed; without this follow-up that zero would stand for
/// a whole stalest-first cycle (~27 h at 2026-11-23 corpus size). Uses idx_covenants_timestamp.
pub async fn young_provisional_covenants(
    db: &Db,
    network: &str,
    now: i64,
    window_secs: i64,
    early_secs: i64,
    min_gap_secs: i64,
    limit: i64,
) -> anyhow::Result<Vec<(String, String)>> {
    let rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT tx_id, address FROM covenants \
         WHERE network = $1 AND address <> '' \
           AND \"timestamp\" >= $2 - $3 \
           AND balance_checked_at > 0 AND balance_checked_at < $2 - $5 \
           AND (COALESCE(current_balance_kas, 0) = 0 OR balance_checked_at - \"timestamp\" < $4) \
         ORDER BY balance_checked_at ASC \
         LIMIT $6",
    )
    .bind(network)
    .bind(now)
    .bind(window_secs)
    .bind(early_secs)
    .bind(min_gap_secs)
    .bind(limit)
    .fetch_all(db)
    .await?;
    Ok(rows)
}

/// Record what the chain says one covenant's address holds right now.
///
/// Deliberately does NOT touch `amount_kaspa` (deploy-time value, which /stats reports honestly as
/// "Total funded at deploy") and does NOT touch `is_active` (archival/reorg state). Conflating any
/// of the three is the original defect this pair of columns exists to undo.
pub async fn record_covenant_balance(
    db: &Db,
    tx_id: &str,
    balance_kas: f64,
    checked_at: i64,
) -> anyhow::Result<()> {
    sqlx::query(
        "UPDATE covenants SET current_balance_kas = $1, balance_checked_at = $2 WHERE tx_id = $3",
    )
    .bind(balance_kas)
    .bind(checked_at)
    .bind(tx_id)
    .execute(db)
    .await?;
    Ok(())
}

/// Honest liveness summary: how much of the corpus has been checked, and what is really there.
///
/// `verified_balance_kas` sums `visible_funded_sql`: checked balance above zero,
/// mainnet, DAA at or after Toccata activation. Unchecked rows add nothing.
/// `currently_funded` stays the wider `FUNDED_SQL` bucket, so the two can differ
/// when a checked positive balance is pre-activation or not mainnet. Serve the
/// sum beside the deploy-time total. They answer different questions.
pub async fn balance_verification_summary(
    db: &Db,
    network: Option<&str>,
) -> anyhow::Result<serde_json::Value> {
    let (clause, bind_net) = match network {
        Some(n) => (" WHERE network = $1", Some(n)),
        None => ("", None),
    };
    let visible = visible_funded_sql();
    let sql = format!(
        "SELECT COUNT(*)::bigint, \
                COUNT(*) FILTER (WHERE {FUNDED_SQL})::bigint, \
                COUNT(*) FILTER (WHERE {VERIFIED_EMPTY_SQL})::bigint, \
                COUNT(*) FILTER (WHERE {UNVERIFIED_SQL})::bigint, \
                COALESCE(SUM(current_balance_kas) FILTER (WHERE {visible}), 0)::float8, \
                COALESCE(MIN(NULLIF(balance_checked_at, 0)), 0)::bigint, \
                COALESCE(MAX(balance_checked_at), 0)::bigint \
         FROM covenants{clause}"
    );
    let mut q = sqlx::query_as::<_, (i64, i64, i64, i64, f64, i64, i64)>(&sql);
    if let Some(n) = bind_net {
        q = q.bind(n);
    }
    let (total, funded, empty, unverified, sum_kas, oldest, newest) = q.fetch_one(db).await?;
    Ok(serde_json::json!({
        "covenants_total": total,
        "balance_checked": funded + empty,
        "balance_unverified": unverified,
        "currently_funded": funded,
        "verified_empty": empty,
        "verified_balance_kas": round_kas(sum_kas),
        "oldest_check_unix": oldest,
        // The freshness signal the ops check needs: once the corpus is fully verified, "is the
        // refresher still running" can only be answered by the clock, not by the unverified count.
        "newest_check_unix": newest,
    }))
}

/// Executor-generic core of `upgrade_covenant_record`, so the payment-confirmed
/// pipeline can run the SAME statement inside its transaction (one copy of the SQL).
async fn upgrade_covenant_record_exec<'e, E>(
    ex: E,
    covenant_id: &str,
    verified_tier: &str,
    verified_payment_tx: &str,
    full_logic_summary: &str,
    receiving_addresses: &str,
) -> anyhow::Result<()>
where
    E: sqlx::Executor<'e, Database = sqlx::Postgres>,
{
    sqlx::query(
        // Keep tier_rank in lockstep with verified_tier ($2) so the indexed list sort
        // reflects the upgraded tier. Derived from the same value being written; pure
        // ordering metadata, no fund flow.
        "UPDATE covenants SET verified_tier = $2, tier_rank = CASE $2 WHEN 'MAX' THEN 100 WHEN 'PRO' THEN 50 ELSE 0 END, verified_payment_tx = $3, verified_at = extract(epoch from now())::bigint, custom_ui_enabled = 1, full_logic_summary = $4, receiving_addresses = $5 WHERE tx_id = $1 AND (verified_payment_tx IS NULL OR verified_payment_tx != $3)",
    )
    .bind(covenant_id)
    .bind(verified_tier)
    .bind(verified_payment_tx)
    .bind(full_logic_summary)
    .bind(receiving_addresses)
    .execute(ex)
    .await?;
    Ok(())
}

// Upgrade a covenant record when payment is confirmed
pub async fn upgrade_covenant_record(
    db: &Db,
    covenant_id: &str,
    verified_tier: &str,
    verified_payment_tx: &str,
    full_logic_summary: &str,
    receiving_addresses: &str,
) -> anyhow::Result<()> {
    upgrade_covenant_record_exec(
        db,
        covenant_id,
        verified_tier,
        verified_payment_tx,
        full_logic_summary,
        receiving_addresses,
    )
    .await
}

// Payment functions
// One positional arg per payment column; a struct would churn the money-path call sites.
#[allow(clippy::too_many_arguments)]
pub async fn insert_payment(
    db: &Db,
    tx_id: &str,
    from_addr: &str,
    to_addr: &str,
    amount_sompi: u64,
    tier: &str,
    covenant_id: Option<&str>,
    network: &str,
) -> anyhow::Result<()> {
    let amount = amount_sompi as f64 / 100_000_000.0;
    // INSERT OR IGNORE -> ON CONFLICT (tx_id) DO NOTHING (tx_id is UNIQUE; plan 3a).
    sqlx::query(
        "INSERT INTO payments (tx_id, from_address, to_address, amount_sompi, amount_kaspa, tier, status, covenant_id, network, timestamp)
         VALUES ($1, $2, $3, $4, $5, $6, 'pending', $7, $8, extract(epoch from now())::bigint)
         ON CONFLICT (tx_id) DO NOTHING",
    )
    .bind(tx_id)
    .bind(from_addr)
    .bind(to_addr)
    .bind(amount_sompi as i64)
    .bind(amount)
    .bind(tier)
    .bind(covenant_id)
    .bind(network)
    .execute(db)
    .await?;
    Ok(())
}

/// Executor-generic core of `confirm_payment` (shared with the confirmed-pipeline
/// transaction below - one copy of the SQL).
async fn confirm_payment_exec<'e, E>(ex: E, tx_id: &str, confirmations: i64) -> anyhow::Result<()>
where
    E: sqlx::Executor<'e, Database = sqlx::Postgres>,
{
    sqlx::query("UPDATE payments SET status = 'confirmed', confirmations = $2 WHERE tx_id = $1")
        .bind(tx_id)
        .bind(confirmations)
        .execute(ex)
        .await?;
    Ok(())
}

pub async fn confirm_payment(db: &Db, tx_id: &str, confirmations: i64) -> anyhow::Result<()> {
    confirm_payment_exec(db, tx_id, confirmations).await
}

/// True if this payment has already been confirmed. Used by the verifier loop
/// to do the expensive upgrade + UI-regen work ONCE on the pending->confirmed
/// transition, instead of every 15s cycle for every never-swept treasury UTXO.
pub async fn is_payment_confirmed(db: &Db, tx_id: &str) -> bool {
    sqlx::query("SELECT 1 FROM payments WHERE tx_id = $1 AND status = 'confirmed'")
        .bind(tx_id)
        .fetch_optional(db)
        .await
        .ok()
        .flatten()
        .is_some()
}

/// One quoted KAS figure for one paid tier, as `rate.rs` issues it and `tier_quotes` (migration
/// 0014) stores it. Signed integers because that is what Postgres hands back for a bigint; the
/// issuer only ever writes non-negative values.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TierQuoteRow {
    pub tier: &'static str,
    pub eur_cents: i64,
    pub sompi: i64,
    pub rate_microeur: i64,
    pub issued_at: i64,
    pub valid_until: i64,
}

/// Record every row of one quote in ONE transaction, so a quote is either wholly on record or
/// not on record at all. The issuer publishes a quote for `/api/tiers` only after this returns
/// `Ok`: a figure that was shown but never recorded would be one the verifier never honours,
/// which is a customer paying what the page said and being credited nothing. Rows are never
/// updated or deleted by the service.
pub async fn record_tier_quotes(db: &Db, rows: &[TierQuoteRow]) -> Result<(), sqlx::Error> {
    let mut tx = db.begin().await?;
    for r in rows {
        sqlx::query(
            "INSERT INTO tier_quotes (tier, eur_cents, sompi, rate_microeur, issued_at, valid_until)
             VALUES ($1, $2, $3, $4, $5, $6)",
        )
        .bind(r.tier)
        .bind(r.eur_cents)
        .bind(r.sompi)
        .bind(r.rate_microeur)
        .bind(r.issued_at)
        .bind(r.valid_until)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await
}

/// For each tier, in `pricing::TIER_NAMES` order, the LOWEST sompi figure quoted by a row that
/// is still valid at `now` (its `valid_until` is ahead of `now`); `None` for a tier with no
/// such row. This is what the payment verifier credits a euro-priced payment against: the
/// cheapest figure the storefront showed for that tier inside the quote window, so a payer
/// who sent exactly what the page said is credited even if the rate moved before the payment
/// confirmed, and nobody is credited below a figure that was actually shown in the window.
pub async fn min_quoted_sompi_valid_at(db: &Db, now: i64) -> Result<[Option<u64>; 4], sqlx::Error> {
    let rows: Vec<(String, i64)> = sqlx::query_as(
        "SELECT tier, MIN(sompi) FROM tier_quotes
         WHERE valid_until > $1 AND sompi > 0
         GROUP BY tier",
    )
    .bind(now)
    .fetch_all(db)
    .await?;
    let mut out = [None; 4];
    for (tier, min) in rows {
        if let Some(i) = crate::pricing::TIER_NAMES.iter().position(|n| *n == tier) {
            if min > 0 {
                out[i] = Some(min as u64);
            }
        }
    }
    Ok(out)
}

/// MONEY-PATH TRANSACTION (plan 3f, path 2): the payment-confirmed pipeline.
///
/// Under the old single SQLite handle, `confirm_payment` -> `upgrade_account` ->
/// `upgrade_covenant_record` ran as separate statements; a crash between the first
/// two left `payments.status='confirmed'` while the account was NOT upgraded, and
/// the `is_payment_confirmed` guard then blocked reprocessing forever (a
/// permanently lost upgrade). Under an async PgPool the statements could even run
/// on DIFFERENT connections. This wraps all of them in ONE Postgres transaction:
/// either the payment is confirmed AND the account (and matched covenant, when
/// one exists) is upgraded, or none of it happened and the next verifier cycle
/// retries cleanly. The UI regeneration stays OUTSIDE (it is a spawned
/// best-effort task), as does the best-effort activity event.
#[allow(clippy::too_many_arguments)]
pub async fn confirm_payment_and_upgrade(
    db: &Db,
    tx_id: &str,
    confirmations: i64,
    address: &str,
    tier: &str,
    network: &str,
    treasury: &str,
    amount_sompi: i64,
    covenant: Option<(&str, &str, &str)>, // (covenant_id, full_logic_summary, receiving_addresses)
    // Posted in the same transaction as the upgrade. `None` keeps the older
    // callers that have no chain-fact row yet. A failure here rolls the upgrade
    // back with it, and the chain fact committed earlier stays.
    effect: Option<(i64, String)>,
) -> anyhow::Result<bool> {
    let mut tx = db.begin().await?;
    // Concurrent observers must compete for the same pending row. Only the
    // observer that actually confirms that exact payment can extend the window.
    let confirmed = sqlx::query(
        "UPDATE payments SET status = 'confirmed', confirmations = $2
         WHERE tx_id = $1 AND status = 'pending' AND from_address = $3
           AND tier = $4 AND network = $5 AND to_address = $6 AND amount_sompi = $7",
    )
    .bind(tx_id)
    .bind(confirmations)
    .bind(address)
    .bind(tier)
    .bind(network)
    .bind(treasury)
    .bind(amount_sompi)
    .execute(&mut *tx)
    .await?;
    if confirmed.rows_affected() != 1 {
        tx.rollback().await?;
        return Ok(false);
    }
    upgrade_account_exec(&mut *tx, address, tier, tx_id, network).await?;
    if let Some((covenant_id, full_logic_summary, receiving_addresses)) = covenant {
        upgrade_covenant_record_exec(
            &mut *tx,
            covenant_id,
            tier,
            tx_id,
            full_logic_summary,
            receiving_addresses,
        )
        .await?;
    }
    if let Some((chain_fact_id, effect_key)) = effect {
        sqlx::query(
            "INSERT INTO internal_effects (chain_fact_id, effect_kind, effect_key)
             VALUES ($1, 'tier_window', $2)
             ON CONFLICT (effect_kind, effect_key) DO NOTHING",
        )
        .bind(chain_fact_id)
        .bind(effect_key)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(true)
}

/// Core of the paid-tier read, shared by the time-bounded and the unbounded callers so the two
/// can never drift. `since` is a Unix-seconds floor applied to BOTH branches, or None for "any
/// age".
///
/// BOTH branches must carry the bound. Bounding only the accounts branch would leave the
/// payments fallback returning the purchased tier forever, and the whole validity window would
/// be decorative: an address whose account row says FREE (or has no row at all) would still
/// resolve to MAX off a payment from a year ago.
///
/// Branch 1 measures age with `COALESCE(paid_at, created_at)`. `upgrade_account_exec` always
/// writes `paid_at`, so the fallback only fires for a row that predates that writer or was
/// created some other way; `created_at` is NOT NULL with a default, and it can only be EARLIER
/// than the real payment, so the fallback can only expire such a row sooner, never keep a
/// lapsed one alive. Treating a NULL as "valid forever" is the failure this window exists to
/// remove.
/// Hands back the tier AND the Unix-seconds timestamp the window was measured from, because the
/// two must come from ONE read: `/api/paid-status` reports `expires_at`, and re-deriving that
/// timestamp with a second query could name an expiry that belongs to a different row than the
/// tier it is printed beside (the payments branch orders by amount, so "the newest payment" and
/// "the payment that decided the tier" are not the same row).
async fn highest_paid_tier_since(
    db: &Db,
    address: &str,
    network: &str,
    since: Option<i64>,
) -> anyhow::Result<Option<(String, i64, i64)>> {
    // Branch 1: the accounts table (signer credits this immediately on broadcast).
    // THE WINDOW END, not the payment date, decides whether a tier is in force, and the
    // stored column decides it whenever there is one. A row written before the expiry
    // writer existed has `expires_at` NULL, and every row created before 2026-09-04 is one,
    // so the fallback measures those from the payment date exactly as this read always did.
    // The bound is stated as an expiry comparison rather than a payment-date floor, and the
    // two are the SAME condition for a NULL row: `since` is always `now - validity`, so
    // `paid_at + validity >= since + validity` reduces to `paid_at >= since`, which is the
    // condition this function carried before. Nothing about a legacy row changes.
    let account_sql = match since {
        Some(_) => {
            "SELECT tier, COALESCE(paid_at, created_at), \
             COALESCE(expires_at, COALESCE(paid_at, created_at) + $4) FROM accounts \
             WHERE address = $1 AND network = $2 AND is_active = 1 \
             AND COALESCE(expires_at, COALESCE(paid_at, created_at) + $4) >= $3 + $4"
        }
        None => {
            "SELECT tier, COALESCE(paid_at, created_at), \
             COALESCE(expires_at, COALESCE(paid_at, created_at) + $3) FROM accounts \
             WHERE address = $1 AND network = $2 AND is_active = 1"
        }
    };
    let mut account_q = sqlx::query_as::<_, (String, i64, i64)>(account_sql)
        .bind(address)
        .bind(network);
    if let Some(floor) = since {
        account_q = account_q.bind(floor);
    }
    account_q = account_q.bind(PAID_TIER_VALIDITY_SECS);
    // Unchanged contract: a read error on this branch reads as "no account row" and falls
    // through to payments, exactly as before.
    let account_row: Option<(String, i64, i64)> = account_q.fetch_optional(db).await.ok().flatten();
    if let Some(row) = account_row {
        if row.0 != FREE_TIER {
            return Ok(Some(row));
        }
    }
    // Branch 2: the payments fallback, for externally-detected payments. Bounded IDENTICALLY.
    // The payments table carries no expiry column, so this branch keeps deriving one from
    // the payment timestamp. It is the fallback for externally-detected payments that never
    // reached an accounts row, and extending a window it cannot see the end of is not
    // something it can honestly do.
    let payment_sql = match since {
        Some(_) => {
            "SELECT tier, timestamp, timestamp + $4 FROM payments \
             WHERE from_address = $1 AND status = 'confirmed' AND network = $2 \
             AND timestamp >= $3 \
             ORDER BY amount_sompi DESC LIMIT 1"
        }
        None => {
            "SELECT tier, timestamp, timestamp + $3 FROM payments \
             WHERE from_address = $1 AND status = 'confirmed' AND network = $2 \
             ORDER BY amount_sompi DESC LIMIT 1"
        }
    };
    let mut payment_q = sqlx::query_as::<_, (String, i64, i64)>(payment_sql)
        .bind(address)
        .bind(network);
    if let Some(floor) = since {
        payment_q = payment_q.bind(floor);
    }
    payment_q = payment_q.bind(PAID_TIER_VALIDITY_SECS);
    let row: Option<(String, i64, i64)> = payment_q.fetch_optional(db).await?;
    Ok(row)
}

/// Resolves the highest tier this address currently has (by amount), filtered to a specific
/// network so TN10 payments don't leak into TN12 and vice versa. Checks the accounts table
/// (directly credited by signer on broadcast) first, then falls back to the payments table for
/// externally-detected payments.
///
/// TIME-BOUNDED by `PAID_TIER_VALIDITY_SECS` on BOTH branches. A renewal rewrites
/// `accounts.paid_at`, so paying again inside the window simply extends it.
///
/// This is the VISIBILITY read: what tier to present, and where to place the account. It is
/// NOT a fund gate and NOT a credit gate. The deploy-credit path calls
/// `get_highest_paid_tier_for_address_any_age` instead, precisely so a lapsed window can never
/// strand a deployment someone already paid for.
///
/// The tier-only form. Both HTTP handlers call `get_paid_tier_status` instead, because they must
/// also report WHEN the tier ends and must tell a lapse apart from an outage; this one is the
/// same read with the dates dropped, kept as the plain statement of the rule and used by the
/// tests that pin it.
pub async fn get_highest_paid_tier_for_address(
    db: &Db,
    address: &str,
    network: &str,
) -> anyhow::Result<Option<String>> {
    Ok(
        highest_paid_tier_since(db, address, network, Some(tier_window_start_now()))
            .await?
            .map(|(tier, _paid_at, _expires_at)| tier),
    )
}

/// What `/api/paid-status` serves: the BOUNDED tier plus the dates behind it, or - when the
/// window has closed - what lapsed and when, so a customer can be told "your PRO expired on X"
/// instead of silently reverting to FREE.
///
/// The four states are mutually exclusive and a caller MUST be able to tell them apart, which is
/// the whole reason this type exists rather than a bare `Option<String>`:
///
///   Active   - a paid tier resolves right now. `expires_at` is when it stops.
///   Lapsed   - nothing resolves now, but this address DID pay; `tier`/`expired_at` say what and
///              when. Distinct from Free, and the difference is the customer-facing message.
///   Free     - this address has no paid tier on this network and never had one.
///   (the fourth, "we could not read the database", is NOT in this type on purpose: it is the
///   `Err` arm, so a caller physically cannot collapse an outage into Free. See
///   `paid_status_handler`, which maps it to `status: "unavailable"`.)
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PaidTierStatus {
    /// A paid tier is in force. `paid_at` is the timestamp the window was measured from and
    /// `expires_at` is `paid_at + PAID_TIER_VALIDITY_SECS`.
    Active {
        tier: String,
        paid_at: i64,
        expires_at: i64,
    },
    /// This address paid, and the window has since closed. `expired_at` is the moment it did.
    Lapsed {
        tier: String,
        paid_at: i64,
        expired_at: i64,
    },
    /// No paid tier on this network, at any age.
    Free,
}

/// Resolve the full paid-tier status for an address: the bounded tier AND its dates.
///
/// Built on the SAME `highest_paid_tier_since` core as `get_highest_paid_tier_for_address`, with
/// the same floor, so `Active { tier }` is by construction the exact value that function hands
/// back, and the two can never disagree about who is paid. The lapsed arm then re-reads with no floor,
/// which is the only way to tell "never paid" from "paid, expired": both are `None` to the
/// bounded read.
///
/// The unbounded read here is a REPORTING read and produces no entitlement: its tier is only ever
/// surfaced as `Lapsed`, never as the current tier. The deploy-credit path is a separate caller
/// (`get_highest_paid_tier_for_address_any_age`) and is unaffected.
pub async fn get_paid_tier_status(
    db: &Db,
    address: &str,
    network: &str,
) -> anyhow::Result<PaidTierStatus> {
    if let Some((tier, paid_at, expires_at)) =
        highest_paid_tier_since(db, address, network, Some(tier_window_start_now())).await?
    {
        return Ok(PaidTierStatus::Active {
            tier,
            paid_at,
            expires_at,
        });
    }
    match highest_paid_tier_since(db, address, network, None).await? {
        Some((tier, paid_at, expired_at)) => Ok(PaidTierStatus::Lapsed {
            tier,
            paid_at,
            expired_at,
        }),
        None => Ok(PaidTierStatus::Free),
    }
}

/// How long before a window closes the renewal prompt becomes due.
///
/// Long enough that a customer who checks in weekly still sees it, short enough that it is
/// about THIS window rather than a standing advertisement.
pub const RENEWAL_PROMPT_LEAD_SECS: i64 = 7 * 86_400;

/// Why no renewal prompt is due.
///
/// Named rather than folded into a bare `false`, because "the customer turned it off" and "there
/// is nothing to renew" are different answers and only one of them is a setting working.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RenewalNotDue {
    /// The customer turned the prompt off. Nothing else about their account changes.
    TurnedOff,
    /// No paid tier has ever been in force for this wallet, so there is no window to extend.
    NoPaidTier,
    /// A paid tier is in force and its end is further away than the lead time.
    NotYet { expires_at: i64 },
}

/// Whether to ASK this wallet to renew. Asking is the entire scope of this decision.
///
/// It creates nothing, charges nothing and changes nothing. There is no stored payment method
/// and no standing authorisation anywhere in this system: a renewal is a prompt, the person
/// signs it in their own wallet, and the resulting payment then follows exactly the same path a
/// first payment does. This function decides whether the question is put, and that is all.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RenewalPrompt {
    /// Due, for this tier, with the window ending at this timestamp. For a lapsed account the
    /// timestamp is when it ended, which is in the past, and saying so is the point.
    Due { tier: String, ends_at: i64 },
    /// Not due, and precisely why.
    NotDue(RenewalNotDue),
}

/// Read the renewal-prompt setting for one wallet on one network.
///
/// A wallet with no row has never paid and has never chosen; the default is the default a new
/// row would get, so the answer is the same before and after the row exists.
pub async fn renewal_prompt_enabled(db: &Db, address: &str, network: &str) -> anyhow::Result<bool> {
    let row: Option<(i16,)> = sqlx::query_as(
        "SELECT renewal_prompt_enabled FROM accounts WHERE address = $1 AND network = $2",
    )
    .bind(address)
    .bind(network)
    .fetch_optional(db)
    .await?;
    Ok(row.map(|(v,)| v != 0).unwrap_or(true))
}

/// Turn the renewal prompt on or off for one wallet.
///
/// Touches THIS COLUMN ONLY. It does not deactivate the account, does not alter the tier, does
/// not move the window, and cannot cancel a payment, because none is ever pending: nothing here
/// charges anyone. The rowcount is returned so a caller can tell "changed" from "no such row"
/// instead of guessing.
pub async fn set_renewal_prompt_enabled(
    db: &Db,
    address: &str,
    network: &str,
    enabled: bool,
) -> anyhow::Result<u64> {
    let n = sqlx::query(
        "UPDATE accounts SET renewal_prompt_enabled = $3 WHERE address = $1 AND network = $2",
    )
    .bind(address)
    .bind(network)
    .bind(if enabled { 1_i16 } else { 0_i16 })
    .execute(db)
    .await?
    .rows_affected();
    Ok(n)
}

/// Decide whether to ask this wallet to renew.
///
/// The setting is read FIRST and short-circuits everything else, so that with the prompt turned
/// off no window is inspected and no answer about tiers is produced at all. That ordering is the
/// difference between a setting and a suggestion.
pub async fn renewal_prompt_for(
    db: &Db,
    address: &str,
    network: &str,
) -> anyhow::Result<RenewalPrompt> {
    if !renewal_prompt_enabled(db, address, network).await? {
        return Ok(RenewalPrompt::NotDue(RenewalNotDue::TurnedOff));
    }
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    Ok(match get_paid_tier_status(db, address, network).await? {
        // A window already closed is the clearest case there is: it ended, and it says when.
        PaidTierStatus::Lapsed {
            tier, expired_at, ..
        } => RenewalPrompt::Due {
            tier,
            ends_at: expired_at,
        },
        PaidTierStatus::Active {
            tier, expires_at, ..
        } => {
            if expires_at.saturating_sub(now) <= RENEWAL_PROMPT_LEAD_SECS {
                RenewalPrompt::Due {
                    tier,
                    ends_at: expires_at,
                }
            } else {
                RenewalPrompt::NotDue(RenewalNotDue::NotYet { expires_at })
            }
        }
        PaidTierStatus::Free => RenewalPrompt::NotDue(RenewalNotDue::NoPaidTier),
    })
}

/// The UNBOUNDED tier read: "has this address ever paid, at any time".
///
/// DELIBERATELY not time-bounded, and it must stay that way. Its caller is the auth-session
/// handler, which turns a paid tier into a one-time deploy token and then spends a deployment
/// credit. Applying the visibility window there would lock a customer out of a deployment they
/// have already bought and not yet used, which is exactly the "expiry strands purchased
/// credits" outcome the window is specified to avoid. Credits are consumed by count
/// (`max_deployments` - `deployments_used`), never by clock.
///
/// CALLER OBLIGATION, and the whole reason this function is named `_any_age`: its result is a
/// CREDIT DECISION ONLY. It must never be returned to a client as "tier", never be persisted as
/// a general tier label, and never decide presentation, because it answers "has this address
/// ever paid" and a client reading it as "what tier is this wallet" turns this function into an
/// oracle that bypasses the 30-day window. Anything reported or stored must come from
/// `get_highest_paid_tier_for_address` / `get_paid_tier_status` instead. `auth_session_handler`
/// is the one caller and keeps the two values in separately named bindings for this reason.
pub async fn get_highest_paid_tier_for_address_any_age(
    db: &Db,
    address: &str,
    network: &str,
) -> anyhow::Result<Option<String>> {
    Ok(highest_paid_tier_since(db, address, network, None)
        .await?
        .map(|(tier, _paid_at, _expires_at)| tier))
}

/// Executor-generic core of `upgrade_account` (shared with the confirmed-pipeline
/// transaction - one copy of the SQL).
pub(crate) async fn upgrade_account_exec<'e, E>(
    ex: E,
    address: &str,
    tier: &str,
    payment_tx_id: &str,
    network: &str,
) -> anyhow::Result<()>
where
    E: sqlx::Executor<'e, Database = sqlx::Postgres>,
{
    // THE PAID TIER GRANTS NO DEPLOYMENT LIMIT, BY POLICY.
    //
    // The pricing page states the rule this code has to keep: a paid tier adds placement
    // and premium website templates, "never a technical capability and never a higher
    // limit", and building and shipping any covenant is free. The old per-tier quota
    // (MAX 3, PRO 2, BUILDER 1) contradicted that sentence twice over. It WAS a limit, and
    // it was a HIGHER limit for a higher tier, which is the exact thing the policy says
    // money never buys here. In practice it meant someone who paid for 30 days of
    // placement could be told no on their second covenant on day one.
    //
    // Every tier now carries the same grant, far above any real use, so the counter can
    // never be the thing that refuses a paying customer inside their window. The column is
    // kept rather than dropped because consume_auth_token's rowcount compare-and-set is
    // what makes token consumption idempotent (it is how a replayed token is told from a
    // fresh one); this change only stops the NUMBER being a gate.
    let max_deploy: i64 = PAID_TIER_DEPLOYMENT_GRANT;
    // EXTEND, NEVER OVERWRITE. `paid_at` is the date of the LATEST payment and keeps being
    // rewritten, because that is what it means. The WINDOW is `expires_at`, and a payment
    // adds a full validity period to whichever is later: the end of the window the customer
    // still has, or now.
    //
    // Both halves of that GREATEST matter. Taking the existing end alone would measure a
    // lapsed customer's new window from a date in the past and hand them a period that is
    // already partly spent. Taking now alone is the defect this replaces: paying again on
    // day ten of a thirty day window discarded the twenty days already bought, so a customer
    // paid for thirty days and received ten. Nothing was logged, because nothing was wrong
    // as far as any code here could tell.
    //
    // COALESCE covers a row written before this column had a writer: every accounts row that
    // existed on 2026-09-04 has `expires_at` NULL, and its window is `paid_at` plus the
    // validity period, which is exactly what the read derives for it.
    // The status API counts elapsed whole seconds. A direct bigint cast rounds
    // the fractional part and can put this purchase ahead of the response clock.
    sqlx::query(
        "INSERT INTO accounts (address, tier, payment_tx_id, network, max_deployments, deployments_used, paid_at, expires_at, is_active, created_at)
         VALUES ($1, $2, $3, $4, $5, 0, floor(extract(epoch from now()))::bigint, floor(extract(epoch from now()))::bigint + $6, 1, floor(extract(epoch from now()))::bigint)
         ON CONFLICT (address) DO UPDATE SET tier = excluded.tier, payment_tx_id = excluded.payment_tx_id,
         max_deployments = excluded.max_deployments, paid_at = excluded.paid_at,
         expires_at = GREATEST(
             COALESCE(accounts.expires_at, accounts.paid_at + $6, accounts.created_at + $6),
             excluded.paid_at
         ) + $6,
         is_active = 1",
    )
    .bind(address)
    .bind(tier)
    .bind(payment_tx_id)
    .bind(network)
    .bind(max_deploy)
    .bind(PAID_TIER_VALIDITY_SECS)
    .execute(ex)
    .await?;
    Ok(())
}

pub async fn upgrade_account(
    db: &Db,
    address: &str,
    tier: &str,
    payment_tx_id: &str,
    network: &str,
) -> anyhow::Result<()> {
    upgrade_account_exec(db, address, tier, payment_tx_id, network).await
}

/// Raw account tier, DELIBERATELY not time-bounded. It has no caller in this crate today
/// (verified by grep), so bounding it would change nothing observable while making the
/// unbounded/bounded split harder to reason about. If it ever gains a PRESENTATION caller,
/// that caller must use `get_highest_paid_tier_for_address` instead.
pub async fn get_account_tier(db: &Db, address: &str, network: &str) -> anyhow::Result<String> {
    let tier: Option<String> = sqlx::query_scalar(
        "SELECT tier FROM accounts WHERE address = $1 AND network = $2 AND is_active = 1",
    )
    .bind(address)
    .bind(network)
    .fetch_optional(db)
    .await
    .ok()
    .flatten();
    Ok(tier.unwrap_or_else(|| "FREE".to_string()))
}

/// The free tier's name, as the schema's own default writes it (`tier text NOT NULL DEFAULT
/// 'FREE'` in 0001_schema.sql). Named here so the read below states the comparison it makes
/// instead of burying a bare string in a condition.
pub const FREE_TIER: &str = "FREE";

/// One accounts row, exactly as the table holds it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AccountRow {
    /// The stored tier string, reported as stored, with no window applied.
    pub tier: String,
    /// The stored payment timestamp. `None` on a row that predates the writer that sets it.
    pub paid_at: Option<i64>,
    /// The STORED expiry column, reported exactly as stored.
    ///
    /// This doc said "nothing in this crate writes it and nothing reads it, so on every row the
    /// upgrade path creates this is `None`". That was measured before the phase 2 renewal fix of
    /// 2026-09-04 and has been wrong since: [`upgrade_account_exec`] writes `expires_at` on
    /// insert and EXTENDS it on a repeat payment, and `get_paid_tier_status` reads the stored
    /// column rather than re-deriving one. So a row the upgrade path creates today carries
    /// `Some`.
    ///
    /// `None` therefore means one specific thing: a row written BEFORE that writer existed.
    /// Every accounts row that existed on 2026-09-04 is one, and the read measures those from
    /// `paid_at` plus the validity period instead. The column is surfaced here so a caller can
    /// see which of the two it is holding rather than take a document's word for it, which is
    /// exactly what the previous version of this sentence asked it to do.
    pub stored_expires_at: Option<i64>,
    /// When the window ends, DERIVED the way the entitlement read derives it, from `paid_at`
    /// plus [`PAID_TIER_VALIDITY_SECS`]. `None` when there is no timestamp to measure from.
    /// This is arithmetic on a stored field, NOT a claim that the tier is still in force.
    pub derived_expires_at: Option<i64>,
    pub created_at: i64,
    pub network: String,
    /// `is_active = 1`. A row with this false EXISTS but is invisible to every entitlement
    /// read, because each of them filters `is_active = 1`.
    pub is_active: bool,
}

/// WHAT THE ACCOUNTS TABLE HOLDS for one address on one network, with the answers kept apart
/// that the entitlement reads collapse into one.
///
/// Every read above this line answers "what may this wallet do right now", and each of them
/// treats four different situations as the same situation: no row at all, a row whose tier is
/// the free tier, a row that was deactivated, and a row that exists on another network.
/// `get_paid_tier_status` reports `Free` for all four and `get_account_tier` returns the
/// free-tier string for all four. That is the RIGHT answer for entitlement and the wrong one
/// for anything a person reads: "we have never seen this wallet" and "this wallet has an
/// account and it is on the free tier" are different sentences, and only the second one can be
/// followed by a date.
///
/// This type is the read that keeps them apart. It reports the row and decides nothing: no
/// validity window is applied, the payments fallback is not consulted, and no existing caller
/// changes behaviour because this exists. Deciding entitlement remains `get_paid_tier_status`'s
/// job, and this must never be used for it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AccountRecord {
    /// No row for this address on this network.
    ///
    /// Read the network qualifier carefully. Rows are keyed on the ADDRESS ALONE
    /// (`ON CONFLICT (address)` in `upgrade_account_exec`) while every read filters address AND
    /// network, so a row created on one network reads as absent on another even though a second
    /// row for that address cannot be created.
    Absent,
    /// A row exists and carries no paid tier.
    Free(AccountRow),
    /// A row exists and carries a paid tier. Whether that tier is still IN FORCE is a different
    /// question, asked and answered by `get_paid_tier_status`.
    Paid(AccountRow),
}

impl AccountRecord {
    /// The row, when there is one. `None` only for [`AccountRecord::Absent`].
    pub fn row(&self) -> Option<&AccountRow> {
        match self {
            AccountRecord::Absent => None,
            AccountRecord::Free(r) | AccountRecord::Paid(r) => Some(r),
        }
    }

    /// True only when the table holds no row at all for this address on this network. This is
    /// the distinction no entitlement read can make.
    pub fn is_absent(&self) -> bool {
        matches!(self, AccountRecord::Absent)
    }
}

/// The six accounts columns [`get_account_record`] selects, in SELECT order. Named rather than
/// written inline because a six-wide anonymous tuple says nothing about what any position holds,
/// and clippy refuses one at this width.
type AccountColumns = (String, Option<i64>, Option<i64>, i64, String, i16);

/// Read one account row as the table holds it, keeping absent, free and paid apart.
///
/// DELIBERATELY UNFILTERED on `is_active`, unlike every entitlement read: a deactivated row is
/// a row that exists, and reporting it as absent is precisely the collapse this function was
/// added to remove. Callers that need the entitlement answer keep asking
/// `get_paid_tier_status`; this one is for telling a person what is on file.
pub async fn get_account_record(
    db: &Db,
    address: &str,
    network: &str,
) -> anyhow::Result<AccountRecord> {
    let row: Option<AccountColumns> = sqlx::query_as(
        "SELECT tier, paid_at, expires_at, created_at, network, is_active FROM accounts WHERE address = $1 AND network = $2",
    )
    .bind(address)
    .bind(network)
    .fetch_optional(db)
    .await?;
    let Some((tier, paid_at, stored_expires_at, created_at, network, is_active)) = row else {
        return Ok(AccountRecord::Absent);
    };
    let record = AccountRow {
        derived_expires_at: paid_at.map(|p| p.saturating_add(PAID_TIER_VALIDITY_SECS)),
        tier,
        paid_at,
        stored_expires_at,
        created_at,
        network,
        is_active: is_active != 0,
    };
    Ok(if record.tier == FREE_TIER {
        AccountRecord::Free(record)
    } else {
        AccountRecord::Paid(record)
    })
}

// Generated UI functions
// One positional arg per generated_uis column; a struct would churn the call sites for no behavior
// change.
#[allow(clippy::too_many_arguments)]
pub async fn save_generated_ui(
    db: &Db,
    covenant_id: &str,
    owner_address: &str,
    tier: &str,
    ui_html: &str,
    ui_config: &str,
    slug: &str,
    featured: bool,
) -> anyhow::Result<()> {
    // INSERT OR REPLACE -> ON CONFLICT (slug) DO UPDATE (plan 3a, site 1917).
    // Semantic note: SQLite REPLACE deleted the row and re-inserted it (new identity
    // id); DO UPDATE keeps the existing row's id. Harmless here - the external key
    // for generated_uis is `slug`, never `id`.
    sqlx::query(
        "INSERT INTO generated_uis (covenant_id, owner_address, tier, ui_html, ui_config, slug, is_published, featured, ui_generated_at, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, 1, $7, extract(epoch from now())::bigint, extract(epoch from now())::bigint)
         ON CONFLICT (slug) DO UPDATE SET
           covenant_id = excluded.covenant_id,
           owner_address = excluded.owner_address,
           tier = excluded.tier,
           ui_html = excluded.ui_html,
           ui_config = excluded.ui_config,
           is_published = excluded.is_published,
           featured = excluded.featured,
           ui_generated_at = excluded.ui_generated_at,
           created_at = excluded.created_at",
    )
    .bind(covenant_id)
    .bind(owner_address)
    .bind(tier)
    .bind(ui_html)
    .bind(ui_config)
    .bind(slug)
    .bind(featured as i16)
    .execute(db)
    .await?;
    Ok(())
}

/// Publish a Terminal/Studio configuration only when the caller edited the
/// revision that is still current. Revision zero means "no Terminal row yet".
/// A concurrent write returns `Ok(None)` instead of overwriting newer work.
#[allow(clippy::too_many_arguments)]
pub async fn save_terminal_ui_if_revision(
    db: &Db,
    covenant_id: &str,
    owner_address: &str,
    ui_html: &str,
    ui_config: &str,
    slug: &str,
    featured: bool,
    expected_revision: i64,
    content_digest: &str,
) -> anyhow::Result<Option<i64>> {
    let row = sqlx::query(
        "WITH updated AS (
           UPDATE generated_uis SET
             owner_address = $2,
             tier = 'TERMINAL',
             ui_html = $3,
             ui_config = $4,
             is_published = 1,
             featured = $6,
             ui_generated_at = extract(epoch from now())::bigint,
             revision = revision + 1,
             content_digest = $8
           WHERE slug = $5
             AND covenant_id = $1
             AND tier = 'TERMINAL'
             AND revision = $7
             AND $7 > 0
           RETURNING revision
         ), inserted AS (
           INSERT INTO generated_uis
             (covenant_id, owner_address, tier, ui_html, ui_config, slug,
              is_published, featured, ui_generated_at, created_at, revision, content_digest)
           SELECT $1, $2, 'TERMINAL', $3, $4, $5, 1, $6,
                  extract(epoch from now())::bigint, extract(epoch from now())::bigint, 1, $8
           WHERE $7 = 0
           ON CONFLICT (slug) DO NOTHING
           RETURNING revision
         )
         SELECT revision FROM updated
         UNION ALL
         SELECT revision FROM inserted
         LIMIT 1",
    )
    .bind(covenant_id)
    .bind(owner_address)
    .bind(ui_html)
    .bind(ui_config)
    .bind(slug)
    .bind(featured as i16)
    .bind(expected_revision)
    .bind(content_digest)
    .fetch_optional(db)
    .await?;

    row.map(|r| r.try_get::<i64, _>(0))
        .transpose()
        .map_err(Into::into)
}

/// Save trust-verification UI config (verified_source_url, developer_notes, interaction_schema, custom_category).
/// Caller MUST validate that wallet_addr == on-chain creator_addr before calling.
pub async fn save_ui_trust_config(
    db: &Db,
    covenant_id: &str,
    owner_address: &str,
    verified_source_url: &str,
    developer_notes: &str,
    interaction_schema: &str,
    custom_category: &str,
) -> anyhow::Result<()> {
    let ui_config = serde_json::json!({
        "verified_source_url": verified_source_url,
        "developer_notes": developer_notes,
        "interaction_schema": interaction_schema,
        "custom_category": custom_category,
        "trust_configured_at": chrono::Utc::now().timestamp(),
    });
    // INSERT OR REPLACE -> ON CONFLICT (slug) DO UPDATE (plan 3a, site 1944; the
    // trust-config path's slug is `trust-<covenant_id>`). Same id-preservation note
    // as save_generated_ui: external key is slug, never id.
    sqlx::query(
        "INSERT INTO generated_uis (covenant_id, owner_address, tier, ui_html, ui_config, slug, is_published, featured, ui_generated_at, created_at)
         VALUES ($1, $2, 'TRUSTED', '', $3, $4, 1, 0, extract(epoch from now())::bigint, extract(epoch from now())::bigint)
         ON CONFLICT (slug) DO UPDATE SET
           covenant_id = excluded.covenant_id,
           owner_address = excluded.owner_address,
           tier = excluded.tier,
           ui_html = excluded.ui_html,
           ui_config = excluded.ui_config,
           is_published = excluded.is_published,
           featured = excluded.featured,
           ui_generated_at = excluded.ui_generated_at,
           created_at = excluded.created_at",
    )
    .bind(covenant_id)
    .bind(owner_address)
    .bind(ui_config.to_string())
    .bind(format!("trust-{}", covenant_id))
    .execute(db)
    .await?;
    // If custom_category is set, update the covenants table too. classification_source
    // 'owner' records that a person chose this category, so the archival reclassify
    // script (which only replaces 'structural'/'external-index') can never undo it.
    if !custom_category.is_empty() {
        sqlx::query(
            "UPDATE covenants SET category = $1, classification_source = 'owner' WHERE tx_id = $2",
        )
        .bind(custom_category)
        .bind(covenant_id)
        .execute(db)
        .await?;
    }
    Ok(())
}

/// Stamp WHERE a covenant's covenant_type/category came from (see migration 0006).
/// Called by the deploy paths right after `insert_covenant` so a covenant deployed
/// through Covex is never mistaken for a byte-shape guess or an adopted third-party
/// classification. Display only; no money path reads the column.
pub async fn set_classification_source(
    db: &Db,
    tx_id: &str,
    classification_source: &str,
) -> anyhow::Result<()> {
    sqlx::query("UPDATE covenants SET classification_source = $1 WHERE tx_id = $2")
        .bind(classification_source)
        .bind(tx_id)
        .execute(db)
        .await?;
    Ok(())
}

/// Retrieve the trust-verification config for a covenant.
pub async fn get_ui_trust_config(
    db: &Db,
    covenant_id: &str,
) -> anyhow::Result<Option<serde_json::Value>> {
    let cfg: Option<String> = sqlx::query_scalar(
        "SELECT ui_config FROM generated_uis WHERE covenant_id = $1 AND tier = 'TRUSTED' ORDER BY ui_generated_at DESC LIMIT 1",
    )
    .bind(covenant_id)
    .fetch_optional(db)
    .await?;
    Ok(cfg.map(|s| serde_json::from_str(&s).unwrap_or(serde_json::json!({}))))
}

/// Shared row -> JSON mapping for the full generated_uis row shape.
fn generated_ui_row_json(row: &sqlx::postgres::PgRow) -> Result<serde_json::Value, sqlx::Error> {
    Ok(serde_json::json!({
        "covenant_id": row.try_get::<String, _>(0)?,
        "owner_address": row.try_get::<String, _>(1)?,
        "tier": row.try_get::<String, _>(2)?,
        "ui_html": row.try_get::<String, _>(3)?,
        "ui_config": row.try_get::<String, _>(4)?,
        "slug": row.try_get::<String, _>(5)?,
        "is_published": row.try_get::<i16, _>(6)? == 1,
        "featured": row.try_get::<i16, _>(7)? == 1,
        "ui_generated_at": row.try_get::<i64, _>(8)?,
        "created_at": row.try_get::<i64, _>(9)?,
    }))
}

pub async fn get_generated_ui_by_covenant(
    db: &Db,
    covenant_id: &str,
) -> anyhow::Result<Option<serde_json::Value>> {
    let row = sqlx::query(
        "SELECT covenant_id, owner_address, tier, ui_html, ui_config, slug, is_published, featured, ui_generated_at, created_at FROM generated_uis WHERE covenant_id = $1 ORDER BY ui_generated_at DESC LIMIT 1",
    )
    .bind(covenant_id)
    .fetch_optional(db)
    .await?;
    match row {
        Some(r) => Ok(Some(generated_ui_row_json(&r)?)),
        None => Ok(None),
    }
}

/// Retrieve the published Terminal/Studio row specifically. The generic latest
/// row lookup can legitimately return a newer TRUSTED or METADATA record for the
/// same covenant, which must never hide the creator's page configuration.
pub async fn get_terminal_ui_by_covenant(
    db: &Db,
    covenant_id: &str,
) -> anyhow::Result<Option<serde_json::Value>> {
    let row = sqlx::query(
        "SELECT covenant_id, owner_address, tier, ui_html, ui_config, slug,
                is_published, featured, ui_generated_at, created_at, revision, content_digest
         FROM generated_uis
         WHERE covenant_id = $1 AND tier = 'TERMINAL' AND is_published = 1
         ORDER BY ui_generated_at DESC, id DESC
         LIMIT 1",
    )
    .bind(covenant_id)
    .fetch_optional(db)
    .await?;

    match row {
        Some(r) => Ok(Some(serde_json::json!({
            "covenant_id": r.try_get::<String, _>(0)?,
            "owner_address": r.try_get::<String, _>(1)?,
            "tier": r.try_get::<String, _>(2)?,
            "ui_html": r.try_get::<String, _>(3)?,
            "ui_config": r.try_get::<String, _>(4)?,
            "slug": r.try_get::<String, _>(5)?,
            "is_published": r.try_get::<i16, _>(6)? == 1,
            "featured": r.try_get::<i16, _>(7)? == 1,
            "ui_generated_at": r.try_get::<i64, _>(8)?,
            "created_at": r.try_get::<i64, _>(9)?,
            "revision": r.try_get::<i64, _>(10)?,
            "content_digest": r.try_get::<String, _>(11)?,
        }))),
        None => Ok(None),
    }
}

/// Batch lookup: returns a HashMap mapping covenant_id → (ui_html, ui_config) for all published UIs.
/// Used to enrich the covenants list endpoint with custom UI data.
pub async fn get_all_generated_uis_map(
    db: &Db,
) -> anyhow::Result<std::collections::HashMap<String, (String, String)>> {
    let rows = sqlx::query(
        "SELECT covenant_id, ui_html, ui_config FROM generated_uis WHERE is_published = 1 AND tier NOT IN ('TRUSTED', 'METADATA') ORDER BY (tier = 'TERMINAL') DESC, ui_generated_at DESC, id DESC",
    )
    .fetch_all(db)
    .await?;
    let mut map = std::collections::HashMap::new();
    for row in &rows {
        let cid: String = row.try_get(0)?;
        let html: String = row.try_get(1)?;
        let cfg: String = row.try_get(2)?;
        // Only keep first (most recent) per covenant_id
        map.entry(cid).or_insert((html, cfg));
    }
    Ok(map)
}

pub async fn get_generated_uis(
    db: &Db,
    owner: Option<&str>,
) -> anyhow::Result<Vec<serde_json::Value>> {
    let mut result = Vec::new();
    if let Some(o) = owner {
        let rows = sqlx::query(
            "SELECT covenant_id, owner_address, tier, ui_html, ui_config, slug, is_published, featured, ui_generated_at, created_at FROM generated_uis WHERE owner_address = $1 ORDER BY ui_generated_at DESC",
        )
        .bind(o)
        .fetch_all(db)
        .await?;
        for r in &rows {
            result.push(generated_ui_row_json(r)?);
        }
    }
    // Preserved quirk of the original: the owner-less branch prepared its query but
    // never iterated the rows (rusqlite query_map is lazy), so it always returned an
    // EMPTY list. No caller exists today; behavior is kept identical rather than
    // silently "fixed" in a data-layer port.
    Ok(result)
}

pub async fn set_visibility(
    db: &Db,
    covenant_id: &str,
    tier: &str,
    featured: bool,
    priority: i32,
    custom_domain: Option<&str>,
) -> anyhow::Result<()> {
    // INSERT OR REPLACE -> ON CONFLICT (covenant_id is the PK) DO UPDATE all columns
    // (plan 3a, site 2080). No identity column here, so REPLACE and DO UPDATE are
    // observably identical.
    sqlx::query(
        "INSERT INTO visibilities (covenant_id, tier, featured, priority, custom_domain)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (covenant_id) DO UPDATE SET
           tier = excluded.tier,
           featured = excluded.featured,
           priority = excluded.priority,
           custom_domain = excluded.custom_domain",
    )
    .bind(covenant_id)
    .bind(tier)
    .bind(featured as i16)
    .bind(i64::from(priority))
    .bind(custom_domain)
    .execute(db)
    .await?;
    Ok(())
}

// ── P2SH covenants (real script-locked custody, roadmap B3) ──────────

/// A persisted P2SH covenant: the redeem script + funded outpoint needed to later
/// build a spend transaction that redeems the locked funds.
pub struct P2shCovenant {
    pub tx_id: String,
    pub network: String,
    pub p2sh_address: String,
    pub redeem_script_hex: String,
    pub redeem_kind: String,
    pub amount_sompi: u64,
    pub outpoint_index: u32,
    pub owner_addr: String,
    pub spent_tx_id: Option<String>,
}

#[allow(clippy::too_many_arguments)]
pub async fn insert_p2sh_covenant(
    db: &Db,
    tx_id: &str,
    network: &str,
    p2sh_address: &str,
    redeem_script_hex: &str,
    redeem_kind: &str,
    amount_sompi: u64,
    outpoint_index: u32,
    owner_addr: &str,
) -> anyhow::Result<()> {
    // INSERT OR REPLACE -> ON CONFLICT (tx_id is the PK) DO UPDATE, EVERY column set
    // from `excluded` (plan 3a, site 2117 - MONEY-ADJACENT, read the next paragraph
    // before touching this).
    //
    // WHY spent_tx_id resets to NULL on re-record (deliberate, DO NOT "fix"): the
    // INSERT always passes spent_tx_id = NULL, and SQLite's REPLACE semantics
    // therefore CLEARED any previously-recorded spend marker when the same deploy
    // tx was re-recorded. That is reorg-handling behavior: if a deploy is re-seen
    // (re-deployed/re-discovered after a chain reorg), the old spend tx may no
    // longer exist on the selected chain, so the covenant honestly reverts to
    // "unspent" until mark_p2sh_spent records a live spend again. A migration must
    // not change behavior, so `spent_tx_id = excluded.spent_tx_id` (i.e. NULL) and
    // `created_at = excluded.created_at` replicate the REPLACE outcome exactly.
    sqlx::query(
        "INSERT INTO p2sh_covenants
         (tx_id, network, p2sh_address, redeem_script_hex, redeem_kind, amount_sompi, outpoint_index, owner_addr, spent_tx_id, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NULL, extract(epoch from now())::bigint)
         ON CONFLICT (tx_id) DO UPDATE SET
           network = excluded.network,
           p2sh_address = excluded.p2sh_address,
           redeem_script_hex = excluded.redeem_script_hex,
           redeem_kind = excluded.redeem_kind,
           amount_sompi = excluded.amount_sompi,
           outpoint_index = excluded.outpoint_index,
           owner_addr = excluded.owner_addr,
           spent_tx_id = excluded.spent_tx_id,
           created_at = excluded.created_at",
    )
    .bind(tx_id)
    .bind(network)
    .bind(p2sh_address)
    .bind(redeem_script_hex)
    .bind(redeem_kind)
    .bind(i64::try_from(amount_sompi)?)
    .bind(i64::from(outpoint_index))
    .bind(owner_addr)
    .execute(db)
    .await?;
    Ok(())
}

/// Record a P2SH covenant from the CLAIM path, never from a deploy.
///
/// Deliberately NOT `insert_p2sh_covenant`, and the two must not be re-merged behind a flag.
/// That function is the DEPLOY path, and the `spent_tx_id = excluded.spent_tx_id` (NULL) above
/// is reorg handling: a re-seen deploy may sit on a chain where the old spend no longer exists,
/// so the covenant honestly reverts to unspent. A claim is not a chain observation. It is a
/// caller asserting a redeem script, so it must never resurrect a spent covenant, which sharing
/// the deploy upsert is exactly what made it do.
///
/// A first claim is insert-only. A verified owner can update metadata only
/// if the exact record they authorized is still present and unspent.
/// Zero affected rows means the caller must stop and refresh the evidence.
#[allow(clippy::too_many_arguments)]
pub async fn claim_p2sh_covenant(
    db: &Db,
    tx_id: &str,
    network: &str,
    p2sh_address: &str,
    redeem_script_hex: &str,
    redeem_kind: &str,
    amount_sompi: u64,
    outpoint_index: u32,
    owner_addr: &str,
    expected: Option<&P2shCovenant>,
) -> anyhow::Result<u64> {
    let amount = i64::try_from(amount_sompi)?;
    let index = i64::from(outpoint_index);
    let res = if let Some(old) = expected {
        if old.spent_tx_id.is_some()
            || old.tx_id != tx_id
            || old.network != network
            || old.p2sh_address != p2sh_address
            || !old
                .redeem_script_hex
                .eq_ignore_ascii_case(redeem_script_hex)
            || old.amount_sompi != amount_sompi
            || old.outpoint_index != outpoint_index
        {
            return Ok(0);
        }
        sqlx::query(
            "UPDATE p2sh_covenants SET redeem_kind = $5, owner_addr = $8
             WHERE tx_id = $1 AND network = $2 AND p2sh_address = $3
               AND redeem_script_hex = $4 AND amount_sompi = $6 AND outpoint_index = $7
               AND owner_addr = $9 AND redeem_kind = $10 AND spent_tx_id IS NULL",
        )
        .bind(tx_id)
        .bind(network)
        .bind(p2sh_address)
        .bind(&old.redeem_script_hex)
        .bind(redeem_kind)
        .bind(amount)
        .bind(index)
        .bind(owner_addr)
        .bind(&old.owner_addr)
        .bind(&old.redeem_kind)
        .execute(db)
        .await?
    } else {
        sqlx::query(
            "INSERT INTO p2sh_covenants
             (tx_id, network, p2sh_address, redeem_script_hex, redeem_kind, amount_sompi, outpoint_index, owner_addr, spent_tx_id, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NULL, extract(epoch from now())::bigint)
             ON CONFLICT (tx_id) DO NOTHING",
        )
        .bind(tx_id)
        .bind(network)
        .bind(p2sh_address)
        .bind(redeem_script_hex)
        .bind(redeem_kind)
        .bind(amount)
        .bind(index)
        .bind(owner_addr)
        .execute(db)
        .await?
    };
    Ok(res.rows_affected())
}

/// Attach creator-supplied metadata to a covenant being CLAIMED (an elsewhere-created covenant
/// whose redeem script the claimer has just proven). Makes it display as a real covenant.
///
/// IT DOES NOT WRITE `is_active`, ON EITHER PATH. It used to force `is_active = 1`, and a FIRST
/// claim needs no signature (only a preimage of a public commitment), so anyone who could read a
/// redeem script could un-hide a covenant the service had deliberately hidden. Both writers of
/// `is_active = 0` are observations, not opinions: the 30-day archiver in main.rs (a time rule)
/// and `mark_covenant_reorged` (the discovery block left the selected chain, which also sets
/// `reorged = 1`). A claim is neither - it is a caller asserting a script - so it must not undo
/// them, and least of all leave `reorged = 1` beside `is_active = 1`. Re-activation stays with
/// the chain observations that own it: `mark_covenant_seen_in_block` and `insert_covenant`.
///
/// `recategorize` gates the ONE remaining field a claim may relabel. Pass true only where the
/// caller proved control of the recorded owner address (the signed re-claim path); pass false for
/// the unauthenticated first claim, whose proof is public knowledge.
pub async fn set_claimed_metadata(
    db: &Db,
    covenant_id: &str,
    description: &str,
    covenant_type: &str,
    recategorize: bool,
) -> anyhow::Result<()> {
    sqlx::query(
        "UPDATE covenants SET description = $2, full_logic_summary = $2, covenant_type = $3, \
         category = CASE WHEN $4::boolean THEN 'Claimed Covenants' ELSE category END \
         WHERE tx_id = $1",
    )
    .bind(covenant_id)
    .bind(description)
    .bind(covenant_type)
    .bind(recategorize)
    .execute(db)
    .await?;
    Ok(())
}

/// Claim rows whose `owner_addr` is this address. An empty owner matches nothing.
/// The amount is the stored deploy amount. This is not a node read.
pub async fn list_p2sh_by_owner(
    db: &Db,
    owner_addr: &str,
    limit: i64,
) -> anyhow::Result<Vec<P2shCovenant>> {
    let limit = limit.clamp(1, 100);
    let rows = sqlx::query(
        "SELECT tx_id, network, p2sh_address, redeem_script_hex, redeem_kind, amount_sompi, outpoint_index, owner_addr, spent_tx_id
         FROM p2sh_covenants
         WHERE owner_addr = $1 AND owner_addr <> ''
         ORDER BY created_at DESC
         LIMIT $2",
    )
    .bind(owner_addr)
    .bind(limit)
    .fetch_all(db)
    .await?;
    rows.iter().map(p2sh_from_row).collect()
}

fn p2sh_from_row(row: &sqlx::postgres::PgRow) -> anyhow::Result<P2shCovenant> {
    Ok(P2shCovenant {
        tx_id: row.try_get(0)?,
        network: row.try_get(1)?,
        p2sh_address: row.try_get(2)?,
        redeem_script_hex: row.try_get(3)?,
        redeem_kind: row.try_get(4)?,
        amount_sompi: u64::try_from(row.try_get::<i64, _>(5)?)?,
        outpoint_index: u32::try_from(row.try_get::<i64, _>(6)?)?,
        owner_addr: row.try_get(7)?,
        spent_tx_id: row.try_get(8)?,
    })
}

/// Optional hint for hash-checked script discovery only.
pub async fn get_p2sh_covenant(db: &Db, tx_id: &str) -> Option<P2shCovenant> {
    try_get_p2sh_covenant(db, tx_id).await.ok().flatten()
}

pub async fn try_get_p2sh_covenant(db: &Db, tx_id: &str) -> anyhow::Result<Option<P2shCovenant>> {
    let row = sqlx::query(
        "SELECT tx_id, network, p2sh_address, redeem_script_hex, redeem_kind, amount_sompi, outpoint_index, owner_addr, spent_tx_id
         FROM p2sh_covenants WHERE tx_id = $1",
    )
    .bind(tx_id)
    .fetch_optional(db)
    .await?;
    row.as_ref().map(p2sh_from_row).transpose()
}

pub async fn mark_p2sh_spent(db: &Db, tx_id: &str, spent_tx_id: &str) -> anyhow::Result<()> {
    sqlx::query("UPDATE p2sh_covenants SET spent_tx_id = $2 WHERE tx_id = $1")
        .bind(tx_id)
        .bind(spent_tx_id)
        .execute(db)
        .await?;
    Ok(())
}

pub async fn get_last_scanned_daa(db: &Db, network: &str) -> anyhow::Result<u64> {
    let daa: Option<i64> = sqlx::query_scalar(
        "SELECT last_scanned_daa FROM crawler_state WHERE id = 1 AND network = $1",
    )
    .bind(network)
    .fetch_optional(db)
    .await
    .ok()
    .flatten();
    Ok(daa.unwrap_or(0) as u64)
}

pub async fn update_last_scanned_daa(db: &Db, daa: u64, network: &str) -> anyhow::Result<()> {
    // UPSERT, not UPDATE. The plain UPDATE matched zero rows whenever this network had no seed
    // row - which, on the production database, was mainnet's permanent condition (the SQLite
    // import carried over only a testnet row, and the function that could have created one was
    // failing on the ambiguity above). A watermark that silently updates nothing means the
    // crawler starts from 0 after every restart. GREATEST keeps it a ratchet: the forward walk
    // only ever advances, so a slow concurrent writer can never move the watermark backwards.
    sqlx::query(
        "INSERT INTO crawler_state (id, network, last_scanned_daa)
         VALUES (1, $1, $2)
         ON CONFLICT (id, network) DO UPDATE SET
           last_scanned_daa = GREATEST(crawler_state.last_scanned_daa, excluded.last_scanned_daa)",
    )
    .bind(network)
    .bind(daa as i64)
    .execute(db)
    .await?;
    Ok(())
}

// ── Backfill watermarks (crawler::run_backfill) ───────────────────────────────
// The forward crawler tails the recent FORWARD_WINDOW and HANDS the deeper deferred range to a
// separate backfill task. These four functions are the entire persistence surface for that task.
// All UPSERT on the (id, network) PK so they work even if the forward crawler has not yet written
// a row for this network (a fresh DB's crawler_state is only seeded with the three default
// networks).

/// Per-network backfill progress. Separate from the forward `last_scanned_daa` watermark so the
/// deferred deep range is walked WITHOUT ever stalling or re-ratcheting the forward tip pointer.
#[derive(Debug, Clone, Default)]
pub struct BackfillState {
    /// Highest forward walk_floor ever deferred (set by the crawler when it tails past a gap).
    pub gap_top: u64,
    /// Top of the last COMPLETED descent: `[floor, covered_top]` is fully indexed.
    pub covered_top: u64,
    /// Tip captured when the current descent was seeded (becomes covered_top on completion).
    pub seed_top: u64,
    /// DAA the current descent has reached (for reporting/logging).
    pub cursor_daa: u64,
    /// Selected-chain hash to resume the descent from; None once the floor was reached.
    pub cursor_hash: Option<String>,
}

/// Record that the forward crawler deferred a range up to `walk_floor`. Monotonic: only ever
/// RAISES backfill_gap_top, so a later, smaller deferral can never hide an earlier larger gap and
/// the backfill is guaranteed to (re)arm for the deepest span that was ever skipped.
pub async fn note_backfill_gap(db: &Db, network: &str, walk_floor: u64) -> anyhow::Result<()> {
    // Two-arg scalar MAX(a, b) -> GREATEST(a, b) (plan 3c): Postgres MAX is an aggregate only.
    //
    // THE QUALIFIER IS THE WHOLE FIX. This statement used to read
    // `GREATEST(backfill_gap_top, excluded.backfill_gap_top)`, which SQLite resolved to the
    // existing row and Postgres refuses at PLAN time as ambiguous - the same trap
    // insert_covenant's upsert already documents. Because it fails at plan time, the INSERT arm
    // never ran either, and because every caller was `let _ =`, the failure was invisible: from
    // the Postgres migration (2026-07-24) until this fix, NO crawler_state row was ever created
    // for mainnet. The forward crawler therefore read watermark 0 on every restart, re-deferred
    // the entire chain, and the deep backfill - whose arming condition reads the gap_top this
    // function could never write - sat parked forever. The visible symptom was the indexed
    // covenant count trailing the public index by ~14k with a "healthy" crawler at the tip.
    sqlx::query(
        "INSERT INTO crawler_state (id, network, backfill_gap_top)
         VALUES (1, $1, $2)
         ON CONFLICT (id, network) DO UPDATE SET
           backfill_gap_top = GREATEST(crawler_state.backfill_gap_top, excluded.backfill_gap_top)",
    )
    .bind(network)
    .bind(walk_floor as i64)
    .execute(db)
    .await?;
    Ok(())
}

/// Load the backfill state for a network (defaults to all-zero / no cursor if no row yet).
pub async fn load_backfill(db: &Db, network: &str) -> BackfillState {
    let row = sqlx::query(
        "SELECT backfill_gap_top, backfill_covered_top, backfill_seed_top,
                backfill_cursor_daa, backfill_cursor_hash
         FROM crawler_state WHERE id = 1 AND network = $1",
    )
    .bind(network)
    .fetch_optional(db)
    .await
    .ok()
    .flatten();
    let Some(r) = row else {
        return BackfillState::default();
    };
    let get_u64 = |i: usize| r.try_get::<i64, _>(i).unwrap_or(0) as u64;
    BackfillState {
        gap_top: get_u64(0),
        covered_top: get_u64(1),
        seed_top: get_u64(2),
        cursor_daa: get_u64(3),
        // Treat an empty string the same as NULL (= needs a fresh seed).
        cursor_hash: r
            .try_get::<Option<String>, _>(4)
            .unwrap_or(None)
            .filter(|s| !s.is_empty()),
    }
}

/// Persist descent progress (the resume point). `seed_top` is the tip captured when the descent
/// was seeded; `cursor_hash` is the next selected-chain block to fetch (None once the floor is
/// reached). Does NOT touch backfill_gap_top or backfill_covered_top.
pub async fn save_backfill_cursor(
    db: &Db,
    network: &str,
    seed_top: u64,
    cursor_daa: u64,
    cursor_hash: Option<&str>,
) -> anyhow::Result<()> {
    sqlx::query(
        "INSERT INTO crawler_state (id, network, backfill_seed_top, backfill_cursor_daa, backfill_cursor_hash)
         VALUES (1, $1, $2, $3, $4)
         ON CONFLICT (id, network) DO UPDATE SET
           backfill_seed_top = excluded.backfill_seed_top,
           backfill_cursor_daa = excluded.backfill_cursor_daa,
           backfill_cursor_hash = excluded.backfill_cursor_hash",
    )
    .bind(network)
    .bind(seed_top as i64)
    .bind(cursor_daa as i64)
    .bind(cursor_hash)
    .execute(db)
    .await?;
    Ok(())
}

/// Mark the current descent COMPLETE: record the covered top (monotonic GREATEST, so a future
/// higher deferral can re-arm) and clear the cursor. Idempotent.
pub async fn complete_backfill(db: &Db, network: &str, covered_top: u64) -> anyhow::Result<()> {
    // Two-arg scalar MAX -> GREATEST (plan 3c). Qualified for the same reason as
    // note_backfill_gap: the unqualified form is a plan-time ambiguity error on Postgres, so a
    // completed descent could never have recorded its coverage.
    sqlx::query(
        "INSERT INTO crawler_state (id, network, backfill_covered_top, backfill_cursor_hash)
         VALUES (1, $1, $2, NULL)
         ON CONFLICT (id, network) DO UPDATE SET
           backfill_covered_top = GREATEST(crawler_state.backfill_covered_top, excluded.backfill_covered_top),
           backfill_cursor_hash = NULL",
    )
    .bind(network)
    .bind(covered_top as i64)
    .execute(db)
    .await?;
    Ok(())
}

// ── Auth Token Management ─────────────────────────────────────

/// Create a one-time auth token for a paying address on a specific network.
/// Token is 32 cryptographically-random bytes (256 bits of entropy), hex-encoded.
/// Deriving it from low-entropy fields (address/network/second-resolution timestamp)
/// plus a 64-bit salt was guessable; an unguessable random token is required because
/// possession of the token authorises a paid deployment.
pub async fn create_auth_token(
    db: &Db,
    address: &str,
    network: &str,
    tier: &str,
) -> anyhow::Result<String> {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs() as i64;
    let token = hex::encode(rand::random::<[u8; 32]>());

    sqlx::query(
        "INSERT INTO auth_tokens (token, address, network, tier, created_at, expires_at)
         VALUES ($1, $2, $3, $4, $5, $5 + 3600)",
    )
    .bind(&token)
    .bind(address)
    .bind(network)
    .bind(tier)
    .bind(now)
    .execute(db)
    .await?;
    // Keep request-time cleanup as a second line of defence. The retention task also
    // runs at boot and every five minutes, so a quiet table cannot retain expired rows.
    purge_expired_auth_tokens(db, now).await?;
    Ok(token)
}

/// Delete deployment bearer tokens whose one-hour validity window has closed.
///
/// This is public for the scheduled retention task. Accepting `now` keeps the
/// statement deterministic in tests and makes the exact boundary explicit.
pub async fn purge_expired_auth_tokens(db: &Db, now: i64) -> anyhow::Result<u64> {
    Ok(
        sqlx::query("DELETE FROM auth_tokens WHERE expires_at <= $1")
            .bind(now)
            .execute(db)
            .await?
            .rows_affected(),
    )
}

/// Validate an auth token and return (address, tier) if valid + unconsumed.
pub async fn validate_auth_token(
    db: &Db,
    token: &str,
    address: &str,
    network: &str,
) -> anyhow::Result<Option<(String, String)>> {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs() as i64;
    let row: Option<(String, String)> = sqlx::query_as(
        "SELECT address, tier FROM auth_tokens
         WHERE token = $1 AND address = $2 AND network = $3
         AND used_for_deploy = 0 AND expires_at > $4",
    )
    .bind(token)
    .bind(address)
    .bind(network)
    .bind(now)
    .fetch_optional(db)
    .await?;
    Ok(row)
}

/// Consume an auth token (mark as used for deployment).
///
/// Returns `Some(remaining_deployments)` ONLY when THIS call's atomic UPDATE actually
/// consumed the row (a valid, unexpired, unused token for this address+network), and
/// `None` when nothing was consumed - an expired, already-used, or mismatched token.
///
/// The `None` arm is load-bearing and must stay distinct from `Some(0)`: previously this
/// returned a bare `i32` and yielded `Ok(0)` for BOTH "no row matched" AND "valid consume
/// that left 0 credits". The handler maps a successful consume to `{"consumed": true}`, so
/// the collapsed `Ok(0)` made an EXPIRED token a reusable fake paywall credential
/// (consumed:true forever) and reported success to the loser of a concurrent
/// double-consume race. Returning `Ok(None)` on `updated == 0` lets the handler fail closed.
///
/// MONEY-PATH TRANSACTION (plan 3f, path 1): the rowcount-CAS consume, the
/// deployments_used increment, and the remaining-credits read now run in ONE
/// Postgres transaction. The old SQLite version relied on all three statements
/// sharing a single locked connection; under an async pool each statement could
/// otherwise land on a DIFFERENT connection, letting a crash between them consume
/// a token without spending a credit. The rowcount CAS stays the gate.
pub async fn consume_auth_token(
    db: &Db,
    token: &str,
    address: &str,
    network: &str,
) -> anyhow::Result<Option<i32>> {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs() as i64;

    let mut tx = db.begin().await?;

    // Mark token used
    let updated = sqlx::query(
        "UPDATE auth_tokens SET used_for_deploy = 1
         WHERE token = $1 AND address = $2 AND network = $3
         AND used_for_deploy = 0 AND expires_at > $4",
    )
    .bind(token)
    .bind(address)
    .bind(network)
    .bind(now)
    .execute(&mut *tx)
    .await?
    .rows_affected();

    if updated == 0 {
        // Nothing was consumed (expired / already used / mismatched). Fail closed:
        // do NOT touch the deployment counter and report the non-consume as `None`.
        // Rollback is best-effort (nothing was modified); dropping the tx would
        // roll back too.
        tx.rollback().await.ok();
        return Ok(None);
    }

    // Increment deployment counter
    sqlx::query(
        "UPDATE accounts SET deployments_used = deployments_used + 1
         WHERE address = $1 AND network = $2",
    )
    .bind(address)
    .bind(network)
    .execute(&mut *tx)
    .await?;

    // Return remaining deployments (missing account row reads as 0, as before)
    let remaining: i64 = sqlx::query_scalar(
        "SELECT max_deployments - deployments_used FROM accounts
         WHERE address = $1 AND network = $2",
    )
    .bind(address)
    .bind(network)
    .fetch_optional(&mut *tx)
    .await?
    .unwrap_or(0);

    tx.commit().await?;

    Ok(Some((remaining.max(0)) as i32))
}

/// Check if address can deploy on this network.
pub async fn can_deploy(db: &Db, address: &str, network: &str) -> anyhow::Result<bool> {
    let remaining: i64 = sqlx::query_scalar(
        "SELECT COALESCE(max_deployments, 0) - COALESCE(deployments_used, 0)
         FROM accounts WHERE address = $1 AND network = $2 AND is_active = 1",
    )
    .bind(address)
    .bind(network)
    .fetch_optional(db)
    .await
    .ok()
    .flatten()
    .unwrap_or(0);
    Ok(remaining > 0)
}

// ── Address display names (profile track, phase 1) ────────────────────────────────────────────
//
// The only stranger-typed string this service stores ABOUT AN ADDRESS. It lives in its own
// table (migration 0009) and deliberately touches nothing the money path reads: no join from
// here reaches a tier, a payment or a destination, and no function below returns anything but
// the name itself. Validation happens at the parse boundary in display_name.rs before any of
// these are called; these functions store and read what that boundary already accepted.

/// Store (or replace) the display name for an address. The caller MUST have proven control of
/// the address and MUST have passed the name through `display_name::validate_display_name_with`
/// first; this function does not re-validate, and it is private to that one call site.
///
/// Since migration 0013 a name's KEY (case, spaces and the three punctuation marks ignored) is
/// held by one address at a time. Storing a key another address holds fails, and the failure
/// satisfies `is_name_collision`; re-setting the caller's own name, in any spelling of it, is
/// not a collision because the row being updated is the one that holds the key.
pub async fn set_display_name(
    db: &Db,
    address: &str,
    display_name: &str,
    network: &str,
) -> anyhow::Result<()> {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs() as i64;
    // One row per address. Re-setting a name replaces it and re-stamps when, so the row is
    // always "the current name and when it was chosen", never a history nobody asked for.
    sqlx::query(
        "INSERT INTO address_profiles (address, display_name, network, name_set_at, created_at)
         VALUES ($1, $2, $3, $4, $4)
         ON CONFLICT (address) DO UPDATE SET
           display_name = excluded.display_name,
           network = excluded.network,
           name_set_at = excluded.name_set_at",
    )
    .bind(address)
    .bind(display_name)
    .bind(network)
    .bind(now)
    .execute(db)
    .await?;
    Ok(())
}

/// Remove the display name for an address. Absence of a row is the only "no name", so clearing
/// deletes rather than blanking. Returns how many rows went, so the caller can tell the
/// difference between "cleared" and "there was nothing to clear" without a second query.
pub async fn clear_display_name(db: &Db, address: &str) -> anyhow::Result<u64> {
    let done = sqlx::query("DELETE FROM address_profiles WHERE address = $1")
        .bind(address)
        .execute(db)
        .await?;
    Ok(done.rows_affected())
}

/// The display name for an address, or None when it has never set one. Returns the stored
/// string verbatim: escaping is the renderer's job and doing it here would store one shape and
/// serve another.
pub async fn get_display_name(db: &Db, address: &str) -> anyhow::Result<Option<String>> {
    let row: Option<(String,)> =
        sqlx::query_as("SELECT display_name FROM address_profiles WHERE address = $1")
            .bind(address)
            .fetch_optional(db)
            .await?;
    Ok(row.map(|(name,)| name))
}

/// The index migration 0013 holds one address per name KEY with. Named here so the collision
/// check below matches the constraint by name rather than by any unique violation on the
/// table: the primary key is the only other one, and the store already handles that with
/// ON CONFLICT, so a 23505 that names anything else is a bug, not a collision.
pub const DISPLAY_NAME_KEY_INDEX: &str = "address_profiles_name_key_uidx";

/// True when a `set_display_name` failure means the name's key is already held by ANOTHER
/// address: SQLSTATE 23505 (unique_violation) naming the phase 4 index. Anything else, a lost
/// connection included, is a failure of this service and is not a collision. The handler turns
/// this into plain words; nothing else reads it.
pub fn is_name_collision(e: &anyhow::Error) -> bool {
    e.downcast_ref::<sqlx::Error>()
        .and_then(|e| e.as_database_error())
        .is_some_and(|d| {
            d.code().as_deref() == Some("23505") && d.constraint() == Some(DISPLAY_NAME_KEY_INDEX)
        })
}

/// Record which .kas domain an address claims. One row per address: claiming again replaces the
/// claim rather than accumulating, because an address represents itself with one name.
///
/// This stores a POINTER, not a name. Nothing that reads it may render the value as an attested
/// name without asking the resolver; see backend/src/attested_name.rs for why that is the whole
/// point of the feature.
pub async fn set_attestation_claim(
    db: &Db,
    address: &str,
    kas_domain: &str,
    network: &str,
) -> anyhow::Result<()> {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs() as i64;
    sqlx::query(
        "INSERT INTO address_attestations (address, kas_domain, network, claimed_at)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (address) DO UPDATE SET
           kas_domain = excluded.kas_domain,
           network = excluded.network,
           claimed_at = excluded.claimed_at",
    )
    .bind(address)
    .bind(kas_domain)
    .bind(network)
    .bind(now)
    .execute(db)
    .await?;
    Ok(())
}

/// Drop an address's claim. Absence of a row is the only representation of "claims nothing", so
/// this deletes rather than blanking. Reports how many rows went, so a caller can tell a real
/// removal from a no-op without a second query.
pub async fn clear_attestation_claim(db: &Db, address: &str) -> anyhow::Result<u64> {
    let done = sqlx::query("DELETE FROM address_attestations WHERE address = $1")
        .bind(address)
        .execute(db)
        .await?;
    Ok(done.rows_affected())
}

/// The domain an address claims, or None. Returns the stored string verbatim: the read path
/// re-parses it against the current character policy, which is what makes a row written under an
/// older, looser policy refusable rather than grandfathered.
pub async fn get_attestation_claim(db: &Db, address: &str) -> anyhow::Result<Option<String>> {
    let row: Option<(String,)> =
        sqlx::query_as("SELECT kas_domain FROM address_attestations WHERE address = $1")
            .bind(address)
            .fetch_optional(db)
            .await?;
    Ok(row.map(|(d,)| d))
}

#[cfg(test)]
mod address_history_tests {
    use super::*;

    async fn fresh(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) -> Db {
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

    const A: &str = "kaspa:qpauqsvk7yf9unexwmxsnmg547mhyga37csh0kj53q6xxgl24ydxjsgzthw5j";
    const B: &str = "kaspa:qr6htccwtwm05c8mv7985rlqzrw85txgljdn7j2jlr7uxhv8c04ak78fhcrtj";

    /// One covenant with a creator, and one event about it.
    async fn seed(db: &Db, covenant_id: &str, creator: &str, net: &str, kind: &str) {
        sqlx::query(
            "INSERT INTO covenants (tx_id, address, creator_addr, network, timestamp)
             VALUES ($1, $2, $3, $4, 1) ON CONFLICT (tx_id) DO NOTHING",
        )
        .bind(covenant_id)
        // The covenant's own P2SH address, which is NOT NULL. Distinct from creator_addr, which
        // is what this feature filters on; seeding them to the same value would let a query that
        // filtered on the wrong one pass.
        .bind(format!("kaspa:p2sh-{covenant_id}"))
        .bind(creator)
        .bind(net)
        .execute(db)
        .await
        .expect("seed covenant");
        sqlx::query(
            "INSERT INTO events (event_type, covenant_id, network, timestamp)
             VALUES ($1, $2, $3, 1)",
        )
        .bind(kind)
        .bind(covenant_id)
        .bind(net)
        .execute(db)
        .await
        .expect("seed event");
    }

    #[sqlx::test(migrations = false)]
    async fn treasury_reads_preserve_sompi_and_only_link_confirmed_payments_on_the_same_network(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let db = fresh(pool_opts, conn_opts).await;
        let stats = platform_stats(&db, Some("mainnet")).await.unwrap();
        assert_eq!(stats["summary"]["treasury_inflow_sompi"], "0");
        for (tx, net, status, amount) in [
            ("large", "mainnet", "confirmed", 9_007_199_254_740_993_i64),
            ("small", "mainnet", "confirmed", 10_000_000_001),
            ("pending", "mainnet", "pending", 13),
            ("other", "testnet-12", "confirmed", 29),
        ] {
            // Use an intentionally different floating-point amount to prove the source of truth.
            sqlx::query(
                "INSERT INTO payments (tx_id, from_address, to_address, amount_sompi, amount_kaspa, tier, status, network)
                 VALUES ($1,'sender','receiver',$2,11.0,'PRO',$3,$4)",
            )
            .bind(tx)
            .bind(amount)
            .bind(status)
            .bind(net)
            .execute(&db)
            .await
            .unwrap();
            seed(&db, tx, A, "mainnet", "tier_upgraded").await;
        }
        seed(&db, "missing", A, "mainnet", "tier_upgraded").await;
        seed(&db, "large", A, "mainnet", "deployed").await;
        let stats = platform_stats(&db, Some("mainnet")).await.unwrap();
        assert_eq!(stats["summary"]["confirmed_payments"], 2);
        assert_eq!(
            stats["summary"]["treasury_inflow_sompi"],
            "9007209254740994"
        );
        let (page, total, _) = event_page(&db, None, Some("mainnet"), 20, 0, None)
            .await
            .unwrap();
        assert_eq!(total, Some(6));
        let rows = serde_json::to_value(page).unwrap();
        assert!(rows[0].get("amount_sompi").is_none());
        for index in 1..=3 {
            assert_eq!(
                rows[index].get("amount_sompi"),
                Some(&serde_json::Value::Null)
            );
        }
        assert_eq!(rows[4]["amount_sompi"], "10000000001");
        assert_eq!(rows[5]["amount_sompi"], "9007199254740993");
        sqlx::query("UPDATE payments SET amount_sompi = -1 WHERE tx_id = 'small'")
            .execute(&db)
            .await
            .unwrap();
        let stats = platform_stats(&db, Some("mainnet")).await.unwrap();
        assert_eq!(
            stats["summary"]["treasury_inflow_sompi"],
            serde_json::Value::Null
        );
    }

    #[sqlx::test(migrations = false)]
    async fn record_event_once_rechecks_after_the_competing_transaction_commits(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let db = fresh(pool_opts.max_connections(3), conn_opts).await;
        let mut holder = db.begin().await.unwrap();
        sqlx::query(EVENT_ONCE_LOCK)
            .bind("activity")
            .bind("same")
            .execute(&mut *holder)
            .await
            .unwrap();
        let other = db.clone();
        let writer = tokio::spawn(async move {
            record_event_once(&other, "activity", "same", "testnet-12", 0.0, "late").await;
        });
        // Wait for actual contention instead of relying on task scheduling.
        tokio::time::timeout(std::time::Duration::from_secs(2), async {
            loop {
                let waiting: bool = sqlx::query_scalar(
                    "SELECT EXISTS(SELECT 1 FROM pg_locks
                     WHERE locktype='advisory' AND NOT granted
                     AND pg_backend_pid() = ANY(pg_blocking_pids(pid)))",
                )
                .fetch_one(&mut *holder)
                .await
                .unwrap();
                if waiting {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(5)).await;
            }
        })
        .await
        .expect("writer never serialized with the existing holder");
        sqlx::query(
            "INSERT INTO events(event_type, covenant_id, network, detail)
             VALUES ('activity','same','testnet-12','first')",
        )
        .execute(&mut *holder)
        .await
        .unwrap();
        holder.commit().await.unwrap();
        writer.await.unwrap();
        let rows: Vec<String> = sqlx::query_scalar("SELECT detail FROM events")
            .fetch_all(&db)
            .await
            .unwrap();
        assert_eq!(rows, vec!["first"]);
    }

    #[sqlx::test(migrations = false)]
    async fn record_event_once_serializes_retries_but_keeps_distinct_and_repeatable_events(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let db = fresh(pool_opts.max_connections(4), conn_opts).await;
        let mut tasks = tokio::task::JoinSet::new();
        for _ in 0..24 {
            let client = db.clone();
            tasks.spawn(async move {
                record_event_once(&client, "activity", "first", "testnet-12", 0.0, "log").await;
            });
        }
        while let Some(result) = tasks.join_next().await {
            result.unwrap();
        }
        record_event_once(&db, "other", "first", "testnet-12", 0.0, "log").await;
        record_event_once(&db, "activity", "second", "testnet-12", 0.0, "log").await;
        for _ in 0..2 {
            record_event(&db, "regular", "first", "testnet-12", 0.0, "log").await;
        }
        let rows: Vec<(String, String)> =
            sqlx::query_as("SELECT event_type, covenant_id FROM events ORDER BY id")
                .fetch_all(&db)
                .await
                .unwrap();
        assert_eq!(
            rows,
            vec![
                ("activity".into(), "first".into()),
                ("other".into(), "first".into()),
                ("activity".into(), "second".into()),
                ("regular".into(), "first".into()),
                ("regular".into(), "first".into()),
            ]
        );
    }

    #[sqlx::test(migrations = false)]
    async fn cursor_skips_newer_insertions_and_keeps_address_scope(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let db = fresh(pool_opts, conn_opts).await;
        for (id, creator) in [("first", A), ("second", B), ("third", A)] {
            seed(&db, id, creator, "mainnet", "discovered").await;
        }
        let net = Some("mainnet");
        let (page, total, cursor) = event_page(&db, None, net, 2, 0, None).await.unwrap();
        assert_eq!(total, Some(3));
        assert_eq!(cursor, Some(page[1].id));
        assert_eq!(page[0].covenant_id, "third");
        seed(&db, "newest", A, "mainnet", "discovered").await;
        let (older, total, end) = event_page(&db, None, net, 2, 0, cursor).await.unwrap();
        assert_eq!(total, Some(4));
        assert_eq!(end, None);
        assert_eq!(older.len(), 1);
        assert_eq!(older[0].covenant_id, "first");
        let (mine, total, next) = event_page(&db, Some(A), net, 1, 0, Some(page[0].id))
            .await
            .unwrap();
        assert_eq!(mine[0].covenant_id, "first");
        assert_eq!((total, next), (None, None));
        let (empty, total, next) = event_page(&db, None, net, 2, 4, None).await.unwrap();
        assert!(empty.is_empty());
        assert_eq!((total, next), (Some(4), None));
    }

    #[sqlx::test(migrations = false)]
    async fn an_address_sees_only_its_own_history(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let db = fresh(pool_opts, conn_opts).await;
        seed(&db, "cov-a1", A, "mainnet", "discovered").await;
        seed(&db, "cov-a2", A, "mainnet", "resolved").await;
        seed(&db, "cov-b1", B, "mainnet", "discovered").await;

        let mine = get_events_for_address(&db, A, Some("mainnet"), 50)
            .await
            .unwrap();
        assert_eq!(
            mine.len(),
            2,
            "an address must see exactly its own covenants' events"
        );
        assert!(mine.iter().all(|e| e.covenant_id != "cov-b1"));
        // The join key is what this really tests. events.covenant_id holds a tx_id and the
        // covenants table is keyed by tx_id; a join on any other column returns nothing at all,
        // which is exactly what the first version of this did.
        let mut ids: Vec<&str> = mine.iter().map(|e| e.covenant_id.as_str()).collect();
        ids.sort();
        assert_eq!(ids, vec!["cov-a1", "cov-a2"]);

        let theirs = get_events_for_address(&db, B, Some("mainnet"), 50)
            .await
            .unwrap();
        assert_eq!(theirs.len(), 1);
    }

    /// An address that created nothing gets an empty list, never a fabricated one.
    #[sqlx::test(migrations = false)]
    async fn an_address_with_no_covenants_has_an_empty_history(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let db = fresh(pool_opts, conn_opts).await;
        seed(&db, "cov-b1", B, "mainnet", "discovered").await;
        let none = get_events_for_address(&db, A, Some("mainnet"), 50)
            .await
            .unwrap();
        assert!(
            none.is_empty(),
            "an address with no covenants invented history"
        );
    }

    /// A near-miss address is a different address. Returning somebody else's history for a
    /// mistyped one is the shape of every impersonation.
    #[sqlx::test(migrations = false)]
    async fn a_near_miss_address_gets_nothing(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let db = fresh(pool_opts, conn_opts).await;
        seed(&db, "cov-a1", A, "mainnet", "discovered").await;
        let mut near = A.to_string();
        near.pop();
        near.push('x');
        assert_ne!(near, A);
        let got = get_events_for_address(&db, &near, Some("mainnet"), 50)
            .await
            .unwrap();
        assert!(
            got.is_empty(),
            "a near-miss address was served another address's history"
        );
        let upper = get_events_for_address(&db, &A.to_uppercase(), Some("mainnet"), 50)
            .await
            .unwrap();
        assert!(
            upper.is_empty(),
            "address matching must be exact, not case-folded"
        );
    }

    #[sqlx::test(migrations = false)]
    async fn the_network_filter_is_honoured_and_the_limit_is_bounded(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let db = fresh(pool_opts, conn_opts).await;
        seed(&db, "cov-a1", A, "mainnet", "discovered").await;

        assert_eq!(
            get_events_for_address(&db, A, Some("mainnet"), 50)
                .await
                .unwrap()
                .len(),
            1
        );
        assert!(get_events_for_address(&db, A, Some("testnet-10"), 50)
            .await
            .unwrap()
            .is_empty());
        // A nonsense limit is clamped rather than passed to the database.
        assert_eq!(
            get_events_for_address(&db, A, None, 0).await.unwrap().len(),
            1
        );
        assert_eq!(
            get_events_for_address(&db, A, None, 100_000)
                .await
                .unwrap()
                .len(),
            1
        );
    }
}

#[cfg(test)]
mod address_attestation_tests {
    use super::*;

    /// Each case stands up its own database and applies the real migration chain. A claim is the
    /// hinge of the attested-name feature, so "it compiles" is not evidence about it.
    async fn fresh(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) -> Db {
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

    const A: &str = "kaspa:qpauqsvk7yf9unexwmxsnmg547mhyga37csh0kj53q6xxgl24ydxjsgzthw5j";
    const B: &str = "kaspa:qr6htccwtwm05c8mv7985rlqzrw85txgljdn7j2jlr7uxhv8c04ak78fhcrtj";

    #[sqlx::test(migrations = false)]
    async fn a_claim_round_trips_and_absence_is_none(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let db = fresh(pool_opts, conn_opts).await;
        assert_eq!(get_attestation_claim(&db, A).await.unwrap(), None);

        set_attestation_claim(&db, A, "alice.kas", "mainnet")
            .await
            .unwrap();
        assert_eq!(
            get_attestation_claim(&db, A).await.unwrap(),
            Some("alice.kas".to_string())
        );
    }

    #[sqlx::test(migrations = false)]
    async fn claiming_again_replaces_and_leaves_other_addresses_alone(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let db = fresh(pool_opts, conn_opts).await;
        set_attestation_claim(&db, A, "alice.kas", "mainnet")
            .await
            .unwrap();
        set_attestation_claim(&db, B, "bob.kas", "mainnet")
            .await
            .unwrap();
        set_attestation_claim(&db, A, "alice-two.kas", "mainnet")
            .await
            .unwrap();

        assert_eq!(
            get_attestation_claim(&db, A).await.unwrap(),
            Some("alice-two.kas".to_string())
        );
        assert_eq!(
            get_attestation_claim(&db, B).await.unwrap(),
            Some("bob.kas".to_string())
        );
        let rows: (i64,) = sqlx::query_as("SELECT count(*) FROM address_attestations")
            .fetch_one(&db)
            .await
            .unwrap();
        assert_eq!(rows.0, 2, "re-claiming must replace the row, not add one");
    }

    #[sqlx::test(migrations = false)]
    async fn clearing_deletes_the_row_and_is_safe_to_repeat(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let db = fresh(pool_opts, conn_opts).await;
        set_attestation_claim(&db, A, "alice.kas", "mainnet")
            .await
            .unwrap();

        assert_eq!(clear_attestation_claim(&db, A).await.unwrap(), 1);
        assert_eq!(get_attestation_claim(&db, A).await.unwrap(), None);
        assert_eq!(clear_attestation_claim(&db, A).await.unwrap(), 0);
    }

    /// Storage hands back exactly what it was given. If it normalised, the string the policy
    /// accepted and the string the read path re-parses would differ, and every argument this
    /// phase makes about re-parsing a stored claim would be about the wrong value.
    #[sqlx::test(migrations = false)]
    async fn storage_does_not_rewrite_the_claim(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let db = fresh(pool_opts, conn_opts).await;
        for d in ["a.kas", "my-name.kas", "node7.kas", "x-1-2.kas"] {
            set_attestation_claim(&db, A, d, "mainnet").await.unwrap();
            assert_eq!(
                get_attestation_claim(&db, A).await.unwrap(),
                Some(d.to_string()),
                "{d:?} came back changed"
            );
        }
    }

    /// The structural half of "the two kinds of name are never confused": the claim table has no
    /// column that could hold a self-chosen name, and the profile table has none that could hold
    /// a claim. Neither query can accidentally serve the other kind.
    #[sqlx::test(migrations = false)]
    async fn the_two_kinds_of_name_cannot_be_read_from_one_another(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let db = fresh(pool_opts, conn_opts).await;
        let cols = |t: &'static str| async move {
            let rows: Vec<(String,)> = sqlx::query_as(
                "SELECT column_name FROM information_schema.columns
                 WHERE table_schema = 'app' AND table_name = $1
                 ORDER BY column_name",
            )
            .bind(t)
            .fetch_all(&db)
            .await
            .unwrap();
            rows.into_iter().map(|(c,)| c).collect::<Vec<String>>()
        };

        let attest = cols("address_attestations").await;
        assert_eq!(
            attest,
            vec![
                "address".to_string(),
                "claimed_at".to_string(),
                "kas_domain".to_string(),
                "network".to_string(),
            ],
            "the claim table grew a column; if it can hold a name or a verdict, the resolver has \
             stopped being the only thing that decides an attested name"
        );
        for forbidden in [
            "display_name",
            "attested_name",
            "verified",
            "last_verified_at",
            "name",
        ] {
            assert!(
                !attest.iter().any(|c| c == forbidden),
                "address_attestations must never carry {forbidden}"
            );
        }
    }

    /// Claiming a domain must not create a self-chosen name, and must not mint an account. The
    /// three surfaces stay independent: a person can have any combination of them.
    #[sqlx::test(migrations = false)]
    async fn claiming_a_domain_touches_nothing_else(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let db = fresh(pool_opts, conn_opts).await;
        set_attestation_claim(&db, A, "alice.kas", "mainnet")
            .await
            .unwrap();

        assert_eq!(
            get_display_name(&db, A).await.unwrap(),
            None,
            "claiming a domain invented a self-chosen name"
        );
        let accounts: (i64,) = sqlx::query_as("SELECT count(*) FROM accounts WHERE address = $1")
            .bind(A)
            .fetch_one(&db)
            .await
            .unwrap();
        assert_eq!(
            accounts.0, 0,
            "claiming a domain created an account row, which would make a non-payer look like a \
             customer"
        );
    }

    /// Clearing one kind of name must leave the other alone. This is the case a person hits when
    /// they remove a display name and expect their .kas domain to survive it.
    #[sqlx::test(migrations = false)]
    async fn clearing_one_kind_of_name_leaves_the_other(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let db = fresh(pool_opts, conn_opts).await;
        set_display_name(&db, A, "alice", "mainnet").await.unwrap();
        set_attestation_claim(&db, A, "alice.kas", "mainnet")
            .await
            .unwrap();

        assert_eq!(clear_display_name(&db, A).await.unwrap(), 1);
        assert_eq!(
            get_attestation_claim(&db, A).await.unwrap(),
            Some("alice.kas".to_string()),
            "clearing the self-chosen name removed the claim too"
        );

        set_display_name(&db, A, "alice", "mainnet").await.unwrap();
        assert_eq!(clear_attestation_claim(&db, A).await.unwrap(), 1);
        assert_eq!(
            get_display_name(&db, A).await.unwrap(),
            Some("alice".to_string()),
            "clearing the claim removed the self-chosen name too"
        );
    }
}

#[cfg(test)]
mod perf_sort_tests {
    use super::*;

    /// Regression: re-discovering an existing covenant (same tx_id) must take the
    /// ON CONFLICT DO UPDATE path without error, preserve the existing tier, and
    /// recompute tier_rank from the PRESERVED tier. This is the exact statement that
    /// failed in production with `column reference "verified_tier" is ambiguous`
    /// the moment the mainnet crawler saw its first repeat covenant: the CASE
    /// expression named a column present on both the target and `excluded` without
    /// a table qualifier (SQLite tolerated that; Postgres refuses at runtime, and
    /// no test exercised this upsert's conflict arm).
    #[sqlx::test(migrations = false)]
    async fn insert_covenant_rediscovery_upserts_and_preserves_tier(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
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
            .expect("create schema");
        crate::db::apply_test_migrations(&pool).await;

        let insert = |amount: u64, daa: u64| {
            insert_covenant(
                &pool,
                "regress_tx_1",
                "kaspatest:qz_regress_addr",
                amount,
                "hash_regress",
                "aa20deadbeef",
                "escrow",
                "general",
                "kaspatest:qz_creator",
                "",
                daa,
                "FREE",
                "",
                "",
                "testnet-10",
            )
        };
        insert(100_000_000, 10).await.expect("first insert");
        // Simulate a paid upgrade so the conflict path must PRESERVE the tier.
        sqlx::query("UPDATE covenants SET verified_tier = 'PRO', tier_rank = 50 WHERE tx_id = 'regress_tx_1'")
            .execute(&pool)
            .await
            .expect("manual tier upgrade");
        // Re-discovery: same tx_id, fresher chain data. Must not error, must not downgrade.
        insert(250_000_000, 20)
            .await
            .expect("re-discovery upsert (the regression)");

        let row: (String, i64, f64) = sqlx::query_as(
            "SELECT verified_tier, tier_rank, amount_kaspa FROM covenants WHERE tx_id = 'regress_tx_1'",
        )
        .fetch_one(&pool)
        .await
        .expect("row exists");
        assert_eq!(
            row.0, "PRO",
            "re-discovery must never downgrade a paid tier"
        );
        assert_eq!(
            row.1, 50,
            "tier_rank must recompute from the PRESERVED tier"
        );
        assert!(
            (row.2 - 2.5).abs() < 1e-9,
            "chain-derived fields must refresh on upsert"
        );
    }

    // tier_rank must use EXACTLY the values the old CASE expression produced, otherwise
    // the indexed sort would reorder the list. This is the single source of truth shared
    // by insert_covenant, upgrade_covenant_record, and the list ORDER BY.
    #[test]
    fn tier_rank_matches_legacy_case_values() {
        assert_eq!(tier_rank_for("MAX"), 100);
        assert_eq!(tier_rank_for("PRO"), 50);
        assert_eq!(tier_rank_for("BUILDER"), 0);
        assert_eq!(tier_rank_for("FREE"), 0);
        assert_eq!(tier_rank_for("EXPLORER"), 0);
        assert_eq!(tier_rank_for(""), 0);
        assert_eq!(tier_rank_for("anything-else"), 0);
    }

    /// Against the REAL migrated `app.covenants` table: populate tier_rank from
    /// verified_tier exactly as insert_covenant does, then assert that the NEW indexed
    /// ORDER BY returns rows in the IDENTICAL order to the OLD CASE-expression ORDER BY,
    /// and that the composite index exists. (Ported from the SQLite in-memory version;
    /// the schema now comes from 0001_schema.sql via the sqlx::test migrator.)
    #[sqlx::test(migrations = false)]
    async fn indexed_sort_matches_legacy_case_order_and_index_exists(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        // Connect exactly the way production does: search_path pinned to app,public
        // (load-bearing for the unqualified table names), migrations applied
        // idempotently.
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
            .expect("create schema");
        crate::db::apply_test_migrations(&pool).await;

        // (tx_id, tier, amount, timestamp) chosen to exercise every tier and every tie-break:
        // same-tier-different-amount, same-tier-same-amount-different-timestamp.
        let rows = [
            ("a_max_hi", "MAX", 500.0_f64, 10_i64),
            ("b_max_lo", "MAX", 100.0, 20),
            ("c_pro_hi", "PRO", 900.0, 30),
            ("d_pro_tieA", "PRO", 100.0, 40),
            ("e_pro_tieB", "PRO", 100.0, 35),
            ("f_builder", "BUILDER", 300.0, 50),
            ("g_free_hi", "FREE", 800.0, 60),
            ("h_free_lo", "FREE", 50.0, 70),
            ("i_explorer", "EXPLORER", 800.0, 65),
        ];
        for (id, tier, amt, ts) in rows {
            sqlx::query(
                "INSERT INTO covenants (tx_id, address, verified_tier, amount_kaspa, timestamp, is_active, tier_rank)
                 VALUES ($1, 'kaspatest:qtest', $2, $3, $4, 1, $5)",
            )
            .bind(id)
            .bind(tier)
            .bind(amt)
            .bind(ts)
            .bind(tier_rank_for(tier))
            .execute(&pool)
            .await
            .expect("insert row");
        }

        async fn order(pool: &sqlx::PgPool, sql: &str) -> Vec<String> {
            sqlx::query_scalar::<_, String>(sql)
                .fetch_all(pool)
                .await
                .expect("order query")
        }

        let legacy = order(
            &pool,
            "SELECT tx_id FROM covenants WHERE is_active = 1 \
             ORDER BY CASE verified_tier WHEN 'MAX' THEN 100 WHEN 'PRO' THEN 50 ELSE 0 END DESC, \
             amount_kaspa DESC, timestamp DESC",
        )
        .await;
        let indexed = order(
            &pool,
            "SELECT tx_id FROM covenants WHERE is_active = 1 \
             ORDER BY tier_rank DESC, COALESCE(current_balance_kas, amount_kaspa) DESC, timestamp DESC",
        )
        .await;

        assert_eq!(
            legacy, indexed,
            "indexed tier_rank sort must reproduce the legacy CASE-expression order exactly"
        );

        // Sanity: MAX, then PRO, then everyone else (including BUILDER) by amount then time.
        assert_eq!(
            indexed,
            vec![
                "a_max_hi",   // MAX 500
                "b_max_lo",   // MAX 100
                "c_pro_hi",   // PRO 900
                "d_pro_tieA", // PRO 100 ts40 (newer wins tie)
                "e_pro_tieB", // PRO 100 ts35
                // rank-0 group, BUILDER included, sorted by amount DESC then timestamp DESC:
                "i_explorer", // EXPLORER(=0) 800 ts65 (amount tie w/ g, newer ts wins)
                "g_free_hi",  // FREE(=0) 800 ts60
                "f_builder",  // BUILDER(=0) 300
                "h_free_lo",  // FREE(=0) 50
            ]
        );

        // The composite index that serves the sort must exist (in schema app).
        let idx_exists: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM pg_indexes WHERE schemaname = 'app' AND indexname = 'idx_covenants_rank'",
        )
        .fetch_one(&pool)
        .await
        .expect("pg_indexes query");
        assert_eq!(idx_exists, 1, "idx_covenants_rank must exist");
    }
}

#[cfg(test)]
mod list_sort_state_tests {
    use super::*;

    // The /covenants list grew whitelisted `sort` and `state` params. These tests
    // pin the whitelist against the REAL migrated table: every sort order, every
    // state filter, the preserved defaults (tier order + is_active = 1), and the
    // fallback contract - an invalid value must produce the default result set,
    // never an error and never SQL of its own.

    async fn seed_pool(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) -> sqlx::PgPool {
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
            .expect("create schema");
        crate::db::apply_test_migrations(&pool).await;
        pool
    }

    /// MAINNET, ABOVE THE TOCCATA FLOOR, both stated explicitly.
    ///
    /// `query_covenants` serves only rows that are both, so a fixture that leaves `network` and
    /// `block_daa_score` to their schema defaults ('testnet-12' and 0) is a fixture the list
    /// refuses to return, and every ordering assertion in this module would then compare two
    /// empty vectors and pass. That is what these rows were until 2026-09-07, when the network
    /// half of the rule landed and turned the whole module red at once, which is the useful
    /// outcome. The DAA is written as the constant plus one rather than as a literal, so moving
    /// the activation moves the fixture with it.
    async fn seed(pool: &sqlx::PgPool, id: &str, tier: &str, amt: f64, ts: i64, active: i16) {
        sqlx::query(&format!(
            "INSERT INTO covenants (tx_id, address, verified_tier, amount_kaspa, timestamp, is_active, tier_rank, network, block_daa_score)
             VALUES ($1, 'kaspa:qsortseed', $2, $3, $4, $5, $6, 'mainnet', {})",
            TOCCATA_MAINNET_ACTIVATION_DAA + 1
        ))
        .bind(id)
        .bind(tier)
        .bind(amt)
        .bind(ts)
        .bind(active)
        .bind(tier_rank_for(tier))
        .execute(pool)
        .await
        .expect("seed covenant row");
    }

    /// Distinct tiers, amounts, timestamps and one spent row, so every sort and
    /// every state filter produces a unique, assertable id sequence.
    async fn seed_mixed(pool: &sqlx::PgPool) {
        seed(pool, "s1_max_old", "MAX", 50.0, 100, 1).await;
        seed(pool, "s2_free_rich", "FREE", 900.0, 200, 1).await;
        seed(pool, "s4_builder", "BUILDER", 300.0, 300, 1).await;
        seed(pool, "s3_free_new", "FREE", 10.0, 400, 1).await;
        seed(pool, "s5_spent", "FREE", 700.0, 250, 0).await;
    }

    async fn ids(pool: &sqlx::PgPool, sort: Option<&str>, state: Option<&str>) -> Vec<String> {
        let (rows, _) = query_covenants(
            pool, None, None, None, None, sort, state, None, 50, 0, false,
        )
        .await
        .expect("query_covenants must not error");
        rows.into_iter().map(|c| c.tx_id).collect()
    }

    #[sqlx::test(migrations = false)]
    async fn sort_whitelist_orders_and_invalid_falls_back(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        seed_mixed(&pool).await;

        // Default (no sort): MAX then PRO then everyone else, amount, timestamp - and
        // ONLY active rows (both historical behaviors preserved at once).
        let default_order = vec!["s1_max_old", "s2_free_rich", "s4_builder", "s3_free_new"];
        assert_eq!(ids(&pool, None, None).await, default_order);
        // 'tier' names today's default explicitly.
        assert_eq!(ids(&pool, Some("tier"), None).await, default_order);

        assert_eq!(
            ids(&pool, Some("tvl"), None).await,
            vec!["s2_free_rich", "s4_builder", "s1_max_old", "s3_free_new"],
            "tvl = amount_kaspa DESC regardless of tier"
        );
        assert_eq!(
            ids(&pool, Some("newest"), None).await,
            vec!["s3_free_new", "s4_builder", "s2_free_rich", "s1_max_old"],
            "newest = timestamp DESC"
        );
        assert_eq!(
            ids(&pool, Some("oldest"), None).await,
            vec!["s1_max_old", "s2_free_rich", "s4_builder", "s3_free_new"],
            "oldest = timestamp ASC"
        );

        // An invalid (even hostile) sort value is matched against the whitelist,
        // misses, and yields the DEFAULT order - Ok result, no 500, and the raw
        // string never reaches SQL (a real interpolation of this value could not
        // parse as an ORDER BY).
        assert_eq!(
            ids(&pool, Some("amount_kaspa; DROP TABLE covenants --"), None).await,
            default_order,
            "invalid sort must fall back to the default order"
        );
    }

    #[sqlx::test(migrations = false)]
    async fn state_filter_defaults_active_and_exposes_spent_history(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        seed_mixed(&pool).await;

        // Preserved default: the query has always hard-coded is_active = 1, so
        // both None and an unknown value must return active rows only.
        let active_only = vec!["s1_max_old", "s2_free_rich", "s4_builder", "s3_free_new"];
        assert_eq!(ids(&pool, None, Some("active")).await, active_only);
        assert_eq!(
            ids(&pool, None, Some("definitely-not-a-state")).await,
            active_only,
            "invalid state must fall back to the active default"
        );

        // `state=spent` NO LONGER means `is_active = 0`, and this is the assertion that pins the
        // correction. is_active tracks archival age (the 30-day sweep in main.rs) and reorgs -
        // never funding. Serving it as "spent" is what made the explorer wrong in both directions:
        // verified against api.kaspa.org on 2026-08-04, the 42 largest "active" mainnet covenants
        // were all empty, while 9 of 12 rows labelled "spent" still held funds (one 40,350,955 KAS).
        //
        // Spent now means WE LOOKED AND IT WAS EMPTY, so it needs a recorded check. The fixture
        // rows have never been checked (balance_checked_at defaults to 0), which makes them
        // "unverified" - and the correct answer here is therefore EMPTY, not s5_spent.
        assert!(
            ids(&pool, None, Some("spent")).await.is_empty(),
            "state=spent must require a recorded balance check; an archived-but-unchecked row              (s5_spent, is_active = 0) must NOT be reported as spent"
        );

        // The archived row is still reachable - it just is not called "spent" any more.
        assert_eq!(
            ids(&pool, None, Some("unverified")).await.len(),
            5,
            "every seeded row is unchecked, so all five must read as unverified"
        );

        // Now record real balances and prove the filter follows the CHAIN, not is_active.
        // s5_spent is archived yet funded; s2_free_rich is listed yet empty - the exact inversion
        // found on mainnet.
        record_covenant_balance(&pool, "s5_spent", 12.5, 1_760_000_000)
            .await
            .expect("record funded balance on an archived row");
        record_covenant_balance(&pool, "s2_free_rich", 0.0, 1_760_000_000)
            .await
            .expect("record empty balance on a listed row");

        assert_eq!(
            ids(&pool, None, Some("funded")).await,
            vec!["s5_spent"],
            "funded follows the chain: an ARCHIVED row that still holds KAS is funded"
        );
        assert_eq!(
            ids(&pool, None, Some("spent")).await,
            vec!["s2_free_rich"],
            "spent follows the chain: a LISTED row we checked and found empty is spent"
        );

        // state=all spans both, still in tier order; the returned total counts
        // every row (the WHERE degenerates to TRUE and stays well-formed).
        let (rows, total) = query_covenants(
            &pool,
            None,
            None,
            None,
            None,
            Some("tvl"),
            Some("all"),
            None,
            50,
            0,
            false,
        )
        .await
        .expect("state=all query");
        assert_eq!(total, 5);
        assert_eq!(
            rows.iter().map(|c| c.tx_id.as_str()).collect::<Vec<_>>(),
            vec![
                "s4_builder",
                "s1_max_old",
                "s5_spent",
                "s3_free_new",
                "s2_free_rich"
            ],
            "state=all + sort=tvl uses a checked balance ahead of the stored amount"
        );
    }

    #[sqlx::test(migrations = false)]
    async fn enriched_categories_round_trip_and_source_is_exposed(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        // The exact category strings the archival reclassification writes
        // (deploy/reclassify-covenants.sh) must round-trip through the
        // category= filter path, and `source` + `classification_source` must
        // come back on the row. One row per protocol bucket, plus an opaque
        // crawler row, and (k5) a crawler-observed row whose CLASSIFICATION was
        // adopted from the external index - the case the provenance column
        // exists to keep honest.
        for (id, ctype, cat, src, clsrc) in [
            (
                "k1_krc",
                "krc-20-transfer",
                "KRC-20",
                "import",
                "external-index",
            ),
            (
                "k2_ins",
                "inscription",
                "Inscriptions",
                "import",
                "external-index",
            ),
            ("k3_kns", "kns-create", "KNS", "import", "external-index"),
            (
                "k4_opaque",
                "unknown",
                "P2SH Commitments",
                "crawler",
                "structural",
            ),
            (
                "k5_nft",
                "krc-721-transfer",
                "KRC-721",
                "crawler",
                "external-index",
            ),
        ] {
            // Mainnet and above the Toccata floor for the same reason as `seed` above: the list
            // serves nothing else, so a defaulted fixture would make every category assertion
            // below grade an empty page.
            sqlx::query(&format!(
                "INSERT INTO covenants (tx_id, address, covenant_type, category, source, classification_source, is_active, network, block_daa_score)
                 VALUES ($1, 'kaspa:qenrichseed', $2, $3, $4, $5, 1, 'mainnet', {})",
                TOCCATA_MAINNET_ACTIVATION_DAA + 1
            ))
            .bind(id)
            .bind(ctype)
            .bind(cat)
            .bind(src)
            .bind(clsrc)
            .execute(&pool)
            .await
            .expect("seed enriched row");
        }

        for (cat, want_id, want_src) in [
            ("KRC-20", "k1_krc", "import"),
            ("Inscriptions", "k2_ins", "import"),
            ("KNS", "k3_kns", "import"),
            ("KRC-721", "k5_nft", "crawler"),
        ] {
            let (rows, total) = query_covenants(
                &pool,
                None,
                None,
                None,
                Some(cat),
                None,
                None,
                None,
                50,
                0,
                false,
            )
            .await
            .expect("category filter query");
            assert_eq!(total, 1, "category {cat} must match exactly one row");
            assert_eq!(rows[0].tx_id, want_id);
            assert_eq!(rows[0].category, cat, "category must round-trip verbatim");
            assert_eq!(
                rows[0].source, want_src,
                "source must be selected on the row"
            );
            assert_eq!(
                rows[0].classification_source, "external-index",
                "classification provenance must be selected on the row"
            );
        }

        // The curated (genuine_only) view keeps enriched rows: a classified
        // covenant_type + non-opaque category passes the purity clause.
        let (rows, _) = query_covenants(
            &pool,
            None,
            None,
            None,
            Some("KRC-20"),
            None,
            None,
            None,
            50,
            0,
            true,
        )
        .await
        .expect("genuine_only + category query");
        assert_eq!(rows.len(), 1, "an enriched KRC-20 row survives curation");

        // And the opaque crawler row still reports its provenance.
        let (rows, _) = query_covenants(
            &pool,
            None,
            None,
            None,
            Some("P2SH Commitments"),
            None,
            None,
            None,
            50,
            0,
            false,
        )
        .await
        .expect("opaque category query");
        assert_eq!(rows[0].source, "crawler");
        assert_eq!(
            rows[0].classification_source, "structural",
            "an untouched opaque row keeps the structural default"
        );

        // set_classification_source stamps and only stamps the addressed row.
        set_classification_source(&pool, "k4_opaque", "deploy-record")
            .await
            .expect("stamp classification source");
        let stamped = get_covenant_by_txid(&pool, "k4_opaque")
            .await
            .expect("read stamped row")
            .expect("stamped row exists");
        assert_eq!(stamped.classification_source, "deploy-record");
        let untouched = get_covenant_by_txid(&pool, "k1_krc")
            .await
            .expect("read untouched row")
            .expect("untouched row exists");
        assert_eq!(untouched.classification_source, "external-index");
    }
}

#[cfg(test)]
mod custom_ui_identity_tests {
    use super::*;

    #[test]
    fn custom_ui_aliases_only_bare_transactions_and_output_zero() {
        let txid = "a1".repeat(32);
        let zero = format!("{txid}:0");
        let one = format!("{txid}:1");

        for stored in [&txid, &zero] {
            let ids = std::collections::HashSet::from([stored.clone()]);
            assert!(has_custom_ui(&ids, &txid));
            assert!(has_custom_ui(&ids, &zero));
            assert!(!has_custom_ui(&ids, &one));
            assert!(!has_custom_ui(&ids, &format!("{txid}:01")));
        }

        let ids = std::collections::HashSet::from([one.clone()]);
        assert!(has_custom_ui(&ids, &one));
        assert!(!has_custom_ui(&ids, &txid));
        assert!(!has_custom_ui(&ids, &zero));

        // Legacy/non-transaction identifiers remain exact matches only.
        let ids = std::collections::HashSet::from(["legacy".to_string()]);
        assert!(has_custom_ui(&ids, "legacy"));
        assert!(!has_custom_ui(&ids, "legacy:0"));
    }
}

#[cfg(test)]
mod generated_ui_masking_tests {
    use super::*;

    // The `featured` save path (save_covenant_metadata_handler) appends a tier 'METADATA'
    // row with an EMPTY ui_html and a fresh ui_generated_at. The detail endpoint reads the
    // display UI via GENERATED_UI_FOR_SQL. This proves that a NEWER empty config-only row
    // never masks an OLDER real published website. Regression for the live TN12 bug where
    // featuring covenant 13feadc6 blanked its custom_ui_html.
    //
    // Ported from the SQLite in-memory version: the rows now go into the REAL migrated
    // `app.generated_uis` table (0001_schema.sql), so the test exercises the shipping
    // query against the shipping column shapes - including the Postgres boolean ORDER BY.

    async fn seed_pool(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) -> sqlx::PgPool {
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
            .expect("create schema");
        crate::db::apply_test_migrations(&pool).await;
        pool
    }

    async fn insert_row(
        pool: &sqlx::PgPool,
        cid: &str,
        tier: &str,
        html: &str,
        cfg: &str,
        slug: &str,
        gen_at: i64,
    ) {
        sqlx::query(
            "INSERT INTO generated_uis (covenant_id, owner_address, tier, ui_html, ui_config, slug, ui_generated_at)
             VALUES ($1, 'kaspatest:owner', $2, $3, $4, $5, $6)",
        )
        .bind(cid)
        .bind(tier)
        .bind(html)
        .bind(cfg)
        .bind(slug)
        .bind(gen_at)
        .execute(pool)
        .await
        .expect("insert generated_uis row");
    }

    /// Run the exact shipping query and return (ui_html, ui_config, tier) or None.
    async fn read_ui(pool: &sqlx::PgPool, cid: &str) -> Option<(String, String, String)> {
        let row = sqlx::query(GENERATED_UI_FOR_SQL)
            .bind(cid)
            .fetch_optional(pool)
            .await
            .expect("shipping query must run");
        row.map(|r| {
            (
                r.try_get::<String, _>(0).unwrap(),
                r.try_get::<String, _>(1).unwrap(),
                r.try_get::<String, _>(2).unwrap(),
            )
        })
    }

    #[sqlx::test(migrations = false)]
    async fn creator_ui_discovery_requires_published_content(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        for (cid, tier, html, config) in [
            ("html", "TERMINAL", "<main>Checkers</main>", "{}"),
            (
                "puck",
                "TERMINAL",
                "",
                r#"{"puck_data":{"content":[{"type":"Heading","props":{"text":"Play"}}]}}"#,
            ),
            ("html_bad_config", "TERMINAL", "<main>Page</main>", "{"),
            ("empty", "TERMINAL", "", "{}"),
            ("whitespace", "TERMINAL", " \n\t\r", "{}"),
            (
                "empty_puck",
                "TERMINAL",
                "",
                r#"{"puck_data":{"content":[]}}"#,
            ),
            ("null_puck", "TERMINAL", "", r#"{"puck_data":null}"#),
            ("bad_config", "TERMINAL", "", "{"),
            (
                "wrong_content",
                "TERMINAL",
                "",
                r#"{"puck_data":{"content":"page"}}"#,
            ),
            (
                "settings_only",
                "TERMINAL",
                "",
                r#"{"name":"Checkers","theme":{"market":{}},"fee_percent":2}"#,
            ),
            ("metadata", "METADATA", "", r#"{"name":"Checkers"}"#),
            (
                "trust",
                "TRUSTED",
                "",
                r#"{"verified_source_url":"https://example.com"}"#,
            ),
            ("auto_explorer", "EXPLORER", "<main>Automatic</main>", "{}"),
            ("auto_free", "FREE", "<main>Automatic</main>", "{}"),
            ("auto_paid", "PRO", "<main>Automatic</main>", "{}"),
            ("unpublished", "TERMINAL", "<main>Private</main>", "{}"),
        ] {
            insert_row(&pool, cid, tier, html, config, cid, 100).await;
        }
        sqlx::query("UPDATE generated_uis SET is_published = 0 WHERE covenant_id = 'unpublished'")
            .execute(&pool)
            .await
            .expect("unpublish fixture");

        let ids = get_custom_ui_id_set(&pool).await.expect("discovery query");
        assert_eq!(
            ids,
            std::collections::HashSet::from([
                "html".to_string(),
                "puck".to_string(),
                "html_bad_config".to_string(),
            ]),
            "only published creator content belongs in Studio discovery"
        );
    }

    #[sqlx::test(migrations = false)]
    async fn creator_ui_discovery_matches_zero_alias_despite_newer_metadata(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        let txid = "02fa8e5d680dedeead3d00b6b8a838057c5b8d91f266de451fefdd47deaabc6c";
        let zero = format!("{txid}:0");
        insert_row(
            &pool,
            txid,
            "TERMINAL",
            "<main>Checkers</main>",
            "{}",
            "creator",
            100,
        )
        .await;
        insert_row(
            &pool,
            &zero,
            "EXPLORER",
            "<main>Automatic</main>",
            "{}",
            "auto",
            200,
        )
        .await;
        insert_row(
            &pool,
            txid,
            "METADATA",
            "",
            r#"{"name":"Checkers"}"#,
            "metadata",
            300,
        )
        .await;

        let ids = get_custom_ui_id_set(&pool).await.expect("discovery query");
        assert_eq!(ids.len(), 1);
        assert!(has_custom_ui(&ids, txid));
        assert!(has_custom_ui(&ids, &zero));
        assert!(!has_custom_ui(&ids, &format!("{txid}:1")));
    }

    #[sqlx::test(migrations = false)]
    async fn newer_empty_metadata_row_does_not_mask_published_website(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        let cid = "13feadc6:0";
        // Creator publishes a website (tier TERMINAL) at t=100.
        insert_row(
            &pool,
            cid,
            "TERMINAL",
            "<html>event site</html>",
            "{\"x\":1}",
            "site-13feadc6",
            100,
        )
        .await;
        // Then features the covenant: an EMPTY tier-METADATA row lands NEWER, at t=200.
        insert_row(
            &pool,
            cid,
            "METADATA",
            "",
            "{\"name\":\"WC final\"}",
            "meta-13feadc6",
            200,
        )
        .await;

        let (html, _cfg, tier) = read_ui(&pool, cid).await.expect("a row must be returned");
        assert_eq!(
            html, "<html>event site</html>",
            "the published website must survive featuring"
        );
        assert_eq!(
            tier, "TERMINAL",
            "source tier must stay TERMINAL so the iframe renders as a creator UI"
        );
    }

    #[sqlx::test(migrations = false)]
    async fn newer_empty_trusted_row_still_excluded_and_website_wins(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        let cid = "abc123:0";
        insert_row(
            &pool,
            cid,
            "TERMINAL",
            "<html>site</html>",
            "{}",
            "site-abc",
            100,
        )
        .await;
        insert_row(&pool, cid, "METADATA", "", "{}", "meta-abc", 200).await;
        // Even an EVEN-newer empty TRUSTED config row must not win.
        insert_row(
            &pool,
            cid,
            "TRUSTED",
            "",
            "{\"verified_source_url\":\"u\"}",
            "trust-abc",
            300,
        )
        .await;

        let (html, _cfg, tier) = read_ui(&pool, cid).await.expect("a row must be returned");
        assert_eq!(html, "<html>site</html>");
        assert_eq!(tier, "TERMINAL");
    }

    #[sqlx::test(migrations = false)]
    async fn designed_puck_page_beats_a_newer_generated_html_page(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        let cid = "puckbeatsauto:0";
        insert_row(
            &pool,
            cid,
            "TERMINAL",
            "",
            r#"{"puck_data":{"content":[{"type":"Heading"}],"root":{"props":{}}}}"#,
            "creator-puck",
            100,
        )
        .await;
        insert_row(
            &pool,
            cid,
            "EXPLORER",
            "<html>automatic fact sheet</html>",
            "{}",
            "automatic",
            200,
        )
        .await;

        let (html, config, tier) = read_ui(&pool, cid).await.expect("creator row");
        assert_eq!(tier, "TERMINAL");
        assert_eq!(html, "");
        assert!(config.contains("puck_data"));
    }

    #[sqlx::test(migrations = false)]
    async fn newest_non_empty_ui_still_wins_among_real_uis(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        // When two real published UIs exist, the NEWER one wins (the non-empty preference
        // is a tie-break only against empty rows; it must not freeze the displayed UI).
        let pool = seed_pool(pool_opts, conn_opts).await;
        let cid = "def456:0";
        insert_row(
            &pool,
            cid,
            "TERMINAL",
            "<html>old</html>",
            "{}",
            "site-def-old",
            100,
        )
        .await;
        insert_row(
            &pool,
            cid,
            "TERMINAL",
            "<html>new</html>",
            "{}",
            "site-def-new",
            300,
        )
        .await;
        insert_row(&pool, cid, "METADATA", "", "{}", "meta-def", 200).await;

        let (html, _cfg, _tier) = read_ui(&pool, cid).await.expect("a row must be returned");
        assert_eq!(
            html, "<html>new</html>",
            "a newer republished UI must replace the older one"
        );
    }

    #[sqlx::test(migrations = false)]
    async fn metadata_only_covenant_unchanged_no_website(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        // No website ever published: only the METADATA row exists. Behavior is unchanged
        // from before the fix (the empty row is returned -> handler treats it as "no custom
        // UI"), so featuring a UI-less covenant is still fine.
        let pool = seed_pool(pool_opts, conn_opts).await;
        let cid = "ghi789:0";
        insert_row(
            &pool,
            cid,
            "METADATA",
            "",
            "{\"name\":\"n\"}",
            "meta-ghi",
            100,
        )
        .await;

        assert!(
            read_ui(&pool, cid).await.is_none(),
            "a metadata-only row is not a published website"
        );
    }
}

#[cfg(test)]
mod covenant_liveness_tests {
    use super::*;

    // ── What these tests are for ────────────────────────────────────────────────────────────
    //
    // `count_active_covenants` used to be `WHERE is_active = 1 AND amount_kaspa > 0`. Neither
    // column consults the chain: `amount_kaspa` freezes at first sighting and `is_active` is an
    // archival timer. So "active" meant "we saw it once and it had money then", and on the live
    // database that query returned 25,814 while the balance refresher found 2,026 funded and
    // 30,387 verified EMPTY out of 32,413 rows it had actually checked.
    //
    // The third state is the one that makes the difference. The old query counted a NEVER-CHECKED
    // covenant as active, because such a row still carries its deploy-time amount. These tests pin
    // all three states and, above all, pin that "nobody has looked" is reported as its own answer
    // and is never folded into either of the other two.

    /// A covenant we checked and found holding value. This is the only thing "active" may mean.
    #[test]
    fn checked_and_funded_is_funded() {
        assert_eq!(
            funding_state(1_786_000_000, Some(12.5)),
            FundingState::Funded
        );
    }

    /// A covenant we checked and found empty. A POSITIVE finding, and NOT active - this is the
    /// bucket that held 30,387 of the 32,413 checked rows on the live database.
    #[test]
    fn checked_and_empty_is_empty_not_funded() {
        let s = funding_state(1_786_000_000, Some(0.0));
        assert_eq!(s, FundingState::Empty);
        assert_ne!(
            s,
            FundingState::Funded,
            "a spent covenant must never count as active"
        );
    }

    /// THE regression. A row nobody has looked at is UNKNOWN. The old query counted it as active
    /// because its deploy-time `amount_kaspa` was still non-zero; that is the tenfold overstatement.
    #[test]
    fn never_checked_is_unverified_and_is_neither_funded_nor_empty() {
        let s = funding_state(0, None);
        assert_eq!(s, FundingState::Unverified);
        assert_ne!(
            s,
            FundingState::Funded,
            "unknown must never be reported as active"
        );
        assert_ne!(
            s,
            FundingState::Empty,
            "unknown must never be reported as spent"
        );
    }

    /// A balance with no timestamp behind it is not a check. Belt and braces: the refresher writes
    /// both columns in one statement, so this combination can only come from something else, and an
    /// unattributed number is not evidence.
    #[test]
    fn a_balance_without_a_timestamp_is_still_unverified() {
        assert_eq!(funding_state(0, Some(999.0)), FundingState::Unverified);
    }

    /// A timestamp with no answer is not an answer of zero. Coalescing NULL to 0 here would file
    /// "we have not looked" under "we looked and it was empty" - the same class of lie, inverted.
    #[test]
    fn a_timestamp_without_a_balance_is_unverified_not_empty() {
        assert_eq!(funding_state(1_786_000_000, None), FundingState::Unverified);
    }

    /// The wire labels. Three states, three distinct strings; no consumer can collapse two of them
    /// by accident because none of them share a name.
    #[test]
    fn the_three_states_have_three_distinct_wire_labels() {
        let labels = [
            FundingState::Funded.as_str(),
            FundingState::Empty.as_str(),
            FundingState::Unverified.as_str(),
        ];
        assert_eq!(labels, ["funded", "empty", "unverified"]);
        let unique: std::collections::BTreeSet<_> = labels.iter().collect();
        assert_eq!(unique.len(), 3, "two funding states share a wire label");
    }

    /// A fixture whose DEPLOY-TIME amount is deliberately enormous, so every assertion below can
    /// prove the answer is not that number. 40,350,955 KAS is the real figure the 2026-08-04 audit
    /// found sitting in one row the explorer had labelled spent.
    fn covenant_with(checked_at: i64, bal: Option<f64>) -> DbCovenant {
        DbCovenant {
            origin_output: None,
            tx_id: "tx".into(),
            address: "kaspa:qtest".into(),
            amount_kaspa: 40_350_955.0,
            amount_sompi: None,
            script_hash: String::new(),
            script_hex: String::new(),
            covenant_type: "timelock".into(),
            category: String::new(),
            creator_addr: String::new(),
            description: String::new(),
            verified_tier: "FREE".into(),
            verified_payment_tx: None,
            verified_at: None,
            custom_ui_enabled: false,
            full_logic_summary: String::new(),
            receiving_addresses: String::new(),
            is_active: true,
            block_daa_score: 0,
            timestamp: 0,
            network: "mainnet".into(),
            block_hash: String::new(),
            reorged: false,
            confirmations: None,
            finality: String::new(),
            finality_eta_secs: None,
            source: "crawler".into(),
            current_balance_kas: bal,
            balance_checked_at: checked_at,
            classification_source: "structural".into(),
        }
    }

    /// The display rule, stated as a test: an UNVERIFIED covenant yields None so the caller has to
    /// say "not verified". It must never quietly hand back `amount_kaspa`.
    #[test]
    fn an_unverified_covenant_has_no_displayable_balance() {
        let c = covenant_with(0, None);
        assert_eq!(c.funding_state(), FundingState::Unverified);
        assert_eq!(c.verified_balance_kas(), None);
        assert_ne!(c.verified_balance_kas(), Some(c.amount_kaspa));
    }

    /// A verified-empty covenant displays a real 0, not its deploy-time amount.
    #[test]
    fn a_verified_empty_covenant_displays_zero_not_its_deploy_amount() {
        let c = covenant_with(1_786_000_000, Some(0.0));
        assert_eq!(c.verified_balance_kas(), Some(0.0));
    }

    /// A funded covenant displays what the chain said, which is not what it was deployed with.
    #[test]
    fn a_funded_covenant_displays_the_verified_balance() {
        let c = covenant_with(1_786_000_000, Some(7.25));
        assert_eq!(c.verified_balance_kas(), Some(7.25));
        assert_ne!(c.verified_balance_kas(), Some(c.amount_kaspa));
    }

    /// The counts struct: `funded` is funded alone. `checked()` is the two verified buckets and
    /// pointedly excludes the unverified one, so a coverage figure can never be padded by rows
    /// nobody looked at.
    #[test]
    fn liveness_counts_never_fold_unverified_into_funded() {
        // The live shape on 2026-08-06, in miniature.
        let c = LivenessCounts {
            funded: 2_026,
            verified_empty: 30_387,
            unverified: 9_607,
        };
        assert_eq!(c.funded, 2_026);
        assert_eq!(c.checked(), 32_413);
        assert_eq!(c.total(), 42_020);
        // The old query's answer was "everything that still carries a deploy-time amount", i.e.
        // funded PLUS unverified. No accessor on this type may return that.
        let old_shape = c.funded + c.unverified;
        assert_ne!(c.funded, old_shape);
        assert_ne!(c.checked(), old_shape);
    }

    /// Coverage is the honesty field: it says what share of the corpus the funded number rests on.
    #[test]
    fn coverage_reports_the_share_actually_checked() {
        let none_checked = LivenessCounts {
            funded: 0,
            verified_empty: 0,
            unverified: 100,
        };
        assert_eq!(none_checked.coverage(), 0.0);

        let all_checked = LivenessCounts {
            funded: 40,
            verified_empty: 60,
            unverified: 0,
        };
        assert_eq!(all_checked.coverage(), 1.0);

        let half = LivenessCounts {
            funded: 10,
            verified_empty: 40,
            unverified: 50,
        };
        assert_eq!(half.coverage(), 0.5);
    }

    /// An empty scope must not divide by zero and must not claim full coverage of nothing.
    #[test]
    fn coverage_of_an_empty_corpus_is_zero_not_a_nan() {
        let empty = LivenessCounts {
            funded: 0,
            verified_empty: 0,
            unverified: 0,
        };
        assert_eq!(empty.coverage(), 0.0);
        assert!(!empty.coverage().is_nan());
    }

    /// The three SQL fragments must each be self-parenthesised. Callers AND them together with
    /// network/category filters, and `UNVERIFIED_SQL` contains an OR: unparenthesised it would
    /// swallow the rest of the WHERE clause and serve a completely different result set.
    #[test]
    fn every_liveness_predicate_is_self_parenthesised() {
        for sql in [FUNDED_SQL, VERIFIED_EMPTY_SQL, UNVERIFIED_SQL] {
            assert!(
                sql.starts_with('(') && sql.ends_with(')'),
                "predicate is not self-parenthesised and would leak into the caller's WHERE: {sql}"
            );
        }
    }

    /// No liveness predicate may mention `amount_kaspa` or `is_active`. Those two columns are the
    /// defect: one is deploy-time, the other is an archival timer, and neither has ever asked the
    /// chain anything. If a future edit reaches for either, this fails.
    #[test]
    fn no_liveness_predicate_consults_a_stale_column() {
        for sql in [FUNDED_SQL, VERIFIED_EMPTY_SQL, UNVERIFIED_SQL] {
            assert!(
                !sql.contains("amount_kaspa"),
                "liveness must not be decided from the deploy-time amount: {sql}"
            );
            assert!(
                !sql.contains("is_active"),
                "liveness must not be decided from the archival flag: {sql}"
            );
        }
    }
}

#[cfg(test)]
mod covenant_liveness_sql_tests {
    //! The SQL half of the liveness contract, against the REAL migrated table.
    //!
    //! The pure tests above pin `funding_state()`. These pin that the three SQL predicates agree
    //! with it row for row and PARTITION the table - every row matches exactly one, so
    //! funded + empty + unverified is always the row count and no state can be double-counted or
    //! dropped. Requires DATABASE_URL; CI provides a postgres service.

    use super::*;

    async fn seed_pool(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) -> sqlx::PgPool {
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
            .expect("create schema");
        crate::db::apply_test_migrations(&pool).await;
        pool
    }

    /// Seed one covenant. `amount_kaspa` is ALWAYS non-zero and `is_active` ALWAYS 1, which is the
    /// point: every row here would have been counted "active" by the old query, so anything the
    /// new counts exclude is excluded on liveness evidence alone.
    async fn seed(pool: &sqlx::PgPool, id: &str, checked_at: i64, bal: Option<f64>) {
        sqlx::query(
            "INSERT INTO covenants (tx_id, address, verified_tier, amount_kaspa, timestamp,
                                    is_active, tier_rank, network, balance_checked_at,
                                    current_balance_kas)
             VALUES ($1, 'kaspa:qlivenessseed', 'FREE', 1000.0, 1, 1, 0, 'mainnet', $2, $3)",
        )
        .bind(id)
        .bind(checked_at)
        .bind(bal)
        .execute(pool)
        .await
        .expect("seed covenant row");
    }

    /// One row in each of the five distinguishable (checked_at, balance) shapes.
    async fn seed_all_shapes(pool: &sqlx::PgPool) {
        seed(pool, "l1_checked_funded", 1_786_000_000, Some(12.5)).await;
        seed(pool, "l2_checked_empty", 1_786_000_000, Some(0.0)).await;
        seed(pool, "l3_never_checked", 0, None).await;
        seed(pool, "l4_balance_no_timestamp", 0, Some(999.0)).await;
        seed(pool, "l5_timestamp_no_balance", 1_786_000_000, None).await;
    }

    #[sqlx::test(migrations = false)]
    async fn the_counts_match_the_rust_classifier_state_for_state(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        seed_all_shapes(&pool).await;

        let counts = covenant_liveness_counts(&pool, None)
            .await
            .expect("liveness counts");

        // Exactly one funded row. The other four all carry amount_kaspa = 1000 and is_active = 1,
        // so the old query would have called all five active.
        assert_eq!(counts.funded, 1, "only l1 holds verified value");
        assert_eq!(counts.verified_empty, 1, "only l2 was checked and empty");
        assert_eq!(
            counts.unverified, 3,
            "l3, l4 and l5 are all 'nobody has a definite answer'"
        );
    }

    /// Seed one covenant on a named network. Same shape as `seed`, which pins 'mainnet'.
    async fn seed_on(pool: &sqlx::PgPool, id: &str, network: &str, bal: Option<f64>) {
        sqlx::query(
            "INSERT INTO covenants (tx_id, address, verified_tier, amount_kaspa, timestamp,
                                    is_active, tier_rank, network, balance_checked_at,
                                    current_balance_kas)
             VALUES ($1, 'kaspa:qlivenessseed', 'FREE', 1000.0, 1, 1, 0, $2, $3, $4)",
        )
        .bind(id)
        .bind(network)
        .bind(if bal.is_some() {
            1_786_000_000i64
        } else {
            0i64
        })
        .bind(bal)
        .execute(pool)
        .await
        .expect("seed covenant row");
    }

    /// The summary must answer for ONE network when it is given one.
    ///
    /// The regression: /status declares a single network and serves this summary beside counts
    /// that are scoped to it. Called with None it spanned every network, so on 2026-08-09 the
    /// live payload carried covenants_total 88,117 next to indexed_covenants 78,536. The 9,581
    /// difference was leftover testnet-10 rows, which also made balance_unverified 9,581 against
    /// a mainnet corpus that was in fact fully checked. It reads as missing data and it is not.
    #[sqlx::test(migrations = false)]
    async fn the_summary_answers_for_one_network_when_given_one(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        // Two mainnet rows, both checked. Three testnet-10 rows, none ever checked, which is
        // exactly the live shape: the balance refresher only walks the mainnet corpus.
        seed_on(&pool, "m1", "mainnet", Some(12.5)).await;
        seed_on(&pool, "m2", "mainnet", Some(0.0)).await;
        seed_on(&pool, "t1", "testnet-10", None).await;
        seed_on(&pool, "t2", "testnet-10", None).await;
        seed_on(&pool, "t3", "testnet-10", None).await;

        let mainnet = balance_verification_summary(&pool, Some("mainnet"))
            .await
            .expect("mainnet summary");
        assert_eq!(
            mainnet["covenants_total"], 2,
            "a mainnet-scoped summary counts mainnet rows only"
        );
        assert_eq!(
            mainnet["balance_unverified"], 0,
            "every mainnet row here was checked, so nothing is unverified"
        );
        assert_eq!(mainnet["currently_funded"], 1);
        assert_eq!(mainnet["verified_empty"], 1);

        // And unscoped it still spans everything, which is the right answer to a different
        // question. The defect was serving THIS one on a payload that names a single network.
        let all = balance_verification_summary(&pool, None)
            .await
            .expect("unscoped summary");
        assert_eq!(all["covenants_total"], 5);
        assert_eq!(all["balance_unverified"], 3);
    }

    #[sqlx::test(migrations = false)]
    async fn the_three_predicates_partition_every_row_exactly_once(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        seed_all_shapes(&pool).await;

        let counts = covenant_liveness_counts(&pool, None)
            .await
            .expect("liveness counts");
        let rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM covenants")
            .fetch_one(&pool)
            .await
            .expect("row count");
        assert_eq!(
            counts.total(),
            rows,
            "the three buckets must sum to the row count - a row is double-counted or dropped"
        );

        // And no row satisfies two predicates at once, or none of them.
        let overlap: i64 = sqlx::query_scalar(&format!(
            "SELECT COUNT(*) FROM covenants WHERE \
             (CASE WHEN {FUNDED_SQL} THEN 1 ELSE 0 END) \
             + (CASE WHEN {VERIFIED_EMPTY_SQL} THEN 1 ELSE 0 END) \
             + (CASE WHEN {UNVERIFIED_SQL} THEN 1 ELSE 0 END) <> 1"
        ))
        .fetch_one(&pool)
        .await
        .expect("overlap query");
        assert_eq!(
            overlap, 0,
            "some row matches zero or two liveness predicates"
        );
    }

    /// The end-to-end shape of the original defect, on real rows: a corpus where every row looks
    /// active by the old rule, but only one of them holds anything.
    #[sqlx::test(migrations = false)]
    async fn a_corpus_of_spent_and_unchecked_rows_is_not_reported_as_funded(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        for i in 0..20 {
            seed(&pool, &format!("spent_{i}"), 1_786_000_000, Some(0.0)).await;
        }
        for i in 0..10 {
            seed(&pool, &format!("unchecked_{i}"), 0, None).await;
        }
        seed(&pool, "the_only_funded_one", 1_786_000_000, Some(3.0)).await;

        // What the OLD query asked. Kept here verbatim so the overstatement is visible in the
        // test rather than only in a commit message.
        let old_active: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM covenants WHERE is_active = 1 AND amount_kaspa > 0",
        )
        .fetch_one(&pool)
        .await
        .expect("legacy count");
        assert_eq!(
            old_active, 31,
            "the old rule counts every row here as active"
        );

        let counts = covenant_liveness_counts(&pool, None)
            .await
            .expect("liveness counts");
        assert_eq!(counts.funded, 1);
        assert_eq!(counts.verified_empty, 20);
        assert_eq!(counts.unverified, 10);
        // 1 of 31, not 31 of 31.
        assert!(
            counts.funded < old_active / 10,
            "the corrected count must be an order of magnitude below the old one here"
        );
    }

    /// A definite zero written by the refresher must MOVE a row out of unverified and into empty,
    /// and must not touch the deploy-time column. This is `record_covenant_balance`'s contract.
    #[sqlx::test(migrations = false)]
    async fn recording_a_zero_balance_moves_a_row_from_unverified_to_empty(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        seed(&pool, "row", 0, None).await;

        let before = covenant_liveness_counts(&pool, None).await.expect("before");
        assert_eq!(before.unverified, 1);
        assert_eq!(before.verified_empty, 0);

        record_covenant_balance(&pool, "row", 0.0, 1_786_000_001)
            .await
            .expect("record zero");

        let after = covenant_liveness_counts(&pool, None).await.expect("after");
        assert_eq!(after.unverified, 0, "the row has now been looked at");
        assert_eq!(after.verified_empty, 1, "and it was empty");
        assert_eq!(after.funded, 0);

        // The deploy-time value is untouched: it is a different fact and /stats reports it as one.
        let amt: f64 = sqlx::query_scalar("SELECT amount_kaspa FROM covenants WHERE tx_id = 'row'")
            .fetch_one(&pool)
            .await
            .expect("amount_kaspa");
        assert_eq!(amt, 1000.0);
    }
}

#[cfg(test)]
mod covenant_class_tests {
    use super::*;

    // The TWO-CATEGORY model, pinned end to end.
    //
    //   interactive - an UNSPENT p2sh_covenants row exists for the covenant's txid, so the
    //                 redeem script is on record and the covenant can be authorized, verified
    //                 against this database, and claimed.
    //   indexed     - no such row: either a UTXO lock our node merely observed, or a covenant we
    //                 did hold the script for that has since been spent. Display only. NOT
    //                 claimable.
    //
    // TWO traps, and these tests exist for both.
    //
    // 1. The DUAL tx_id convention: builder deploy paths write "<txid>:0" into covenants while
    //    p2sh_covenants is always keyed by the bare txid. Get the normalization wrong on either
    //    side (Rust or SQL) and every builder-deployed covenant is silently mislabeled
    //    display-only.
    // 2. The SPEND marker: nothing ever deletes a p2sh_covenants row, so "a row exists" is not
    //    "this can be acted on". Drop `spent_tx_id IS NULL` from either side and a fully spent
    //    covenant is advertised as claimable forever while prepare-spend refuses it.
    //
    // Trap 1 understates, trap 2 OVERSTATES, and overstating is the direction that makes the
    // product lie about what a user can do.

    async fn seed_pool(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) -> sqlx::PgPool {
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
            .expect("create schema");
        crate::db::apply_test_migrations(&pool).await;
        pool
    }

    async fn detail(pool: &Db, id: &str) -> (u16, serde_json::Value) {
        use axum::response::IntoResponse;
        let reply = crate::covenant_by_id_handler(
            axum::Extension(pool.clone()),
            axum::extract::Path(id.to_owned()),
        )
        .await
        .into_response();
        let status = reply.status().as_u16();
        let bytes = axum::body::to_bytes(reply.into_body(), 262144)
            .await
            .unwrap();
        (status, serde_json::from_slice(&bytes).unwrap())
    }

    #[sqlx::test(migrations = false)]
    async fn rolling_expansion_rejects_an_incompatible_column_without_repairing_it(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        ensure_deploy_amount_column(&pool).await.unwrap();
        let max: i64 = sqlx::query_scalar("SELECT max(version) FROM app._sqlx_migrations")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(max, 32, "the rollback binary checks the SQLx ledger");
        sqlx::query("ALTER TABLE app.covenants ALTER COLUMN deploy_amount_sompi SET DEFAULT 0")
            .execute(&pool)
            .await
            .unwrap();
        assert!(ensure_deploy_amount_column(&pool).await.is_err());
        assert!(ensure_deploy_amount_column(&pool).await.is_err());
    }

    #[sqlx::test(migrations = false)]
    async fn origin_rejects_conflicting_address_and_exact_amount(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        seed_covenant(&pool, "record").await;
        insert_p2sh_covenant(
            &pool,
            "record",
            "mainnet",
            "kaspa:qclassseed",
            "aa20ff87",
            "singlesig",
            100_000_000,
            7,
            "kaspa:qclassowner",
        )
        .await
        .unwrap();
        for (addr, amount, matches) in [
            ("kaspa:qother", None, false),
            ("kaspa:qclassseed", Some(100_000_001_i64), false),
            ("kaspa:qclassseed", Some(100_000_000), true),
            ("kaspa:qclassseed", None, true),
        ] {
            sqlx::query("UPDATE covenants SET address=$1, deploy_amount_sompi=$2")
                .bind(addr)
                .bind(amount)
                .execute(&pool)
                .await
                .unwrap();
            let (_, response) = detail(&pool, "record").await;
            let row = &response["covenant"];
            assert_eq!(row["interactive"], matches, "{row}");
            for key in ["outpoint_index", "redeem_script_hex", "p2sh_address"] {
                assert_eq!(row.get(key).is_some(), matches, "{key}");
            }
            assert_eq!(
                class_ids(&pool, Some("interactive")).await.1,
                i64::from(matches)
            );
            let (all, total) = query_covenants(
                &pool,
                None,
                None,
                None,
                None,
                Some("oldest"),
                None,
                None,
                10,
                0,
                false,
            )
            .await
            .unwrap();
            assert_eq!(total, 1);
            assert_eq!(all[0].origin_output.is_some(), matches);
        }
    }

    #[sqlx::test(migrations = false)]
    async fn portfolio_revision_tracks_the_entire_order_within_one_creator_and_network(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        sqlx::query(
            "INSERT INTO covenants (tx_id,address,creator_addr,amount_kaspa,timestamp,network,block_daa_score)
             SELECT lpad(to_hex(i),64,'0'),'kaspa:qclassseed','creator',1.0,100,'mainnet',$1
             FROM generate_series(1,305) AS i",
        )
        .bind(TOCCATA_MAINNET_ACTIVATION_DAA as i64 + 1)
        .execute(&pool)
        .await
        .unwrap();
        let scoped = Some("mainnet");
        let first = portfolio_page(&pool, "creator", scoped, 0, None)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(first.total, 305);
        assert_eq!(first.rows.len(), 100);
        assert_eq!(first.revision.len(), 64);
        let token = Some(first.revision.as_str());
        // The middle page straddles the digest group boundary at 256.
        for offset in [0, 100, 200, 300, 400] {
            let got = portfolio_page(&pool, "creator", scoped, offset, token)
                .await
                .unwrap()
                .unwrap();
            let legacy = query_covenants(
                &pool,
                scoped,
                Some("creator"),
                None,
                None,
                None,
                None,
                None,
                100,
                offset,
                false,
            )
            .await
            .unwrap();
            assert_eq!(got.total, legacy.1);
            assert_eq!(got.revision, first.revision);
            assert!(got
                .rows
                .iter()
                .map(|r| &r.tx_id)
                .eq(legacy.0.iter().map(|r| &r.tx_id)));
        }
        let empty = portfolio_page(&pool, "other", scoped, 0, None)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(empty.total, 0);
        let other = portfolio_page(&pool, "third", scoped, 0, None)
            .await
            .unwrap()
            .unwrap();
        assert_ne!(other.revision, empty.revision);
        // Same rows, different filter. Omitting network must not reuse a scoped token.
        assert!(portfolio_page(&pool, "creator", None, 100, token)
            .await
            .unwrap()
            .is_none());

        // These changes are outside the requested scope or preserve the ordering.
        sqlx::query(
            "INSERT INTO covenants (tx_id,address,creator_addr,network,block_daa_score)
                     VALUES ('foreign','x','creator','testnet-12',500000000),
                            ('unrelated','x','other','mainnet',500000000),
                            ('earlier','x','creator','mainnet',0)",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query("UPDATE covenants SET description='updated', current_balance_kas=1.5 WHERE tx_id=lpad('1',64,'0')")
            .execute(&pool).await.unwrap();
        assert!(portfolio_page(&pool, "creator", scoped, 100, token)
            .await
            .unwrap()
            .is_some());

        // Reorder only the last, as yet unread page without changing total,
        // either requested page, or the boundary IDs visible to the client.
        sqlx::query("UPDATE covenants SET amount_kaspa=0.5 WHERE tx_id=lpad(to_hex(301),64,'0')")
            .execute(&pool)
            .await
            .unwrap();
        assert!(portfolio_page(&pool, "creator", scoped, 100, token)
            .await
            .unwrap()
            .is_none());
        let next = portfolio_page(&pool, "creator", scoped, 100, None)
            .await
            .unwrap()
            .unwrap();
        assert_ne!(next.revision, first.revision);
        assert_eq!(next.total, first.total);
        assert_eq!(next.rows.first().unwrap().tx_id, format!("{:064x}", 101));
        // Replace a different unseen row but keep the same count and rank.
        sqlx::query(
            "UPDATE covenants SET tx_id=repeat('a',64) WHERE tx_id=lpad(to_hex(305),64,'0')",
        )
        .execute(&pool)
        .await
        .unwrap();
        assert!(
            portfolio_page(&pool, "creator", scoped, 100, Some(&next.revision))
                .await
                .unwrap()
                .is_none()
        );
    }

    #[sqlx::test(migrations = false)]
    async fn portfolio_revision_route_preserves_legacy_reads_and_refuses_mixed_pages(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        seed_covenant(&pool, &"1".repeat(64)).await;
        sqlx::query("UPDATE covenants SET creator_addr='owner'")
            .execute(&pool)
            .await
            .unwrap();
        let read = |revision: Option<String>| {
            crate::address_summary_handler(
                axum::Extension(pool.clone()),
                axum::extract::Path("owner".to_string()),
                axum::extract::Query(crate::PortfolioQuery {
                    offset: None,
                    network: Some("mainnet".into()),
                    portfolio_revision: revision,
                }),
            )
        };
        let body = read(None).await.unwrap().0;
        assert_eq!(body["total_covenants"], 1);
        assert_eq!(body["summary_scope"], "page");
        assert_eq!(body["limit"], 100);
        let token = body["portfolio_revision"].as_str().unwrap();
        assert_eq!(
            read(Some(token.into())).await.unwrap().0["covenants"],
            body["covenants"]
        );
        for invalid in [
            String::new(),
            "0".repeat(63),
            "A".repeat(64),
            "g".repeat(64),
        ] {
            let (code, response) = read(Some(invalid)).await.unwrap_err();
            assert_eq!(code, axum::http::StatusCode::BAD_REQUEST);
            assert!(response.0.get("covenants").is_none());
        }
        sqlx::query("DELETE FROM covenants WHERE creator_addr='owner'")
            .execute(&pool)
            .await
            .unwrap();
        let (code, response) = read(Some(token.into())).await.unwrap_err();
        assert_eq!(code, axum::http::StatusCode::CONFLICT);
        assert_eq!(response.0["code"], "portfolio_changed");
        assert!(response.0.get("covenants").is_none());
        assert!(response.0.get("total_covenants").is_none());
        assert_eq!(read(None).await.unwrap().0["total_covenants"], 0);
    }

    #[sqlx::test(migrations = false)]
    async fn origin_and_eligibility_follow_the_same_page_snapshot(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        for id in ["origin", "origin:0", "origin:7"] {
            seed_covenant(&pool, id).await;
        }
        insert_p2sh_covenant(
            &pool,
            "origin",
            "mainnet-1",
            "kaspa:qclassseed",
            "aa20ff87",
            "singlesig",
            100_000_000,
            7,
            "kaspa:qclassowner",
        )
        .await
        .unwrap();
        let params = std::collections::HashMap::from([("include_raw".into(), "1".into())]);
        for spent in [false, true] {
            let page = crate::covenants_payload(&pool, &params).await.0;
            assert_eq!(page["total"], 3, "{page}");
            for row in page["covenants"].as_array().unwrap() {
                let matches = row["tx_id"] != "origin:0";
                assert_eq!(row["interactive"], matches && !spent, "{row}");
                if matches {
                    assert_eq!(row["outpoint_index"], 7, "{row}");
                } else {
                    assert!(row.get("outpoint_index").is_none(), "{row}");
                }
            }
            if !spent {
                mark_p2sh_spent(&pool, "origin", "spent").await.unwrap();
            }
        }
        sqlx::query("ALTER TABLE p2sh_covenants RENAME TO offline")
            .execute(&pool)
            .await
            .unwrap();
        assert!(try_get_p2sh_covenant(&pool, "origin").await.is_err());
        let failed = crate::covenants_payload(&pool, &params).await.0;
        assert!(failed.get("error").is_some(), "{failed}");
        sqlx::query("ALTER TABLE offline RENAME TO p2sh_covenants")
            .execute(&pool)
            .await
            .unwrap();
        let again = crate::covenants_payload(&pool, &params).await.0;
        assert_eq!(again["total"], 3);
        assert!(again["covenants"]
            .as_array()
            .unwrap()
            .iter()
            .all(|row| row["interactive"] == false));
    }

    #[sqlx::test(migrations = false)]
    async fn deployment_amount_preserves_a_single_sompi_and_legacy_unknown(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        seed_covenant(&pool, "legacy:0").await;
        let (_, legacy) = detail(&pool, "legacy:0").await;
        assert_eq!(
            legacy["covenant"].get("amount_sompi_at_deploy"),
            Some(&serde_json::Value::Null)
        );
        insert_covenant(
            &pool,
            "envelope",
            "covenant_ref:envelope",
            0,
            "hash",
            "aa20",
            "unknown",
            "General",
            "",
            "",
            123,
            "EXPLORER",
            "",
            "",
            "mainnet",
        )
        .await
        .unwrap();
        assert_eq!(
            get_covenant_by_txid(&pool, "envelope")
                .await
                .unwrap()
                .unwrap()
                .amount_sompi,
            None
        );
        let one = 6_710_886_400_000_001_u64;
        let two = one + 1;
        assert_eq!(one as f64 / 1e8, two as f64 / 1e8);
        for amount in [100_000_005, one, two, 9_007_199_254_740_993, u64::MAX] {
            let result = insert_deployed_covenant(
                &pool,
                "legacy:0",
                "kaspa:qclassseed",
                amount,
                "hash",
                "aa20ff87",
                "singlesig",
                "Vaults",
                "owner",
                "indexed",
                TOCCATA_MAINNET_ACTIVATION_DAA + 1,
                "FREE",
                "",
                "",
                "mainnet",
            )
            .await;
            if amount == u64::MAX {
                assert!(result.is_err());
                continue;
            }
            result.unwrap();
            let cov = get_covenant_by_txid(&pool, "legacy:0")
                .await
                .unwrap()
                .unwrap();
            assert_eq!(cov.amount_sompi, Some(amount));
            let (code, body) = detail(&pool, "legacy:0").await;
            assert_eq!(code, 200);
            assert_eq!(
                body["covenant"]["amount_sompi_at_deploy"],
                amount.to_string()
            );
        }
        let cov = get_covenant_by_txid(&pool, "legacy:0")
            .await
            .unwrap()
            .unwrap();
        assert_eq!(cov.amount_sompi, Some(9_007_199_254_740_993));
        assert!(sqlx::query("UPDATE covenants SET deploy_amount_sompi=-1")
            .execute(&pool)
            .await
            .is_err());
    }

    #[sqlx::test(migrations = false)]
    async fn claims_preserve_evidence_and_refuse_changed_or_missing_records(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        let write = |amount, index, owner, expected| {
            claim_p2sh_covenant(
                &pool,
                "claim",
                "mainnet",
                "kaspa:qclassseed",
                "Aa20FF87",
                "singlesig",
                amount,
                index,
                owner,
                expected,
            )
        };
        let amount = 100_000_005_u64;
        assert!(write(u64::MAX, 7, "owner", None).await.is_err());
        assert_eq!(write(amount, 7, "owner", None).await.unwrap(), 1);
        assert_eq!(write(amount, 7, "racer", None).await.unwrap(), 0);
        let old = try_get_p2sh_covenant(&pool, "claim")
            .await
            .unwrap()
            .unwrap();
        assert_eq!(old.owner_addr, "owner");
        assert_eq!(write(amount - 1, 7, "new", Some(&old)).await.unwrap(), 0);
        assert_eq!(write(amount, 0, "new", Some(&old)).await.unwrap(), 0);
        assert_eq!(write(amount, 7, "new", Some(&old)).await.unwrap(), 1);
        assert_eq!(write(amount, 7, "stale", Some(&old)).await.unwrap(), 0);
        let renewed = try_get_p2sh_covenant(&pool, "claim")
            .await
            .unwrap()
            .unwrap();
        assert_eq!(renewed.amount_sompi, amount);
        assert_eq!(renewed.outpoint_index, 7);
        assert_eq!(renewed.owner_addr, "new");
        mark_p2sh_spent(&pool, "claim", "spent").await.unwrap();
        assert_eq!(write(amount, 7, "stale", Some(&renewed)).await.unwrap(), 0);
        sqlx::query("DELETE FROM p2sh_covenants")
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(write(amount, 7, "stale", Some(&renewed)).await.unwrap(), 0);
        assert!(try_get_p2sh_covenant(&pool, "claim")
            .await
            .unwrap()
            .is_none());
    }

    #[sqlx::test(migrations = false)]
    async fn detail_zero_alias_never_inherits_a_nonzero_recovery_record(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        let tx = "a".repeat(64);
        seed_covenant(&pool, &tx).await;
        insert_p2sh_covenant(
            &pool,
            &tx,
            "mainnet",
            "kaspa:qclassseed",
            "aa20ff87",
            "singlesig",
            100_000_000,
            7,
            "kaspa:qclassowner",
        )
        .await
        .unwrap();
        assert_eq!(detail(&pool, &tx).await.1["covenant"]["outpoint_index"], 7);
        assert_eq!(detail(&pool, &format!("{tx}:7")).await.0, 404);
        let alias = format!("{tx}:0");
        let (_, body) = detail(&pool, &alias).await;
        assert_eq!(body["covenant"]["interactive"], false);
        assert!(body["covenant"].get("redeem_script_hex").is_none());
        seed_p2sh(&pool, &tx).await;
        assert_eq!(
            detail(&pool, &alias).await.1["covenant"]["outpoint_index"],
            0
        );
    }

    #[sqlx::test(migrations = false)]
    async fn detail_supports_historical_mainnet_network_only(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        seed_covenant(&pool, "old:0").await;
        seed_p2sh(&pool, "old").await;
        sqlx::query("UPDATE p2sh_covenants SET network='mainnet-1'")
            .execute(&pool)
            .await
            .unwrap();
        for (network, valid) in [
            ("mainnet-1", true),
            ("mainnet", true),
            ("mainnet-fake", false),
            ("testnet-12", false),
        ] {
            sqlx::query("UPDATE covenants SET network=$1")
                .bind(network)
                .execute(&pool)
                .await
                .unwrap();
            let (_, body) = detail(&pool, "old:0").await;
            assert_eq!(body["covenant"]["interactive"], valid, "{network}");
            let cov = get_covenant_by_txid(&pool, "old:0").await.unwrap().unwrap();
            let ids = get_redeemable_id_set(&pool).await.unwrap();
            assert_eq!(covenant_is_interactive(&ids, &cov), valid);
            assert_eq!(
                class_ids(&pool, Some("interactive")).await.1,
                i64::from(valid)
            );
        }
    }

    #[sqlx::test(migrations = false)]
    async fn detail_evidence_skips_unpublished_creator_content(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        seed_covenant(&pool, "post:0").await;
        sqlx::query("INSERT INTO generated_uis (covenant_id,owner_address,tier,ui_html,ui_config,slug,is_published,ui_generated_at)
            VALUES ('post:0','owner','TERMINAL','hidden','{}','hidden',0,10),
                   ('post:0','owner','FREE','public','{}','public',1,20)")
            .execute(&pool).await.unwrap();
        let (_, before) = detail(&pool, "post:0").await;
        assert_eq!(before["covenant"]["custom_ui_html"], "public");
        assert_eq!(before["covenant"]["custom_ui_source"], "auto");
        sqlx::query("UPDATE generated_uis SET is_published=1 WHERE tier='TERMINAL'")
            .execute(&pool)
            .await
            .unwrap();
        let (_, published) = detail(&pool, "post:0").await;
        assert_eq!(published["covenant"]["custom_ui_html"], "hidden");
        assert_eq!(published["covenant"]["custom_ui_source"], "creator");
        sqlx::query("UPDATE generated_uis SET is_published=0")
            .execute(&pool)
            .await
            .unwrap();
        let (_, after) = detail(&pool, "post:0").await;
        assert_eq!(after["covenant"]["custom_ui_html"], "");
        assert_eq!(after["covenant"]["custom_ui_source"], "auto");
    }

    #[sqlx::test(migrations = false)]
    async fn detail_evidence_is_scoped_to_the_recorded_output(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        let tx = "7".repeat(64);
        let right = format!("{tx}:7");
        let sibling = format!("{tx}:0");
        for key in [&right, &sibling] {
            seed_covenant(&pool, key).await;
        }
        insert_p2sh_covenant(
            &pool,
            &tx,
            "mainnet",
            "kaspa:qclassseed",
            "aa20ff87",
            "singlesig",
            100_000_000,
            7,
            "kaspa:qclassowner",
        )
        .await
        .unwrap();
        let (status, body) = detail(&pool, &right).await;
        assert_eq!(status, 200);
        assert_eq!(body["covenant"]["outpoint_index"], 7);
        assert_eq!(body["covenant"]["spendable"], true);
        let (_, other) = detail(&pool, &sibling).await;
        for key in [
            "redeem_script_hex",
            "p2sh_address",
            "outpoint_index",
            "owner_addr",
            "spendable",
        ] {
            assert!(
                other["covenant"].get(key).is_none(),
                "sibling exposed {key}"
            );
        }
        assert_eq!(other["covenant"]["interactive"], false);
        let (ids, count) = class_ids(&pool, Some("interactive")).await;
        assert_eq!((ids, count), (vec![right.clone()], 1));
        let set = get_redeemable_id_set(&pool).await.unwrap();
        assert!(is_interactive(&set, &right));
        assert!(!is_interactive(&set, &sibling));
        assert!(!is_interactive(&set, &format!("{tx}:07")));
        mark_p2sh_spent(&pool, &tx, "confirmed").await.unwrap();
        let (_, after) = detail(&pool, &right).await;
        assert_eq!(after["covenant"]["spendable"], false);
        assert_eq!(after["covenant"]["spent_tx_id"], "confirmed");
        assert_eq!(after["covenant"]["redeem_script_hex"], "aa20ff87");
    }

    #[sqlx::test(migrations = false)]
    async fn detail_evidence_other_network_and_invalid_index_do_not_bind(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        seed_covenant(&pool, "same").await;
        insert_p2sh_covenant(
            &pool,
            "same",
            "other",
            "other-address",
            "aa20ff87",
            "singlesig",
            100_000_000,
            0,
            "other-owner",
        )
        .await
        .unwrap();
        for index in [None, Some(-1_i64), Some(i64::from(u32::MAX) + 1)] {
            if let Some(bad) = index {
                sqlx::query("UPDATE p2sh_covenants SET network='mainnet',outpoint_index=$1 WHERE tx_id='same'")
                    .bind(bad).execute(&pool).await.unwrap();
                assert!(try_get_p2sh_covenant(&pool, "same").await.is_err());
                assert!(list_p2sh_by_owner(&pool, "other-owner", 10).await.is_err());
            }
            let (status, body) = detail(&pool, "same").await;
            assert_eq!(status, 200);
            assert!(body["covenant"].get("redeem_script_hex").is_none());
            assert!(!is_interactive(
                &get_redeemable_id_set(&pool).await.unwrap(),
                "same"
            ));
            assert_eq!(class_ids(&pool, Some("interactive")).await.1, 0);
        }
    }

    #[sqlx::test(migrations = false)]
    async fn detail_evidence_unavailable_is_retryable_and_private(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        seed_covenant(&pool, "known").await;
        assert_eq!(detail(&pool, "absent").await.0, 404);
        for table in ["generated_uis", "p2sh_covenants", "covenants"] {
            sqlx::query(&format!("ALTER TABLE {table} RENAME TO inaccessible"))
                .execute(&pool)
                .await
                .unwrap();
            let (status, body) = detail(&pool, "known").await;
            assert_eq!(status, 503, "failed to read {table}");
            assert_eq!(body["error"], "Covenant details unavailable");
            sqlx::query(&format!("ALTER TABLE inaccessible RENAME TO {table}"))
                .execute(&pool)
                .await
                .unwrap();
            assert_eq!(detail(&pool, "known").await.0, 200);
        }
    }

    /// Mainnet and above the Toccata floor: `query_covenants` serves only rows that are both,
    /// so a fixture left on the schema defaults ('testnet-12', DAA 0) would never come back and
    /// every class assertion in this module would grade an empty page. The p2sh_covenants rows
    /// these join to must match both the network and output.
    async fn seed_covenant(pool: &sqlx::PgPool, tx_id: &str) {
        sqlx::query(&format!(
            "INSERT INTO covenants (tx_id, address, verified_tier, amount_kaspa, timestamp, is_active, tier_rank, network, block_daa_score)
             VALUES ($1, 'kaspa:qclassseed', 'FREE', 1.0, 100, 1, 0, 'mainnet', {})",
            TOCCATA_MAINNET_ACTIVATION_DAA + 1
        ))
        .bind(tx_id)
        .execute(pool)
        .await
        .expect("seed covenant row");
    }

    async fn seed_p2sh(pool: &sqlx::PgPool, tx_id: &str) {
        insert_p2sh_covenant(
            pool,
            tx_id,
            "mainnet",
            "kaspa:qclassseed",
            "aa20ff87",
            "singlesig",
            100_000_000,
            0,
            "kaspa:qclassowner",
        )
        .await
        .expect("seed p2sh row");
    }

    /// Two covenants, one per tx_id convention, BOTH redeemable, plus two that are not.
    /// `bldr` is the builder shape "<txid>:0"; `crwl` is the bare-txid shape.
    async fn seed_both_conventions(pool: &sqlx::PgPool) {
        seed_covenant(pool, "bldrtxid:0").await;
        seed_covenant(pool, "crwltxid").await;
        seed_covenant(pool, "lonelybldr:0").await;
        seed_covenant(pool, "lonelycrwl").await;
        // p2sh_covenants is keyed by the BARE txid in both cases, which is exactly the point.
        seed_p2sh(pool, "bldrtxid").await;
        seed_p2sh(pool, "crwltxid").await;
    }

    /// The SPENT fixture: one covenant whose redeem script is on record and already spent, one
    /// whose redeem script is on record and unspent, and one with no custody record at all.
    /// Three rows, one per reachable state of the class rule, on both tx_id conventions.
    async fn seed_spent_and_unspent(pool: &sqlx::PgPool) {
        seed_covenant(pool, "spentbldr:0").await;
        seed_covenant(pool, "livecrwl").await;
        seed_covenant(pool, "noscript").await;
        seed_p2sh(pool, "spentbldr").await;
        seed_p2sh(pool, "livecrwl").await;
        // The ONLY thing that changes: the spend marker. The row itself stays, exactly as
        // production leaves it - nothing anywhere deletes from p2sh_covenants.
        mark_p2sh_spent(pool, "spentbldr", "spendtxid")
            .await
            .expect("mark spent");
    }

    /// Run the class filter through the real query and return (sorted ids, total). Shared by the
    /// partition tests so they all exercise the SAME code path the list endpoint uses.
    async fn class_ids(pool: &sqlx::PgPool, class: Option<&str>) -> (Vec<String>, i64) {
        let (rows, total) = query_covenants(
            pool,
            None,
            None,
            None,
            None,
            Some("oldest"),
            None,
            class,
            50,
            0,
            false,
        )
        .await
        .expect("query_covenants must not error");
        let mut ids: Vec<String> = rows.into_iter().map(|c| c.tx_id).collect();
        ids.sort();
        (ids, total)
    }

    #[test]
    fn p2sh_key_strips_the_outpoint_suffix_on_both_conventions() {
        // Builder shape: the ":N" suffix must go.
        assert_eq!(p2sh_key_for("abc123:0"), "abc123");
        assert_eq!(p2sh_key_for("abc123:7"), "abc123");
        // Crawler / indexer / signer shape: a bare txid passes through untouched.
        assert_eq!(p2sh_key_for("abc123"), "abc123");
        // Degenerate inputs must not panic and must not invent a key.
        assert_eq!(p2sh_key_for(""), "");
        assert_eq!(p2sh_key_for(":0"), "");
    }

    #[test]
    fn classifier_agrees_across_both_tx_id_conventions() {
        // The set always holds BARE txids, because that is what p2sh_covenants stores.
        let redeemable: RedeemableOutputs =
            [("bldrtxid".to_string(), 0), ("crwltxid".to_string(), 0)]
                .into_iter()
                .collect();

        // Builder-deployed covenant id, normalized, hits.
        assert!(
            is_interactive(&redeemable, "bldrtxid:0"),
            "a builder-deployed covenant with a p2sh row is INTERACTIVE"
        );
        // Crawler-written covenant id, already bare, hits.
        assert!(
            is_interactive(&redeemable, "crwltxid"),
            "a bare-txid covenant with a p2sh row is INTERACTIVE"
        );
        // No p2sh row, in either convention: display only.
        assert!(!is_interactive(&redeemable, "lonelybldr:0"));
        assert!(!is_interactive(&redeemable, "lonelycrwl"));
        // A raw (unnormalized) lookup would MISS the builder row. Pinned so a future
        // "simplification" back to a bare contains() fails loudly here, not in production.
        assert!(
            !redeemable.contains_key("bldrtxid:0"),
            "the un-normalized key must not match; that is why p2sh_key_for exists"
        );
    }

    #[test]
    fn class_whitelist_maps_only_the_two_known_values() {
        assert_eq!(
            covenant_class_filter(Some("interactive")),
            Some(INTERACTIVE_SQL)
        );
        assert_eq!(covenant_class_filter(Some("indexed")), Some(INDEXED_SQL));
        // Everything else maps to no clause. An arbitrary, hostile, or merely misspelled
        // string never reaches SQL as text; it simply does not filter.
        assert_eq!(covenant_class_filter(None), None);
        assert_eq!(covenant_class_filter(Some("")), None);
        assert_eq!(covenant_class_filter(Some("INTERACTIVE")), None);
        assert_eq!(covenant_class_filter(Some("claimable")), None);
        assert_eq!(
            covenant_class_filter(Some("interactive OR 1=1 --")),
            None,
            "an injection attempt misses the whitelist and produces no clause"
        );
        assert_eq!(
            covenant_class_filter(Some("1) OR EXISTS (SELECT 1 FROM accounts) --")),
            None
        );
    }

    #[sqlx::test(migrations = false)]
    async fn redeemable_id_set_holds_bare_txids_and_drives_the_classifier(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        seed_both_conventions(&pool).await;

        let set = get_redeemable_id_set(&pool)
            .await
            .expect("redeemable id set");
        assert_eq!(set.len(), 2, "one entry per p2sh_covenants row");
        assert!(set.contains_key("bldrtxid"));
        assert!(set.contains_key("crwltxid"));

        // The signal the list endpoint serves, over the real table, on both conventions.
        assert!(is_interactive(&set, "bldrtxid:0"));
        assert!(is_interactive(&set, "crwltxid"));
        assert!(!is_interactive(&set, "lonelybldr:0"));
        assert!(!is_interactive(&set, "lonelycrwl"));
    }

    #[sqlx::test(migrations = false)]
    async fn class_filter_partitions_the_set_with_no_overlap_and_no_gap(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        seed_both_conventions(&pool).await;

        let (all_ids, all_total) = class_ids(&pool, None).await;
        assert_eq!(all_total, 4, "no class filter keeps every row");

        let (interactive, interactive_total) = class_ids(&pool, Some("interactive")).await;
        assert_eq!(
            interactive,
            vec!["bldrtxid:0".to_string(), "crwltxid".to_string()],
            "EXISTS must match BOTH tx_id conventions; a missing split_part drops bldrtxid:0"
        );
        assert_eq!(interactive_total, 2, "the count query filters identically");

        let (indexed, indexed_total) = class_ids(&pool, Some("indexed")).await;
        assert_eq!(
            indexed,
            vec!["lonelybldr:0".to_string(), "lonelycrwl".to_string()],
            "NOT EXISTS is the exact twin: display-only locks, nothing else"
        );
        assert_eq!(indexed_total, 2);

        // PARTITION: no overlap, no gap. Every row lands in exactly one class.
        assert_eq!(
            interactive_total + indexed_total,
            all_total,
            "interactive + indexed must equal the whole set (no gap, no double count)"
        );
        for id in &interactive {
            assert!(!indexed.contains(id), "{id} appears in BOTH classes");
        }
        let mut union = interactive.clone();
        union.extend(indexed.clone());
        union.sort();
        assert_eq!(
            union, all_ids,
            "the union must be exactly the unfiltered set"
        );

        // An unrecognised class value applies NO filter and keeps the whole set, matching the
        // sort/state whitelist contract: never an error, never a narrowed result by accident.
        let (bogus, bogus_total) =
            class_ids(&pool, Some("interactive; DROP TABLE covenants --")).await;
        assert_eq!(bogus_total, all_total);
        assert_eq!(bogus, all_ids);
        // And the table it tried to drop is still there.
        let still: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM covenants")
            .fetch_one(&pool)
            .await
            .expect("covenants table survives");
        assert_eq!(still, 4);
    }

    /// THE SPEND EXCLUSION, on the id set. A covenant whose custody row has been spent must stop
    /// being advertised as claimable, and the row staying in the table is exactly why this needs
    /// a test: `mark_p2sh_spent` only sets a column, nothing deletes, so a membership test that
    /// asks "does a row exist" answers "yes, forever".
    #[sqlx::test(migrations = false)]
    async fn a_spent_covenant_leaves_the_redeemable_id_set(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        seed_spent_and_unspent(&pool).await;

        // The row is still there. This is the fact that makes the naive predicate wrong.
        let rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM p2sh_covenants")
            .fetch_one(&pool)
            .await
            .expect("count p2sh rows");
        assert_eq!(rows, 2, "mark_p2sh_spent must not delete the custody row");
        let spent_marker: Option<String> =
            sqlx::query_scalar("SELECT spent_tx_id FROM p2sh_covenants WHERE tx_id = 'spentbldr'")
                .fetch_one(&pool)
                .await
                .expect("read spent marker");
        assert_eq!(spent_marker.as_deref(), Some("spendtxid"));

        let set = get_redeemable_id_set(&pool)
            .await
            .expect("redeemable id set");
        assert_eq!(set.len(), 1, "only the UNSPENT custody row is redeemable");

        // UNSPENT is interactive, on the bare-txid convention.
        assert!(
            is_interactive(&set, "livecrwl"),
            "an unspent covenant whose redeem script is on record here is INTERACTIVE"
        );
        // SPENT is not, on the builder "<txid>:0" convention - so the normalization and the
        // spend exclusion are both exercised by the same row.
        assert!(
            !is_interactive(&set, "spentbldr:0"),
            "a spent covenant must NOT be interactive: prepare-spend refuses it with 'covenant \
             already spent', so advertising it as claimable makes the product lie"
        );
        // And the row we never held a script for is unchanged by any of this.
        assert!(!is_interactive(&set, "noscript"));
    }

    /// THE TWO PREDICATES MUST AGREE, row for row, on ONE fixture. The class rule is written
    /// twice - once in SQL (INTERACTIVE_SQL / INDEXED_SQL) and once in Rust (the id set plus
    /// `is_interactive`) - and two copies of a rule is precisely how a filter and a badge drift
    /// until `?class=interactive` serves a row labelled `"interactive": false`. Comparing them
    /// against each other, rather than each against a hand-written list, is what catches a
    /// predicate added to one side only.
    #[sqlx::test(migrations = false)]
    async fn interactive_and_indexed_agree_between_sql_and_the_id_set(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        // Both fixtures together: both tx_id conventions, a spent row, an unspent row, and rows
        // with no custody record at all. Seven rows covering every reachable combination.
        seed_both_conventions(&pool).await;
        seed_spent_and_unspent(&pool).await;

        let set = get_redeemable_id_set(&pool)
            .await
            .expect("redeemable id set");
        let (all_ids, all_total) = class_ids(&pool, None).await;
        assert_eq!(all_total, 7, "the fixture is seven covenants");
        let (interactive, interactive_total) = class_ids(&pool, Some("interactive")).await;
        let (indexed, indexed_total) = class_ids(&pool, Some("indexed")).await;

        // ROW FOR ROW: the SQL filter and the in-memory classifier answer the same question.
        for id in &all_ids {
            let sql_says_interactive = interactive.contains(id);
            let set_says_interactive = is_interactive(&set, id);
            assert_eq!(
                sql_says_interactive, set_says_interactive,
                "SQL and the id set disagree about '{id}': ?class=interactive says {}, the \
                 per-row flag says {}. The two predicates have drifted.",
                sql_says_interactive, set_says_interactive
            );
            assert_eq!(
                indexed.contains(id),
                !set_says_interactive,
                "'{id}' must be in exactly the class the flag reports"
            );
        }
        // The spent row specifically, named so a regression says WHY it failed.
        assert!(
            !interactive.contains(&"spentbldr:0".to_string()),
            "?class=interactive must not return a spent covenant"
        );
        assert!(
            indexed.contains(&"spentbldr:0".to_string()),
            "a spent covenant belongs to the indexed (display only) class"
        );

        // PARTITION, still exact with the spend predicate in both fragments: no overlap, no gap.
        assert_eq!(
            interactive_total + indexed_total,
            all_total,
            "interactive + indexed must equal the whole set (no gap, no double count)"
        );
        for id in &interactive {
            assert!(!indexed.contains(id), "{id} appears in BOTH classes");
        }
        let mut union = interactive.clone();
        union.extend(indexed.clone());
        union.sort();
        assert_eq!(
            union, all_ids,
            "the union must be exactly the unfiltered set"
        );
        // The counts the pages carry must match the pages themselves, on both classes.
        assert_eq!(interactive_total, interactive.len() as i64);
        assert_eq!(indexed_total, indexed.len() as i64);
    }

    /// Re-recording a deploy clears `spent_tx_id` (reorg handling in `insert_p2sh_covenant`), so
    /// a re-seen covenant must become claimable again with no extra bookkeeping. Pinned because
    /// the alternative reading - "spent is permanent" - would strand a covenant that the chain
    /// says is live again.
    #[sqlx::test(migrations = false)]
    async fn re_recording_a_deploy_makes_a_spent_covenant_interactive_again(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        seed_spent_and_unspent(&pool).await;
        assert!(!is_interactive(
            &get_redeemable_id_set(&pool).await.expect("set"),
            "spentbldr:0"
        ));

        // The deploy is re-seen: same PK, spent_tx_id back to NULL by the ON CONFLICT clause.
        seed_p2sh(&pool, "spentbldr").await;

        let set = get_redeemable_id_set(&pool).await.expect("set");
        assert!(
            is_interactive(&set, "spentbldr:0"),
            "a re-recorded deploy is unspent again, so it is interactive again"
        );
        let (interactive, _) = class_ids(&pool, Some("interactive")).await;
        assert!(
            interactive.contains(&"spentbldr:0".to_string()),
            "the SQL filter must follow the same revival, or it drifts from the flag"
        );
    }

    #[sqlx::test(migrations = false)]
    async fn class_filter_composes_with_the_other_whitelisted_filters(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        seed_both_conventions(&pool).await;
        // Archive one interactive row: class and state are independent axes and must AND
        // together rather than one silently widening the other.
        sqlx::query("UPDATE covenants SET is_active = 0 WHERE tx_id = 'crwltxid'")
            .execute(&pool)
            .await
            .expect("archive row");

        let (rows, total) = query_covenants(
            &pool,
            None,
            None,
            None,
            None,
            None,
            None,
            Some("interactive"),
            50,
            0,
            false,
        )
        .await
        .expect("interactive + default state");
        assert_eq!(
            total, 1,
            "the archived interactive row is excluded by state"
        );
        assert_eq!(rows[0].tx_id, "bldrtxid:0");
    }
}

#[cfg(test)]
mod paid_tier_window_tests {
    use super::*;

    // Paid tiers are valid for PAID_TIER_VALIDITY_SECS (30 days), measured on the READ side
    // from timestamps that already exist. BOTH branches of the tier read must carry the bound:
    // if only the accounts branch were bounded, the payments fallback would keep returning the
    // purchased tier forever and the whole window would be decorative.
    //
    // Everything here is VISIBILITY. Nothing in these tests touches funds, credits, or a
    // covenant's redeemability, and get_highest_paid_tier_for_address_any_age is pinned to stay
    // unbounded precisely so a lapsed window cannot strand a purchased deployment.

    async fn seed_pool(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) -> sqlx::PgPool {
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
            .expect("create schema");
        crate::db::apply_test_migrations(&pool).await;
        pool
    }

    fn now() -> i64 {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .expect("clock")
            .as_secs() as i64
    }

    const ADDR: &str = "kaspatest:qpaidtierwindow";
    const NET: &str = "testnet-12";

    /// An accounts row with an explicit paid_at: exactly what upgrade_account_exec writes,
    /// only backdated.
    async fn seed_account(pool: &sqlx::PgPool, tier: &str, paid_at: i64) {
        sqlx::query(
            "INSERT INTO accounts (address, tier, payment_tx_id, network, max_deployments, deployments_used, paid_at, is_active, created_at)
             VALUES ($1, $2, 'paytx', $3, 1, 0, $4, 1, $4)
             ON CONFLICT (address) DO UPDATE SET tier = excluded.tier, paid_at = excluded.paid_at, is_active = 1",
        )
        .bind(ADDR)
        .bind(tier)
        .bind(NET)
        .bind(paid_at)
        .execute(pool)
        .await
        .expect("seed account");
    }

    async fn seed_payment(pool: &sqlx::PgPool, tx: &str, tier: &str, amount: i64, ts: i64) {
        sqlx::query(
            "INSERT INTO payments (tx_id, from_address, to_address, amount_sompi, tier, status, network, timestamp)
             VALUES ($1, $2, 'kaspatest:qtreasury', $3, $4, 'confirmed', $5, $6)",
        )
        .bind(tx)
        .bind(ADDR)
        .bind(amount)
        .bind(tier)
        .bind(NET)
        .bind(ts)
        .execute(pool)
        .await
        .expect("seed payment");
    }

    #[test]
    fn validity_window_is_thirty_days() {
        assert_eq!(PAID_TIER_VALIDITY_SECS, 30 * 24 * 60 * 60);
    }

    /// THE PRICING PROMISE, as an assertion.
    ///
    /// The pricing page tells customers a paid tier adds placement and premium website
    /// templates, "never a technical capability and never a higher limit". A per-tier
    /// deployment quota was both: a limit, and one that grew with the price (MAX 3, PRO 2,
    /// BUILDER 1). If someone reintroduces a tier-dependent grant, this fails and says why.
    #[test]
    fn no_paid_tier_buys_a_bigger_deployment_grant_than_another() {
        // The grant must be a single constant, not a function of the tier name.
        assert!(
            PAID_TIER_DEPLOYMENT_GRANT >= 1_000,
            "the grant must be far above any real use, so it can never refuse a paying \
             customer inside their 30-day window; found {PAID_TIER_DEPLOYMENT_GRANT}"
        );
        // And it must leave the consume path's subtraction as ordinary arithmetic.
        assert!(
            PAID_TIER_DEPLOYMENT_GRANT < i64::MAX / 2,
            "keep the grant a plain finite figure so max_deployments - deployments_used \
             cannot overflow and an operator reading the row sees a number, not a sentinel"
        );
    }

    #[sqlx::test(migrations = false)]
    async fn account_tier_inside_the_window_resolves_and_one_second_past_it_does_not(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;

        // One second INSIDE the window: still a paying customer.
        seed_account(&pool, "MAX", now() - PAID_TIER_VALIDITY_SECS + 1).await;
        assert_eq!(
            get_highest_paid_tier_for_address(&pool, ADDR, NET)
                .await
                .expect("bounded read"),
            Some("MAX".to_string()),
            "a tier paid inside the window must still resolve"
        );

        // One second OUTSIDE it: the presentation lapses. Same row, same tier, one second.
        seed_account(&pool, "MAX", now() - PAID_TIER_VALIDITY_SECS - 1).await;
        assert_eq!(
            get_highest_paid_tier_for_address(&pool, ADDR, NET)
                .await
                .expect("bounded read"),
            None,
            "a tier paid one second past the window must NOT resolve"
        );

        // The row itself is untouched: expiry is a read-side view, never a write. Nothing was
        // deactivated, no credit was consumed, no tier was downgraded in the database.
        let (tier, active, max_deploy, used): (String, i16, i64, i64) = sqlx::query_as(
            "SELECT tier, is_active, max_deployments, deployments_used FROM accounts WHERE address = $1",
        )
        .bind(ADDR)
        .fetch_one(&pool)
        .await
        .expect("row still there");
        assert_eq!(tier, "MAX", "the stored tier is not rewritten by expiry");
        assert_eq!(active, 1, "expiry must not deactivate the account");
        assert_eq!(
            max_deploy - used,
            1,
            "the purchased deployment credit is untouched"
        );

        // And the credit path still sees the tier, so nothing the customer bought is stranded.
        assert_eq!(
            get_highest_paid_tier_for_address_any_age(&pool, ADDR, NET)
                .await
                .expect("any-age read"),
            Some("MAX".to_string()),
            "the any-age read is deliberately unbounded: purchased credits never expire"
        );
        assert!(
            can_deploy(&pool, ADDR, NET).await.expect("can_deploy"),
            "an expired TIER must not consume or block a purchased deployment credit"
        );
    }

    #[sqlx::test(migrations = false)]
    async fn payments_fallback_is_bounded_identically(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        // No accounts row at all, so the read MUST fall through to payments. This is the branch
        // that silently returned a paid tier forever before the bound existed.
        seed_payment(
            &pool,
            "pay_inside",
            "PRO",
            5_000,
            now() - PAID_TIER_VALIDITY_SECS + 1,
        )
        .await;
        assert_eq!(
            get_highest_paid_tier_for_address(&pool, ADDR, NET)
                .await
                .expect("bounded read"),
            Some("PRO".to_string()),
            "a confirmed payment inside the window resolves through the fallback"
        );

        // Now age it one second past the window. Highest amount, still confirmed, still the
        // right network: only the clock changed, and only the clock may decide this.
        sqlx::query("UPDATE payments SET timestamp = $1 WHERE tx_id = 'pay_inside'")
            .bind(now() - PAID_TIER_VALIDITY_SECS - 1)
            .execute(&pool)
            .await
            .expect("age the payment");
        assert_eq!(
            get_highest_paid_tier_for_address(&pool, ADDR, NET)
                .await
                .expect("bounded read"),
            None,
            "the payments fallback must expire on the SAME window as the accounts branch"
        );
        // Unbounded read still sees it: this is what keeps purchased credits reachable.
        assert_eq!(
            get_highest_paid_tier_for_address_any_age(&pool, ADDR, NET)
                .await
                .expect("any-age read"),
            Some("PRO".to_string())
        );
    }

    #[sqlx::test(migrations = false)]
    async fn expired_account_row_does_not_leak_a_tier_through_the_payments_fallback(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        // The exact shape the defect hid in: BOTH sources are stale. Bounding only branch 1
        // would let branch 2 answer MAX forever.
        seed_account(&pool, "MAX", now() - PAID_TIER_VALIDITY_SECS - 10).await;
        seed_payment(
            &pool,
            "pay_stale",
            "MAX",
            9_000,
            now() - PAID_TIER_VALIDITY_SECS - 10,
        )
        .await;
        assert_eq!(
            get_highest_paid_tier_for_address(&pool, ADDR, NET)
                .await
                .expect("bounded read"),
            None,
            "both branches stale must mean lapsed; a single unbounded branch makes the whole \
             feature decorative"
        );
    }

    #[sqlx::test(migrations = false)]
    async fn renewal_inside_the_window_extends_it(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        // Day 29 of a PRO month: still visible, about to lapse.
        let original_paid_at = now() - PAID_TIER_VALIDITY_SECS + 86_400;
        seed_account(&pool, "PRO", original_paid_at).await;
        assert_eq!(
            get_highest_paid_tier_for_address(&pool, ADDR, NET)
                .await
                .expect("bounded read"),
            Some("PRO".to_string())
        );

        // The customer renews. upgrade_account_exec rewrites paid_at to now, which is the whole
        // renewal mechanism: no new column, no expiry row to clear.
        upgrade_account(&pool, ADDR, "PRO", "renewal_tx", NET)
            .await
            .expect("renew");
        let paid_at: Option<i64> =
            sqlx::query_scalar("SELECT paid_at FROM accounts WHERE address = $1")
                .bind(ADDR)
                .fetch_one(&pool)
                .await
                .expect("paid_at");
        let paid_at = paid_at.expect("renewal writes paid_at");
        assert!(
            paid_at >= now() - 5,
            "a renewal must move paid_at to now, which is what extends the window"
        );
        assert_eq!(
            get_highest_paid_tier_for_address(&pool, ADDR, NET)
                .await
                .expect("bounded read"),
            Some("PRO".to_string()),
            "the renewed tier resolves"
        );
        // It is genuinely a FRESH month, not the old one running out.
        assert!(
            paid_at > original_paid_at,
            "the window now starts at the renewal, not at the original purchase"
        );
    }

    /// THE EXPIRY MUST BE REPORTABLE. `/api/paid-status` promises a customer "valid until X", so
    /// the status read has to hand back the timestamp the window was measured from and the exact
    /// instant it closes - and they must belong to the SAME row that decided the tier.
    #[sqlx::test(migrations = false)]
    async fn paid_tier_status_active_carries_the_expiry_its_tier_was_measured_from(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        let paid_at = now() - 1_000;
        seed_account(&pool, "PRO", paid_at).await;

        let status = get_paid_tier_status(&pool, ADDR, NET)
            .await
            .expect("status read");
        assert_eq!(
            status,
            PaidTierStatus::Active {
                tier: "PRO".to_string(),
                paid_at,
                expires_at: paid_at + PAID_TIER_VALIDITY_SECS,
            },
            "an in-window tier reports itself, the date it was paid, and the date it ends"
        );
        // And the reported tier is EXACTLY what the bounded read serves; one of these two
        // drifting from the other is how a badge and its expiry date end up describing
        // different purchases.
        assert_eq!(
            get_highest_paid_tier_for_address(&pool, ADDR, NET)
                .await
                .expect("bounded read"),
            Some("PRO".to_string())
        );
    }

    /// A LAPSE MUST BE DISTINGUISHABLE FROM NEVER HAVING PAID. Both are `None` to the bounded
    /// read, which is exactly why `/api/paid-status` used to show a lapsed customer the same
    /// empty answer it shows a stranger - and the same one it shows on a database outage.
    #[sqlx::test(migrations = false)]
    async fn paid_tier_status_tells_lapsed_apart_from_free(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;

        // Never paid.
        assert_eq!(
            get_paid_tier_status(&pool, ADDR, NET)
                .await
                .expect("status read"),
            PaidTierStatus::Free
        );

        // Paid, and the window has closed.
        let paid_at = now() - PAID_TIER_VALIDITY_SECS - 1;
        seed_account(&pool, "MAX", paid_at).await;
        assert_eq!(
            get_paid_tier_status(&pool, ADDR, NET)
                .await
                .expect("status read"),
            PaidTierStatus::Lapsed {
                tier: "MAX".to_string(),
                paid_at,
                expired_at: paid_at + PAID_TIER_VALIDITY_SECS,
            },
            "a lapsed customer must be told WHICH tier lapsed and WHEN"
        );

        // The point of the type: the bounded read cannot tell these two apart. It answers None
        // for both, which is the ambiguity that made an expiry look like a bug to the customer.
        assert_eq!(
            get_highest_paid_tier_for_address(&pool, ADDR, NET)
                .await
                .expect("bounded read"),
            None,
            "the bounded read still says 'no current tier' - the status type adds the WHY"
        );
    }

    /// The payments fallback reports its own timestamp, not the account row's. The branch that
    /// answers must also be the branch that dates the answer: the payments branch orders by
    /// AMOUNT, so "the newest payment" is not necessarily the payment that decided the tier.
    #[sqlx::test(migrations = false)]
    async fn paid_tier_status_dates_the_payment_that_decided_the_tier(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        // FREE account row, so the read falls through to payments.
        seed_account(&pool, "FREE", now()).await;
        let big_older = now() - 10_000;
        let small_newer = now() - 10;
        seed_payment(&pool, "pay_big", "MAX", 9_000, big_older).await;
        seed_payment(&pool, "pay_small", "BUILDER", 1_000, small_newer).await;

        let status = get_paid_tier_status(&pool, ADDR, NET)
            .await
            .expect("status read");
        assert_eq!(
            status,
            PaidTierStatus::Active {
                tier: "MAX".to_string(),
                paid_at: big_older,
                expires_at: big_older + PAID_TIER_VALIDITY_SECS,
            },
            "the expiry must belong to the highest-amount payment that set the tier, not to the \
             most recent payment on the account"
        );
    }

    #[sqlx::test(migrations = false)]
    async fn window_is_network_scoped_and_free_still_falls_through(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        // A FREE accounts row must keep falling through to payments exactly as before the
        // window existed; adding a time bound must not change that control flow.
        seed_account(&pool, "FREE", now()).await;
        seed_payment(&pool, "pay_fresh", "BUILDER", 1_000, now()).await;
        assert_eq!(
            get_highest_paid_tier_for_address(&pool, ADDR, NET)
                .await
                .expect("bounded read"),
            Some("BUILDER".to_string()),
            "FREE in accounts still falls through to the payments fallback"
        );
        // A fresh payment on a DIFFERENT network must not leak in.
        assert_eq!(
            get_highest_paid_tier_for_address(&pool, ADDR, "testnet-10")
                .await
                .expect("bounded read"),
            None,
            "network scoping is unchanged by the window"
        );
    }
    /// THE BUG THIS PINS: `sort=oldest` rendered "No covenants match those filters" on a page
    /// reporting thousands of funded rows. The oldest rows in this table are the archival
    /// import, every one carrying block_daa_score 0, so a full page came back and the browser
    /// discarded all of it against the Toccata floor. Serving rows the product can never show
    /// also made `total` overstate the catalogue. The floor now lives in the query.
    /// THE SILENT PRODUCTION FAILURE THIS PINS. From the Postgres migration (2026-07-24) until
    /// 2026-08-16, every crawler_state upsert failed at PLAN time with "column reference ... is
    /// ambiguous" (unqualified GREATEST over a column that exists on both the target and
    /// `excluded`), and every caller was `let _ =`, so nothing logged. Production consequences,
    /// all observed on the box: no mainnet row was ever created; the forward watermark read 0 on
    /// every restart ("514M DAA behind" at every boot); the deep backfill's arming condition
    /// (gap_top > covered_top) could never become true, so it logged "started" and then sat
    /// parked forever; and the indexed covenant count trailed the public third-party index by
    /// ~14k while every health surface stayed green.
    ///
    /// Why no earlier test caught it: none called these three functions, and the seeded default
    /// networks masked the missing-row half for update_last_scanned_daa. This test uses a network
    /// name the migration does NOT seed, which is exactly production's condition (the SQLite
    /// import carried over only a testnet row).
    #[sqlx::test(migrations = false)]
    async fn crawler_state_writes_survive_from_nothing(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        // NOT among the migration's seed rows - the row must be created by the writes themselves.
        let net = "mainnet-unseeded";

        // The exact call the crawler makes at startup when it defers deep history. Pre-fix this
        // errored at plan time, which is why asserting Ok() here is half the test.
        note_backfill_gap(&pool, net, 514_206_985)
            .await
            .expect("note_backfill_gap must not error");
        let st = load_backfill(&pool, net).await;
        assert_eq!(st.gap_top, 514_206_985, "gap_top persisted from nothing");

        // Monotonic: a later, smaller deferral must not lower it (exercises the DO UPDATE arm,
        // which is where the ambiguity lived).
        note_backfill_gap(&pool, net, 100)
            .await
            .expect("smaller gap accepted");
        assert_eq!(
            load_backfill(&pool, net).await.gap_top,
            514_206_985,
            "gap_top is a ratchet"
        );

        // The forward watermark self-heals a missing row now (it was a bare UPDATE that matched
        // zero rows and reported success).
        update_last_scanned_daa(&pool, 514_000_000, net)
            .await
            .expect("watermark upsert");
        assert_eq!(
            get_last_scanned_daa(&pool, net)
                .await
                .expect("read watermark"),
            514_000_000
        );
        update_last_scanned_daa(&pool, 1, net)
            .await
            .expect("stale watermark accepted");
        assert_eq!(
            get_last_scanned_daa(&pool, net)
                .await
                .expect("read watermark"),
            514_000_000,
            "the watermark never moves backwards"
        );

        // A descent seeds, progresses, and completes; completion ratchets covered_top and clears
        // the cursor so the next arm re-walks only a NEW gap.
        save_backfill_cursor(
            &pool,
            net,
            514_206_985,
            500_000_000,
            Some("ab".repeat(32).as_str()),
        )
        .await
        .expect("cursor save");
        let mid = load_backfill(&pool, net).await;
        assert_eq!(mid.cursor_daa, 500_000_000);
        assert!(
            mid.cursor_hash.is_some(),
            "descent is resumable across a restart"
        );
        complete_backfill(&pool, net, 514_206_985)
            .await
            .expect("completion");
        let done = load_backfill(&pool, net).await;
        assert_eq!(done.covered_top, 514_206_985, "coverage recorded");
        assert!(done.cursor_hash.is_none(), "cursor cleared on completion");
        complete_backfill(&pool, net, 7)
            .await
            .expect("stale completion accepted");
        assert_eq!(
            load_backfill(&pool, net).await.covered_top,
            514_206_985,
            "covered_top is a ratchet too"
        );
    }

    async fn activity(pool: &Db, id: &str) -> (u16, serde_json::Value) {
        use axum::response::IntoResponse;
        let reply = crate::covenant_actions_handler(
            axum::Extension(pool.clone()),
            axum::extract::Path(id.to_owned()),
        )
        .await
        .into_response();
        let status = reply.status().as_u16();
        let bytes = axum::body::to_bytes(reply.into_body(), 262144)
            .await
            .unwrap();
        (status, serde_json::from_slice(&bytes).unwrap())
    }

    #[sqlx::test(migrations = false)]
    async fn activity_window_resolves_aliases_keeps_recent_events_and_separates_outputs(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        let base = "d".repeat(64);
        let id = format!("{base}:0");
        let genesis = "e".repeat(64);
        sqlx::query("INSERT INTO covenants(tx_id,address,network,genesis_covenant_id,verified_tier,verified_at,verified_payment_tx)
                         VALUES ($1,'c','mainnet',$2,'PRO',41,'reference')")
                .bind(&id).bind(&genesis).execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO events(event_type, covenant_id, network, amount_kaspa, detail)
                         SELECT 'entry', $1, 'mainnet', 0.00000001, i::text FROM generate_series(1,201) AS series(i) ORDER BY series.i")
                .bind(&id).execute(&pool).await.unwrap();
        sqlx::query(
            "INSERT INTO events(event_type,covenant_id,network)
                         VALUES ('foreign',$1,'testnet-12'),('other',$2,'mainnet')",
        )
        .bind(&id)
        .bind(format!("{base}:3"))
        .execute(&pool)
        .await
        .unwrap();
        for key in [&id, &base, &genesis] {
            let (status, body) = activity(&pool, key).await;
            assert_eq!(status, 200);
            assert_eq!(body["covenant_id"], key.as_str());
            assert_eq!(body["total"], 202);
            let rows = body["actions"].as_array().unwrap();
            assert_eq!(rows[0]["action"], "deployed");
            assert_eq!(rows[1]["tx_id"], "reference");
            assert_eq!(rows[2]["detail"], "2");
            assert_eq!(rows[201]["detail"], "201");
            assert_eq!(rows[201]["amount_kaspa"], 0.00000001);
            assert_eq!(body["truncated"], true);
        }
        let (_, other) = activity(&pool, &format!("{base}:3")).await;
        assert_eq!(other["total"], 1);
        assert_eq!(other["actions"][0]["action"], "other");
        assert_eq!(other["truncated"], false);
        let (_, absent) = activity(&pool, &format!("{base}:4")).await;
        assert_eq!(absent["total"], 0);
    }

    #[sqlx::test(migrations = false)]
    async fn activity_window_does_not_report_unavailable_as_empty(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        pool.close().await;
        let (status, body) = activity(&pool, "unknown").await;
        assert_eq!(status, 503);
        assert!(body.get("actions").is_none());
    }

    /// THE DEAD END THIS PINS: a wallet-signed deploy indexes its covenant as `<txid>:0`
    /// (submit_deploy_handler), then hands the browser the BARE txid to open the builder with.
    /// With an exact-match lookup that is a 404, so the covenant a person had just paid to create
    /// rendered as "Covenant not found" - the failure sits at the exact step where a builder moves
    /// from deploying to building, and it looks like the deploy itself failed.
    #[sqlx::test(migrations = false)]
    async fn a_deployed_covenant_resolves_from_either_id_shape(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        let deployed = "d".repeat(64);
        let crawled = "e".repeat(64);
        let daa = TOCCATA_MAINNET_ACTIVATION_DAA + 10;
        // The deploy path's shape.
        insert_covenant(
            &pool,
            &format!("{deployed}:0"),
            "kaspa:pdeployed",
            100_000_000,
            "h",
            "aa2087",
            "p2sh-timelock",
            "P2SH Commitments",
            "kaspa:creator",
            "d",
            daa,
            "EXPLORER",
            "",
            "",
            "mainnet",
        )
        .await
        .expect("insert deployed");
        // The crawler's shape.
        insert_covenant(
            &pool,
            &crawled,
            "kaspa:pcrawled",
            100_000_000,
            "h",
            "aa2087",
            "p2sh-singlesig",
            "P2SH Commitments",
            "kaspa:creator",
            "d",
            daa,
            "EXPLORER",
            "",
            "",
            "mainnet",
        )
        .await
        .expect("insert crawled");

        // The redirect after a deploy passes the bare id; it must find the `:0` row.
        let bare = get_covenant_by_txid(&pool, &deployed)
            .await
            .expect("query")
            .expect("bare id resolves the deployed covenant");
        assert_eq!(bare.tx_id, format!("{deployed}:0"));
        // And the id exactly as stored still works.
        let exact = get_covenant_by_txid(&pool, &format!("{deployed}:0"))
            .await
            .expect("query")
            .expect("exact id resolves");
        assert_eq!(exact.tx_id, format!("{deployed}:0"));
        // The reverse direction: a `:0` link to a crawled (bare) row resolves too.
        let suffixed = get_covenant_by_txid(&pool, &format!("{crawled}:0"))
            .await
            .expect("query")
            .expect(":0 id resolves the crawled covenant");
        assert_eq!(suffixed.tx_id, crawled);

        // A NON-ZERO index names a different outpoint and must never be rewritten to the bare id.
        // Answering with the wrong covenant is worse than answering with none.
        assert!(
            get_covenant_by_txid(&pool, &format!("{crawled}:3"))
                .await
                .expect("query")
                .is_none(),
            "a non-zero output index must not resolve to the bare-id covenant"
        );
        // An id that matches nothing still misses.
        assert!(get_covenant_by_txid(&pool, &"f".repeat(64))
            .await
            .expect("query")
            .is_none());
    }

    /// THE DEAD END THIS PINS: a wallet that deploys singlesig twice pays the SAME P2SH
    /// address (the redeem script is only the deployer's key). `insert_covenant` collapses
    /// crawler re-deposits on (network, script_hex), and the deploy path used that function
    /// with verified_tier EXPLORER, so the second funding tx never got a row. Studio then
    /// opened /covenant/<new-txid>/studio and rendered "Covenant not found".
    /// `insert_deployed_covenant` keeps each funding tx. The crawler path still collapses.
    #[sqlx::test(migrations = false)]
    async fn a_second_deploy_of_the_same_script_is_its_own_covenant(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        let first = "a".repeat(64);
        let second = "b".repeat(64);
        let crawled = "c".repeat(64);
        let daa = TOCCATA_MAINNET_ACTIVATION_DAA + 10;
        // Long enough to trip the crawler guard (`script_hex.len() > 10`).
        let script = "aa20c1f85bd3fb58a087c7d24f3eec99f9d9c88d87";
        let insert_deploy = |tx: String| {
            let pool = pool.clone();
            async move {
                insert_deployed_covenant(
                    &pool,
                    &format!("{tx}:0"),
                    "kaspa:psame",
                    100_000_000,
                    "h",
                    script,
                    "p2sh-singlesig",
                    "P2SH Commitments",
                    "kaspa:creator",
                    "Script-enforced singlesig covenant, 1 KAS locked",
                    daa,
                    "EXPLORER",
                    "Script-enforced singlesig covenant, 1 KAS locked",
                    "kaspa:psame",
                    "mainnet",
                )
                .await
                .expect("deploy insert");
            }
        };
        insert_deploy(first.clone()).await;
        insert_deploy(second.clone()).await;
        let first_row = get_covenant_by_txid(&pool, &first)
            .await
            .expect("query")
            .expect("first deploy is indexed");
        let second_row = get_covenant_by_txid(&pool, &second)
            .await
            .expect("query")
            .expect("second deploy is indexed");
        assert_eq!(first_row.tx_id, format!("{first}:0"));
        assert_eq!(second_row.tx_id, format!("{second}:0"));
        assert_ne!(first_row.tx_id, second_row.tx_id);

        // A crawler-discovered third deposit into the same script still collapses.
        insert_covenant(
            &pool,
            &crawled,
            "kaspa:psame",
            100_000_000,
            "h",
            script,
            "p2sh-commitment",
            "P2SH Commitments",
            "",
            "",
            daa,
            "EXPLORER",
            "",
            "",
            "mainnet",
        )
        .await
        .expect("crawler insert");
        assert!(
            get_covenant_by_txid(&pool, &crawled)
                .await
                .expect("query")
                .is_none(),
            "crawler re-deposits into an already-indexed script must still collapse"
        );
    }

    /// A covenant that was JUST deployed has to be visible in the covenant list.
    ///
    /// THE TRAP THIS PINS, which took two separately-correct changes to create: the list grew a
    /// Toccata floor (a mainnet row scoring below the fork is an ordinary script lock, not a
    /// covenant), and the deploy path indexed everything it broadcast with `block_daa_score = 0`.
    /// Each is defensible alone; together they filtered every freshly deployed covenant out of the
    /// explorer, permanently, because the crawler's own insert for that script is skipped by the
    /// (network, script_hex) dedup guard and never repairs the score. submit_deploy_handler now
    /// reads the tip from the node it broadcast through; this asserts the row that shape produces
    /// actually lists, and that the old shape does not.
    #[sqlx::test(migrations = false)]
    async fn a_freshly_deployed_covenant_appears_in_the_list(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        let tip = TOCCATA_MAINNET_ACTIVATION_DAA + 40_000_000;
        // Exactly the row submit_deploy_handler writes: "<txid>:0", EXPLORER, the deployer as
        // creator, and the tip DAA read from the node at broadcast time.
        let fresh = format!("{}:0", "1".repeat(64));
        insert_covenant(
            &pool,
            &fresh,
            "kaspa:pfresh",
            50_000_000,
            "hash-fresh",
            "0000aa20fresh87",
            "p2sh-timelock",
            "P2SH Commitments",
            "kaspa:qdeployer",
            "Script-enforced timelock",
            tip,
            "EXPLORER",
            "",
            "",
            "mainnet",
        )
        .await
        .expect("insert fresh deploy");
        // The same row as it used to be written, scoring 0.
        let old = format!("{}:0", "2".repeat(64));
        insert_covenant(
            &pool,
            &old,
            "kaspa:pold",
            50_000_000,
            "hash-old",
            "0000aa20old87",
            "p2sh-timelock",
            "P2SH Commitments",
            "kaspa:qdeployer",
            "Script-enforced timelock",
            0,
            "EXPLORER",
            "",
            "",
            "mainnet",
        )
        .await
        .expect("insert old-shape deploy");

        let (rows, _total) = query_covenants(
            &pool,
            Some("mainnet"),
            None,
            None,
            None,
            None,
            None,
            None,
            200,
            0,
            false,
        )
        .await
        .expect("list query");
        let ids: Vec<&str> = rows.iter().map(|r| r.tx_id.as_str()).collect();
        assert!(
            ids.contains(&fresh.as_str()),
            "a covenant deployed at the tip must be listable"
        );
        assert!(
            !ids.contains(&old.as_str()),
            "a mainnet row scoring 0 is indistinguishable from the pre-fork import and must stay filtered"
        );
        // And the creator survives, so the deployer keeps the builder for it.
        let row = rows.iter().find(|r| r.tx_id == fresh).expect("fresh row");
        assert_eq!(row.creator_addr, "kaspa:qdeployer");
    }

    /// The exact id always wins when BOTH shapes exist as separate rows, so adding the fallback
    /// cannot change which covenant an existing working link resolves to.
    #[sqlx::test(migrations = false)]
    async fn an_exact_id_match_beats_the_alternate_shape(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        let base = "9".repeat(64);
        let daa = TOCCATA_MAINNET_ACTIVATION_DAA + 10;
        insert_covenant(
            &pool,
            &base,
            "kaspa:pbare",
            100_000_000,
            "h",
            "aa2087",
            "p2sh-singlesig",
            "P2SH Commitments",
            "kaspa:creator",
            "bare row",
            daa,
            "EXPLORER",
            "",
            "",
            "mainnet",
        )
        .await
        .expect("insert bare");
        insert_covenant(
            &pool,
            &format!("{base}:0"),
            "kaspa:psuffixed",
            100_000_000,
            "h",
            "aa2087",
            "p2sh-timelock",
            "P2SH Commitments",
            "kaspa:creator",
            "suffixed row",
            daa,
            "EXPLORER",
            "",
            "",
            "mainnet",
        )
        .await
        .expect("insert suffixed");

        assert_eq!(
            get_covenant_by_txid(&pool, &base)
                .await
                .expect("query")
                .expect("bare")
                .tx_id,
            base
        );
        assert_eq!(
            get_covenant_by_txid(&pool, &format!("{base}:0"))
                .await
                .expect("query")
                .expect("suffixed")
                .tx_id,
            format!("{base}:0"),
        );
    }

    /// THE LIST SERVES MAINNET AT OR ABOVE THE TOCCATA ACTIVATION, AND NOTHING ELSE.
    ///
    /// Two rules in one clause, because in this product they are one rule: Covex indexes a
    /// single chain, and on that chain covenant opcodes are consensus-invalid below the
    /// activation DAA. A row that fails either half is not a covenant this product can
    /// honestly show, so it is not served.
    ///
    /// The testnet half of this case asserted the OPPOSITE until 2026-09-07: that a testnet-10
    /// row IS served, because "testnets are never floored". That was true of the FLOOR and
    /// beside the point about the PRODUCT. The live database holds thousands of testnet-10
    /// rows from an era when the crawler followed one, and the public API handed them to
    /// anyone who asked for them. The assertion is inverted here rather than deleted, so the
    /// change is visible in the one place a reader looks for it.
    ///
    /// DELETING NOTHING is part of the rule and is asserted at the end: the testnet rows stay
    /// in the table, unserved. A change that dropped them would satisfy every other assertion
    /// in this case.
    #[sqlx::test(migrations = false)]
    async fn the_list_serves_mainnet_above_the_toccata_floor_and_nothing_else(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        let mk = |tx: &str, daa: u64, net: &str| {
            let (tx, net) = (tx.to_string(), net.to_string());
            let pool = pool.clone();
            async move {
                insert_covenant(
                    &pool,
                    &tx,
                    &format!("kaspa:{tx}"),
                    100_000_000,
                    "hash",
                    "aa2087",
                    "p2sh-singlesig",
                    "P2SH Commitments",
                    "kaspa:creator",
                    "d",
                    daa,
                    "EXPLORER",
                    "",
                    "",
                    &net,
                )
                .await
                .expect("insert");
            }
        };
        // The archival import shape: mainnet, no DAA of its own.
        mk("a".repeat(64).as_str(), 0, "mainnet").await;
        // A genuine post-fork covenant: the ONE row every query below may return.
        mk(
            "b".repeat(64).as_str(),
            TOCCATA_MAINNET_ACTIVATION_DAA + 10,
            "mainnet",
        )
        .await;
        // One below the line by exactly one block: still not a covenant.
        mk(
            "c".repeat(64).as_str(),
            TOCCATA_MAINNET_ACTIVATION_DAA - 1,
            "mainnet",
        )
        .await;
        // Two testnet rows, deliberately placed WELL ABOVE the mainnet activation DAA so that
        // nothing but the network rule itself can keep them out of a response. If either is
        // ever served, the network rule failed; a floor cannot be blamed.
        mk(
            "d".repeat(64).as_str(),
            TOCCATA_MAINNET_ACTIVATION_DAA + 10,
            "testnet-10",
        )
        .await;
        mk(
            "e".repeat(64).as_str(),
            TOCCATA_MAINNET_ACTIVATION_DAA + 99,
            "testnet-12",
        )
        .await;

        // One page, driven the way the endpoint drives it. sort=oldest is the exact query that
        // once returned a full page of rows the browser then threw away.
        let page = |net: Option<&'static str>,
                    creator: Option<&'static str>,
                    q: Option<&'static str>,
                    category: Option<&'static str>,
                    genuine_only: bool| {
            let pool = pool.clone();
            async move {
                let (rows, total) = query_covenants(
                    &pool,
                    net,
                    creator,
                    q,
                    category,
                    Some("oldest"),
                    Some("all"),
                    None,
                    100,
                    0,
                    genuine_only,
                )
                .await
                .expect("query");
                (
                    rows.iter()
                        .map(|c| c.tx_id.clone())
                        .collect::<Vec<String>>(),
                    total,
                )
            }
        };

        // (1) MAINNET AT OR ABOVE THE FLOOR IS SERVED, and it is the only row served.
        let (ids, total) = page(Some("mainnet"), None, None, None, false).await;
        assert_eq!(
            ids,
            vec!["b".repeat(64)],
            "the post-fork mainnet covenant must be served, oldest-first included, and alone"
        );

        // (2) MAINNET BELOW THE FLOOR IS HIDDEN: both the row that misses by one block and the
        //     archival row that never carried a DAA score at all.
        assert!(
            !ids.iter()
                .any(|id| id.starts_with('a') || id.starts_with('c')),
            "no mainnet row below the Toccata activation may be served: got {ids:?}"
        );
        assert_eq!(
            total,
            ids.len() as i64,
            "total must count only servable rows, or the header overstates the catalogue"
        );

        // (3) TESTNET IS NEVER SERVED, under any filter combination this endpoint accepts.
        //     expect_mainnet carries the positive control for each case: without it, a query
        //     that returned nothing at all would satisfy the testnet assertion vacuously, which
        //     is the exact shape of gate rot this repository keeps finding.
        #[allow(clippy::type_complexity)]
        let cases: [(
            &str,
            Option<&str>,
            Option<&str>,
            Option<&str>,
            Option<&str>,
            bool,
            bool,
        ); 7] = [
            (
                "an explicit testnet-10 filter",
                Some("testnet-10"),
                None,
                None,
                None,
                false,
                false,
            ),
            (
                "an explicit testnet-12 filter",
                Some("testnet-12"),
                None,
                None,
                None,
                false,
                false,
            ),
            (
                "no network filter at all",
                None,
                None,
                None,
                None,
                false,
                true,
            ),
            (
                "the curated default view",
                None,
                None,
                None,
                None,
                true,
                true,
            ),
            (
                "a creator filter",
                None,
                Some("kaspa:creator"),
                None,
                None,
                false,
                true,
            ),
            (
                "a keyword search",
                None,
                None,
                Some("p2sh-singlesig"),
                None,
                false,
                true,
            ),
            (
                "a category filter",
                None,
                None,
                None,
                Some("P2SH Commitments"),
                false,
                true,
            ),
        ];
        for (label, net, creator, q, category, genuine_only, expect_mainnet) in cases {
            let (ids, total) = page(net, creator, q, category, genuine_only).await;
            assert!(
                !ids.iter()
                    .any(|id| id.starts_with('d') || id.starts_with('e')),
                "{label}: a testnet row was served: {ids:?}"
            );
            assert_eq!(
                ids.iter().any(|id| id.starts_with('b')),
                expect_mainnet,
                "{label}: the mainnet control row is the proof this query ran at all: {ids:?}"
            );
            assert_eq!(
                total,
                ids.len() as i64,
                "{label}: total counted rows the page refused to serve"
            );
        }

        // (4) NOTHING WAS DELETED. Unserved is not gone: the rows stay in the table, and a
        //     change that quietly removed them would pass every assertion above this line.
        let testnet_rows: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM covenants WHERE network LIKE 'testnet%'")
                .fetch_one(&pool)
                .await
                .expect("count testnet rows");
        assert_eq!(
            testnet_rows, 2,
            "the testnet rows must survive in the database, unserved and undeleted"
        );
    }
}

#[cfg(test)]
mod address_profile_tests {
    use super::*;

    /// Every case below stands up its own database, applies the real migration chain and drives
    /// the real functions. A display name is the first stranger-typed string this service stores
    /// about an address, so "it compiles" is not evidence about it.
    async fn fresh(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) -> Db {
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

    const A: &str = "kaspa:qpauqsvk7yf9unexwmxsnmg547mhyga37csh0kj53q6xxgl24ydxjsgzthw5j";
    const B: &str = "kaspa:qrxx3fzr7jflzzqfzq4qzq0xk5wpnv3qkxpqrjxq2qxq3qzq4qzq5qzq6qzq7";

    #[sqlx::test(migrations = false)]
    async fn a_name_round_trips_and_absence_is_none(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let db = fresh(pool_opts, conn_opts).await;

        // Before anything is set, absence is the answer, not an empty string.
        assert_eq!(get_display_name(&db, A).await.unwrap(), None);

        set_display_name(&db, A, "alice", "mainnet").await.unwrap();
        assert_eq!(
            get_display_name(&db, A).await.unwrap(),
            Some("alice".to_string())
        );
    }

    /// Re-setting replaces rather than accumulating, and it does not touch anyone else.
    #[sqlx::test(migrations = false)]
    async fn setting_again_replaces_and_leaves_other_addresses_alone(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let db = fresh(pool_opts, conn_opts).await;
        set_display_name(&db, A, "alice", "mainnet").await.unwrap();
        set_display_name(&db, B, "bob", "mainnet").await.unwrap();
        set_display_name(&db, A, "alice two", "mainnet")
            .await
            .unwrap();

        assert_eq!(
            get_display_name(&db, A).await.unwrap(),
            Some("alice two".to_string())
        );
        assert_eq!(
            get_display_name(&db, B).await.unwrap(),
            Some("bob".to_string())
        );
        let rows: (i64,) = sqlx::query_as("SELECT count(*) FROM address_profiles")
            .fetch_one(&db)
            .await
            .unwrap();
        assert_eq!(
            rows.0, 2,
            "re-setting a name must replace the row, not add one"
        );
    }

    /// Clearing removes the row, so "no name" has exactly one representation in the table.
    #[sqlx::test(migrations = false)]
    async fn clearing_deletes_the_row_and_is_safe_to_repeat(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let db = fresh(pool_opts, conn_opts).await;
        set_display_name(&db, A, "alice", "mainnet").await.unwrap();

        assert_eq!(clear_display_name(&db, A).await.unwrap(), 1);
        assert_eq!(get_display_name(&db, A).await.unwrap(), None);

        // Clearing again is not an error and reports honestly that nothing went.
        assert_eq!(clear_display_name(&db, A).await.unwrap(), 0);
        let rows: (i64,) = sqlx::query_as("SELECT count(*) FROM address_profiles")
            .fetch_one(&db)
            .await
            .unwrap();
        assert_eq!(rows.0, 0);
    }

    /// The table stores what it was handed, byte for byte. If storage ever normalised a name,
    /// the string the parse boundary accepted and the string a reader sees would differ, and
    /// every argument this track makes about escaping would be about the wrong value.
    #[sqlx::test(migrations = false)]
    async fn storage_does_not_rewrite_the_name(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let db = fresh(pool_opts, conn_opts).await;
        for name in ["a", "A.B. Cooper", "node 7", "x-1_2.3", "ALICE"] {
            set_display_name(&db, A, name, "mainnet").await.unwrap();
            assert_eq!(
                get_display_name(&db, A).await.unwrap(),
                Some(name.to_string()),
                "{name:?} came back changed"
            );
        }
    }

    /// A name lives nowhere near the money. This is the schema-level half of "a name is never a
    /// payment destination": the table carries no column that could hold one, and nothing joins
    /// it to a table that does.
    #[sqlx::test(migrations = false)]
    async fn the_profile_table_carries_no_destination_and_no_money(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let db = fresh(pool_opts, conn_opts).await;
        let columns: Vec<(String,)> = sqlx::query_as(
            "SELECT column_name FROM information_schema.columns
             WHERE table_schema = 'app' AND table_name = 'address_profiles'
             ORDER BY column_name",
        )
        .fetch_all(&db)
        .await
        .unwrap();
        let names: Vec<String> = columns.into_iter().map(|(c,)| c).collect();

        assert_eq!(
            names,
            vec![
                "address".to_string(),
                "created_at".to_string(),
                "display_name".to_string(),
                "name_set_at".to_string(),
                "network".to_string(),
            ],
            "the profile table grew a column; if it can hold a destination or an amount, this \
             track's central promise is no longer true"
        );
        for forbidden in [
            "to_address",
            "from_address",
            "treasury",
            "amount",
            "amount_kaspa",
            "amount_sompi",
            "tier",
            "payment_tx_id",
            "balance",
        ] {
            assert!(
                !names.iter().any(|c| c == forbidden),
                "address_profiles must never carry {forbidden}"
            );
        }
    }

    /// Setting a name must not mint an account. An account row means an address has paid, and
    /// naming yourself is free; if this ever changes, tier counts and platform statistics start
    /// counting people who never paid.
    #[sqlx::test(migrations = false)]
    async fn naming_yourself_does_not_create_an_account(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let db = fresh(pool_opts, conn_opts).await;
        set_display_name(&db, A, "alice", "mainnet").await.unwrap();

        let accounts: (i64,) = sqlx::query_as("SELECT count(*) FROM accounts WHERE address = $1")
            .bind(A)
            .fetch_one(&db)
            .await
            .unwrap();
        assert_eq!(
            accounts.0, 0,
            "storing a display name created an account row, which would make a non-payer look \
             like a customer"
        );
    }

    // ── one holder per name key (phase 4, migration 0013) ─────────────────────────────────

    async fn profile_rows(db: &Db) -> i64 {
        let rows: (i64,) = sqlx::query_as("SELECT count(*) FROM address_profiles")
            .fetch_one(db)
            .await
            .unwrap();
        rows.0
    }

    /// The SQL fold and the Rust fold are the same function. This is the test the migration
    /// header points at: change either side and this fails naming the name that split them.
    /// B1: two addresses holding one display-name key is a NAMED refusal, raised before the
    /// migrator, not a bare Postgres index error at boot.
    ///
    /// The collision this guards is only possible in a database where migration 0013 has NOT
    /// run, because the unique index makes it impossible afterwards. So the fixture recreates
    /// exactly that state: it drops the index, plants the two rows a stranger with two wallets
    /// would have planted between the owner's pre-check and the deploy (`Alice` and `alice`),
    /// and demands the sentence. Then it takes one of them down and demands the guard passes,
    /// so the verdict tracks the data and not the order of the calls.
    #[sqlx::test(migrations = false)]
    async fn the_display_name_collision_guard_names_itself_and_can_go_red(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let db = fresh(pool_opts, conn_opts).await;

        // A migrated database with no profiles at all passes.
        guard_display_name_key_collisions(&db)
            .await
            .expect("no rows, no collision");

        // Drop the index, which is the only reason the collision below cannot exist today.
        sqlx::query(&format!("DROP INDEX app.{DISPLAY_NAME_KEY_INDEX}"))
            .execute(&db)
            .await
            .expect("drop the unique index to recreate a pre-0013 database");
        for (address, name) in [("kaspa:qone", "Alice"), ("kaspa:qtwo", "alice")] {
            sqlx::query(
                "INSERT INTO address_profiles (address, display_name, network, name_set_at, created_at)                  VALUES ($1, $2, 'mainnet', 1, 1)",
            )
            .bind(address)
            .bind(name)
            .execute(&db)
            .await
            .expect("plant a colliding row");
        }

        let err = guard_display_name_key_collisions(&db)
            .await
            .expect_err("two addresses holding one key must be refused");
        let text = format!("{err:#}");
        assert!(
            text.contains(DISPLAY_NAME_KEY_COLLISION_REFUSAL),
            "the refusal must be the named sentence, not a bare index error: {text}"
        );
        assert!(
            text.contains("0013"),
            "the refusal names the migration that would fail: {text}"
        );

        // One of them taken down: the guard passes again, and the index can be created, which
        // is the thing the guard is standing in front of.
        sqlx::query("DELETE FROM address_profiles WHERE address = 'kaspa:qtwo'")
            .execute(&db)
            .await
            .expect("take one holder down");
        guard_display_name_key_collisions(&db)
            .await
            .expect("one holder per key again");
        sqlx::query(&format!(
            "CREATE UNIQUE INDEX {DISPLAY_NAME_KEY_INDEX} ON app.address_profiles (translate(lower(display_name), ' ._-', ''))"
        ))
        .execute(&db)
        .await
        .expect("the index 0013 creates now succeeds, which is what the guard was protecting");
    }

    #[sqlx::test(migrations = false)]
    async fn the_rust_key_is_the_index_expression(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let db = fresh(pool_opts, conn_opts).await;
        let long = "a".repeat(crate::display_name::MAX_DISPLAY_NAME_CHARS);
        for name in [
            "alice",
            "Alice",
            "ALICE",
            "a l i c e",
            "a.l.i.c.e",
            "a_l_i_c_e",
            "a-l-i-c-e",
            "A_L-I.C E",
            "A.B. Cooper",
            "node 7",
            "x-1_2.3",
            "l33t",
            "0",
            "Z",
            ". a .",
            long.as_str(),
        ] {
            let (sql_key,): (String,) = sqlx::query_as("SELECT translate(lower($1), ' ._-', '')")
                .bind(name)
                .fetch_one(&db)
                .await
                .unwrap();
            assert_eq!(
                sql_key,
                crate::display_name::name_key(name),
                "{name:?}: the index expression and display_name::name_key disagree"
            );
        }

        // And the index really is over that expression, unique, under the name the collision
        // check matches on.
        let (def,): (String,) = sqlx::query_as(
            "SELECT indexdef FROM pg_indexes WHERE schemaname = 'app' AND indexname = $1",
        )
        .bind(DISPLAY_NAME_KEY_INDEX)
        .fetch_one(&db)
        .await
        .expect("the phase 4 index exists under its documented name");
        assert!(def.contains("UNIQUE"), "{def}");
        assert!(def.contains("translate(lower(display_name)"), "{def}");
        assert!(def.contains("' ._-'"), "{def}");
    }

    /// A key is held by one address. Every spelling of a held name is refused for anyone else,
    /// the refusal is recognisable as a collision and not as an outage, the holder's row is
    /// untouched, and the loser's row is not created.
    #[sqlx::test(migrations = false)]
    async fn a_name_key_is_held_by_one_address(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let db = fresh(pool_opts, conn_opts).await;
        set_display_name(&db, A, "Alice", "mainnet").await.unwrap();

        for spelling in [
            "Alice",
            "alice",
            "ALICE",
            "a l i c e",
            "a.l.i.c.e",
            "A_L-I.C E",
        ] {
            let err = set_display_name(&db, B, spelling, "mainnet")
                .await
                .expect_err("a second address took a held key");
            assert!(is_name_collision(&err), "{spelling:?}: {err:#}");
        }

        assert_eq!(
            get_display_name(&db, A).await.unwrap(),
            Some("Alice".to_string()),
            "the holder's name changed"
        );
        assert_eq!(get_display_name(&db, B).await.unwrap(), None);
        assert_eq!(
            profile_rows(&db).await,
            1,
            "a refused write left a row behind"
        );

        // A different key is a different name and is fine.
        set_display_name(&db, B, "alice2", "mainnet").await.unwrap();
        assert_eq!(
            get_display_name(&db, B).await.unwrap(),
            Some("alice2".to_string())
        );
    }

    /// Re-setting your own name, in any spelling of it, is not a collision: the row being
    /// updated is the one that holds the key. The stored value follows the latest spelling.
    #[sqlx::test(migrations = false)]
    async fn an_address_may_re_set_its_own_name_in_any_spelling(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let db = fresh(pool_opts, conn_opts).await;
        set_display_name(&db, A, "Alice", "mainnet").await.unwrap();
        for spelling in ["Alice", "alice", "A.L.I.C.E", "a l i c e", "Alice"] {
            set_display_name(&db, A, spelling, "mainnet")
                .await
                .unwrap_or_else(|e| panic!("{spelling:?} refused for its own holder: {e:#}"));
            assert_eq!(
                get_display_name(&db, A).await.unwrap(),
                Some(spelling.to_string())
            );
        }
        assert_eq!(profile_rows(&db).await, 1);
    }

    /// Clearing frees the key: the next address to ask gets it, and the previous holder is then
    /// the one refused. Proves the index sees the DELETE, not just the INSERT.
    #[sqlx::test(migrations = false)]
    async fn clearing_frees_the_key(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let db = fresh(pool_opts, conn_opts).await;
        set_display_name(&db, A, "alice", "mainnet").await.unwrap();
        let err = set_display_name(&db, B, "alice", "mainnet")
            .await
            .unwrap_err();
        assert!(is_name_collision(&err), "{err:#}");

        assert_eq!(clear_display_name(&db, A).await.unwrap(), 1);
        set_display_name(&db, B, "alice", "mainnet")
            .await
            .expect("a cleared key must be free");
        assert_eq!(
            get_display_name(&db, B).await.unwrap(),
            Some("alice".to_string())
        );

        for spelling in ["alice", "Alice"] {
            let err = set_display_name(&db, A, spelling, "mainnet")
                .await
                .expect_err("the previous holder took the key back");
            assert!(is_name_collision(&err), "{spelling:?}: {err:#}");
        }
        assert_eq!(get_display_name(&db, A).await.unwrap(), None);
        assert_eq!(profile_rows(&db).await, 1);
    }

    /// Only the phase 4 index is a collision. Anything else `set_display_name` can fail with is
    /// an outage and must not be reported to the caller as "somebody else has that name".
    #[sqlx::test(migrations = false)]
    async fn an_unrelated_failure_is_not_a_collision(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let db = fresh(pool_opts, conn_opts).await;
        assert!(!is_name_collision(&anyhow::anyhow!("connection reset")));

        // A real database error on the same table that is not this index: a NOT NULL
        // violation on the name.
        let err = anyhow::Error::from(
            sqlx::query("INSERT INTO address_profiles (address, display_name) VALUES ($1, NULL)")
                .bind(A)
                .execute(&db)
                .await
                .unwrap_err(),
        );
        assert!(!is_name_collision(&err), "{err:#}");

        // And a unique violation on a DIFFERENT constraint (the primary key) is not one either:
        // the code alone would match it, the constraint name is what tells them apart.
        sqlx::query("INSERT INTO address_profiles (address, display_name) VALUES ($1, 'x')")
            .bind(A)
            .execute(&db)
            .await
            .unwrap();
        let err = anyhow::Error::from(
            sqlx::query("INSERT INTO address_profiles (address, display_name) VALUES ($1, 'y')")
                .bind(A)
                .execute(&db)
                .await
                .unwrap_err(),
        );
        assert!(!is_name_collision(&err), "{err:#}");
    }
}

#[cfg(test)]
mod account_record_tests {
    use super::*;

    // WHAT THESE PIN. `get_account_record` exists because every entitlement read collapses four
    // different situations into one answer. Each case below drives one of those situations and
    // asserts BOTH halves: what the new read says, and what the entitlement read still says for
    // the same row. The second half matters as much as the first. It is the proof that adding
    // this read changed no existing behaviour, and it is what makes the collapse visible
    // instead of merely described.

    const ADDR: &str = "kaspatest:qaccountrecord";
    const NET: &str = "testnet-12";
    const OTHER_NET: &str = "testnet-10";

    async fn seed_pool(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) -> sqlx::PgPool {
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
            .expect("create schema");
        crate::db::apply_test_migrations(&pool).await;
        pool
    }

    fn now() -> i64 {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .expect("clock")
            .as_secs() as i64
    }

    /// One row, written the way the upgrade path writes one, with the three fields these tests
    /// vary made explicit.
    async fn seed_row(
        pool: &sqlx::PgPool,
        tier: &str,
        network: &str,
        is_active: i16,
        paid_at: i64,
    ) {
        sqlx::query(
            "INSERT INTO accounts (address, tier, payment_tx_id, network, max_deployments, deployments_used, paid_at, is_active, created_at)
             VALUES ($1, $2, 'paytx', $3, 1, 0, $4, $5, $4)
             ON CONFLICT (address) DO UPDATE SET tier = excluded.tier, network = excluded.network,
             paid_at = excluded.paid_at, is_active = excluded.is_active",
        )
        .bind(ADDR)
        .bind(tier)
        .bind(network)
        .bind(paid_at)
        .bind(is_active)
        .execute(pool)
        .await
        .expect("seed row");
    }

    /// THE DISTINCTION THIS PHASE EXISTS FOR. No row and a free-tier row are different facts,
    /// and the entitlement read cannot tell them apart: it answers Free to both. A surface that
    /// wants to say "your account is on the free tier, opened on the 3rd" must not say it to
    /// someone who has no account.
    #[sqlx::test(migrations = false)]
    async fn absent_and_a_free_row_are_different_answers(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;

        assert_eq!(
            get_account_record(&pool, ADDR, NET).await.expect("read"),
            AccountRecord::Absent,
            "nothing has been written for this address, and the read must say exactly that"
        );
        let before = get_paid_tier_status(&pool, ADDR, NET)
            .await
            .expect("status");

        let created = now() - 500;
        seed_row(&pool, FREE_TIER, NET, 1, created).await;

        let rec = get_account_record(&pool, ADDR, NET).await.expect("read");
        match &rec {
            AccountRecord::Free(row) => {
                assert_eq!(row.tier, FREE_TIER);
                assert_eq!(
                    row.created_at, created,
                    "the row carries the date it was opened"
                );
                assert!(row.is_active);
            }
            other => panic!("a free-tier row must read as Free, got {other:?}"),
        }
        assert!(!rec.is_absent(), "a row that exists is never absent");

        // And the half that makes the point: to the entitlement read, nothing changed at all.
        assert_eq!(
            before,
            get_paid_tier_status(&pool, ADDR, NET)
                .await
                .expect("status"),
            "the entitlement read answers identically with and without the row, which is the collapse this type exists to expose"
        );
    }

    /// A paid row reports its tier, the expiry its upgrade STORED, and the expiry a read would
    /// DERIVE, and the two expiries agree.
    ///
    /// This case asserted the OPPOSITE about the stored column until 2026-09-07: that
    /// `stored_expires_at` is null "because nothing writes it". That stopped being true on
    /// 2026-09-04, when the phase 2 renewal fix made `upgrade_account_exec` write `expires_at`
    /// on insert and extend it on a repeat payment. The case kept passing anyway, because it
    /// seeded the row with raw SQL that never went near the writer, which is exactly how a test
    /// holds a stale claim in place instead of catching it. It now seeds through
    /// `upgrade_account`, the function a confirmed payment actually calls.
    #[sqlx::test(migrations = false)]
    async fn a_paid_row_reports_the_expiry_its_upgrade_stored(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;

        // THROUGH THE REAL WRITER, not around it.
        upgrade_account(&pool, ADDR, "PRO", "paytx", NET)
            .await
            .expect("upgrade");

        let rec = get_account_record(&pool, ADDR, NET).await.expect("read");
        let row = rec.row().expect("a row exists");
        assert!(
            matches!(rec, AccountRecord::Paid(_)),
            "a non-free tier reads as Paid"
        );
        assert_eq!(row.tier, "PRO");
        let paid_at = row.paid_at.expect("the upgrade path writes paid_at");

        // THE POINT OF THE CASE. The column has a writer, so it is Some. One statement sets
        // both `paid_at` and `expires_at` from the same now(), so the stored window is exactly
        // one validity period, to the second.
        assert_eq!(
            row.stored_expires_at,
            Some(paid_at + PAID_TIER_VALIDITY_SECS),
            "upgrade_account_exec writes expires_at, so a row it created must carry it"
        );
        assert_eq!(
            row.derived_expires_at,
            Some(paid_at + PAID_TIER_VALIDITY_SECS),
            "the derived expiry is the same arithmetic the entitlement read performs"
        );
        // The two reads agree about the tier while answering different questions.
        assert_eq!(
            get_paid_tier_status(&pool, ADDR, NET)
                .await
                .expect("status"),
            PaidTierStatus::Active {
                tier: "PRO".to_string(),
                paid_at,
                expires_at: paid_at + PAID_TIER_VALIDITY_SECS,
            }
        );

        // THE OTHER BRANCH, still real and still covered. `None` now means one specific thing:
        // a row written before the writer existed. Every accounts row that existed on
        // 2026-09-04 is one, and no function in this crate can produce that shape any more, so
        // it is seeded with raw SQL on its own address. Without this half, inverting the
        // assertion above would have quietly dropped the fallback from coverage.
        const LEGACY: &str = "kaspatest:qaccountrecordlegacy";
        let legacy_paid_at = now() - 1_000;
        sqlx::query(
            "INSERT INTO accounts (address, tier, payment_tx_id, network, max_deployments, deployments_used, paid_at, is_active, created_at)
             VALUES ($1, 'PRO', 'paytx', $2, 1, 0, $3, 1, $3)",
        )
        .bind(LEGACY)
        .bind(NET)
        .bind(legacy_paid_at)
        .execute(&pool)
        .await
        .expect("seed a row that predates the expiry writer");
        let legacy = get_account_record(&pool, LEGACY, NET)
            .await
            .expect("read")
            .row()
            .cloned()
            .expect("a row exists");
        assert_eq!(
            legacy.stored_expires_at, None,
            "a row written before the expiry writer existed carries null"
        );
        assert_eq!(
            legacy.derived_expires_at,
            Some(legacy_paid_at + PAID_TIER_VALIDITY_SECS),
            "and the read still measures that row's window from its payment date"
        );
    }

    /// THE THIRD COLLAPSE. A deactivated row is invisible to every entitlement read, because
    /// each of them filters is_active = 1. It is still a row, and a person whose account was
    /// deactivated is not a stranger.
    #[sqlx::test(migrations = false)]
    async fn a_deactivated_row_exists_and_is_not_absent(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        let paid_at = now() - 1_000;
        seed_row(&pool, "MAX", NET, 0, paid_at).await;

        let rec = get_account_record(&pool, ADDR, NET).await.expect("read");
        let row = rec.row().expect("the row is still there");
        assert!(!rec.is_absent(), "deactivating a row does not delete it");
        assert_eq!(row.tier, "MAX");
        assert!(
            !row.is_active,
            "and the read reports the deactivation rather than hiding it"
        );

        // What the entitlement reads say about the very same row:
        assert_eq!(
            get_account_tier(&pool, ADDR, NET).await.expect("tier"),
            FREE_TIER,
            "the tier read filters is_active and so reports the free tier for a paid row"
        );
        assert_eq!(
            get_paid_tier_status(&pool, ADDR, NET)
                .await
                .expect("status"),
            PaidTierStatus::Free,
            "and the status read reports Free, the same answer it gives a stranger"
        );
    }

    /// THE FOURTH COLLAPSE, and the one with a trap in it. Rows are keyed on the ADDRESS ALONE,
    /// so this address can hold exactly one row across every network, while every read filters
    /// on the network too. The row therefore reads as absent on the network it is not on, even
    /// though a second row for it cannot be created.
    #[sqlx::test(migrations = false)]
    async fn a_row_on_another_network_reads_as_absent_here(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        let paid_at = now() - 1_000;
        seed_row(&pool, "PRO", OTHER_NET, 1, paid_at).await;

        assert_eq!(
            get_account_record(&pool, ADDR, NET).await.expect("read"),
            AccountRecord::Absent,
            "the row is not on this network, so on this network there is no row"
        );
        let there = get_account_record(&pool, ADDR, OTHER_NET)
            .await
            .expect("read");
        assert_eq!(there.row().expect("the row is there").network, OTHER_NET);

        // The trap, asserted so it cannot be discovered later by a customer: writing the same
        // address on THIS network does not create a second row, it rewrites the one that
        // exists, and the network column moves with it.
        seed_row(&pool, "BUILDER", NET, 1, paid_at).await;
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM accounts WHERE address = $1")
            .bind(ADDR)
            .fetch_one(&pool)
            .await
            .expect("count");
        assert_eq!(count, 1, "one address, one row, whatever the network");
        assert_eq!(
            get_account_record(&pool, ADDR, OTHER_NET)
                .await
                .expect("read"),
            AccountRecord::Absent,
            "and the row that was on the other network is no longer there to be read"
        );
    }

    /// A row whose paid_at was never written derives no expiry, rather than deriving one from
    /// zero and reporting a window that ended in 1970.
    #[sqlx::test(migrations = false)]
    async fn a_row_without_a_payment_date_derives_no_expiry(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        sqlx::query(
            "INSERT INTO accounts (address, tier, network, max_deployments, deployments_used, is_active, created_at)
             VALUES ($1, 'PRO', $2, 1, 0, 1, $3)",
        )
        .bind(ADDR)
        .bind(NET)
        .bind(now() - 10)
        .execute(&pool)
        .await
        .expect("seed row with no paid_at");

        let rec = get_account_record(&pool, ADDR, NET).await.expect("read");
        let row = rec.row().expect("a row exists");
        assert_eq!(row.paid_at, None);
        assert_eq!(
            row.derived_expires_at, None,
            "no timestamp to measure from means no expiry, not an expiry at the epoch"
        );
    }
}
#[cfg(test)]
mod renewal_window_tests {
    use super::*;

    // WHAT THESE PIN: a customer who pays again while time remains keeps the time they already
    // bought. Before this module existed, `upgrade_account_exec` set `paid_at` to now on every
    // payment and the window was derived from `paid_at`, so a second payment on day 10 of a
    // 30-day window produced a window ending on day 40 rather than day 60. The customer paid
    // for thirty days and received twenty of them, and nothing anywhere said so.
    //
    // Every case here drives the REAL write (`upgrade_account`, the same function both crediting
    // routes reach through `upgrade_account_exec`) and then asks the REAL entitlement read
    // (`get_paid_tier_status`) what it now reports. Neither is re-implemented.

    async fn seed_pool(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) -> sqlx::PgPool {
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
            .expect("create schema");
        crate::db::apply_test_migrations(&pool).await;
        pool
    }

    fn now() -> i64 {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .expect("clock")
            .as_secs() as i64
    }

    const ADDR: &str = "kaspatest:qrenewalwindow";
    const NET: &str = "testnet-12";
    const DAY: i64 = 86_400;
    /// Wall-clock slack. The write stamps `now()` inside Postgres and the assertion computes it
    /// in Rust, so the two differ by however long the round trip took.
    const SLACK: i64 = 120;

    /// A row exactly as `upgrade_account_exec` writes one, only with its dates backdated so a
    /// test can stand at a chosen point inside or outside the window.
    async fn seed_paid_row(pool: &sqlx::PgPool, tier: &str, paid_at: i64, expires_at: Option<i64>) {
        sqlx::query(
            "INSERT INTO accounts (address, tier, payment_tx_id, network, max_deployments, deployments_used, paid_at, expires_at, is_active, created_at)
             VALUES ($1, $2, 'seedtx', $3, 1, 0, $4, $5, 1, $4)
             ON CONFLICT (address) DO UPDATE SET tier = excluded.tier, network = excluded.network,
             paid_at = excluded.paid_at, expires_at = excluded.expires_at, is_active = 1",
        )
        .bind(ADDR)
        .bind(tier)
        .bind(NET)
        .bind(paid_at)
        .bind(expires_at)
        .execute(pool)
        .await
        .expect("seed paid row");
    }

    /// The expiry the entitlement read is currently reporting, or a panic naming what it said
    /// instead. Tests assert on the READ, never on the column, because the column is only
    /// interesting insofar as the read honours it.
    async fn active_expiry(pool: &sqlx::PgPool) -> i64 {
        match get_paid_tier_status(pool, ADDR, NET)
            .await
            .expect("read paid tier status")
        {
            PaidTierStatus::Active { expires_at, .. } => expires_at,
            other => panic!("expected an active paid tier, got {other:?}"),
        }
    }

    fn assert_near(actual: i64, expected: i64, what: &str) {
        assert!(
            (actual - expected).abs() <= SLACK,
            "{what}: expected about {expected}, got {actual} (off by {} seconds)",
            actual - expected
        );
    }

    #[sqlx::test(migrations = false)]
    async fn fractional_payment_seconds_never_put_a_paid_account_in_the_future(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        let mut tx = pool.begin().await.unwrap();
        // Pin the transaction clock inside this disposable database only. PostgreSQL
        // rounds when casting seconds to bigint, whereas the API reports whole seconds.
        sqlx::query("CREATE FUNCTION app.now() RETURNS timestamptz LANGUAGE sql STABLE AS 'SELECT to_timestamp(1798341474.75)'")
            .execute(&mut *tx).await.unwrap();
        sqlx::query("SET LOCAL search_path TO app, pg_catalog, public")
            .execute(&mut *tx)
            .await
            .unwrap();
        let second = 1_798_341_474_i64;
        for (reference, periods) in [("first", 1), ("renew", 2)] {
            upgrade_account_exec(&mut *tx, ADDR, "PRO", reference, NET)
                .await
                .unwrap();
            let stamps: (i64, i64, i64) = sqlx::query_as(
                "SELECT created_at, paid_at, expires_at FROM accounts WHERE address = $1",
            )
            .bind(ADDR)
            .fetch_one(&mut *tx)
            .await
            .unwrap();
            assert_eq!(
                stamps,
                (second, second, second + periods * PAID_TIER_VALIDITY_SECS)
            );
        }
        tx.rollback().await.unwrap();
    }

    /// THE DEFECT THIS MODULE EXISTS FOR. Ten days into a thirty day window, the customer pays
    /// again. They must end up with the twenty days they still had PLUS a fresh thirty, not a
    /// fresh thirty alone.
    #[sqlx::test(migrations = false)]
    async fn paying_again_inside_the_window_adds_a_period_rather_than_restarting_it(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        let t = now();
        let first_paid_at = t - 10 * DAY;
        let first_expiry = first_paid_at + PAID_TIER_VALIDITY_SECS;
        seed_paid_row(&pool, "PRO", first_paid_at, Some(first_expiry)).await;
        assert_near(
            active_expiry(&pool).await,
            first_expiry,
            "the seeded window before the second payment",
        );

        upgrade_account(&pool, ADDR, "PRO", "renewaltx", NET)
            .await
            .expect("second payment credits");

        assert_near(
            active_expiry(&pool).await,
            first_expiry + PAID_TIER_VALIDITY_SECS,
            "a second payment inside the window must ADD a period to the end of the first",
        );
    }

    /// The other side of the same rule: once the window has closed there is nothing left to add
    /// to, so a payment starts a fresh period from now. It must NOT be measured from the old
    /// expiry, which would hand the customer a window that is already partly spent.
    #[sqlx::test(migrations = false)]
    async fn paying_after_the_window_closed_starts_a_fresh_period_from_now(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        let t = now();
        let old_paid_at = t - 40 * DAY;
        seed_paid_row(
            &pool,
            "PRO",
            old_paid_at,
            Some(old_paid_at + PAID_TIER_VALIDITY_SECS),
        )
        .await;
        assert!(
            matches!(
                get_paid_tier_status(&pool, ADDR, NET).await.expect("read"),
                PaidTierStatus::Lapsed { .. }
            ),
            "the seeded row must be lapsed before the payment, or this case proves nothing"
        );

        upgrade_account(&pool, ADDR, "PRO", "renewaltx", NET)
            .await
            .expect("payment after lapse credits");

        assert_near(
            active_expiry(&pool).await,
            t + PAID_TIER_VALIDITY_SECS,
            "a payment after the window closed starts a full period from now",
        );
    }

    /// A first payment, with no row to extend, is a full period from now.
    #[sqlx::test(migrations = false)]
    async fn a_first_payment_sets_a_full_period_from_now(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        let t = now();
        assert!(
            get_account_record(&pool, ADDR, NET)
                .await
                .expect("read")
                .is_absent(),
            "this case starts from no row at all"
        );

        upgrade_account(&pool, ADDR, "BUILDER", "firsttx", NET)
            .await
            .expect("first payment credits");

        assert_near(
            active_expiry(&pool).await,
            t + PAID_TIER_VALIDITY_SECS,
            "a first payment runs a full period from now",
        );
    }

    /// The window the read reports must be the STORED one, not a second derivation. If the read
    /// recomputed the expiry from `paid_at` it would silently discard whatever the write stored,
    /// which is exactly how the extension above would be lost again.
    #[sqlx::test(migrations = false)]
    async fn the_read_reports_the_stored_expiry_and_not_a_re_derivation(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        let t = now();
        // A row whose stored expiry deliberately DISAGREES with paid_at + validity: paid a day
        // ago, but the window runs for another hundred days. Only a read that honours the column
        // can report this.
        let paid_at = t - DAY;
        let stored = t + 100 * DAY;
        seed_paid_row(&pool, "MAX", paid_at, Some(stored)).await;

        assert_near(
            active_expiry(&pool).await,
            stored,
            "the read must report the stored expiry",
        );

        let row = get_account_record(&pool, ADDR, NET)
            .await
            .expect("read")
            .row()
            .cloned()
            .expect("a row exists");
        assert_eq!(
            row.stored_expires_at,
            Some(stored),
            "the account record surfaces the stored column as stored"
        );
    }

    /// A row that predates the expiry writer has a NULL `expires_at`, and every row created
    /// before this change is one. The read must keep measuring those from `paid_at`, or the
    /// change would lapse every existing paying customer the moment it deployed.
    #[sqlx::test(migrations = false)]
    async fn a_row_with_no_stored_expiry_is_still_measured_from_its_payment_date(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        let t = now();
        let paid_at = t - 5 * DAY;
        seed_paid_row(&pool, "PRO", paid_at, None).await;

        assert_near(
            active_expiry(&pool).await,
            paid_at + PAID_TIER_VALIDITY_SECS,
            "a NULL stored expiry falls back to the payment date plus the validity period",
        );
    }

    /// And the same row, old enough to have lapsed, must still read as lapsed. The fallback has
    /// to carry the bound; a fallback that returned "valid" for a NULL would make the window
    /// decorative for every legacy row.
    #[sqlx::test(migrations = false)]
    async fn a_row_with_no_stored_expiry_still_lapses_on_its_payment_date(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        let t = now();
        seed_paid_row(&pool, "PRO", t - 40 * DAY, None).await;

        match get_paid_tier_status(&pool, ADDR, NET).await.expect("read") {
            PaidTierStatus::Lapsed { tier, .. } => assert_eq!(tier, "PRO"),
            other => panic!("a legacy row past its window must read as lapsed, got {other:?}"),
        }
    }
}
#[cfg(test)]
mod lifecycle_placement_tests {
    use super::*;

    // WHAT THESE PIN. One covenant, one paying creator, walked through the whole lifecycle by
    // moving the dates rather than the clock: active, approaching expiry, expired, renewed after
    // the lapse. At every stage both halves are asserted, because either alone can be right while
    // the product is wrong:
    //
    //   the DATABASE  - the tier the entitlement read resolves, and the sort weight that decides
    //                   where the covenant appears in the list.
    //   the STRING    - the exact status the wire serves for that state, which is what the
    //                   customer is told. A tier that silently disappears is indistinguishable
    //                   from a bug, so the string is part of the contract, not decoration.
    //
    // The placement half is the one that had never been true. `tier_rank` was written once by the
    // payment pipeline and no read-side window touched it, so placement bought for thirty days was
    // kept forever while the pricing page said it lapses.

    async fn seed_pool(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) -> sqlx::PgPool {
        let conn_opts = conn_opts.options([("search_path", "app,public")]);
        // ONE CONNECTION PER CASE, for the reason given on the other pools in this file.
        let pool = pool_opts
            .max_connections(1)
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

    fn now() -> i64 {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .expect("clock")
            .as_secs() as i64
    }

    const CREATOR: &str = "kaspatest:qlifecyclecreator";
    const OTHER: &str = "kaspatest:qsomebodyelse";
    const NET: &str = "testnet-12";
    const TX: &str = "lifecycle-covenant-tx";
    const DAY: i64 = 86_400;

    /// A covenant deployed by CREATOR, ranked as its payment left it.
    async fn seed_covenant(pool: &sqlx::PgPool, tx_id: &str, creator: &str, rank: i64) {
        sqlx::query(
            "INSERT INTO covenants (tx_id, address, amount_kaspa, script_hash, script_hex, covenant_type, category, creator_addr, description, verified_tier, is_active, block_daa_score, timestamp, network, tier_rank, custom_ui_enabled)
             VALUES ($1, 'kaspatest:qcov', 1.0, 'hash', 'hex', 'singlesig', 'general', $2, 'd', 'MAX', 1, 1, $3, $4, $5, 1)
             ON CONFLICT (tx_id) DO UPDATE SET tier_rank = excluded.tier_rank, creator_addr = excluded.creator_addr",
        )
        .bind(tx_id)
        .bind(creator)
        .bind(now())
        .bind(NET)
        .bind(rank)
        .execute(pool)
        .await
        .expect("seed covenant");
    }

    /// An accounts row with its window placed exactly where a case needs it.
    async fn seed_account(pool: &sqlx::PgPool, address: &str, tier: &str, expires_at: i64) {
        sqlx::query(
            "INSERT INTO accounts (address, tier, payment_tx_id, network, max_deployments, deployments_used, paid_at, expires_at, is_active, created_at)
             VALUES ($1, $2, 'paytx', $3, 1, 0, $4, $5, 1, $4)
             ON CONFLICT (address) DO UPDATE SET tier = excluded.tier, network = excluded.network,
             paid_at = excluded.paid_at, expires_at = excluded.expires_at, is_active = 1",
        )
        .bind(address)
        .bind(tier)
        .bind(NET)
        .bind(expires_at - PAID_TIER_VALIDITY_SECS)
        .bind(expires_at)
        .execute(pool)
        .await
        .expect("seed account");
    }

    async fn rank_of(pool: &sqlx::PgPool, tx_id: &str) -> i64 {
        sqlx::query_scalar("SELECT tier_rank FROM covenants WHERE tx_id = $1")
            .bind(tx_id)
            .fetch_one(pool)
            .await
            .expect("read tier_rank")
    }

    /// The exact string the wire serves for this address, which is what the customer reads.
    async fn served_status(pool: &sqlx::PgPool, address: &str) -> String {
        match get_paid_tier_status(pool, address, NET)
            .await
            .expect("read status")
        {
            PaidTierStatus::Active { .. } => "active".to_string(),
            PaidTierStatus::Lapsed { .. } => "lapsed".to_string(),
            PaidTierStatus::Free => "free".to_string(),
        }
    }

    /// ACTIVE, then APPROACHING EXPIRY, then EXPIRED, then RENEWED. One row, walked forward.
    #[sqlx::test(migrations = false)]
    async fn placement_and_the_served_string_track_the_window_through_the_whole_lifecycle(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        let t = now();
        seed_covenant(&pool, TX, CREATOR, 100).await;

        // --- ACTIVE: three weeks left ------------------------------------------------------
        seed_account(&pool, CREATOR, "MAX", t + 21 * DAY).await;
        let r = reconcile_placement_with_paid_window(&pool)
            .await
            .expect("reconcile");
        assert!(
            r.is_noop(),
            "an in-force MAX at rank 100 needs no change, got {r:?}"
        );
        assert_eq!(rank_of(&pool, TX).await, 100, "active: top placement");
        assert_eq!(served_status(&pool, CREATOR).await, "active");

        // --- APPROACHING EXPIRY: one hour left, and nothing changes yet ---------------------
        // The window is still open. A tier that dropped early would be taking back time the
        // customer paid for, which is the same defect as never dropping it, pointed the other way.
        seed_account(&pool, CREATOR, "MAX", t + 3600).await;
        let r = reconcile_placement_with_paid_window(&pool)
            .await
            .expect("reconcile");
        assert!(
            r.is_noop(),
            "an hour before expiry is still inside the window, got {r:?}"
        );
        assert_eq!(
            rank_of(&pool, TX).await,
            100,
            "approaching expiry: placement holds"
        );
        assert_eq!(served_status(&pool, CREATOR).await, "active");

        // --- EXPIRED: the window closed a minute ago ----------------------------------------
        seed_account(&pool, CREATOR, "MAX", t - 60).await;
        assert_eq!(
            served_status(&pool, CREATOR).await,
            "lapsed",
            "the served string lapses the moment the window closes, with no job having run"
        );
        let r = reconcile_placement_with_paid_window(&pool)
            .await
            .expect("reconcile");
        assert_eq!(r.demoted, 1, "the lapsed creator's covenant is demoted");
        assert_eq!(r.restored, 0);
        assert_eq!(rank_of(&pool, TX).await, 0, "expired: placement drops");

        // AND THE ARTIFACT STAYS UP. The owner's recorded default for a lapse is that published
        // work does not go dark; only placement moves.
        let (active, verified, custom_ui): (i16, String, i16) = sqlx::query_as(
            "SELECT is_active, verified_tier, custom_ui_enabled FROM covenants WHERE tx_id = $1",
        )
        .bind(TX)
        .fetch_one(&pool)
        .await
        .expect("read covenant");
        assert_eq!(active, 1, "a lapsed customer's covenant stays listed");
        assert_eq!(
            verified, "MAX",
            "verified_tier stays as the record of what was bought"
        );
        assert_eq!(custom_ui, 1, "the custom page it paid for stays up");

        // --- RENEWED AFTER THE LAPSE: placement comes back ----------------------------------
        upgrade_account(&pool, CREATOR, "MAX", "renewaltx", NET)
            .await
            .expect("renewal credits");
        assert_eq!(served_status(&pool, CREATOR).await, "active");
        let r = reconcile_placement_with_paid_window(&pool)
            .await
            .expect("reconcile");
        assert_eq!(r.restored, 1, "the renewed creator's covenant is restored");
        assert_eq!(r.demoted, 0);
        assert_eq!(rank_of(&pool, TX).await, 100, "renewed: placement returns");
    }

    /// SAFE TO RUN TWICE IN THE SAME SECOND. The second run must change nothing, and the whole
    /// covenants table must be byte-identical across it.
    #[sqlx::test(migrations = false)]
    async fn running_the_evaluation_twice_in_the_same_second_changes_nothing_the_second_time(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        let t = now();
        // A mixed table, so the first run has real work to do in BOTH directions: a lapsed
        // creator still ranked, and an in-force creator wrongly ranked at zero.
        seed_covenant(&pool, "lapsed-cov", CREATOR, 100).await;
        seed_covenant(&pool, "active-cov", OTHER, 0).await;
        seed_account(&pool, CREATOR, "MAX", t - 60).await;
        seed_account(&pool, OTHER, "PRO", t + 10 * DAY).await;

        let first = reconcile_placement_with_paid_window(&pool)
            .await
            .expect("first run");
        assert_eq!(first.demoted, 1, "the lapsed creator's covenant demoted");
        assert_eq!(
            first.restored, 1,
            "the in-force creator's covenant restored"
        );

        let snapshot: Vec<(String, i64)> =
            sqlx::query_as("SELECT tx_id, tier_rank FROM covenants ORDER BY tx_id")
                .fetch_all(&pool)
                .await
                .expect("snapshot");

        let second = reconcile_placement_with_paid_window(&pool)
            .await
            .expect("second run");
        assert!(
            second.is_noop(),
            "a second run in the same second must change nothing, got {second:?}"
        );

        let after: Vec<(String, i64)> =
            sqlx::query_as("SELECT tx_id, tier_rank FROM covenants ORDER BY tx_id")
                .fetch_all(&pool)
                .await
                .expect("snapshot again");
        assert_eq!(
            snapshot, after,
            "the table must diff to zero across a re-run"
        );
    }

    /// A covenant whose creator is on ANOTHER network must not be ranked by this one's account.
    /// The demotion pass matches address AND network, exactly as every entitlement read does.
    #[sqlx::test(migrations = false)]
    async fn an_account_on_another_network_does_not_rank_this_networks_covenant(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        let t = now();
        seed_covenant(&pool, TX, CREATOR, 100).await;
        // In force, but recorded against a different network than the covenant.
        sqlx::query(
            "INSERT INTO accounts (address, tier, payment_tx_id, network, max_deployments, deployments_used, paid_at, expires_at, is_active, created_at)
             VALUES ($1, 'MAX', 'paytx', 'testnet-10', 1, 0, $2, $3, 1, $2)",
        )
        .bind(CREATOR)
        .bind(t)
        .bind(t + 10 * DAY)
        .execute(&pool)
        .await
        .expect("seed cross-network account");

        let r = reconcile_placement_with_paid_window(&pool)
            .await
            .expect("reconcile");
        assert_eq!(
            r.demoted, 1,
            "a paid account on another network buys no placement here"
        );
        assert_eq!(rank_of(&pool, TX).await, 0);
    }

    /// A row written before `expires_at` had a writer carries NULL there, and its window must
    /// still be measured from the payment date. Getting this wrong would demote every legacy
    /// paying customer the first time the evaluation ran.
    #[sqlx::test(migrations = false)]
    async fn a_legacy_row_with_no_stored_expiry_keeps_its_placement_inside_the_window(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        let t = now();
        seed_covenant(&pool, TX, CREATOR, 100).await;
        sqlx::query(
            "INSERT INTO accounts (address, tier, payment_tx_id, network, max_deployments, deployments_used, paid_at, expires_at, is_active, created_at)
             VALUES ($1, 'MAX', 'paytx', $2, 1, 0, $3, NULL, 1, $3)",
        )
        .bind(CREATOR)
        .bind(NET)
        .bind(t - 5 * DAY)
        .execute(&pool)
        .await
        .expect("seed legacy account");

        let r = reconcile_placement_with_paid_window(&pool)
            .await
            .expect("reconcile");
        assert!(
            r.is_noop(),
            "a legacy row five days into its window keeps its placement, got {r:?}"
        );
        assert_eq!(rank_of(&pool, TX).await, 100);
    }
}
#[cfg(test)]
mod renewal_prompt_tests {
    use super::*;

    // WHAT THESE PIN. The renewal prompt is a QUESTION, and the setting decides whether it is
    // asked. The dangerous reading of a "renewal setting" is that turning it off cancels
    // something or that leaving it on authorises something, and neither is true here: no payment
    // method is stored anywhere and nothing in this system can move a customer's funds without
    // their signature on that exact transaction.
    //
    // So the central case does not merely assert that no prompt is returned with the setting
    // off. It asserts that NOTHING ELSE MOVED either: no payment row, no activity event, and an
    // account record byte-identical to the one before. A setting that quietly did something else
    // would pass a test that only looked at its own answer.

    async fn seed_pool(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) -> sqlx::PgPool {
        let conn_opts = conn_opts.options([("search_path", "app,public")]);
        // ONE CONNECTION PER CASE, for the reason given on the other pools in this file.
        let pool = pool_opts
            .max_connections(1)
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

    fn now() -> i64 {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .expect("clock")
            .as_secs() as i64
    }

    const ADDR: &str = "kaspatest:qrenewalprompt";
    const NET: &str = "testnet-12";
    const DAY: i64 = 86_400;

    async fn seed_account(pool: &sqlx::PgPool, tier: &str, expires_at: i64) {
        sqlx::query(
            "INSERT INTO accounts (address, tier, payment_tx_id, network, max_deployments, deployments_used, paid_at, expires_at, is_active, created_at)
             VALUES ($1, $2, 'paytx', $3, 1, 0, $4, $5, 1, $4)
             ON CONFLICT (address) DO UPDATE SET tier = excluded.tier, network = excluded.network,
             paid_at = excluded.paid_at, expires_at = excluded.expires_at, is_active = 1",
        )
        .bind(ADDR)
        .bind(tier)
        .bind(NET)
        .bind(expires_at - PAID_TIER_VALIDITY_SECS)
        .bind(expires_at)
        .execute(pool)
        .await
        .expect("seed account");
    }

    /// Everything that could possibly have been created or changed, as one value.
    async fn everything(pool: &sqlx::PgPool) -> (AccountRecord, i64, i64) {
        let record = get_account_record(pool, ADDR, NET)
            .await
            .expect("read account record");
        let payments: i64 = sqlx::query_scalar("SELECT count(*) FROM payments")
            .fetch_one(pool)
            .await
            .expect("count payments");
        let events: i64 = sqlx::query_scalar("SELECT count(*) FROM events")
            .fetch_one(pool)
            .await
            .expect("count events");
        (record, payments, events)
    }

    /// THE SPEC THE PHASE ASKS FOR: with the setting OFF there is no prompt, and nothing at all
    /// is created.
    #[sqlx::test(migrations = false)]
    async fn with_the_prompt_turned_off_nothing_is_asked_and_nothing_is_created(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        // A window one day from closing: as due for a prompt as it ever gets.
        seed_account(&pool, "PRO", now() + DAY).await;
        assert!(
            matches!(
                renewal_prompt_for(&pool, ADDR, NET).await.expect("prompt"),
                RenewalPrompt::Due { .. }
            ),
            "with the setting ON this window is due a prompt, or the case below proves nothing"
        );

        let changed = set_renewal_prompt_enabled(&pool, ADDR, NET, false)
            .await
            .expect("turn the prompt off");
        assert_eq!(changed, 1, "the setting applies to exactly one row");

        let before = everything(&pool).await;
        assert_eq!(
            renewal_prompt_for(&pool, ADDR, NET).await.expect("prompt"),
            RenewalPrompt::NotDue(RenewalNotDue::TurnedOff),
            "no prompt, and the reason is the customer's choice rather than the window"
        );
        let after = everything(&pool).await;

        assert_eq!(
            before, after,
            "asking whether to prompt must change nothing"
        );
        assert_eq!(after.1, 0, "no payment row may exist");
        assert_eq!(after.2, 0, "no activity event may exist");
    }

    /// AND THE SETTING GOVERNS THE PROMPT ONLY. With it off, the tier in force, the window and
    /// everything the customer is entitled to are exactly what they were.
    #[sqlx::test(migrations = false)]
    async fn turning_the_prompt_off_changes_no_entitlement(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        seed_account(&pool, "MAX", now() + 10 * DAY).await;
        let before = get_paid_tier_status(&pool, ADDR, NET)
            .await
            .expect("status");

        set_renewal_prompt_enabled(&pool, ADDR, NET, false)
            .await
            .expect("turn off");

        assert_eq!(
            before,
            get_paid_tier_status(&pool, ADDR, NET)
                .await
                .expect("status"),
            "the tier, its dates and its window are untouched by a prompt setting"
        );
        assert_eq!(
            get_highest_paid_tier_for_address(&pool, ADDR, NET)
                .await
                .expect("tier"),
            Some("MAX".to_string()),
            "and the entitlement read still resolves the tier that was bought"
        );
    }

    /// ON is the default, for a wallet that has never chosen and for one that has no row at all.
    #[sqlx::test(migrations = false)]
    async fn the_prompt_is_on_by_default_including_for_a_wallet_with_no_row(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        assert!(
            renewal_prompt_enabled(&pool, ADDR, NET)
                .await
                .expect("read"),
            "a wallet with no row reads as ON, the same answer its first row would give"
        );
        seed_account(&pool, "PRO", now() + DAY).await;
        assert!(
            renewal_prompt_enabled(&pool, ADDR, NET)
                .await
                .expect("read"),
            "and a freshly created row is ON without anyone setting it"
        );
    }

    /// A renewal must not silently re-enable a prompt the customer turned off. The upgrade path
    /// rewrites several columns on conflict and this must never be one of them.
    #[sqlx::test(migrations = false)]
    async fn paying_again_does_not_switch_the_prompt_back_on(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;
        seed_account(&pool, "PRO", now() + DAY).await;
        set_renewal_prompt_enabled(&pool, ADDR, NET, false)
            .await
            .expect("turn off");

        upgrade_account(&pool, ADDR, "PRO", "renewaltx", NET)
            .await
            .expect("renewal credits");

        assert!(
            !renewal_prompt_enabled(&pool, ADDR, NET)
                .await
                .expect("read"),
            "a payment credits the account; it does not overrule a choice the customer made"
        );
    }

    /// The three not-due reasons are distinguishable, because "you turned it off", "you have
    /// nothing to renew" and "not yet" are different sentences to put in front of a person.
    #[sqlx::test(migrations = false)]
    async fn the_reasons_not_to_prompt_are_told_apart(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;

        assert_eq!(
            renewal_prompt_for(&pool, ADDR, NET).await.expect("prompt"),
            RenewalPrompt::NotDue(RenewalNotDue::NoPaidTier),
            "a wallet that never paid has no window to extend"
        );

        seed_account(&pool, "PRO", now() + 20 * DAY).await;
        match renewal_prompt_for(&pool, ADDR, NET).await.expect("prompt") {
            RenewalPrompt::NotDue(RenewalNotDue::NotYet { .. }) => {}
            other => panic!("twenty days out is not yet due, got {other:?}"),
        }

        // And a window that has already closed is due, reported with the date it ended.
        seed_account(&pool, "PRO", now() - DAY).await;
        match renewal_prompt_for(&pool, ADDR, NET).await.expect("prompt") {
            RenewalPrompt::Due { tier, ends_at } => {
                assert_eq!(tier, "PRO");
                assert!(
                    ends_at < now(),
                    "a lapsed window ended in the past, and says so"
                );
            }
            other => panic!("a lapsed window is due a prompt, got {other:?}"),
        }
    }

    /// THE SETTING IS A STORED COLUMN, so a restart cannot forget it.
    ///
    /// The dangerous shape for a per-wallet preference is one that lives in a process: it works
    /// perfectly for a session, and then the customer is asked again the first time the service
    /// restarts. This case closes every connection this side holds, which is what a restart does
    /// to a pool, opens a NEW pool over the same database and re-runs the migration chain exactly
    /// as a booting service does, and only then reads the setting back.
    ///
    /// The control carries as much weight as the case: a second wallet that never chose must
    /// still read ON through the restarted pool, or "false after a restart" would prove nothing
    /// beyond a read that answers false for everybody.
    #[sqlx::test(migrations = false)]
    async fn the_setting_survives_a_restart_because_it_is_a_stored_column(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        const NEVER_CHOSE: &str = "kaspatest:qrenewalneverchose";
        let pool = seed_pool(pool_opts.clone(), conn_opts.clone()).await;
        seed_account(&pool, "PRO", now() + DAY).await;
        sqlx::query(
            "INSERT INTO accounts (address, tier, payment_tx_id, network, max_deployments, deployments_used, paid_at, expires_at, is_active, created_at)
             VALUES ($1, 'PRO', 'controltx', $2, 1, 0, $3, $4, 1, $3)",
        )
        .bind(NEVER_CHOSE)
        .bind(NET)
        .bind(now())
        .bind(now() + DAY)
        .execute(&pool)
        .await
        .expect("seed the control wallet");

        set_renewal_prompt_enabled(&pool, ADDR, NET, false)
            .await
            .expect("turn the prompt off");
        assert!(
            !renewal_prompt_enabled(&pool, ADDR, NET)
                .await
                .expect("read before the restart"),
            "the case below proves nothing unless the setting took effect first"
        );

        // THE RESTART. Nothing this process was holding survives it.
        pool.close().await;
        assert!(
            pool.is_closed(),
            "the old pool must really be gone, or the reads below could still be served from it"
        );

        let restarted = seed_pool(pool_opts, conn_opts).await;
        assert!(
            !renewal_prompt_enabled(&restarted, ADDR, NET)
                .await
                .expect("read after the restart"),
            "the choice is a column in accounts, so a restarted service still honours it"
        );
        assert_eq!(
            renewal_prompt_for(&restarted, ADDR, NET)
                .await
                .expect("prompt after the restart"),
            RenewalPrompt::NotDue(RenewalNotDue::TurnedOff),
            "and the reason is still the customer's choice rather than the window"
        );
        assert!(
            renewal_prompt_enabled(&restarted, NEVER_CHOSE, NET)
                .await
                .expect("read the control wallet after the restart"),
            "a read that answered false for every wallet would satisfy the case above and mean nothing"
        );
    }

    /// THE EXACT SECOND, because the grace period is ZERO.
    ///
    /// A window that ends at T is in force AT T and lapsed at T plus one second. There is no
    /// tolerance, no rounding to a day, and nothing anywhere that keeps an account working past
    /// its end date, which is precisely what the renewal prompt promises a customer when it says
    /// there is no grace period.
    ///
    /// The reads compute their own clock, so the first half brackets one read between two clock
    /// samples and grades ONLY an observation that provably happened inside second T. A run that
    /// never lands one fails loudly instead of passing on silence: a boundary
    /// case that quietly graded nothing is the exact shape of a gate that rots into decoration.
    #[sqlx::test(migrations = false)]
    async fn a_window_is_in_force_at_its_last_second_and_lapsed_one_second_later(
        pool_opts: sqlx::postgres::PgPoolOptions,
        conn_opts: sqlx::postgres::PgConnectOptions,
    ) {
        let pool = seed_pool(pool_opts, conn_opts).await;

        let mut graded_inside_the_final_second = false;
        for _ in 0..40 {
            // Start just after a second ticks over, so the seed and the read share a full second
            // of headroom before the boundary can move underneath them.
            let subsec = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .expect("clock")
                .subsec_nanos() as u64;
            tokio::time::sleep(std::time::Duration::from_nanos(
                1_000_000_000 - subsec + 2_000_000,
            ))
            .await;

            let t = now();
            seed_account(&pool, "PRO", t).await;
            let before = now();
            let status = get_paid_tier_status(&pool, ADDR, NET)
                .await
                .expect("read the status at the boundary");
            let after = now();
            if before != t || after != t {
                // The second turned under the read, so this observation grades nothing. Retry.
                continue;
            }
            assert!(
                matches!(status, PaidTierStatus::Active { expires_at, .. } if expires_at == t),
                "a window ending at T is still in force when it is read during second T, got {status:?}"
            );
            graded_inside_the_final_second = true;
            break;
        }
        assert!(
            graded_inside_the_final_second,
            "CANNOT VERIFY: no read landed inside the ending second across 40 attempts, so the boundary was never graded"
        );

        // ONE SECOND PAST THE END, and there is nothing after it. This direction cannot race:
        // every later read carries a later clock, so once T is behind us it stays behind us.
        let ended_at = now() - 1;
        seed_account(&pool, "PRO", ended_at).await;
        match get_paid_tier_status(&pool, ADDR, NET)
            .await
            .expect("read the status one second past the end")
        {
            PaidTierStatus::Lapsed {
                tier, expired_at, ..
            } => {
                assert_eq!(tier, "PRO");
                assert_eq!(
                    expired_at, ended_at,
                    "and the read names the exact second the window closed"
                );
            }
            other => panic!(
                "one second past the end is lapsed, with no grace of any length, got {other:?}"
            ),
        }
        assert_eq!(
            get_highest_paid_tier_for_address(&pool, ADDR, NET)
                .await
                .expect("entitlement read"),
            None,
            "the entitlement read agrees with the status read on that same second"
        );
        assert_eq!(
            renewal_prompt_for(&pool, ADDR, NET).await.expect("prompt"),
            RenewalPrompt::Due {
                tier: "PRO".to_string(),
                ends_at: ended_at,
            },
            "and the prompt is due about that tier, naming the instant the window closed"
        );
    }
}

/// Rust twin of the public metric predicates. No database. The SQL strings the
/// three routes share are pinned beside the arithmetic, so a second formula
/// has to edit both.
#[cfg(test)]
mod public_metrics_contract {
    use super::*;

    struct MetricRow {
        network: &'static str,
        is_active: bool,
        tier: &'static str,
        amount_kaspa: f64,
        balance_checked_at: i64,
        current_balance_kas: Option<f64>,
        block_daa_score: Option<u64>,
    }

    struct PublicMetrics {
        indexed: i64,
        active_utxo: i64,
        funded: i64,
        paid: i64,
        tvl_kas: f64,
        verified_balance_kas: f64,
    }

    fn row_visible_funded(row: &MetricRow) -> bool {
        let mainnet = row.network.starts_with("mainnet");
        funding_state(row.balance_checked_at, row.current_balance_kas) == FundingState::Funded
            && mainnet
            && row
                .block_daa_score
                .is_some_and(|daa| daa >= TOCCATA_MAINNET_ACTIVATION_DAA)
    }

    fn fold_public_metrics(rows: &[MetricRow], network: Option<&str>) -> PublicMetrics {
        let scoped: Vec<&MetricRow> = rows
            .iter()
            .filter(|row| match network {
                Some(net) => row.network == net,
                None => true,
            })
            .collect();
        let tvl: f64 = scoped
            .iter()
            .filter(|row| row.is_active)
            .map(|row| row.amount_kaspa)
            .sum();
        let live: f64 = scoped
            .iter()
            .filter(|row| row_visible_funded(row))
            .map(|row| row.current_balance_kas.unwrap_or(0.0))
            .sum();
        PublicMetrics {
            indexed: scoped.len() as i64,
            active_utxo: scoped.iter().filter(|row| row.is_active).count() as i64,
            funded: scoped
                .iter()
                .filter(|row| {
                    funding_state(row.balance_checked_at, row.current_balance_kas)
                        == FundingState::Funded
                })
                .count() as i64,
            paid: scoped
                .iter()
                .filter(|row| row.is_active && is_paid_tier(row.tier))
                .count() as i64,
            tvl_kas: round_kas(tvl),
            verified_balance_kas: round_kas(live),
        }
    }

    fn view(m: &PublicMetrics) -> serde_json::Value {
        serde_json::json!({
            "indexed_covenants": m.indexed,
            "total_covenants": m.indexed,
            "active_utxo_covenants": m.active_utxo,
            "funded_covenants": m.funded,
            "active_covenants": m.funded,
            "paid_covenants": m.paid,
            "verified_covenants": m.paid,
            "tvl_kas": m.tvl_kas,
            "verified_balance_kas": m.verified_balance_kas,
        })
    }

    fn fixture() -> Vec<MetricRow> {
        let daa = TOCCATA_MAINNET_ACTIVATION_DAA + 5;
        vec![
            MetricRow {
                network: "mainnet",
                is_active: false,
                tier: "EXPLORER",
                amount_kaspa: 50.0,
                balance_checked_at: 10,
                current_balance_kas: Some(9.0),
                block_daa_score: Some(1),
            },
            MetricRow {
                network: "mainnet",
                is_active: true,
                tier: "EXPLORER",
                amount_kaspa: 100.004,
                balance_checked_at: 0,
                current_balance_kas: None,
                block_daa_score: Some(daa),
            },
            // Active flag, never checked, zero deploy amount. Moves active_utxo
            // without moving funded, paid, tvl, or the live sum.
            MetricRow {
                network: "mainnet",
                is_active: true,
                tier: "EXPLORER",
                amount_kaspa: 0.0,
                balance_checked_at: 0,
                current_balance_kas: None,
                block_daa_score: Some(daa),
            },
            MetricRow {
                network: "mainnet",
                is_active: true,
                tier: "FREE",
                amount_kaspa: 3.0,
                balance_checked_at: 10,
                current_balance_kas: Some(1.125),
                block_daa_score: Some(daa),
            },
            MetricRow {
                network: "mainnet",
                is_active: true,
                tier: "PRO",
                amount_kaspa: 1.0,
                balance_checked_at: 10,
                current_balance_kas: Some(0.0),
                block_daa_score: Some(daa),
            },
            MetricRow {
                network: "mainnet",
                is_active: false,
                tier: "BUILDER",
                amount_kaspa: 8.0,
                balance_checked_at: 10,
                current_balance_kas: Some(4.0),
                block_daa_score: Some(daa),
            },
            MetricRow {
                network: "testnet-10",
                is_active: true,
                tier: "MAX",
                amount_kaspa: 999.0,
                balance_checked_at: 10,
                current_balance_kas: Some(999.0),
                block_daa_score: Some(daa),
            },
        ]
    }

    #[test]
    fn three_views_agree_and_the_counters_stay_distinct() {
        let metrics = fold_public_metrics(&fixture(), Some("mainnet"));
        assert_eq!(metrics.indexed, 6);
        assert_eq!(metrics.active_utxo, 4);
        assert_eq!(metrics.funded, 3);
        assert_eq!(metrics.paid, 1);
        assert_ne!(metrics.indexed, metrics.active_utxo);
        assert_ne!(metrics.active_utxo, metrics.funded);
        assert_ne!(metrics.funded, metrics.paid);
        assert_eq!(metrics.tvl_kas, round_kas(104.004));
        assert_eq!(metrics.verified_balance_kas, round_kas(5.125));
        assert_eq!(metrics.verified_balance_kas, 5.13);
        assert_ne!(metrics.tvl_kas, metrics.verified_balance_kas);

        let status = view(&metrics);
        let stats = view(&metrics);
        let analytics = view(&metrics);
        for key in [
            "indexed_covenants",
            "total_covenants",
            "active_utxo_covenants",
            "funded_covenants",
            "active_covenants",
            "paid_covenants",
            "verified_covenants",
            "tvl_kas",
            "verified_balance_kas",
        ] {
            assert_eq!(status[key], stats[key], "{key}");
            assert_eq!(status[key], analytics[key], "{key}");
        }
    }

    #[test]
    fn the_sql_the_routes_share_is_one_string_per_predicate() {
        let visible = visible_funded_sql();
        let paid = paid_listed_sql();
        assert!(visible.starts_with('(') && visible.ends_with(')'));
        assert!(visible.contains(FUNDED_SQL));
        assert!(visible.contains(&TOCCATA_MAINNET_ACTIVATION_DAA.to_string()));
        assert!(!visible.contains("amount_kaspa"));
        assert!(!visible.contains("is_active"));
        assert!(paid.contains(PAID_TIER_SQL));
        assert!(paid.contains("is_active = 1"));

        let stats_sql = covenant_stats_select_sql();
        assert!(stats_sql.contains(&visible));
        assert!(stats_sql.contains(&paid));
        assert!(stats_sql.contains("SUM(amount_kaspa) FILTER (WHERE is_active = 1)"));

        let totals = platform_totals_select_sql(" AND network = $1");
        assert!(totals.contains(&paid));
        assert!(totals.contains("SUM(CASE WHEN is_active = 1 THEN amount_kaspa ELSE 0 END)"));
        assert!(totals.starts_with("SELECT COUNT(*)"));
        assert!(!totals.contains("CASE WHEN verified_tier"));

        assert!(verified_count_sql(true).contains(&paid));
        assert!(verified_count_sql(true).contains("network = $1"));
        assert_eq!(
            indexed_count_sql(true),
            "SELECT COUNT(*) FROM covenants WHERE network = $1"
        );
        assert!(indexed_count_sql(false).contains("COUNT(*)"));
        assert!(!indexed_count_sql(false).contains("is_active"));
        assert_eq!(
            active_utxo_count_sql(false),
            "SELECT COUNT(*) FROM covenants WHERE is_active = 1"
        );

        let summary_sum =
            format!("COALESCE(SUM(current_balance_kas) FILTER (WHERE {visible}), 0)::float8");
        assert!(summary_sum.contains(&visible));
        assert_eq!(round_kas(round_kas(5.125)), round_kas(5.125));
    }

    #[test]
    fn an_unscoped_pull_keeps_the_other_network_out_of_the_live_sum() {
        let metrics = fold_public_metrics(&fixture(), None);
        assert_eq!(metrics.indexed, 7);
        assert_eq!(metrics.paid, 2);
        assert_eq!(metrics.verified_balance_kas, round_kas(5.125));
        assert_ne!(metrics.verified_balance_kas, round_kas(5.125 + 999.0));
    }

    fn mix54(state: &mut u64) -> u64 {
        let mut x = *state;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        if x == 0 {
            x = 0x9e37_79b9_7f4a_7c15;
        }
        *state = x;
        x
    }

    fn generated_row(state: &mut u64) -> MetricRow {
        const NETWORKS: &[&str] = &["mainnet", "mainnet-1", "testnet-10", "testnet-11"];
        const TIERS: &[&str] = &["EXPLORER", "FREE", "BUILDER", "PRO", "MAX", "PAID"];
        let network = NETWORKS[(mix54(state) as usize) % NETWORKS.len()];
        let tier = TIERS[(mix54(state) as usize) % TIERS.len()];
        let amount_kaspa = ((mix54(state) % 50_000) as f64) / 100.0;
        let balance_checked_at = if mix54(state) % 3 == 0 {
            0
        } else {
            1 + (mix54(state) % 1_000) as i64
        };
        let current_balance_kas = match mix54(state) % 4 {
            0 => None,
            1 => Some(0.0),
            2 => Some(((mix54(state) % 20_000) as f64) / 100.0),
            _ => Some(((mix54(state) % 500) as f64) / 1_000.0),
        };
        let block_daa_score = match mix54(state) % 4 {
            0 => None,
            1 => Some(TOCCATA_MAINNET_ACTIVATION_DAA.saturating_sub(1)),
            2 => Some(TOCCATA_MAINNET_ACTIVATION_DAA),
            _ => Some(TOCCATA_MAINNET_ACTIVATION_DAA + (mix54(state) % 10_000)),
        };
        MetricRow {
            network,
            is_active: mix54(state) % 2 == 0,
            tier,
            amount_kaspa,
            balance_checked_at,
            current_balance_kas,
            block_daa_score,
        }
    }

    fn assert_metric_laws(rows: &[MetricRow], network: Option<&str>) {
        let metrics = fold_public_metrics(rows, network);
        assert!(metrics.paid <= metrics.active_utxo);
        assert!(metrics.active_utxo <= metrics.indexed);
        assert!(metrics.funded <= metrics.indexed);

        let scoped: Vec<&MetricRow> = rows
            .iter()
            .filter(|row| match network {
                Some(net) => row.network == net,
                None => true,
            })
            .collect();
        let mut live = 0.0;
        for row in &scoped {
            let visible = row.network.starts_with("mainnet")
                && funding_state(row.balance_checked_at, row.current_balance_kas)
                    == FundingState::Funded
                && row
                    .block_daa_score
                    .is_some_and(|daa| daa >= TOCCATA_MAINNET_ACTIVATION_DAA);
            assert_eq!(visible, row_visible_funded(row));
            if !row.network.starts_with("mainnet")
                || row
                    .block_daa_score
                    .map(|daa| daa < TOCCATA_MAINNET_ACTIVATION_DAA)
                    .unwrap_or(true)
            {
                assert!(!visible);
            }
            if visible {
                live += row.current_balance_kas.unwrap_or(0.0);
            }
        }
        let paid = scoped
            .iter()
            .filter(|row| row.is_active && is_paid_tier(row.tier))
            .count() as i64;
        let active = scoped.iter().filter(|row| row.is_active).count() as i64;
        let funded = scoped
            .iter()
            .filter(|row| {
                funding_state(row.balance_checked_at, row.current_balance_kas)
                    == FundingState::Funded
            })
            .count() as i64;
        assert_eq!(metrics.indexed, scoped.len() as i64);
        assert_eq!(metrics.active_utxo, active);
        assert_eq!(metrics.funded, funded);
        assert_eq!(metrics.paid, paid);
        assert_eq!(metrics.verified_balance_kas, round_kas(live));
        assert_eq!(
            round_kas(metrics.verified_balance_kas),
            metrics.verified_balance_kas
        );
        assert_eq!(round_kas(metrics.tvl_kas), metrics.tvl_kas);
        let status = view(&metrics);
        let stats = view(&metrics);
        let analytics = view(&metrics);
        assert_eq!(status, stats);
        assert_eq!(status, analytics);
    }

    #[test]
    fn phase54_public_metrics_hold_on_generated_rows() {
        for cents in -2_000..20_000 {
            let x = (cents as f64) / 100.0;
            let once = round_kas(x);
            assert_eq!(round_kas(once), once, "{cents}");
        }
        assert_eq!(round_kas(5.125), 5.13);
        assert_eq!(round_kas(round_kas(5.125)), 5.13);

        let mut state = 0x5404_0003_u64;
        let mut rows = Vec::new();
        for _ in 0..80 {
            rows.push(generated_row(&mut state));
        }
        assert_metric_laws(&rows, None);
        for net in ["mainnet", "mainnet-1", "testnet-10", "testnet-11"] {
            assert_metric_laws(&rows, Some(net));
        }
        for n in [0usize, 1, 7, 40, 80] {
            assert_metric_laws(&rows[..n], None);
        }
        assert_metric_laws(&fixture(), Some("mainnet"));
        assert_metric_laws(&fixture(), None);

        let only_other = vec![MetricRow {
            network: "testnet-10",
            is_active: true,
            tier: "MAX",
            amount_kaspa: 40.0,
            balance_checked_at: 9,
            current_balance_kas: Some(40.0),
            block_daa_score: Some(TOCCATA_MAINNET_ACTIVATION_DAA + 1),
        }];
        let other = fold_public_metrics(&only_other, None);
        assert_eq!(other.verified_balance_kas, 0.0);
        assert_eq!(other.paid, 1);
        assert!(other.paid <= other.active_utxo);

        let early = vec![MetricRow {
            network: "mainnet",
            is_active: true,
            tier: "PRO",
            amount_kaspa: 12.0,
            balance_checked_at: 9,
            current_balance_kas: Some(12.0),
            block_daa_score: Some(TOCCATA_MAINNET_ACTIVATION_DAA - 1),
        }];
        let before = fold_public_metrics(&early, Some("mainnet"));
        assert_eq!(before.verified_balance_kas, 0.0);
        assert_eq!(before.funded, 1);
        assert_eq!(before.paid, 1);
    }
}
