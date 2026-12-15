# Backend

`covex-backend` is the Rust service behind `api.covex.studio`. Axum, Postgres, and a mainnet node over wRPC. It compiles SilverScript, stores the page, indexes coins, and returns an unsigned transaction. It does not sign.

Boot refuses a non-empty `COVEX_ORACLE_KEY`, `REFEREE_KEY`, or `COVEX_REQUIRE_ORACLE_SIGNING`. A blank value is treated as unset. A `KASPA_NETWORK` value other than mainnet refuses boot. Both checks run before the database opens. The predicates are `offending_signing_key_var` and `non_mainnet_network` in `src/main.rs`.

| Job | Where |
|---|---|
| Compile | `src/compiler.rs`. Writes the source and runs `silverc`. |
| Redeem scripts and the unsigned funding transaction | `src/covenant_builder.rs`. |
| Opcode names | `src/disassembler.rs`. The same bytes in the browser are `frontend/src/lib/redeemer/covenantRedeemer.js`. |
| Read a script back | `src/decompiler.rs`. |
| Index | `src/indexer.rs`, `src/crawler.rs`, `src/db.rs`, `src/balance_refresher.rs`. |
| Node | `src/wrpc.rs` talks to the node. `src/broadcast.rs` submits a transaction a wallet already signed. |
| Script engine for a check | `toccata-engine/` is the crate `covex-toccata-engine`, pinned to rusty-kaspa v2.0.1, with its own lock. This lock and v2.0.1 disagree on `js-sys`, so the crate stays separate. `src/toccata_oracle.rs` runs the `toccata-exec` binary from that crate, or the binary named by `COVEX_TOCCATA_EXEC`. That run does not broadcast. |
| Pages and names | `src/covenant_catalog.rs`, `src/ui_generator.rs`, `src/display_name.rs`, `src/attested_name.rs`. |
| What the site charges | `src/pricing.rs`, `src/payment_verifier.rs`, `src/ledger.rs`. This is the paid tier. It is not a spend of a covenant coin. |
| Wallet transactions, graded | `src/wallet_send_fixture.rs`, `src/wallet_covenant_fixture.rs`, and `src/wallet_deploy_fixture.rs` run Kaspa's script engine on transactions the wallet library built. The engine does not hold the key. |

```bash
cargo build
cargo test
```

Copy `.env.example` to `.env`. The example has names, not production passwords. Point `KASPA_WRPC_URL` at a mainnet node you run. The long runbook is [docs/HANDBOOK.md](../docs/HANDBOOK.md).
