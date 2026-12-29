# Opcode release review

## Reproduce the review

From the repository root, run `python3 scripts/check-opcode-policy.py`. Use `--json --matrix` for the decision on each of the 256 byte values across all 15 operations. The optional `--candidate` accepts a lower-case SHA-256 digest so an outer release review can label its report. The caller must independently verify that digest against the release manifest. The label grants no permissions.

This command uses Python and Node offline. It reads `docs/opcode-release-policy.json`, verifies its digest, checks the historical instruction and authoring tables, and compares the embedded interpreter, compiler and browser SDK pins against the checkout. It exercises the same dependency-free policy module used by the browser. The upstream commit and source digests in the profile are captured review inputs. Upstream source verification, native execution, extension parity, operator approval and publication remain separate checks.

## Interpretation

The historical matrix identifies node 2.1.0 and the embedded reference interpreter uses 2.0.1. Keep both identities when interpreting old records. The released v2.3.0 source and the pinned development branch have distinct references. A published binary, branch assignment or compiler emission alone cannot establish that a rule is active for a particular transaction.

- **Preserve** keeps the original bytes available for decoding, inspection and reconciliation.
- **Historical** retains the old proof instruction at `0xa6` for inspection. Current authoring, compilation and funding reject it.
- **Unsupported** blocks an unknown, disabled, illegal or unavailable instruction. This includes the nine branch assignments in the profile.
- **Guarded** marks instructions which fail on execution. A program can contain them inside a branch it does not take. New funding also checks branch structure and obvious unconditional failures.
- **Conditional** means the byte alone introduces no refusal. A complete program still requires native validation, available inputs, review of amounts and fees, wallet support and an independent exit check.

The scanner interprets direct pushes and little-endian PUSHDATA lengths. It never interprets the pushed contents as instructions. A new lock cannot hide an unavailable instruction behind a branch. The relay checks output scripts and verifies a disclosed genesis program against the matching P2SH commitment. A bare P2SH hash reveals no program. The relay does not guess its contents, reinterpret old input witnesses or treat unrelated payloads as code. A recognised historic record can still be reconciled, and an independent exit to supported outputs can proceed through its own checks.

A new funding review binds the profile digest, compiler identity, network, requested action, program, transaction and amount breakdown. Rebuilding the transaction and verifying signatures are separate steps. An explicit compiler identity requires the pinned compiler digest. Old projects with only raw program bytes retain the raw-byte path and must pass current admission before new funding.

## Activation and withdrawal

The profile has no automatic activation path. The Python rehearsal uses fictional observations, a mock release, a synthetic score boundary of 500 and a separate fixture network. Its 40 checks cover the boundary on either side, stale or conflicting observations, changed history, expired approvals, prerequisite withdrawal and a separately approved exit. No result from this model feeds production decisions.

A release review must resolve the owner and next check for each candidate, verify a released network rule and fresh independent observations, repeat native and compiler checks, confirm SDK and wallet support, and exercise fee review, recovery and rollback. Updating a profile requires reviewing both the verifier digest and the funding review binding. Revoke a disputed operation, preserve pending identifiers and original bytes, and reconcile before retrying. Never reuse an earlier funding approval for an exit.
