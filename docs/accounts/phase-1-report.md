# Accounts - phase 1 report (three-way account resolution and the price-claim gate)

Phase 1 of the account-and-money track has two halves and they are unrelated except that both
are preconditions for taking money. The first is a read that stops collapsing "we have never
seen this wallet" into "this wallet is on the free tier". The second is a gate that refuses a
price claim which does not add up, and refuses a price typed into a shipped surface at all.

This report carries the oracle output verbatim, per the phase discipline. Nothing here changes
runtime behaviour for an existing caller: the new read is additive, and the gate is a check.

## What landed

- `backend/src/db.rs` - `AccountRecord`, `AccountRow`, `FREE_TIER` and `get_account_record`,
  inserted after `get_account_tier`, plus a `mod account_record_tests` of five
  `#[sqlx::test]` cases. The read reports the row and decides nothing.
- `scripts/check-price-claims.mjs` - the price-claim gate. Two rules, no blocklist.
- `scripts/check-price-claims.selftest.sh` - six planted refusals and two greens, run
  verifier-first.
- `scripts/ci-local.sh` - one line, the selftest and then the gate, after the accounts
  lifecycle line.
- `frontend/src/pages/WhatIsKaspa.jsx` - the gate's first real find, described below.

## Half one: the read that keeps four situations apart

### What was collapsed

Every entitlement read in this crate answers one question, "what may this wallet do right now",
and each of them treats four different situations as the same situation:

| Situation | `get_paid_tier_status` | `get_account_tier` |
|---|---|---|
| no row at all | `Free` | `"FREE"` |
| a row whose tier is the free tier | `Free` | `"FREE"` |
| a row that was deactivated (`is_active = 0`) | `Free` | `"FREE"` |
| a row that exists on another network | `Free` | `"FREE"` |

That is the right answer for entitlement and the wrong one for anything a person reads. "We have
never seen this wallet" and "this wallet has an account and it is on the free tier" are different
sentences, and only the second one can be followed by a date. Phases 3 and 4 need to say which
one is true; today nothing in the crate can tell them apart.

### What the new read does and does not do

`get_account_record` returns `Absent`, `Free(row)` or `Paid(row)`. It is deliberately
UNFILTERED on `is_active`, unlike every entitlement read, because a deactivated row is a row
that exists and reporting it as absent is exactly the collapse being removed.

It decides nothing. No validity window is applied, the payments-table fallback is not consulted,
and no existing caller changes behaviour because this exists. Entitlement remains
`get_paid_tier_status`'s job.

Two fields on `AccountRow` are worth reading carefully:

- `stored_expires_at` is the `expires_at` COLUMN. Nothing in this crate writes it and nothing
  reads it, so on every row the upgrade path creates it is `None`. It is surfaced so a caller
  can see that for itself rather than take a document's word for it.
- `derived_expires_at` is arithmetic: `paid_at + PAID_TIER_VALIDITY_SECS`, computed the way the
  entitlement read computes it. It is NOT a claim that the tier is still in force.

### The network trap the type documents

Rows are keyed on the ADDRESS ALONE (`ON CONFLICT (address)` in `upgrade_account_exec`) while
every read filters address AND network. So a row created on one network reads as absent on
another even though a second row for that address cannot be created. That asymmetry is in the
schema, not in this change; the doc comment on `AccountRecord::Absent` states it so the next
reader does not have to rediscover it.

### The oracle: five cases, each asserting both halves

Each case drives one of the four collapsed situations and asserts BOTH what the new read says
and what the entitlement read still says for the same row. The second half is the proof that
adding this read changed nothing, and it is what makes the collapse visible rather than merely
described.

Run against a real Postgres 18, release profile, one `#[sqlx::test]` database per case:

```
running 5 tests
test db::account_record_tests::a_deactivated_row_exists_and_is_not_absent ... ok
test db::account_record_tests::a_paid_row_reports_its_tier_and_a_derived_expiry ... ok
test db::account_record_tests::a_row_on_another_network_reads_as_absent_here ... ok
test db::account_record_tests::a_row_without_a_payment_date_derives_no_expiry ... ok
test db::account_record_tests::absent_and_a_free_row_are_different_answers ... ok

test result: ok. 5 passed; 0 failed; 0 ignored; 0 measured; 467 filtered out; finished in 11.05s
```

Five ran; five is the count this module defines. The number is stated rather than left to the
word "ok", because a filtered-out suite reports ok too and this repository has been bitten by
exactly that.

## Half two: the price-claim gate

### The two rules, and why neither is a list

There is no list of forbidden figures anywhere in `check-price-claims.mjs`, because a gate that
knows one wrong number only ever catches that number.

**Rule 1, arithmetic.** Wherever a percentage and two money amounts of the same currency are
stated within a three-line window, the gate COMPUTES whether they agree: the smaller amount must
be the larger one reduced by that percentage, and it reports the sum it did.

Worked through, with the currency word deliberately left off so this paragraph does not itself
become a claim the gate has to grade: a list price of 50 reduced by 60 percent is 20, so that
pairing agrees and passes. The same list price reduced by 67 percent is 16.50, which is not 20,
so that pairing is refused. The gate reaches both answers by dividing, having been told neither
figure.

**Rule 2, no price literal in a shipped surface.** A price a customer reads must be the price the
server charges, so it has to arrive from the priced API and be rendered. A currency amount typed
into a component, in a context that presents it as a price, is a second copy of a number that
lives in the pricing file and is free to drift from what the payment verifier credits. That drift
is not hypothetical here.

The scopes differ on purpose. Rule 2 applies to the shipped interface. Rule 1 applies to
everything scanned, prose included: a document may quote a figure, and whatever it quotes has to
add up.

### What is not scanned, and why

The pricing file itself and the module that reads it are where prices are SUPPOSED to live, so
they are skipped by name. Test fixtures state deliberately wrong figures to prove other gates.
The gate and its selftest quote example claims in their own comments.

The price-context test is deliberately narrow. A liability cap in the terms, or an amount in a
sentence about something else, is not a price claim, and a gate that reddens on those would be
switched off within the week.

### The oracle: the arithmetic proven on two percentages the gate does not know

The selftest plants the four cases the phase demands. The third one matters most: it is a
DIFFERENT percentage, against a different pair, and nothing in the gate knows either figure.

```
=== bash scripts/check-price-claims.selftest.sh ===
ok   [the retired discount figure beside a price pair]: red, exit 1
ok   [a price literal typed into a shipped component]: red, exit 1
ok   [a percentage that does not match its own pair]: red, exit 1
ok   [a correct pair]: green
ok   [no shipped surface to scan]: red, exit 2, cannot verify
ok   [flag without value]: red, exit 2, cannot verify
ok   [unknown argument]: red, exit 2, cannot verify
ok   [real tree]: green
SELFTEST PASS: 6 planted claims refused, 2 green cases held, and the arithmetic rule was proven on two different percentages neither of which this gate knows.
selftest exit 0

=== node scripts/check-price-claims.mjs ===
OK: 0 percentage-and-price claim(s) computed and consistent; no shipped surface states a price literal (206 shipped surface(s), 18 prose file(s), 72 window(s) carrying a money amount).
gate exit 0
```

Read that green honestly. Rule 1 graded ZERO claims in the real tree, because the tree states no
percentage-and-price pair yet; the subscribe copy that will state one is phase 4's work. Rule 2
is not vacuous: it read 206 shipped surfaces and inspected 72 windows that carry a money amount.
The gate is armed for phase 4 and is already load-bearing for rule 2 today.

### The gate's first real find

Two paragraphs on the "What is Kaspa" page stated a tier price as a hard literal:

- "A single tier payment (1 KAS, every tier)"
- "The single tier payment (1 KAS, the same for BUILDER, PRO and MAX)"

**Both figures were correct on the day they were removed**, and saying otherwise would be the
easier story rather than the true one. The live pricing page, which renders from the priced API,
serves that same figure for all three tiers today. So this was not a page telling customers a
false price. It was a second copy of a true one.

That is the whole of rule 2's case. The price in question is a blocking owner edit on this very
track: the moment the owner sets the real tier price in the pricing file, the pricing page follows
it and these two paragraphs do not, because nothing connects them to it. The page would then state
a price the payment verifier does not credit, on a page nobody thinks of as a pricing page, and
no gate anywhere would have noticed. Both now point at the pricing page instead of typing an
amount.

### The gate's second real find was this report

The first draft of the section above explained rule 1 by writing the false pairing out in full,
currency word and all. The gate read that draft as prose it must grade, did the division, and
refused it by file and line. That is the correct outcome and it is recorded here rather than
worked around: the fix was to rewrite the paragraph, not to add the report to the skip list. A
gate that a document can opt out of protects nothing.

## What phase 1 did NOT do

- **No price was set or edited.** The tier price in KAS is an owner edit to the pricing file and
  a blocking precondition of this track. An agent never edits a price.
- **No subscribe control, no terms copy.** Both are phase 4 and both are gated on owner approval.
- **No caller was switched to the new read.** `get_account_record` has tests and no production
  caller yet. Phase 3 is where the state a person reads gets served from it.
- **Rule 1 has graded no real claim yet.** Stated plainly above rather than hidden behind the
  word "green".

## What phase 2 needs from this

Phase 2 proves the payment-to-tier path against real Postgres, fail-closed, covering both
crediting routes. It needs `get_account_record` to tell an absent row from a free row when it
asserts what a payment CREATED, because "the row is free" and "there is no row" are different
preconditions and the entitlement read cannot distinguish them.
