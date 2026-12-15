# GAP — Covex versus Kaspa mainnet consensus

Measured 2026-09-29 against the live tree `/tmp/covex-sync` (branch `sync/served-site`) and the production node. This file is the loop record. It is regenerated when a cycle closes a row. It is not a product claim.

## Pins

| What | Pin |
| --- | --- |
| Production kaspad | `/usr/local/bin/kaspad` version `kaspad 2.1.0` on 167.233.196.66, swapped 2026-09-30 from the verified release zip. Database version stayed 7. Rollback copy is `/usr/local/bin/kaspad-2.0.1` |
| rusty-kaspa tag that matches that binary | `v2.1.0` (`01b532e`) |
| Toccata activation | DAA `474165565` (30 Jun 2026). Tip on 2026-09-30 was past this score, so covenants are enabled on mainnet. |
| Covex script construction and the RPC stack | crates.io `kaspa-txscript 0.15.0`, `kaspa-consensus-core 0.15.0` (path vendor `backend/vendor/kaspa-consensus-core`) |
| Covex execution oracle | `backend/toccata-engine`, rusty-kaspa tag `v2.0.1`, `covenants_enabled = true`. Own workspace and own lock. It is not linked into `covex-backend`. |
| v2.1.0 script engine | Removes the `covenants_enabled` flag because Toccata checks are unconditional. The same six opcodes still return `OpcodeDisabled`: `OpLeft`, `OpRight`, `Op2Mul`, `Op2Div`, `OpLShift`, `OpRShift`. The oracle crate stays on `v2.0.1` until that crate is rebuilt and re-proven. |

Opcode names below were read from `rusty-kaspa` `v2.0.1` `crypto/txscript/src/opcodes/mod.rs`, not from a KIP paraphrase. `0xd7` is `OpCheckSigFromStack`, `0xd8` is `OpCheckSigFromStackECDSA`, `0xd9` is `OpBlake3`, `0xda` is `OpBlake3WithKey`.

## P0 — engine

Closed this cycle, in `backend/toccata-engine` (not in the backend binary):

- The v2.0.1 engine with `covenants_enabled = true` accepts a version-0 P2SH `OpCat` spend and rejects the mismatched concatenation.
- `OpSubStr`, `OpMul`, `OpInvert`, `OpBlake3` of the empty string, and `OpNum2Bin` of 1 into one byte succeed.
- `OpLeft` returns `OpcodeDisabled`. `0xca` and `0xff` return `InvalidOpcode`. `OpVerIf` returns `OpcodeReserved`. The same `OpCat` script with `covenants_enabled = false` returns `OpcodeDisabled`.
- A version-0 P2SH Schnorr spend signed with the v2.0.1 sighash is accepted. The wrong key is rejected.
- Every non-push byte `0x4f`–`0xff` matches the disassembler classifiers: disabled bytes return `OpcodeDisabled`, reserved-unknown bytes return `InvalidOpcode`. Bare `OpChainblockSeqCommit` (`0xd4`) returns `InvalidOpcode` because `from_script` has no sequence-commit accessor. The classifier does not mark that byte reserved-unknown.
- Linking this crate into `covex-backend` fails: rusty-kaspa v2.0.1 requires `js-sys` `=0.3.77` and the backend lock has `js-sys` 0.3.92. The oracle stays a separate workspace.

Closed after the oracle crate:

- A singlesig redeem from `redeem_singlesig` is signed with the v2.0.1 sighash and spent by the v2.0.1 engine (`execute_template_singlesig`, `builder_singlesig_spends_on_v2_oracle`). The wrong key is rejected.
- A hashlock redeem from `redeem_hashlock` spends the same way (`execute_template_hashlock`, `builder_hashlock_spends_on_v2_oracle`). The witness is the signature push, then the preimage. The preimage is `covex-secret-preimage-v1`. The wrong preimage and the wrong key are rejected.
- An absolute timelock redeem from `redeem_timelock` spends when the transaction lock time is the script's DAA score or later (`execute_template_timelock`, `builder_timelock_spends_on_v2_oracle`, lock DAA `1000000`). A lock time one below that score is rejected. The wrong key is rejected. Input sequence stays 0, which is not final.
- A relative timelock redeem from `redeem_relative_timelock` spends when the input sequence is the script minimum or higher (`execute_template_relative_timelock`, `builder_relative_timelock_spends_on_v2_oracle`, minimum sequence `100`). Sequence `99` is rejected. The wrong key is rejected. Lock time stays 0. This proves the `OpCheckSequenceVerify` comparison on the v2 sighash. It does not broadcast, and it does not wait out a live BIP68 age.
- An HTLC redeem from `redeem_htlc` spends both branches (`execute_template_htlc`, `builder_htlc_spends_on_v2_oracle`). The claim uses the receiver key, preimage `atomic-swap-secret`, and lock time 0. The refund uses the sender key and lock time `2000000`. The wrong preimage is rejected. A refund at lock time `1999999` is rejected. The claim rejects the sender key and the refund rejects the receiver key. Sigop count is 2, matching `SpendKind::Htlc`. Sequence stays 0.
- A channel redeem from `redeem_channel` spends both designed paths (`execute_template_channel`, `builder_channel_spends_on_v2_oracle`, lock DAA `5000`). The cooperative close needs both player signatures. The wrong second key is rejected. The funder refund spends at the lock and is rejected at lock time 0. A refund by the other key is rejected. Sigop count is 3, matching `SpendKind::Channel`. Sequence stays 0.
- A deadman redeem from `redeem_deadman` spends both paths (`execute_template_deadman`, `builder_deadman_spends_on_v2_oracle`, lock DAA `3000000`). The owner spends at lock time 0. The heir key on that branch is rejected. The heir spends at the lock. Lock time `2999999` is rejected. The owner key on the heir branch is rejected. Sigop count is 2, matching `SpendKind::Deadman`. Sequence stays 0.
- A binary-outcome redeem from `redeem_binary_oracle_select` spends both outcomes and the refund (`execute_template_binary_oracle`, `builder_binary_oracle_spends_on_v2_oracle`, minimum sequence `144`). Outcome A uses preimage `outcome-A-secret-v1` and winner A's key. Outcome B uses `outcome-B-secret-v1` and winner B's key. Preimage `nope` on outcome A is rejected. Winner B's key on outcome A is rejected. The refund key spends at sequence `144` and is rejected at sequence `143`. Sigop count is 3, matching `SpendKind::BinaryOracleSelect`. Lock time stays 0. This is the opcode comparison, not a live BIP68 wait, and nothing is broadcast.
- Signed template spends now cap the v2 engine at `allowed_script_units` for the declared sigop count, the same cap consensus `check_scripts` uses. The singlesig, hashlock, absolute timelock, and relative timelock goldens still pass under that cap. The unsigned `execute_p2sh` path is unchanged.
- The shared Phase 1 shape is outpoint `07…07`, 1 KAS in, 0.9 KAS out, empty payload, version 0. Sigop count is 1 except where the builder declares more: HTLC and deadman are 2, channel and binary-outcome select are 3. Empty native payload hashes as `ZERO_HASH` on this engine. The vendored 0.15.0 signer does not, so these tests do not reuse a 0.15.0 signature.
- A refreshing lock from `redeem_keep` spends on the same engine (`execute_keep`, `toccata-exec keep`, `builder_keep_spends_on_v2_oracle`). Its shape is separate from the Phase 1 template: outpoint `08…08`, 1 KAS in, version 0, sigop count 1, lock time 0, sequence 0, baked fee `100000` sompi. The continuation pays `99900000` sompi to the same P2SH. The wrong key is rejected. A redirect to a different P2SH is rejected. An output one sompi under that fee is rejected. A second output is rejected. The script-unit cap is the sigop-1 budget. Nothing is broadcast.
- A pay list from `redeem_whitelist` spends on the same engine (`execute_whitelist`, `toccata-exec whitelist`, `builder_whitelist_spends_on_v2_oracle`). Outpoint `06…06`, the same 1 KAS input, version 0, sigop count 1, and the same baked fee. Each of the two listed keys is paid `99900000` sompi to that key's version-0 pay-to-pubkey script. An unlisted key is rejected. The wrong owner is rejected. An output one sompi under the fee is rejected. A second output is rejected. Nothing is broadcast.
- A parimutuel ticket from `redeem_parimutuel_bid` spends on the same engine (`execute_parimutuel_settle`, `execute_parimutuel_refund`, `toccata-exec pari-settle`, `toccata-exec pari-refund`, `builder_parimutuel_spends_on_v2_oracle`). Two tickets, YES and NO, each stake `50000000` sompi. Fee is 200 bps (`2000000` sompi) to the fee key. The transaction fee baked into the split is `1000000` sompi and is not an output. The winner output is `97000000` sompi. Settlement outpoint id is `05…05`. A YES preimage pays the YES key, and both tickets accept that same settlement. A NO preimage pays the NO key. A bad preimage is rejected. An input one sompi under its baked stake is rejected. A payout one sompi under the split is rejected. The refund arm is the owner's signature after relative sequence `100`. Sequence `99` is rejected. The wrong owner is rejected. Refund outpoint id is `04…04`. The refund arm does not bind its output. The settle arm checks every baked input amount and does not check the other inputs' locking scripts. Sigop count is 1. Nothing is broadcast.
- A winner-bound redeem from `redeem_winner_takes_all_bound` spends on the same engine (`execute_winner_bound`, `toccata-exec winner`, `builder_winner_bound_spends_on_v2_oracle`). Outpoint id `03…03`, 1 KAS in, version 0, lock time 0, sequence 0, baked fee `100000` sompi. The honest output is `99900000` sompi to the winner's version-0 pay-to-pubkey script. The signed form declares sigop count 1 and accepts that payment. A redirect to another key is rejected. An output one sompi under the fee is rejected. A second output is rejected. A second input is rejected. The wrong key is rejected. The unsigned form leaves the output binding as the script result, declares sigop count 0, and spends with an empty witness. That form accepts the same payment and rejects a redirect and a second input. The unsigned form has no signature because the product script is written that way. `COVEX_KIP10_BOUND_ENABLED` stays off, so this golden does not open a new deploy. Nothing is broadcast.
- An escrow-bound redeem from `redeem_escrow_bound` spends on the same engine (`execute_escrow_bound`, `toccata-exec escrow`, `builder_escrow_bound_spends_on_v2_oracle`). Outpoint id `02…02`, 1 KAS in, version 0, lock time 0, baked fee `100000` sompi, sigop count 3. Party A's arm accepts `99900000` sompi to party A's version-0 pay-to-pubkey script at sequence 0. A redirect, an output one sompi under the fee, a second output, a second input, and party B's key on that arm are rejected. Party B's arm accepts the same amount to party B and rejects a redirect. The return arm is the funder's signature after relative sequence `100`. Sequence `99` is rejected. The wrong key is rejected. The return arm does not bind its output: a payment to another key is accepted, and an output one sompi under the fee is accepted. `COVEX_KIP10_BOUND_ENABLED` stays off, so this golden does not open a new deploy. Nothing is broadcast.
- A 2-of-3 redeem from `redeem_multisig` spends on the same engine (`builder_multisig_spends_on_v2_oracle`). Outpoint id is `00…00`, 1 KAS in, `90000000` sompi out to the same P2SH, version 0, payload `covex-p2sh-spend`, sigop count 3 (the pubkey count). Member pairs (first, second) and (first, third) are accepted. One signature is rejected. A non-member signature is rejected. `multisig_redeem_layout_two_of_three` pins the bytes as OP_2, three 32-byte key pushes, OP_3, OpCheckMultiSig. The funding key is not inserted. Nothing is broadcast. The kind is on the product deploy list. Atlas JSON was not regenerated, so its `product_deploy_available` flag for multisig stays false. The deploy button reads `PRODUCT_DEPLOY_KINDS`.
- A time-decaying multisig from `redeem_timedecay_multisig` spends on the same engine (`builder_timedecay_spends_on_v2_oracle`). Outpoint id `09…09`, 1 KAS in, `90000000` sompi out to the same P2SH, version 0, payload `covex-p2sh-spend`, lock DAA `4000000`, sigop count 6 (two multisigs of 3 keys). The now arm accepts two member signatures at lock time 0 and rejects one signature and a non-member. The after arm accepts one member signature at lock time `4000000` and rejects lock time `3999999`. The kind stays off `PRODUCT_DEPLOY_KINDS`. `NONCUSTODIAL_WALLET_KINDS` omits it, and mainnet deploy still refuses it so a funded lock cannot be stranded. `decompile_recognized` is true. Nothing is broadcast.
- An oracle escrow from `redeem_oracle_escrow` spends on the same engine (`builder_oracle_escrow_spends_on_v2_oracle`). Outpoint id `0a…0a`, 1 KAS in, `90000000` sompi out to the same P2SH, version 0, payload `covex-p2sh-spend`, sigop count 3. Side A accepts that side's signature plus the oracle signature. Side B accepts the same way. Side A's arm rejects side B's signature. Side A's arm rejects a signature from a key that is not the oracle. The kind stays off the product list. `NONCUSTODIAL_WALLET_KINDS` omits it. Mainnet deploy of an oracle co-sign kind stays frozen. `decompile_recognized` is true. Nothing is broadcast.
- A refundable oracle escrow from `redeem_oracle_escrow_refundable` spends on the same engine (`builder_oracle_escrow_refundable_spends_on_v2_oracle`). Outpoint id `0b…0b`, the same amounts and payload, relative lock `100`, sigop count 4. Side A and side B accept with the oracle signature and the outer IF selector. Side A's arm rejects side B's signature. The funder refund accepts at sequence `100` and is rejected at sequence `99`. The refund arm rejects a side key. The kind stays off the product list for the same wallet-list and mainnet-freeze reasons. `decompile_recognized` is true. Nothing is broadcast.
- A refundable oracle-enforced payout from `redeem_oracle_enforced_refundable` spends on the same engine (`builder_oracle_enforced_refundable_spends_on_v2_oracle`). Outpoint id `0c…0c`, the same amounts and payload, relative lock `100`, sigop count 3. The payout accepts the oracle signature then the winner signature. A non-oracle signature is rejected. A non-winner signature is rejected. The funder refund accepts at sequence `100` and is rejected at sequence `99`. The refund arm rejects the winner key. The kind stays off the product list for the same reasons. `decompile_recognized` is true. Nothing is broadcast.
- A two-ticket pool from `redeem_conditional_pool` spends on the same engine (`builder_conditional_pool_spends_on_v2_oracle`). Outpoint id `0d…0d`, version 0, payload `covex-p2sh-spend`, sigop count 4, baked fee `100000` sompi, relative lock `100`. Input 0 is the side-0 ticket at `40000000` sompi and takes the claim arm. Input 1 is the side-1 ticket at `60000000` sompi and takes the concede arm. The same preimage satisfies both. The honest output is `99900000` sompi to the claim ticket's version-0 pay-to-pubkey script. The claim accepts that payment. It rejects the other preimage, a non-owner signature, a non-fee signature, a redirect to the other ticket's owner, an output one sompi under the fee, one input, and a second output. The concede arm accepts the same payment, including a redirect, because it does not bind the recipient. It rejects the other preimage, a non-fee signature, an output one sompi under the fee, and a second output. The refund arm is the side-0 ticket alone. The owner spends at sequence `100`. Sequence `99` is rejected. The fee key is rejected. A refund paid to another key is accepted, because that arm does not bind the recipient. The kind stays off `PRODUCT_DEPLOY_KINDS`. `NONCUSTODIAL_WALLET_KINDS` omits it. Atlas JSON was not regenerated, so `engine_executable` and `satisfier_goldens_exist` stay false there. `COVEX_KIP10_BOUND_ENABLED` stays off. Nothing is broadcast.

Wallet and helper measurements, `toccata-exec replay` (the blob is the caller's transaction; the mode is not on `POST /script/exec`):

- A committed wallet hashlock claim is accepted. A forged preimage, a forged signature, and a swapped redeem are rejected. A committed two-input hashlock claim is accepted on every input. The payload is non-empty. The vendored 0.15.0 engine still runs the same bytes and is not the will-spend claim.
- A committed wallet covenant deploy is accepted on every input. A forged deployer signature is rejected. The stake lock versus the payload commit stays structural and does not call the oracle.
- The committed wallet-send signature scripts are the official empty-payload digest. `toccata-exec replay` accepts every input. Re-signing that shape with the vendored hasher aborts in debug on the empty-payload guard. That abort is not a v2 verdict, and those re-sign tests are unchanged.
- `run_spend_generic` still returns the vendored 0.15.0 engine's bool over an empty native payload. In debug, `run_spend_generic_accept_is_not_a_v2_spend` stops on that guard before a signature exists. In release, the helper's signature is accepted by the vendored engine and rejected by `toccata-exec replay`. A true result from the helper is not a v2 spend.

Still open:

- `prepare_spend_handler` returns an unsigned plan. `signed`, `broadcast`, and `exec_verified` are false, and `verification` is `unchecked`. When `COVEX_TOCCATA_PREFLIGHT` is off, `oracle_simulate` is `not checked` and the oracle is not started. When the flag is on, the handler runs the redeem in standalone mode. Standalone script `00` exits 1 with `EvalFalse`, so the label is `standalone reject. Not a signed spend.` That label is not a spend authorization. The handler does not broadcast. Checked 2026-09-30: `phase54_unsigned_prepare_oracle_is_not_a_spend` passed.
- `p2sh_spend_handler` and `submit_signed_handler` call `preflight_signed_spend_async` after the signature script is attached. `COVEX_TOCCATA_PREFLIGHT` absent, or any value other than `1`, `true`, `yes`, or `on`, returns before `submit_transaction`. The wallet path also returns before its node recheck. The error says the spend was not oracle-checked and was not broadcast. When the variable is on, the same function replays the signed transaction on `toccata-exec` and returns before submit unless that replay exits 0. A missing oracle is `Unavailable`, which is not an accept. Deploy submits, the parimutuel submit, and `broadcast.rs` are not this gate.
- `POST /script/exec` runs `toccata-exec` before the success branch. That branch returns success only when this request compiled SilverScript, the oracle accepted, and `COVEX_TOCCATA_PREFLIGHT` is on. While it is off the branch is HTTP 422, `success` false, `exec_verified` false, `verification` unchecked, `preflight` off. The engine result is not described as a rejection. A fixed-owner SilverScript redeem still compiles, and singlesig mode does not push its entry selector, so that request stays an engine rejection. `require(true)` with that selector on the existing p2sh mode is the measured accept.
- The installed covex-backend process does not have this flag and does not call the oracle. Nothing was broadcast. Nothing was installed. The flag is not set in a unit file or a default.

## P1 — disassembler and Atlas

Closed this cycle:

- Disabled set is the six post-Toccata bytes. Re-enabled splice, bitwise, and mul/div/mod bytes are executable. Overlay bytes, including `OpZkPrecompile`, are `mainnet_live`. `0xca` and `0xdb`–`0xff` stay reserved-unknown. The Atlas is regenerated from those classifiers. The oracle sweep locks the classifiers to the v2.0.1 engine.
- `POST /script/disassemble` defaults an omitted `toccata` field to true, so covenant-era bytes use their post-activation names. An explicit `toccata: false` still returns the legacy byte name. Disabled, invalid, and illegal flags follow the post-activation classifiers either way.

## P2 — SilverScript

- Production `silverc` is v1.0.0 (`/usr/local/bin/silverc`, 2026-09-11, sha256 prefix `1548bbdd`).
- It rejects locking-script compares, `checkDataSig`, byte concatenation `++`, and opcode `0xa6`.
- Build is 52 contracts in `frontend/src/lib/buildFunctions.js` that this compiler accepts. Templates are not yet generated from that compiler as their only builder.
- No full edit, compile, ABI, bind, fund, spend loop for every entrypoint is proven here.
- Eight Phase-1 kinds have a production `entry` sample under `backend/toccata-engine/samples/phase1/`. Production silverc (sha256 prefix `1548bbdd`) recompiles each source to the committed redeem hex. `toccata-exec witness` accepts the designed spend and rejects a broken one. These samples are not the `covenant_builder` redeems, and they are not installed.

## P3 — generic decoder

- `simulate_unrecognized` in `backend/src/toccata_oracle.rs` is the generic satisfier. It runs only when `decompile` reports `matched: false`. A known template is not simulated. The call is `toccata-exec p2sh` on the supplied witness. `deploy_unlock` and `spend_authorized` are false on every return, including an engine accept. A missing oracle leaves `engine_accepted` empty, which is not an accept. `unrecognized_redeem_simulation_reports_on_v2_oracle` accepts a one-byte `OP_TRUE` redeem, rejects a one-byte `OP_FALSE` redeem, and skips a singlesig redeem. The accept text says the p2sh harness is not a production transaction. Nothing is broadcast. The product list is unchanged.
- The action panel shows that report for an unrecognized redeem and renders no button. An unverified decode, a commitment mismatch, and an unregistered kind still render nothing. `renderableActions` still returns null unless the decode is matched, re-emit verified, registered, and not a commitment mismatch.


### Phase 3.7 loop

`BUILD_FUNCTIONS` has 53 ids. The palette run on 2026-09-29 compiled 52 of them with production silverc (sha256 prefix `1548bbdd`). `ticket-draw` is the continuation script and was not part of that 52. This cycle recompiled only the `signature` rule with that same compiler. `signature` now has an unsigned ABI and bind. Fund and spend stay open for every id, including `signature`. The eight Phase 1 samples are not these ids. `POST /script/exec` has no witness mode, so Sandbox Run cannot stamp exec-verified for a witness these rules would need. Nothing was broadcast.

| Entrypoint | Compile | ABI | Bind | Fund | Spend |
| --- | --- | --- | --- | --- | --- |
| `signature` | palette 2026-09-29 | unsigned plan 2026-09-30 | unsigned plan 2026-09-30 | open | open |
| `owner` | palette 2026-09-29 | open | open | open | open |
| `either` | palette 2026-09-29 | open | open | open | open |
| `either-fixed` | palette 2026-09-29 | open | open | open | open |
| `both` | palette 2026-09-29 | open | open | open | open |
| `any-of-3` | palette 2026-09-29 | open | open | open | open |
| `all-of-3` | palette 2026-09-29 | open | open | open | open |
| `two-of-3` | palette 2026-09-29 | open | open | open | open |
| `one-output` | palette 2026-09-29 | open | open | open | open |
| `one-input` | palette 2026-09-29 | open | open | open | open |
| `same-value` | palette 2026-09-29 | open | open | open | open |
| `two-outputs` | palette 2026-09-29 | open | open | open | open |
| `three-outputs` | palette 2026-09-29 | open | open | open | open |
| `share` | palette 2026-09-29 | open | open | open | open |
| `minimum` | palette 2026-09-29 | open | open | open | open |
| `fee-left` | palette 2026-09-29 | open | open | open | open |
| `exact` | palette 2026-09-29 | open | open | open | open |
| `pay-rest` | palette 2026-09-29 | open | open | open | open |
| `at-most` | palette 2026-09-29 | open | open | open | open |
| `at-least` | palette 2026-09-29 | open | open | open | open |
| `input-at-least` | palette 2026-09-29 | open | open | open | open |
| `even` | palette 2026-09-29 | open | open | open | open |
| `output-at` | palette 2026-09-29 | open | open | open | open |
| `fee-room` | palette 2026-09-29 | open | open | open | open |
| `exact-fraction` | palette 2026-09-29 | open | open | open | open |
| `larger-first` | palette 2026-09-29 | open | open | open | open |
| `input-index` | palette 2026-09-29 | open | open | open | open |
| `version` | palette 2026-09-29 | open | open | open | open |
| `age` | palette 2026-09-29 | open | open | open | open |
| `deadline` | palette 2026-09-29 | open | open | open | open |
| `branch` | palette 2026-09-29 | open | open | open | open |
| `else-if` | palette 2026-09-29 | open | open | open | open |
| `constant` | palette 2026-09-29 | open | open | open | open |
| `range` | palette 2026-09-29 | open | open | open | open |
| `arithmetic` | palette 2026-09-29 | open | open | open | open |
| `divisible` | palette 2026-09-29 | open | open | open | open |
| `blake2b` | palette 2026-09-29 | open | open | open | open |
| `sha256` | palette 2026-09-29 | open | open | open | open |
| `blake3` | palette 2026-09-29 | open | open | open | open |
| `slice` | palette 2026-09-29 | open | open | open | open |
| `equal-bytes` | palette 2026-09-29 | open | open | open | open |
| `exact-at` | palette 2026-09-29 | open | open | open | open |
| `greater` | palette 2026-09-29 | open | open | open | open |
| `not-this` | palette 2026-09-29 | open | open | open | open |
| `conserve` | palette 2026-09-29 | open | open | open | open |
| `either-count` | palette 2026-09-29 | open | open | open | open |
| `named-amount` | palette 2026-09-29 | open | open | open | open |
| `bool-path` | palette 2026-09-29 | open | open | open | open |
| `byte-len` | palette 2026-09-29 | open | open | open | open |
| `known-bytes` | palette 2026-09-29 | open | open | open | open |
| `second-path` | palette 2026-09-29 | open | open | open | open |
| `aged-path` | palette 2026-09-29 | open | open | open | open |
| `ticket-draw` | not in the 52-rule palette | open | open | open | open |

## P4 — tx v1 builder

- The production spend payload is `SPEND_MARKER_PAYLOAD` (`covex-p2sh-spend`), version 0, native subnetwork. `builder_production_sighash_spends_on_v2_oracle` signs that shape with the vendored 0.15.0 sighash. toccata-exec accepts the singlesig. It rejects a wrong key. It rejects the same signature copied onto a version-1 transaction. The vendored digests of version 0 and version 1 differ. A checksig input declared with sigop count 0 is rejected, so the free script-unit allowance is not a signature budget. A winner-bound payment signed by the same function is accepted, and a redirect to another key is rejected. The same payload and the same 0.15.0 multisig signer accept a 2-of-3 member pair and reject a single signature and a non-member (`builder_multisig_spends_on_v2_oracle`). Empty native payload remains `ZERO_HASH` only on v2. `run_spend_generic` still signs that empty shape. The prepare handler still emits this payload. Its unsigned-plan oracle label is in the open list above, and that label is not this signed replay. `p2sh_spend_handler` and `submit_signed_handler` emit this payload, then `preflight_signed_spend_async`. `COVEX_TOCCATA_PREFLIGHT` defaults off. While it is off those two handlers return before submit. While it is on they replay the signed transaction on toccata-exec and submit only after exit 0. `preflight_signed_spend_on_v2_oracle` accepts a production-marker singlesig (outpoint id `0e…0e`), rejects a wrong key, and returns `Preflight::Off` when the variable is absent. A failed start is not an accept. Checked 2026-09-29: `cargo test --bin covex-backend -- v2_oracle -- --test-threads=1` passed 24; `exec_handler_tests` passed 5. Rechecked 2026-09-30: the same `v2_oracle` filter passed 24, failed 0, filtered 799, and `check_phase1.py` passed 8 kinds. The flag is not on in this tree's defaults. Nothing was broadcast.

## P5 — indexer

- GET `/covenants/{id}` adds `covenant_id`, `lineage`, `payload`, and `zk_tags` from `indexer::detail_annotation`. No new SQL column. `parent_id` and `root_id` are null. `successors` is empty. Null is not a claim that the row is a root. `payload.raw_hex` is null on this route because the transaction payload is not stored. A decoded `kind` is present only when the stored redeem decompiles with `matched` true. An opaque script has `recognized` false and no `kind` key. `zk_tags.verified` is `none`. `proof_present` is false. `zk_tag` is null. A pushed `01a6` does not set `has_op_zk_precompile`. A bare `a6` in an optional payload sets that bit and still leaves `verified` at `none`. The crawler logs the bit from the live transaction payload and does not write the annotation. List rows do not carry these fields. Checked 2026-09-29: `detail_annotation_does_not_invent_a_kind` passed 1. A singlesig redeem of 32 bytes `0x11` decompiled as kind `singlesig`.
- Public counters are `docs/METRICS.md`. `indexed` / `total` is `COUNT(*)`. `funded` / `active` is `FUNDED_SQL` (checked balance above zero). `active_utxo` is `is_active = 1`. Those two counts are distinct. `verified_funded` is the post-activation mainnet holding count (`visible_funded_sql`). `tvl_kas` is the deploy-time sum of `amount_kaspa` on active rows, cent-rounded, and the explorer caption says deploy-time snapshot when that figure is shown. `verified_balance_kas` is the `visible_funded_sql` sum, cent-rounded, on `/status`, `/stats`, `/analytics`, and the list stats block. `paid` / `verified` is `paid_listed_sql` (paid tier and `is_active = 1`). `/stats` used to count an inactive paid row. The `/status` live sum used to skip the activation gate. Both now use the shared strings. The explorer asks `/stats?network=` for the page network. Checked 2026-09-29: `public_metrics_contract` passed 3. That fixture is in-process. It does not HTTP-pull the three routes against Postgres. `explorerFundedCountTooltip` vitest passed 6. Nothing installed. Phase 5.3 stays human-gated. No circuit was built.

## P6 — Studio

- The opcode kit reads the Atlas. Concatenation, substring, multiply, divide, and modulo wire a button. The six disabled bytes (`OpLeft`, `OpRight`, `Op2Mul`, `Op2Div`, `OpLShift`, `OpRShift`) and reserved-unknown bytes do not. Build copy no longer says Kaspa refuses concatenation, multiply, or divide. The Proof check says a constructed proof is required and that this compiler does not emit opcode `0xa6`.
- `POST /compile` success means the compiler produced bytes. That body sets `exec_verified` false and `verification` `unchecked`. The Sandbox label is `Compiled (unchecked)`.
- `POST /script/exec` is the Sandbox engine route. `success` is true only when this request compiled SilverScript, `toccata-exec` exited 0, and `COVEX_TOCCATA_PREFLIGHT` is on. The label is then `Compiled + exec-verified`. While the variable is absent that branch is not success. An engine accept of a raw script, with no SilverScript compile in that request, is not success. A rejection returns the engine stderr and exit code and is not success. The browser does not shell out. The handler and the Phase 1 builder tests share `run_toccata_exec`. Missing oracle or a timeout fails closed. The Studio label also requires `preflight` `on`.
- Proven in this tree, not installed. A fixed-owner SilverScript sample compiles, `toccata-exec` singlesig accepts the owner key, the wrong key is rejected, a mutated redeem is rejected, and a passing engine run without this request's compile is not success. `cargo test --bin covex-backend -- v2_oracle`: 9 passed. `exec_handler_tests`: 3 passed. `compile_handler_tests`: 4 passed. The DSL case skipped on the local silverc, which rejects `entry`. The DSL emitter stays on `entry` for the production compiler. Frontend vitest of the terminal labels: 49 passed.
- Build rules are the palette. Production silverc v1.0.0 (sha256 prefix `1548bbdd`) compiles all 52 silverc rules. The opcode names it emits, pushes skipped, are in `frontend/src/lib/buildPaletteOpcodes.json`. Each name is Atlas `engine_executable`, and an overlay name in that list is `mainnet_live`. Multiply, divide, and substring are rules. The draw rule is the continuation script, not one of those 52.
- Refused, with the reason on the Build page: `++` (this compiler rejects it; OpCat still executes when a script contains that byte), `checkDataSig` (function not found), locking-script compares (field access on transaction introspection is rejected; OpTxOutputSpk and OpTxInputSpk still execute when present), opcode `0xa6` (this compiler does not emit it; OpZkPrecompile needs a constructed proof, and the page does not build one). No Build rule offers those surfaces.
- `frontend/scripts/check-build-palette.mjs` recompiles the 52 rules and the four refused probes when `SILVERC_PATH` is that production compiler. Vitest `buildPaletteDrift` locks the fixture to the sources. Checked 2026-09-29: script passed, vitest 33 passed across the palette, build-function, and workbench files.
- Phase 1 kinds now also have SilverScript samples. `backend/toccata-engine/samples/check_phase1.py` recompiles them when `SILVERC_PATH` is production silverc and spends the committed redeem with `toccata-exec witness`. The engine test `phase1_silverscript_samples_spend_on_v2` spends the same redeem without silverc. Checked 2026-09-29: the script passed 8 kinds; `cargo test --all-targets` in `toccata-engine` passed 16; `cargo test --bin covex-backend -- v2_oracle` passed 9. The witness mode does not change the Phase 1 mode layouts.
- Inert action copy no longer says the pinned 0.15.0 engine cannot execute the action. The control says the action has no engine proof. `executableCopy` vitest passed 2 tests. `ENGINE_PIN` stays `kaspa-txscript 0.15.0`.
- Phase 2.5 refuses a ZK success. A `ZkKey` or `Verifier` comment, a submitted proof field (empty, dummy, or any other bytes), and opcode `0xa6` outside a push are not compile success and not exec-verified. The Atlas mark that `OpZkPrecompile` is executable is not a verified proof. No constructed proof artifact is on file. Checked 2026-09-29: `zk_proof_gate` 3 passed; compile handler refusal 2 passed; exec handler refusal 2 passed; `v2_oracle` 9 passed. Frontend vitest of the gate, executable copy, exec labels, job API, and chess claim: 53 passed. Chess win claim does not return a spend. ZK Market proof submit does not call the network and does not report accepted.
- Studio authoring bench is in this worktree, and the 2026-09-30 frontend bundle includes that bench. The backend binary was not replaced. `StudioStart` hosts five P0 starter kits (hashlock, timelock, htlc, deadman, binary_oracle_select) plus the Phase 1 samples for singlesig, relative timelock, and channel. Each kit is SilverScript, binding rows, and a sandboxed preview. Palette groups on 2026-09-30: 40 inserts, 6 disabled, 7 blocked (the compiler refusals plus `checkDataSig`), 40 parked, 164 executable opcodes with no silverc rule. `OpCheckSig` inserts the singlesig sample. `OpBlake2b` inserts the hashlock sample. `OpBlake3` inserts the blake3 rule and the button does not say Blake3 is off mainnet. `OpCheckLockTimeVerify` inserts the deadline rule (`tx.daa`), not the Phase 1 timelock file. `OpCheckSequenceVerify` inserts the age rule (`this.ageDaa`), not the Phase 1 relative timelock file. The other executable opcodes stay visible and refuse insert with `Production silverc does not emit {name} in the 52 rules.` The six disabled bytes stay disabled with the classifier reason. `++`, `checkDataSig`, locking-script compares, and opcode `0xa6` stay blocked with the existing compiler sentences. Simulate posts to the existing `/api/script/exec` route and does not shell out. A missing oracle stays `oracle missing`. A preflight-off body stays `Compiled (unchecked)`. The page has no broadcast control. Checked 2026-09-30: frontend vitest `studioAuthoring` passed 11, `StudioStart` passed 2, `buildPaletteDrift` passed 3. Production silverc `1548bbdd` compiled the hashlock kit, the `OpCheckSig` fragment, and one inserted contract with an empty constructor. This does not close a fund or spend loop. 164 executable opcodes still have no fragment.
- An earlier homepage bundle, built `2026-09-30T06:06:33.968Z`, was `/assets/index-TmDbUcku.js` while `/status` reported `c1147db700c61628487cdfc45d0ea1ff544190b1`. That pair is an earlier measurement. The current public stamp is in the Full stack section. The live backend does not call the oracle.

## P7 — product deploy and decompile

Measured from the regenerated Atlas:

- Atlas JSON `product_deploy_available` false, from the last generation: `oracle_escrow`, `oracle_escrow_refundable`, `oracle_enforced_refundable`, `multisig`, `timedecay`. This cycle did not regenerate that JSON. The worktree product list now includes multisig. The deploy button follows `PRODUCT_DEPLOY_KINDS`, not the stale Atlas flag.
- `conditional_pool` stays off the product list after its v2 golden. Atlas JSON still says `product_deploy_available` false, `mainnet_capable` false, `satisfier_goldens_exist` false, and `engine_executable` false, because this cycle did not regenerate it. That kind flag means a test reached the vendored 0.15.0 script engine. The pool's introspection bytes are rejected by that engine, and the golden calls `toccata-exec replay` instead. The Build picker and the mainnet deploy tile do not offer a new one. Recovery of an existing ticket stays in the redeem code.
- `decompile_recognized` false on builder variants: `OracleEnforced`, `ParimutuelBid`, `WinnerTakesAllBound`, `EscrowBound`, `ZkChessEvent`, `ZkMarketEscrow`, `Keep`, `Whitelist`. No interactive decode was added. `keep`, `whitelist`, `parimutuel_bid`, `winner_bound`, and `escrow_bound` stay on the product deploy list because the v2 goldens above cover the branches they advertise. Recovery is not a decode. A refreshing lock pays the covenant's own address. A pay list pays only a key already in the script. A parimutuel settlement pays the baked split, and its refund is the owner after the relative lock. A winner-bound payment pays the baked winner the input minus the baked fee. The unsigned form has no signature. An escrow payment to party A or party B pays that key the input minus the baked fee. The return is the funder's signature after the relative lock, and that arm does not bind the output. The page refuses a missing baked fee instead of guessing one.
- The Atlas JSON `product_availability` list was not edited. It already names `keep` and `whitelist`.
- Time-decaying multisig, oracle escrow, refundable oracle escrow, and refundable oracle-enforced payout each have a v2 golden and stay off the product list. The wallet spend list omits them. Mainnet deploy still refuses timedecay, and it still refuses the oracle co-sign kinds. The two-ticket pool also has a v2 golden and stays off the product list. Its wallet spend list entry is absent. `COVEX_KIP10_BOUND_ENABLED` stays off.
- Deploy lists agree. `PRODUCT_DEPLOY_KINDS` is 14 kinds: the previous 13 plus `multisig`. `frontend/src/lib/multiparty/deployGating.js` exports that same list as `MAINNET_CAPABLE_KINDS`. The unused `frontend/src/lib/deployGating.js` named `zk_game_settle` and no page imported it, so it was deleted. `timedecay`, the oracle-escrow family, `silverscript`, `conditional_pool`, and the ZK kinds stay off the list. Wallet spend controls for `oracle_escrow`, `oracle_escrow_refundable`, and `oracle_enforced_refundable` were removed from `WALLET_SPEND_KINDS` so a spend pin cannot exceed the deploy pin. Those kinds stay on `PANEL_KINDS` for a decode that already exists. `ENGINE_PIN` stays `kaspa-txscript 0.15.0`.
- `COVEX_KIP10_BOUND_ENABLED` stays off. Do not widen product deploy just because an opcode executes. `winner_bound` and `escrow_bound` stay on the product list from their earlier goldens. The flag still refuses a new deploy of those kinds.

## P8 — ZK

- `OpZkPrecompile` `0xa6` is executable on the v2.0.1 oracle when covenants are enabled, and the Atlas says so. A bare byte still fails closed for lack of a proof. No on-chain proof is constructed here. Phase 2.5 refuses compile success and exec-verified when the source carries a proof-check comment, when the request submits any proof bytes, or when opcode `0xa6` executes. Phase 5.3, a constructed proof stack, stays human-gated.
- The product ZK market stays parked. A Build proof check is a comment, not a fundable proof. Resolver co-sign stays labeled hybrid. On-chain verify is not shipped as a market.

## P9 — fuzz and mass

- Checked 2026-09-30. Hand-rolled loops, no new crate. `phase54_annotation_never_invents_a_kind` passed. `phase54_crawler_classify_stays_honest` passed. `phase54_malformed_witness_preflight_never_accepts` passed: a corrupted production-marker signature script is Off when `COVEX_TOCCATA_PREFLIGHT` is off and Rejected when it is on, never Accepted. `phase54_public_metrics_hold_on_generated_rows` passed. `phase54_silverscript_redeem_over_10000_bytes_is_refused` passed. `phase54_unsigned_prepare_oracle_is_not_a_spend` passed. The 10,000 byte redeem cap was not raised. `scripts/ci-local.sh` fast slice includes the `phase54_` filter. ZK_FUZZ=HUMAN-GATED. ZK reject fuzz is not in that filter. No circuit was built. `cargo test --bin covex-backend -- phase54_ -- --test-threads=1` passed 6, failed 0, filtered 817. This cycle did not re-run cargo. The backend binary on the box was not replaced.

## P10 — empty public gap

- The wake spine for packs A-H is closed below. Fund and spend loops for all 53 Build entrypoints stay open. Owner: a later unsigned-prepare cycle. Do not broadcast. Phase 5.3 stays HUMAN-GATED. Owner: human. The public copy is `frontend/public/GAP.md` (served as `/GAP.md`) and the changelog is `frontend/public/changelog.md`. `SHIP.md` records the handoff. Push, another install, autodeploy resume, and `COVEX_TOCCATA_PREFLIGHT` on still need the exact tokens `UNLOCK_PUSH`, `UNLOCK_INSTALL`, `UNLOCK_AUTODEPLOY`, and `UNLOCK_PREFLIGHT`.

## UI packs A-H (2026-09-30)

Measured in `/tmp/covex-sync` at HEAD `099b9214a20aca9e27bf595756827fb38c020264`, plus uncommitted edits. Product sources under `frontend/src` (tests excluded) contain zero hits for `Protect funds`, `Stay in control`, `See how it works`, `HOLDING FUNDS`, `Live DAG`, and `Still DAG`.

| Pack | State | Evidence |
| --- | --- | --- |
| A Home cards | Closed | `IntentPaths.jsx` titles and routes `/sandbox`, `/claim`, `/recover`, `#explorer-results`. Bodies are 67, 70, 51, and 48 characters. Row is `h-full min-h-36` and `lg:grid-cols-4 items-stretch`. |
| B Home CTAs | Closed | Hero `Build a covenant` links to `/sandbox`. `Explore covenants` links to `#explorer-results`. `/studio` redirects to `/sandbox`. |
| C Explore chrome | Closed | No all-caps `HOLDING FUNDS`. Interactive is teal only when that tab is selected. Indexed stays an outline. All and Search are the explorer tabs. Category filters use `glass-panel`. |
| D Claim | Closed | `/claim` renders `EnforcedDeploy claimOnly`. Form fields precede `Spend this covenant (non-custodial)`. Recover link is present. No seed, WIF, mnemonic, or private-key upload field. |
| E Event cards | Closed | `EventStudioCard` places creator and tier top-right, `eventCardTvl` bottom-left, `eventCardStatus` bottom-right. A leading `$` becomes `TVL -`. Chess, draw, and prediction rows use the same component. |
| F Studio | Closed | Four panes: Palette, SilverScript, Preview, Spend and simulate. Five P0 kits load. Bindings list control type and action. Simulate refuses a missing oracle and stays `compiled unchecked` when preflight is off. |
| G Engine wake | Closed, with 5.3 HUMAN-GATED | `scripts/ci-local.sh` fast slice includes `phase54_`. `prepare_spend_handler` stays unsigned. Signed spend handlers return before submit while `COVEX_TOCCATA_PREFLIGHT` is off. `SHIP.md` is at the repo root. ZK fuzz stays gated. Owner of 5.3: human. |
| H DAG pause | Closed | Header control before Connect Wallet. Punchlines `Too fast? Pause it.` and `Resume the DAG.`. Storage key `covex.dag.paused`. Reduced motion starts paused. The footer pill is gone. |

Vitest on 2026-09-30: `intentPaths` 4, `homeExploreChrome` 7, `DagBackground.live` 15, `studioAuthoring` 11, `eventOrder` 13, `EnforcedDeploy.claimForm` 3, `ExploreReturn` 4. 57 passed, 0 failed. Cargo `phase54_` was not re-run this cycle. The 2026-09-30 record remains 6 passed, 0 failed, 817 filtered.

Live SHA comparison: `git_commit` `4f2ead8f`, `git_commit_full` `4f2ead8f888840d1cfa2b979dd1feadc13f3d905`. Homepage script `/assets/index-CnLcpK_F.js`. `build-info.json` `builtAt` `2026-09-30T08:55:00.237Z`. Live still c1147db: NO. `/assets/index-TmDbUcku.js` at `2026-09-30T06:06:33.968Z` is the earlier homepage measurement in the Studio section. Live DONE stays no.

## Cycle 2026-09-30 signature row

Worktree HEAD `099b9214a20aca9e27bf595756827fb38c020264` plus uncommitted edits. The live comparison above is the current public stamp. Nothing in this cycle was installed.

`signature` ABI and Bind: production silverc (sha256 prefix `1548bbdd`) compiled the One signature rule. The unsigned plan lists `spend.s` (`sig`) and `spend.owner` (`pubkey`). `signed`, `broadcast`, `exec_verified`, and `prepare_spend_called` stay false. The fund line stays an intent. Fund and Spend stay open. Owner: a later fund-intent cycle. Do not broadcast.

Studio: inserting the singlesig sample binds `Construct the spend` (`tpl-singlesig-spend`). The five starter kits stay hashlock, timelock, htlc, deadman, and binary_oracle_select. Channel and relative timelock still insert as one template button. Export still omits seed, WIF, mnemonic, and private key fields. Studio EXIT stays open. Owner: the next Studio cycle.

W1 stays partial: the Build page still states the rule count from `BUILD_FUNCTIONS.length` and the four compiler refusals. Atlas counts in the authoring bench test are 210 executable, 6 disabled, 38 reserved-unknown, 2 always-illegal. The palette script was not re-run. W2 stays partial: only the `signature` unsigned row moved. W3 stays partial: `PRODUCT_DEPLOY_KINDS` is unchanged, `conditional_pool` stays off that list, and `COVEX_KIP10_BOUND_ENABLED` stays off. W4 stays partial. W5 product sources still have no `Protect funds`, `Stay in control`, `See how it works`, `HOLDING FUNDS`, `Live DAG`, or `Still DAG` outside tests. Packs A-H were not re-drained. W6 stays partial: root `SHIP.md` is present, `scripts/ci-local.sh` still filters `phase54_`, and cargo was not re-run. ZK fuzz stays HUMAN-GATED. W7 is the local preview for this cycle, recorded with the report. Live DONE stays no.

## Cycle 2026-09-30 hashlock row

Worktree HEAD `099b9214a20aca9e27bf595756827fb38c020264` plus uncommitted edits. This cycle was not installed. Live API stays `4f2ead8f888840d1cfa2b979dd1feadc13f3d905`. Live still c1147db: NO.

Build: the exact hashlock sample (`contract HashLock`) is the next unsigned row after `signature`. `data-p0-row` is `hashlock` only when that source matches and the unsigned plan is open. Witness placeholders are `spend.s` (`sig`) and `spend.pre` (`bytes`). `signed`, `broadcast`, `exec_verified`, and `prepare_spend_called` stay false. Fund and Spend stay open. Owner: a later fund-intent cycle. Do not broadcast.

Studio: the spend pane passes that same source tag into the unsigned plan. Before compile, the hashlock kit stays `data-p0-row="closed"`. Export still omits seed, WIF, mnemonic, and private key fields. Studio EXIT stays open. Owner: the next Studio cycle.

W1 stays partial. W2 stays partial: `signature` and `hashlock` are tagged. Timelock is the next untagged P0 source. W3 stays partial. W4 stays partial. W5 was not drained. W6 stays partial. Cargo was not re-run. ZK fuzz stays HUMAN-GATED. W7 is the local preview recorded with this cycle's report. Live DONE stays no.

## Cycle 2026-09-30 timelock row

Worktree HEAD `099b9214a20aca9e27bf595756827fb38c020264` plus uncommitted edits. This cycle was not installed. Live API stays `4f2ead8f888840d1cfa2b979dd1feadc13f3d905`. Live still c1147db: NO.

Build: the exact timelock sample (`contract Vault`, `tx.daa >= 1000000`) is the next unsigned row after `hashlock`. `data-p0-row` is `timelock` only when that source matches and the unsigned plan is open. The witness placeholder is `withdraw.s` (`sig`). The score stays in the script. `signed`, `broadcast`, `exec_verified`, and `prepare_spend_called` stay false. Fund and Spend stay open. Owner: a later fund-intent cycle. Do not broadcast.

Studio: the timelock kit stays `data-p0-row="closed"` before compile. After that exact source compiles, the spend pane shows `data-p0-row="timelock"`. The construct button remains `unlock` (`Construct the spend`). Export still omits seed, WIF, mnemonic, and private key fields. Studio EXIT stays open. Owner: the next Studio cycle.

W1 stays partial. W2 stays partial: `signature`, `hashlock`, and `timelock` are tagged. HTLC is the next untagged P0 source. W3 stays partial. W4 stays partial. W5 was not drained. W6 stays partial. Cargo was not re-run. ZK fuzz stays HUMAN-GATED. W7 is the local preview recorded with this cycle's report. Live DONE stays no.

## Cycle 2026-09-30 relative timelock row

Worktree HEAD `099b9214a20aca9e27bf595756827fb38c020264` plus uncommitted edits. This cycle was not installed. Live API stays `4f2ead8f888840d1cfa2b979dd1feadc13f3d905`. Live still c1147db: NO.

Build: the exact relative timelock sample (`contract Relative`, `this.ageDaa >= 100`) is the next unsigned row after `timelock`. `data-p0-row` is `relative_timelock` only when that source matches and the unsigned plan is open. The absolute Vault sample stays `timelock`. The witness placeholder is `withdraw.s` (`sig`). The output age stays in the script. `signed`, `broadcast`, `exec_verified`, and `prepare_spend_called` stay false. Fund and Spend stay open. Owner: a later fund-intent cycle. Do not broadcast.

Studio: the relative timelock template stays `data-p0-row="closed"` before compile. Its binding is `tpl-relative_timelock`. After that exact source compiles, the spend pane shows `data-p0-row="relative_timelock"`. Export still omits seed, WIF, mnemonic, and private key fields. Studio EXIT stays open. Owner: the next Studio cycle.

W1 stays partial. W2 stays partial: `signature`, `hashlock`, `timelock`, and `relative_timelock` are tagged. HTLC is the next untagged P0 source. W3 stays partial. W4 stays partial. W5 was not drained. W6 stays partial. Cargo was not re-run. ZK fuzz stays HUMAN-GATED. W7 is the local preview recorded with this cycle's report. Live DONE stays no.

## Cycle 2026-09-30 remaining P0 rows

Worktree HEAD `099b9214a20aca9e27bf595756827fb38c020264` plus uncommitted edits. This cycle was not installed. Live API stays `4f2ead8f888840d1cfa2b979dd1feadc13f3d905`. Live still c1147db: NO.

Build: the exact HTLC (`contract Swap`), channel (`contract Channel`), deadman (`contract Quiet`), and binary select (`contract Binary`) samples are unsigned rows. `data-p0-row` is that id only when the source matches and the plan is open. Witness placeholders: HTLC `claim.s` (`sig`), `claim.pre` (`bytes`), `refund.s` (`sig`); channel `coop.sa`, `coop.sb`, `timeout.s` (each `sig`); deadman `claim.s` and `inherit.s` (each `sig`); binary select `outcomeA.s`, `outcomeA.pre`, `outcomeB.s`, `outcomeB.pre`, `refund.s`. Scores and the output age stay in the script. `signed`, `broadcast`, `exec_verified`, and `prepare_spend_called` stay false. Fund and Spend stay open. Owner: a later fund-intent cycle. Do not broadcast. No new deadman was created.

Studio: the HTLC, deadman, and binary select kits, and the channel template, stay `data-p0-row="closed"` before compile. Bindings stay `claim` and `refund`, `heir`, `spend`, and `tpl-channel`. After the exact source compiles, the spend pane shows that row. Export still omits seed, WIF, mnemonic, and private key fields. Studio EXIT stays open. Owner: the next Studio cycle.

W1 palette check passed this cycle: 52 rules, refused probes rejected, production silverc prefix `1548bbdd`. The on-page gist stays `BUILD_FUNCTIONS.length` plus the four compiler refusals. W2 stays partial: the eight P0 samples are tagged, and Fund and Spend stay open. W3 stays partial. W4 stays partial. W5 was not drained. W6 stays partial. Cargo was not re-run. ZK fuzz stays HUMAN-GATED. W7 is the local preview recorded with this cycle's report. Live DONE stays no.

## Cycle 2026-09-30 share card and welcome

Worktree HEAD `099b9214a20aca9e27bf595756827fb38c020264` plus uncommitted edits. This cycle was not installed. Live API stays `4f2ead8f888840d1cfa2b979dd1feadc13f3d905`. Live still c1147db: NO.

The first screen and the share card now use one sentence: spending rules are enforced by Kaspa consensus, never by Covex, and a visitor can browse mainnet covenants, compile SilverScript, or claim a one-signature covenant. Keys stay in the wallet. The old line that a visitor can interact with any covenant is gone from `index.html`, `RouteMeta.jsx`, and `manifest.json`. The inline theme script was not edited. Fund and Spend stay open. Studio EXIT stays open. Nothing was installed.

W1 was not rechecked. W2 stays partial. W3 stays partial. W4 stays partial. W5 was not drained. W6 stays partial. Cargo was not re-run. ZK fuzz stays HUMAN-GATED. W7 is the local preview recorded with this cycle's report. Live DONE stays no.

## Cycle 2026-09-30 output binding fund gate

Worktree HEAD `099b9214a20aca9e27bf595756827fb38c020264` plus uncommitted edits. This cycle was not installed. Live API stays `4f2ead8f888840d1cfa2b979dd1feadc13f3d905`. Live still c1147db: NO.

Build: Pay one key (`winner_bound`) and Two-key escrow (`escrow_bound`) stay on the 14-kind product list. The Deploy button and the amount field on Build refuse both until output binding is enabled. The closed sentence matches the Build footer for the escrow. Keep stays fundable from this card, and `buildDeploySpec` still returns a spec for the closed ids. Fund and Spend on the unsigned SilverScript plan stay open. No prepare_spend call was added. `keep` was not stripped.

Studio: `insertTemplate` for `winner_bound` and `escrow_bound` returns those same closed sentences. `keep` stays `Off this starter list.` The held buttons carry the reason on `data-reason`. Studio EXIT stays open. Preflight stays off.

W1 was not rechecked. W2 stays partial. W3 stays partial. W4 stays partial. W5 was not drained. W6 stays partial. Cargo was not re-run. ZK fuzz stays HUMAN-GATED. W7 is the local preview recorded with this cycle's report: escrow and winner fund controls disabled, keep amount accepted, no prepare-deploy. Live DONE stays no.

## Cycle 2026-09-30 roster fund and draw payment

Worktree HEAD `099b9214a20aca9e27bf595756827fb38c020264` plus uncommitted edits. This cycle was not installed. Live API stays `4f2ead8f888840d1cfa2b979dd1feadc13f3d905`. Live still c1147db: NO.

Build: `parimutuel_bid` stays on the 14-kind product list. The Deploy button and the amount field refuse it. The sentence is the recovery-only reason: the covenant does not bind every settlement input to a funded roster ticket. New joins, freezes, locks, and settlement broadcasts stay disabled. Locked buyers retain the CSV refund path. `buildDeploySpec` still returns a spec. Keep and whitelist stay fundable from this card. Output binding stays closed for `winner_bound` and `escrow_bound`. Fund and Spend on the unsigned SilverScript plan stay open.

Studio: `insertTemplate('parimutuel_bid')` returns that same reason. `keep` stays `Off this starter list.` Studio EXIT stays open. Preflight stays off.

Draw: the `/raffle` payment control stays disabled. The page says this draw stays closed until a continuation spend is enforced and that this page will not take KAS. `putIn` returns before a broadcast. Creator share, open, and return were not widened.

W1 was not rechecked. W2 stays partial. W3 stays partial. W4 stays partial. W5 was not drained. W6 stays partial. Cargo was not re-run. ZK fuzz stays HUMAN-GATED. W7 is the local preview recorded with this cycle's report. Live DONE stays no.

## Cycle 2026-09-30 market page funding

Worktree HEAD `099b9214a20aca9e27bf595756827fb38c020264` plus uncommitted edits. This cycle was not installed. Live API stays `4f2ead8f888840d1cfa2b979dd1feadc13f3d905`. Live still c1147db: NO. Measured tip DAA `553594627`, `behind_daa` 0, not stalled.

Markets: the catalogue create control and the detail join, freeze, lock, and settle controls stay closed even when the API reports `recovery_only` false and `new_market_funding_enabled` true. The page shows the recovery sentence and a disabled Closed control. `create`, `join`, `takeSide`, `lockBid`, `freezeRoster`, `settle`, `applyStudioAction`, and `lockMarketTicket` return that sentence before `prepareWalletWindow` or a fetch. Studio Buy YES and Buy NO still reach `join(s, amt)` only after that return. The CSV refund button stays. `marketCapabilities` still reports funding enabled for an explicit non-recovery payload. `new_market_funding_enabled()` and `settlement_broadcast_enabled()` were not flipped. A crafted client can still reach the live join handler until those Rust functions change.

Build: `parimutuel_bid` stays on the 14-kind product list. Deploy and the amount field still refuse it. Keep and whitelist stay fundable. Output binding stays closed for `winner_bound` and `escrow_bound`. `buildDeploySpec` still returns a spec. Fund and Spend on the unsigned SilverScript plan stay open.

Recover: the parimutuel settle branch shows the same sentence. Sign & broadcast and Sign & export stay disabled on that branch. The roster loader returns before a covenant fetch. The refund branch stays. `run` throws the sentence before `buildParimutuelTransaction` and before `broadcast` when the branch is settle.

Studio EXIT stays open. Preflight stays off. `keep` stays off the starter list.

W1 was not rechecked. W2 stays partial. W3 stays partial. W4 stays partial. W5 was not drained. W6 stays partial. Cargo was not re-run. ZK fuzz stays HUMAN-GATED. W7 is the local preview recorded with this cycle's report. Live DONE stays no.

## Cycle 2026-09-30 roster handler refusal

Worktree HEAD `099b9214a20aca9e27bf595756827fb38c020264` plus uncommitted edits. This cycle was not installed. Live API stays `4f2ead8f888840d1cfa2b979dd1feadc13f3d905`. Live still c1147db: NO. Measured tip DAA `553607385`, `behind_daa` 0, not stalled.

Engine: `roster_funding_closed()` returns true. `new_market_funding_enabled()` and `settlement_broadcast_enabled()` still return true. Create, create challenge, join, join challenge, freeze, freeze challenge, and `freeze_market` return the recovery sentence and code `parimutuel_recovery_only` before the older funding flag. An intent bid spec and an intent lock record return that same sentence. A locked ticket spec still builds. `named_settlement_block` still gates settlement. The relayer was left on that gate. The unit test `parimutuel::tests::roster_funding_actions_stay_closed_while_funding_flags_stay_on` compiled from a copy outside `/tmp` and passed. That test checks the flags, the refusal JSON, and the handler source order. It does not boot the server. The installed backend binary is unchanged, so a direct client can still reach the live join handler.

Recover: conditional pool claim and concede return before `buildPoolTransaction` and before `broadcast`. The panel shows the closed sentence and a disabled Closed control. The refund branch stays. `conditional_pool` stays off the 14-kind product list. Parimutuel settle stays closed. The CSV refund stays.

Build: `parimutuel_bid` stays refused. Keep still accepts amount 1 and its Deploy control stays enabled. That control was not clicked. Output binding stays closed for `winner_bound` and `escrow_bound`. Fund and Spend on the unsigned SilverScript plan stay open.

Studio EXIT stays open. Preflight stays off. `keep` stays off the starter list.

W1 was not rechecked. W2 stays partial. W3 stays partial. W4 stays partial. W5 was not drained. W6 stays partial. The full v2_oracle suite and phase54 were not re-run. ZK fuzz stays HUMAN-GATED. W7 is the local preview recorded with this cycle's report: the markets catalogue and detail stay closed under a funding-enabled fixture, keep amount 1 was accepted and not deployed, conditional pool claim and concede stay closed, the refund branch stays selectable, and no POST was sent. Live DONE stays no.

## Cycle 2026-09-30 catalogue disclosure

Worktree HEAD `099b9214a20aca9e27bf595756827fb38c020264` plus uncommitted edits. This cycle was not installed. Live API stays `4f2ead8f888840d1cfa2b979dd1feadc13f3d905`. Live still c1147db: NO. Measured tip DAA `553617573`, `behind_daa` 0, not stalled.

Engine: `stamp_roster_catalogue` adds `capability_code` `parimutuel_recovery_only`, `capability_reason` set to the recovery sentence, and `roster_funding_closed` true. It does not write `recovery_only`. The create success body, each catalogue row, the catalogue envelope, market detail, and the event index call it. Those bodies still set `recovery_only` false beside `new_market_funding_enabled()` and `settlement_broadcast_enabled()`, and both functions still return true. Settlement still uses `named_settlement_block`. The unit test `parimutuel::tests::roster_funding_actions_stay_closed_while_funding_flags_stay_on` compiled from a copy outside `/tmp` and passed: 1 passed, 827 filtered. It checks the stamp, the flags, and that settle does not call the stamp. It does not boot the server. The installed backend binary is unchanged, so the public catalogue still omits the sentence.

Markets: the closed panels show the server sentence when `capability_reason` matches it, and the local sentence when it does not. When the payload reports funding as enabled, the panel says this response reports new funding as enabled and that new tickets and new markets stay closed on this page. A joining row on this page no longer displays Open for tickets. Create, join, freeze, lock, and settle stay closed. `marketCapabilities` still reports funding enabled for an explicit non-recovery payload. The CSV refund stays.

Build: keep still accepts amount 1 and its Deploy control stays enabled. That control was not clicked. `parimutuel_bid` stays refused. Output binding stays closed for `winner_bound` and `escrow_bound`.

Studio EXIT stays open. Preflight stays off. `keep` stays off the starter list.

W1 was not rechecked. W2 stays partial. W3 stays partial. W4 stays partial. W5 was not drained. W6 stays partial. The full v2_oracle suite and phase54 were not re-run. ZK fuzz stays HUMAN-GATED. W7 is the local preview recorded with this cycle's report: the markets catalogue and detail stay closed under a funding-enabled fixture, the server sentence and the flag note are visible, a payload whose capability reason is ready still shows the local sentence and stays closed, the row status says new tickets stay closed, keep amount 1 was accepted and not deployed, parimutuel deploy stays refused, and no POST was sent. Live DONE stays no.

## Cycle 2026-09-30 hosted spend buttons

Worktree HEAD `099b9214a20aca9e27bf595756827fb38c020264` plus uncommitted edits. This cycle was not installed. Live API stays `4f2ead8f888840d1cfa2b979dd1feadc13f3d905`. Live still c1147db: NO. Measured tip DAA `553637230`, `behind_daa` 0, not stalled.

Engine: `market_event_projection` still passes `new_market_funding_enabled()` into the lifecycle snapshot, so a joining market stays `open` and its publication section stays `active`. When `roster_funding_closed()` is true, the returned event sets `buy_actions_enabled` false. `new_market_funding_enabled()` and `settlement_broadcast_enabled()` still return true. Catalogue rows still set `recovery_only` false. `stamp_roster_catalogue` stays. The unit test `parimutuel::tests::joining_projection_keeps_discovery_and_disables_buy_while_roster_funding_stays_closed` compiled from a copy outside `/tmp` and passed: 1 passed, 828 filtered. It checks the lifecycle, the publication section, and the buy flag. It does not boot the server. The installed backend binary is unchanged, so public event JSON still reports ticket buying as enabled.

Studio: the Covenant desk recipe hosts a page on a covenant that already exists. Opcode chips become buttons only when one spend names that opcode. Push bytes stay labels. OpcodeActionBar, BranchList, and the native lock bar name the helper and the opcodes and open Recover for the indexed covenant. The desk button is `spend`, labeled Open a recorded spend. It does not call deposit. `suggestedRecipeId({})` stays `explain`. When `buy_actions_enabled` is false, a deposit click posts nothing and a recorded spend still opens Recover.

No community event, raffle, vault, or dead-man switch was created. New tickets and new deposits stay closed because the roster covenant does not bind every settlement input to a funded ticket. No wallet was connected. No KAS was locked.

Build: keep still accepts amount 1 and its Deploy control stays enabled. That control was not clicked. `parimutuel_bid` stays refused. Output binding stays closed for `winner_bound` and `escrow_bound`. Fund and Spend on the unsigned SilverScript plan stay open.

Studio EXIT stays open. Preflight stays off. `keep` stays off the starter list.

W1 was not rechecked. W2 stays partial. W3 stays partial. W4 stays partial. W5 was not drained. W6 stays partial. The full v2_oracle suite and phase54 were not re-run. ZK fuzz stays HUMAN-GATED. W7 is the local preview recorded with this cycle's report: a singlesig creator page showed Push(32) as a label and OpCheckSig as a button, Sign and spend and Open a recorded spend opened Recover with kind singlesig and branch claim, phone chip and Sign and spend were at least 44px, and no prepare-spend, submit, or broadcast POST was sent. Live DONE stays no.

## Cycle 2026-09-30 continuation replay

Worktree HEAD `099b9214a20aca9e27bf595756827fb38c020264` plus uncommitted edits. This cycle was not installed. Live API stays `4f2ead8f888840d1cfa2b979dd1feadc13f3d905`. Live still c1147db: NO. Measured tip DAA `553653991`, `behind_daa` 0, not stalled.

Engine: the ten-ticket continuation buy still uses `redeem()`. The local interpreter accepts that buy and rejects a short output and a stolen key. `toccata-exec replay` rejects the same honest buy with `CleanStack(1)` when the version-0 sigop count is 1. Sigop 0 is over the script-unit budget. The redeem has no checksig. The next-lock check pushes one success value, and the script pushes a second success value after the branches, so the engine stops on the extra stack item. A short output and a stolen key fail before that stack rule. The redeem bytes were not changed, so the live draw address stays on those bytes. `COVEX_TOCCATA_PREFLIGHT` stayed off. Nothing was broadcast. The unit test `pool10k::tests::the_consensus_engine_rejects_a_simulated_ten_ticket_buy_for_a_dirty_stack` compiled from a copy outside `/tmp` and passed: 1 passed, 829 filtered. It does not boot the server.

Draw page: the page states that the consensus engine rejects a simulated ten-ticket continuation because the script leaves an extra value on the stack, and that this page still will not take KAS until that spend is on mainnet. The payment control stays Closed and disabled. `putIn` still returns before a ticket plan or a broadcast. Creator share, open draw, and return newest stay available and were not clicked.

No community event, market, raffle, vault, or dead-man switch was created. No wallet was connected. No KAS was locked. This replay does not pay a winner, so the event score stays 0%.

Build: keep still accepts amount 1 and its Deploy control stays enabled. That control was not clicked. `parimutuel_bid` stays refused. Output binding stays closed for `winner_bound` and `escrow_bound`. Fund and Spend on the unsigned SilverScript plan stay open.

Studio EXIT stays open. Preflight stays off. `keep` stays off the starter list.

W1 was not rechecked. W2 stays partial. W3 stays partial. W4 stays partial. W5 was not drained. W6 stays partial. The full v2_oracle suite and phase54 were not re-run. ZK fuzz stays HUMAN-GATED. W7 is the local preview recorded with this cycle's report: the draw page showed the closed payment sentence and the consensus rejection, the Closed button stayed disabled, the phone Closed control was 48px, and no prepare-spend, submit, or broadcast POST was sent. Live DONE stays no.

## Cycle 2026-09-30 unfunded one-stack continuation

Worktree HEAD `099b9214a20aca9e27bf595756827fb38c020264` plus uncommitted edits. This cycle was not installed. Live API stays `4f2ead8f888840d1cfa2b979dd1feadc13f3d905`. Live still c1147db: NO. Measured tip DAA `553789687`, `behind_daa` 0, not stalled.

Engine: `redeem()` stayed on the snapshot blake2b `401aad078f1397c72a31e2ccdd77d6852f1ac07057fea710e2a26591396a4cd5`, 3507 bytes. The funded ten-ticket continuation still fails `toccata-exec replay` with `CleanStack(1)` at sigop 1. A separate test-only script drops the inner success push on the buy, claim, draw, and unwind branches, so each branch finishes on the one success value after the branches. The code is stored twice, so that script is 8 bytes shorter. `toccata-exec replay` accepts the same simulated ten-ticket buy of that script at sigop 1. Sigop 0 is still over the script-unit budget. A short output and a stolen key fail before the stack rule. The local interpreter accepts the honest buy and rejects those two lies. The funded draw address stays on the old bytes. The separate script is not published and holds no KAS. `COVEX_TOCCATA_PREFLIGHT` stayed off. Nothing was broadcast. The unit tests `pool10k::tests::the_consensus_engine_rejects_a_simulated_ten_ticket_buy_for_a_dirty_stack` and `pool10k::tests::the_consensus_engine_accepts_an_unfunded_one_stack_ten_ticket_buy` compiled from a copy outside `/tmp` and passed: 2 passed, 829 filtered. They do not boot the server.

Draw page: the page still states that the consensus engine rejects the funded script because it leaves an extra value on the stack, and that this page still will not take KAS until that spend is on mainnet. It also states that a separate script finishes that same simulated ten-ticket continuation with one stack value, that the script is not the funded draw, that it holds no KAS, and that this page will not use it to take KAS. The payment control stays Closed and disabled. `putIn` still returns before a ticket plan or a broadcast. Creator share, open draw, and return newest stay available and were not clicked.

No community event, market, raffle, vault, or dead-man switch was created. No wallet was connected. No KAS was locked. This replay does not pay a winner, so the event score stays 0%.

Build: keep still accepts amount 1 and its Deploy control stays enabled. That control was not clicked. `parimutuel_bid` stays refused. Output binding stays closed for `winner_bound` and `escrow_bound`. Fund and Spend on the unsigned SilverScript plan stay open.

Studio EXIT stays open. Preflight stays off. `keep` stays off the starter list.

W1 was not rechecked. W2 stays partial. W3 stays partial. W4 stays partial. W5 was not drained. W6 stays partial. The full v2_oracle suite and phase54 were not re-run. ZK fuzz stays HUMAN-GATED. W7 is the local preview recorded with this cycle's report: the draw page showed the closed payment sentence, the funded consensus rejection, and the separate unfunded sentence, the Closed button stayed disabled, the phone Closed control was 48px, and no prepare-spend, submit, or broadcast POST was sent. Live DONE stays no.

## Cycle 2026-09-30 one-stack fee draw and return

Worktree HEAD `099b9214a20aca9e27bf595756827fb38c020264` plus uncommitted edits. This cycle was not installed. Live API stays `4f2ead8f888840d1cfa2b979dd1feadc13f3d905`. Live still c1147db: NO. Measured tip DAA `553806248`, `behind_daa` 0, not stalled.

Engine: `redeem()` stayed on the snapshot blake2b `401aad078f1397c72a31e2ccdd77d6852f1ac07057fea710e2a26591396a4cd5`. The funded ten-ticket continuation still fails `CleanStack(1)`. The separate one-stack script passes `toccata-exec replay` at sigop 1 for the creator fee, the full draw payment, the return after DAA 580,000,000, and a ten-ticket buy that includes a change output. A stolen fee, the wrong secret, and an early return fail before the stack rule. The separate script is not published and holds no KAS. `COVEX_TOCCATA_PREFLIGHT` stayed off. Nothing was broadcast. The unit test `pool10k::tests::the_consensus_engine_accepts_unfunded_one_stack_fee_draw_return_and_change` compiled from a copy outside `/tmp` and passed: 1 passed, 831 filtered. It does not boot the server.

Draw page: payment stays Closed. The page states the funded script rejection and that the separate script passes those four simulated spends. `putIn` still returns before a ticket plan or a broadcast. The unused ticket plan now commits sigop 1, which is the mass commitment the replay accepts. Creator share, open draw, and return newest stay on the funded script and were not clicked.

No community event, market, raffle, vault, or dead-man switch was created. No wallet was connected. No KAS was locked. This replay does not pay a winner on mainnet, so the event score stays 0%.

Build: keep still accepts amount 1 and its Deploy control stays enabled. That control was not clicked. `parimutuel_bid` stays refused. Output binding stays closed for `winner_bound` and `escrow_bound`. Fund and Spend on the unsigned SilverScript plan stay open.

Studio EXIT stays open. Preflight stays off. `keep` stays off the starter list.

W1 was not rechecked. W2 stays partial. W3 stays partial. W4 stays partial. W5 was not drained. W6 stays partial. The full v2_oracle suite and phase54 were not re-run. ZK fuzz stays HUMAN-GATED. W7 is the local preview recorded with this cycle's report: the draw page showed the closed payment sentence, the funded consensus rejection, and the separate-script acceptance, the Closed button stayed disabled, the phone Closed control was 48px, and no prepare-spend, submit, or broadcast POST was sent. Live DONE stays no.

## Cycle 2026-09-30 relay fee and mass

Worktree HEAD `099b9214a20aca9e27bf595756827fb38c020264` plus uncommitted edits. This cycle was not installed. Live API stays `4f2ead8f888840d1cfa2b979dd1feadc13f3d905`. Live still c1147db: NO. Measured tip DAA `553816489`, `behind_daa` 0, not stalled. `mainnet_ready` is true because the indexer is on mainnet.

Engine: `redeem()` stayed on blake2b `401aad078f1397c72a31e2ccdd77d6852f1ac07057fea710e2a26591396a4cd5`. The funded script still fails `CleanStack(1)`. The separate one-stack script is unpublished and holds no KAS. Its zero-fee shapes fit a kaspad 2.1.0 block and pay a miner fee of 0, which is under the relay floor, so a node would refuse them. Columns are signature-script bytes, estimated size, compute mass, transient mass, normalized transient, storage mass, miner fee sompi, required fee sompi:

- creator fee: 3503, 3754, 5484, 15016, 7508, 5002, 0, 750800
- full draw: 3895, 4145, 5865, 16580, 8290, 50, 0, 829000
- newest return: 4228, 4479, 6209, 17916, 8958, 236, 0, 895800
- ten-ticket buy with change: 4228, 4531, 6261, 18124, 9062, 14999, 0, 906200

The same four paths pass `toccata-exec replay` at covenant sigop 1 when the values leave the relay fee. The fee input is a 66-byte unsigned placeholder. A stolen fee with that input is rejected before `CleanStack`. Paid rows:

- creator fee: 3503, 3872, 6602, 15488, 7744, 0, 774400, 774400
- full draw: 3895, 4263, 6983, 17052, 8526, 0, 852600, 852600
- newest return: 4228, 4597, 7327, 18388, 9194, 0, 919400, 919400
- ten-ticket buy: 4228, 4597, 7327, 18388, 9194, 15373, 919400, 919400

Signature scripts are 3503 to 4228 bytes, inside the 250000 byte limit. Compute mass stays under 500000, storage mass under 500000, and transient mass under 1000000. The relay rate is 100 sompi per gram of the larger of compute mass and transient mass after the one-half normalization. Standard scripts here have storage plurality 1. Outpoints are fake. `COVEX_TOCCATA_PREFLIGHT` stayed off. Nothing was broadcast. The unit test `pool10k::tests::the_one_stack_spends_fit_post_toccata_mass_when_the_relay_fee_is_left` compiled from a copy outside `/tmp` and passed: 1 passed, 832 filtered. It does not boot the server.

Draw page: payment stays Closed. The page states the funded rejection, the separate-script acceptance, and that the zero-fee shapes would be refused while the relay-fee shapes pass the engine. `putIn` still returns before a ticket plan or a broadcast. Creator share, open draw, and return newest were not clicked.

No community event, market, raffle, vault, or dead-man switch was created. No wallet was connected. No KAS was locked. The passing script has no mainnet coin. Creating that coin is a spend, and that spend stays locked. The event score stays 0%. Safe public use stays 53%.

Build: keep still accepts amount 1 and its Deploy control stays enabled. That control was not clicked. `parimutuel_bid` stays refused. Output binding stays closed for `winner_bound` and `escrow_bound`. Fund and Spend on the unsigned SilverScript plan stay open.

Studio EXIT stays open. Preflight stays off. `keep` stays off the starter list.

W1 was not rechecked. W2 stays partial. W3 stays partial. W4 stays partial. W5 was not drained. W6 stays partial. The full v2_oracle suite and phase54 were not re-run. ZK fuzz stays HUMAN-GATED. W7 is the local preview recorded with this cycle's report: the draw page showed the closed payment sentence, the funded consensus rejection, the separate-script acceptance, and the relay-fee sentence, the Closed button stayed disabled, the desktop Closed control was 60px, the phone Closed control was 48px, and no prepare-spend, submit, or broadcast POST was sent. Live DONE stays no.

## Cycle 2026-09-30 signed relay fee

Worktree HEAD `099b9214a20aca9e27bf595756827fb38c020264` plus uncommitted edits. This cycle was not installed. Live API stays `4f2ead8f888840d1cfa2b979dd1feadc13f3d905`. Live still c1147db: NO. Measured tip DAA `553825557`, `behind_daa` 0, not stalled. `mainnet_ready` is true because the indexer is on mainnet.

Engine: `redeem()` stayed on blake2b `401aad078f1397c72a31e2ccdd77d6852f1ac07057fea710e2a26591396a4cd5`. The funded script still fails `CleanStack(1)`. The separate one-stack script is unpublished and holds no KAS. Its fee input is a 66-byte Schnorr signature over payload `covex-p2sh-spend`, from test secret `0x42` repeated, on a fake outpoint. Official `toccata-exec replay` accepts the covenant input and the fee input for the creator fee, the full draw, the newest return, and a ten-ticket buy with change. Flipping one signature byte is rejected on the fee input and still accepted on the covenant input. A stolen fee is rejected on the covenant input and accepted on the fee input. The 16-byte payload moves each paid row by 16 bytes of size, 16 of compute mass, 64 of transient mass, 32 of normalized transient mass, and 3200 sompi of relay fee. Columns are signature-script bytes, estimated size, compute mass, transient mass, normalized transient, storage mass, miner fee sompi, required fee sompi:

- creator fee: 3503, 3888, 6618, 15552, 7776, 0, 777600, 777600
- stolen fee: 3503, 3888, 6618, 15552, 7776, 0, 777600, 777600
- full draw: 3895, 4279, 6999, 17116, 8558, 0, 855800, 855800
- newest return: 4228, 4613, 7343, 18452, 9226, 0, 922600, 922600
- ten-ticket buy: 4228, 4613, 7343, 18452, 9226, 15374, 922600, 922600

Signature scripts are 3503 to 4228 bytes, inside the 250000 byte limit. Compute mass stays under 500000, storage mass under 500000, and transient mass under 1000000. `COVEX_TOCCATA_PREFLIGHT` stayed off. The official oracle binary was not rebuilt. Nothing was broadcast. The unit test `pool10k::tests::the_consensus_engine_accepts_a_signed_relay_fee_input` compiled from a copy outside `/tmp` and passed: 1 passed, 833 filtered. It does not boot the server.

Draw page: payment stays Closed. The page states that the second input carries a signature the engine accepts, that a wrong signature on that input is rejected, and that the signature spends a fake coin. `putIn` still returns before a ticket plan or a broadcast. Creator share, open draw, and return newest were not clicked.

No community event, market, raffle, vault, or dead-man switch was created. No wallet was connected. No KAS was locked. The passing script has no mainnet coin. Creating that coin is a spend, and that spend stays locked. The event score stays 0%. Safe public use stays 53%.

Build: keep still accepts amount 1 and its Deploy control stays enabled. That control was not clicked. `parimutuel_bid` stays refused. Output binding stays closed for `winner_bound` and `escrow_bound`. Fund and Spend on the unsigned SilverScript plan stay open.

Studio EXIT stays open. Preflight stays off. `keep` stays off the starter list.

W1 was not rechecked. W2 stays partial. W3 stays partial. W4 stays partial. W5 was not drained. W6 stays partial. The full v2_oracle suite and phase54 were not re-run. ZK fuzz stays HUMAN-GATED. W7 is the local preview recorded with this cycle's report: the draw page showed the closed payment sentence, the funded consensus rejection, the separate-script acceptance, and the signed relay-fee sentence, the Closed button stayed disabled, the desktop Closed control was 60px, the phone Closed control was 48px, and no prepare-spend, submit, or broadcast POST was sent. Live DONE stays no.

## Cycle 2026-09-30 funded signature still fails

Worktree HEAD `099b9214a20aca9e27bf595756827fb38c020264` plus uncommitted edits. This cycle was not installed. Live API stays `4f2ead8f888840d1cfa2b979dd1feadc13f3d905`. Live still c1147db: NO. Measured tip DAA `553832123`, `behind_daa` 0, not stalled. `mainnet_ready` is true because the indexer is on mainnet.

Engine: `redeem()` stayed on blake2b `401aad078f1397c72a31e2ccdd77d6852f1ac07057fea710e2a26591396a4cd5`. Those bytes are the live draw and the bytes Build compiles for the continuation source. A Schnorr signature on the fee input, over payload `covex-p2sh-spend` and test secret `0x42` repeated, does not clear the stack rejection. Official `toccata-exec replay` returns `CleanStack(1)` for the covenant input and accepts the fee input on the creator fee, the full draw, the newest return, and a ten-ticket buy. A stolen fee is rejected before `CleanStack`, and the fee signature on that theft still verifies. The unpublished one-stack script stayed a different byte string. Outpoints are fake. Columns are signature-script bytes, estimated size, compute mass, transient mass, normalized transient, storage mass, miner fee sompi, required fee sompi:

- creator fee: 3511, 3896, 6626, 15584, 7792, 0, 779200, 779200
- stolen fee: 3511, 3896, 6626, 15584, 7792, 0, 779200, 779200
- full draw: 3903, 4287, 7007, 17148, 8574, 0, 857400, 857400
- newest return: 4236, 4621, 7351, 18484, 9242, 0, 924200, 924200
- ten-ticket buy: 4236, 4621, 7351, 18484, 9242, 15375, 924200, 924200

The funded signature script is 8 bytes longer than the unpublished signed row. Signature scripts stay inside the 250000 byte limit. Compute mass stays under 500000, storage mass under 500000, and transient mass under 1000000. `COVEX_TOCCATA_PREFLIGHT` stayed off. The official oracle binary was not rebuilt. Nothing was broadcast. The unit test `pool10k::tests::the_funded_draw_still_fails_cleanstack_when_the_fee_signature_is_valid` compiled from a copy outside `/tmp` and passed: 1 passed, 834 filtered. It does not boot the server.

Build: compiling the continuation source shows the live lock `kaspa:pqryyu38nkqnhg8lv9nc9dm3lcx46hyg9n853hgyevw6qna50w4axd09y5vc2` and states the four rejections. The compiler line says silverc does not emit this script and Deploy on Kaspa does not fund this lock. The draw page states the same four rejections and keeps payment Closed. `putIn` still returns before a ticket plan or a broadcast. Creator share, open draw, and return newest were not clicked.

No community event, market, raffle, vault, or dead-man switch was created. No wallet was connected. No KAS was locked. The passing script has no mainnet coin. Creating that coin is a spend, and that spend stays locked. The event score stays 0%. Safe public use stays 53%.

`parimutuel_bid` stays refused. Output binding stays closed for `winner_bound` and `escrow_bound`. Fund and Spend on the unsigned SilverScript plan stay open.

Studio EXIT stays open. Preflight stays off. `keep` stays off the starter list.

W1 was not rechecked. W2 stays partial. W3 stays partial. W4 stays partial. W5 was not drained. W6 stays partial. The full v2_oracle suite and phase54 were not re-run. ZK fuzz stays HUMAN-GATED. W7 is the local preview recorded with this cycle's report: the draw page showed the four-path rejection with a valid fee signature, the Closed button stayed disabled, the desktop Closed control was 60px, the phone Closed control was 48px, Build compiled the continuation onto the live lock and showed the same rejection, and no prepare-spend, submit, compile, or broadcast POST was sent. Live DONE stays no.

## Cycle 2026-10-01 extra output

Worktree HEAD `099b9214a20aca9e27bf595756827fb38c020264` plus uncommitted edits. This cycle was not installed. Live API stays `4f2ead8f888840d1cfa2b979dd1feadc13f3d905`. Live still c1147db: NO. Measured tip DAA `554502820`, `behind_daa` 0, not stalled. `mainnet_ready` is true because the indexer is on mainnet.

Engine: `redeem()` stayed on blake2b `401aad078f1397c72a31e2ccdd77d6852f1ac07057fea710e2a26591396a4cd5`. The extra-output spends use the unpublished one-stack script. A third output of 20000000 sompi, paid by the signed fee input to a fake key, still passes `toccata-exec replay` on both inputs for the creator-fee spend and the full draw. Moving one sompi from the continuing covenant output, or from the prize, into that third output is rejected before `CleanStack`. The fee signature on the skim still verifies. The script does not limit the output count. It does bind those covenant outputs. Outpoints are fake. Columns are signature-script bytes, estimated size, compute mass, transient mass, normalized transient, storage mass, miner fee sompi, required fee sompi:

- creator fee with a third output: 3503, 3940, 7030, 15760, 7880, 54710, 788000, 788000
- creator fee skim: 3503, 3940, 7030, 15760, 7880, 54709, 788000, 788000
- full draw with a third output: 3895, 4331, 7411, 17324, 8662, 50048, 866200, 866200
- full draw skim: 3895, 4331, 7411, 17324, 8662, 50047, 866200, 866200

Storage mass is above zero because the third output is small next to the covenant outputs, and it stays under 500000. The relay fee is still the normalized transient mass at 100 sompi per gram. Signature scripts stay inside the 250000 byte limit. Compute mass stays under 500000 and transient mass under 1000000. `COVEX_TOCCATA_PREFLIGHT` stayed off. The official oracle binary was not rebuilt. Nothing was broadcast. The unit test `pool10k::tests::an_extra_output_cannot_take_value_from_the_covenant` compiled from a copy outside `/tmp` and passed: 1 passed, 835 filtered. It does not boot the server.

Draw page: the creator-share card and the prize card no longer say the creator can take the share at any time or that the ticket is paid the prize. They say this funded script cannot pay either one. The page states the third-output result. Payment stays Closed. `putIn` still returns before a ticket plan or a broadcast. Creator share, open draw, and return newest were not clicked.

No community event, market, raffle, vault, or dead-man switch was created. No wallet was connected. No KAS was locked. The passing script has no mainnet coin. Creating that coin is a spend, and that spend stays locked. The event score stays 0%. Safe public use stays 53%.

`parimutuel_bid` stays refused. Output binding stays closed for `winner_bound` and `escrow_bound`. Fund and Spend on the unsigned SilverScript plan stay open.

Studio EXIT stays open. Preflight stays off. `keep` stays off the starter list.

W1 was not rechecked. W2 stays partial. W3 stays partial. W4 stays partial. W5 was not drained. W6 stays partial. The full v2_oracle suite and phase54 were not re-run. ZK fuzz stays HUMAN-GATED. W7 is the local preview recorded with this cycle's report: the draw page showed the third-output sentence, the closed payment sentence, and the funded rejection, the Closed button stayed disabled, the desktop Closed control was 60px, the phone Closed control was 48px, and no prepare-spend, submit, or broadcast POST was sent. Live DONE stays no.

## Cycle 2026-10-01 buy change

Worktree HEAD `099b9214a20aca9e27bf595756827fb38c020264` plus uncommitted edits. This cycle was not installed. Live API stays `4f2ead8f888840d1cfa2b979dd1feadc13f3d905`. Live still c1147db: NO. Measured tip DAA `554515814`, `behind_daa` 0, not stalled. `mainnet_ready` is true because the indexer is on mainnet.

Engine: `redeem()` stayed on blake2b `401aad078f1397c72a31e2ccdd77d6852f1ac07057fea710e2a26591396a4cd5`. The buy spends use the unpublished one-stack script. A ten-ticket buy whose change of 50000000 sompi pays a key other than the ticket owner still passes `toccata-exec replay` on both inputs. Moving one sompi from the continuation output into that change output is rejected before `CleanStack`. The fee signature on the skim still verifies. The script checks the continuation output. It does not check the change output. The continuation output is the lock after that buy records the ticket owner. Outpoints are fake. Columns are signature-script bytes, estimated size, compute mass, transient mass, normalized transient, storage mass, miner fee sompi, required fee sompi:

- ten-ticket buy whose change pays another key: 4228, 4613, 7343, 18452, 9226, 14999, 922600, 922600
- ten-ticket buy change skim: 4228, 4613, 7343, 18452, 9226, 14998, 922600, 922600

Storage mass differs by 1 because one sompi moved, and it stays under 500000. The relay fee is still the normalized transient mass at 100 sompi per gram. Signature scripts stay inside the 250000 byte limit. Compute mass stays under 500000 and transient mass under 1000000. `COVEX_TOCCATA_PREFLIGHT` stayed off. The official oracle binary was not rebuilt. Nothing was broadcast. The unit test `pool10k::tests::the_buy_change_need_not_pay_the_ticket_owner` compiled from a copy outside `/tmp` and passed: 1 passed, 836 filtered. It does not boot the server.

Draw page: the return card no longer says an unfilled draw can return the newest purchase. It says a return of the newest purchase is specified after DAA score 580,000,000, and this funded script cannot make that return. The page states the change-destination result. Payment stays Closed. `putIn` still returns before a ticket plan or a broadcast. Creator share, open draw, and return newest were not clicked.

No community event, market, raffle, vault, or dead-man switch was created. No wallet was connected. No KAS was locked. The passing script has no mainnet coin. Creating that coin is a spend, and that spend stays locked. The event score stays 0%. Safe public use stays 53%.

`parimutuel_bid` stays refused. Output binding stays closed for `winner_bound` and `escrow_bound`. Fund and Spend on the unsigned SilverScript plan stay open.

Studio EXIT stays open. Preflight stays off. `keep` stays off the starter list.

W1 was not rechecked. W2 stays partial. W3 stays partial. W4 stays partial. W5 was not drained. W6 stays partial. The full v2_oracle suite and phase54 were not re-run. ZK fuzz stays HUMAN-GATED. W7 is the local preview recorded with this cycle's report: the draw page showed the change-destination sentence, the return card said this funded script cannot make that return, the Closed button stayed disabled, the desktop Closed control was 60px, the phone Closed control was 48px, and no prepare-spend, submit, or broadcast POST was sent. Live DONE stays no.

## Cycle 2026-10-01 transaction payload

Worktree HEAD `099b9214a20aca9e27bf595756827fb38c020264` plus uncommitted edits. This cycle was not installed. Live API stays `4f2ead8f888840d1cfa2b979dd1feadc13f3d905`. Live still c1147db: NO. Measured tip DAA `554522235`, `behind_daa` 0, not stalled. `mainnet_ready` is true because the indexer is on mainnet.

Engine: `redeem()` stayed on blake2b `401aad078f1397c72a31e2ccdd77d6852f1ac07057fea710e2a26591396a4cd5`. The buy uses the unpublished one-stack script. A ten-ticket buy whose change of 50000000 sompi pays another key passes `toccata-exec replay` on both inputs when the payload is the spend marker `covex-p2sh-spend`. Replacing that payload with `covex-payload-ok`, the same length, and keeping the old fee signature still passes the covenant input and is rejected on the fee input before `CleanStack`. Signing the fee input again for `covex-payload-ok` passes both inputs. The script does not read the transaction payload. The fee signature covers it. This test does not change the input count. Outpoints are fake. Columns are signature-script bytes, estimated size, compute mass, transient mass, normalized transient, storage mass, miner fee sompi, required fee sompi:

- ten-ticket buy under the spend marker: 4228, 4613, 7343, 18452, 9226, 14999, 922600, 922600
- ten-ticket buy under the other payload: 4228, 4613, 7343, 18452, 9226, 14999, 922600, 922600

The rows match because the payloads are the same length. Storage mass stays under 500000. The relay fee is still the normalized transient mass at 100 sompi per gram. Signature scripts stay inside the 250000 byte limit. Compute mass stays under 500000 and transient mass under 1000000. `COVEX_TOCCATA_PREFLIGHT` stayed off. The official oracle binary was not rebuilt. Nothing was broadcast. The unit test `pool10k::tests::the_buy_ignores_the_transaction_payload` compiled from a copy outside `/tmp` and passed: 1 passed, 837 filtered. It does not boot the server.

Draw page: the page states the payload result under the change sentence. Payment stays Closed. `putIn` still returns before a ticket plan or a broadcast. Creator share, open draw, and return newest were not clicked.

No community event, market, raffle, vault, or dead-man switch was created. No wallet was connected. No KAS was locked. The passing script has no mainnet coin. Creating that coin is a spend, and that spend stays locked. The event score stays 0%. Safe public use stays 53%.

`parimutuel_bid` stays refused. Output binding stays closed for `winner_bound` and `escrow_bound`. Fund and Spend on the unsigned SilverScript plan stay open.

Studio EXIT stays open. Preflight stays off. `keep` stays off the starter list.

W1 was not rechecked. W2 stays partial. W3 stays partial. W4 stays partial. W5 was not drained. W6 stays partial. The full v2_oracle suite and phase54 were not re-run. ZK fuzz stays HUMAN-GATED. W7 is the local preview recorded with this cycle's report: the draw page showed the payload sentence above the Closed button, the Closed button stayed disabled, the desktop Closed control was 60px, the phone Closed control was 48px, and no prepare-spend, submit, or broadcast POST was sent. Live DONE stays no.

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

The same table is in `SHIP.md`, `frontend/public/GAP.md`, and `frontend/public/changelog.md`.
