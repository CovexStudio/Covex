# Covex performance and read capacity

## Compare release reads

Use two isolated instances of the same PostgreSQL fixture from `scripts/capacity-seed.sql`. Pin the binaries independently, give each instance an equal, disjoint set of CPUs and use the same release of the driver on both. Exercise only loopback with fresh connections. Keep unrelated work off the machine. Preserve failed trials, including partial windows and any pressure observations.

For 30 minutes, schedule a burst of 20 reads each second with the default `request` sequence from `scripts/capacity-benchmark.py`. Measure from the scheduled time. Validate each response and record timeouts separately. Keep every failure, with no retries. The 36,000 requests per build include 720 list reads, 720 feed reads and 17,280 reads each for detail and actions.

Record each run as JSON matching the fixture in [the comparison tests](../scripts/capacity/test_compare_reads.py). Use `stats` from the benchmark for the total, each route and each of 30 successive one-minute windows. Report timings for successful reads in milliseconds. Include both Linux pressure stall counters in microseconds per window, the observed CPU set, process memory, open descriptors, available memory and the sampled peak listen queue. A zero sampled queue cannot rule out a brief backlog.

From the repository root, compare the retained reports against executable SHA-256 values taken from the reviewed inventories.

```sh
python3 -IB scripts/capacity/compare_reads.py "$BASELINE_REPORT" "$CANDIDATE_REPORT" \
  --baseline-sha "$BASELINE_API_SHA256" --candidate-sha "$CANDIDATE_API_SHA256"
```

Archive the output beside the raw reports. Exit 1 identifies reads that failed or exceeded the 10% p95 regression limit, including regressions confined to one route. Exit 2 means the evidence could not be validated. Either stops promotion. Inspect failed minutes, pressure, queues and the affected query before repeating the comparison. The checker reconciles summaries. Review the underlying logs, timing and isolation separately. Run writes, compiler concurrency and restart checks separately.

## Initial load and freshness

The homepage loads discovery cards directly. Secondary pages, play controls and event execution load when needed. A link can begin loading its route on pointer, keyboard or touch intent. The static route builder adds matching module hints for direct visits. Fragment navigation follows the mounted page, so a delayed download does not consume the scroll retry window.

The Build shell and code editor start loading together on ordinary direct visits. Draft funding and Spend keep their own paths. Simulation, output and funding controls load separately from initial editing. Opening a tool never signs or submits a transaction.

Run `node scripts/check-shell-budget.mjs dist` from the frontend after a production build. The current limit is ten direct assets and 480 KiB compressed, measured with gzip level 6. This excludes fonts, dynamically loaded files, API requests and later navigation. Use real browser measurements alongside the size check.

Only anonymous catalogue reads are eligible for the site's short shared API cache. The status, readiness, balance, paid status and individual detail paths bypass it. Public listings remain informational. Always check actual inputs and reviewed transaction details before signing. Run `python3 scripts/check-api-freshness.py` from the repository root as an unprivileged user with Nginx installed. It exercises both site policies with a disposable loopback upstream.

## Earlier Build measurements

The [bundler](../frontend/vite.config.js) groups shared startup code from the library, wallet and component directories. The group only captures modules in the static entry graph. Opening an editor still loads its route code separately.

| Cold startup measurement | [Before](https://github.com/CovexStudio/Covex/commit/294b184879e04bea50a362c6fed70c4a1d56c2d5) | Grouped |
|---|---:|---:|
| Direct script and stylesheet files | 108 | 10 |
| Direct bytes before compression | 2,486,483 | 2,482,227 |
| Direct bytes with Node gzip level 6 | 690,011 | 662,261 |
| Distinct script and stylesheet requests through the first edit | 144 | 46 |
| Median time to a visible editor and ready fonts | 952.5 ms | 908 ms |

These are local browser observations on December 18, 2026. Reducing the number of files had a much larger effect on request count than on elapsed time. The gzip figures count files independently and exclude HTTP headers. The browser test serves uncompressed files from disk with a 50 ms delay per resource. It opens six fresh contexts per build in alternating order at 390 × 844, blocks external dependencies and checks that the editor accepts text. The timer starts at navigation and stops before typing. The measurements include Playwright overhead. They do not predict public latency, LCP, compilation time or transaction throughput.

The six times in milliseconds were 1036, 947, 971, 926, 958, 944 before grouping and 889, 907, 905, 909, 915, 937 after grouping. The run used Node 22.22.0, Rolldown 1.2.2 and Chromium 151.0.7922.34.

From `frontend/` after the [production build](testing.md), run these checks with Playwright Chromium installed. To compare two trusted builds, supply both output directories as arguments to the benchmark. Use `--measure` after the directory in the first command to inspect an older build without applying the current thresholds.

```sh
node scripts/check-shell-budget.mjs dist
node scripts/benchmark-shell.mjs dist
```

## Concurrent activity writes

See the [isolated write and restart comparison](capacity-writes.md) for measurements of same-key retries, activity deduplication, cursor reads during updates, and PostgreSQL lock contention. The listing writes exercise the storage layer only. Measuring publication also requires the compiler and on-chain verification.

## Public discovery under sustained reads

The first-page workload changed after the original measurements below. In the revised [listing handler](../backend/src/listing_reads.rs), overlapping readers of the same public page share one query and serialized response. Each router has its own map. At most 16 successful public entries of up to 768 KiB each can be reused. They expire 750 ms after the **start** of their fetch. A network, sort, funding state, class, visibility or limit change selects a different entry. A continuation, address, creator, category, keyword search, extra parameter or page over 100 rows bypasses sharing. This optimization never participates in funding, authorization, signing, settlement or broadcast decisions.

The two collection routes together admit eight independent fetches with 128 additional waiting slots. Admission waits at most two seconds, each fetch has a ten-second budget and an individual caller stops waiting after thirteen seconds even if another caller cancels. Overload yields HTTP 503 with a retry delay. A failed read or incomplete header is ineligible for reuse. Concurrent participants in a single fetch can receive the same failure. Responses remain `no-store` to browsers.

The [database reader](../backend/src/db.rs) obtains each page and its exact matching count in one read-only repeatable-read transaction. The first-page header aggregates are separate network-wide reads. The interactive and indexed filters now use the same SQL classification for the rows and their badges. Unfiltered badges still use the existing 15-second lookup and can lag the chain. Live spending checks are mandatory. Contract pagination binds limit and offset as parameters and skips the sort if the requested offset reaches the total. The transaction ID breaks sorting ties. Changes to balances or rank **between** page requests can still move a contract, so refresh a changing list before making a selection.

For recent activity, request `/events?network=mainnet&limit=25`. If `next_before_id` is a decimal string, retain the filters and send that string in `before_id`. The next page excludes that ID and newer rows. A null cursor ends the feed. A separate `offset` option supports fixed snapshots. A nonzero offset combined with a cursor, an invalid cursor, an invalid offset or an address longer than 128 bytes receives HTTP 400. Each unfiltered total is the full current count in the page snapshot. Address-filtered responses keep a null total. A cursor prevents duplicates caused by newer inserts but cannot recover deleted history.

### December 18 local release measurements

The [activity fixture](../scripts/capacity-activity.sql) marks 25,000 of 100,000 synthetic contracts as holding value, with 390 interactive and 24,610 indexed. It preserves one million event records. No coins, real wallet or usable RPC service enter this workload. At release digest `420c0335f5fc601535406adbf4405677a8f0eb4fa9b17237cdbdf9a406a0e140`, each independent run scheduled 400 GETs per second over 100 local HTTP connections for 60 seconds. Each request's latency includes queueing and dispatch delay relative to its scheduled time. The mix was 25% contract details, 25% action histories, 12.5% event feed, 12.5% active listings, 12.5% funded interactive listings and 12.5% funded indexed listings. The two funded queries use the Explorer's actual 100-row first pages and visibility options.

| Schema | Correct replies | p50 ms | p95 ms | p99 ms | Backend RSS start / peak / after 8 s idle (MiB) |
|---|---:|---:|---:|---:|---:|
| [Stock migrations](capacity/activity-unindexed.json) | 24,000 / 24,000 | 2.678 | 63.845 | 159.341 | 50.7 / 59.0 / 58.4 |
| [Both optional indexes](capacity/activity.json) | 24,000 / 24,000 | 2.412 | 10.32 | 75.143 | 58.6 / 62.8 / 62.1 |

In each 60-second run, 9,000 list GETs required 237 page queries and 3,000 activity GETs required 79 event counts. Queries with distinct filters and continuation offsets do not receive the same savings. The recorded digest identifies the measured local binary. A subsequent OpenAPI wording change and a cursor regression test are outside that binary. Later harness revisions separate aliased feed page queries from other reads and wait one second before measuring or checking an index change so previous first-page reads expire.

At 1,000 synchronized clients in the [index rehearsal](capacity/activity.json), the 25%-per-route burst before adding any optional index completed 3,000 correct requests with a 342.7 ms p95. PostgreSQL executed one default listing page query and one feed count across that burst. With the optional indexes the p95 was 227.5 ms. The original, earlier explorer-heavy run on a different fixture had p95 near 15 seconds. The workloads use repeated identical first pages and share a warm host with unrelated build activity. They cannot establish a unique-query limit, a causal index speedup, a long-term memory trend or a production user capacity. Uncommon filters, deep offsets, cold caches and balance update costs still warrant separate measurement.

The original partial index below targets `is_active = 1`. The Explorer instead defaults to `state=funded`, independent of archival state. The [lab-only index file](../scripts/capacity-index.sql) rehearses both the active index and a separate matching funded rank index with `WHERE balance_checked_at > 0 AND current_balance_kas > 0`. Both concurrent builds finished in 0.464 seconds total in the isolated database and occupied 13,131,776 and 3,301,376 bytes respectively. Valid and ready flags, two consecutive 100-row pages per class, their partition, exact totals, sorting fingerprint, end-of-list counts, feed cursor and rollback checks passed. Both indexes were removed in that private cluster and the same page fingerprint returned. There is no new SQLx migration. Keep the existing schema unless plans, disk and write measurements support a separate online change. Review each index independently under the procedure below.

To reproduce the two activity runs, first follow the release build and Linux prerequisites below. Omitting `--save` leaves the recorded evidence untouched.

```sh
python3 scripts/capacity-benchmark.py --activity --without-index
python3 scripts/capacity-benchmark.py --activity
```

## Earlier baseline

**Local measurement, 18 December 2026.** The release backend returned the expected data on all 59,500 requests over nine stages. The highest throughput observed was **1,247 successful reads/s** at 1,000 synchronized clients. Tail latency rose sharply with additional clients. At 10,000 connections the slowest 5% took at least 10.36 seconds. No production service received this load.

![Observed response times and throughput by synchronized HTTP client count](capacity/reads.svg)

## Observed HTTP results

Each connection issued one GET per wave. The next wave waited for all replies. The request mix was 48% contract detail, 48% action history, 2% event feed and 2% explorer first page. All percentiles are milliseconds. Peak RSS covers the backend process alone.

| Open clients | GETs | Waves | p50 | p95 | p99 | Successful reads/s | Peak RSS MiB |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 10 | 1,000 | 100 | 2.3 | 8.9 | 114.9 | 323.3 | 23.9 |
| 50 | 1,000 | 20 | 5.9 | 27.5 | 117.3 | 431.5 | 27.5 |
| 100 | 1,000 | 10 | 18.3 | 36.9 | 126.2 | 777.1 | 29.8 |
| 250 | 1,000 | 4 | 74.3 | 97.1 | 235.4 | 882.2 | 35.0 |
| 500 | 1,500 | 3 | 156.3 | 230.9 | 407.4 | 1,096.3 | 43.8 |
| 1,000 | 3,000 | 3 | 396.8 | 591.0 | 739.3 | 1,247.0 | 60.9 |
| 2,000 | 6,000 | 3 | 1,184.5 | 1,534.6 | 1,703.6 | 1,175.5 | 94.3 |
| 5,000 | 15,000 | 3 | 3,852.4 | 4,931.8 | 5,136.0 | 989.5 | 189.8 |
| 10,000 | 30,000 | 3 | 6,645.3 | 10,361.6 | 11,923.2 | 988.2 | 348.0 |

The 10,000-client run reached 10,026 open backend file descriptors including the process's own descriptors. Its p95 client dispatch delay was 120 ms, included in response time. At this stage the listing endpoint alone had p95 of 12.21 seconds. The memory sample two seconds after the last stage was 319.7 MiB, up from 17.9 MiB before the first stage. This short run cannot establish a leak or long-term recovery. A soak and idle recovery test is still needed.

## Translating a traffic target into demand

User counts require an activity and polling model. The two example columns below are arithmetic demand estimates. Each active client performs one read at the indicated interval, evenly distributed. Additional tabs, writes, compiles, reconnects and multiple requests per action increase the demand.

| Population | One GET every 30 s | One GET every 5 s | Measured scope |
|---:|---:|---:|---|
| 1,000 | 33/s | 200/s | 1,000 HTTP clients. Editor sessions were outside the read test. |
| 2,000 | 67/s | 400/s | 2,000 clients actively requested data in three waves. |
| 5,000 | 167/s | 1,000/s | 5,000 synchronized HTTP clients. |
| 10,000 | 333/s | 2,000/s | 10,000 open HTTP connections with pending requests. |
| 50,000 | 1,667/s | 10,000/s | Unmeasured. Both example rates exceed the highest throughput observed. |

For a separate scenario of **10,000 connected clients with 2,000 active**, one request per active client every five seconds generates 400 reads/s plus any idle traffic. **1,000 editors** compiling once per minute would generate about 16.7 compiles/s even with perfect staggering. Compiler worker limits and execution time need separate evaluation in [compiler capacity](compiler-capacity.md). The tests establish no sustained user, editor, transaction or WebSocket capacity. A site with synchronized retries can experience the full burst even when average demand is low.

## Where the time went

At the 10,000-client stage PostgreSQL recorded 355.6 seconds of summed SELECT execution time across concurrent workers. The listing page used 179.0 seconds, covenant counts 62.4 seconds and feed counts 64.0 seconds. Together these accounted for **85.9%** of measured SQL time, although feed and explorer requests comprised 4% of calls. Summed SQL time can exceed elapsed time because queries run concurrently.

A warm `EXPLAIN ANALYZE` found the following on the synthetic distribution.

| Query | Measured execution | Access path |
|---|---:|---|
| Latest 25 mainnet events | 0.101 ms | Backward scan of `events_pkey` |
| Exact mainnet event total | 40.179 ms | Parallel index-only scan of `idx_events_network` covering one million entries |
| History for one contract | 0.254 ms | `idx_events_covenant` and sort of ten rows |

The [listing query](../backend/src/db.rs) orders the default page by tier, current balance with deployment-value fallback, timestamp and transaction ID. The original `idx_covenants_rank` orders by deployment amount and omits the final tie-breaker. It cannot provide this sort order directly. The second benchmark tests a matching partial expression index for the network-filtered request.

## Explorer-heavy index experiment

A second disposable cluster used the same API binary and fixture. Each of the four routes accounted for 25% of requests. The second pass added a 13,131,776-byte index and refreshed planner statistics. All **8,000 responses** in this comparison passed the same semantic checks.

| HTTP clients | Database | GETs | p50 ms | p95 ms | p99 ms | Successful reads/s | Mean listing page SQL ms |
|---:|---|---:|---:|---:|---:|---:|---:|
| 100 | Original | 1,000 | 753.5 | 2,079.1 | 2,450.7 | 52.0 | 508.390 |
| 100 | Lab index | 1,000 | 330.0 | 536.8 | 589.3 | 187.2 | 0.143 |
| 1,000 | Original | 3,000 | 11,309.5 | 14,997.7 | 16,293.1 | 70.6 | 408.119 |
| 1,000 | Lab index | 3,000 | 4,591.5 | 8,622.9 | 8,849.5 | 143.0 | 0.256 |

The [paired results](capacity/explorer.json) show the effect of traffic mix. At 1,000 clients, changing the baseline mix to explorer-heavy traffic increased p95 from 591 ms to nearly 15 seconds. The matching index cut the latter figure by 42.5%. The second pass followed the first on the same host, so warm caches, changing background activity and statistics can contribute to the difference. The index statement below was executed only inside the disposable lab.

```sql
CREATE INDEX capacity_rank_lab ON app.covenants (
  network, tier_rank DESC, (COALESCE(current_balance_kas, amount_kaspa)) DESC,
  timestamp DESC, tx_id ASC
) WHERE is_active = 1;
```

The measured query explicitly filters by network and requests the first 25 active contracts in the default order. Check other sorts and requests without the network filter independently. Any production rollout should evaluate index maintenance under balance updates, online build duration and disk headroom. Once the listing sort was fast, the 1,000-client pass still averaged 82.6 ms per contract count and 112.6 ms per event count. Coalescing simultaneous identical public aggregate reads and showing a defined freshness window could reduce repeated scans. Spend authorization and current outpoints must continue to use authoritative data.

## Optional online index and rollback

This is a standalone operator procedure. No automatic migration runs it. The table is [`app.covenants`](../backend/migrations/0001_schema.sql), and the original `app.idx_covenants_rank` stays in place. The candidate uses the measured sort expression and predicate with a separate deployment name.

1. Verify the approved database and table owner, current backup, migration state, available disk and write load. Check for long transactions and other index builds. Capture an execution plan, equivalent page results, count latency and write latency before starting. Confirm the candidate name is unused and check for an equivalent index under another name. If either exists, stop and retain it.

```sql
SELECT current_database(), current_user, to_regclass('app.covenants') AS target,
       to_regclass('app.idx_covenants_active_network_rank') AS candidate;
SELECT indexname, indexdef FROM pg_indexes
WHERE schemaname = 'app' AND tablename = 'covenants';
```

2. Only following review, run this single statement in an autocommit session as the authorized table owner. PostgreSQL places the index in the table's schema. Record the operation and monitor `pg_stat_progress_create_index`, storage, lock waits and application latency.

```sql
CREATE INDEX CONCURRENTLY idx_covenants_active_network_rank ON app.covenants (
  network, tier_rank DESC, (COALESCE(current_balance_kas, amount_kaspa)) DESC,
  timestamp DESC, tx_id ASC
) WHERE is_active = 1;
```

3. Record the new index OID and definition. Require both flags to be true. Recheck the page with the same filters, returned IDs, order, query plan, and read and write latency. An interrupted build can leave an invalid index. Inspect it before retrying.

```sql
SELECT indexrelid::oid AS index_oid, indisvalid, indisready, pg_get_indexdef(indexrelid)
FROM pg_index
WHERE indrelid = 'app.covenants'::regclass
  AND indexrelid = to_regclass('app.idx_covenants_active_network_rank');
```

4. If the build failed or a regression appears, first confirm the build has stopped and repeat the identity query. If the object is absent there is nothing to undo. Only remove the candidate created by this operation after matching its target, OID and definition to the change record. Stop on any uncertainty. Run the following statement separately in autocommit. Repeat the preflight queries to confirm the candidate is absent and the original indexes remain, then verify the same API reads and write latency.

```sql
DROP INDEX CONCURRENTLY app.idx_covenants_active_network_rank;
```

## Test method and limitations

The isolated Linux machine exposed 16 logical CPUs and 15,844 MiB RAM. The load generator, API and PostgreSQL 16.15 shared the machine. Other local processes could affect timings.

The [harness](../scripts/capacity-benchmark.py) starts a new private Unix-socket cluster, loads the release binary's 26 SQLx migrations, and uses the real Axum handlers and the application's 16-connection SQL pool. The backend and clients run together inside a new network namespace with loopback only. No signing material, external providers or production records are used.

The [synthetic data](../scripts/capacity-seed.sql) adds 100,000 event identities, 100,000 associated links, 100,000 active contracts, and 1,000,000 interleaved historical activity rows. Each contract has ten activity rows. Historical migration seed identities are excluded from these fixture counts. The first database measured 420,584,471 bytes after vacuum and analysis. Empty secondary tables, uniform histories, a single network and a warm working set favor this model. Normal event insertion trims activity to 5,000 rows. The larger fixture deliberately exercises read scaling and bypasses the normal ingestion path.

`/covenants/{id}` must return the requested ID. `/covenants/{id}/actions` must include the deployment and ten actions. `/events?network=mainnet&limit=25` and `/covenants?network=mainnet&limit=25` must each return 25 items and the exact expected total. An error field, wrong result, non-200 response, malformed JSON or timeout counts as a failure. The harness verifies unchanged table counts after load.

Up to four Python worker processes open keep-alive sockets in batches before measurement. Latency starts at the shared wave release and ends after reading and validating the JSON response. Percentiles use nearest ranks among successful responses. Throughput divides successes by the sum of each wave's duration. TCP setup, time between waves, DNS, TLS, proxying, internet latency and browser rendering are excluded. This closed workload cannot establish a sustainable arrival rate. At high concurrency requests queue behind the application and database limits.

Metrics include statement execution, shared buffer activity, temporary writes, backend CPU time, sampled RSS, file descriptors and memory headroom. Resource samples are taken approximately every 100 ms. Logs, credentials, individual client traces and user data are excluded. The [baseline JSON](capacity/local.json) records per-route results, failures, query plans, database size and the tested binary digest.

## Reproduce locally

Use an unprivileged Linux account with user and network namespaces enabled, Python 3.11 or newer with psutil, iproute2, PostgreSQL 16 server and client tools, pg_stat_statements, and the project's Rust release prerequisites. Run from the repository root with locally cached build dependencies. The lab checks for 5,000 MiB available RAM and 6 GiB free temporary disk space. It stops scale-up if available memory falls below 2,500 MiB or errors exceed 5%.

```sh
cargo build --manifest-path backend/Cargo.toml --release --locked --offline --bin covex-backend
python3 scripts/capacity-benchmark.py --smoke
python3 scripts/capacity-benchmark.py --save
python3 scripts/capacity-benchmark.py --explorer --save
python3 scripts/capacity-chart.py
```

These observations describe the binary with SHA-256 digest `061b156d05966bb83a0708f28bf8f9d6d3b6950855c73d6c62e98836e5daaa62`. Later releases may already include a matching index or revised queries. Compare the migration count and binary digest before treating any rerun as the same baseline.

The smoke mode rehearsed this concurrent build, checked the index was valid and ready, removed it, confirmed absence and validated 1,100 further GETs on the complete fixture at 50 and 500 clients. This rehearsal covered the disposable database only. Omit `--save` to leave recorded evidence untouched. The harness stops its own backend and PostgreSQL and removes its temporary directory. The SVG is generated directly from baseline measurements. Review the JSON and update the narrative and tables when recording a new run.
