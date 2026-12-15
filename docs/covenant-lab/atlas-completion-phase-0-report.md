# Covenant Atlas completion - phase 0 report (re-verification of the inherited track)

Phase 0 of the Atlas completion track, the last mile of the codes-to-UI track. Nothing is
built in this phase. Every oracle the later phases stand on is re-run on the tree as it is,
each is driven red at least once and driven green again, and the outputs are archived. A
phase report is a claim; a re-run is evidence. This document carries the evidence: every
fenced block below is the archived log itself under one declared filter, checked line by
line against the log by the script that assembled this file.

One inherited oracle did not survive the re-run. The dedicated wrapper-only (tier C)
zero-control e2e spec asserted absence before the covenant page had rendered, so a planted
fabricated control left it green (s2-14). Under this track's rules an oracle that cannot be
made to fail is vacuous and becomes the work, so the spec was anchored on the rendered page
(a test-only change) and then proven red under the planted control and green restored (s2-18,
s2-20). The sibling mutated-redeem spec was NOT vacuous: its inherited form goes red under a
loosened renderable rule (s2-21); it received a narrower anchor as hardening, not as a fix.
That is the one finding of phase 0 and, with this report and a regenerated matrix stamp, the
whole of the tree change.

## Trees, logs and how to read them

- Tree under test: `6db4c8d`, the head of main, equal to origin/main and to the commit
  production reported (s2-19: `"git_commit": "6db4c8d6"`, mainnet, node connected, 0 DAA
  behind). Logs s2-01 to s2-10 ran on it directly.
- This report was revised several times, and the distinction matters when you map a log to a
  tree. Two revisions were their own commits on the phase branch: `24e6b16` (349 lines: the
  first draft, plus one stamp line in `docs/covenant-lab/coverage-matrix.md`) and `6647bef`
  (826 lines: the rewritten report plus the anchored spec). A third, 1550 lines, was never a
  commit of its own: it was written after the last log ran and folded straight into the squash
  that landed. This document is a later correction of that one, made after a post-landing
  critic round; it changes prose only, and every evidence block below is unchanged from the
  version that landed. Logs s2-11 to s2-20 name `24e6b16`; s2-21 and s2-22 name `6647bef`.
- So no oracle and no regeneration ever ran on the exact tree that landed, and the honest
  statement of why that is sound is a diff, not an assurance: `git diff 6647bef <landed>`
  touches this report file and nothing else (873 insertions, 149 deletions, one file), and the
  anchored spec and the coverage matrix are byte-identical between the two. No generator, gate,
  test or matrix row reads this report, so the s2-21 and s2-22 results carry to the landed tree
  unchanged. Two visible consequences to expect: the s2-22 block below quotes a diffstat saying
  this report was 826 lines, because that is what it was when s2-22 ran, and the line counts in
  this note do not describe the file you are reading.
- The archive is `evidence/atlas-completion-phase-0/` outside the repository, `s2-01` to
  `s2-24` (this session). `s2-23` is the land run and `s2-24` the production read taken right
  after it; both necessarily postdate this document's own commit. Files `01` to `06` there are
  an earlier session's runs on `6db4c8d`, kept as corroboration; nothing below rests on them.
- The one filter applied to every quoted log, and nothing else: dropped lines are the local
  preview server's own output (prefixed `[WebServer]`), the browser runner's failure-artifact
  lines (paths under `e2e-results`, `show-trace`, `Error Context:`, `attachment #`), its
  box-drawing separator and `Usage:` lines, the unit runner's three-line configuration
  warning, git's `warning: in the working copy of` line-ending notices, and colour codes;
  runs of blank lines are collapsed and trailing whitespace is trimmed (the browser runner
  ends each failure-title line with one space, so about fifty quoted lines differ from their
  log by that character alone). Substituted text: absolute paths under the machine's user
  profile read `[local]`, and the session scratch directory reads `[scratch]`. No other line
  is changed or omitted.
- Four logs were also filtered at CAPTURE time, before they were ever archived, so their
  archived form is already narrower than the runner's own output: s2-07 and s2-18 (a grep in
  the capture pipe, which is also why their `exit=` lines are wrong, see below), s2-08 (a
  filtered selftest tail) and s2-10 (a filtered vitest run, which is why it carries no run
  banner, timing lines or separators). Every other log is the runner's full output.
- Header lines of the form `tree 6db4c8d, dirty=0` in s2-01 to s2-12 were written by the
  session's wrapper commands and are self-reported. From s2-13 on, the tree oracles print the
  raw `git rev-parse --short HEAD` and `git status --porcelain` output instead (s2-19 is a
  read of the production status endpoint and prints neither).
- Three logs carry a NOTE appended after their run (s2-07, s2-09, s2-10), each marked as
  appended with the content above it untouched; their file times are later than their
  `finished` lines for that reason.
- In s2-07 and s2-18 the `exit=0` lines printed after a red run belong to the output
  filter, not the runner (the status was read outside a subshell). The red verdicts there
  are the runner's own summary and assertion lines. s2-20 re-runs the four reds of s2-07 and
  s2-18 with the exit status captured directly and no filter in the pipe. The s2-10 and
  s2-12 reds carry no exit line; they rest on the runner's summary lines.

## Verdict per oracle

| Oracle | Green now | Seen red (planted, restored, scratch discarded) | Evidence |
|---|---|---|---|
| Atlas drift gate | yes: regeneration byte-identical (`cmp` exit 0, equal sha256), 338 registry names scanned as canaries | 5 selftest refusals (edited row, fake kind, hand-written row, missing Atlas exit 2, missing sources exit 2); the gate's own red text captured for the first three, run against planted SCRATCH COPIES (the committed Atlas is never mutated) | s2-01, s2-15, s2-22, s2-11 |
| Action-descriptor gate | yes: 13 kind descriptors, 23 actions, 15 anti-false-positive vectors each mapping to zero renderable actions | 13 selftest refusals including the flipped anti-false-positive expectation; the gate's own red text captured for four | s2-02, s2-17 |
| Parity assertion (actions == proven scenarios) | yes: 23 actions, 23 proven scenarios, release mode | the REJECT expectation inverted in a temporary probe: exactly one failure naming the property; probe reverted (an inverted expectation, not a mutation of the corpus; see the note under s2-09) | s2-05, s2-09 |
| Tier C zero-controls spec (wrapper-only record) | yes, anchored, real Chromium, desktop and mobile | as inherited: VACUOUS (a planted control stayed green, s2-14). Anchored: red under the planted control, exit 1 | s2-14, s2-18, s2-20 |
| Mutated-redeem zero-controls spec (verified:false) | yes, anchored, real Chromium, desktop and mobile | inherited spec red under a loosened renderable rule, exit 1 (s2-21); anchored spec red under the same loosening, exit 1; unit layer red, 2 failures (s2-10) | s2-21, s2-18, s2-20, s2-10 |
| MAINNET_CAPABLE_KINDS pin | yes, 5 of 5 | a kind appended: 2 failures, exit 1; a kind removed: 1 failure plus the spend-pin subset clause, exit 1 | s2-13, s2-20, s2-07 (a), s2-16 |
| moneyGuard selftest | yes: green inside a 74-test run, of which 31 are the guard's own selftest, including the injected broadcast attempt blocked and recorded | one value-moving pattern deleted from the guard table: 3 failures, a real broadcast POST leaves the browser (no runner exit line; summary lines only) | s2-06, s2-12 |
| Pack gate (inherited from phase 5) | yes: 1 pack graded clean | 7 selftest refusals (the selftest's verdict lines; the gate's own text not captured) | s2-03 |
| Spend pin WALLET_SPEND_KINDS (phase 1 rests on it) | yes, 6 of 6 roster pins | a kind appended: 2 failures, exit 1; the subset clause: `timelock` removed from the deploy pin, 1 roster failure, exit 1 | s2-13, s2-20, s2-07 (b), s2-16 |
| Unit-level zero-control shapes and roster pins | yes, 25 of 25, verbose run names every test | the scratch mutations above | s2-04, s2-13 |

Every oracle is green on the tree, and every one has been seen red: by a planted mutation
of the property it guards where the property lives in a source file, by an inverted
expectation where the oracle is the engine proof itself (parity), and by the selftest's
own planted violations for the two gates whose refusal text was not captured directly
(pack gate) or was captured for a subset (descriptor gate). Phase 1 entry conditions are
met, with the tier C oracle strengthened first.

## Oracle evidence

### Atlas drift gate, selftest then gate (s2-01)

<!-- log: s2-01-atlas-drift-gate.log -->
```
== atlas drift gate: selftest then gate, 2026-09-02T23:02:10Z, tree 6db4c8d, dirty=0, session 2 ==
-- selftest --
ok   [edited committed row]: red, exit 1, named as drift
ok   [fake kind planted]: red, exit 1, named as drift
ok   [hand-written row planted]: red, exit 1, caught by the canary scan
ok   [atlas missing]: red, exit 2, cannot verify
ok   [sources missing]: generator red, exit 2, nothing emitted
ok   [real tree]: green
SELFTEST PASS: five refusal paths seen red, green run byte-matches the committed Atlas.
selftest exit=0
-- gate --
OK: Atlas matches its sources byte for byte, and the generator carries none of the 338 registry names as a literal.
gate exit=0
```

### Atlas drift gate, its own red text against planted scratch copies (s2-11)

The selftest reports each refusal in its own words and swallows the gate's output, so the
gate was run directly against the same planted copies. The `committed:` lines name the
scratch copy, not the committed Atlas.

<!-- log: s2-11-atlas-drift-gate-raw-red.log -->
```
== atlas drift gate RAW RED output (session 2), 2026-09-03T10:38:42Z, tree 24e6b16: the gate itself run against planted copies, committed files untouched ==
-- red 1: one committed row edited in a scratch copy (opcode byte -> 999) --
ATLAS GATE RED: DRIFT - regenerating from the tree does not reproduce the committed Atlas.
  committed: [scratch]/atlas-edited-row.json
  first differences:
    32c32
    <         "byte": 999,
    ---
    >         "byte": 0,
  Fix: run 'node scripts/generate-covenant-atlas.mjs' and commit the result with the
  source change that moved it. Never edit the Atlas by hand.
gate exit=1
-- red 2: a fake kind appended in a scratch copy --
ATLAS GATE RED: DRIFT - regenerating from the tree does not reproduce the committed Atlas.
  committed: [scratch]/atlas-fake-kind.json
  first differences:
    2152c2152
    <     "count": 14,
    ---
    >     "count": 13,
    2862,2871d2861
    <         }
    <       },
    <       {
    <         "id": "figment",
    <         "variant": "Figment",
    <         "label": "Planted fake kind",
    <         "params": [],
  Fix: run 'node scripts/generate-covenant-atlas.mjs' and commit the result with the
  source change that moved it. Never edit the Atlas by hand.
gate exit=1
-- red 3: a hand-written row literal planted in a scratch copy of the generator --
ATLAS GATE RED: the generator contains hand-written row literals (zero are allowed):
  750:const HAND_WRITTEN_ROWS = ["singlesig", "OpCheckSig"];
gate exit=1
-- green: the real tree --
OK: Atlas matches its sources byte for byte, and the generator carries none of the 338 registry names as a literal.
gate exit=0
tree dirty=0
```

### Action-descriptor gate, selftest then gate (s2-02)

<!-- log: s2-02-action-descriptor-gate.log -->
```
== action-descriptor gate: selftest then gate, 2026-09-02T23:02:48Z, tree 6db4c8d, dirty=0, session 2 ==
-- selftest --
ok   [action names a nonexistent branch]: red, exit 1
ok   [input bound to no param role]: red, exit 1
ok   [descriptor for an unknown kind]: red, exit 1
ok   [flipped anti-false-positive expectation]: red, exit 1
ok   [condition_format drifted]: red, exit 1
ok   [registry missing]: red, exit 2
ok   [prototype-named key with a destination string]: red, exit 1
ok   [action stripped to zero inputs]: red, exit 1
ok   [certainty vocabulary in an effect]: red, exit 1
ok   [fixture vector outside the roster]: red, exit 1
ok   [witness token names an undecoded role]: red, exit 1
ok   [witness disagrees with the declared inputs]: red, exit 1
ok   [unknown witness token]: red, exit 1
ok   [real tree]: green
SELFTEST PASS: thirteen refusal paths seen red, green run pins every descriptor to the Atlas.
selftest exit=0
-- gate --
OK: 13 kind descriptors, 23 actions, all pinned to the Atlas branch-for-branch; 15 anti-false-positive vectors each map to zero renderable actions.
gate exit=0
```

### Action-descriptor gate, its own red text against planted scratch copies (s2-17)

<!-- log: s2-17-action-descriptor-gate-raw-red.log -->
```
== action-descriptor gate RAW RED output (session 2), 2026-09-03T12:24:16Z: the gate itself run against planted scratch copies, committed files untouched ==
git rev-parse --short HEAD:
24e6b16
-- red 1: an action names a nonexistent branch (singlesig.actions[0].branch = 'figment') --
ACTION-DESCRIPTOR GATE RED: 2 violation(s):
  - registry.singlesig.actions[0]: branch 'figment' does not exist on kind 'singlesig' (branches: spend)
  - registry.singlesig: Atlas branch 'spend' has no action; the panel would silently hide a real spend path
gate exit=1
-- red 2: an input bound to no decoded param role (hashlock.actions[0].inputs[1].against_role = 'no_such_role') --
ACTION-DESCRIPTOR GATE RED: 2 violation(s):
  - registry.hashlock.actions[0].inputs[1]: against_role 'no_such_role' is bound to no decoded param of 'hashlock'
  - registry.hashlock.actions[0]: witness preimage roles [hash] do not match the preimage inputs [no_such_role]
gate exit=1
-- red 3: a descriptor for an unknown kind ('figment') --
ACTION-DESCRIPTOR GATE RED: 2 violation(s):
  - registry.figment.actions[0]: missing required 'witness'
  - registry key 'figment' is not a decompiler roster kind; a descriptor for an unknown kind is a fabricated affordance
gate exit=1
-- red 4: an anti-false-positive expectation flipped to a verified match (vectors[0]) --
ACTION-DESCRIPTOR GATE RED: 2 violation(s):
  - fixture.vectors[0] (singlesig/append_opnop): expectation claims a verified match (matched:true, verified:true); that is not an anti-false-positive vector
  - fixture.vectors[0] (singlesig/append_opnop): verdict maps to 1 renderable action(s); a mutated script must map to ZERO
gate exit=1
-- green: the real tree --
OK: 13 kind descriptors, 23 actions, all pinned to the Atlas branch-for-branch; 15 anti-false-positive vectors each map to zero renderable actions.
gate exit=0
git status --porcelain (raw):
 M docs/covenant-lab/atlas-completion-phase-0-report.md
(end of status)
```

### Pack gate, selftest then gate (s2-03)

<!-- log: s2-03-covenant-pack-gate.log -->
```
== covenant pack gate: selftest then gate, 2026-09-02T23:03:19Z, tree 6db4c8d, dirty=0, session 2 ==
-- selftest --
ok   [bad schema]: red, exit 1
ok   [commitment mismatch]: red, exit 1
ok   [planted XSS string]: red, exit 1
ok   [banner-override attempt]: red, exit 1
ok   [oversize pack]: red, exit 1
ok   [evidence-free recognition commitment]: red, exit 1
ok   [reality wording in a value]: red, exit 1
ok   [real tree]: green
SELFTEST PASS: seven planted violations seen red, green run recomputes every commitment.
selftest exit=0
-- gate --
OK: 1 pack(s) graded clean (schema, commitments recomputed, no markup, no stored reality, size cap 65536).
gate exit=0
```

### Parity corpus, green run in release mode (s2-05)

The release test binary was built into the primary checkout's shared target directory; the
`Compiling covex-backend` line shows the phase worktree's own source was compiled into it.

<!-- log: s2-05-parity-corpus-green.log -->
```
== parity corpus GREEN run (session 2), 2026-09-02T23:04:23Z, tree 6db4c8d, dirty=0, CARGO_TARGET_DIR=[local]/code/covex-here/covex/backend/target ==
   Compiling covex-backend v1.1.0 ([local]\code\covex-here\wt-atlas-completion\covex\backend)
    Finished `release` profile [optimized] target(s) in 7m 49s
     Running unittests src\main.rs ([local]/code/covex-here/covex/backend/target\release\deps\covex_backend-2ed47df8fa7f052e.exe)

running 1 test
PROVEN binary_oracle_select/outcome_a: composed witness ACCEPTS, one flipped signature bit REJECTS (lock_time 0, sequence 0)
PROVEN binary_oracle_select/outcome_b: composed witness ACCEPTS, one flipped signature bit REJECTS (lock_time 0, sequence 0)
PROVEN binary_oracle_select/refund: composed witness ACCEPTS, one flipped signature bit REJECTS (lock_time 0, sequence 64)
PROVEN channel/cooperative_close: composed witness ACCEPTS, one flipped signature bit REJECTS (lock_time 0, sequence 0)
PROVEN channel/refund: composed witness ACCEPTS, one flipped signature bit REJECTS (lock_time 9000, sequence 0)
PROVEN deadman/owner: composed witness ACCEPTS, one flipped signature bit REJECTS (lock_time 0, sequence 0)
PROVEN deadman/heir: composed witness ACCEPTS, one flipped signature bit REJECTS (lock_time 9000, sequence 0)
PROVEN hashlock/reveal: composed witness ACCEPTS, one flipped signature bit REJECTS (lock_time 0, sequence 0)
PROVEN htlc/claim: composed witness ACCEPTS, one flipped signature bit REJECTS (lock_time 0, sequence 0)
PROVEN htlc/refund: composed witness ACCEPTS, one flipped signature bit REJECTS (lock_time 9000, sequence 0)
PROVEN multisig/spend: composed witness ACCEPTS, one flipped signature bit REJECTS (lock_time 0, sequence 0)
PROVEN oracle_enforced_refundable/payout: composed witness ACCEPTS, one flipped signature bit REJECTS (lock_time 0, sequence 0)
PROVEN oracle_enforced_refundable/refund: composed witness ACCEPTS, one flipped signature bit REJECTS (lock_time 0, sequence 64)
PROVEN oracle_escrow/player_a: composed witness ACCEPTS, one flipped signature bit REJECTS (lock_time 0, sequence 0)
PROVEN oracle_escrow/player_b: composed witness ACCEPTS, one flipped signature bit REJECTS (lock_time 0, sequence 0)
PROVEN oracle_escrow_refundable/player_a: composed witness ACCEPTS, one flipped signature bit REJECTS (lock_time 0, sequence 0)
PROVEN oracle_escrow_refundable/player_b: composed witness ACCEPTS, one flipped signature bit REJECTS (lock_time 0, sequence 0)
PROVEN oracle_escrow_refundable/refund: composed witness ACCEPTS, one flipped signature bit REJECTS (lock_time 0, sequence 64)
PROVEN rcsv/spend: composed witness ACCEPTS, one flipped signature bit REJECTS (lock_time 0, sequence 64)
PROVEN singlesig/spend: composed witness ACCEPTS, one flipped signature bit REJECTS (lock_time 0, sequence 0)
PROVEN timedecay/now: composed witness ACCEPTS, one flipped signature bit REJECTS (lock_time 0, sequence 0)
PROVEN timedecay/after: composed witness ACCEPTS, one flipped signature bit REJECTS (lock_time 9000, sequence 0)
PROVEN timelock/spend: composed witness ACCEPTS, one flipped signature bit REJECTS (lock_time 9000, sequence 0)
PARITY: 23 actions, 23 proven scenarios
test covenant_builder::tests::action_witness_corpus::every_registry_action_accepts_composed_and_rejects_mutated ... ok

test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 466 filtered out; finished in 0.06s

cargo exit=0
finished 2026-09-02T23:12:23Z
```

### Parity corpus, inverted expectation (s2-09)

One line flipped in a temporary probe, the suite run, the probe reverted by `git checkout`.

<!-- log: s2-09-parity-inverted-red.log -->
```
== parity corpus INVERTED-EXPECTATION run (session 2), 2026-09-02T23:26:20Z, tree 6db4c8d, dirty=1: temporary probe flips the mutated-witness verdict at src/covenant_builder.rs:13933 ==
before:                         !reject,
after:                          reject,
 backend/src/covenant_builder.rs      | 2 +-
 docs/covenant-lab/coverage-matrix.md | 2 +-
 2 files changed, 2 insertions(+), 2 deletions(-)
   Compiling covex-backend v1.1.0 ([local]\code\covex-here\wt-atlas-completion\covex\backend)
    Finished `release` profile [optimized] target(s) in 5m 11s
     Running unittests src\main.rs ([local]/code/covex-here/covex/backend/target\release\deps\covex_backend-2ed47df8fa7f052e.exe)

running 1 test
test covenant_builder::tests::action_witness_corpus::every_registry_action_accepts_composed_and_rejects_mutated ... FAILED

failures:

---- covenant_builder::tests::action_witness_corpus::every_registry_action_accepts_composed_and_rejects_mutated stdout ----

thread 'covenant_builder::tests::action_witness_corpus::every_registry_action_accepts_composed_and_rejects_mutated' (39320) panicked at src\covenant_builder.rs:13932:21:
[binary_oracle_select/outcome_a] a one-bit signature mutation must be rejected by the engine
note: run with `RUST_BACKTRACE=1` environment variable to display a backtrace

failures:
    covenant_builder::tests::action_witness_corpus::every_registry_action_accepts_composed_and_rejects_mutated

test result: FAILED. 0 passed; 1 failed; 0 ignored; 0 measured; 466 filtered out; finished in 0.00s

error: test failed, to rerun pass `--bin covex-backend`
cargo exit=101
-- restore: git checkout -- src/covenant_builder.rs; git status --porcelain follows (must be empty) --
 M docs/covenant-lab/coverage-matrix.md
restored dirty=1, 2026-09-02T23:31:50Z

NOTE (appended after the run, content above untouched): dirty=1 before and after is docs/covenant-lab/coverage-matrix.md, regenerated at phase exit in s2-08 minutes earlier and pending for this phase's commit. The restore step lists exactly that one path and nothing else, so the probe in src/covenant_builder.rs was fully reverted.
```

The dirty path before and after is this phase's regenerated coverage matrix (s2-08), pending
for the phase commit at the time; the diff stat shows the probe and that one file, nothing
else, and the restore removes the probe. On the shape of this test: the count equality at
the end cannot be the assertion that fires, because the `proven` counter is incremented only
after both per-action assertions pass; the test also refuses an empty registry and zero
actions. Its teeth are the per-action ACCEPT and REJECT assertions. This red inverts the
REJECT expectation rather than mutating the corpus; the ACCEPT assertion has no red run in
this archive.

### Unit suites, summary run (s2-04) and verbose run (s2-13)

s2-04 ran with the default reporter, which prints no per-test lines. s2-13 is the same three
files under the verbose reporter on the phase branch.

<!-- log: s2-04-vitest-pin-panel-roster.log -->
```
== vitest: MAINNET_CAPABLE_KINDS pin, panel zero-control shapes, roster pins, 2026-09-02T23:03:41Z, tree 6db4c8d, session 2 ==

 RUN  v4.1.10 [local]/code/covex-here/wt-atlas-completion/covex/frontend

 Test Files  3 passed (3)
      Tests  25 passed (25)
   Start at  00:04:12
   Duration  3.85s (transform 1.36s, setup 0ms, import 4.54s, tests 388ms, environment 1ms)

vitest exit=0
```

<!-- log: s2-13-vitest-verbose-pin-panel-roster.log -->
```
== vitest VERBOSE run: deploy pin, panel zero-control shapes, roster pins (session 2), 2026-09-03T12:23:43Z ==
git rev-parse --short HEAD:
24e6b16
git status --porcelain (raw; empty means clean):
 M docs/covenant-lab/atlas-completion-phase-0-report.md
(end of status)

 RUN  v4.1.10 [local]/code/covex-here/wt-atlas-completion/covex/frontend

 ✓ src/lib/multiparty/__tests__/deployGating.test.js > MAINNET_CAPABLE_KINDS (exact set - loosening must fail here first) > is exactly the four single-signer non-custodial kinds 6ms
 ✓ src/lib/multiparty/__tests__/deployGating.test.js > MAINNET_CAPABLE_KINDS (exact set - loosening must fail here first) > multisig stays mainnet-blocked in I1: real-member deploy is testnet-first 1ms
 ✓ src/lib/multiparty/__tests__/deployGating.test.js > MAINNET_CAPABLE_KINDS (exact set - loosening must fail here first) > every dev-wallet / demo kind is mainnet-blocked 1ms
 ✓ src/lib/multiparty/__tests__/deployGating.test.js > MAINNET_CAPABLE_KINDS (exact set - loosening must fail here first) > the four single-signer kinds stay deployable on mainnet 1ms
 ✓ src/lib/multiparty/__tests__/deployGating.test.js > MAINNET_CAPABLE_KINDS (exact set - loosening must fail here first) > unknown / garbage kinds are blocked (fail closed) 1ms
 ✓ src/components/__tests__/CovenantActionPanel.roster.test.jsx > CovenantActionPanel pins > PANEL_KINDS equals the descriptor registry keys exactly 6ms
 ✓ src/components/__tests__/CovenantActionPanel.roster.test.jsx > CovenantActionPanel pins > ENGINE_PIN equals the generated Atlas engine dependency byte-for-byte 4ms
 ✓ src/components/__tests__/CovenantActionPanel.roster.test.jsx > CovenantActionPanel pins > the component code never reads enforcement reality (comments excluded) 2ms
 ✓ src/components/__tests__/CovenantActionPanel.roster.test.jsx > CovenantActionPanel pins > every spend-pinned kind has exactly ONE action, or the Recover handoff drops a branch 2ms
 ✓ src/components/__tests__/CovenantActionPanel.roster.test.jsx > CovenantActionPanel pins > the spend pin is exactly the four proven kinds, and never exceeds the deploy pin 4ms
 ✓ src/components/__tests__/CovenantActionPanel.roster.test.jsx > CovenantActionPanel pins > the component never renders a payment destination from descriptor data 1ms
 ✓ src/components/__tests__/CovenantActionPanel.test.jsx > CovenantActionPanel - verified decodes grow real controls > renders one action per branch, deferring secrets to the signing flow, as a PREVIEW when unwired 40ms
 ✓ src/components/__tests__/CovenantActionPanel.test.jsx > CovenantActionPanel - verified decodes grow real controls > renders the wallet-styled button ONLY when a host wires onIntent, and it fails closed on unknown DAA 5ms
 ✓ src/components/__tests__/CovenantActionPanel.test.jsx > CovenantActionPanel - verified decodes grow real controls > shows the DAA precondition read-only with the decoded lock value 6ms
 ✓ src/components/__tests__/CovenantActionPanel.test.jsx > CovenantActionPanel - verified decodes grow real controls > a precondition whose parameter did not decode reads as unknown, never as passed 3ms
 ✓ src/components/__tests__/CovenantActionPanel.test.jsx > CovenantActionPanel - verified decodes grow real controls > refuses live spends for a kind off the spend pin, honestly, while keeping export 12ms
 ✓ src/components/__tests__/CovenantActionPanel.test.jsx > CovenantActionPanel - verified decodes grow real controls > variable-arity signatures get a per-line textarea sized by the DECODED count 5ms
 ✓ src/components/__tests__/CovenantActionPanel.test.jsx > CovenantActionPanel - everything less renders NOTHING > unmatched script -> zero controls 1ms
 ✓ src/components/__tests__/CovenantActionPanel.test.jsx > CovenantActionPanel - everything less renders NOTHING > unverified decode (re-emit failed) -> zero controls 0ms
 ✓ src/components/__tests__/CovenantActionPanel.test.jsx > CovenantActionPanel - everything less renders NOTHING > commitment mismatch -> zero controls 2ms
 ✓ src/components/__tests__/CovenantActionPanel.test.jsx > CovenantActionPanel - everything less renders NOTHING > kind outside the descriptor registry -> zero controls 1ms
 ✓ src/components/__tests__/CovenantActionPanel.test.jsx > CovenantActionPanel - everything less renders NOTHING > non-standard fallback -> zero controls 0ms
 ✓ src/components/__tests__/CovenantActionPanel.test.jsx > CovenantActionPanel - everything less renders NOTHING > never renders the enforcement-reality text; the banner pipeline owns it 4ms
 ✓ src/components/__tests__/CovenantActionPanel.test.jsx > CovenantActionPanel - everything less renders NOTHING > renders no reality text for ANY registered kind 107ms
 ✓ src/components/__tests__/CovenantActionPanel.test.jsx > renderableActions - the exported rule surfaces bind to > is null unless matched AND verified AND registered AND commitment not false 1ms

 Test Files  3 passed (3)
      Tests  25 passed (25)
   Start at  13:23:58
   Duration  1.66s (transform 830ms, setup 0ms, import 1.87s, tests 229ms, environment 1ms)

vitest exit=0
```

### e2e in real Chromium under the armed money guard (s2-06)

The action-panel journey spec as inherited (both dedicated zero-control specs in their
unanchored form, the pinned-kind journeys, field-level rejection, the non-pinned refusal,
375px in both themes) and the money-guard selftest, desktop and mobile projects, against a
fresh production build served locally. The server line `vite preview --port 5273
--strictPort` in the archived log is what proves no other server was reused: a busy port
would have refused. The service-worker test is meaningful only under this preview target,
because the production bundle is what registers the worker.

<!-- log: s2-06-e2e-action-panel-and-money-guard.log -->
```
== e2e in real Chromium under moneyGuard: action-panel.spec.js (two DEDICATED zero-control specs, pinned-kind journeys, 375px both themes) + money-guard.selftest.spec.js, 2026-09-02T23:05:17Z, tree 6db4c8d, dirty=0, target=preview (vite build + preview on 5273), port 5273 was free at launch ==

Running 74 tests using 6 workers

  ok  6 [chromium] › e2e\local\action-panel.spec.js:96:1 › DEDICATED: a wrapper-only record keeps the tier C floor - zero interactive controls (11.1s)
  ok  1 [chromium] › e2e\local\action-panel.spec.js:54:1 › typed witness fields reject invalid input at the field, and unpinned kinds stay refused live (12.4s)
  ok  3 [chromium] › e2e\local\action-panel.spec.js:105:1 › the panel holds at 375px with no horizontal overflow, in both themes (13.2s)
  ok  5 [chromium] › e2e\local\action-panel.spec.js:13:1 › a verified pinned-kind covenant grows the Write tab with a live DAA read (13.7s)
  ok  8 [chromium] › e2e\local\money-guard.selftest.spec.js:57:5 › money guard classifier › refuses /api/broadcast even as a GET (1.3s)
  ok  7 [chromium] › e2e\local\money-guard.selftest.spec.js:51:5 › money guard classifier › refuses POST /api/broadcast (1.6s)
  ok 12 [chromium] › e2e\local\money-guard.selftest.spec.js:57:5 › money guard classifier › refuses /api/covenant/p2sh/deploy even as a GET (1.0s)
  ok 11 [chromium] › e2e\local\money-guard.selftest.spec.js:51:5 › money guard classifier › refuses POST /api/covenant/p2sh/deploy (1.7s)
  ok 13 [chromium] › e2e\local\money-guard.selftest.spec.js:51:5 › money guard classifier › refuses POST /api/covenant/p2sh/spend (1.4s)
  ok  9 [chromium] › e2e\local\money-guard.selftest.spec.js:51:5 › money guard classifier › refuses POST /api/sign-and-broadcast (3.7s)
  ok 14 [chromium] › e2e\local\money-guard.selftest.spec.js:57:5 › money guard classifier › refuses /api/covenant/p2sh/spend even as a GET (1.6s)
  ok 15 [chromium] › e2e\local\money-guard.selftest.spec.js:51:5 › money guard classifier › refuses POST /api/covenant/p2sh/submit-deploy (1.3s)
  ok 10 [chromium] › e2e\local\money-guard.selftest.spec.js:57:5 › money guard classifier › refuses /api/sign-and-broadcast even as a GET (4.1s)
  ok 17 [chromium] › e2e\local\money-guard.selftest.spec.js:51:5 › money guard classifier › refuses POST /api/covenant/p2sh/submit-signed (1.2s)
  ok  4 [chromium] › e2e\local\action-panel.spec.js:84:1 › DEDICATED: a mutated redeem (verified:false) renders zero interactive controls (19.7s)
  ok 20 [chromium] › e2e\local\money-guard.selftest.spec.js:57:5 › money guard classifier › refuses /api/covenant/p2sh/claim even as a GET (2.2s)
  ok 18 [chromium] › e2e\local\money-guard.selftest.spec.js:57:5 › money guard classifier › refuses /api/covenant/p2sh/submit-signed even as a GET (3.0s)
  ok 16 [chromium] › e2e\local\money-guard.selftest.spec.js:57:5 › money guard classifier › refuses /api/covenant/p2sh/submit-deploy even as a GET (4.2s)
  ok  2 [chromium] › e2e\local\action-panel.spec.js:36:1 › a hashlock hands off to signing without demanding the secret twice (22.2s)
  ok 19 [chromium] › e2e\local\money-guard.selftest.spec.js:51:5 › money guard classifier › refuses POST /api/covenant/p2sh/claim (4.6s)
  ok 22 [chromium] › e2e\local\money-guard.selftest.spec.js:65:5 › money guard classifier › allows the read/prepare route /api/covenant/p2sh/prepare-spend (2.3s)
  ok 23 [chromium] › e2e\local\money-guard.selftest.spec.js:65:5 › money guard classifier › allows the read/prepare route /api/covenants (2.2s)
  ok 21 [chromium] › e2e\local\money-guard.selftest.spec.js:65:5 › money guard classifier › allows the read/prepare route /api/covenant/p2sh/prepare-deploy (4.8s)
  ok 25 [chromium] › e2e\local\money-guard.selftest.spec.js:65:5 › money guard classifier › allows the read/prepare route /api/stats (2.9s)
  ok 28 [chromium] › e2e\local\money-guard.selftest.spec.js:65:5 › money guard classifier › allows the read/prepare route /api/paid-status (2.7s)
  ok 27 [chromium] › e2e\local\money-guard.selftest.spec.js:70:3 › money guard classifier › blocks every live Kaspa host, and treats a write to one as fatal (3.1s)
  ok 24 [chromium] › e2e\local\money-guard.selftest.spec.js:65:5 › money guard classifier › allows the read/prepare route /api/status (5.3s)
  ok 30 [chromium] › e2e\local\money-guard.selftest.spec.js:86:3 › money guard classifier › blocks any origin the spec did not allowlist (2.3s)
  ok 31 [chromium] › e2e\local\money-guard.selftest.spec.js:93:3 › money guard classifier › read-only mode refuses every write, and that refusal is fatal (2.5s)
  ok 26 [chromium] › e2e\local\money-guard.selftest.spec.js:65:5 › money guard classifier › allows the read/prepare route /api/balance/kaspa:qtest (5.6s)
  ok 32 [chromium] › e2e\local\money-guard.selftest.spec.js:103:3 › money guard classifier › an unparseable URL is refused rather than waved through (2.4s)
  ok 37 [chromium] › e2e\local\money-guard.selftest.spec.js:191:3 › owner-only value movement flag › CI never has the flag set (2.2s)
  ok 29 [chromium] › e2e\local\money-guard.selftest.spec.js:82:3 › money guard classifier › blocks a subdomain of a live host, not just the bare name (6.9s)
  ok 33 [chromium] › e2e\local\money-guard.selftest.spec.js:107:3 › money guard classifier › the pattern table is not empty (a blank table would allow everything) (4.8s)
  ok 35 [chromium] › e2e\local\money-guard.selftest.spec.js:148:3 › money guard, in a real browser › service workers are blocked, so nothing can route around the guard (5.4s)
  ok 36 [chromium] › e2e\local\money-guard.selftest.spec.js:163:3 › owner-only value movement flag › is OFF unless every switch is set, and mainnet is never permitted (6.5s)
  ok 34 [chromium] › e2e\local\money-guard.selftest.spec.js:114:3 › money guard, in a real browser › a page that attempts a broadcast is blocked and the attempt is recorded (13.8s)
  ok 38 [mobile-chrome] › e2e\local\action-panel.spec.js:13:1 › a verified pinned-kind covenant grows the Write tab with a live DAA read (10.6s)
  ok 40 [mobile-chrome] › e2e\local\money-guard.selftest.spec.js:51:5 › money guard classifier › refuses POST /api/broadcast (1.3s)
  ok 41 [mobile-chrome] › e2e\local\money-guard.selftest.spec.js:57:5 › money guard classifier › refuses /api/broadcast even as a GET (1.2s)
  ok 42 [mobile-chrome] › e2e\local\money-guard.selftest.spec.js:51:5 › money guard classifier › refuses POST /api/sign-and-broadcast (1.5s)
  ok 43 [mobile-chrome] › e2e\local\money-guard.selftest.spec.js:57:5 › money guard classifier › refuses /api/sign-and-broadcast even as a GET (2.0s)
  ok 44 [mobile-chrome] › e2e\local\money-guard.selftest.spec.js:51:5 › money guard classifier › refuses POST /api/covenant/p2sh/deploy (2.5s)
  ok 39 [mobile-chrome] › e2e\local\action-panel.spec.js:54:1 › typed witness fields reject invalid input at the field, and unpinned kinds stay refused live (7.5s)
  ok 46 [mobile-chrome] › e2e\local\money-guard.selftest.spec.js:57:5 › money guard classifier › refuses /api/covenant/p2sh/deploy even as a GET (2.8s)
  ok 48 [mobile-chrome] › e2e\local\money-guard.selftest.spec.js:57:5 › money guard classifier › refuses /api/covenant/p2sh/spend even as a GET (15.2s)
  ok 47 [mobile-chrome] › e2e\local\money-guard.selftest.spec.js:51:5 › money guard classifier › refuses POST /api/covenant/p2sh/spend (17.8s)
  ok 45 [mobile-chrome] › e2e\local\action-panel.spec.js:96:1 › DEDICATED: a wrapper-only record keeps the tier C floor - zero interactive controls (21.7s)
  ok 50 [mobile-chrome] › e2e\local\money-guard.selftest.spec.js:57:5 › money guard classifier › refuses /api/covenant/p2sh/submit-deploy even as a GET (5.8s)
  ok 49 [mobile-chrome] › e2e\local\money-guard.selftest.spec.js:51:5 › money guard classifier › refuses POST /api/covenant/p2sh/submit-deploy (7.4s)
  ok 52 [mobile-chrome] › e2e\local\money-guard.selftest.spec.js:57:5 › money guard classifier › refuses /api/covenant/p2sh/submit-signed even as a GET (3.3s)
  ok 53 [mobile-chrome] › e2e\local\money-guard.selftest.spec.js:51:5 › money guard classifier › refuses POST /api/covenant/p2sh/claim (3.2s)
  ok 51 [mobile-chrome] › e2e\local\money-guard.selftest.spec.js:51:5 › money guard classifier › refuses POST /api/covenant/p2sh/submit-signed (4.7s)
  ok 54 [mobile-chrome] › e2e\local\money-guard.selftest.spec.js:57:5 › money guard classifier › refuses /api/covenant/p2sh/claim even as a GET (2.9s)
  ok 56 [mobile-chrome] › e2e\local\money-guard.selftest.spec.js:65:5 › money guard classifier › allows the read/prepare route /api/covenant/p2sh/prepare-spend (2.3s)
  ok 55 [mobile-chrome] › e2e\local\money-guard.selftest.spec.js:65:5 › money guard classifier › allows the read/prepare route /api/covenant/p2sh/prepare-deploy (2.9s)
  ok 59 [mobile-chrome] › e2e\local\money-guard.selftest.spec.js:65:5 › money guard classifier › allows the read/prepare route /api/stats (2.7s)
  ok 58 [mobile-chrome] › e2e\local\money-guard.selftest.spec.js:65:5 › money guard classifier › allows the read/prepare route /api/status (3.0s)
  ok 61 [mobile-chrome] › e2e\local\money-guard.selftest.spec.js:65:5 › money guard classifier › allows the read/prepare route /api/paid-status (3.0s)
  ok 60 [mobile-chrome] › e2e\local\money-guard.selftest.spec.js:65:5 › money guard classifier › allows the read/prepare route /api/balance/kaspa:qtest (3.6s)
  ok 63 [mobile-chrome] › e2e\local\money-guard.selftest.spec.js:82:3 › money guard classifier › blocks a subdomain of a live host, not just the bare name (2.3s)
  ok 62 [mobile-chrome] › e2e\local\money-guard.selftest.spec.js:70:3 › money guard classifier › blocks every live Kaspa host, and treats a write to one as fatal (2.9s)
  ok 57 [mobile-chrome] › e2e\local\money-guard.selftest.spec.js:65:5 › money guard classifier › allows the read/prepare route /api/covenants (13.0s)
  ok 66 [mobile-chrome] › e2e\local\money-guard.selftest.spec.js:86:3 › money guard classifier › blocks any origin the spec did not allowlist (4.4s)
  ok 67 [mobile-chrome] › e2e\local\money-guard.selftest.spec.js:93:3 › money guard classifier › read-only mode refuses every write, and that refusal is fatal (4.7s)
  ok 69 [mobile-chrome] › e2e\local\money-guard.selftest.spec.js:103:3 › money guard classifier › an unparseable URL is refused rather than waved through (2.5s)
  ok 70 [mobile-chrome] › e2e\local\money-guard.selftest.spec.js:107:3 › money guard classifier › the pattern table is not empty (a blank table would allow everything) (2.5s)
  ok 73 [mobile-chrome] › e2e\local\money-guard.selftest.spec.js:163:3 › owner-only value movement flag › is OFF unless every switch is set, and mainnet is never permitted (3.9s)
  ok 72 [mobile-chrome] › e2e\local\money-guard.selftest.spec.js:148:3 › money guard, in a real browser › service workers are blocked, so nothing can route around the guard (6.3s)
  ok 74 [mobile-chrome] › e2e\local\money-guard.selftest.spec.js:191:3 › owner-only value movement flag › CI never has the flag set (2.8s)
  ok 71 [mobile-chrome] › e2e\local\money-guard.selftest.spec.js:114:3 › money guard, in a real browser › a page that attempts a broadcast is blocked and the attempt is recorded (11.0s)
  ok 64 [mobile-chrome] › e2e\local\action-panel.spec.js:105:1 › the panel holds at 375px with no horizontal overflow, in both themes (18.0s)
  ok 65 [mobile-chrome] › e2e\local\action-panel.spec.js:36:1 › a hashlock hands off to signing without demanding the secret twice (23.0s)
  ok 68 [mobile-chrome] › e2e\local\action-panel.spec.js:84:1 › DEDICATED: a mutated redeem (verified:false) renders zero interactive controls (59.5s)

  74 passed (5.9m)
playwright exit=0
finished 2026-09-02T23:12:29Z
```

### The moneyGuard selftest driven red (s2-12)

One value-moving pattern deleted from the guard's table on a scratch branch, desktop
project. The dropped server lines in the archived log carried `http proxy error:
/covenant/p2sh/submit-signed` and `connect ECONNREFUSED 127.0.0.1:3006`: with the pattern
gone the broadcast POST really left the browser and was stopped only because nothing
listens on that port in the local preview. This demonstration is acceptable only against
the stubbed local preview and must never be repeated against a running backend.

<!-- log: s2-12-money-guard-red-demo.log -->
```
== money-guard selftest RED demonstration (session 2), 2026-09-03T10:42:12Z, phase worktree at 24e6b16, dirty=1, on a scratch branch discarded at the end: one value-moving pattern removed from the guard table, the guard's own selftest must fail ==
scratch branch: scratch/money-guard-red-20260903
-- scratch mutation: the 'p2sh submit-signed' pattern deleted from VALUE_MOVING_PATTERNS (frontend/e2e/fixtures/moneyGuard.js:45) --
-  { re: /\/covenant\/p2sh\/submit-signed(\?|$|\/)/i, name: 'p2sh submit-signed' },
Running 31 tests using 6 workers
  ok  6 [chromium] › e2e\local\money-guard.selftest.spec.js:51:5 › money guard classifier › refuses POST /api/broadcast (1.6s)
  ok  4 [chromium] › e2e\local\money-guard.selftest.spec.js:57:5 › money guard classifier › refuses /api/sign-and-broadcast even as a GET (1.6s)
  ok  1 [chromium] › e2e\local\money-guard.selftest.spec.js:51:5 › money guard classifier › refuses POST /api/covenant/p2sh/deploy (1.6s)
  ok  2 [chromium] › e2e\local\money-guard.selftest.spec.js:57:5 › money guard classifier › refuses /api/broadcast even as a GET (1.7s)
  ok  5 [chromium] › e2e\local\money-guard.selftest.spec.js:57:5 › money guard classifier › refuses /api/covenant/p2sh/deploy even as a GET (1.8s)
  ok  8 [chromium] › e2e\local\money-guard.selftest.spec.js:51:5 › money guard classifier › refuses POST /api/covenant/p2sh/submit-deploy (689ms)
  ok  7 [chromium] › e2e\local\money-guard.selftest.spec.js:57:5 › money guard classifier › refuses /api/covenant/p2sh/spend even as a GET (731ms)
  ok 10 [chromium] › e2e\local\money-guard.selftest.spec.js:57:5 › money guard classifier › refuses /api/covenant/p2sh/submit-deploy even as a GET (713ms)
  ok  9 [chromium] › e2e\local\money-guard.selftest.spec.js:51:5 › money guard classifier › refuses POST /api/covenant/p2sh/spend (820ms)
  ok 13 [chromium] › e2e\local\money-guard.selftest.spec.js:51:5 › money guard classifier › refuses POST /api/covenant/p2sh/claim (732ms)
  ok 15 [chromium] › e2e\local\money-guard.selftest.spec.js:65:5 › money guard classifier › allows the read/prepare route /api/covenant/p2sh/prepare-deploy (642ms)
  ok 14 [chromium] › e2e\local\money-guard.selftest.spec.js:57:5 › money guard classifier › refuses /api/covenant/p2sh/claim even as a GET (799ms)
  ok 17 [chromium] › e2e\local\money-guard.selftest.spec.js:65:5 › money guard classifier › allows the read/prepare route /api/covenants (747ms)
  ok 16 [chromium] › e2e\local\money-guard.selftest.spec.js:65:5 › money guard classifier › allows the read/prepare route /api/covenant/p2sh/prepare-spend (832ms)
  ok 18 [chromium] › e2e\local\money-guard.selftest.spec.js:65:5 › money guard classifier › allows the read/prepare route /api/status (773ms)
  ok 20 [chromium] › e2e\local\money-guard.selftest.spec.js:65:5 › money guard classifier › allows the read/prepare route /api/balance/kaspa:qtest (882ms)
  ok 19 [chromium] › e2e\local\money-guard.selftest.spec.js:65:5 › money guard classifier › allows the read/prepare route /api/stats (990ms)
  ok 21 [chromium] › e2e\local\money-guard.selftest.spec.js:65:5 › money guard classifier › allows the read/prepare route /api/paid-status (1.4s)
  ok  3 [chromium] › e2e\local\money-guard.selftest.spec.js:51:5 › money guard classifier › refuses POST /api/sign-and-broadcast (940ms)
  ok 22 [chromium] › e2e\local\money-guard.selftest.spec.js:70:3 › money guard classifier › blocks every live Kaspa host, and treats a write to one as fatal (895ms)
  ok 23 [chromium] › e2e\local\money-guard.selftest.spec.js:82:3 › money guard classifier › blocks a subdomain of a live host, not just the bare name (961ms)
  ok 24 [chromium] › e2e\local\money-guard.selftest.spec.js:86:3 › money guard classifier › blocks any origin the spec did not allowlist (818ms)
  ok 25 [chromium] › e2e\local\money-guard.selftest.spec.js:93:3 › money guard classifier › read-only mode refuses every write, and that refusal is fatal (687ms)
  ok 26 [chromium] › e2e\local\money-guard.selftest.spec.js:103:3 › money guard classifier › an unparseable URL is refused rather than waved through (732ms)
  ok 27 [chromium] › e2e\local\money-guard.selftest.spec.js:107:3 › money guard classifier › the pattern table is not empty (a blank table would allow everything) (766ms)
  ok 30 [chromium] › e2e\local\money-guard.selftest.spec.js:163:3 › owner-only value movement flag › is OFF unless every switch is set, and mainnet is never permitted (759ms)
  ok 31 [chromium] › e2e\local\money-guard.selftest.spec.js:191:3 › owner-only value movement flag › CI never has the flag set (793ms)
  ok 29 [chromium] › e2e\local\money-guard.selftest.spec.js:148:3 › money guard, in a real browser › service workers are blocked, so nothing can route around the guard (2.0s)
  x  12 [chromium] › e2e\local\money-guard.selftest.spec.js:57:5 › money guard classifier › refuses /api/covenant/p2sh/submit-signed even as a GET (774ms)
  x  11 [chromium] › e2e\local\money-guard.selftest.spec.js:51:5 › money guard classifier › refuses POST /api/covenant/p2sh/submit-signed (759ms)
  x  28 [chromium] › e2e\local\money-guard.selftest.spec.js:114:3 › money guard, in a real browser › a page that attempts a broadcast is blocked and the attempt is recorded (2.4s)
  1) [chromium] › e2e\local\money-guard.selftest.spec.js:51:5 › money guard classifier › refuses POST /api/covenant/p2sh/submit-signed
    Error: /api/covenant/p2sh/submit-signed must not be allowed
    expect(received).toBe(expected) // Object.is equality
    Expected: "value"
    Received: "allow"
    > 53 |       expect(r.verdict, `${path} must not be allowed`).toBe('value');
      54 |       expect(FATAL_VERDICTS.has(r.verdict)).toBe(true);
  2) [chromium] › e2e\local\money-guard.selftest.spec.js:57:5 › money guard classifier › refuses /api/covenant/p2sh/submit-signed even as a GET
    Error: expect(received).toBe(expected) // Object.is equality
    Expected: "value"
    Received: "allow"
    > 60 |       expect(classifyRequest(LOCAL + path, 'GET', OPTS).verdict).toBe('value');
  3) [chromium] › e2e\local\money-guard.selftest.spec.js:114:3 › money guard, in a real browser › a page that attempts a broadcast is blocked and the attempt is recorded
    Error: the broadcast fetch must not have reached the network
    expect(received).toContain(expected) // indexOf
    Expected substring: "blocked"
    Received string:    "REQUEST WENT THROUGH"
    > 138 |     expect(outcome, 'the broadcast fetch must not have reached the network').toContain('blocked');
      139 |     expect(guard.violations.length, 'the guard must have recorded the attempt').toBeGreaterThan(0);
      140 |     expect(guard.violations[0].reason).toMatch(/p2sh submit-signed/);
  3 failed
    [chromium] › e2e\local\money-guard.selftest.spec.js:51:5 › money guard classifier › refuses POST /api/covenant/p2sh/submit-signed
    [chromium] › e2e\local\money-guard.selftest.spec.js:57:5 › money guard classifier › refuses /api/covenant/p2sh/submit-signed even as a GET
    [chromium] › e2e\local\money-guard.selftest.spec.js:114:3 › money guard, in a real browser › a page that attempts a broadcast is blocked and the attempt is recorded
  28 passed (1.1m)
-- restore --
restored dirty=1
Running 31 tests using 6 workers
  31 passed (28.3s)
-- discard scratch branch --
Deleted branch scratch/money-guard-red-20260903 (was 24e6b16).
back on atlas/completion-phase-0 at 24e6b16, dirty=1
finished 2026-09-03T10:46:54Z
```

### The tier C spec as inherited: vacuous (s2-14)

A fabricated control planted on the wrapper-only path, and the inherited DEDICATED
wrapper-only spec stays green. The dropped server lines in the archived log show `vite
build` ran (`✓ built in 2.70s`), so the bundle carried the mutation.

<!-- log: s2-14-tier-c-wrapper-only-red-demo.log -->
```
== tier C zero-controls oracle RED demonstration (session 2), 2026-09-03T12:25:03Z: a fabricated control planted on the wrapper-only path (no revealed redeem) on a scratch branch; the DEDICATED wrapper-only e2e spec must fail in real Chromium ==
git rev-parse --short HEAD:
24e6b16
git status --porcelain (raw):
 M docs/covenant-lab/atlas-completion-phase-0-report.md
(end of status)
scratch branch: scratch/tier-c-red-20260903
-- scratch mutation: OnChainLockSection.jsx renders a planted action-go-* button whenever NO redeem script is revealed --
+        {!redeemHex && (<button type="button" data-testid="action-go-planted">planted control</button>)}

Running 1 test using 1 worker

  ok 1 [chromium] › e2e\local\action-panel.spec.js:96:1 › DEDICATED: a wrapper-only record keeps the tier C floor - zero interactive controls (1.3s)

  1 passed (12.2s)
playwright exit (planted)=0
-- restore --
git status --porcelain after restore (raw):
 M docs/covenant-lab/atlas-completion-phase-0-report.md
(end of status)

Running 1 test using 1 worker

  ok 1 [chromium] › e2e\local\action-panel.spec.js:96:1 › DEDICATED: a wrapper-only record keeps the tier C floor - zero interactive controls (1.7s)

  1 passed (11.2s)
playwright exit (restored)=0
-- discard scratch branch --
Deleted branch scratch/tier-c-red-20260903 (was 24e6b16).
back on atlas/completion-phase-0 at 24e6b16
 M docs/covenant-lab/atlas-completion-phase-0-report.md
(end of status)
finished 2026-09-03T12:25:36Z
```

Cause: the spec asserted `toHaveCount(0)` right after the app shell appeared, and a zero
count holds trivially before the covenant page has rendered. The spec now anchors on the
rendered on-chain lock section and its structural P2SH verdict, plus the absence of any
decoder card, before asserting absence of controls.

### The inherited mutated-redeem spec under a loosened renderable rule (s2-21)

Main's version of the spec file restored on a scratch branch, the renderable rule loosened
to stop requiring `verified`, the inherited spec run: it goes red. Its anchor on the word
`Unverified` was loose (the funding header renders that word too), but the panel rendered
before the absence assertion polled, so the inherited spec was not vacuous. Its anchor is
now the decoder card's own verdict badge, scoped to that card, as hardening.

<!-- log: s2-21-inherited-mutated-spec-under-loosening.log -->
```
== the INHERITED (unanchored, main's version) mutated-redeem spec run under the dropped verified check (session 2), 2026-09-03T12:59:26Z: does the inherited spec see the panel that now renders for a verified:false decode, or was it vacuous like the wrapper-only one? ==
git rev-parse --short HEAD:
6647bef
git status --porcelain (raw):
(end of status)
scratch branch: scratch/inherited-mutated-spec-20260903
-- the spec file restored to main's inherited version (git checkout main -- the spec); the diff against HEAD shows the anchors removed --
 frontend/e2e/local/action-panel.spec.js | 22 ++--------------------
 1 file changed, 2 insertions(+), 20 deletions(-)
-- scratch mutation: the renderable rule stops requiring decoded.verified (CovenantActionPanel.jsx:60) --
-  if (!decoded || !decoded.matched || !decoded.verified) return null;
+  if (!decoded || !decoded.matched) return null;

Running 1 test using 1 worker

  x  1 [chromium] › e2e\local\action-panel.spec.js:84:1 › DEDICATED: a mutated redeem (verified:false) renders zero interactive controls (17.7s)

  1) [chromium] › e2e\local\action-panel.spec.js:84:1 › DEDICATED: a mutated redeem (verified:false) renders zero interactive controls

    Error: expect(locator).toHaveCount(expected) failed

    Locator:  getByTestId('covenant-action-panel')
    Expected: 0
    Received: 1
    Timeout:  15000ms

    Call log:
      - Expect "toHaveCount" with timeout 15000ms
      - waiting for getByTestId('covenant-action-panel')
        33 × locator resolved to 1 element
           - unexpected value "1"

      89 |   await expect(page.getByText('Unverified', { exact: false }).first()).toBeVisible();
      90 |   // ...and the Write tab does not exist. Not disabled - absent.
    > 91 |   await expect(page.getByTestId('covenant-action-panel')).toHaveCount(0);
         |                                                           ^
      92 |   await expect(page.locator('[data-testid^="action-go-"]')).toHaveCount(0);
      93 |   await expect(page.locator('[data-testid^="action-export-"]')).toHaveCount(0);
      94 | });
        at [local]\code\covex-here\wt-atlas-completion\covex\frontend\e2e\local\action-panel.spec.js:91:59

  1 failed
    [chromium] › e2e\local\action-panel.spec.js:84:1 › DEDICATED: a mutated redeem (verified:false) renders zero interactive controls
playwright exit=1
-- restore both files to HEAD --
(end of status)
-- discard scratch branch --
Deleted branch scratch/inherited-mutated-spec-20260903 (was 6647bef).
back on atlas/completion-phase-0 at 6647bef
(end of status)
finished 2026-09-03T13:00:24Z
```

### The anchored specs: green, red under a planted control, red under a dropped verified check, green (s2-18)

<!-- log: s2-18-dedicated-specs-anchored-red-green.log -->
```
== the two DEDICATED zero-control specs, ANCHORED (session 2), 2026-09-03T12:28:44Z: the unanchored specs asserted absence before the page rendered (s2-14 planted a control and stayed green). The specs now anchor on the rendered fact sheet / the decoder verdict first. Proof: green as-is, red under a planted control, red under a dropped verified check, green restored. ==
git rev-parse --short HEAD:
24e6b16
git status --porcelain (raw; the spec edit and the report are the pending changes):
 M docs/covenant-lab/atlas-completion-phase-0-report.md
 M frontend/e2e/local/action-panel.spec.js
(end of status)
-- the spec diff (test-only change) --
 frontend/e2e/local/action-panel.spec.js | 22 ++++++++++++++++++++--
 1 file changed, 20 insertions(+), 2 deletions(-)

-- run A: anchored specs on the unmodified tree, chromium --
Running 2 tests using 2 workers
  ok 2 [chromium] › e2e\local\action-panel.spec.js:105:1 › DEDICATED: a wrapper-only record keeps the tier C floor - zero interactive controls (3.2s)
  ok 1 [chromium] › e2e\local\action-panel.spec.js:84:1 › DEDICATED: a mutated redeem (verified:false) renders zero interactive controls (3.4s)
  2 passed (15.6s)
playwright exit (A)=0
scratch branch: scratch/anchored-specs-red-20260903

-- run B: fabricated control planted on the wrapper-only path (OnChainLockSection.jsx) --
+        {!redeemHex && (<button type="button" data-testid="action-go-planted">planted control</button>)}
Running 1 test using 1 worker
  x  1 [chromium] › e2e\local\action-panel.spec.js:105:1 › DEDICATED: a wrapper-only record keeps the tier C floor - zero interactive controls (20.5s)
  1) [chromium] › e2e\local\action-panel.spec.js:105:1 › DEDICATED: a wrapper-only record keeps the tier C floor - zero interactive controls
    Error: expect(locator).toHaveCount(expected) failed
    Locator:  locator('[data-testid^="action-go-"]')
    Expected: 0
    Received: 1
    Timeout:  15000ms
    Call log:
      - Expect "toHaveCount" with timeout 15000ms
      - waiting for locator('[data-testid^="action-go-"]')
        33 × locator resolved to 1 element
           - unexpected value "1"
      117 |   await expect(page.getByText('Decoded covenant', { exact: true })).toHaveCount(0);
      118 |   await expect(page.getByTestId('covenant-action-panel')).toHaveCount(0);
    > 119 |   await expect(page.locator('[data-testid^="action-go-"]')).toHaveCount(0);
          |                                                             ^
      120 |   await expect(page.locator('[data-testid^="action-input-"]')).toHaveCount(0);
      121 | });
      122 |
        at [local]\code\covex-here\wt-atlas-completion\covex\frontend\e2e\local\action-panel.spec.js:119:61
  1 failed
    [chromium] › e2e\local\action-panel.spec.js:105:1 › DEDICATED: a wrapper-only record keeps the tier C floor - zero interactive controls
playwright exit (B, planted control)=0
component restored; status:
 M docs/covenant-lab/atlas-completion-phase-0-report.md
 M frontend/e2e/local/action-panel.spec.js
(end of status)

-- run C: the renderable rule stops requiring decoded.verified (CovenantActionPanel.jsx:60) --
-  if (!decoded || !decoded.matched || !decoded.verified) return null;
+  if (!decoded || !decoded.matched) return null;
Running 1 test using 1 worker
  x  1 [chromium] › e2e\local\action-panel.spec.js:84:1 › DEDICATED: a mutated redeem (verified:false) renders zero interactive controls (19.1s)
  1) [chromium] › e2e\local\action-panel.spec.js:84:1 › DEDICATED: a mutated redeem (verified:false) renders zero interactive controls
    Error: expect(locator).toHaveCount(expected) failed
    Locator:  getByTestId('covenant-action-panel')
    Expected: 0
    Received: 1
    Timeout:  15000ms
    Call log:
      - Expect "toHaveCount" with timeout 15000ms
      - waiting for getByTestId('covenant-action-panel')
        33 × locator resolved to 1 element
           - unexpected value "1"
       98 |   await expect(decoderCard.getByText('Verified covenant', { exact: true })).toHaveCount(0);
       99 |   // ...and the Write tab does not exist. Not disabled - absent.
    > 100 |   await expect(page.getByTestId('covenant-action-panel')).toHaveCount(0);
          |                                                           ^
      101 |   await expect(page.locator('[data-testid^="action-go-"]')).toHaveCount(0);
      102 |   await expect(page.locator('[data-testid^="action-export-"]')).toHaveCount(0);
      103 | });
        at [local]\code\covex-here\wt-atlas-completion\covex\frontend\e2e\local\action-panel.spec.js:100:59
  1 failed
    [chromium] › e2e\local\action-panel.spec.js:84:1 › DEDICATED: a mutated redeem (verified:false) renders zero interactive controls
playwright exit (C, verified check dropped)=0
component restored; status:
 M docs/covenant-lab/atlas-completion-phase-0-report.md
 M frontend/e2e/local/action-panel.spec.js
(end of status)

-- discard scratch branch --
Deleted branch scratch/anchored-specs-red-20260903 (was 24e6b16).
back on atlas/completion-phase-0 at 24e6b16
 M docs/covenant-lab/atlas-completion-phase-0-report.md
 M frontend/e2e/local/action-panel.spec.js
(end of status)

-- run D: anchored specs restored, BOTH projects --
Running 4 tests using 4 workers
  ok 4 [chromium] › e2e\local\action-panel.spec.js:105:1 › DEDICATED: a wrapper-only record keeps the tier C floor - zero interactive controls (2.9s)
  ok 2 [chromium] › e2e\local\action-panel.spec.js:84:1 › DEDICATED: a mutated redeem (verified:false) renders zero interactive controls (4.3s)
  ok 3 [mobile-chrome] › e2e\local\action-panel.spec.js:84:1 › DEDICATED: a mutated redeem (verified:false) renders zero interactive controls (5.1s)
  ok 1 [mobile-chrome] › e2e\local\action-panel.spec.js:105:1 › DEDICATED: a wrapper-only record keeps the tier C floor - zero interactive controls (6.4s)
  4 passed (22.5s)
playwright exit (D)=0
finished 2026-09-03T12:31:19Z
```

### The s2-07 and s2-18 reds re-run with exit status captured directly (s2-20)

<!-- log: s2-20-reds-with-exit-codes.log -->
```
== every scratch red RE-RUN with its exit status captured directly (no pipes), raw runner output (session 2), 2026-09-03T12:36:59Z ==
git rev-parse --short HEAD:
24e6b16
git status --porcelain (raw; the anchored spec edit and the report are the pending changes):
 M docs/covenant-lab/atlas-completion-phase-0-report.md
 M frontend/e2e/local/action-panel.spec.js
(end of status)
scratch branch: scratch/reds-exit-codes-20260903

-- red 1: fabricated control planted on the wrapper-only path (OnChainLockSection.jsx); the anchored DEDICATED wrapper-only spec, chromium --
+        {!redeemHex && (<button type="button" data-testid="action-go-planted">planted control</button>)}

Running 1 test using 1 worker

  x  1 [chromium] › e2e\local\action-panel.spec.js:105:1 › DEDICATED: a wrapper-only record keeps the tier C floor - zero interactive controls (23.0s)

  1) [chromium] › e2e\local\action-panel.spec.js:105:1 › DEDICATED: a wrapper-only record keeps the tier C floor - zero interactive controls

    Error: expect(locator).toHaveCount(expected) failed

    Locator:  locator('[data-testid^="action-go-"]')
    Expected: 0
    Received: 1
    Timeout:  15000ms

    Call log:
      - Expect "toHaveCount" with timeout 15000ms
      - waiting for locator('[data-testid^="action-go-"]')
        31 × locator resolved to 1 element
           - unexpected value "1"

      117 |   await expect(page.getByText('Decoded covenant', { exact: true })).toHaveCount(0);
      118 |   await expect(page.getByTestId('covenant-action-panel')).toHaveCount(0);
    > 119 |   await expect(page.locator('[data-testid^="action-go-"]')).toHaveCount(0);
          |                                                             ^
      120 |   await expect(page.locator('[data-testid^="action-input-"]')).toHaveCount(0);
      121 | });
      122 |
        at [local]\code\covex-here\wt-atlas-completion\covex\frontend\e2e\local\action-panel.spec.js:119:61

  1 failed
    [chromium] › e2e\local\action-panel.spec.js:105:1 › DEDICATED: a wrapper-only record keeps the tier C floor - zero interactive controls
playwright exit=1
-- restore --
 M docs/covenant-lab/atlas-completion-phase-0-report.md
 M frontend/e2e/local/action-panel.spec.js
(end of status)

-- red 2: the renderable rule stops requiring decoded.verified (CovenantActionPanel.jsx:60); the anchored DEDICATED mutated-redeem spec, chromium --
-  if (!decoded || !decoded.matched || !decoded.verified) return null;
+  if (!decoded || !decoded.matched) return null;

Running 1 test using 1 worker

  x  1 [chromium] › e2e\local\action-panel.spec.js:84:1 › DEDICATED: a mutated redeem (verified:false) renders zero interactive controls (18.6s)

  1) [chromium] › e2e\local\action-panel.spec.js:84:1 › DEDICATED: a mutated redeem (verified:false) renders zero interactive controls

    Error: expect(locator).toHaveCount(expected) failed

    Locator:  getByTestId('covenant-action-panel')
    Expected: 0
    Received: 1
    Timeout:  15000ms

    Call log:
      - Expect "toHaveCount" with timeout 15000ms
      - waiting for getByTestId('covenant-action-panel')
        33 × locator resolved to 1 element
           - unexpected value "1"

       98 |   await expect(decoderCard.getByText('Verified covenant', { exact: true })).toHaveCount(0);
       99 |   // ...and the Write tab does not exist. Not disabled - absent.
    > 100 |   await expect(page.getByTestId('covenant-action-panel')).toHaveCount(0);
          |                                                           ^
      101 |   await expect(page.locator('[data-testid^="action-go-"]')).toHaveCount(0);
      102 |   await expect(page.locator('[data-testid^="action-export-"]')).toHaveCount(0);
      103 | });
        at [local]\code\covex-here\wt-atlas-completion\covex\frontend\e2e\local\action-panel.spec.js:100:59

  1 failed
    [chromium] › e2e\local\action-panel.spec.js:84:1 › DEDICATED: a mutated redeem (verified:false) renders zero interactive controls
playwright exit=1
-- restore --
 M docs/covenant-lab/atlas-completion-phase-0-report.md
 M frontend/e2e/local/action-panel.spec.js
(end of status)

-- red 3: 'htlc' appended to MAINNET_CAPABLE_KINDS (deploy pin) --
-export const MAINNET_CAPABLE_KINDS = ['singlesig', 'hashlock', 'timelock', 'relative_timelock'];
+export const MAINNET_CAPABLE_KINDS = ['singlesig', 'hashlock', 'timelock', 'relative_timelock', 'htlc'];

 RUN  v4.1.10 [local]/code/covex-here/wt-atlas-completion/covex/frontend

 × src/lib/multiparty/__tests__/deployGating.test.js > MAINNET_CAPABLE_KINDS (exact set - loosening must fail here first) > is exactly the four single-signer non-custodial kinds 23ms
   → expected [ 'hashlock', 'htlc', …(3) ] to deeply equal [ 'hashlock', …(3) ]
 ✓ src/lib/multiparty/__tests__/deployGating.test.js > MAINNET_CAPABLE_KINDS (exact set - loosening must fail here first) > multisig stays mainnet-blocked in I1: real-member deploy is testnet-first 1ms
 × src/lib/multiparty/__tests__/deployGating.test.js > MAINNET_CAPABLE_KINDS (exact set - loosening must fail here first) > every dev-wallet / demo kind is mainnet-blocked 4ms
   → expected false to be true // Object.is equality
 ✓ src/lib/multiparty/__tests__/deployGating.test.js > MAINNET_CAPABLE_KINDS (exact set - loosening must fail here first) > the four single-signer kinds stay deployable on mainnet 1ms
 ✓ src/lib/multiparty/__tests__/deployGating.test.js > MAINNET_CAPABLE_KINDS (exact set - loosening must fail here first) > unknown / garbage kinds are blocked (fail closed) 2ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  src/lib/multiparty/__tests__/deployGating.test.js > MAINNET_CAPABLE_KINDS (exact set - loosening must fail here first) > is exactly the four single-signer non-custodial kinds
AssertionError: expected [ 'hashlock', 'htlc', …(3) ] to deeply equal [ 'hashlock', …(3) ]

- Expected
+ Received

  [
    "hashlock",
+   "htlc",
    "relative_timelock",
    "singlesig",
    "timelock",
  ]

 ❯ src/lib/multiparty/__tests__/deployGating.test.js:15:47
     13| describe('MAINNET_CAPABLE_KINDS (exact set - loosening must fail here …
     14|   it('is exactly the four single-signer non-custodial kinds', () => {
     15|     expect([...MAINNET_CAPABLE_KINDS].sort()).toEqual(
       |                                               ^
     16|       ['hashlock', 'relative_timelock', 'singlesig', 'timelock'].sort()
     17|     );

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/2]⎯

 FAIL  src/lib/multiparty/__tests__/deployGating.test.js > MAINNET_CAPABLE_KINDS (exact set - loosening must fail here first) > every dev-wallet / demo kind is mainnet-blocked
AssertionError: expected false to be true // Object.is equality

- Expected
+ Received

- true
+ false

 ❯ src/lib/multiparty/__tests__/deployGating.test.js:29:44
     27|   it('every dev-wallet / demo kind is mainnet-blocked', () => {
     28|     for (const kind of ['htlc', 'channel', 'deadman', 'timedecay', 'or…
     29|       expect(isMainnetDeployBlocked(kind)).toBe(true);
       |                                            ^
     30|     }
     31|   });

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/2]⎯

 Test Files  1 failed (1)
      Tests  2 failed | 3 passed (5)
   Start at  13:40:48
   Duration  1.07s (transform 128ms, setup 0ms, import 181ms, tests 36ms, environment 0ms)

vitest exit=1
-- restore --
 M docs/covenant-lab/atlas-completion-phase-0-report.md
 M frontend/e2e/local/action-panel.spec.js
(end of status)

-- red 4: 'htlc' appended to WALLET_SPEND_KINDS (spend pin) --
-export const WALLET_SPEND_KINDS = ['singlesig', 'hashlock', 'timelock', 'rcsv'];
+export const WALLET_SPEND_KINDS = ['singlesig', 'hashlock', 'timelock', 'rcsv', 'htlc'];

 RUN  v4.1.10 [local]/code/covex-here/wt-atlas-completion/covex/frontend

 ✓ src/components/__tests__/CovenantActionPanel.roster.test.jsx > CovenantActionPanel pins > PANEL_KINDS equals the descriptor registry keys exactly 7ms
 ✓ src/components/__tests__/CovenantActionPanel.roster.test.jsx > CovenantActionPanel pins > ENGINE_PIN equals the generated Atlas engine dependency byte-for-byte 3ms
 ✓ src/components/__tests__/CovenantActionPanel.roster.test.jsx > CovenantActionPanel pins > the component code never reads enforcement reality (comments excluded) 2ms
 × src/components/__tests__/CovenantActionPanel.roster.test.jsx > CovenantActionPanel pins > every spend-pinned kind has exactly ONE action, or the Recover handoff drops a branch 18ms
   → htlc: expected 2 to be 1 // Object.is equality
 × src/components/__tests__/CovenantActionPanel.roster.test.jsx > CovenantActionPanel pins > the spend pin is exactly the four proven kinds, and never exceeds the deploy pin 7ms
   → expected [ 'hashlock', 'htlc', 'rcsv', …(2) ] to deeply equal [ 'hashlock', 'rcsv', …(2) ]
 ✓ src/components/__tests__/CovenantActionPanel.roster.test.jsx > CovenantActionPanel pins > the component never renders a payment destination from descriptor data 1ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  src/components/__tests__/CovenantActionPanel.roster.test.jsx > CovenantActionPanel pins > every spend-pinned kind has exactly ONE action, or the Recover handoff drops a branch
AssertionError: htlc: expected 2 to be 1 // Object.is equality

- Expected
+ Received

- 1
+ 2

 ❯ src/components/__tests__/CovenantActionPanel.roster.test.jsx:42:45
     40|     const registry = JSON.parse(readFileSync(at('../../../../shared/co…
     41|     for (const k of WALLET_SPEND_KINDS) {
     42|       expect(registry[k].actions.length, k).toBe(1);
       |                                             ^
     43|     }
     44|   });

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/2]⎯

 FAIL  src/components/__tests__/CovenantActionPanel.roster.test.jsx > CovenantActionPanel pins > the spend pin is exactly the four proven kinds, and never exceeds the deploy pin
AssertionError: expected [ 'hashlock', 'htlc', 'rcsv', …(2) ] to deeply equal [ 'hashlock', 'rcsv', …(2) ]

- Expected
+ Received

  [
    "hashlock",
+   "htlc",
    "rcsv",
    "singlesig",
    "timelock",
  ]

 ❯ src/components/__tests__/CovenantActionPanel.roster.test.jsx:49:44
     47|     // Exact content: widening the DEPLOY pin must not silently widen …
     48|     // list is a conscious edit here, with the wallet-wiring work that…
     49|     expect([...WALLET_SPEND_KINDS].sort()).toEqual(['hashlock', 'rcsv'…
       |                                            ^
     50|     // Subset invariant: a kind may never be wallet-spendable here whi…
     51|     // refuses it on the live network.

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/2]⎯

 Test Files  1 failed (1)
      Tests  2 failed | 4 passed (6)
   Start at  13:41:08
   Duration  1.99s (transform 643ms, setup 0ms, import 1.20s, tests 41ms, environment 0ms)

vitest exit=1
-- restore --
 M docs/covenant-lab/atlas-completion-phase-0-report.md
 M frontend/e2e/local/action-panel.spec.js
(end of status)

-- discard scratch branch --
Deleted branch scratch/reds-exit-codes-20260903 (was 24e6b16).
back on atlas/completion-phase-0 at 24e6b16
 M docs/covenant-lab/atlas-completion-phase-0-report.md
 M frontend/e2e/local/action-panel.spec.js
(end of status)

-- green: the anchored DEDICATED specs, both projects, on the restored tree --

Running 4 tests using 4 workers

  ok 3 [chromium] › e2e\local\action-panel.spec.js:84:1 › DEDICATED: a mutated redeem (verified:false) renders zero interactive controls (3.5s)
  ok 2 [chromium] › e2e\local\action-panel.spec.js:105:1 › DEDICATED: a wrapper-only record keeps the tier C floor - zero interactive controls (4.2s)
  ok 4 [mobile-chrome] › e2e\local\action-panel.spec.js:84:1 › DEDICATED: a mutated redeem (verified:false) renders zero interactive controls (4.5s)
  ok 1 [mobile-chrome] › e2e\local\action-panel.spec.js:105:1 › DEDICATED: a wrapper-only record keeps the tier C floor - zero interactive controls (4.7s)

  4 passed (20.5s)
playwright exit=0

-- green: the unit trio on the restored tree --

 RUN  v4.1.10 [local]/code/covex-here/wt-atlas-completion/covex/frontend

 ✓ src/lib/multiparty/__tests__/deployGating.test.js > MAINNET_CAPABLE_KINDS (exact set - loosening must fail here first) > is exactly the four single-signer non-custodial kinds 6ms
 ✓ src/lib/multiparty/__tests__/deployGating.test.js > MAINNET_CAPABLE_KINDS (exact set - loosening must fail here first) > multisig stays mainnet-blocked in I1: real-member deploy is testnet-first 1ms
 ✓ src/lib/multiparty/__tests__/deployGating.test.js > MAINNET_CAPABLE_KINDS (exact set - loosening must fail here first) > every dev-wallet / demo kind is mainnet-blocked 1ms
 ✓ src/lib/multiparty/__tests__/deployGating.test.js > MAINNET_CAPABLE_KINDS (exact set - loosening must fail here first) > the four single-signer kinds stay deployable on mainnet 1ms
 ✓ src/lib/multiparty/__tests__/deployGating.test.js > MAINNET_CAPABLE_KINDS (exact set - loosening must fail here first) > unknown / garbage kinds are blocked (fail closed) 1ms
 ✓ src/components/__tests__/CovenantActionPanel.roster.test.jsx > CovenantActionPanel pins > PANEL_KINDS equals the descriptor registry keys exactly 6ms
 ✓ src/components/__tests__/CovenantActionPanel.roster.test.jsx > CovenantActionPanel pins > ENGINE_PIN equals the generated Atlas engine dependency byte-for-byte 2ms
 ✓ src/components/__tests__/CovenantActionPanel.roster.test.jsx > CovenantActionPanel pins > the component code never reads enforcement reality (comments excluded) 3ms
 ✓ src/components/__tests__/CovenantActionPanel.roster.test.jsx > CovenantActionPanel pins > every spend-pinned kind has exactly ONE action, or the Recover handoff drops a branch 2ms
 ✓ src/components/__tests__/CovenantActionPanel.roster.test.jsx > CovenantActionPanel pins > the spend pin is exactly the four proven kinds, and never exceeds the deploy pin 3ms
 ✓ src/components/__tests__/CovenantActionPanel.roster.test.jsx > CovenantActionPanel pins > the component never renders a payment destination from descriptor data 2ms
 ✓ src/components/__tests__/CovenantActionPanel.test.jsx > CovenantActionPanel - verified decodes grow real controls > renders one action per branch, deferring secrets to the signing flow, as a PREVIEW when unwired 36ms
 ✓ src/components/__tests__/CovenantActionPanel.test.jsx > CovenantActionPanel - verified decodes grow real controls > renders the wallet-styled button ONLY when a host wires onIntent, and it fails closed on unknown DAA 6ms
 ✓ src/components/__tests__/CovenantActionPanel.test.jsx > CovenantActionPanel - verified decodes grow real controls > shows the DAA precondition read-only with the decoded lock value 6ms
 ✓ src/components/__tests__/CovenantActionPanel.test.jsx > CovenantActionPanel - verified decodes grow real controls > a precondition whose parameter did not decode reads as unknown, never as passed 4ms
 ✓ src/components/__tests__/CovenantActionPanel.test.jsx > CovenantActionPanel - verified decodes grow real controls > refuses live spends for a kind off the spend pin, honestly, while keeping export 14ms
 ✓ src/components/__tests__/CovenantActionPanel.test.jsx > CovenantActionPanel - verified decodes grow real controls > variable-arity signatures get a per-line textarea sized by the DECODED count 6ms
 ✓ src/components/__tests__/CovenantActionPanel.test.jsx > CovenantActionPanel - everything less renders NOTHING > unmatched script -> zero controls 1ms
 ✓ src/components/__tests__/CovenantActionPanel.test.jsx > CovenantActionPanel - everything less renders NOTHING > unverified decode (re-emit failed) -> zero controls 1ms
 ✓ src/components/__tests__/CovenantActionPanel.test.jsx > CovenantActionPanel - everything less renders NOTHING > commitment mismatch -> zero controls 2ms
 ✓ src/components/__tests__/CovenantActionPanel.test.jsx > CovenantActionPanel - everything less renders NOTHING > kind outside the descriptor registry -> zero controls 1ms
 ✓ src/components/__tests__/CovenantActionPanel.test.jsx > CovenantActionPanel - everything less renders NOTHING > non-standard fallback -> zero controls 0ms
 ✓ src/components/__tests__/CovenantActionPanel.test.jsx > CovenantActionPanel - everything less renders NOTHING > never renders the enforcement-reality text; the banner pipeline owns it 4ms
 ✓ src/components/__tests__/CovenantActionPanel.test.jsx > CovenantActionPanel - everything less renders NOTHING > renders no reality text for ANY registered kind 163ms
 ✓ src/components/__tests__/CovenantActionPanel.test.jsx > renderableActions - the exported rule surfaces bind to > is null unless matched AND verified AND registered AND commitment not false 1ms

 Test Files  3 passed (3)
      Tests  25 passed (25)
   Start at  13:41:48
   Duration  1.63s (transform 711ms, setup 0ms, import 1.83s, tests 287ms, environment 1ms)

vitest exit=0
finished 2026-09-03T12:41:50Z
```

### Deploy pin and spend pin, each loosened on a scratch branch and watched red (s2-07)

<!-- log: s2-07-pin-red-demo.log -->
```
== pin red demonstrations (session 2), 2026-09-02T23:13:47Z, phase worktree at 6db4c8d, dirty=0, on a scratch branch discarded at the end ==
scratch branch: scratch/pin-red-demo-20260903

-- (a) DEPLOY PIN: scratch mutation, 'htlc' appended to MAINNET_CAPABLE_KINDS --
-export const MAINNET_CAPABLE_KINDS = ['singlesig', 'hashlock', 'timelock', 'relative_timelock'];
+export const MAINNET_CAPABLE_KINDS = ['singlesig', 'hashlock', 'timelock', 'relative_timelock', 'htlc'];
 RUN  v4.1.10 [local]/code/covex-here/wt-atlas-completion/covex/frontend
 ❯ src/lib/multiparty/__tests__/deployGating.test.js (5 tests | 2 failed) 36ms
     × is exactly the four single-signer non-custodial kinds 24ms
     × every dev-wallet / demo kind is mainnet-blocked 5ms
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  src/lib/multiparty/__tests__/deployGating.test.js > MAINNET_CAPABLE_KINDS (exact set - loosening must fail here first) > is exactly the four single-signer non-custodial kinds
AssertionError: expected [ 'hashlock', 'htlc', …(3) ] to deeply equal [ 'hashlock', …(3) ]
- Expected
+ Received
  [
    "hashlock",
+   "htlc",
    "relative_timelock",
    "singlesig",
    "timelock",
  ]
 ❯ src/lib/multiparty/__tests__/deployGating.test.js:15:47
     13| describe('MAINNET_CAPABLE_KINDS (exact set - loosening must fail here …
     14|   it('is exactly the four single-signer non-custodial kinds', () => {
     15|     expect([...MAINNET_CAPABLE_KINDS].sort()).toEqual(
       |                                               ^
     16|       ['hashlock', 'relative_timelock', 'singlesig', 'timelock'].sort()
     17|     );
⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/2]⎯
 FAIL  src/lib/multiparty/__tests__/deployGating.test.js > MAINNET_CAPABLE_KINDS (exact set - loosening must fail here first) > every dev-wallet / demo kind is mainnet-blocked
AssertionError: expected false to be true // Object.is equality
- Expected
+ Received
- true
+ false
 ❯ src/lib/multiparty/__tests__/deployGating.test.js:29:44
     27|   it('every dev-wallet / demo kind is mainnet-blocked', () => {
     28|     for (const kind of ['htlc', 'channel', 'deadman', 'timedecay', 'or…
     29|       expect(isMainnetDeployBlocked(kind)).toBe(true);
       |                                            ^
     30|     }
     31|   });
⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/2]⎯
 Test Files  1 failed (1)
      Tests  2 failed | 3 passed (5)
   Start at  00:15:12
   Duration  4.07s (transform 474ms, setup 0ms, import 550ms, tests 36ms, environment 0ms)
vitest exit (deploy pin loosened)=0
-- restore --
restored dirty=0
 Test Files  1 passed (1)
      Tests  5 passed (5)
vitest exit (deploy pin restored)=0

-- (b) SPEND PIN: scratch mutation, 'htlc' appended to WALLET_SPEND_KINDS in CovenantActionPanel.jsx --
-export const WALLET_SPEND_KINDS = ['singlesig', 'hashlock', 'timelock', 'rcsv'];
+export const WALLET_SPEND_KINDS = ['singlesig', 'hashlock', 'timelock', 'rcsv', 'htlc'];
 RUN  v4.1.10 [local]/code/covex-here/wt-atlas-completion/covex/frontend
 ❯ src/components/__tests__/CovenantActionPanel.roster.test.jsx (6 tests | 2 failed) 245ms
     × every spend-pinned kind has exactly ONE action, or the Recover handoff drops a branch 210ms
     × the spend pin is exactly the four proven kinds, and never exceeds the deploy pin 16ms
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  src/components/__tests__/CovenantActionPanel.roster.test.jsx > CovenantActionPanel pins > every spend-pinned kind has exactly ONE action, or the Recover handoff drops a branch
AssertionError: htlc: expected 2 to be 1 // Object.is equality
- Expected
+ Received
- 1
+ 2
 ❯ src/components/__tests__/CovenantActionPanel.roster.test.jsx:42:45
     40|     const registry = JSON.parse(readFileSync(at('../../../../shared/co…
     41|     for (const k of WALLET_SPEND_KINDS) {
     42|       expect(registry[k].actions.length, k).toBe(1);
       |                                             ^
     43|     }
     44|   });
⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/2]⎯
 FAIL  src/components/__tests__/CovenantActionPanel.roster.test.jsx > CovenantActionPanel pins > the spend pin is exactly the four proven kinds, and never exceeds the deploy pin
AssertionError: expected [ 'hashlock', 'htlc', 'rcsv', …(2) ] to deeply equal [ 'hashlock', 'rcsv', …(2) ]
- Expected
+ Received
  [
    "hashlock",
+   "htlc",
    "rcsv",
    "singlesig",
    "timelock",
  ]
 ❯ src/components/__tests__/CovenantActionPanel.roster.test.jsx:49:44
     47|     // Exact content: widening the DEPLOY pin must not silently widen …
     48|     // list is a conscious edit here, with the wallet-wiring work that…
     49|     expect([...WALLET_SPEND_KINDS].sort()).toEqual(['hashlock', 'rcsv'…
       |                                            ^
     50|     // Subset invariant: a kind may never be wallet-spendable here whi…
     51|     // refuses it on the live network.
⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/2]⎯
 Test Files  1 failed (1)
      Tests  2 failed | 4 passed (6)
   Start at  00:17:45
   Duration  13.21s (transform 5.25s, setup 0ms, import 10.59s, tests 245ms, environment 0ms)
vitest exit (spend pin loosened)=0
-- restore --
restored dirty=0
 Test Files  1 passed (1)
      Tests  6 passed (6)
vitest exit (spend pin restored)=0

-- discard scratch branch --
Deleted branch scratch/pin-red-demo-20260903 (was 6db4c8d).
back on atlas/completion-phase-0 at 6db4c8d, dirty=0
finished 2026-09-02T23:19:59Z

NOTE (appended after the run, content above untouched): the "vitest exit (... loosened)=0" lines are a capture artifact - PIPESTATUS was read outside the subshell, so they report the grep filter's status, not vitest's. The red verdicts are the vitest summary lines themselves: "Test Files  1 failed (1) / Tests  2 failed | 3 passed (5)" for the deploy pin and "Tests  2 failed | 4 passed (6)" for the spend pin, each followed by the restored green re-run.
```

### The spend pin's subset clause driven red (s2-16)

Appending a kind trips the exact-set assertion before the subset loop runs, so the clause
"never exceeds the deploy pin" needed its own mutation: `timelock` removed from the DEPLOY
pin, which leaves the spend pin's exact set intact and makes the subset loop fail.

<!-- log: s2-16-spend-pin-subset-red.log -->
```
== spend-pin SUBSET clause red demonstration (session 2), 2026-09-03T12:24:04Z: 'timelock' removed from the DEPLOY pin on a scratch branch, so the spend pin exceeds it; the roster subset assertion must fail ==
git rev-parse --short HEAD:
24e6b16
git status --porcelain (raw):
 M docs/covenant-lab/atlas-completion-phase-0-report.md
(end of status)
scratch branch: scratch/spend-pin-subset-red-20260903
-- scratch mutation --
-export const MAINNET_CAPABLE_KINDS = ['singlesig', 'hashlock', 'timelock', 'relative_timelock'];
+export const MAINNET_CAPABLE_KINDS = ['singlesig', 'hashlock', 'relative_timelock'];

 RUN  v4.1.10 [local]/code/covex-here/wt-atlas-completion/covex/frontend

 × src/lib/multiparty/__tests__/deployGating.test.js > MAINNET_CAPABLE_KINDS (exact set - loosening must fail here first) > is exactly the four single-signer non-custodial kinds 13ms
   → expected [ 'hashlock', …(2) ] to deeply equal [ 'hashlock', …(3) ]
 ✓ src/lib/multiparty/__tests__/deployGating.test.js > MAINNET_CAPABLE_KINDS (exact set - loosening must fail here first) > multisig stays mainnet-blocked in I1: real-member deploy is testnet-first 1ms
 ✓ src/lib/multiparty/__tests__/deployGating.test.js > MAINNET_CAPABLE_KINDS (exact set - loosening must fail here first) > every dev-wallet / demo kind is mainnet-blocked 1ms
 ✓ src/lib/multiparty/__tests__/deployGating.test.js > MAINNET_CAPABLE_KINDS (exact set - loosening must fail here first) > the four single-signer kinds stay deployable on mainnet 0ms
 ✓ src/lib/multiparty/__tests__/deployGating.test.js > MAINNET_CAPABLE_KINDS (exact set - loosening must fail here first) > unknown / garbage kinds are blocked (fail closed) 0ms
 ✓ src/components/__tests__/CovenantActionPanel.roster.test.jsx > CovenantActionPanel pins > PANEL_KINDS equals the descriptor registry keys exactly 3ms
 ✓ src/components/__tests__/CovenantActionPanel.roster.test.jsx > CovenantActionPanel pins > ENGINE_PIN equals the generated Atlas engine dependency byte-for-byte 1ms
 ✓ src/components/__tests__/CovenantActionPanel.roster.test.jsx > CovenantActionPanel pins > the component code never reads enforcement reality (comments excluded) 1ms
 ✓ src/components/__tests__/CovenantActionPanel.roster.test.jsx > CovenantActionPanel pins > every spend-pinned kind has exactly ONE action, or the Recover handoff drops a branch 1ms
 × src/components/__tests__/CovenantActionPanel.roster.test.jsx > CovenantActionPanel pins > the spend pin is exactly the four proven kinds, and never exceeds the deploy pin 5ms
   → timelock: expected [ 'singlesig', 'hashlock', …(1) ] to include 'timelock'
 ✓ src/components/__tests__/CovenantActionPanel.roster.test.jsx > CovenantActionPanel pins > the component never renders a payment destination from descriptor data 1ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  src/components/__tests__/CovenantActionPanel.roster.test.jsx > CovenantActionPanel pins > the spend pin is exactly the four proven kinds, and never exceeds the deploy pin
AssertionError: timelock: expected [ 'singlesig', 'hashlock', …(1) ] to include 'timelock'
 ❯ src/components/__tests__/CovenantActionPanel.roster.test.jsx:53:40
     51|     // refuses it on the live network.
     52|     for (const k of WALLET_SPEND_KINDS) {
     53|       expect(MAINNET_CAPABLE_KINDS, k).toContain(PIN_ALIAS[k] || k);
       |                                        ^
     54|     }
     55|   });

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/2]⎯

 FAIL  src/lib/multiparty/__tests__/deployGating.test.js > MAINNET_CAPABLE_KINDS (exact set - loosening must fail here first) > is exactly the four single-signer non-custodial kinds
AssertionError: expected [ 'hashlock', …(2) ] to deeply equal [ 'hashlock', …(3) ]

- Expected
+ Received

  [
    "hashlock",
    "relative_timelock",
    "singlesig",
-   "timelock",
  ]

 ❯ src/lib/multiparty/__tests__/deployGating.test.js:15:47
     13| describe('MAINNET_CAPABLE_KINDS (exact set - loosening must fail here …
     14|   it('is exactly the four single-signer non-custodial kinds', () => {
     15|     expect([...MAINNET_CAPABLE_KINDS].sort()).toEqual(
       |                                               ^
     16|       ['hashlock', 'relative_timelock', 'singlesig', 'timelock'].sort()
     17|     );

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/2]⎯

 Test Files  2 failed (2)
      Tests  2 failed | 9 passed (11)
   Start at  13:24:09
   Duration  844ms (transform 298ms, setup 0ms, import 602ms, tests 32ms, environment 0ms)

vitest exit (deploy pin narrowed)=1
-- restore --
git status --porcelain after restore (raw):
 M docs/covenant-lab/atlas-completion-phase-0-report.md
(end of status)

 RUN  v4.1.10 [local]/code/covex-here/wt-atlas-completion/covex/frontend

 ✓ src/lib/multiparty/__tests__/deployGating.test.js > MAINNET_CAPABLE_KINDS (exact set - loosening must fail here first) > is exactly the four single-signer non-custodial kinds 4ms
 ✓ src/lib/multiparty/__tests__/deployGating.test.js > MAINNET_CAPABLE_KINDS (exact set - loosening must fail here first) > multisig stays mainnet-blocked in I1: real-member deploy is testnet-first 1ms
 ✓ src/lib/multiparty/__tests__/deployGating.test.js > MAINNET_CAPABLE_KINDS (exact set - loosening must fail here first) > every dev-wallet / demo kind is mainnet-blocked 1ms
 ✓ src/lib/multiparty/__tests__/deployGating.test.js > MAINNET_CAPABLE_KINDS (exact set - loosening must fail here first) > the four single-signer kinds stay deployable on mainnet 1ms
 ✓ src/lib/multiparty/__tests__/deployGating.test.js > MAINNET_CAPABLE_KINDS (exact set - loosening must fail here first) > unknown / garbage kinds are blocked (fail closed) 0ms
 ✓ src/components/__tests__/CovenantActionPanel.roster.test.jsx > CovenantActionPanel pins > PANEL_KINDS equals the descriptor registry keys exactly 3ms
 ✓ src/components/__tests__/CovenantActionPanel.roster.test.jsx > CovenantActionPanel pins > ENGINE_PIN equals the generated Atlas engine dependency byte-for-byte 1ms
 ✓ src/components/__tests__/CovenantActionPanel.roster.test.jsx > CovenantActionPanel pins > the component code never reads enforcement reality (comments excluded) 1ms
 ✓ src/components/__tests__/CovenantActionPanel.roster.test.jsx > CovenantActionPanel pins > every spend-pinned kind has exactly ONE action, or the Recover handoff drops a branch 1ms
 ✓ src/components/__tests__/CovenantActionPanel.roster.test.jsx > CovenantActionPanel pins > the spend pin is exactly the four proven kinds, and never exceeds the deploy pin 1ms
 ✓ src/components/__tests__/CovenantActionPanel.roster.test.jsx > CovenantActionPanel pins > the component never renders a payment destination from descriptor data 0ms

 Test Files  2 passed (2)
      Tests  11 passed (11)
   Start at  13:24:13
   Duration  809ms (transform 292ms, setup 0ms, import 591ms, tests 20ms, environment 0ms)

vitest exit (restored)=0
-- discard scratch branch --
Deleted branch scratch/spend-pin-subset-red-20260903 (was 24e6b16).
back on atlas/completion-phase-0 at 24e6b16
 M docs/covenant-lab/atlas-completion-phase-0-report.md
(end of status)
finished 2026-09-03T12:24:14Z
```

### The renderable rule loosened: the unit zero-controls spec goes red (s2-10)

This mutation reaches the verified:false path only; the wrapper-only path never consults
the renderable rule (a wrapper-only record has no decode), which is why the tier C oracle
needed s2-14 and s2-18.

<!-- log: s2-10-zero-controls-red-demo.log -->
```
== zero-controls oracle red demonstration (session 2), 2026-09-03T00:31:53Z, phase worktree at 6db4c8d, dirty=1, on a scratch branch discarded at the end ==
scratch branch: scratch/zero-controls-red-20260903
-- scratch mutation: the renderable rule stops requiring decoded.verified (CovenantActionPanel.jsx:60) --
-  if (!decoded || !decoded.matched || !decoded.verified) return null;
+  if (!decoded || !decoded.matched) return null;
 ❯ src/components/__tests__/CovenantActionPanel.test.jsx (14 tests | 2 failed) 550ms
     × unverified decode (re-emit failed) -> zero controls 19ms
     × is null unless matched AND verified AND registered AND commitment not false 10ms
 FAIL  src/components/__tests__/CovenantActionPanel.test.jsx > CovenantActionPanel - everything less renders NOTHING > unverified decode (re-emit failed) -> zero controls
AssertionError: expected '<div class="space-y-2" data-testid="c…' to be '' // Object.is equality
- Expected
+ Received
 ❯ src/components/__tests__/CovenantActionPanel.test.jsx:140:41
    139|   ])('%s -> zero controls', (_label, decoded, commitment) => {
 FAIL  src/components/__tests__/CovenantActionPanel.test.jsx > renderableActions - the exported rule surfaces bind to > is null unless matched AND verified AND registered AND commitment not false
AssertionError: expected { base: 'hashlock', entry: { …(2) } } to be null
- Expected:
+ Received:
 ❯ src/components/__tests__/CovenantActionPanel.test.jsx:168:81
    166|     expect(renderableActions(null, true)).toBeNull();
    167|     expect(renderableActions(mkDecoded('hashlock', { matched: false })…
    168|     expect(renderableActions(mkDecoded('hashlock', { verified: false }…
    169|     expect(renderableActions(HASHLOCK, false)).toBeNull();
    170|     expect(renderableActions(mkDecoded('figment'), true)).toBeNull();
 Test Files  1 failed (1)
      Tests  2 failed | 12 passed (14)
-- restore --
restored dirty=1
 Test Files  1 passed (1)
      Tests  14 passed (14)
-- discard scratch branch --
Deleted branch scratch/zero-controls-red-20260903 (was 6db4c8d).
back on atlas/completion-phase-0 at 6db4c8d, dirty=1
finished 2026-09-03T00:35:30Z

NOTE (appended after the run, content above untouched): dirty=1 before and after is docs/covenant-lab/coverage-matrix.md (regenerated in s2-08, pending for this phase's commit), not a leftover probe; the mutated component was restored by git checkout and the scratch branch deleted.
```

### Phase-exit regeneration (s2-08, s2-15, s2-22)

s2-08 regenerated in place on the tree under test with a filtered selftest tail; s2-15 is
the unfiltered re-run on the first phase commit (the matrix generator's selftest in full,
the Atlas regenerated to a scratch path and compared with `cmp` and sha256, the matrix
regenerated to a scratch path and diffed); s2-22 repeats the comparison on the final phase
tree. The selftest's `77 rows` and the generator's `89` are counting different things, and
the gap is not drift: the selftest counts lines beginning with an upper-case letter, which
takes in the table's own header row, so its 77 is 1 header plus 76 data rows; the generator
counts data rows only and adds the thirteen lower-case e2e journey rows the selftest's
pattern cannot see. 1 + 76 + 13 = 90 lines, 89 of them data.

<!-- log: s2-08-phase-exit-regeneration.log -->
```
== phase-exit regeneration: Atlas and coverage matrix, 2026-09-02T23:20:39Z, tree 6db4c8d ==
-- Atlas: regenerate in place, then byte-compare against the committed file --
OK: atlas generated: docs\covenant-lab\covenant-atlas.json (256 opcode rows, 13 roster kinds, 18 builder variants, 23 golden vectors)
generator exit=0
cmp: byte-identical (git diff empty)
-- coverage matrix: selftest first, then regenerate --
ok   [real tree]: green, 77 rows, header intact
ok   [kit present]: green run carries 33 row(s) proved by a file in covenant/
ok   [kit grades nothing]: red, exit 2, no matrix emitted
ok   [kit absent]: red, exit 2, names the missing scan source
ok   [untracked proof]: red, exit 1, a file on disk that git does not know is refused
SELFTEST PASS: five refusal paths seen red, green run emits a real matrix carrying the kit.
selftest exit=0
OK: matrix generated: docs\covenant-lab\coverage-matrix.md (89 rows; 31 yes / 57 no / 1 refused-by-design)
generator exit=0
 docs/covenant-lab/coverage-matrix.md | 2 +-
 1 file changed, 1 insertion(+), 1 deletion(-)
-- matrix diff (full) --
diff --git a/docs/covenant-lab/coverage-matrix.md b/docs/covenant-lab/coverage-matrix.md
index 8125f11..cc32ed0 100644
--- a/docs/covenant-lab/coverage-matrix.md
+++ b/docs/covenant-lab/coverage-matrix.md
@@ -1,6 +1,6 @@
 # Covenant Lab coverage matrix (generated)

-Generated by scripts/generate-covenant-lab-matrix.mjs at commit 74e737597bf7. Do not edit by hand:
+Generated by scripts/generate-covenant-lab-matrix.mjs at commit 6db4c8d69810. Do not edit by hand:
 regenerate at every phase exit. Every proof below is verified to exist at generation time;
 a renamed file or retired route turns the generator red instead of leaving a stale row.
```

<!-- log: s2-15-phase-exit-regeneration-unfiltered.log -->
```
== phase-exit regeneration, UNFILTERED (session 2), 2026-09-03T12:24:00Z ==
git rev-parse --short HEAD:
24e6b16
git status --porcelain (raw; empty means clean):
 M docs/covenant-lab/atlas-completion-phase-0-report.md
(end of status)
-- coverage matrix generator selftest, unfiltered --
ok   [missing scan source]: red, exit 2, nothing emitted
ok   [unverifiable proof]: red, exit 1, names the missing file
ok   [real tree]: green, 77 rows, header intact
ok   [kit present]: green run carries 33 row(s) proved by a file in covenant/
ok   [kit grades nothing]: red, exit 2, no matrix emitted
ok   [kit absent]: red, exit 2, names the missing scan source
ok   [untracked proof]: red, exit 1, a file on disk that git does not know is refused
SELFTEST PASS: five refusal paths seen red, green run emits a real matrix carrying the kit.
selftest exit=0
-- Atlas regenerated to a scratch path, then cmp against the committed file --
OK: atlas generated: [scratch]\atlas-regen.json (256 opcode rows, 13 roster kinds, 18 builder variants, 23 golden vectors)
generator exit=0
cmp exit=0
ad0db3030dec316729b7cc3fd8ae230bd86085b2807bafa06ec8cf2a0653a3de *docs/covenant-lab/covenant-atlas.json
ad0db3030dec316729b7cc3fd8ae230bd86085b2807bafa06ec8cf2a0653a3de *[scratch]/atlas-regen.json
-- coverage matrix regenerated to a scratch path, then diff against the committed file (the stamp is expected to move, nothing else) --
OK: matrix generated: [scratch]\matrix-regen.md (89 rows; 31 yes / 57 no / 1 refused-by-design)
generator exit=0
3c3
< Generated by scripts/generate-covenant-lab-matrix.mjs at commit 6db4c8d69810. Do not edit by hand:
---
> Generated by scripts/generate-covenant-lab-matrix.mjs at commit 24e6b166650d. Do not edit by hand:
diff exit=1
```

<!-- log: s2-22-phase-exit-regeneration-final-tree.log -->
```
== phase-exit regeneration on the FINAL phase tree (session 2), 2026-09-03T17:57:27Z: Atlas regenerated to a scratch path and cmp'd, matrix regenerated to a scratch path and diffed ==
git rev-parse --short HEAD:
6647bef
git status --porcelain (raw; empty means clean):
(end of status)
git diff --stat main HEAD:
 .../atlas-completion-phase-0-report.md             | 826 +++++++++++++++++++++
 docs/covenant-lab/coverage-matrix.md               |   2 +-
 frontend/e2e/local/action-panel.spec.js            |  22 +-
 3 files changed, 847 insertions(+), 3 deletions(-)
-- Atlas --
OK: atlas generated: [scratch]\atlas-regen-final.json (256 opcode rows, 13 roster kinds, 18 builder variants, 23 golden vectors)
generator exit=0
cmp exit=0
ad0db3030dec316729b7cc3fd8ae230bd86085b2807bafa06ec8cf2a0653a3de *docs/covenant-lab/covenant-atlas.json
ad0db3030dec316729b7cc3fd8ae230bd86085b2807bafa06ec8cf2a0653a3de *[scratch]/atlas-regen-final.json
-- coverage matrix --
OK: matrix generated: [scratch]\matrix-regen-final.md (89 rows; 31 yes / 57 no / 1 refused-by-design)
generator exit=0
3c3
< Generated by scripts/generate-covenant-lab-matrix.mjs at commit 6db4c8d69810. Do not edit by hand:
---
> Generated by scripts/generate-covenant-lab-matrix.mjs at commit 6647bef6871a. Do not edit by hand:
diff exit=1
finished 2026-09-03T17:57:28Z
```

The committed matrix carries the stamp of the tree under test, `6db4c8d69810`; the previous
stamp on main was `74e737597bf7`, which means the matrix had not been regenerated at the
prior phase exit even though every row was already current. Regenerating on the phase
branch moves the stamp and nothing else, on every tree tried. The Atlas is byte-identical
on every tree tried, so nothing in it moves.

### Production status at session start (s2-19)

<!-- log: s2-19-production-status.log -->
```
== production status read (session 2), 2026-09-03T12:31:22Z: GET https://covex.studio/api/status, commit and node-sync fields only ==
{
 "git_commit": "6db4c8d6",
 "network": "mainnet",
 "node_sync_mainnet": {
  "behind_daa": 0,
  "connected": true,
  "last_error": "",
  "last_ok_age_secs": 49,
  "scanned_daa": 530183038,
  "scanned_unchanged_secs": 49,
  "stall_reason": "",
  "stalled": false,
  "tip_daa": 530183038,
  "tip_unchanged_secs": 49
 }
}
curl exit=0
```

## Honesty notes

- The tree change of this phase is this report, the coverage-matrix stamp, and the anchors
  added to the two dedicated zero-control specs in `frontend/e2e/local/action-panel.spec.js`.
  No product source changed. The full local gate runs on the merged tree in the land
  protocol and is recorded by the gate-pass tag on the merge commit; s2-23 is that run
  (`FULL LOCAL GATE: PASS`, `tagged gate-pass/8cf38c0214d3`, `6db4c8d..8cf38c0  main`), and
  s2-24 is the production read taken immediately after, which still showed `6db4c8d` because
  the box's own credential was failing, an owner item that predates this phase. The e2e suite
  is a per-phase oracle run by hand, as in every earlier phase.
- The session that found the wrapper-only spec vacuous also rewrote it and produced its red
  and green. The independent checks on that work were two rounds of grader and critic
  agents reading the spec diff and the raw logs, not a separate maker; the phase 1
  hostile-critic round will see this spec again.
- The first intermediate commit's message said both dedicated specs had been watched red
  in real Chromium; at that point neither had been, and the wrapper-only one could not be.
  The intermediate commits were squashed so that message does not land; this report is the
  record.
- The pack gate's own refusal text was not captured; its red rests on the selftest's
  per-case verdict lines, which assert the exit code and grep the refusal text before
  printing each `ok`. The drift and descriptor gates got direct captures (s2-11, s2-17).
- A first attempt at the pin demonstration in a separate scratch worktree never ran: that
  worktree had no installed dependencies, the attempt to link the phase worktree's install
  failed silently, and the runner hung on an install prompt. It produced no test output, is
  not cited anywhere, and the scratch worktree was removed. Every demonstration above ran
  on a scratch branch inside the phase worktree, restored by `git checkout`, branch deleted.
- The earlier session's logs (`01` to `06`) reach the same verdicts on `6db4c8d`: drift gate
  5 red plus green, descriptor gate 13 red plus green, pack gate 7 red plus green, parity 23
  of 23 green and inverted exit 101, unit suites 25 of 25. They were re-run here rather than
  inherited.

## What the re-run says about phase 1 (a claim for phase 1 to test, not an oracle result)

The completion track names one remaining build item: no page wires a live intent consumer,
so no pinned-kind button reaches the signer. The tree disagrees with the first half of that
sentence. `frontend/src/pages/CovenantInteractive.jsx` passes an intent consumer that
routes to `/recover?id=<covenant>`, the lock section and the decoder forward it, and the
panel calls it from the wallet-styled control of a spend-pinned kind. The two pinned-kind
journeys in the e2e suite exercise that handoff for `timelock` and `hashlock` only, and
both stop at the Recover page's static heading: nothing asserts that Recover's deep-link
lookup loaded the covenant, derived a branch, or reached a signing surface, and the harness
wallet throws on any sign call by design.

So phase 1 is narrower than the track states, and also sharper: no fixture or journey
exists for `singlesig` or `rcsv`; the deep-link lookup calls a route the harness already
stubs, so a kit-loaded state is assertable today and is not asserted; and "complete THROUGH
the signer with the stub wallet" needs a defined stopping point before the phase starts
(reaching the sign call and observing the harness refusal is the honest one), or its
oracle is unfalsifiable as worded. Whatever those journeys find missing inside Recover is
the build work of phase 1; nothing beyond it is. The hostile-critic round before merge
stays mandatory.

One asymmetry to close in phase 1: the fabricated-control mutation that exposed the
wrapper-only spec (s2-14) was never planted on the mutated-redeem path. Both of that spec's
reds, inherited (s2-21) and anchored (s2-18 run C, s2-20 red 2), come from the same mutation,
dropping the verified requirement from the renderable rule. That mutation is the stronger one,
because it makes the real panel render rather than a decoy, so this is a gap in coverage
breadth rather than a defect.

Hardening the two anchored specs deserve in phase 1, found by the critic rounds and left
as they are here because none of them is a correctness defect today: the decoder card and
its verdict badge carry no test ids, so the mutated-redeem anchor keys on a layout class and
DOM order; both specs assert absence only within the panel's own test-id namespaces, so a
fabricated control with a different id would be invisible to them; the wrapper-only anchor
would match twice if the transparency modal, which carries the same verdict copy, were ever
mounted while closed; and a control rendered by a later asynchronous pass elsewhere on the
page would still pass, because a zero count resolves on its first poll.

## Owner-only items, unchanged by this phase

- The pack exposure decision. The default holds: owner-loaded only, feature flag off.
- The owner acceptance run (phase 4 of this track): one real claim or recover on an
  owner-held mainnet covenant of a pinned kind, through the panel, triple-acked, 0.05 KAS
  ceiling, exactly once, receipt archived. It is not requested until phase 1 is green and
  its critic has passed. No agent initiates an on-chain transaction on any network.
