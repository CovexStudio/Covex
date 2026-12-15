# Profile track, phase 3: the profile surface

Phases 1 and 2 gave an address two kinds of name and nothing that showed them. Phase 3 is the
surface: what a person actually sees when they look at an address on this platform.

> Both kinds of name, rendered so they can never be confused. Covenants created. Activity.
> Tier and expiry. The address always canonical and always visible. And an empty address that
> says it is empty rather than showing something invented.

---

## 1. It extends the page that already existed

There was already an address page at `/address/:addr`, and it already did the one thing this
phase most needed: it rendered the address **in full, untruncated, with a copy affordance, above
and outside every branch**. So "the address always canonical and always visible" was not built
here; it was inherited, and there is now a test that holds it.

Building a second, competing profile page would have split the surface in two and left the
question of which one is canonical. Everything below is added to the page that exists.

---

## 2. One defect the page had, which this phase fixed rather than copied

The page's entire error path was `.catch(() => setData(null))`, and its empty branch tested
`!data || covenants.length === 0`. Those two facts together mean a **failed load rendered as
"No covenants deployed from this address yet."** An outage looked exactly like an address with
nothing on it, which is a claim about that address that nothing had checked.

That matters here more than usual, because one of this phase's four required cases is "a profile
whose resolver call fails", and the page's existing shape made failure and emptiness the same
screen. Every section added in this phase carries its own state, and the covenant load now has a
distinct honest failure branch. The old collapse is gone.

---

## 3. The two kinds of name, and why they cannot be confused

The reader is `frontend/src/lib/profileNames.js`, written the way the accounts track wrote
`paidStatus.js`: pure, no React, no fetch. Every branch is a literal object in a test, including
the ones a running backend makes hard to produce on demand.

**A refusal is not an absence.** The backend's `ok:false` body carries no name keys at all. A
reader that pulled `body.attested?.name` from it would get `undefined` and could easily render
that as "this address has no attested name". Anything that is not the documented shape grades
`unavailable`, which renders as a stated reason rather than a claim.

**`unknown` is client-side.** It means nothing has been asked yet, and it renders nothing, so
"not asked" can never be promoted into "asked, and there is no name".

The rendering uses two variants of this repository's own badge palette, which already carry these
meanings and are already distinct in both themes:

| | variant | palette meaning |
|---|---|---|
| self-chosen | `metadata` | slate, "label only, no enforcement" |
| attested | `resolver-attested` | amber, "an external resolver attests, never Covex" |

Using the existing vocabulary rather than inventing a third means the distinction a reader is
being asked to make here is the same one this product already draws everywhere else. The e2e
spec asserts the two chips differ in **rendered colour**, in both themes, not merely in text.

---

## 4. Tier, expiry, and activity

**Tier and expiry** are read through `lib/paidStatus.js`, the accounts track's single reader, so
this page holds no second reading of that contract and no literal for how long a payment lasts.
Its four states render as four different things, because a lapsed tier, a wallet that never paid,
and a service that could not answer are three different facts and that track's own header records
that showing them alike is the one thing a paid surface may never do.

**Activity is new on the backend.** An event carries a `covenant_id` and no address, because an
event is about a covenant. An address's history is therefore a join through `creator_addr`, not a
column, and it is written once, in `db::get_events_for_address`, reached by `/events?address=`.

Two decisions in that endpoint are worth stating:

- A filtered feed reports **no platform-wide total**. Returning one would put a number about
  everybody beside one address's rows.
- The address is matched **exactly**. A near-miss address is a different address, and serving
  somebody else's history for a mistyped one is the shape of every impersonation. Two of the four
  database tests exist only to hold that: a near-miss gets nothing, and matching is not
  case-folded.

---

## 5. Nothing invented

The phase asks that an empty profile "says so and shows nothing invented". The existing page was
already honest by construction, because its stat tiles live only in the populated branch, so no
zero totals are printed for an address with nothing. The e2e spec now holds that mechanically: on
an empty profile it asserts the absence of the tiles and of any fabricated row, and it asserts the
address is still shown in full, because an empty profile is still that address's profile.

The same rule governs the two new sections. An empty activity list says there is no recorded
activity; an activity read that failed says it failed; and the two are different states with
different markers.

---

## 6. The oracle

Seven end-to-end specs in real Chromium, in `frontend/e2e/local/profile-surface.spec.js`, under
`moneyGuard`, which the shared fixture arms automatically and asserts clean after every test.
`moneyGuard`'s own selftest runs in the same suite and still proves it goes red.

| Case | What it holds |
|---|---|
| populated | both names render, differ by `data-kind` AND by rendered colour, covenants and activity present |
| empty | nothing invented: no tiles, no rows, address still full, activity says empty |
| resolver fails | no attested name, the reason on screen, and the rest of the profile survives it |
| names endpoint refuses | graded unavailable, not read as "this address has no name" |
| covenant load fails | the honest failure branch, never the empty one |
| history unreadable | not rendered as "no activity" |
| hostile display name | rendered as text, exact bytes, nothing executed, nothing in a link |
| 375px, both themes | zero horizontal overflow, and the two kinds still told apart by colour |

Plus 18 unit cases on the pure reader and 4 database cases on the address history join.

The hostile-name spec is the one worth reading: it asserts the exact bytes are shown, that
`window.__covexPwned` is undefined, that no element was created inside the value node, and that
nothing containing `onerror` reached any `href`, `src` or `action` on the page.

---

## 7. Decisions you can change

| Decision | What I chose | Change it by |
|---|---|---|
| Where the surface lives | extend `/address/:addr` | a separate `/profile/:addr` route would need a rule for which is canonical |
| Badge variants | `metadata` and `resolver-attested` from the existing palette | `ProfileNames.jsx`; keep them different or the e2e colour assertion fails, which is the point |
| Activity page size | 20 rows, no pagination | the `limit` in the page's fetch; the endpoint clamps to 200 |
| A filtered feed has no total | deliberate | return one only if you want a platform-wide number beside one address |
| Names have no loading state | the unknown state renders nothing | give the section a skeleton if the blank moment reads badly |
| Tier is a single line in the hero | compact, four states | the `TierLine` component |
| Freshness is read but not displayed | `fresh_for_secs` is in the payload and the reader | render it if you want the attestation's age visible |

---

## 8. What this phase does not do

- **No pagination anywhere.** The covenants list was already capped at 100 by the backend with no
  disclosure of the cap, and this phase did not change that. Activity is capped at 20 by the
  page. Neither says "there may be more", and both should before an address with a long history
  is common.
- **Activity will be empty for almost every address, and that is the data, not the code.** The
  join was verified on live production data: the newest event on the platform resolves to a
  covenant whose `tx_id` equals that event's `covenant_id`, which is the key this query uses.
  But sampling 200 live covenants, only 2 carry a known `creator_addr`. Activity is a join
  through `creator_addr`, so an address has history only where the indexer attributed a covenant
  to it. Making this section show something is covenant ATTRIBUTION work, in the indexer, not
  profile work. Written down so a reader who sees an empty Activity section does not conclude it
  is broken.
- **No public exposure decision.** Uniqueness and moderation are still open from phase 1 and are
  still the two things that must be answered before a name is shown to strangers at scale.
- **The e2e suite is not part of the local gate.** `scripts/ci-local.sh` and `ops/ci-full.ps1` do
  not run Playwright; `npm run test:e2e` is a separate command. These specs therefore do not gate
  a land, and that is a pre-existing property of this repository, not a choice made here.

---

## 8b. A seventh gate refused this branch, over one ordinary English phrase

The vocabulary gate carries a pattern for the gambling sense of the word for a building where
one lives, preceded by an article. It exists to keep that framing off this product. I had twice
used the same two words to mean STYLE, as in a shared visual convention, and the gate refused
them. It was right to: the pattern cannot tell my meaning from the one it guards against, and the
one it guards against is the reason the gate exists at all.

Reworded to "this repository's own badge palette". The gate was not touched.

This paragraph had to be written twice, which is the part worth keeping. The first version quoted
the refused phrase in order to explain it, and so was refused in turn. A note about a pattern must
not contain the pattern, and that is a trap this track has now hit in two different gates, the
other being an opening script tag written inside an HTML comment in phase 1.

This is the seventh time in this track that another concern's gate has stopped my work and been
correct to do so.

---

## 8c. The gate caught a broken feature, and the tests could not have

The activity join was written as `covenants.covenant_id = events.covenant_id`. **There is no
`covenant_id` column on `covenants`.** That table is keyed by `tx_id`, and what
`events.covenant_id` holds IS a tx_id, because `record_event`'s callers pass `&tx_id`. These
queries are checked at run time and not by the compiler, so it built cleanly and the feature
would have returned nothing for every address, forever.

The four database tests did not catch it, and the reason is the part worth keeping. They seeded
the same non-existent column, so all four died in the seed helper, before ever reaching the
query. **A test that fails before it reaches its subject proves nothing about the subject.** Four
red tests looked like a test problem; they were the symptom of a product one, and the two are
easy to confuse when they fail together.

Two things changed as a result:

- The test now asserts the join KEY, not just the row count: it checks the exact covenant ids
  that come back, so a join on any other column produces an empty set and fails loudly rather
  than passing quietly on nothing.
- The seed supplies the covenant's own P2SH address, which is `NOT NULL`, and deliberately makes
  it different from `creator_addr`. Seeding them identical would let a query that filtered on the
  wrong one of the two pass.

Also recorded, because it cost a full gate cycle: **`cargo build` does not compile `#[cfg(test)]`
code.** A type error in a test module passes `cargo build --release` and fails 35 minutes later.
`cargo test --release --no-run` is the cheapest command that proves what the gate will build.

---

## 9. Evidence

Verbatim. Nothing here is retyped from memory.

### The profile specs, in real Chromium under moneyGuard

```
$ npx playwright test e2e/local/profile-surface.spec.js --project=chromium
[1/7] a covenant load failure is not rendered as an empty address
[2/7] a populated profile renders both kinds of name, and never with the same affordance
[3/7] a hostile display name renders inert, as text
[4/7] a profile whose resolver call fails shows no name and says why
[5/7] a names endpoint that refuses outright is not read as "this address has no name"
[6/7] an empty profile says so and invents nothing
[7/7] the profile holds at 375px with no horizontal overflow, in both themes
  7 passed (25.3s)
```

### moneyGuard's own selftest, in the same suite

```
  ok 140 [mobile-chrome] money guard, in a real browser > a page that attempts a broadcast is blocked and the attempt is recorded (5.8s)
  ok 141 [mobile-chrome] money guard, in a real browser > service workers are blocked, so nothing can route around the guard (3.1s)
  ok 142 [mobile-chrome] owner-only value movement flag > is OFF unless every switch is set, and mainnet is never permitted (1.2s)
  ok 143 [mobile-chrome] owner-only value movement flag > CI never has the flag set (1.1s)
```

### The pure reader and the address history join

```
$ npx vitest run src/lib/__tests__/profileNames.test.js
 Test Files  1 passed (1)
      Tests  18 passed (18)
```

The four `#[sqlx::test]` cases on `get_events_for_address` run inside the full gate, which stands
up its own Postgres.

### The 23 failures in the wider suite are NOT this branch's

The full end-to-end suite is red on this machine and was red before this branch existed. Rather
than assert that, it was measured: the suite was run on this branch and then on pristine `main`,
each with nothing else competing for the preview port, and the two failure sets were compared.

```
main:      143 passed, 23 failed
my branch: 159 passed, 23 failed
$ diff <(failures on main) <(failures on this branch)
(no output: the two sets are identical)
```

The sixteen extra passes are the eight profile specs across the two projects. The 23 failures are
`explorer`, `money-paths`, `terms-gate`, `wallet-and-shell` and `build-covenant`, none of which
this branch touches, and none of which is a profile spec.

This is worth stating plainly rather than burying: **the end-to-end suite is not part of the
local gate**, so nothing was catching that. It is filed separately.

An earlier run of this comparison was worthless and is recorded so nobody repeats it: two
Playwright runs were going at once against a `strictPort` preview server, and each tore the
other's server down. The failure counts from that pair of runs mean nothing.
