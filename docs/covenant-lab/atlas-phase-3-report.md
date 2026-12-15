# Covenant Atlas - phase 3 report (the Action Panel, tier A)

Phase 3 of the codes-to-UI track: the Write tab the decompiler was built to feed.
CovenantActionPanel renders real typed actions from the curated descriptor registry, and
only ever for a decode the decompiler proved. This report carries the oracle evidence verbatim.

## What landed

- `frontend/src/components/CovenantActionPanel.jsx`, mounted under CovenantDecoder, so
  every covenant page with a revealed redeem script grows the panel. The renderable rule
  from phase 1 is the component's spine: controls exist ONLY when the decode is matched,
  re-emit VERIFIED, commitment-consistent, and the kind is registered - anything less
  renders nothing at all.
- Per action: the DECODED branch condition (real values substituted), typed witness
  fields with field-level rejection, variable-arity signatures as a per-line field
  validated against the decoded count, the read-only DAA precondition read live, and
  simulatable:false rendered inert naming the pinned engine version.
- The honest wallet/preview split (the hostile-critic round's centerpiece): a
  wallet-styled spend control exists only when BOTH hold - the kind is on the explicit
  WALLET_SPEND_KINDS pin AND the host page wired a real intent consumer. No surface wires
  one yet, so today every action is honestly a preview and its intent says spend_path
  preview. The spend pin is deliberately separate from the deploy pin (widening deploys
  can never silently widen spends), pinned by an exact-content test plus a subset test
  keeping spends inside the deploy pin.
- The DAA gate FAILS CLOSED on the wallet path: a failed status fetch, an unhealthy node
  read, or a missing decoded lock parameter disables the spend control; a missing
  precondition parameter renders as unknown, never as passed.
- Enforcement reality is never read or rendered by the panel (source-scan test); no
  descriptor string can become a payment destination (scan test); the enforcement banner
  pipeline is untouched by this diff.
- `backend/src/ui_generator.rs` gap comment now points at the panel as the honest
  derivation that exists; both deliberate absences of the tier C fact sheet stay absent.

## Oracle evidence (verbatim)

Unit suites (19 tests, including every zero-control shape as an exact empty render):

```
 Test Files  2 passed (2)
      Tests  19 passed (19)
```

The action-panel e2e in real Chromium under the armed money guard, desktop and mobile
projects, including the two DEDICATED zero-control specs, field-level rejection, the
live DAA read against a healthy stub node, and 375px with both themes:

```
  10 passed (44.6s)
```

Full local e2e suite (the money-guard selftest runs inside it):

```
  137 passed (4.2m)
```

The deploy-pin red demonstration (evidence/atlas-phase-3/pin-red-demo.log): appending a
kind to MAINNET_CAPABLE_KINDS in a scratch working copy turned the gating suite red
(2 failed), restoring returned 5/5 green, and the scratch was discarded:

```
 Test Files  1 failed (1)
      Tests  2 failed | 3 passed (5)
      Tests  5 passed (5)
```

Hostile-critic review (mandatory for this phase - the money path) ran on a fresh context
with the diff and the oracle only. It found three blockers: a vocabulary-gate hit, a
wallet-styled button claiming a flow no surface had wired, and DAA gating that failed
open three ways. All three are fixed in the critic-round commit, along with the
should-fixes (vacuous disabled assertion, variable-arity signature fields, the spend pin
split, unknown-parameter preconditions). What the critic verified as holding: the
renderable rule fails closed on every probe including prototype-named kinds, zero XSS
sinks, stub decode shapes match the real backend field-for-field, the banner pipeline is
untouched, and the Atlas panel-wired flips are generator-produced.

ci-local on the final tree: `CI-LOCAL: PASS` (exit 0). The full-gate result for the
landing merge is recorded, as always, by the gate-pass tag on the merge commit.

## Honesty notes

- Wiring the wallet-styled path to the existing signer flows (so a pinned-kind action
  fires a real in-browser signature instead of a preview) is follow-on work INSIDE the
  panel's already-honest contract: a host page passes onIntent and gains the wallet
  control, with the fail-closed DAA gate already in place. Nothing about today's landing
  claims that wiring exists.
- The e2e suite is a per-phase oracle run manually (this repo's gates deliberately keep
  playwright out of ci-local); the archived outputs above are the phase's evidence.

## Phase 4 entry conditions

Phase 3's oracle is green and has been seen red (the pin demonstration and the critic's
own gate runs above). Phase 4 (tier B derived panels from compiler output) reuses this
phase's renderer; no owner action gates it.
