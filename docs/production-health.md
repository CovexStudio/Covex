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
