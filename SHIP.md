# SHIP

Prepared 2026-09-29. This file is the handoff. It does not install, push, or broadcast.

## SHA

| What | Value |
| --- | --- |
| Worktree | `/tmp/covex-sync` |
| Branch | `sync/served-site` |
| `git rev-parse HEAD` | `099b9214a20aca9e27bf595756827fb38c020264` |
| Live API | `4f2ead8f888840d1cfa2b979dd1feadc13f3d905` |
| Live homepage script | `/assets/index-CnLcpK_F.js` |
| Live `build-info.json` `builtAt` | `2026-09-30T08:55:00.237Z` |
| Protected earlier API | `c1147db700c61628487cdfc45d0ea1ff544190b1` |

HEAD is not the running API. The gauntlet edits are uncommitted on this branch. The running API is `4f2ead8f888840d1cfa2b979dd1feadc13f3d905` (`Resolve .k names and subnames through the search resolver.`), a descendant of the protected earlier API. Live still c1147db: NO. Do not treat the worktree, the running API, and the protected earlier API as the same SHA.

## Pin matrix

| Layer | Pin |
| --- | --- |
| Production kaspad | 2.1.0, rusty-kaspa tag `v2.1.0` (`01b532e`). Binary on 167.233.196.66 swapped 2026-09-30. Database version stayed 7. Rollback copy is `/usr/local/bin/kaspad-2.0.1` (`cfafeb4`) |
| Toccata activation | DAA `474165565` |
| Execution oracle | `backend/toccata-engine` and `toccata-exec`, covenants enabled, own Cargo graph |
| Oracle `js-sys` | `0.3.77` in `backend/toccata-engine/Cargo.lock` |
| Construction and RPC | crates.io `kaspa-txscript` 0.15.0 |
| Backend `js-sys` | `0.3.92` in `backend/Cargo.lock` |
| Product UI engine label | `ENGINE_PIN` stays `kaspa-txscript 0.15.0` |
| Production silverc | v1.0.0, sha256 prefix `1548bbdd` |

The two Cargo graphs are not merged. The oracle is not a dependency of `covex-backend`.

The execution oracle crate stays on rusty-kaspa `v2.0.1`. Tag `v2.1.0` removes the `covenants_enabled` flag because Toccata checks are unconditional. `OpLeft`, `OpRight`, `Op2Mul`, `Op2Div`, `OpLShift`, and `OpRShift` still return `OpcodeDisabled`. The Atlas was not regenerated. SilverScript `v1.0.0` is still the current compiler tag.

Atlas JSON was not regenerated this cycle. Counted from `docs/covenant-lab/covenant-atlas.json` and the frontend copy: 256 bytes, 210 `engine_executable`, 6 disabled (`OpLeft`, `OpRight`, `Op2Mul`, `Op2Div`, `OpLShift`, `OpRShift`), 38 reserved-unknown, 2 always-illegal (`OpVerIf`, `OpVerNotIf`). `engine.dependency` in that JSON reads `kaspa-txscript 2.0.1` because that field names the oracle. The 0.15.0 crate remains the construction pin.

## Preflight flag

`COVEX_TOCCATA_PREFLIGHT` defaults off. Absent, empty, or any value other than `1`, `true`, `yes`, or `on` after trim and lowercase is off. It is not set in a unit file, an env default, or the frontend.

Off: `p2sh_spend_handler` and `submit_signed_handler` return before submit. The error says the spend was not oracle-checked and was not broadcast.

On: those two handlers replay the signed transaction on `toccata-exec` and submit only after exit 0. `Unavailable` is not an accept.

Deploy submit, the parimutuel submit, and `broadcast.rs` are not this gate. The installed process does not call the oracle.

## Indexer schema

No new SQL column and no migration. `GET /covenants/{id}` adds `covenant_id`, `lineage`, `payload`, and `zk_tags` from `indexer::detail_annotation` at read time.

- `lineage.parent_id` and `lineage.root_id` are JSON null. Null is not a claim that the row is a root.
- `successors` is empty.
- `payload.raw_hex` is null on this route because the transaction payload is not stored.
- A decoded `kind` is copied only when the stored redeem decompiles with `matched` true. An opaque script has `recognized` false and no `kind` key. The internal string `non-standard` is not copied.
- `zk_tags.verified` is `none`. `proof_present` is false. `zk_tag` is null.
- A pushed `01a6` does not set `has_op_zk_precompile`. A bare `a6` can set the bit and still leaves `verified` at `none`.
- The list endpoint does not get these fields. The crawler logs the bit from the live payload and does not persist the annotation.

## Metrics digest

The definitions are `docs/METRICS.md`. No live counter is an expected constant.

- `indexed` / `total`: `COUNT(*)` in the request network scope. No `is_active` filter.
- `funded` / `active`: `FUNDED_SQL`, checked balance above zero. No DAA gate.
- `active_utxo`: `is_active = 1`. Distinct from funded.
- `verified_funded`: `visible_funded_sql` (checked balance above zero, mainnet-like network, `block_daa_score` at or after `474165565`).
- `tvl_kas`: deploy-time `SUM(amount_kaspa)` where `is_active = 1`, then `round_kas`. The explorer caption says deploy-time snapshot when that figure is the headline.
- `verified_balance_kas`: `SUM(current_balance_kas)` on `visible_funded_sql`, then `round_kas`. One formula.
- `paid` / `verified`: `is_active = 1` and tier in `BUILDER`, `PRO`, `MAX`.

`round_kas` is cent precision, half away from zero, once at the JSON boundary. The parity fixture in `public_metrics_contract` is in-process. It does not HTTP-pull the three routes against Postgres.

## ZK

HUMAN-GATED. Phase 5.3 was not started. There is no circuit, no prover, no constructed proof, no verifying-key artifact, and no verify log. Phase 2.5 refuses compile success and exec-verified for a proof-check comment, for any submitted proof bytes, and for opcode `0xa6` outside a push. ZK market and ZK chess stay parked. This file does not say ZK ready or ZK live.

## Fuzz

`scripts/ci-local.sh` fast slice includes the `phase54_` filter, so a red result fails that gate. ZK_FUZZ=HUMAN-GATED. ZK reject fuzz is not in the filter.

`cargo test --bin covex-backend -- phase54_ -- --test-threads=1` passed 6, failed 0, filtered 817 on 2026-09-30. The sixth test is `phase54_unsigned_prepare_oracle_is_not_a_spend`. Hand-rolled loops, no new crate. The 10,000 byte redeem cap was not raised.

`cargo test --bin covex-backend -- v2_oracle -- --test-threads=1` passed 24, failed 0, filtered 799 on 2026-09-30. `check_phase1.py` passed 8 kinds with production silverc `1548bbdd` and the same oracle binary. Sighash math was not edited.

## Studio bench

Five P0 kits load: hashlock, timelock, HTLC, deadman, and binary oracle select. 40 Atlas opcodes insert the production silverc contract that emits them. `OpCheckSig` inserts the singlesig sample. `OpBlake2b` inserts the hashlock sample. 164 executable opcodes stay refused, and the reason is on the button. The disabled six stay disabled. Simulate posts to the existing `/api/script/exec` route and does not shell out. A missing oracle stays a refusal. Preflight off is not exec-verified. Export is SilverScript plus bindings JSON. The package has no key field. Fund and spend loops on that page stay open. In this worktree the singlesig sample binds `Construct the spend` at `tpl-singlesig-spend`. The served Studio chunk includes `tpl-singlesig-spend`. See Full stack.

## Handoff

The agent stops for unlock tokens. A human must paste each token exactly. This file does not invent one.

1. `UNLOCK_PUSH`: push this worktree line after this handoff.
2. `UNLOCK_INSTALL`: install that SHA. Never reinstall `11a29b0` or `391be97` over `c1147db`.
3. `UNLOCK_AUTODEPLOY`: resume autodeploy only after that install is healthy. Hold through `2026-10-02` until this token.
4. `UNLOCK_PREFLIGHT`: set `COVEX_TOCCATA_PREFLIGHT` on only when `toccata-exec` is reachable.

`UNLOCK_ALL_LIVE` means those four steps in that order, with a check after each. It does not allow a mainnet broadcast. A broadcast needs `UNLOCK_BROADCAST`.

Do not roll the live site back. Do not overwrite `c1147db700c61628487cdfc45d0ea1ff544190b1` with older `main`.

## Residual risks

- All 53 Build entrypoints still have open fund and spend loops. `POST /script/exec` has no witness mode.
- Interactive decode stays off for `ParimutuelBid`, `WinnerTakesAllBound`, `EscrowBound`, `Keep`, `Whitelist`, `OracleEnforced`, `ZkChessEvent`, and `ZkMarketEscrow`.
- Timedecay, the oracle-escrow family, and `conditional_pool` have v2 goldens and stay off the product list. `COVEX_KIP10_BOUND_ENABLED` stays off.
- `prepare_spend_handler` returns an unsigned plan. `signed`, `broadcast`, and `exec_verified` are false, and `verification` is `unchecked`. Flag off does not start the oracle (`oracle_simulate` is `not checked`). Flag on runs the redeem in standalone mode and the label says it is not a signed spend. The handler does not broadcast.
- Preflight defaults off. Other submit paths are outside that gate. The installed process does not call the oracle.
- Atlas JSON was not regenerated, so its multisig `product_deploy_available` flag and the `conditional_pool` engine flag stay false. The deploy button reads `PRODUCT_DEPLOY_KINDS` (14 kinds, including multisig).
- Redeem, Publish, and Settle are proven for a hosted-wallet singlesig. Other kinds stay on Recover.
- Market Studio rows have no HTTP write. The accounting ledger migration is not installed.
- Named launch blockers remain: exact proportional payout, chain-verified ticket funding, atomic join and freeze, owner refunds, hosted-wallet security headers.
- The Atlas page in the served bundle can still disagree with a later worktree edit until `UNLOCK_INSTALL`.

## Rollback

Leave `COVEX_TOCCATA_PREFLIGHT` unset. Leave autodeploy paused while `main` is older than the served commit. Do not install this tree until unlock (2). Covenant freezes stay as they are: KIP-10 bound off, oracle co-sign kinds frozen, timedecay frozen, `conditional_pool` not deployable, ZK parked.

## Phase 1-5 transcript

Phase 1 and 2.1-2.4 were already green in this worktree and were not re-run for this file. Eight Phase 1 kinds spend on the v2 oracle with rejects. Sandbox success requires silverc and `toccata-exec` when the preflight flag is on. The palette is the 52 rules production silverc accepts. Eight production-entry samples exist. Denial copy for executable opcodes was already purged. `ENGINE_PIN` stays 0.15.0.

2.5 refuses an empty proof, a dummy proof, and any other submitted proof. No constructed proof is on file.

Phase 3 proved, and did not strip: keep, whitelist, parimutuel settle and refund, winner-bound, escrow-bound. Wallet will-spend claims go through the oracle. The production non-empty payload sighash is accepted on v2 and rejected on a version-1 copy. Multisig is on the product list. Timedecay and the three oracle-escrow kinds are proven and stay gated. `conditional_pool` has a v2 golden and stays non-deployable. `simulate_unrecognized` reports and does not authorize a deploy. The 53-row loop tracker is written and every fund and spend cell is open.

Phase 4: the preflight flag exists and fails closed while off. Studio success on that path requires the flag on and an oracle accept.

5.1 and 5.2 are the indexer and metrics sections above. 5.3 is HUMAN-GATED. 5.4 is the fuzz section above.

Public `/GAP.md` is `frontend/public/GAP.md`. The changelog is `frontend/public/changelog.md`. Both are markdown files in this tree.

## Full stack

Measured 2026-09-30. Worktree HEAD `099b9214a20aca9e27bf595756827fb38c020264` plus uncommitted edits. Live API `git_commit` `4f2ead8f`, `git_commit_full` `4f2ead8f888840d1cfa2b979dd1feadc13f3d905`. That commit message is `Resolve .k names and subnames through the search resolver.` It descends from `c1147db700c61628487cdfc45d0ea1ff544190b1`. Live still c1147db: NO. `build-info.json` commit is the same SHA and `builtAt` is `2026-09-30T08:55:00.237Z`. Homepage script `/assets/index-CnLcpK_F.js`. `oracle_key_mode` is `removed`. Mainnet `behind_daa` is 0. Nothing in this alignment was installed.

A later frontend install on the same day serves homepage `/assets/index-BrHZah31.js` with `data-pause-mark` set to even, sandbox `/assets/Sandbox-CoUQtLzJ.js`, and studio `/assets/CovenantStudio-B7fiqcCq.js`, which includes `tpl-singlesig-spend`. The API process stays `4f2ead8f888840d1cfa2b979dd1feadc13f3d905`. The table below is the 08:55 measurement.

| Layer | In this worktree | On the public site |
| --- | --- | --- |
| Build | 53 rule ids. 52 compile with production silverc prefix `1548bbdd`. `ticket-draw` is the continuation script. The page states that length and the four compiler refusals. `signature` has an unsigned ABI and bind: `spend.s` (`sig`) and `spend.owner` (`pubkey`). `data-p0-row` is `signature` only after that compile is open. Fund and spend stay open on every id. | Sandbox chunk `/assets/Sandbox-Bq-VJT2y.js` joins the rule-array length to ` rules. Each one compiles on this site.` and includes the token, ticket, and output-binding paragraph. `data-p0-row` is absent. |
| Studio | Four panes. Five kits: hashlock, timelock, htlc, deadman, binary_oracle_select. Palette: 40 inserts, 6 disabled, 7 blocked, 40 parked, 164 executable opcodes with no silverc rule. Atlas: 210 executable, 6 disabled, 38 reserved-unknown, 2 always-illegal. The singlesig sample binds `Construct the spend` at `tpl-singlesig-spend`. Export omits seed, WIF, mnemonic, and private key fields. | Studio chunk `/assets/CovenantStudio-CKHLvCfa.js` has the authoring bench, the atlas count sentence, and the five kit titles. `Construct the spend` in that chunk is the timelock button. `tpl-singlesig-spend` is absent. `Singlesig sample` is present. |
| Engine | `COVEX_TOCCATA_PREFLIGHT` defaults off. `prepare_spend_handler` returns an unsigned plan. `POST /script/exec` has no witness mode. Oracle `js-sys` 0.3.77 stays off the backend `js-sys` 0.3.92 graph. | The installed process does not call the oracle. |
| Product list | `PRODUCT_DEPLOY_KINDS` is 14 kinds. `conditional_pool` stays off that list. `COVEX_KIP10_BOUND_ENABLED` stays off. Phase 5.3 stays HUMAN-GATED. | The public chunks were not replaced to publish the `signature` row. |
| Indexer | Detail annotation is read-time. No new SQL column. `zk_tags.verified` stays `none`. Metrics names are `docs/METRICS.md`. Live counters are not expected constants. | `/status` returns the live counters for this API commit. |
| Fuzz | `scripts/ci-local.sh` includes `phase54_`. Recorded result: 6 passed, 0 failed, 817 filtered. The sixth test is `phase54_unsigned_prepare_oracle_is_not_a_spend`. Cargo was not re-run for this alignment. ZK fuzz stays HUMAN-GATED. | The backend binary on the box was not replaced for that record. |
| UI | Packs A-H are closed in this worktree. The header here is `nav.site-header` at 76px with `data-pause-mark="even"`. | Homepage chunk contains `Too fast? Pause it.` once and `Resume the DAG.` once. `Protect funds`, `Stay in control`, `See how it works`, `Live DAG`, and `Still DAG` occur zero times. `data-pause-mark` occurs zero times. |

Unlock still requires the exact tokens `UNLOCK_PUSH`, `UNLOCK_INSTALL`, `UNLOCK_AUTODEPLOY`, and `UNLOCK_PREFLIGHT`, in that order. Do not reinstall `11a29b0` or `391be97`. Do not reinstall `c1147db700c61628487cdfc45d0ea1ff544190b1` over the running `4f2ead8f` API.

The same table is in `frontend/public/GAP.md` and `frontend/public/changelog.md`. UI pack evidence is also under `docs/covenant-lab/GAP.md`. This alignment did not push and did not install.
