# ACCEPTANCE — P0 engine parity (kaspad 2.0.1)

Cycle goal: a standalone oracle executes a post-Toccata script with the rusty-kaspa `v2.0.1` engine (`covenants_enabled = true`), and the Atlas classifiers match that engine. The backend binary stays on kaspa-txscript 0.15.0 because that graph cannot unify `js-sys` 0.3.92 with the v2.0.1 pin `=0.3.77`. No mainnet broadcast.

## Commands

Compile outside `/tmp`. A foreign workspace Cargo.toml at `/tmp/Cargo.toml` claims any crate under `/tmp`. The oracle crate has its own `[workspace]` and its own target directory.

```bash
rsync -a --delete --exclude target /tmp/covex-sync/backend/ /home/kasparov/work/covex-p0/backend/
cd /home/kasparov/work/covex-p0/backend/toccata-engine
CARGO_TARGET_DIR=/home/kasparov/work/covex-target-toccata cargo test -- --test-threads=8
cd /home/kasparov/work/covex-p0/backend
CARGO_TARGET_DIR=/home/kasparov/work/covex-target cargo test -- --test-threads=8 flags_disabled_and_illegal fork_tags_mark_post_toccata_overlay_live
```

Atlas, from the repo root:

```bash
cd /tmp/covex-sync
node scripts/generate-covenant-atlas.mjs
node frontend/scripts/generate-atlas-data.mjs
bash scripts/check-covenant-atlas-drift.sh
bash scripts/check-atlas-frontend-copy.sh
```

## Expected

- `op_cat_p2sh_spend_succeeds`: a version-0 P2SH whose redeem concatenates two bytes and checks equality is accepted by `TxScriptEngine` from tag `v2.0.1` with `covenants_enabled = true`.
- `op_cat_p2sh_spend_rejects_mismatch`: the same shape with the wrong expected bytes is rejected.
- `reenabled_opcodes_succeed`: `OpSubStr`, `OpMul`, `OpInvert`, `OpBlake3` of the empty string, and `OpNum2Bin` of 1 into one byte each succeed.
- `disabled_and_invalid_stay_closed`: `OpLeft` returns `OpcodeDisabled`. Bytes `0xca` and `0xff` return `InvalidOpcode`. `OpVerIf` returns `OpcodeReserved`. The same `OpCat` script with `covenants_enabled = false` returns `OpcodeDisabled`.
- `classifier_sweep_matches_engine`: for every non-push opcode byte, the disassembler `disabled` flag matches `OpcodeDisabled`, and `reserved_unknown` matches `InvalidOpcode`.
- `schnorr_p2sh_spend_succeeds`: one key signs a version-0 P2SH with the v2.0.1 sighash and the v2.0.1 engine accepts it. The wrong key is rejected.
- Atlas drift and the frontend copy gate exit 0.
- `OpCat` `engine_executable` is true. `OpLeft` stays false. `OpZkPrecompile`, `OpCheckSigFromStack`, `OpBlake3`, and `OpInputCovenantId` are `engine_executable` true and overlay `mainnet_live` true. `0xca` and `0xff` stay not executable.

## Out of scope

- No mainnet transaction.
- No production backend install.
- Template builders in `covenant_builder.rs` still call kaspa-txscript 0.15.0. That call-site gap stays in GAP.md.

## Follow-on — backend invokes the oracle

The backend test `backend_invokes_v2_oracle_for_op_cat_p2sh` runs `toccata-exec` from `backend/toccata-engine`. Same version-0 P2SH OpCat spend as the oracle unit test, plus the mismatched script rejected. Signed template spends stay on 0.15.0.

```bash
cd /home/kasparov/work/covex-p0/backend/toccata-engine
CARGO_TARGET_DIR=/home/kasparov/work/covex-target-toccata cargo test -- --test-threads=8 template_singlesig_spends_with_v2_sighash
cd /home/kasparov/work/covex-p0/backend
CARGO_TARGET_DIR=/home/kasparov/work/covex-target cargo test -- --test-threads=8 builder_singlesig_spends_on_v2_oracle
```

`builder_singlesig_spends_on_v2_oracle` builds the redeem with `redeem_singlesig`, then `toccata-exec singlesig` signs it with the v2.0.1 sighash and spends it. The wrong 32-byte key is rejected. No mainnet broadcast.

## Follow-on — disassemble names, hashlock, timelock, deploy honesty

```bash
cd /home/kasparov/work/covex-p0/backend/toccata-engine
CARGO_TARGET_DIR=/home/kasparov/work/covex-target-toccata cargo test --lib -- --test-threads=8 template_hashlock_spends_with_v2_sighash template_timelock_spends_with_v2_sighash template_singlesig_spends_with_v2_sighash
cd /home/kasparov/work/covex-p0/backend
CARGO_TARGET_DIR=/home/kasparov/work/covex-target cargo test -- --test-threads=8 omitted_toccata_defaults_to_post_activation_names explicit_false_keeps_legacy_names builder_hashlock_spends_on_v2_oracle builder_timelock_spends_on_v2_oracle
cd /tmp/covex-sync
node scripts/generate-covenant-atlas.mjs
node frontend/scripts/generate-atlas-data.mjs
bash scripts/check-covenant-atlas-drift.sh
bash scripts/check-atlas-frontend-copy.sh
node scripts/check-action-descriptors.mjs
```

- Omitted `toccata` on `DisassembleRequest` deserializes as true. Explicit false stays false.
- Hashlock: redeem from `redeem_hashlock`, preimage `covex-secret-preimage-v1`, wrong preimage rejected, wrong key rejected.
- Absolute timelock: redeem from `redeem_timelock` at DAA `1000000`. Lock time equal to that score spends. Lock time one below is rejected. Wrong key is rejected.
- Atlas stays 210 executable, 6 disabled, 38 reserved-unknown. `conditional_pool` `product_deploy_available` is false.
- No mainnet broadcast. `toccata-engine` stays a separate crate.

## Follow-on — relative timelock (CSV)

```bash
cd /home/kasparov/work/covex-p0/backend/toccata-engine
CARGO_TARGET_DIR=/home/kasparov/work/covex-target-toccata cargo test --lib -- template_relative_timelock_spends_with_v2_sighash template_timelock_spends_with_v2_sighash template_hashlock_spends_with_v2_sighash template_singlesig_spends_with_v2_sighash
cd /home/kasparov/work/covex-p0/backend
CARGO_TARGET_DIR=/home/kasparov/work/covex-target cargo test --bin covex-backend -- builder_relative_timelock_spends_on_v2_oracle
```

- Relative timelock: redeem from `redeem_relative_timelock` with minimum sequence `100`. Sequence `100` and `150` spend. Sequence `99` is rejected. Wrong key is rejected. Lock time stays 0. Sigop count stays 1.
- Full engine suite the same day: `cargo test --all-targets` in `toccata-engine`, 10 passed, 0 failed. The `toccata-exec` binary compiled with 0 tests.
- No mainnet broadcast. Atlas flags were not regenerated.

## Follow-on — HTLC

```bash
cd /home/kasparov/work/covex-p0/backend/toccata-engine
CARGO_TARGET_DIR=/home/kasparov/work/covex-target-toccata RUSTFLAGS="-D warnings" cargo test --all-targets -- --test-threads=8
cd /home/kasparov/work/covex-p0/backend
CARGO_TARGET_DIR=/home/kasparov/work/covex-target cargo test --bin covex-backend -- builder_htlc_spends_on_v2_oracle builder_relative_timelock_spends_on_v2_oracle
```

- HTLC: redeem from `redeem_htlc`, preimage `atomic-swap-secret`, lock DAA `2000000`, sigop count 2. Receiver claim at lock time 0 spends. Wrong preimage is rejected. Sender key on the claim is rejected. Sender refund at the lock spends. Lock time one below is rejected. Receiver key on the refund is rejected.
- Engine suite after the script-unit cap: 11 passed, 0 failed, warnings denied on `toccata-engine`. Backend oracle: 2 passed. Pre-existing backend warnings in `zkmarket.rs` and `parimutuel_script.rs` are untouched.
- No mainnet broadcast. Atlas flags were not regenerated.

## Follow-on — channel

```bash
cd /home/kasparov/work/covex-p0/backend/toccata-engine
CARGO_TARGET_DIR=/home/kasparov/work/covex-target-toccata RUSTFLAGS="-D warnings" cargo test --lib -- template_channel_spends_with_v2_sighash template_htlc_spends_with_v2_sighash template_relative_timelock_spends_with_v2_sighash
cd /home/kasparov/work/covex-p0/backend
CARGO_TARGET_DIR=/home/kasparov/work/covex-target cargo test --bin covex-backend -- builder_channel_spends_on_v2_oracle
```

- Channel: redeem from `redeem_channel`, lock DAA `5000`, sigop count 3. Both player keys close at lock time 0. The wrong second key is rejected. The funder refund at the lock spends. Lock time 0 on the refund is rejected.
- Engine filter: 3 passed, 0 failed. Backend oracle: 1 passed.
- No mainnet broadcast. Atlas flags were not regenerated.

## Follow-on — deadman

```bash
cd /home/kasparov/work/covex-p0/backend/toccata-engine
CARGO_TARGET_DIR=/home/kasparov/work/covex-target-toccata RUSTFLAGS="-D warnings" cargo test --lib -- template_deadman_spends_with_v2_sighash template_channel_spends_with_v2_sighash
cd /home/kasparov/work/covex-p0/backend
CARGO_TARGET_DIR=/home/kasparov/work/covex-target cargo test --bin covex-backend -- builder_deadman_spends_on_v2_oracle
```

- Deadman: redeem from `redeem_deadman`, lock DAA `3000000`, sigop count 2. The owner spends at lock time 0. The heir key on that branch is rejected. The heir spends at the lock. Lock time one below is rejected.
- Engine filter: 2 passed, 0 failed. Backend oracle: 1 passed.
- No mainnet broadcast. Atlas flags were not regenerated.

## Follow-on — binary outcome select

```bash
cd /home/kasparov/work/covex-p0/backend/toccata-engine
CARGO_TARGET_DIR=/home/kasparov/work/covex-target-toccata RUSTFLAGS="-D warnings" cargo test --all-targets -- --test-threads=8
cd /home/kasparov/work/covex-p0/backend
CARGO_TARGET_DIR=/home/kasparov/work/covex-target cargo test --bin covex-backend -- builder_binary_oracle_spends_on_v2_oracle builder_deadman_spends_on_v2_oracle builder_channel_spends_on_v2_oracle builder_htlc_spends_on_v2_oracle builder_relative_timelock_spends_on_v2_oracle
```

- Binary outcome select: redeem from `redeem_binary_oracle_select`, minimum sequence `144`, sigop count 3. Outcome A and outcome B spend with their own preimage and key. Preimage `nope` is rejected. The refund spends at sequence `144` and is rejected at `143`.
- Full engine suite: 14 passed, 0 failed, warnings denied. The `toccata-exec` binary compiled with 0 tests. Backend oracle filter: 5 passed, 0 failed.
- No mainnet broadcast. Atlas flags were not regenerated. `js-sys` was not touched.
