# Studio event publication and participation

## Scope

This is a release-profile **handler** benchmark against the release 18 source at `ce836b54`. The two versions use identical test drivers, inputs, compiler, socket-only databases and a synthetic chain view. Only the candidate includes the fixes below. No production service, wallet, funds or signing infrastructure is involved.

- **Studio publication and revision.** The driver calls the real digest and challenge handlers, signs each single-use message with an isolated test identity and submits it to the [project publisher](../backend/src/platform.rs). It exercises signature verification, the pinned SilverScript compiler, root lookup on first publication, ownership checks and the JSON project and coin stores. Signed revisions use the existing root. It checks refusal of replay, a different owner and a modified signed record.
- **Participation.** A hint tells Studio where to look for an output. The [hint handler](../backend/src/platform.rs) rebuilds the state and checks the outpoint, unspent status and covenant binding through the synthetic chain. The test measures unique hints and retries of the same observation separately. Hints neither sign nor submit a game transaction.
- **Listing registration.** A separate [registration path](../backend/src/event_listings.rs) checks pinned listing and vault scripts, the submitted source and matching synthetic genesis evidence before writing PostgreSQL. The benchmark prepares unsigned plans ahead of this stage. It checks refusal of a mismatched covenant ID. Concurrent identical registrations must succeed. It also attempts to reuse a listing ID with a different title.
- **Following a game.** The driver exercises listing selection and unsigned spawn preparation, then verifies stored observation proofs after the simulated coin moves. A final mixed stage interleaves 16 signed revisions, 16 participant observations and 32 lookup and proof reads. None of these steps establishes real node acceptance, settlement or finality.

## Measured workload

Each trial starts fresh. A two-thread Tokio runtime uses two logical CPUs at low scheduling priority. PostgreSQL 16 runs on the same host with 64 MiB shared buffers and the normal 16-connection application pool. Compiler parallelism defaults to four children. Inputs are small, one-contract projects with one integer field and a manifest. There is one warm-up project and one initial listing. The synthetic listing catalog adds 1,000 historical rows of realistic JSON size. They are for query and deserialization cost only, without any claim to a valid source proof. The separate PostgreSQL observation table starts the spawn stage with 100,000 synthetic historical records.

The driver submits bounded batches. Width means the maximum number of in-flight operations per batch. Within each stage, latency runs from scheduling to handler completion. Dispatch delay measures how long the task waited for a worker to start. Successful throughput includes batch boundaries and excludes deliberate negative controls. Small stages have coarse tail estimates. Results are laboratory observations. They cannot establish a maximum user count or an external request rate.

Three trials per version ran in paired order, alternating which version ran first. Rates and percentiles are the median of each trial’s measurement. Stage counts below are totals over three trials per version. Times are milliseconds. Dispatch is the candidate p95 task start delay. It does not measure PostgreSQL lock wait or compiler queue time.

| Stage | Width | Attempts per version | R18 OK/s | Candidate OK/s | R18 p95 | Candidate p50 | p95 | p99 | Dispatch |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Publish | 1 | 96 | 209.5 | 216.5 | 5.929 | 4.480 | 5.916 | 6.271 | 0.082 |
| Publish | 4 | 96 | 275.8 | 291.8 | 16.870 | 9.691 | 15.459 | 16.843 | 1.427 |
| Publish | 16 | 96 | 207.6 | 225.8 | 82.224 | 45.235 | 70.308 | 73.504 | 6.907 |
| Edit | 1 | 96 | 127.6 | 136.9 | 9.600 | 7.088 | 8.489 | 8.902 | 0.088 |
| Edit | 4 | 96 | 185.6 | 199.4 | 23.196 | 14.463 | 23.002 | 23.453 | 1.277 |
| Edit | 16 | 96 | 209.1 | 218.5 | 77.171 | 48.645 | 72.786 | 74.729 | 25.426 |
| New hint | 16 | 288 | 990.9 | 1,024.6 | 16.267 | 7.802 | 15.896 | 17.934 | 3.442 |
| Retry hint | 16 | 288 | 851.2 | 11,477.0 | 21.062 | 0.757 | 1.710 | 1.863 | 1.377 |
| Register | 1 | 24 | 12.3 | 34.4 | 92.317 | 27.566 | 33.301 | 33.301 | 0.036 |
| Register | 4 | 24 | 20.3 | 70.0 | 207.238 | 51.469 | 58.502 | 58.502 | 1.126 |
| Prepare spawn | 4 | 96 | 37.8 | 1,221.4 | 112.443 | 2.240 | 5.071 | 5.728 | 0.247 |
| Read proof | 16 | 576 | 7,263.1 | 8,493.1 | 8.794 | 0.440 | 5.452 | 14.271 | 0.404 |
| Mixed | 8 | 192 | 67.1 | 588.0 | 130.136 | 5.980 | 13.530 | 17.047 | 5.269 |

Both builds returned success for all 2,064 timed operations per version. Negative controls are outside the timed totals.

| Whole process per trial | R18 | Candidate |
| --- | ---: | ---: |
| Elapsed seconds, median | 5.87 | 3.02 |
| Application CPU seconds, median | 5.98 | 2.09 |
| Cores used, median | 1.03 | 0.69 |
| Application RSS, peak MiB | 164.34 | 85.01 |
| Database clients, sampled peak | 16 | 16 |
| Active database clients, sampled peak | 2 | 3 |
| Waiting for locks, sampled peak | 0 | 0 |

Whole-process timing includes synthetic setup, compiler warm-up and correctness checks. CPU includes compiler children and excludes PostgreSQL. Application RSS excludes the compiler and PostgreSQL. Process samples were spaced by at least 10 ms and database samples by at least 25 ms. Short spikes can be missed.

### Correctness and cost

- In every trial, 97 projects and 193 total revisions were visible after the initial edit stages. A repeated observation previously filled all 64 history slots for one participant. The candidate kept one entry. After the mixed stage the original project reached revision 17 with 113 indexed coins including the original root.
- A title conflict on the same listing ID returned HTTP 200 on the baseline, despite retaining the original database row. The candidate returned HTTP 409. Identical concurrent retries still succeeded. A separate transactional test verified that an incompatible pre-existing source leaves no newly inserted listing and preserves the earlier proof.
- PostgreSQL statement counters showed 23 full catalog reads returning a median of 18,177 rows per baseline trial. The candidate made three explicit reads returning 2,018 rows, at initialization, after seeding and on final reload. None came from the individual registrations. `EXPLAIN ANALYZE` used the existing primary key indexes for a single listing and an observation lookup. A full ordered reload still sorts the catalog. The remaining explicit reload cost will grow with catalog size.
- Every trial retained 1,017 listings, 17 linked sources and 100,032 observation records across a controlled database restart. This check compares row counts and average serialized listing size. It does not cover crash consistency of the Studio file store.
- The largest differences were in repeated work. Registration at width four ranged from 19.5–20.5 successes/s on the baseline and 58.3–71.5 on the candidate. Preparing a spawn previously decoded unrelated vaults. Its p95 fell from 112.443 ms to 5.071 ms. The mixed batch saw less waiting for a worker, with p95 dispatch falling from 98.533 ms to 5.269 ms.
- The standalone publication and edit changes were smaller. At width four the publication ranges overlapped. Edit p95 dispatch at width 16 still reached 25.426 ms. Proof reads reached all 16 pool slots in completion samples. Their p99 rose from 13.457 ms to 14.271 ms. These short trials do not establish a sustained throughput limit or show that adding database connections would help.

## What changed

- New root checks require the binding read to succeed even for an output described as plain. An unavailable binding service returns a retryable failure. Already recorded events stay readable.
- Repeating the exact same participant hint no longer appends a duplicate history entry, rewrites the coin store or invalidates shared reads. The chain checks still run first. A normal edit uses a shared snapshot for the initial coin lookup.
- A listing and its compiled-source proof now commit in one transaction. Repeating an identical registration reuses the recorded proof. Conflicting metadata is refused. The existing explicit source attachment endpoint still verifies the script before any update.
- The registration path reuses its own freshly compiled open and closed scripts. It still independently compiles the submitted source. An in-process lock serializes startup reloads and local commits, and a successful commit updates only the affected cache row. Targeted lookups retain the complete original-owner check for the kind and avoid decoding unrelated vaults.
- No migration or additional index is required. Startup still loads the full catalog. Another process writing directly to the database would require an explicit reload or a coordinated invalidation mechanism. The file-backed Studio stores still serialize writes and rewrite a snapshot for a new observation or revision. The test has no independent cache replicas.

## Reproduce safely

Use an isolated network namespace with no external interfaces, two available logical CPUs and an unprivileged user. Preinstall the locked Rust dependencies, the pinned compiler and PostgreSQL 16. Put the pinned `event_listing` and `listing_vault` registry entries and an empty `kinds` array in a local fixture JSON file. Include the two referenced files `sources/event_listing.sil` and `sources/listing_vault_v8.sil` beside it. Set `SILVERC_PATH` and `COVEX_EVENT_TEMPLATE_REGISTRY` to those local fixtures. Start with a clean environment. Never point the test at a running deployment, existing database or wallet.

Run this example from `backend`. It creates a new, private data directory. The socket guard, explicit opt-in and empty-catalog check are intentional. The test is ignored in the default suite.

```bash
set -euo pipefail
umask 077
TMPDIR="$(mktemp -d)"
export TMPDIR
lab="$(mktemp -d "$TMPDIR/event-lab-XXXXXX")"
export COVEX_EVENT_BENCH_SOCKET="$lab"
export COVEX_CHESS_TABLE_REGISTRY="$lab/no-chess-registry"
printf test > "$lab/fixture-only"
initdb -U covex_lab -D "$lab/pg" --auth-local=trust --auth-host=reject --locale=C -E UTF8
pg_ctl -D "$lab/pg" -l "$lab/pg.log" -o "-h '' -p 58519 -k $lab -c max_connections=35 -c shared_buffers=64MB" -w start
trap 'pg_ctl -D "$lab/pg" -m fast -w stop' EXIT
createdb -h "$lab" -p 58519 -U covex_lab fixture
cargo test --release --locked --offline --bin covex-backend -- \
  --ignored --exact platform::tests::event_capacity::handler_capacity --nocapture --test-threads=1
```

[The test](../backend/src/event_capacity.rs) prints one JSON metric per stage. The arrays contain p50, p95, p99 and maximum in microseconds. The pool figure samples checked-out connections at operation completion. For database diagnostics, enable `pg_stat_statements` at startup in this disposable cluster, create the extension before the benchmark and inspect the statement totals afterward. Repeat on a new cluster for each trial. The local PostgreSQL data directory contains synthetic records and should be kept separate from real data.

The exercise excludes HTTP and TLS overhead, browser signing or approval time, large source bundles, RPC network latency, external consumers, sustained subscriptions, real game joins, event deadlines, on-chain settlement and production contention. A fresh-store restart check does not demonstrate high availability.
