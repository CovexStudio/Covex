# Covex production architecture

Observed on December 18, 2026. Recheck the public version documents and network before a release. Exact host paths and the restore manifest are in the operator workspace.

| Boundary | Responsibility | Evidence to check |
| --- | --- | --- |
| covex.studio | Nginx serves generated route shells and a Vite React app. Same-origin API and WebSocket requests reach the Rust backend. Some pool and raffle paths have separate services. | `/build-info.json`, `/release.json`, initial HTML and referenced asset hashes |
| wallet.covex.studio | Independently released wallet shell and service worker. Wallet-controlled signing, local encrypted storage and an approval UI. The extension is a separate build. | `/build-info.json`, script query hash, service worker, protocol version |
| api.covex.studio | Axum with Tokio and SQLx behind the proxy. The service reads network settings, tracks node state, compiles scripts, checks spends against node data and relays approved transactions. | `/health`, `/status`, site `/api/ws` |
| Data | PostgreSQL 18, application schema with 38 tables and 32 recorded migrations at inspection. The node has its own persistent indexed state. | Compare migration versions before binary promotion. This release requires no schema migration. |
| Kaspa | Synchronized mainnet Rusty Kaspa 2.1.0, UTXO index, local Borsh wRPC for Covex and local gRPC for diagnostics. | Compare direct server info to API network, tip and synchronization flags. |
| External data | Pools, raffle, payout and keeper processes have independent lifecycles. | Keep these processes separate from site and wallet releases. |

The observed production runtime uses systemd for the backend and Kaspa node. No PM2 or Docker workload was needed for this release. Node 22 builds static files. Public TLS terminates through the edge and Nginx handles origin routing. Open file caching can retain an earlier file for 30 seconds.

## Source and trust boundaries

- `frontend/src/App.jsx` registers the routes. `pages`, `components` and `sites` contain Studio, discovery, games, editor and event flows. Run `python3 scripts/inventory-phase1.py` from the repository with the wallet checkout adjacent to it for a JSON inventory.
- The frontend lockfile pins React 19.2.8, Vite 8.2.0, React Router 7.18.2, OneKey Kaspa WASM 1.0.2 and Noble Curves 1.8.1. Check the lockfile again on upgrades. The VM's native consensus library is separate from the browser SDK.
- `backend/src/compiler.rs` invokes the configured SilverScript executable. The observed compiler accepts the 0.1.0 language pragma. The executable has no usable version flag. Match its SHA-256 with the operator manifest. [Capability matrix](kaspa-capability-matrix.md) and [covenant checks](covenant-support.md) distinguish compilation, execution and relay.
- `frontend/src/wallet` and `wallet/web` are shared with Covex-Wallet. Hosted and extension transports retain a distinct permission boundary. Short-lived browser request state, account identity and outpoint reservations are separate from persisted chain data. See [wallet signing](wallet-signing.md) and [transaction lifecycle](transaction-lifecycle.md).
- Read `KASPA_NETWORK`, `KASPA_WRPC_URL`, `SILVERC_PATH`, `KASPA_ZK_PRECOMPILE_ENABLED` and `BIND_ADDR` through the relevant service configuration. Never include private endpoints, runtime secrets or wallet material in client builds or release metadata.

## Project and portfolio boundaries

[Studio projects](studio-projects.md) pair public spending rules with page designs. The editor keeps in-progress state in this tab. The Test view sends synthetic scenarios for execution and does not ask a wallet to sign. UI previews can illustrate an application state without changing the state of a real output.

The portfolio reads `GET /address/{addr}` on the API. Supply the network and a nonnegative offset. Each response covers at most 100 covenants and any summary marked `summary_scope: page` describes only those rows. The list filters the loaded page locally. A failed read is unavailable until a successful retry. My covenants separates local records from creator workspaces for the current address. A saved deposit amount describes the record at creation time. Check the outpoint before relying on its current value.
