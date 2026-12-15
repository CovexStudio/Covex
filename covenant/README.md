# Covenant checks

Scripts in this folder stand a covenant up against a Kaspa node you run. They are not part of the website. `cargo test` does not run them. Each one is ignored until a person starts it.

Two rules:

1. Mainnet only. Nothing here talks to a testnet node.
2. Manual only. There is no timer. A run moves KAS only when a person starts it.

| File | What it is |
|---|---|
| `tui.sh` | Menu for the checks, the wallet choice, a dry run, and the latest receipt. |
| `run-mainnet-test.sh` | The runner that menu calls. It checks node sync, then runs one ignored test. |
| `onchain_mainnet.rs` | Hashlock check. |
| `onchain_suite.rs` | Singlesig, timelock, relative timelock, multisig, hashlock, deadman, an outcome select, and a shared settlement. The same file can sweep coins already at a script when that script is supplied. |
| `onchain_kip10.rs` | Output binding. A spend that pays a different script, or adds a second output, is rejected. |
| `onchain_deploy_only.rs` | Hashlock deploy that writes a recovery kit and stops. The coin stays at the script. |
| `onchain_family_a.rs` | Timed release, inheritance, a second key after a relative lock, vesting, a payment the sender can still revoke, and a refund after an absolute or a relative lock. |
| `onchain_family_b.rs` | Commit and reveal: a selector, equivocation, a routed hashlock, a keyless claim, and a 2-of-3 sum. |
| `node-health.sh` | Node health. A blank line is a failure. |
| `receipts/` | One JSON receipt per run. Gitignored. |

The Rust files are compiled into the backend tests through `#[path]` in `backend/src/covenant_builder.rs`. They are not part of the running API.

Keys are not in this repository. The machine that runs the checks reads them from an env file that is not committed. The runner refuses a key whose address is not one of the two dev addresses in `dev_wallets.rs`.

A dry run checks the wiring and does not broadcast. A real run is a separate step. Receipts record each accepted transaction id.

`bash scripts/check-covenant-tui-filters.sh` fails if a menu filter names no test. `cargo test` exits 0 when a filter matches nothing, and that would look like a run that never happened.

## Env

| Var | Meaning |
|---|---|
| `COVEX_DEV_WALLET_1_KEY`, `COVEX_DEV_WALLET_2_KEY` | 64 hex characters, or the `_KEY_FILE` path. Not committed. |
| `COVEX_ONCHAIN_TEST_ACK` | Must be `yes-run-onchain-tests`. |
| `COVEX_ONCHAIN_TEST_MAINNET_ACK` | Must be `i-understand-this-spends-real-kas`. |
| `KASPA_WRPC_URL_MAINNET` | Node socket. If unset, the runner uses the backend service env. It does not guess a node. Do not point it at the peer port. |
| `COVEX_ONCHAIN_RECEIPT_DIR` | Receipt directory. Default `covenant/receipts/`. |
