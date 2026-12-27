# Runtime pairing for mainnet handoff

The backend starts in read-only mode for transaction submission until the synchronized, UTXO-indexed mainnet node, executable identities and chain progress pass independent checks. Public reads, indexing, check-only replay, reconciliation of earlier submissions and local project export remain available subject to their own prerequisites. Preparing a wallet P2SH session and handing off any new transaction require a current match. Existing policy and release gates still apply.

## Operator inputs

Set `COVEX_RUNTIME_PAIR_FILE` to an absolute path to the exact reviewed JSON file, at most 4,096 bytes. Set `COVEX_RUNTIME_PAIR_SHA256` separately from the independently reviewed digest of those exact bytes, including any final newline. The service must have read access only to these inputs and the installed executables. Keep accepted digests under separate operator control. Never derive an approval from a running service's observations.

The JSON object accepts exactly these fields. Extra or duplicate fields invalidate it.

| Field | Required value |
|---|---|
| `schema` | `covex.runtime-pair.v1` |
| `network` | `mainnet` |
| `reviewed_at`, `expires_at` | Positive integer Unix seconds. The start is inclusive and the end exclusive. |
| `builds` | Object with the ten fields below |

| Field under `builds` | Verification |
|---|---|
| `node_version` | Exact wRPC server version, up to 64 characters, with a numeric major, minor and patch |
| `rpc_api_version`, `rpc_api_revision` | Exact unsigned 16-bit integers from the same server response |
| `backend_commit` | Full lowercase Git commit baked into the release binary. A runtime override cannot qualify. |
| `engine_sha256` | Installed executable at `COVEX_TOCCATA_EXEC` |
| `replay_sha256` | Installed `COVEX_TOCCATA_REPLAY2` or adjacent `toccata-replay2` |
| `joined_sha256` | Installed multi-input engine at `COVEX_TOCCATA_JOINED` or `toccata-joined` beside `toccata-exec` |
| `meter_sha256` | Installed non-signing meter at `COVEX_TOCCATA_METER` or `toccata-meter` beside `toccata-exec` |
| `compiler_sha256` | Installed executable at `SILVERC_PATH` |
| `relay_sha256` | Installed `COVEX_SUBMIT_TX` or the relay's configured default, `/srv/covex/bin/covex-submit-tx` |

All six executables must resolve to absolute paths to nonempty regular executable files on Unix. SHA-256 values use 64 lowercase hexadecimal characters. Missing inputs, all-zero digests, unknown builds, an expired review or an observation aged 90 seconds deny handoff. The backend rereads the file and hashes executable bytes during node sampling and again on dispatch. Two blocking workers bound these measurements. A measurement exceeding five seconds fails closed.

Both `joined_sha256` and `meter_sha256` require independent review. An older profile missing either field gives `review_invalid`, even if its review window is still open. Keep submission paused until reviewers have checked both executables, the complete profile and its independent digest. With a valid review, missing, non-executable or changed bytes give `joined_mismatch` or `meter_mismatch` for the affected binary. Rebuilding an inventory alone cannot refresh the review.

## Staged release check

The [release verifier](deployment.md) requires both environment variables at verification. Supply a regular file outside the release directories with no symbolic link at the file path. The verifier checks its reviewed bytes, validity window, schema and API field types. It compares the backend revision with the reviewed Covex source pin and the six executable hashes with the staged files, including `bin/toccata-joined`, `bin/toccata-meter` and `bin/covex-submit-tx`. File inventory alone cannot authorize a switch.

Before switching, compare the live node identity with the reviewed values and confirm which endpoint the bound relay uses. After restart verify the installed executable identities, the baked commit and fresh node observations. Repeat these checks with the rollback set if a reversal is needed.

## Rollout and rollback

1. Preserve a matching, unexpired rollback set. Have protocol and operations reviewers independently verify provenance, the node binary and active rules, the SDK and compiler, the engine, replay and meter fixtures, and the bound relay's destination. Record the reviewed revisions and validity window. The RPC server reports its version and API identity. This does not attest its binary or the relay's internal destination.
2. Keep handoff disabled during replacement. Install immutable reviewed binaries and the reviewed profile with its separately supplied digest. Restart into the new set. A changed environment or executable requires a fresh review. Never edit an executable in place.
3. Check `/status`. Wait for two advancing observations and verify `node_sync.mainnet.chain_ready`, `runtime_pair.matched` and `submit_ready` together. The `runtime_pair.observed` fields identify measured builds. Empty fields denote missing or unusable identities. The `runtime_pair.reason` code distinguishes unavailable review, identity changes and time limits. HTTP health alone establishes no submission authority.
4. On mismatch, preserve projects, receipts and pending state. Reconcile any earlier unknown outcome before retrying. Keep handoff disabled until the reviewed set has been restored or replaced, then check fresh observations again. No approval or active profile ships with this repository.

## Checking the backend build

Build the release with the full source commit in `GIT_COMMIT` from the clean pinned checkout. On a trusted build machine run `covex-backend --build-id` to print the embedded revision without starting services. The release inventory reads this marker directly from the staged file. It refuses missing, repeated and mismatched stamps before review. Verify the trusted build output and full SHA-256 independently. A matching stamp alone cannot establish provenance.

## Comparing the historical and reference engines

Run `CARGO_NET_OFFLINE=true python3 -B scripts/check-engine-pair.py` from the project root in an isolated Linux test environment with the compiler pinned by `SILVERC_PATH`. Cache both tagged Kaspa releases and their locked dependencies beforehand. Use a disposable Cargo target directory separate from the service build. The check copies the sources, runs the unchanged v2.0.1 tests first and compares the case inventory with a second build using [Kaspa v2.3.0](https://github.com/kaspanet/rusty-kaspa/releases/tag/v2.3.0). Both lock digests must match. A dependency refresh requires independent review if either digest changes.

Two assertions deliberately distinguish the engines. The historical VM can demonstrate the pre-activation refusal of OpCat. The reference VM has only the post-activation behavior. The [reference RPC conversion](https://github.com/kaspanet/rusty-kaspa/blob/v2.3.0/rpc/core/src/convert/tx.rs#L143-L148) also rejects a covenant binding on a version 0 output. Both engines must preserve the signature operation count for a plain version 0 transaction. Both must refuse a version 0 covenant with an external outpoint before returning a plan.

A historical simulation uses a synthetic outpoint and cannot establish that an output is spendable. The reference build is for compatibility testing only. It cannot change a production pin, unlock submission or approve an engine upgrade.
