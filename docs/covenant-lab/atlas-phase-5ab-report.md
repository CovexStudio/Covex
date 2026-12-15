# Covenant Atlas - phase 5(a,b) report (packs: the format and the flagged-off loader)

The agent-executable half of phase 5. The remaining half is owner-only by the track's
preconditions and is queued, not built around.

## What landed

- `shared/covenant-packs/pack.schema.json`: the data-only pack format. Families are
  recognized by SCRIPT COMMITMENT set, never by product name; strings are size- and
  markup-constrained; enforcement-reality and banner wording are not storable.
- `scripts/check-covenant-packs.mjs` + selftest: the hostile-input gauntlet. Every pack
  found (the in-repo neutral fixture, any owner-registered packs, any bundled packs) is
  graded for schema, the 65536-byte cap, markup-free and destination-free strings,
  reality-key absence, roster-valid descriptor kinds, and COMMITMENT TRUTH: the gate
  recomputes every script_commitment from the carried redeem with its own blake2b-256,
  self-checked at startup against the platform hash and pinned to the consensus
  blake2b256 through the neutral fixture.
- `covenant_builder::tests::covenant_pack_fixtures`: the Rust half of that pact. The
  writer computes the fixture commitments with the REAL consensus blake2b256; the grader
  re-verifies them on every CI run (fast slice) and asserts each carried redeem decodes
  matched and re-emit-verified to the roster kind the pack names.
- `frontend/src/lib/actions/packLoader.js`: the loader, FEATURE-FLAGGED OFF by default
  per the owner's standing policy (owner-loaded only, off in production until decided),
  with the default pinned by test and defense-in-depth string cleaning behind the flag.

## Oracle evidence (verbatim)

The five planted violations the phase oracle demands, each seen red:

```
ok   [bad schema]: red, exit 1
ok   [commitment mismatch]: red, exit 1
ok   [planted XSS string]: red, exit 1
ok   [banner-override attempt]: red, exit 1
ok   [oversize pack]: red, exit 1
ok   [real tree]: green
SELFTEST PASS: five planted violations seen red, green run recomputes every commitment.
```

The dual-hash pact, both sides green on one committed fixture:

```
test covenant_builder::tests::covenant_pack_fixtures::write_pack_fixture ... ok        (writer, consensus hash)
test result: ok. 1 passed; 0 failed; 1 ignored ...                                     (grader, consensus hash)
OK: 1 pack(s) graded clean (schema, commitments recomputed, no markup, no stored reality, size cap 65536).
```

Loader default, pinned:

```
 Test Files  1 passed (1)
      Tests  3 passed (3)
```

## What is owner-only, queued and NOT built around

- Pack registration exposure (which tier, whether creator-supplied strings are ever
  served): the default stands until decided - owner-loaded only, flag off.
- Phase 5(c), the staging load test of the sibling-venture pack: the pack is authored
  OUTSIDE this tree from its own sources, and the load test needs owner approval.
- Phase 5(d), the owner acceptance run: one real claim or recover through the new panel,
  triple-acked, 0.05 KAS ceiling, exactly once, owner-executed. No agent initiates an
  on-chain spend, on any network, at any time.

The hostile-critic review of the loader surface runs before the owner run is requested;
its findings and resolutions accompany the queue entry.
