# Accounts - phase 3 report (expiry, lapse, and the renewal prompt as a setting)

Phase 3 of the account-and-money track: what happens when a window ends, and what the customer is
asked before it does. This report carries the oracle output verbatim.

One defect was found, and it is the mirror image of phase 2's. Phase 2 found the product taking
time customers had paid for. Phase 3 found it giving away the thing it sells.

## What landed

- `backend/src/db.rs` - `reconcile_placement_with_paid_window`, the renewal-prompt setting and
  `renewal_prompt_for`, plus nine `#[sqlx::test]` cases.
- `backend/src/placement.rs` - the scheduled task that runs the reconciliation, with its own
  kill-switch and schedule tests.
- `backend/migrations/0010_renewal_prompt_setting.sql` - additive, editing no landed migration.
- `scripts/check-no-automatic-charge-claims.mjs` and its selftest - the strings gate.
- `scripts/ci-local.sh` - one line, the selftest and then the gate.

## The defect: placement was sold for thirty days and kept forever

`covenants.tier_rank` is the sort weight that decides where a covenant appears in a list. It is
written once, by the payment pipeline, and no read-side window has ever touched it. So a customer
who stopped paying kept the position they bought, indefinitely.

The pricing page sells the opposite in as many words: paid tiers add placement and premium
templates, and "those two add-ons run for 30 days from the payment before they lapse". The comment
on `PAID_TIER_VALIDITY_SECS` has said the same thing plainly for weeks, in the customer's favour
and against the page:

> It also does NOT change the listing ORDER of covenants already deployed: that is driven by the
> stored `covenants.verified_tier` / `tier_rank` columns written by the payment pipeline, which no
> read-side window touches.

So this was known, written down, and unacted on. The tier a customer is SHOWN has always lapsed
correctly, because that is computed at read time; only the ordering never caught up.

### What the fix does, and what it deliberately does not

`reconcile_placement_with_paid_window` brings every covenant's sort weight into agreement with
whether its creator's tier is in force right now, in BOTH directions. The restore half is not
symmetry for its own sake: it is what makes a renewal give placement back, and what heals a row
demoted while a payment was in flight.

Nothing goes dark. That is the owner's recorded default for a lapse, and the lifecycle case asserts
each part of it separately: the covenant stays listed, its custom page stays enabled,
`verified_tier` stays as the record of what was actually bought, and redeemability is untouched
because a deployed covenant is script-locked on chain and this backend has no say in it either
way. The only thing that moves is the sort weight.

### Idempotent by construction, not by convention

Both statements carry a WHERE clause that excludes rows already holding the right value, so a
second pass in the same second matches nothing and reports zero. That is what lets the task run
with no lock, survive two backends at once, and be triggered by hand during an incident without
anyone having to reason about a concurrent pass.

## The oracle: the whole lifecycle, both halves, at every stage

One covenant and one paying creator, walked through the lifecycle by moving the dates rather than
the clock. At every stage the case asserts BOTH the database state and the exact string the wire
serves, because either alone can be right while the product is wrong.

| Stage | Sort weight | Served string |
|---|---|---|
| Active, three weeks left | 100, unchanged | `active` |
| One hour before expiry | 100, still unchanged | `active` |
| Expired one minute ago | demoted to 0 | `lapsed` |
| Renewed after the lapse | restored to 100 | `active` |

The hour-before-expiry stage is there on purpose. A tier that dropped early would be taking back
time the customer paid for, which is the same defect as never dropping it, pointed the other way.

```
running 11 tests
test db::lifecycle_placement_tests::running_the_evaluation_twice_in_the_same_second_changes_nothing_the_second_time ... ok
test db::lifecycle_placement_tests::an_account_on_another_network_does_not_rank_this_networks_covenant ... ok
test db::lifecycle_placement_tests::placement_and_the_served_string_track_the_window_through_the_whole_lifecycle ... ok
test db::lifecycle_placement_tests::a_legacy_row_with_no_stored_expiry_keeps_its_placement_inside_the_window ... ok
test db::renewal_prompt_tests::the_reasons_not_to_prompt_are_told_apart ... ok
test db::renewal_prompt_tests::with_the_prompt_turned_off_nothing_is_asked_and_nothing_is_created ... ok
test db::renewal_prompt_tests::paying_again_does_not_switch_the_prompt_back_on ... ok
test db::renewal_prompt_tests::turning_the_prompt_off_changes_no_entitlement ... ok
test db::renewal_prompt_tests::the_prompt_is_on_by_default_including_for_a_wallet_with_no_row ... ok
test placement::tests::the_kill_switch_defaults_to_on_and_only_obvious_spellings_turn_it_off ... ok
test placement::tests::the_schedule_is_a_short_lag_not_a_long_one ... ok

test result: ok. 466 passed; 0 failed; 30 ignored; 0 measured; 0 filtered out
```

Two of those pin edges that would have been silent disasters. An account on another network buys no
placement here, matched on the same address-and-network pair every entitlement read uses. And a
legacy row with a NULL `expires_at` keeps its placement inside its window, measured from the
payment date, rather than being demoted the first time this ever ran.

### Idempotence, proved by running it twice

The dedicated case builds a table with work to do in both directions, runs the evaluation, snapshots
every row, runs it again, and demands the second run report nothing and the table diff to zero.

## The renewal prompt is a setting, and it governs the prompt only

Migration 0010 adds `renewal_prompt_enabled`, NOT NULL DEFAULT 1, so every existing row gets the
same ON a new row gets and no read has to decide what a NULL would mean.

It defaults to ON because a customer whose placement is about to lapse and is never told finds out
by noticing their covenant slipped down a list. The tier is already served with its end date on
`/api/paid-status` precisely so a lapse is never a silent disappearance; the prompt is that same
promise, made in time to act on.

`renewal_prompt_for` reads the setting FIRST and short-circuits, so with the prompt off no window
is inspected and no answer about tiers is produced at all. That ordering is the difference between
a setting and a suggestion.

### The oracle: with the setting off, nothing is asked and nothing is created

The spec asserts more than the absence of a prompt. It captures the whole account record, the
payment count and the event count before and after, and demands they are equal. A setting that
quietly did something else would pass a test that only read its own answer.

Turning it off changes no entitlement: the tier, its dates and its window are byte-identical, and
the entitlement read still resolves the tier that was bought. And a renewal does not switch the
prompt back on, because a payment credits an account and does not overrule a choice the customer
made.

## The oracle: the gate that refuses a promise this code could not keep

Nothing here can charge anyone. A renewal is a prompt: the wallet asks, the person signs, and the
payment follows the same path a first payment does. There is no stored payment method and no
standing authorisation.

This gate is NOT a blocklist and could not be, because the honest copy shipped today contains the
very words a blocklist would ban: "Nothing recurs and nothing auto-charges" says both. The rule
reads what a sentence means. A sentence about renewal or charging that also says it happens by
itself is refused unless it either denies it, or names the person's own action. Both exonerations
change what the sentence claims.

```
ok   [the sentence the phase exists to prevent]: red, exit 1
ok   [a different wording of the same promise]: red, exit 1
ok   [the claim inside a shipped component]: red, exit 1
ok   [the denial shipped today]: green
ok   [a renewal that names the person who approves it]: green
ok   [no shipped surface to scan]: red, exit 2, cannot verify
ok   [flag without value]: red, exit 2, cannot verify
ok   [unknown argument]: red, exit 2, cannot verify
ok   [real tree]: green
SELFTEST PASS: 6 planted claims refused, 3 green cases held, including the denial this repository ships and a renewal that names the person who approves it.

OK: 16 sentence(s) about renewal or charging, every one of them either a denial or naming the person's own action (206 shipped surface(s), 19 prose file(s), 62058 sentence(s) read).
```

The first red is the exact sentence the phase names as the failure to prevent. The second green is
the honest FORM of the same claim, also from the phase: a renewal that says the person approves
each payment is what this product does, and saying so plainly has to stay legal.

On the real tree it judges 16 sentences across 206 shipped surfaces, so its green is not the green
of having read nothing.

And it refused this report. The heading above this section originally described the gate 
using the words it grades, and the gate read that description as the thing being described 
and refused it by file and line. The heading was rewritten. The report was not added to a 
skip list, for the same reason the phase 1 report was not when the price gate refused it: a 
gate a document can opt out of protects nothing.

## The inverted-expectation run

One verdict flipped, expired placement expected to stay at the top, which is the behaviour this
phase removed:

```
failures:
    db::lifecycle_placement_tests::placement_and_the_served_string_track_the_window_through_the_whole_lifecycle

test result: FAILED. 465 passed; 1 failed; 30 ignored; 0 measured; 0 filtered out
```

Exactly one failure, naming its own case. Reverted byte for byte, and green again at 466.

## The scheduled task, and what it cannot do

`placement::spawn` runs the reconciliation every fifteen minutes after a short start delay.

It signs nothing and moves no funds, and that is structural rather than a promise: it holds no key,
never speaks to the node, and every statement it runs is an UPDATE of a sort weight. The standing
rule for this repository is that nothing scheduled ever signs a mainnet transaction, and a
scheduled job this close to the money path has to be obviously incapable of it rather than merely
trusted.

Fifteen minutes is the lag a lapsed covenant keeps its position for. The string a customer is
served does not wait for the tick at all.

The kill switch defaults to ON and only the plainly-off spellings turn it off, pinned by a test: a
task whose absence is itself a defect must not be disabled by a typo in an environment variable.

## What phase 3 did NOT do, and one of these is a deliberate stop

- **The user-facing one-tap renewal control is NOT here.** The phase deliverable names it, and
  precondition 2 of this track says the owner approves the terms clause BEFORE any subscribe
  control merges. A renewal prompt is a control that leads to a payment. So the mechanism, the
  setting and the specs landed, and the control itself belongs to phase 4, which is where the
  track puts the subscribe/renew UI and terms anyway. This is a stop, not an omission.
- **No price was set or edited.** Still an owner action, still blocking phase 4.
- **The account key was not changed.** Same asymmetry recorded in phase 2, still the owner's call.
- **Nothing was made to go dark on lapse.** The owner's recorded default is that published work
  stays up and placement drops, and that is exactly what was built. The other option remains
  available and undone.
