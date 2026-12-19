# Activity writes under contention

The December 19, 2026 isolated comparison used the same release-mode binary and a fresh PostgreSQL 16.15 cluster for each run. Each offered **2,000 listing attempts for 1,600 keys**, with 400 deliberate same-key retries. The listing table stored 1,600 rows in both runs. The previous activity SQL produced **399 excess feed rows**. The serialized recheck produced **zero**. Each run also validated 208 HTTP responses from the local API.

This experiment measures the persistence step and concurrent feed reads. Publication requires independent compilation, source verification and an on-chain coin. Their throughput, signing, settlement, authenticated submissions, WebSockets and public network costs remain unmeasured here.

![Excess rows and p95 activity statement completion time across five stages](capacity/writes.svg)

## What changed

[record_event_once](../backend/src/db.rs) previously checked for a row in one statement and wrote it in another. Concurrent callers could both see no prior activity. The helper now takes a transaction-scoped PostgreSQL advisory lock on the event type and covenant ID. A separate READ COMMITTED statement sees a previous holder's commit and rechecks the exact pair before inserting. A hash collision can delay another caller. The comparison still checks both original strings. The winning writer publishes only after commit.

This is best-effort activity logging. A two-second lock timeout or database failure may skip a notification. Rows eventually age out of the 5,000-entry history. Deduplication covers callers of this helper while the event is retained. Ordinary repeated activity remains legal. The payment verifier logs after its separate guarded credit operation. This simulation bypasses that caller and gives no evidence of duplicate credits. No existing records, uniqueness constraints or migrations changed.

## Matched runs

Each stage lasts 16 scheduled seconds. Every writer offers five attempts per second. Every fourth tick all writers contend for the same key. Independent persistent psql clients execute the [listing insert](../backend/src/event_listings.rs) conflict policy with synthetic data and exercise the selected activity SQL for every attempt. These are separate persistence operations. The timing includes psql communication and PostgreSQL commit. It excludes the WebSocket fan-out, history trimming and full listing cache refresh. The real Rust helper is tested separately.

Each reader requests one page per second, alternating a first page and its `before_id` continuation. Each response must return HTTP 200, 25 distinct descending IDs in the selected fixture network, the correct cursor, and no overlap with the preceding page. After each stage the harness compares the served first page and total to committed SQL results, allowing four seconds for a cached page to expire. This does not prove a global snapshot across multiple HTTP requests.

The table reports nearest-rank **p50 / p95 / p99 in milliseconds**. The HTTP timer starts at the scheduled dispatch. SQL timers start immediately before each operation. Stage 4 begins after a local API process restart. The client, API and database share one logical CPU at reduced scheduling priority. The host is shared, so the two sequential runs cannot isolate the cost of the new statements from changes in scheduling or storage latency.

| SQL | Stage | Writers | Excess activity | Listing insert | Activity check and write | Feed HTTP |
|---|---:|---:|---:|---|---|---|
| legacy | 1 | 1 | 0 | 5.703 / 16.395 / 204.764 | 2.423 / 12.593 / 15.081 | 5.238 / 8.548 / 8.548 |
| legacy | 2 | 4 | 60 | 2.935 / 4.84 / 7.178 | 2.738 / 4.791 / 6.91 | 4.635 / 7.928 / 8.318 |
| legacy | 3 | 8 | 140 | 3.906 / 7.749 / 10.455 | 3.873 / 6.93 / 12.126 | 4.908 / 11.227 / 12.487 |
| legacy | 4 | 8 | 139 | 3.741 / 17.031 / 307.167 | 3.215 / 13.779 / 59.299 | 4.018 / 13.51 / 19.619 |
| legacy | 5 | 4 | 60 | 2.689 / 5.032 / 11.061 | 2.621 / 4.633 / 5.92 | 4.861 / 8.87 / 10.109 |
| serialized | 1 | 1 | 0 | 4.694 / 15.867 / 246.264 | 2.639 / 12.622 / 14.697 | 5.211 / 20.386 / 20.386 |
| serialized | 2 | 4 | 0 | 5.699 / 27.058 / 186.015 | 3.575 / 14.128 / 23.741 | 5.342 / 8.486 / 9.283 |
| serialized | 3 | 8 | 0 | 10.561 / 39.986 / 79.501 | 11.863 / 35.604 / 56.675 | 4.729 / 24.61 / 93.894 |
| serialized | 4 | 8 | 0 | 7.558 / 37.305 / 257.325 | 6.947 / 31.17 / 34.051 | 6.993 / 16.972 / 41.974 |
| serialized | 5 | 4 | 0 | 5.329 / 18.471 / 137.878 | 3.813 / 15.205 / 27.091 | 5.303 / 10.804 / 10.977 |

At eight writers before the restart, the observed activity p95 rose from 6.93 to 35.604 ms. In that same interval, even the unchanged listing insert rose from 7.749 to 39.986 ms at p95. The improvement demonstrated here is duplicate suppression. Further interleaved trials under comparable host load are needed to estimate the isolation cost.

## Serialized run and recovery

| Stage | Writers | Readers | Attempts | New listings | New/s | Dispatch p95 ms | Peak API DB sessions | Peak lock waiters | Peak RSS MiB | Idle RSS MiB | Idle USS MiB | Idle descriptors |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | 1 | 1 | 80 | 80 | 4.999 | 3.736 | 5 | 0 | 18.0 | 18.0 | 16.01 | 15 |
| 2 | 4 | 2 | 320 | 260 | 16.249 | 4.539 | 5 | 3 | 18.0 | 18.0 | 16.04 | 15 |
| 3 | 8 | 4 | 640 | 500 | 31.241 | 8.124 | 5 | 4 | 18.0 | 18.0 | 16.06 | 15 |
| 4 | 8 | 4 | 640 | 500 | 31.247 | 7.831 | 5 | 7 | 19.88 | 19.88 | 17.85 | 15 |
| 5 | 4 | 2 | 320 | 260 | 16.248 | 4.754 | 5 | 3 | 20.0 | 20.0 | 17.91 | 15 |

The busiest stages offered 40 attempts per second. This configured rate does not estimate maximum publication capacity or supported users. The experiment used at most eight simultaneous writers. Across the serialized run, 0 dispatches started more than one 200 ms interval late. PostgreSQL reported 0 deadlocks. Half-second samples can miss short lock waits and peaks. Memory and descriptor counts cover only the API process. Idle samples follow two seconds of rest. A clean process restart resets the memory baseline and cannot demonstrate a long-term plateau.

The first readable API probe and listing table check took 1233.84 ms on a fresh database and 124.02 ms after restart, including polling. All 840 listings and 840 activity writes from the first three stages survived the restart, alongside 2,000 seeded history entries. Writers were idle during the switch. No interruption of an in-flight transaction, production recovery time or RPC readiness is inferred.

## Query plans

On this small warm fixture the first-page and cursor row queries used index scans at 0.051 and 0.093 ms. The absent-key check used an index scan at 0.036 ms. These individual EXPLAIN ANALYZE timings exclude the exact total count. The listing cache query read and sorted every listing, taking 1.584 ms at 840 rows and 2.73 ms at 1,600 rows. The timed query excludes deserialization and cache replacement. The read-only check for trim candidates took 2.023 ms and found none. The experiment provides no reason to add another index. Larger catalogs need a separate refresh and retained-memory evaluation.

## Reproduce

Use the [local capacity prerequisites](capacity.md#reproduce-locally), including an existing release binary, Linux user and network namespaces, Python with psutil, PostgreSQL and stdbuf. Run from the repository root as an ordinary user. The harness pins the experiment to one available logical CPU, lowers scheduling priority, starts a new Unix-socket-only database and restricts the API to loopback. It never uses an existing database or wallet.

```sh
python3 scripts/capacity-benchmark.py --writes --save
python3 scripts/capacity-benchmark.py --writes --legacy-activity --save
python3 scripts/capacity-write-report.py
```

The final command checks both measured files before rendering the chart. The activity mode changes only the SQL sent by the private driver. For a Rust check use `cargo test --offline --locked --bin covex-backend db::address_history_tests -- --test-threads=1` from the backend directory with a disposable SQLx test database. Two tests cover an observed lock wait followed by the other transaction's commit, and 24 competing retries alongside distinct and repeatable events.

Recorded executable SHA-256 `988d195a3786afc7f188c1614961846b7ed92482f320a29c5a25628fa03374a5`. Review [serialized measurements](capacity/writes.json), [previous SQL measurements](capacity/writes-legacy.json), [driver](../scripts/capacity-writes.py) and [report checks](../scripts/capacity-write-report.py).
