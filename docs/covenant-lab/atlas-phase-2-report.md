# Covenant Atlas - phase 2 report (button truth: witness templates proven in the engine)

Phase 2 of the codes-to-UI track: every action in the curated descriptor registry now
carries a witness template with typed placeholders, and a registry-driven cargo corpus
proves each template against the real consensus engine on every CI run. This report
carries the oracle evidence verbatim.

## What landed

- Every action in `shared/covenant-actions/registry.json` gained a `witness` field: the
  satisfier composition in byte order, spoken only in the kind's decoded roles. Tokens:
  `sig(<pubkey role>)`, `sigs(<key family>:<int count role>)`, `preimage(<hash32 role>)`,
  `select(true|false)`. 23 templates across the 13 kinds.
- `shared/covenant-actions/descriptor.schema.json`: `witness` is required on every action,
  with the token grammar in the schema pattern and the proof contract in its description.
- `scripts/check-action-descriptors.mjs`: parses every template, type-checks every token
  role against the Atlas, and cross-pins templates to the declared inputs (signature
  tokens must match signature inputs role-for-role, preimage tokens match preimage
  inputs, selector bytes require exactly one branch_selector input). Three new selftest
  reds (undecoded role, template/inputs disagreement, unknown token) - thirteen total.
- `backend/src/covenant_builder.rs` `action_witness_corpus`: reads the registry, builds
  each kind with the same redeem builders the decompiler's templates come from,
  interprets each witness template with real keys and preimages, derives the transaction
  shape from the action's declared preconditions, and runs the real engine twice per
  action: the composed scenario must ACCEPT, and one flipped bit inside the first
  signature must REJECT. Wired into the ci-local fast slice; the descriptor gate refuses
  a tree where the module or its wiring disappears.
- Parity is a test, not a claim: actions == proven scenarios, counted from the registry
  itself, so an action without an engine proof cannot exist.

## Oracle evidence (verbatim)

Corpus run - 23 actions, 23 proven scenarios, every ACCEPT and REJECT listed
(`evidence/atlas-phase-2/corpus-green-23-proven.log` holds the full output):

```
PROVEN singlesig/spend: composed witness ACCEPTS, one flipped signature bit REJECTS (lock_time 0, sequence 0)
PROVEN hashlock/reveal: composed witness ACCEPTS, one flipped signature bit REJECTS (lock_time 0, sequence 0)
PROVEN timelock/spend: composed witness ACCEPTS, one flipped signature bit REJECTS (lock_time 9000, sequence 0)
PROVEN rcsv/spend: composed witness ACCEPTS, one flipped signature bit REJECTS (lock_time 0, sequence 64)
PROVEN htlc/claim: composed witness ACCEPTS, one flipped signature bit REJECTS (lock_time 0, sequence 0)
PROVEN htlc/refund: composed witness ACCEPTS, one flipped signature bit REJECTS (lock_time 9000, sequence 0)
... (all 23 in the archived log) ...
PARITY: 23 actions, 23 proven scenarios
test covenant_builder::tests::action_witness_corpus::every_registry_action_accepts_composed_and_rejects_mutated ... ok
```

Inverted-expectation run - one action's expected verdict flipped in a temporary probe,
suite red with exactly one failure naming that action, then reverted
(`evidence/atlas-phase-2/inverted-expectation-red.log`):

```
[htlc/refund] a one-bit signature mutation must be rejected by the engine
failures:
    covenant_builder::tests::action_witness_corpus::every_registry_action_accepts_composed_and_rejects_mutated
test result: FAILED. 0 passed; 1 failed; 0 ignored; 0 measured; 464 filtered out; finished in 0.01s
```

Descriptor gate with witness validation, thirteen planted reds then green:

```
SELFTEST PASS: thirteen refusal paths seen red, green run pins every descriptor to the Atlas.
OK: 13 kind descriptors, 23 actions, all pinned to the Atlas branch-for-branch; 15 anti-false-positive vectors each map to zero renderable actions.
```

The full local gate result for the landing merge is recorded where every land records
it: the annotated `gate-pass/<sha12>` tag on the merge commit.

## Honesty notes

- simulatable is true on all 23 actions today because every roster kind is
  engine-executable; the corpus asserts exactly that, and a future simulatable:false
  branch renders inert and never reaches the engine assertions.
- The lab's simulate HTTP endpoint is not live; per the track's standing rule its absence
  blocks nothing, and these vectors can be mirrored through it as a bonus check if it
  lands.
- The witness templates are byte-order truth (channel close composes p2 then p1, exactly
  as the cross-language satisfier goldens pin it); the inputs arrays remain display
  order. The gate pins the role SETS to each other; the corpus pins the bytes.

## Phase 3 entry conditions

Phase 2's oracle is green and has been seen red (both archived above). Phases 0-1-2 have
all landed, so the sequencing rule is satisfied: the Action Panel may now be built. Phase
3 requires the hostile-critic review before merge (it is the money path) and a scratch
re-demonstration of the deploy-pin test going red; no owner action gates phase 3.
