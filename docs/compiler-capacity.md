# SilverScript compilation capacity

## Admission and recovery

The editor, script execution and scenario simulation use the same per-process admission budget. `/covenant/exec` also acquires a permit before running its existing execution path. These controls are independent of request rate limiting. The [HTTP implementation](../backend/src/main.rs) reads the visitor from the existing trusted proxy policy. A single known visitor can hold up to three of four slots. Requests without an attributable visitor still share the global limit.

| Limit | Default behavior |
| --- | --- |
| `COVEX_COMPILE_CONCURRENCY` | Four active jobs per process. Read once and clamp to 1 through 16. |
| HTTP waiting | At most twice the active limit, with one two-second deadline covering visitor and global acquisition together. |
| Child processes | The same active limit across **all** [silverc invocations](../backend/src/compiler.rs), including template, listing and claim code outside the HTTP queue. Up to four times that limit can wait for an overlapping child to finish for at most 200 ms. |
| Child time | 15 seconds per silverc invocation, followed by kill and wait on timeout. |
| Linux child resources | 256 MiB virtual address space, 8 MiB per output file and core dumps disabled through `/usr/bin/prlimit`. |
| Artifact read | At most 8 MiB plus one overflow detection byte, even on other platforms. Compiler diagnostic reads stop after 8 KiB. |

Waiting for a busy visitor consumes no global execution permit. When the waiting room fills, an immediately free permit remains available to a different visitor. Cancelling a waiter returns its slots. The compiler handler owns a request-specific lease. Dropping that future tells its SilverScript or Argent worker to stop. A blocked worker checks before launching a child and at each child poll, normally every 1 to 5 ms, then kills and reaps a cancelled child before freeing its permits. It also checks before parsing an artifact and before assembling the preview. In-process work already executing, the direct-child pool wait and operating system scheduling can delay cleanup. The lease belongs only to that request. Other visitors and simultaneous drafts cannot cancel each other through a shared source hash. Cancellation depends on the server observing a dropped future. A browser abort or a proxy timeout may not propagate immediately. All compiled paths use private per-invocation directories and clear the child's inherited environment before launching the configured executable. The argument file, source, artifact and diagnostic log are removed on normal and error returns. Compiler hashing and preview ABI construction remain inside the blocking worker budget. A latest-compiler request for legacy Covex DSL is refused with guidance to select the pinned compiler. This prevents a pinned result from being labelled as a different release.

Argent has an additional 20-second lowering budget. Each invocation exclusively creates a separate random directory, mode 0700 on Unix. Its owner removes only that invocation’s generated files on exit. The backend reads at most 8 MiB of manifest data and 8 MiB of generated actor source in total. The browser still receives a sanitized compiler diagnostic on source errors. The service log records the rejection without the diagnostic text. The SilverScript virtual-memory ceiling applies to silverc, independently of this separate lowering stage.

Both [simulator modes](scenario-transactions.md) use the configured native executable, an empty child environment, bounded diagnostics and kill-on-drop. Missing configuration never triggers a Cargo build. A single eight-second execution deadline covers the current transaction and any selected parent. Admission and execution failures return HTTP 503 with result `unavailable`. Overload has reason `busy` and deadline expiry has reason `timeout`. Neither is a failed script verdict.

A four-child limit gives a maximum of 1 GiB of aggregate compiler virtual address space on Linux. Account separately for the backend, data structures, response serialization, the engine and other services. The maximum setting of 16 could exhaust a 4 GiB backend cgroup. Keep four unless new isolated measurements justify a different budget. Budget is per process and per invocation. Multi-step requests and experimental Argent lowering have additional work. These are service limits, independent of [consensus and policy](kaspa-capability-matrix.md).

## API and operator guidance

A full queue or a busy compiler returns HTTP 503 on `POST /api/compile`. One example of an existing compatible response is shown below.

```json
{"success":false,"error":"compiler busy, try again shortly"}
```

Preserve the draft and offer retry after a short delay. A 429 indicates request rate limiting. A 400 with `compiler_message` may indicate a source error, child deadline or resource ceiling. Never turn a compile retry into a wallet request or broadcast. A successful preview still reports unchecked execution. Verify the engine result separately.

Check that the configured `SILVERC_PATH` resolves to the intended compiler and that the Linux service can execute `/usr/bin/prlimit`. Missing launcher or binary returns unavailable. The [resource guard](../backend/src/compiler_limits.rs) limits the compiler process. It is not a filesystem sandbox. Preserve the existing service account, private temporary storage and host isolation.

Only the installed primary compiler's SHA-256 digest is cached. Unix checks the open file's device, inode, length, modification and change timestamps including nanoseconds. A changed identity causes a new streaming hash. The latest opt-in compiler keeps its explicit digest check. No compiled response, constructor, source, diagnostic or user-specific result is shared between requests. Deploy compiler upgrades atomically, restart the affected backend and check the reported digest against release records.

## Isolated reproduction

Use the pinned compiler with local Cargo dependencies already available. From the repository root run the following commands.

```bash
export SILVERC_PATH="$(command -v silverc)"
sha256sum "$SILVERC_PATH"
cargo test --locked --offline --manifest-path backend/Cargo.toml --bin covex-backend -- compiler:: compile_visitor_slot compile_handler
python3 scripts/capacity-compiler.py
```

The [benchmark](../scripts/capacity-compiler.py) compiles the release test executable offline, then runs the in-process compile handler with no listening socket, production configuration, database, external calls or transaction submission. Each accepted request checks the pinned digest, exact reference bytecode and unchecked execution status. The four public fixture families cover single signatures, hash locks, hash-time locks and channels. Workloads use fresh test processes with four runtime threads, four compiler slots, distinct private temporary directories and no visitor attribution.

The harness samples Linux process RSS approximately every millisecond. Compiler RSS includes only children that have executed the compiler. Peaks can miss short spikes and count shared pages more than once. Total RSS is the largest simultaneous sampled sum. It need not equal the sum of the two individual peaks. Timing excludes the build, startup, network, JSON transport and browser. Rates count accepted compiles only. A 32-way burst tests overload behavior, not sustainable throughput.

## Local results on 18 December 2026

Six paired release-test runs on Linux WSL2 used the workloads above with silverc SHA-256 `1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f`. The baseline used commit `09357c9` plus the same test harness. The revised runs included the bounded HTTP queue, isolated child limits and executable digest cache. A later 200 ms grace period for overlapping direct callers was tested separately. The handler-only benchmark does not include that contention case.

| Workers | Version | Verified / sent | Busy | Compiles/s | p50 ms | p95 ms | Peak total RSS MiB |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | Baseline | 32 / 32 | 0 | 36.8 | 26.7 | 36.0 | 28.7 |
| 1 | Revised | 32 / 32 | 0 | 66.2 | 15.5 | 18.5 | 20.6 |
| 4 | Baseline | 64 / 64 | 0 | 115.2 | 32.6 | 47.9 | 72.4 |
| 4 | Revised | 64 / 64 | 0 | 263.3 | 13.9 | 27.0 | 35.0 |
| 32 | Baseline | 32 / 32 | 0 | 133.8 | 125.3 | 231.9 | 75.0 |
| 32 | Revised | 12 / 32 | 20 | 292.0 | 23.5 | 40.5 | 34.0 |

Each column shows the median of the six run-level values. Every four-worker run verified all 64 submitted scripts. Every revised 32-way burst accepted four active and eight queued jobs and returned busy for the remaining 20. The burst throughput reflects a smaller admitted batch. It cannot be used to project sustained capacity or site traffic. Local build activity and WSL scheduling affected timing. No production endpoint was load tested.

The final guard, including the direct-caller grace period, passed three consecutive 16-thread focused debug runs with 71 tests passed and two ignored. Running the isolated harness again against that debug binary verified 32 of 32 serial jobs, 64 of 64 four-worker jobs and 12 of 32 burst jobs, with the other 20 explicitly busy. The debug timings are excluded from the release comparison.

## Mixed editor workload on 19 December 2026

The [offline runner](../scripts/capacity-compiler-mixed.py) exercises [the editor and simulator handlers](../backend/src/compiler_capacity.rs) directly with a debug test executable. Use Linux with `/proc`, the verified absolute path to the post-Toccata v0 test engine in `COVEX_TOCCATA_EXEC` and Cargo dependencies available offline. From the repository root run

```bash
export SILVERC_PATH="$(command -v silverc)"
python3 scripts/capacity-compiler-mixed.py --seconds 30 --burst
```

### Obsolete requests

A one-second local sleep process substituted for each dependency. The test cancelled the request only after the child had started, then required both disappearance from `/proc` and recovery of the sole permit. Each next request reused that same process-wide capacity. With the new implementation the runner also confirmed no request files remained. Timings are handler cancellation through observed release, with a polling interval of roughly 2 ms.

| Handler | Before, ms | Trial 1, ms | Trial 2, ms |
| --- | ---: | ---: | ---: |
| SilverScript | 1,008 | 7 | 3 |
| Argent lowering | 1,014 | 3 | 2 |
| Single-input simulation | 1,014 | 3 | 3 |
| Transaction simulation | Unmeasured | 3 | 2 |

This tests cancellation and reclamation. It makes no claim about compiling a real Argent source. Separate tests simulate deadline expiry and missing executables, both of which must return no verdict.

### Sustained traffic

Eight concurrent clients submitted fresh 60 KiB drafts or ran v0 single-input and two-input simulations for 30 seconds. Five clients shared one visitor identity and the remaining three used separate identities. Maximum active jobs were four, with three per visitor. Eight different source names and constructor values had distinct, independently precompiled reference bytes. Every draft included a fresh comment and had to match its own reference and remain marked unchecked. Simulations alternated valid and invalid input-count requirements. Two-input tests also checked input index and fees.

| Workload | Verified | Median ms | p95 ms | Maximum ms |
| --- | ---: | ---: | ---: | ---: |
| SilverScript preview | 3,765 | 41.68 | 75.02 | 221.02 |
| Single input | 1,881 | 13.91 | 41.61 | 101.82 |
| Two inputs | 1,882 | 17.62 | 44.94 | 154.87 |

All 7,528 requests completed in 30.038 seconds including drain. The least active client completed 745 requests. Every permit returned. The maximum simultaneous RSS sample for the test process and executed tools was 64,604 KiB, with up to four observed children. Five-millisecond sampling can miss spikes and overcount shared memory. The 32-client burst in a separate process admitted 12 requests and returned 20 busy responses. A fresh four-worker control verified 32 of 32 compiles. The burst and control used the smaller reference fixtures from the original compiler probe.

These results apply only to local WSL2 handler execution. They exclude transport, proxy buffering, browser scheduling and live customer traffic. No cross-request draft cache or request coalescing was introduced. Identical source text can belong to different private projects or select different constructors, compiler binaries, actors and ABI contexts. The per-request admission and cancellation limits preserve isolation without storing submitted material.
