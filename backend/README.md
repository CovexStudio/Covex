# Backend

`covex-backend` is the Rust service behind `api.covex.studio` and `covex.studio/api`. Axum, Postgres, and a mainnet node over wRPC. It compiles SilverScript, stores events and their sites, indexes coins, and returns unsigned transactions. It does not sign.

This directory is the source of the running service, sha256 prefix `57b26945`. All 184 routes that build registers are registered here.

```mermaid
flowchart LR
  P["covex.studio and event sites"] --> R["axum router<br/>src/main.rs"]
  R --> C["Compile and check<br/>compiler, argent, contract_abi,<br/>covenant_exec, toccata_oracle"]
  R --> B["Unsigned plans<br/>covenant_builder, silverscript_spend,<br/>genesis_plan, covex_games"]
  R --> S["Submit a signed transaction<br/>broadcast, covenant_node_submit, bound_submit"]
  R --> I["Index and Explore<br/>indexer, crawler, chain_discovery,<br/>explore_allowlist, removed_pages"]
  R --> T["Studio and event sites<br/>platform, studio_ws, site_data,<br/>site_history, site_live, site_share, chat"]
  R --> M2["Claims, waiting spends, tiers<br/>covenant_claim, pending_spend,<br/>pricing, payment_verifier, tier_intent"]
  C --> X["silverc, argentc,<br/>toccata-exec"]
  S --> N["Kaspa node"]
  I --> N
  I --> D[("Postgres")]
  T --> D
  M2 --> D
```

Boot refuses a non-empty `COVEX_ORACLE_KEY`, `REFEREE_KEY`, or `COVEX_REQUIRE_ORACLE_SIGNING`. A blank value is treated as unset. A `KASPA_NETWORK` value other than mainnet refuses boot. Both checks run before the database opens. The predicates are `offending_signing_key_var` and `non_mainnet_network` in `src/main.rs`.

| Job | Where |
|---|---|
| Compile | `src/compiler.rs` writes the source and runs the pinned `silverc`. `src/argent.rs` lowers an experimental Argent application to SilverScript first. `src/contract_abi.rs` is the contract object a page reads. |
| Engine runs | `src/covenant_exec.rs` (`POST /covenant/exec`) and `src/toccata_oracle.rs` run the script engine from `toccata-engine/`, or the binary named by `COVEX_TOCCATA_EXEC`. A run does not broadcast. |
| Unsigned plans | `src/covenant_builder.rs` (redeem scripts, `prepare-deploy`, `submit-deploy`), `src/silverscript_spend.rs` (spend plan for a compiled lock), `src/genesis_plan.rs`, `src/covex_games.rs`, `src/chess_tables.rs`. |
| Submit | `src/broadcast.rs` relays a transaction a wallet already signed (`/broadcast`, `/covenant/broadcast`). `src/covenant_node_submit.rs` decides whether a signed version 1 covenant transaction may go to the node. `src/bound_submit.rs` hands it to the `covex-submit-tx` helper. |
| Index and Explore | `src/indexer.rs`, `src/crawler.rs`, `src/chain_discovery.rs`, `src/db.rs`, `src/balance_refresher.rs`, `src/genesis_record.rs`. `src/explore_allowlist.rs` lists only events that went through the normal flow and still hold KAS. `src/removed_pages.rs` lists pages Covex no longer shows. |
| Studio and event sites | `src/platform.rs` (the `/platform/` routes: digest, challenge, publish, uploads, covers, cards), `src/studio_ws.rs` (server workspaces per wallet), `src/site_data.rs` (public HTTPS JSON sources for sites and covers, GET only), `src/site_history.rs`, `src/site_live.rs` (`/ws/site/:id`), `src/site_share.rs` (share cards), `src/chat.rs`. |
| Claims and shared signing | `src/covenant_claim.rs` records a proven link between a wallet and a coin made elsewhere. `src/pending_spend.rs` keeps a partly signed spend so the other signers can find it. Neither holds a key. |
| Opcode names | `src/disassembler.rs`. The same bytes in the browser are `frontend/src/lib/redeemer/covenantRedeemer.js`. `src/decompiler.rs` reads a script back. |
| What the site charges | `src/pricing.rs`, `src/payment_verifier.rs`, `src/ledger.rs`, `src/tier_intent.rs` (a tier paid from any Kaspa wallet, for any address). This is the paid tier. It is not a spend of a covenant coin. |
| Wallet transactions, graded | `src/wallet_send_fixture.rs`, `src/wallet_covenant_fixture.rs`, and `src/wallet_deploy_fixture.rs` run Kaspa's script engine on transactions the wallet library built. The engine does not hold the key. |

`toccata-engine/` is the crate `covex-toccata-engine`, pinned to rusty-kaspa v2.0.1, with its own lock. This lock and v2.0.1 disagree on `js-sys`, so the crate stays separate.

## Build and test

```bash
cargo build --locked
cargo test --locked
```

Use a disposable local PostgreSQL database for `DATABASE_URL` and an isolated network for tests. Set `SILVERC_PATH` to the absolute path of the pinned compiler. The lineage and winner payout fixtures verify the compiler digest before invoking it. Capability fixtures also require `COVEX_TOCCATA_EXEC` to point to a local test build of the engine.

```bash
cargo build --manifest-path toccata-engine/Cargo.toml --locked --bin toccata-exec
export COVEX_TOCCATA_EXEC="$PWD/toccata-engine/target/debug/toccata-exec"
cargo test --manifest-path toccata-engine/Cargo.toml --locked
cargo test --locked --bin covex-backend capability_fixture::
```

Some tests read fixtures that are not in this repository and compile only with `RUSTFLAGS="--cfg covex_private_sources"`.

Copy `.env.example` to `.env`. The example has names, not production passwords. Point `KASPA_WRPC_URL` at a mainnet node you run. The long runbook is [docs/HANDBOOK.md](../docs/HANDBOOK.md).

## Local script checks and transaction review

The source build includes `equal-inputs` and `joined-inputs` for unsigned examples. The legacy `estimate-compute` command measures a synthetic input. Use only invented public test values on its command line. The API uses the separate meter over standard input to measure an actual completed preview. See [runtime pairing](../docs/runtime-pair.md) for executable checks.

A version 1 covenant plan for an external transaction requires a positive input and explicit outputs. This adapter supports output index zero only. The preview reports the input, total outputs and remaining fee as decimal strings in sompi. A zero-fee calculation is diagnostic only. Review the derived genesis ID before continuing. A conflicting explicit output binding stops the preview.

The probe command `covenant-continue-plan` is socket-free. The separate continuation command requires an external approval over the exact plan. It reads a 32-byte x-only public key followed by a 64-byte signature from standard input and requires EOF. Missing or invalid approval stops the operation before a connection opens. Never supply a private key. The offline checks exercise refusal and use no real funds.
