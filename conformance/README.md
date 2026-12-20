# Covex conformance suite

Owner: research session. Task R2 in COORDINATION.md. Test-only: these programs are never shown on the site, and their names are neutral.

`conformance/scratch/` belongs to the R1 capability audit. This suite does not read or write it.

## Run

From `/srv/covex/studio`:

```
nice -n 10 node conformance/run.mjs              # full run, writes results/latest.json and results/latest.md
nice -n 10 node conformance/run.mjs --only c04   # one program (prefix match)
nice -n 10 node conformance/run.mjs --only no-premade  # site.no_premade only; merges into existing results, does not rerun the corpus
nice -n 10 node conformance/checks/no-premade.mjs      # same check, standalone (does not write results/)
nice -n 10 node conformance/run.mjs --no-api     # silverc only, skip the compiler API
nice -n 10 node conformance/run.mjs --selftest   # plants a wrong expectation and proves the runner turns red; writes no results
```

Exit codes: `0` no unexpected failure, `1` at least one FAIL, `2` cannot verify (silverc missing or not the pinned sha256, the compiler API unreachable, or the frontend modules do not load). A run that cannot verify never reports a pass.

Needs node 22 and the frontend `node_modules` (the runner imports frontend modules read-only through `lib/loader.mjs`, which only adds Vite-style extension and JSON resolution).

## What it touches

- `silverc` at `/usr/local/bin/silverc` (or `SILVERC_PATH`). Its sha256 must be `1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f` or the run stops with exit 2.
- `POST http://127.0.0.1:3006/compile` (or `COVEX_COMPILE_API`). Compile only. Retries on 503/429.
- Read-only imports from `frontend/src`: `lib/scriptDeploy.js`, `lib/studioEntries.js`, `lib/covenantPage.js`, `lib/redeemer/covenantRedeemer.js`, `lib/redeemer/intendedDeployRedeem.js`, `wallet/core/txReview.js`, `lib/genesisCovenant.js`, `lib/studioLabels.js`. Static reads of `lib/studioTools.jsx` and `components/BuildDeploy.jsx`.
- It never calls a deploy, prepare, submit, broadcast, exec or funding route, never signs, and holds no key. The only key material is a public x-only point (the secp256k1 generator x) used to form a fixture deployer address. Constructor keys in the corpus are filler bytes.
- Scratch files go to `conformance/work/` (wiped each run). Each program's would-be deploy body is left there as `<program>.deploy-body.json` for inspection.

## Corpus

`corpus/<name>.sil` plus `corpus/<name>.expect.json`:

- `contract`, `features`: what the program exercises.
- `compile`: whether it should compile on the pinned silverc today.
- `ctor`: constructor arguments (`{kind:"bytes",hex}` or `{kind:"int",value}`), converted to silverc's own form.
- `entries`: every entry with its arguments, `{name, type}` where type is the ABI `kind`.
- optional `state_fields` (runtime state carried to the next output), `multi_input` (the build task that covers spending several inputs in one request), `outside_witness` (an outside signature in the witness).

| program | shape |
|---|---|
| c01_single_entry | one entry, one key |
| c02_multi_entry | three entries: key, hash reveal plus key, two keys |
| c03_multi_party_threshold | all three pass on simnet. The counted branch with an empty slot fails the typed length check. See the [node cases](../docs/spend.md#verification) |
| c04_state_counter | state (int, pubkey) carried with validateOutputState; finish entry |
| c05_absolute_timelock | absolute DAA lock and absolute time lock |
| c06_relative_timelock | relative lock on coin age |
| c07_outside_signature | outside attestor signature over a message (checkMsgSig, datasig) |
| c08_outside_reveal | outside resolution by a revealed preimage, fallback after age |
| c09_equal_inputs_fixed_split | N inputs of equal value, fixed two-output split with bound scripts |
| c10_proportional_pools | several pools, proportional payouts, rounding remainder and fee to a fixed output, array arguments (2529 bytes) |
| c11_shared_condition | spend only with a partner covenant input; covenant id input count |
| c12_refund_after_timeout | two-party normal path, recover after a timeout with bound outputs |
| c13_many_entries | ten entries, every scalar argument type (718 bytes) |
| c14_state_multi_field | four-field state, two transitions and an exit |
| c15_output_binding | no-signature entry, exact output and fee binding |
| c16_helper_functions | helper function with a return value, ternary |
| n01_syntax_error | negative control, must not compile |
| c17_wide_settlement | c10 at wider bounds (32 pools, 64 inputs, 64 positions), 9180 bytes; slowest to compile (about two minutes) |
| c18_large_program | one entry, loop bound 600, 12078 bytes (over the 10,000-byte pre-Toccata script size) |
| p01_multisig_builtin | probe: a threshold builtin the pinned compiler is expected to refuse (use the separate native quorum fixture for execution) |

## Checks

Status per check: PASS, FAIL, XFAIL (fails for a reason a known task already covers, with the task id: B1 to B9, or the R1-G rows from the capability audit), XPASS (a known gap now passes: update the task), INFO (recorded, not graded), CANNOT (not verifiable this run).

Global:
- `pin.silverc_sha256`: the compiler binary is the pinned one.
- `deploy.build_page_open`: Build's deploy() reaches the prepare step for a compiled SilverScript (static read of BuildDeploy.jsx). XFAIL B8 today.
- `limits.script_element`: records the frontend element limit next to the consensus limit.
- `site.no_premade`: Covex must not ship its own pre-made pages (predict, pools, markets, vault, sealed, gift, agree, switch, chess, tictactoe, checkers, raffle, zk-market, or event, game, market or lock room pages). The check reads App.jsx routes and route meta, nav/footer/home/Explorer links, public/sitemap.xml and llms.txt, and the live published site at /var/www/covex (built router, HTML, sitemap), all read-only. Old URLs that only redirect are allowed. Claim and Recover must stay. Explorer rows that come from a user-published covenant are allowed. An unmounted component file is not a failure. A regression is an unexpected FAIL (exit 1). Leftovers, if any, are filed as R2-G2.

Per program:
- `compile.silverc`, `compile.api`: compile result equals the expectation; when both compile, the API `script_hex` equals the silverc bytecode.
- `abi.entries`: entry names and every argument name and type kind match the expectation.
- `abi.dispatch_tags`: every entry has a 4-byte dispatch tag.
- `abi.state_fields`: the runtime state fields match (state programs).
- `abi.api_matches_silverc`: the API ABI equals the silverc artifact (key order ignored).
- `api.compiler_identity`: the API names the pinned compiler sha256. XFAIL B8.
- `api.entry_opcodes`: the API returns per-entry opcodes. XFAIL B1.
- `deploy.record_from_api`: `acceptScriptDeploy` accepts the API compile as is. XFAIL B8 (no compiler revision on the response).
- `deploy.record_pinned`: `acceptScriptDeploy` accepts the compile when the verified pin is supplied, lists every entry, and claims no send. This is what Build would do once B8 lands. A redeem over 520 bytes is XFAIL R1-G4.
- `deploy.request_shape`: builds `{ network, deployer_addr, stake_kas, redeem: { kind: "silverscript", redeem_script_hex } }` exactly as BuildDeploy.jsx posts to prepare-deploy, checks `intendedDeployRedeemHex` rebuilds the same redeem, the redeem fits the backend's spec cap (over 10,000 bytes is XFAIL R1-G5), the API's `p2sh_script_hex` and `payload_hex` equal the wallet's `expectedP2shScriptHex` and `deployPayload`, and a fixture deploy plan (fake outpoint) passes the wallet's fail-closed `verifyDeployPlan`. Not posted.
- `studio.entries`: `entriesFromCompile` yields every ABI entry with the same argument names and a non-empty type.
- `studio.arg_types_complete`: sized and array argument types keep their length and item type in Studio (programs that have them). XFAIL R1-G7.
- `studio.source_fallback`: `entryShapes(source)` (Studio's no-ABI path) agrees with the ABI on names and argument names.
- `studio.buttons`: `lockEntryModel` plus `validateWalletRequest` plus `prepareWalletRequest` give every entry a button whose request has one field per argument, unsigned and sending nothing; the entry's source logic is found.
- `studio.default_label`: the button text Studio shows when no label is set (the raw entry name) passes the label rule. R2-G1.
- `studio.opcodes`: the redeem's opcodes are read for the opcodes panel.
- `studio.next_output`: each prepared request carries a next_output. XFAIL B7.
- `studio.mass_estimate`: INFO, Studio's mass estimate for one entry.
- `studio.sig_args_wallet_filled`: sig and datasig arguments are filled by the wallet rather than typed. XFAIL R1-G7.
- `studio.state_fields`: the lock model carries the state fields a transition needs. XFAIL B2.
- `spend.extra_inputs`: a request can spend several inputs (equal inputs B5, proportional amounts B4, multi-covenant B6).
- `spend.outside_witness`: a request has a slot for an outside signature. XFAIL B3.

## Adding a program

Write `corpus/<name>.sil` (neutral names, no product vocabulary), then `corpus/<name>.expect.json`, run `--only <name>`, and run `--selftest` after any change to `run.mjs`.
