# Changelog

Worktree record. These entries are not a claim that this worktree is the running API. The running API is `4f2ead8f888840d1cfa2b979dd1feadc13f3d905`. Live still c1147db: NO. Do not reinstall `c1147db700c61628487cdfc45d0ea1ff544190b1` over that API.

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

The same table is in `SHIP.md` and `frontend/public/GAP.md`.

## Unreleased

- Production kaspad on 167.233.196.66 is v2.1.0 (`01b532e`) as of 2026-09-30. After the swap the node spoke to protocol 11 peers and protocol 10 peers, and `/status` returned `behind_daa` 0 on API commit `4f2ead8f888840d1cfa2b979dd1feadc13f3d905`. The execution oracle crate stays rusty-kaspa v2.0.1. The six disabled opcodes are unchanged. SilverScript v1.0.0 is still the current compiler tag. The `/kaspa` page in this worktree names v2.1.0. That page was not installed.
- Public gap is this tree's `/GAP.md`. This file is `/changelog.md`. `SHIP.md` at the repo root is the handoff. Phase 5.3 stays human-gated. No circuit was built.
- `COVEX_TOCCATA_PREFLIGHT` exists and defaults off. Spend handlers that use it do not broadcast while it is off.
- Indexer detail adds lineage, payload, and zk tags at read time. No new SQL column. Opaque scripts do not get an invented kind.
- Public metrics use one predicate per name. See `docs/METRICS.md`. Live counters are not expected constants.
- Fuzz record: 6 passed, 0 failed, 817 filtered on 2026-09-30. The sixth test is `phase54_unsigned_prepare_oracle_is_not_a_spend`. The 10,000 byte redeem cap was not raised. This alignment did not re-run cargo.
- Explore event cards show a wallet and tier, locked KAS, and one status word. They do not show a fiat conversion.
- Product deploy list is 14 kinds, including multisig. Timedecay, oracle co-sign kinds, and `conditional_pool` stay off that list after their v2 goldens.
- The two Cargo graphs stay separate: oracle `js-sys` 0.3.77, backend `js-sys` 0.3.92.
- `signature` unsigned ABI and bind, and `tpl-singlesig-spend`, are in this worktree. `/assets/Sandbox-Bq-VJT2y.js` has no `data-p0-row`. `/assets/CovenantStudio-CKHLvCfa.js` has no `tpl-singlesig-spend`.

Unlock still requires the exact tokens `UNLOCK_PUSH`, `UNLOCK_INSTALL`, `UNLOCK_AUTODEPLOY`, and `UNLOCK_PREFLIGHT`, in that order. Do not reinstall `11a29b0` or `391be97`. Do not reinstall `c1147db700c61628487cdfc45d0ea1ff544190b1` over the running `4f2ead8f` API.
