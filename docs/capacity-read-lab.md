# Covex API reads over 30 minutes

An isolated release candidate for `ce836b54` completed **720,000 validated HTTP reads** while holding 10,000 WebSockets open. **2,000 clients were active.** Each active client made one scheduled GET and sent one WebSocket ping every five seconds. The other 8,000 sockets took part in the opening and closing checks.

The driver delivered **399.906 reads/s** across 1,800.424 measured seconds, including the final monitor sample. Overall HTTP p50, p95 and p99 were **1.668, 16.378 and 72.646 ms**. In the slowest 30-second window, 18:00–18:30 into the run, p95 reached 66.720 ms and p99 reached 162.265 ms. The archive cannot establish the cause of that spike.

![Thirty minutes of scheduled HTTP latency and median API memory, with reconnect measurements below](capacity-read-lab/read-lab.svg)

[Sampled observations](capacity-read-lab/observations.json)&emsp;[Chart and validation code](../scripts/capacity/read_report.py)&emsp;[Isolated runner](../scripts/capacity/read_lab.py)

## What the clients exercised

The API, driver and PostgreSQL shared four logical CPUs. The release API ran its stock schema against [100,000 synthetic contracts and one million interleaved historical records](../scripts/capacity-seed.sql). The [activity fixture](../scripts/capacity-activity.sql) marks 25,000 contracts as funded for the listing queries. The network field is a fixture label. No live node, chain transaction or genuine user data was involved.

| GET response checked | Successful reads | p50 ms | p95 ms | p99 ms |
|---|---:|---:|---:|---:|
| Contract ID matches request | 180,000 | 2.110 | 9.711 | 20.136 |
| Contract ID and 11 action records | 180,000 | 1.763 | 8.142 | 18.234 |
| Funded interactive contracts, first 100 | 90,000 | 1.571 | 20.643 | 47.783 |
| Funded indexed contracts, first 100 | 90,000 | 1.631 | 51.853 | 90.926 |
| Contract list, first 25 | 90,000 | 1.265 | 73.490 | 119.280 |
| Historical feed, first 25 | 90,000 | 1.059 | 12.292 | 36.381 |

Clients staggered requests evenly on separate persistent HTTP connections. They rotated through the six reads and reused the same first pages. The [HTTP helpers](../scripts/capacity-benchmark.py) check status, parse JSON and validate IDs, page counts or classes for each route. Latency runs from the scheduled issue time through validation. It includes driver delay, which reached 2.023 ms at p95. Active control ping p95 was 1.178 ms.

The first run returned 19.70 GiB of response bodies over loopback. PostgreSQL recorded 7,107 statements in the contract page query class for 270,000 contract listing requests and no shared block reads in that class. Shared pages and a warm database matter. This comparison cannot predict how many varied, uncached queries the database will handle.

## Connection churn and retained memory

The same process handled two more 10-second runs after every socket was closed and reopened. Each added 4,000 successful reads. Across all three cycles the driver checked **30,000 WebSocket upgrades and greetings** and **788,000 matching numbered pongs**, including two complete socket sweeps per cycle. It observed no unexpected disconnects.

| Run | HTTP p95 ms | API peak MiB | API MiB after 5 s idle | Open descriptors after 5 s |
|---|---:|---:|---:|---:|
| 30 minutes | 16.378 | 175.96 | 175.27 | 23 |
| First reconnect | 46.638 | 181.74 | 181.55 | 21 |
| Second reconnect | 44.930 | 182.27 | 181.97 | 23 |

API resident memory started at 20.55 MiB, reached 115.38 MiB when connected, and had a median of 164.34 MiB during the first window. The final four medians were 175.46, 175.31, 175.31 and 175.44 MiB. The API used 296.08 CPU-seconds in the first run. Across all cycles it reached 12,026 open file descriptors under a lab soft limit of 32,768.

**Memory stayed elevated after disconnect.** After the last 30-second drain, the API retained 181.97 MiB and 23 descriptors. Comparing equal five-second idle readings shows an increase of 6.70 MiB after two reconnects. Longer experiments with repeated churn are needed to distinguish normal allocator retention from continuing growth. Sampling may miss brief peaks and excludes the memory of the driver, database and any proxy.

## Check the archived measurements offline

The archive contains 60 consecutive 30-second windows of 12,000 reads each and one 10-second window for each follow-up. The main chart uses all 60 windows. The table underneath it reports the three runs separately. The memory series uses 3,487 API RSS readings sampled approximately every half second, reduced to one median per window. The two shorter runs each contributed 19 in-window samples.

The release archive retained nearest-rank percentiles and counters. Individual request timings are unavailable. Overall percentiles come directly from the original run and cannot be reconstructed by averaging window percentiles. The public dataset omits host details, absolute timestamps, process identifiers, logs and raw database queries.

Run from the repository root with Python 3.11 or later. These commands use only the standard library, check the dataset and graph, and optionally render a fresh SVG to a new file.

```sh
python3 -I -B scripts/capacity/test_read_lab.py
python3 -I -B scripts/capacity/read_report.py
python3 -I -B scripts/capacity/read_report.py --render read-lab-copy.svg
```

## Run the workload on a local release

Use an unprivileged Linux account with user and network namespaces enabled, iproute2, Python 3.11+ with psutil, PostgreSQL 16 including pg_stat_statements, and the project's cached Rust dependencies. The hard open-file limit must be at least 32,768. Use a disposable machine or development environment with spare capacity. A new run measures the binary you supply. The archived run used the release candidate identified above.

The runner creates a private temporary directory and a fresh PostgreSQL cluster listening on a Unix socket only. It starts the driver and API in a separate loopback-only network namespace with no external routes or inherited server configuration. It checks the binary digest on disk and against the running process, exercises the real API, verifies row counts, then stops the cluster. There is no remote-target option. Leave the existing sample files untouched and choose a new output directory for each run.

The **default smoke profile** uses one logical CPU, 2,048 contracts, 20,480 records, 64 sockets and 40 active clients. Three five-second runs check 120 HTTP reads and 504 numbered ping pairs. Allow at least 2 GiB available memory and 512 MiB temporary disk space. This profile checks the harness and route compatibility.

```sh
cargo build --manifest-path backend/Cargo.toml --release --locked --offline --bin covex-backend
release=$(sha256sum backend/target/release/covex-backend | cut -d' ' -f1)
python3 -I -B scripts/capacity/read_lab.py --smoke --sha256 "$release" --output read-smoke
python3 -I -B scripts/capacity/read_report.py read-smoke
```

The **sustained profile** requires four available logical CPUs, 6,500 MiB available RAM and 6 GiB free temporary disk space. It checks pagination before the first cycle. Launch it deliberately on an isolated machine. The runner stops on response or connection failures, retained descriptors above the guard limits, schedule overrun, or available memory below 5,500 MiB. Each completed run writes an independent JSON dataset and SVG.

```sh
python3 -I -B scripts/capacity/read_lab.py --sustained --sha256 "$release" --output read-sustained
python3 -I -B scripts/capacity/read_report.py read-sustained
```

## Scope of the result

This test gives an observed rate for a specific loopback read mix. It does not establish a safe public traffic ceiling or 10,000 simultaneously active users. It excludes TLS, public ingress, browser rendering, subscriber event delivery, live RPC, signing, settlement and failover. See the separate measurements for [concurrent reads](capacity.md), [event publication](event-capacity.md), [activity writes](capacity-writes.md) and [compilation](compiler-capacity.md).
