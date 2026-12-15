# Covenant Atlas - phase 4 report (the declared-logic panel, tier B)

Phase 4 of the codes-to-UI track: wherever the full compiler output is in hand, a generic
panel derives from the abi with zero hand-written descriptors. This report carries the
oracle evidence verbatim.

## What landed

- `frontend/src/lib/actions/deriveAbiPanel.js`: the pure derivation from a silverc output
  document to a panel model. Entrypoints become actions; typed arguments become fields
  through an explicit known-type table (int, bool, bytes); anything outside that table is
  an unknown type that makes its argument an inert display and its action non-composable.
  The exact declared-logic wording is exported here so the renderer and the tests read one
  constant.
- `frontend/src/components/DeclaredLogicPanel.jsx`: the tier B renderer, mounted in the
  Sandbox terminal under every compile result. Declared actions preview a declared-call
  object; nothing signs, spends, or claims enforcement, and the wording is on the surface.
- The fixture is REAL: a neutral two-entrypoint contract compiled on the live toolchain,
  its full silverc document captured byte-true into the fixture (which records its own
  source and provenance). The abi shape in the tests is the toolchain's, not a guess -
  entries are {name, inputs: [{name, type_name}]}, verified against production.
- The e2e compile stub serves the same captured document, so the compile-to-panel journey
  exercises real shapes.

## Oracle evidence (verbatim)

Golden derivation, strings-level wording, and the dedicated unknown-type spec:

```
 Test Files  1 passed (1)
      Tests  7 passed (7)
```

Golden red demonstration (evidence/atlas-phase-4/golden-red-demo.log): one field of the
committed model mutated in a scratch copy, the suite goes red, restore returns green (the
restore is additionally proven by the full suite run below):

```
      Tests  1 failed | 6 passed (7)
```

Full frontend suite after restore:

```
      Tests  2887 passed | 1 skipped (2888)
```

Compile-to-panel e2e in real Chromium under the armed money guard, desktop and mobile:

```
  4 passed (23.6s)
```

The full-gate result for the landing merge is recorded, as always, by the gate-pass tag
on the merge commit.

## Honesty notes

- Tier B never renders an enforcement claim: the strings test counts every occurrence of
  the enforcement word on the surface and requires it to equal exactly the one occurrence
  inside the declared-logic wording sentence itself.
- The known-type table is the only door for new abi types: a future compiler type must be
  added there consciously with its field kind, or it renders inert. No fallback guesses.
- state_layout renders read-only when the compiler emits one; the neutral fixture's is
  empty, so the golden pins the null path today.

## Phase 5 entry conditions

Phase 4's oracle is green and has been seen red (the golden demonstration above). Phase 5
(packs and acceptance) has hard owner gates: pack exposure policy (default owner-loaded
only, feature-flagged off), the staging load test approval, and the owner's one live
acceptance run. The loop builds 5(a) and 5(b) - the pack format and the flagged-off
loader with their gate selftests - and STOPS at the owner items.
