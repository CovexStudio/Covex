# Production health checks

Check from outside the edge and at the origin. Read only the fields needed for health reports.

| Signal | Release criterion | If it fails |
| --- | --- | --- |
| HTTPS | Both site and wallet return 200 with valid public certificates. Build documents identify the paired revisions and compatible protocol. | Compare origin and edge, then the entry JS digest and service worker revision. Allow for the file cache. |
| Backend | Both `https://api.covex.studio/health` and `https://covex.studio/api/health` report the expected revision, mainnet, readiness, enabled covenants and configured wRPC. | Compare the systemd process executable to the recorded release digest. Read sanitized error counts. |
| Chain | `/status` reports a connected, advancing mainnet tip without a stalled flag or DAA lag. Direct node server info reports mainnet, synchronization and the UTXO index. | Pause rollout on mismatch. Never switch networks to get a green result. |
| WebSocket | A read-only upgrade to the site's API socket succeeds. | Check Nginx routing and the backend separately. |
| Wallet | Hosted entry script and service worker revisions match, embedded copy matches the deployed wallet, first launch renders. | Compare responses from a fresh and cached browser before invalidating anything. |
| Resources | Track memory, free space, CPU, service restarts, kernel OOM counts and timer outcomes by unit. | Attribute pressure to the actual cgroup. Leave other applications under their own operators' control. |

The backend uses systemd restart supervision. Disk checks and state backups have scheduled services. A successful job does not demonstrate that failure notifications reached an operator. At inspection the alert delivery history included HTTP 401. The operator should validate the configured notification destination and authorization separately. No notification credentials are part of the application release.

Record elapsed observation time with each report. Short release checks cannot establish an uptime percentage or rule out long-term memory growth.

## Mainnet write policy v1

The live status object names `covex.chain-observation.v1` under `node_sync.mainnet.submit_policy`. Inspect `submit_ready` separately from transport connectivity. The gate covers the mainnet server relay, bound submit handoff, prepared wallet deployments, prepared wallet spends and market settlement relay. It grants no authority to enable a feature or sign a transaction.

| Observation | Limit and response |
| --- | --- |
| Node identity | The pinned node must report mainnet, synchronized and UTXO indexed. The crawler checks server info on its first pass and at intervals of at least 30 seconds. It repeats after disconnect. A server info read has a 5 second timeout. |
| Progress | Require two connected observations with an advancing positive tip on startup and after a gap, disconnect or regression. Stop at 180 seconds without a successful DAG read, above 600 seconds without a tip change or on a clock regression. |
| Index | Require a positive scan point no higher than the tip. Stop above 20,000 DAA behind, or after more than 300 seconds without scan progress when the gap exceeds 2,000 DAA. |
| Prepared P2SH inputs | At preparation and before relay, require a fresh mainnet server check and one address UTXO query with an 8 second timeout. Match every input once by transaction, output index, script, amount, DAA and coinbase status. Sessions expire at 600 seconds. Reopen review after a change. |
| Local work | Reading a saved record, exporting a project and checking a script locally remain available. A financial action requires its independent capability, fee and approval checks. |

A pre-dispatch chain refusal says “No transaction submitted.” The generic and covenant relays return HTTP 400. The legacy P2SH endpoints return HTTP 200 with a negative JSON verdict. A timeout after dispatch, an unexpected identifier, a contradictory acceptance or a malformed refusal leaves the transaction unresolved. Keep its input reservation and reconcile before doing anything else.

## Local operating measurements

Use a private working directory and an existing read-only database role. Capture status at the origin and use the exact backend commit from the independently approved release. Do not copy raw reports or connection strings into incidents.

```bash
umask 077
work=$(mktemp -d)
curl --fail --silent --show-error --max-time 5 http://127.0.0.1:3006/status > "$work/status.json"
psql -XAtq -v ON_ERROR_STOP=1 -f deploy/server/operation_queue.sql > "$work/queue.json"
python3 deploy/server/operation_report.py --status "$work/status.json" \
  --outbox "$work/queue.json" --expected-commit "$REVIEWED_BACKEND_COMMIT" \
  --volume /srv/covex
```

The report exposes allow-listed counts, ages, headroom and the result of a commit comparison. It exits 1 on an alert and 2 for missing, invalid, future or stale measurements. Use a fresh pair of samples within 180 seconds. Only the aggregate report may be shared. Remove private input files after use. This check is independent of release approval and artifact verification.

| Observation | Operator threshold |
| --- | --- |
| Compiler | Compare two samples five minutes apart within the same process lifetime. Investigate any increase in `compile_unavailable_total` or a full queue. Track `compile_refused_total` separately for compiler diagnostics. The gauges cover the shared HTTP compile slots and waiters. |
| Submission | Escalate each increase in `relay_unknown_total` immediately. It counts legacy relay timeouts and bound-helper unknown outcomes. Client-side lost replies require local wallet reconciliation too. |
| Settlement | `worker_backlog` counts all unfinished market outbox rows. Any `reconcile_required` or oldest pending age of at least 900 seconds needs review. The age starts at creation so retries cannot reset it. |
| Resources | Review below 20 percent free space. Pause rollout below 10 percent. Preserve rollback and backup files. Check each separate data volume. |
| Release | A commit mismatch stops rollout. Compare the site, wallet, compiler, helper binaries and recovery against the verified release set. |

Process counters reset at restart. A short sample cannot establish steady-state performance. Check the watchdog and release procedures in the [operations runbook](OPERATIONS_RUNBOOK.md).
