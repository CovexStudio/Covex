# Accounts - phase 2 report (the payment-to-tier path, proven against a real database)

Phase 2 of the account-and-money track: the crediting path, driven from tests against a real
Postgres, with every fail-closed case asserting that NOBODY is credited rather than that an error
was logged. This report carries the oracle output verbatim.

Two defects were found and fixed. One of them was live on mainnet and cost paying customers time
they had bought.

## What landed

- `backend/src/db.rs` - a payment now ADDS a validity period to the end of the window instead of
  restarting it, the window is stored in `expires_at`, and the entitlement read honours that
  column. Six `#[sqlx::test]` cases pin it.
- `backend/src/payment_verifier.rs` - `classify_tier_upgrade` (the same decision as before,
  reporting which axis refused), `credit_observed_payment` (the loop's per-payment step, lifted
  out of the loop so it can be driven), and seven `#[sqlx::test]` fail-closed cases.
- `backend/src/http_integration.rs` - the expiry fixture moved with the window.
- `scripts/generate-account-lifecycle.mjs` and its drift gate - two anchors followed the code.

**No migration.** The phase says to add one "for whatever the truth table showed missing", and
what the truth table showed missing was a WRITER, not a column: `expires_at` has existed since
`0001_schema.sql` and had one reader and zero writers. Adding a migration to create a column that
is already there would have been ceremony. This is stated rather than quietly skipped.

## Defect 1: a renewal deleted time the customer had already paid for

### What it did

`upgrade_account_exec` is the single write both crediting routes reach, through
`db::upgrade_account` and through `db::confirm_payment_and_upgrade`. On a repeat payment it set:

```
paid_at = extract(epoch from now())::bigint
```

The window was derived from `paid_at`, so the payment did not extend the window, it restarted it.
A customer ten days into a thirty day window who paid again ended up with a window ending on day
forty rather than day sixty. They paid for thirty days and received ten.

Nobody was uncredited, so this is not the "paid and not credited" class that outranks everything.
It is still money, and the phase's own fail-closed list names this exact case: "extend, never
overwrite".

### The oracle: the defect measured, not described

Against the code exactly as it shipped (`db.rs` at `origin/main` `57a40ce`, with only the new
cases added), four of the six cases pass and two fail:

```
test db::renewal_window_tests::a_first_payment_sets_a_full_period_from_now ... ok
test db::renewal_window_tests::a_row_with_no_stored_expiry_is_still_measured_from_its_payment_date ... ok
test db::renewal_window_tests::a_row_with_no_stored_expiry_still_lapses_on_its_payment_date ... ok
test db::renewal_window_tests::paying_after_the_window_closed_starts_a_fresh_period_from_now ... ok
test db::renewal_window_tests::paying_again_inside_the_window_adds_a_period_rather_than_restarting_it ... FAILED
test db::renewal_window_tests::the_read_reports_the_stored_expiry_and_not_a_re_derivation ... FAILED

a second payment inside the window must ADD a period to the end of the first:
expected about 1792855397, got 1791127397 (off by -1728000 seconds)
```

**1,728,000 seconds is twenty days, to the second.** That is the size of the defect, and it is a
number the test computed rather than a sentence this report asserts.

### The fix, and why it cannot lapse an existing customer

`paid_at` keeps meaning the date of the latest payment, because that is what it means. The WINDOW
moved to `expires_at`, and a payment adds a full period to whichever is later: the end of the
window the customer still has, or now.

Both halves of that matter. The existing end alone would measure a lapsed customer's new window
from a date in the past and hand them a period already partly spent. Now alone is the defect being
replaced.

The read follows the column, with a fallback for rows that predate the writer, which is every row
that existed on 2026-09-04. The bound is now stated as an expiry comparison rather than a
payment-date floor, and for a NULL row the two are the SAME condition: `since` is always
`now - validity`, so `paid_at + validity >= since + validity` reduces to `paid_at >= since`, which
is the condition this read already carried. Two of the six cases exist only to pin that, one for a
legacy row still inside its window and one for a legacy row past it.

### The gate that caught what the fix broke

`expire_paid_account`, the fixture two HTTP integration tests use, backdated `paid_at` only. Once
the window became a column, that stopped meaning "expired", and those two tests went red. They were
right to: the account they described as expired was live. The fixture moves the window now. The
assertions in both tests are untouched.

## Defect 2: the crediting step was only safe because its caller remembered to guard it

Idempotence lived entirely in the verifier loop, as an in-memory `settled` set and an
`is_payment_confirmed` check. Both are performance work: they stop the crediting step being called
at all for a payment already handled. Called twice directly, the step would have run
`confirm_payment_and_upgrade` twice and granted a second period for one payment.

That is the same defect as crediting nobody, pointed the other way, and it only stayed harmless
while the caller behaved. The check now lives in `credit_observed_payment` as well, which returns
`AlreadySettled` and writes nothing. A credit that is only safe when its caller remembers to guard
it is not fail closed.

## How the suite drives the real logic rather than a copy of it

`run_payment_verifier` is an infinite loop over a live node client. Nothing can call it from a
test, and a suite that restated its decision sequence would have proved only that the test agrees
with the test.

So the per-payment step is now `credit_observed_payment`. The loop contains exactly one crediting
call and that is it; the loop keeps only what a test cannot supply, which is the node, the caches,
the backoff and the spawned UI regeneration. Every case below calls the same function.

`classify_tier_upgrade` reports WHICH axis refused, because a bare `None` is safe and untestable: a
fail-closed case that only asserts "nothing was credited" passes just as happily when the refusal
has drifted to a different axis. The checks and their order are unchanged, and the six cases that
pinned the previous function still run against an alias. That is what proves the accept set did not
move when the reason was added to it.

## The oracle: seven fail-closed cases, each asserting the database

Every refusal case reads the whole account record, the paid-tier status and the activity event
count before the attempt and again after, and demands they are equal. A log line is not evidence
here: the 2026-08-17 incident logged correctly the entire time it was crediting the wrong party.
The payer is named explicitly in every case.

```
running 7 tests
test payment_verifier::crediting_fail_closed_tests::the_same_payment_delivered_twice_buys_one_period ... ok
test payment_verifier::crediting_fail_closed_tests::a_payment_below_the_smallest_tier_credits_nobody ... ok
test payment_verifier::crediting_fail_closed_tests::a_payment_short_of_finality_credits_nobody_yet ... ok
test payment_verifier::crediting_fail_closed_tests::an_unresolved_payer_credits_nobody ... ok
test payment_verifier::crediting_fail_closed_tests::the_treasury_named_as_its_own_payer_credits_nobody ... ok
test payment_verifier::crediting_fail_closed_tests::a_final_payment_from_a_named_payer_credits_that_payer_and_writes_an_event ... ok
test payment_verifier::crediting_fail_closed_tests::an_unreachable_resolver_credits_nobody ... ok

test result: ok. 7 passed; 0 failed; 0 ignored; 0 measured; 478 filtered out; finished in 3.41s
```

Two of them are worth naming:

- **The treasury named as its own payer** is the 2026-08-17 incident reproduced as an input. A
  real, valid, parseable address, and the wrong one. The happy-path case asserts the same thing
  from the other side: after crediting a named payer, the treasury still has no account row at all.
- **The unreachable resolver** takes the transport away rather than feeding a bad document. The
  nine existing parse-level cases in `payer_resolver` cannot reach that axis, and it is the one
  that happens during a real outage. The assertion is not that an error came back; it is that the
  account is untouched and the payment is still unsettled, so the next tick retries it.

## The whole suite, and both inverted-expectation runs

```
test result: ok. 455 passed; 0 failed; 30 ignored; 0 measured; 0 filtered out
```

None filtered out, so the database-backed cases ran rather than being skipped into a green.

The phase asks for one inverted-expectation run. There are two, because there are two new suites
and a suite that has never been seen red proves nothing:

| Flipped | Result |
|---|---|
| the renewal window expected at the pre-fix value | `FAILED. 447 passed; 1 failed`, naming that case |
| an unresolved payer expected to be CREDITED | `FAILED. 454 passed; 1 failed`, naming that case |

Both were reverted byte for byte and the suite was green again, so each red was the flip and not
the harness.

## The money gate and the truth table

```
SELFTEST: PASS (17 cases: the gate goes green on a good tree, red on a disagreement, and
  address the site displays and the verifier monitors: kaspa:qpclk9jdt007p7u502tf665p4whqswj9vaglu7t7g9t28n9qyqt65m9kmzlvx
  frontend: 205 shipped source files scanned, 3 import MAINNET_TREASURY_ADDRESS, 0 address literals
  backend: TREASURY_ADDRESS_MAINNET is include_str! of its file, 0 address literals in backend/src
  boot assertion present and wired at 1 mainnet startup call sites, failing path exits
gate exit 0
```

The lifecycle generator refused twice during this phase, both times correctly and both times with
exit 2 rather than a stale table:

1. The validity constant moved one call deeper when the read stopped applying it directly. The
   generator now searches the status derivation AND the functions it calls, which is what "the
   derivation" always meant.
2. Its declared refusal-function anchor named a function that no longer exists. The anchor names
   the one that does.

The regenerated table now reports `never_written: []`. `expires_at` is the column phase 0 recorded
as having one reader and no writer, and it has a writer. The canary ratchet moved 147 to 150 to
151, once per change that grew the table, each in the commit that grew it.

## The full gate found a third thing, and it was the gate itself

The first full-gate run on the merged tree failed with **85 test failures, every one of them
 while connecting to set up its database**. Not one of them was a logic failure:
those cases graded nothing at all.

Every  case creates its own ephemeral database and its own pool, cargo runs them
across as many threads as the machine has cores, and the default pool size multiplied past the
postgres image default of 100 connections once this phase added thirteen cases. The suite had
been sitting just under the limit.

Two changes, and the direction of both matters. The test pools now take ONE connection each,
which is all a sequential case needs; that is in the repository. And the gate harness starts
its container with ; that lives in , which is outside the
repository, so it is recorded in the owner queue rather than landed here.

Neither is a relaxed check. No assertion anywhere is weakened, and the failure mode being
removed is the dangerous one: a case that cannot connect is a case that did not run, and the
only thing standing between that and a silent green is that sqlx happens to panic rather than
skip.

## What phase 2 did NOT do

- **No price was set or edited.** Still an owner action, still blocking phase 4.
- **The account key was not changed.** The insert conflicts on `(address)` alone while every read
  filters address AND network, and the table's primary key is the address alone even though the
  comment above it says "one row per paying address per network". That is a real asymmetry, it is
  documented in the phase 0 table, and changing a primary key on a live table permits two rows
  where one was possible and needs every read and write re-examined against that. It is put to the
  owner rather than done quietly inside a phase about crediting.
- **The loop itself is still not driven by a test.** Its caches, its backoff curve and its UI
  regeneration are exercised only by their own unit tests. What IS driven is every decision that
  touches money.
- **`payment_tx_id` is still never read.** The truth table has said so since phase 0 and still
  does.
