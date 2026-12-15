# Covenant Atlas - phase 0 report (the generated registry and its drift gate)

Phase 0 of the codes-to-UI track: one generated JSON registry of every code the covenant
system speaks, plus the gate that keeps it honest. This report carries the oracle evidence
verbatim, per the phase discipline: command output, planted-red runs, never adjectives.

## What landed

- `scripts/generate-covenant-atlas.mjs` - emits `docs/covenant-lab/covenant-atlas.json`
  from repo sources only. The script contains zero hand-written rows: no opcode name, no
  kind id, no parameter type appears in it as a literal. Everything is extracted from the
  sources the Atlas cites: `backend/src/disassembler.rs` (opcode table, byte classifiers,
  covenant-era overlay, KIP ownership), `backend/src/compiler.rs` (payload prefix, output
  schema keys, entry keyword, entrypoint and constructor signatures),
  `backend/src/covenant_types.rs` and `backend/src/decompiler.rs` (P2SH wrapper shape and
  commitment check), `backend/src/decompiler.rs` (the 13-kind roster: fixed templates,
  variable-arity detectors, decoded params, spend branches, labels, enforcement reality),
  `backend/src/covenant_builder.rs` (kind-id formats, the engine-test call-graph),
  `tests/fixtures/satisfier_golden.json` (cross-language satisfier vectors), and
  `frontend/src/lib/multiparty/deployGating.js` (the deploy pin).
- `scripts/check-covenant-atlas-drift.sh` - regenerates and byte-compares on every CI run
  (exit 1 on drift), then scans the generator for quoted canary literals extracted from
  the committed Atlas itself (exit 1 on a hand-written row), exit 2 when it cannot verify.
- `scripts/check-covenant-atlas-drift.selftest.sh` - five planted reds proven before the
  green is trusted, wired into `scripts/ci-local.sh` verifier-first.
- `.gitattributes` pins the Atlas to LF so a Windows checkout cannot fake drift.
- `docs/covenant-lab/coverage-matrix.md` regenerated at phase exit (it had gone stale:
  the wallet e2e spec and the deploy-only kit rows were missing).

## What the Atlas says (summary of the generated registry)

- 256 opcode rows with byte, name, class, engine-executable flag for the pinned engine
  version, and the covenant-era overlay (KIP tags, fork liveness) kept separate from
  consensus names.
- Payload grammar: the 2-byte deploy-payload prefix and the exact P2SH wrapper shape,
  each citing the source file that proves it; wrapper opcode names resolved through the
  generated opcode table, not written by hand.
- Compiler abi: the 8 verified output-schema keys, the accepted bytecode keys, the entry
  keyword, 2 entrypoint signatures, 1 constructor shape, and the decoded-parameter type
  inventory (5 documented, 9 observed).
- Kind roster: 13 kinds (11 fixed templates + 2 variable-arity detectors), each with
  decoded param roles and types, spend branches (name, on-chain condition, satisfier
  shape), enforcement reality, and six status columns.
- Status counts on this tree: decompile-recognized 13/13, satisfier-goldens 12/13 (the
  time-decay kind has no golden vector), engine-executable 13/13 (each row cites the
  exact engine tests that prove it), mainnet-capable 4/13 (read from the pin),
  action-descriptor-exists 0/13 and panel-wired 0/13 (phase 1 and phase 3 deliverables,
  honestly absent today).
- 18 builder variants inventoried; the 5 outside the roster are marked
  decompile-recognized false so nothing can render from them.

## Oracle evidence (verbatim)

Generator run and byte-identical regeneration:

```
OK: atlas generated: docs\covenant-lab\covenant-atlas.json (256 opcode rows, 13 roster kinds, 18 builder variants, 23 golden vectors)
cmp: byte-identical
```

Drift-gate selftest, five planted reds then green (the phase oracle requires the edited
committed row and the planted fake kind; the other three follow this repo's standing
cannot-verify discipline):

```
ok   [edited committed row]: red, exit 1, named as drift
ok   [fake kind planted]: red, exit 1, named as drift
ok   [hand-written row planted]: red, exit 1, caught by the canary scan
ok   [atlas missing]: red, exit 2, cannot verify
ok   [sources missing]: generator red, exit 2, nothing emitted
ok   [real tree]: green
SELFTEST PASS: five refusal paths seen red, green run byte-matches the committed Atlas.
```

Drift gate direct run on the real tree:

```
OK: Atlas matches its sources byte for byte, and the generator carries none of the 338 registry names as a literal.
```

The full planted-red log is archived outside the repo in the project evidence directory
(`evidence/atlas-phase-0/planted-red-and-green.log`). The full local gate result for the
landing merge is recorded where every land records it: the annotated `gate-pass/<sha12>`
tag on the merge commit, created only after `ops/ci-full.ps1` exits 0 on the merged tree.

## Honesty notes

- The per-opcode engine-executable flag mirrors the disassembler's byte classifiers only
  (disabled, always-illegal, reserved-unknown). A byte outside those sets can still fail
  at execution under other engine rules; the Atlas states this rule beside the table.
- The engine-executable status column for kinds is proven by citation: a kind is marked
  executable only because named tests in `backend/src/covenant_builder.rs` run it through
  the real script engine, and those test names are in the row's evidence.
- The two all-no columns (action descriptors, panel wiring) scan canonical paths that do
  not exist yet. They are the phase 1 and phase 3 hooks; nothing is invented today.

## Phase 1 entry conditions

Phase 0's oracle is green and has been seen red (the archived selftest run above). Phase 1
(the action-descriptor schema and curated registry) additionally requires the owner's
approval of the descriptor schema and the Atlas as public surfaces before it can merge;
that item is queued in the owner action queue outside the repo.
