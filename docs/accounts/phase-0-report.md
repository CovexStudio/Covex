# Accounts - phase 0 report (the account lifecycle truth table and its drift gate)

Phase 0 of the account-and-money track: one generated statement of every state a wallet-address
account can be in, every transition, what triggers each, which columns each writes, and what the
API and the UI say in each state, plus the gate that keeps it honest. This report carries the
oracle evidence verbatim, per the phase discipline: command output, planted-red runs, never
adjectives. Nothing in this phase changes runtime behaviour; it is the map the later phases are
graded against.

Every fact below is read off the generated table and cites its section. Where a fact comes from
the source rather than the table, the report says so.

## What landed

- `scripts/generate-account-lifecycle.mjs` - emits `docs/accounts/account-lifecycle.json` and
  `docs/accounts/account-lifecycle.md` from repo sources only. It declares its anchors, in the
  script header and in the output: the file paths, the status enum's name, the two tables that
  decide entitlement, the side tables it scans, and the verifier function whose refusal body it
  prints. That list is the whole of what it names. Everything else is derived by shape and
  refuses rather than shrinking if it moves: the wire function, the client's recognised-state
  array, the read and entitlement functions, the copy component's own heading and line
  identifiers and its branch discriminator, the validity constant, and which of the two state
  tables is the payment record. The anchored state-table pair is checked at every run against
  the tables the status derivation actually reads, and that check reads every table name in
  every query rather than the anchored ones, so it cannot be satisfied by its own filter.
- `scripts/check-account-lifecycle-drift.sh` - regenerates both outputs and byte-compares them
  against the committed files (exit 1 on drift), then scans the generator for the 146 names and
  sentences the table reports on, in five forms: three quoted forms and a regex form matched
  over the raw file, and an object-key form matched only in code positions and only for
  identifier-shaped names, so honest prose and an honest key cannot turn it red. The mask that
  finds those code positions understands regex literals, because this generator is full of
  patterns containing a quote, and a mask that read one as a string would slip out of step and
  silently stop scanning the rest of the file; it refuses now if it ever does. Because those
  canaries are extracted from the artifact the generator itself produces, a generator that
  reported less would be scanned for less, so the count is ratcheted: an exact expected number
  that fails in both directions, which is this repository's own idiom for the same problem.
  Exit 2 when it cannot verify, including a flag given without a value.
- `scripts/check-account-lifecycle-drift.selftest.sh` - 26 planted refusals and 3 greens, run
  verifier-first from `scripts/ci-local.sh` on the line after the Atlas gate. Eighteen plant the
  gate's own refusals, including the ratchet in both directions; four drive the generator's own
  cross-checks by mutating a copy of it; and four mutate the SOURCES the generator reads, which
  is what finally watches the promise the gate exists for, that a source change with the table
  left stale goes red. That last group runs against a copy of everything the generator reads,
  and a green case first proves the copy reproduces the committed table, so a red below it is
  the mutation and not the harness. Five of the gate's refusal exits are still NOT watched, and
  the selftest header names them: node absent, a path conversion returning empty, the generator
  exiting 0 without writing both outputs, canary extraction failing, and zero canaries
  extracted. Each needs a broken environment rather than a mutated input. Every mutation is
  derived from the committed table rather than typed, is applied by a helper that fails loudly
  when its target is absent, and the summary demands the exact case count the file defines, so
  adding or losing a case is a deliberate edit rather than a number drifting upward.
- `.gitattributes` pins both generated files to LF so a Windows checkout cannot fake drift.

## What the table says, against the five states the phase names

The phase asked for FREE, PAID-ACTIVE, PAID-EXPIRING, LAPSED and PAID-AGAIN-AFTER-LAPSE. Section
1 of the generated table shows what the code actually has:

| Named in the phase | In the code today | Section |
|---|---|---|
| FREE | wire `free`, enum `Free`. Reached when neither the bounded nor the unbounded read finds a paid row or a confirmed payment. | 1a, 2 |
| PAID-ACTIVE | wire `active`, enum `Active`. The bounded read found a row or payment inside the window. The expiry on the wire is computed as the payment date plus the validity constant, and section 6 shows the stored column for it has no writer and no reader. | 1a, 2, 6 |
| PAID-EXPIRING | No distinct state: no enum variant, no wire value, no client constant, no copy branch. The remaining span is rendered inside the `active` branch. | 1 |
| LAPSED | wire `lapsed`, enum `Lapsed`. The bounded read missed and the unbounded read hit, which section 2 shows as the two calls the derivation makes. The wire reuses the `expires_at` key for the past instant with `expires_in_secs` fixed at 0, so phase 3's time-travel tests read that key and not a new one. | 1a, 2 |
| PAID-AGAIN-AFTER-LAPSE | Not a state but a transition, and the same one that serves a renewal from active: the account upsert, after which the derivation of section 2 answers `active` again. | 2, 4, 5 |

The generated document enumerates the states the CODE has and never mentions the two names above
that the code does not carry. That mapping is a judgement about the phase's vocabulary rather than
a fact extracted from a source, so it lives here and not in the generated table, where it would be
exactly the hand-written row the drift gate exists to forbid.

Two states the phase did not name exist and stay: `unavailable`, which the backend keeps out of
the enum on purpose so an outage can never render as free or lapsed, and `unknown`, which is
client-only and renders nothing. The payment record carries its own labels, `pending` and
`confirmed`, with their own copy while pending (section 3).

## Facts the table pins that the later phases must act on

1. **A renewal overwrites; it does not extend.** Section 5 shows the one account write that sets
   a deciding column doing `paid_at = extract(epoch from now())::bigint` on conflict, whether the
   previous window is over or has twenty days left. Paying early therefore restarts the window
   and loses the remaining days. This is the "extend, never overwrite" non-negotiable, and it is
   not met today. Phase 2 owns the fix and the test.
2. **`accounts.expires_at` exists and nothing touches it.** Section 6 shows zero writers, zero
   migration writers and zero readers. Expiry is derived on read. `payment_tx_id` is written and
   never read. Phase 2's migration decides whether the column becomes real or goes, and phase 3's
   "the tier drops at `expires_at`" must bind to whichever it is.
3. **Three production paths write the account; two of them set a column that decides the state,
   and only one of those calls the refusal function.** Section 7 lists all three with their
   routes. The verifier loop credits through the one transaction and passes every payment through
   the refusal function; the body section 7 prints refuses an empty payer and the treasury paying
   itself outright, and returns nothing when the amount maps to no tier or the payment is not yet
   final, with the amount and confirmation rules living in the two functions it calls (read from
   the source, not from the table). The signing route, registered at `POST /sign-and-broadcast`,
   SET the same deciding columns through the account upsert while the table showed it calling no
   refusal function and referencing none of the constants; section 4 showed it also confirming
   the payment record directly. The third path is the deploy-token consume route, which writes
   only the usage counter and no deciding column. The table proved all three existed; it could
   not say which was reachable in production, because that depends on configuration the generator
   cannot see. Phase 2 must cover the crediting pair or the second of them must go.

   **RESOLVED 2026-09-07, by the second arm: the signing route was deleted in full.** It credited
   a paid tier immediately after handing the transaction to the node, asserting a confirmation
   nobody had counted. TWO production paths write the account now, one of them credits, and the
   regenerated `account-lifecycle.md` counts two. This finding is left as measured above, with
   the outcome recorded here, rather than edited into looking like it never applied.
4. **Three constants that bound payer attribution bind nothing the table can see.** Section 7
   lists the resolver's timeout and its retry floor and ceiling as referenced by none of the
   account-writing paths, because they are applied inside the resolver, one call level below the
   scan. Phase 2 asserts against them from the source, not from this table.
5. **A migration carries a data write against the account table.** Section 9 shows migration 0008
   running an `UPDATE accounts SET max_deployments ...`, and section 6 counts it as a migration
   writer. It is applied once by the versioned migrator, not on every boot, and it touches no
   column that decides the state; what matters is that it is a production writer a reader of the
   transitions section alone would never see, which is why the table now counts it separately.
6. **What is one transaction and what is not.** Section 4 shows the crediting transition running
   three statements in one transaction: the payment confirmation, the account upsert, and a
   covenant-row update. Section 8 shows the activity event written from the verifier loop with
   its literal label. The table does not show the event's position relative to the commit; from
   the source it is written after it, best effort. Phase 2's "event written" assertion must say
   which of the two it grades.
7. **Idempotence lives in guards around the upsert, not in it.** Section 4 shows the payment
   insert as insert-or-ignore on the transaction id and the covenant update guarded by a
   payment-id comparison. The account upsert itself would move the payment date again on a
   repeated delivery; from the source, the verifier's already-confirmed check is what stops that.
   Phase 2's duplicate-delivery test targets exactly this seam.
8. **The no-recurrence promise is repeated on other surfaces and already diverges between them.**
   Section 1b shows the shared sentence carried by the `active` and `free` branches only. It
   lists four other surfaces that render from the same status body, of which two repeat that
   sentence with different wording: the transparency panel at its line 130 and the pricing page
   at its line 289. The pricing page diverges twice more, at its lines 291 and 660, from the
   active benefit line rather than from the no-recurrence sentence. The `lapsed` branch ends
   instead with an invitation to pay again, and the `unavailable` branch carries no recurrence
   sentence at all. Under the owner's decision of a signed renewal every period, phases 3 and 4
   change all of these under the honesty gate; the table pins each one, with what the other
   surface actually says, so the change is graded rather than guessed.
9. **A state can change with no statement running.** Section 5 prints the lower bounds the
   derivation compares each row against, the constant behind the cutoff, and the function that
   computes it. Writes do set the columns those bounds compare, so the section says so; what
   nothing writes is the cutoff, which moves with the clock. Nothing schedules that change and
   nothing records it, which is why a lapse never appears in the activity log of section 8.
10. **No row and a FREE row take the same path.** Section 2 now prints the body of the function
    the derivation reads through, including the test that skips a FREE row and falls through to
    the payments branch. Phase 1(a) introduces the typed three-way result.
11. **The deploy credit outlives the tier.** Section 1a shows the deploy-token route reporting
    FREE with a lapsed status, and the lapsed copy promising that a paid deployment credit is not
    revoked. From the source the token is minted from an any-age read, which has no SQL of its
    own and so is not a reader in section 2.
12. **One address holds one account row across every network.** Section 4 shows the account
    upsert with `conflict key: address` alone, while the reads in section 2 that decide the
    state filter on the address AND the network, and section 9 shows the network column as an
    ordinary column defaulting to a non-mainnet value. A payment on one network therefore
    rewrites the tier and the payment date of a row created on another, and section 5 shows the
    conflict set does NOT include the network column, so the row keeps the network it was
    created with while carrying a tier bought elsewhere. Two of the reads in section 2 filter on
    neither column, so not every reader is bounded this way. The product is mainnet-only by boot
    refusal, so this is latent today; phase 2 owns whether the key changes or the constraint is
    written down.
13. **The window is dated by the LARGEST payment in range, not the most recent.** Section 2 shows
    both payment queries ending in an order by amount descending with a limit of one. A later,
    smaller payment cannot move the window while a bigger older one is still inside it, which
    bears directly on the extend-never-overwrite work in fact 1.
14. **A row with no payment date is dated by its creation date.** Section 2 shows both account
    queries keyed on a coalesce of the two, so a row whose payment date is null reads as a paid
    window on the strength of when it was created.
15. **Nothing tests the crediting path today.** Section 4 reports zero test callers for the
    payment insert, both confirm functions, the crediting transaction and the token consume;
    only the plain account upgrade has any, and its two callers are tests of other things. The
    one transaction phase 2 must prove end to end is exercised by no test in the tree.

## Oracle evidence (verbatim)

All logs are archived outside the repo under `evidence/accounts-phase-0/` at the harness root.

Generator run, then a second run into a scratch location byte-compared against the first
(`01-generator-run.log`):

```
$ node scripts/generate-account-lifecycle.mjs
OK: lifecycle generated: docs/accounts/account-lifecycle.json + docs/accounts/account-lifecycle.md (5 states, 7 transitions, 6 distinct writes, 7 readers, 3 account-writing paths, 4 other surfaces)
exit 0
DETERMINISTIC: both outputs byte-identical on a second run
```

Drift selftest (`02-drift-selftest.log`). The last four reds drive the generator's own cross-checks,
by mutating a copy of it and demanding the refusal it promises:

```
$ bash scripts/check-account-lifecycle-drift.selftest.sh
ok   [edited committed JSON row]: red, exit 1, named as drift
ok   [edited committed markdown row]: red, exit 1, named as drift
ok   [fake state planted in JSON]: red, exit 1, named as drift
ok   [fake state planted in markdown]: red, exit 1, named as drift
ok   [planted double-quoted row]: red, exit 1, caught by the canary scan
ok   [planted single-quoted row]: red, exit 1, caught by the canary scan
ok   [planted backtick row]: red, exit 1, caught by the canary scan
ok   [planted regex-fragment row]: red, exit 1, caught by the canary scan
ok   [planted object-key row]: red, exit 1, caught by the canary scan
ok   [near-miss identifier]: green, an honest name containing a canary is not a row
ok   [table missing]: red, exit 2, cannot verify
ok   [markdown twin missing]: red, exit 2, cannot verify
ok   [sources missing]: generator red exit 2 emitting nothing, gate red exit 2
ok   [generator fails]: red, exit 1, the gate's own failure path
ok   [flag without value]: red, exit 2, cannot verify
ok   [unknown argument]: red, exit 2, cannot verify
ok   [generator missing]: red, exit 2, cannot verify
ok   [canary set appears to have shrunk]: red, exit 1, the ratchet fired
ok   [canary set appears to have grown]: red, exit 1, the ratchet fired
ok   [state-table anchor disagrees with the derivation]: red, generator exit 1
ok   [a wire state the client does not recognise]: red, generator exit 1
ok   [an em or en dash reaches the output]: red, generator exit 1
ok   [the copy line array cannot be derived]: red, generator exit 2
ok   [faithful source copy]: green, so every red below is the mutation and not the harness
ok   [a source change with the table left stale]: red, exit 1, named as drift
ok   [a read this generator cannot classify]: red, exit 2
ok   [a state-table write outside the scanned file]: red, exit 1
ok   [a state-table write outside any function]: red, exit 2
ok   [real tree]: green
SELFTEST PASS: 26 planted refusals seen red, 3 green cases held, and the green run byte-matches both committed outputs.
selftest exit 0
```

Drift gate on the real tree (`03-drift-gate.log`):

```
$ bash scripts/check-account-lifecycle-drift.sh
OK: the account lifecycle table and its markdown twin match their sources byte for byte, and the generator carries none of the 146 names and sentences the table reports on as a literal, a key, or a regex fragment.
gate exit 0
```

The branch-level local gate, all 39 stages, on the branch as it stands. The accounts stage runs
its selftest first and then the gate, exactly as quoted above. Full log: `04-ci-local.log`.

```
$ bash scripts/ci-local.sh   (branch accounts/phase-0-lifecycle, in the worktree)
OK [diff layer]: 5414 added line(s) inspected over 6db4c8d6981067184f82a487c92043284ec6f5a5...HEAD.
== accounts: the account lifecycle truth table matches its sources, verifier first (gate) ==
SELFTEST PASS: 26 planted refusals seen red, 3 green cases held, and the green run byte-matches both committed outputs.
OK: the account lifecycle table and its markdown twin match their sources byte for byte, and the generator carries none of the 146 names and sentences the table reports on as a literal, a key, or a regex fragment.
 Test Files  205 passed (205)
      Tests  2894 passed | 1 skipped (2895)
backend fast slice: 22 test(s) actually ran.

=============================
 CI-LOCAL: PASS - safe to push
=============================

real	6m56.217s
ci-local exit 0
```

Note what that run does NOT cover, because the script says so itself: it is a strict subset,
with no `cargo fmt`, no clippy, no `cargo audit`, and none of the Postgres-backed database
tests. The full gate below is the authority.

The FULL local gate is the merge authority, and it runs on the MERGED tree, which does not
exist until the land creates it. It therefore cannot be quoted from inside a commit that
precedes it, and any text here claiming otherwise would be a claim about a run that had not
happened. What exists instead is machine-checkable by anyone:

- the gate-pass tag on the merge commit. The land protocol creates `gate-pass/<sha12>` only
  after `ops/ci-full.ps1` exits 0 on that exact tree, and the box refuses to deploy a commit
  that does not carry one. `git tag --list 'gate-pass/*' --points-at main` on a fresh clone
  answers whether this change was gated, without trusting this document.
- the full run's own log, archived outside the repo as
  `evidence/accounts-phase-0/05-full-gate-merged-tree.log`.

If the tag is absent, this phase did not exit, whatever the rest of this report says.

## How this change was reviewed

Two independent multi-agent review rounds ran against the staged tree, each reviewer working
from the diff and this phase's oracle rather than from the implementation story, and each
finding checked by a separate refuter. The first round returned 32 findings and the second 36
against the rewritten scripts. Everything they confirmed was fixed rather than argued with. The
defects worth recording, because they are the shape this repository keeps meeting:

- Sentences in the generated table that were typed rather than extracted, one of them false: it
  called the verifier's refusal function the only path that credits a payment, while the signing
  route credits without it. Every such sentence is now derived or gone.
- Test pins credited to a source-scanning test that renders no state, and a state reported as
  pinned by nothing while two callbacks exercised it. Pins are now matched inside each test's
  own callback, with fixtures resolved to the state they carry.
- A copy line that is conditional in the component was presented as unconditional, and a label
  set in a VALUES position was missed. Both are now read as the source has them.
- Several pre-filters that made a refusal unable to fire: the backend scanned one directory deep
  while promising to refuse a write outside one file, a write shape that did not begin with a
  known verb dropped before the refusal could see it, a READ the scanner could not classify
  dropped silently even though the set of reads is what the state-table anchor is verified
  against, a write with no resolvable enclosing function dropped while the column audit still
  called the column unwritten, only the first method of a chained route captured, and the
  state-table cross-check comparing the anchor against a set the anchor itself had selected.
  Each now refuses or scans wider.
- Two derivations that resolved ambiguity by picking the first candidate where every comparable
  derivation refuses. Both now refuse.
- A mask in the gate that desynchronized on a regex literal containing a quote, leaving roughly
  a third of the generator unscanned for the object-key form while the run still reported OK.
  The mask now consumes regex literals and refuses if it ever slips out of step with the text.
- Two surfaces credited from a mention in a comment rather than an import, and a repeat list
  that reported one occurrence per sentence per file where the pricing page has six.
- Authored classifications presented as extracted: a count and a name for the transition that
  runs no SQL, a transaction label resting on one API shape, and a sentence asserting what
  another script does. The first two are now descriptive of what was matched, and the third is
  checked at generation time and reports what it found.
- The canary scan's object-key form turned red on honest identifiers merely containing a canary.
  It is now matched in code positions only, for identifier-shaped names only, with a green case
  pinning the boundary.

## Not done, stated plainly

- No runtime behaviour changed. No migration, no new route, no copy change. The findings above
  are pinned, not fixed; each names the phase that owns it.
- The wallet track's oracles were NOT re-run in this session, and nothing here should be read as
  saying they were. The accounts track's sequencing rule makes running them a phase 2 entry
  condition. What this session did do is a read-only lookup of the two transaction ids in that
  track's archived receipt against the public index, which reports both accepted; the output is
  archived outside the repo as `evidence/accounts-phase-0/00-wallet-phase3-receipt-recheck.log`.
  A receipt existing is not the same as its oracles passing again, and only the latter satisfies
  the sequencing rule. The five only-you preconditions the later phases depend on are recorded in
  the owner queue outside the repo.
- The generator scans one repository at one commit. It does not know what the box is running,
  and it cannot say which of the three account-writing paths is reachable in production.
