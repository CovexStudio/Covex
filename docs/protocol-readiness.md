# Kaspa compatibility and activation review

Procedure v2, reference inputs reviewed 26 December 2026.

The [standalone offline build](../frontend/research/README.md) can replay a model with fictional credits. The public Studio build excludes the workspace, examples and execution adapters. A collaborator can reopen the project and compare the program, ordered input history, states and effects. A matching comparison only establishes agreement between those model runs. The proof inspector has no approved mainnet verifier for this project type. Funding, publication for value, proof acceptance for value, settlement and withdrawal all remain unavailable for vProgs.

## Compare an upstream change

Protocol and Operations independently authenticate the upstream release, provenance and network. Keep the approved release and the proposed change in separate clean checkouts. Preserve their complete commit IDs, toolchains and release artifacts. Start from the [release](https://github.com/kaspanet/rusty-kaspa/releases/tag/v2.3.0) at `2607c4629fe3eddad4e957247c6955358fc96e04` and the [research snapshot](https://github.com/kaspanet/rusty-kaspa/tree/2833a3ddf6eae9031b932ecfd3f51c5a0765f375). Keep the [vProgs prototype](https://github.com/kaspanet/vprogs/tree/b8d6de02c754180a66c350e6d882acbfdf4279a3), [KIPs](https://github.com/kaspanet/kips) and [SilverScript](https://github.com/kaspanet/silverscript) under separate review. Check intervening releases and changes to other branches even if the original proposal is unchanged.

Run from the Covex repository with the locked frontend dependencies installed, a fresh frontend release build and the three Playwright engines. Set RELEASED and PROPOSED to those two interpreter checkout paths. The review commands work offline.

```sh
python3 -B scripts/review_protocol.py --sources "$RELEASED" "$PROPOSED"
python3 -B scripts/check-opcode-policy.py --json --matrix
node frontend/scripts/check-vprog-denials.mjs
(cd frontend && node scripts/check-treasury-rehearsal.mjs chromium firefox webkit)
python3 -B -m unittest -v scripts.test_protocol_review
python3 -B scripts/check_readiness.py --sources "$RELEASED" "$PROPOSED"
```

The [source record](protocol-observations.json) contains 256 declarations per interpreter and digests for bodies, resource pricing, engine, configuration and dependency inputs. The pinned comparison changes nine assignments and flags eleven declaration or body rows for review. The proposed [mainnet parameters](https://github.com/kaspanet/rusty-kaspa/blob/2833a3ddf6eae9031b932ecfd3f51c5a0765f375/consensus/core/src/config/params.rs#L598-L668) use `ForkActivation::never()` for this change. A different commit, threshold, price or implementation reopens the review. The source command exits 1 on drift and 2 on invalid input. Neither outcome updates the record. A clean comparison establishes a match with the captured files only.

The Authoring and exchange workflow checks the committed observations, policy, disabled actions, public reference and synthetic rollback. Supply both upstream trees for an actual release. Review all new instructions and functions, including changes outside the captured directories. Inspect protocol and wallet versions, KIPs, compiler and SDK emission, transaction versions, signing preimages, resource accounting and old lock reproduction. Use [compiler compatibility](compiler-compatibility.md) and [opcode policy](opcode-release-policy.md). Pin the expected diff in a reviewed commit. Preserve previous rulesets for historical reads.

The offline check compares the entire interpreter record to `REVIEW_DIGEST` in `scripts/review_protocol.py`. This includes the body of every slot and the resource pricing files. It also checks the branch, review date, nine byte labels and all six roadmap source links. These checks detect drift in the committed files. They cannot establish provenance or network activation.

When reviewing a replacement snapshot, keep the old record unchanged and run the source comparison first. Save the difference and review each altered input or slot. In a separate review checkout, compute the candidate fingerprint with the same capture code.

```sh
python3 -B - "$RELEASED" "$PROPOSED" <<'PY'
import json, sys
from scripts import review_protocol as review
record = json.loads(review.REFERENCE.read_text())
record["released"] = review.capture(sys.argv[1])
record["branch"] = review.capture(sys.argv[2])
print(review.reference_digest(record))
PY
```

This prints the candidate digest using the existing review metadata. If the review date or schema changes, set the reviewed values in the proposed record before computing its final digest. Submit the proposed record, matching source pins and relevant roadmap links for independent review together. Preserve previous records. Rerun the comparison on the reviewed trees. A match grants no new capability.

## Review a proposed capability

| Responsible team | Evidence required for each operation |
| --- | --- |
| Protocol | Network and ruleset, activation rule, fresh advancing synchronized tips from independent sources, pre- and post-boundary positive and negative native fixtures, exact interpreter and compiler binaries, cost and limits. |
| Runtime | Project, source and reproducible guest hashes, builder provenance, ABI, ordering, canonical checkpoints, rollback on replaced history, replay from independent data. |
| Wallet | Exact version, input order, signer roles, change, witness bounds, final fees and effects, explicit approval, cancellation, stale clients, unsupported provider and interrupted submission. |
| Recovery | Independent lookup of all previous outputs and successor history. Demonstrate a compatible exit from the original records without the site, wallet service or prover. |
| Operations and QA | Reviewed production build, bounded availability, tested denial and feature shutdown, mixed-version and rollback rehearsal. Record owner, UTC window, validity bounds, decision and next check in private evidence. |

A release tag, observed branch, proposal, status article or provider response cannot authorize an operation. Treat stale, stalled or conflicting observations as unavailable. Check the original transaction and its exact next outputs before any new review. A change to cost, activation or any implementation invalidates the dependent decision. An unrelated operation retains its own independent evidence.

## Proof handling and costs

Keep execution, provider claims, independent verification and observed settlement separate. Recheck the exact program, guest version, network, checkpoint, prior state, ordered inputs, resulting state and allowed effects against independently obtained history. Preserve the original imported record. Discard any positive interpretation on a mismatch, replaced history, incompatible proof, development receipt, invalid binding or unavailable verifier. Keep the project readable when the provider is offline.

Future local proving would require a pinned guest builder, runtime, proving data, reproducible public vectors and measured CPU, memory, disk, wall time and proof size. A later external prover would also need explicit consent to disclose the exact inputs, price, recipient, retention, timeouts and cancellation terms. Private witnesses can reveal activity. The current model needs no prover, upload or account. Export a copy for offline inspection. No production pricing or throughput follows from a reference test.

In the proposed interpreter checkout, after acquiring the reviewed dependencies, the following checks exercise the upstream example vectors in isolation.

```sh
cargo test --locked --offline -p kaspa-txscript --test groth16_bn254_verifier --test stwo_cairo_verifier -- --test-threads=1
```

A local debug run of each already-built test executable measured the following. Times include test setup. These examples do not verify a Studio guest or demonstrate that any payment fits the mainnet limits.

| Upstream example | User CPU | Elapsed | Peak resident memory | Example transaction bytes |
| --- | ---: | ---: | ---: | ---: |
| Groth16 BN254 | 1.99 s | 2.06 s | 17,292 KiB | 420,054 |
| STWO Cairo | 1.05 s | 1.10 s | 30,400 KiB | 1,655,687 across 17 transactions |

## Upgrade and rollback

Rehearse in a disposable copy with no external transport or signing authority. Keep known old projects, uncertain sends and recovery files. The readiness command checks that only the exact synthetic reserve operation becomes eligible. It changes each dependency, including cost, freshness, wallet version and provider, revokes evidence and compares the old files after downgrade. Repeat actual client, server and recovery tests on paired artifacts. The synthetic eligibility check cannot enable production.

## Bind the private candidate review

Run the commands above without a candidate directory for local development. They do not generate release evidence. For a release, use a clean checkout and two separate directories outside it. `$STAGE` holds the immutable [staged files](deployment.md). `$REVIEW` is a private directory with an empty `evidence/` subdirectory. Do not copy private files into staging or source control. Use Python 3.11 or later.

1. Independently confirm the three reviewed source heads. Supply `$PINS` as a JSON object mapping `Covex`, `Covex-Wallet` and `covex-recovery` to their full lowercase 40-character commit IDs. Check the build provenance, including the recovery archives. The staging inventory can check paired bytes but cannot authenticate their provenance.
2. Save two private JSON objects under `$REVIEW`. Use the narrow field sets below. Record observed settings and compiler hashes from the independently reviewed build inputs. Never export credentials, environment files, node URLs or raw production configuration. If an input is unknown, stop the candidate review.
3. Produce the inventory once. Review it against the staged files, including historical chunks retained for open tabs. Freeze the manifest before collecting readiness. Keep the separately reviewed inventory digest, runtime profile and CI decisions with the operator for [promotion](deployment.md).

| Private record | Required fields |
| --- | --- |
| `toolchain.json` | `silverc_sha256` and `argentc_sha256` are lowercase SHA-256 digests of the reviewed compiler binaries. Include other non-sensitive tool versions, build options and input digests here. |
| `configuration.json` | Exactly `network` set to `mainnet`, `protocol_version` as the staged positive integer, `scope` set to `local-preview-only`, `automatic_activation` set to boolean false and `enabled_for_new_value` as an object mapping every restricted key to boolean false. |
| `manifest.json` | `revisions` is the exact three-entry object from `$PINS`. `inventory_sha256`, `configuration_sha256` and `toolchain_sha256` are lowercase SHA-256 digests of the exact respective file bytes. Keep any additional reviewed provenance in the manifest. |

The restricted keys are the ten keys under `restricted` in [the opcode policy](opcode-release-policy.json) and `vProg.deposit`, `vProg.publishForValue`, `vProg.proofForValue`, `vProg.settlement` and `vProg.withdrawal`. Compare each key against the effective release settings. A copied template cannot establish those settings.

```sh
umask 077
python3 -B deploy/release_set.py "$STAGE" inventory "$PINS" > "$REVIEW/inventory.json"
sha256sum "$REVIEW/inventory.json" "$REVIEW/configuration.json" "$REVIEW/toolchain.json"
```

After freezing `manifest.json`, run the candidate check from the same clean checkout.

```sh
python3 -B scripts/check_readiness.py --sources "$RELEASED" "$PROPOSED" \
  --candidate-directory "$REVIEW" --stage "$STAGE"
sha256sum "$REVIEW/manifest.json" "$REVIEW/evidence/readiness.json" "$REVIEW/evidence/protocol-observations.json"
```

The check recomputes the full inventory before and after the rehearsal. It verifies the current roadmap assets, the paired build stamps, compiler digests and disabled profile without executing staged binaries. Only the source pins and record digests are copied from these inputs into the private observations. The manifest digest identifies the candidate. Keep the observations as the underlying proof for all 15 denials. Use the digest of `evidence/readiness.json` for the READINESS ledger entry. A changed input requires a fresh candidate directory. The runtime pairing, host measurements, review identity, CI and release approvals still need independent verification.

Review the recorded denials, digest and source identities independently. The report never grants approval. Rebuild evidence for a new manifest. Only a separate compatible mainnet release with reviewed changes, independent evidence for each requested action, required approvals and a tested rollback may enable new value. On disagreement stop new activity, preserve history and pending reservations, restore the verified compatible software under the deployment lock and check [recovery and rollback](rollback.md). Never rewind user state, substitute scripts for old locks or replay payments.
