# GAP

This is the public gap list for the Covex worktree. It is real markdown. It is not a product claim.

The loop record in the repo is `docs/covenant-lab/GAP.md`. Metrics definitions are `docs/METRICS.md`. The handoff is `SHIP.md` at the repo root. Those three files carry the same Full stack table.

## Full stack

Measured 2026-09-30. Worktree HEAD `099b9214a20aca9e27bf595756827fb38c020264` plus uncommitted edits. Live API `git_commit` `4f2ead8f`, `git_commit_full` `4f2ead8f888840d1cfa2b979dd1feadc13f3d905`. That commit message is `Resolve .k names and subnames through the search resolver.` It descends from `c1147db700c61628487cdfc45d0ea1ff544190b1`. Live still c1147db: NO. `build-info.json` commit is the same SHA and `builtAt` is `2026-09-30T08:55:00.237Z`. Homepage script `/assets/index-CnLcpK_F.js`. `oracle_key_mode` is `removed`. Mainnet `behind_daa` is 0. Nothing in this alignment was installed.

A later frontend install on the same day serves homepage `/assets/index-BrHZah31.js` with `data-pause-mark` set to even, sandbox `/assets/Sandbox-CoUQtLzJ.js`, and studio `/assets/CovenantStudio-B7fiqcCq.js`, which includes `tpl-singlesig-spend`. The API process stays `4f2ead8f888840d1cfa2b979dd1feadc13f3d905`. The table below is the 08:55 measurement.

| Layer | In this worktree | On the public site |
| --- | --- | --- |
| Build | 53 rule ids. 52 compile with production silverc prefix `1548bbdd`. `ticket-draw` is the continuation script. The page states that length and the four compiler refusals. `signature` has an unsigned ABI and bind: `spend.s` (`sig`) and `spend.owner` (`pubkey`). `data-p0-row` is `signature` only after that compile is open. Fund and spend stay open on every id. | Sandbox chunk `/assets/Sandbox-Bq-VJT2y.js` joins the rule-array length to ` rules. Each one compiles on this site.` and includes the token, ticket, and output-binding paragraph. `data-p0-row` is absent. |
| Studio | Four panes. Five kits: hashlock, timelock, htlc, deadman, binary_oracle_select. Palette: 40 inserts, 6 disabled, 7 blocked, 40 parked, 164 executable opcodes with no silverc rule. That palette count is not the Kaspa catalog. Kaspa names 256 opcodes. The engine executes 210. 6 are disabled, 38 are reserved-unknown, and 2 are always-illegal. The singlesig sample binds `Construct the spend` at `tpl-singlesig-spend`. Export omits seed, WIF, mnemonic, and private key fields. | Studio chunk `/assets/CovenantStudio-CKHLvCfa.js` has the authoring bench, the atlas count sentence, and the five kit titles. `Construct the spend` in that chunk is the timelock button. `tpl-singlesig-spend` is absent. `Singlesig sample` is present. |
| Engine | `COVEX_TOCCATA_PREFLIGHT` defaults off. `prepare_spend_handler` returns an unsigned plan. `POST /script/exec` has no witness mode. Oracle `js-sys` 0.3.77 stays off the backend `js-sys` 0.3.92 graph. | The installed process does not call the oracle. |
| Product list | `PRODUCT_DEPLOY_KINDS` is 14 kinds. `conditional_pool` stays off that list. `COVEX_KIP10_BOUND_ENABLED` stays off. Phase 5.3 stays HUMAN-GATED. | The public chunks were not replaced to publish the `signature` row. |
| Indexer | Detail annotation is read-time. No new SQL column. `zk_tags.verified` stays `none`. Metrics names are `docs/METRICS.md`. Live counters are not expected constants. | `/status` returns the live counters for this API commit. |
| Fuzz | `scripts/ci-local.sh` includes `phase54_`. Recorded result: 6 passed, 0 failed, 817 filtered. The sixth test is `phase54_unsigned_prepare_oracle_is_not_a_spend`. Cargo was not re-run for this alignment. ZK fuzz stays HUMAN-GATED. | The backend binary on the box was not replaced for that record. |
| UI | Packs A-H are closed in this worktree. The header here is `nav.site-header` at 76px with `data-pause-mark="even"`. | Homepage chunk contains `Too fast? Pause it.` once and `Resume the DAG.` once. `Protect funds`, `Stay in control`, `See how it works`, `Live DAG`, and `Still DAG` occur zero times. `data-pause-mark` occurs zero times. |

## Pins

- Production kaspad on 167.233.196.66 is v2.1.0 (`01b532e`) as of 2026-09-30. The database version stayed 7. Toccata DAA `474165565`. The rollback copy is `/usr/local/bin/kaspad-2.0.1` (`cfafeb4`).
- Execution oracle: `backend/toccata-engine`, rusty-kaspa v2.0.1, covenants enabled, separate Cargo graph, `js-sys` 0.3.77. That crate was not retargeted to v2.1.0. `OpLeft`, `OpRight`, `Op2Mul`, `Op2Div`, `OpLShift`, and `OpRShift` still return `OpcodeDisabled` in v2.1.0.
- Construction and RPC: `kaspa-txscript` 0.15.0, backend `js-sys` 0.3.92. The graphs are not merged.
- In-tree Atlas: Kaspa names 256 opcodes. The engine executes 210. 6 are disabled (`OpLeft`, `OpRight`, `Op2Mul`, `Op2Div`, `OpLShift`, `OpRShift`), 38 are reserved-unknown, and 2 are always-illegal (`OpVerIf`, `OpVerNotIf`). The executable flag is a status column, not the catalog. This page is not a second opcode list.

## Still open

1. Packs A-H are closed in this worktree. The public homepage has the pause punchlines. `data-pause-mark` is on the served homepage. Push, autodeploy resume, and `COVEX_TOCCATA_PREFLIGHT` on still wait for `UNLOCK_PUSH`, `UNLOCK_AUTODEPLOY`, and `UNLOCK_PREFLIGHT`. `UNLOCK_INSTALL` is required before this worktree replaces the running API.
2. All 53 Build entrypoints still have open fund and spend loops. `signature` ABI and bind are the unsigned plan in this worktree. `data-p0-row` is absent from `/assets/Sandbox-Bq-VJT2y.js`. `POST /script/exec` has no witness mode.
3. Interactive decode stays off for parimutuel, winner-bound, escrow-bound, keep, whitelist, oracle-enforced, ZK chess, and ZK market escrow.
4. Timedecay, the oracle-escrow family, and `conditional_pool` keep their v2 goldens and stay off the product list. `COVEX_KIP10_BOUND_ENABLED` stays off.
5. `prepare_spend_handler` returns an unsigned plan. Flag off does not start the oracle. Flag on runs the redeem in standalone mode, labels that result as not a signed spend, and still sets `exec_verified` false. It does not broadcast.
6. `COVEX_TOCCATA_PREFLIGHT` defaults off. Deploy submit, the parimutuel submit, and `broadcast.rs` sit outside that gate. The installed process does not call the oracle.
7. Phase 5.3 stays HUMAN-GATED. No circuit was built. ZK reject fuzz stays gated. ZK market and ZK chess stay parked.
8. Atlas JSON was not regenerated. In that JSON, multisig `product_deploy_available` and `conditional_pool` `engine_executable` stay false. The deploy button reads `PRODUCT_DEPLOY_KINDS`.
9. Redeem scripts longer than 10,000 bytes stay refused.
10. Redeem, Publish, and Settle are proven for a hosted-wallet singlesig. Other kinds stay on Recover. Market Studio has no HTTP write. The accounting ledger migration is not installed.
11. The Studio starter bench loads five P0 kits. 40 opcodes insert a production silverc contract. 164 executable opcodes stay visible and refuse insert in that old palette count. That count is not the Kaspa catalog. `tpl-singlesig-spend` is in this worktree and absent from `/assets/CovenantStudio-CKHLvCfa.js`. A missing oracle stays a refusal. Preflight off is not exec-verified. Fund and spend stay open.

## UI packs

| Pack | State | Owner of what remains |
| --- | --- | --- |
| A Home cards | Closed in this worktree | Public homepage chunk has the card routes. Live DONE stays no. |
| B Home CTAs | Closed in this worktree | Public homepage chunk has the covenant links. |
| C Explore chrome | Closed in this worktree | None in this worktree. |
| D Claim | Closed in this worktree | None in this worktree. |
| E Event cards | Closed in this worktree | None in this worktree. |
| F Studio bench | Closed in this worktree | Fund and spend loops stay open. `tpl-singlesig-spend` is not on the public Studio chunk. |
| G Engine wake | Closed in this worktree | Phase 5.3 ZK is HUMAN-GATED. Owner: human. |
| H DAG pause | Closed in this worktree | Public homepage has the punchlines. `data-pause-mark` is on the served homepage. |

`cargo test --bin covex-backend -- phase54_ -- --test-threads=1` recorded 6 passed, 0 failed, 817 filtered on 2026-09-30. This alignment did not re-run cargo. ZK_FUZZ=HUMAN-GATED.

Unlock still requires the exact tokens `UNLOCK_PUSH`, `UNLOCK_INSTALL`, `UNLOCK_AUTODEPLOY`, and `UNLOCK_PREFLIGHT`, in that order. Do not reinstall `11a29b0` or `391be97`. Do not reinstall `c1147db700c61628487cdfc45d0ea1ff544190b1` over the running `4f2ead8f` API.
