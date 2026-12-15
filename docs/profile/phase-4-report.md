# Profile track, phase 4: names are public by address, and the policy that makes that safe

Phases 1 to 3 gave an address a self-chosen name, an attested `.kas` name, and a page that shows
both. Every one of those phases shipped `GET /api/profile/{address}/names` unauthenticated, for
any address, while the exposure policy still classified the stored name as customer-private and
said it was "not public until that track's public-exposure phase". Phase 4 is that phase.

> The owner ratified names as PUBLIC BY ADDRESS. This phase records the decision where the
> exposure budget reads it, and adds the four controls a public name needs: one holder per name,
> a reserved list, an operator deny list, and an emergency brake. Plus the takedown path, which is
> a script that refuses to say a name is gone until the live service stops serving it.

Nothing here changes what a name IS. A name is still a label beside the address, never a payment
destination, never resolved back into an address. The address is still the only canonical
identifier.

---

## 1. What was already true, and what this phase changes

| | before phase 4 | after |
|---|---|---|
| `GET /profile/{address}/names` | unauthenticated, any address (since phase 1) | the same, by decision, closable by the brake |
| exposure policy, `address-profiles-name` | `customer-private`, "not public until ..." | `public-chain-derived`, `public_via: site`, the route named in the rule |
| two addresses, one name | allowed; 0009 refused uniqueness on purpose | refused: one holder per name KEY (migration 0013) |
| `Covex Support`, `Admin`, `0fficial` | allowed by the character policy | refused as reserved |
| an operator wanting a name gone | raw SQL, nothing to prove it worked | `deploy/takedown-display-name.sh`, exit 0 only when the live service confirms |
| an operator wanting an address stopped | nothing | `COVEX_DISPLAY_NAME_DENY_ADDRESSES` |
| an operator wanting every name hidden NOW | nothing short of a deploy | `COVEX_PROFILE_NAMES_PUBLIC=0` |

The budget's totals moved by exactly the two columns reclassified: customer-private 39 to 37,
public-chain-derived 56 to 58, readable-but-unserved 43 to 41. The `address-attestations-claim`
rule stays customer-private, and its text now says why phase 4 did not move it: what is public is
the resolver's live answer, never the stored row.

---

## 2. One holder per name: migration 0013 reverses a choice 0009 made

`0009_address_display_name.sql` said, under what the table deliberately does not carry: no
uniqueness on `display_name`, because it "would turn the first write into a land grab and invite
squatting on names that look like this product". Both halves are answered now. Squatting on
product-like names is closed by the reserved list (section 3), which refuses those names before
any write. The land grab is the point once names are public: a public name is only worth having
if nobody else can wear a copy of it. The migration header says all of this in its own words, so
the reversal is explained where the next reader of 0009 will look.

**What is unique is the key, not the string.** Two names that differ only in letter case, spaces,
full stops, hyphens or underscores are the same name to a reader, so they are the same name here.
The index is:

```sql
CREATE UNIQUE INDEX IF NOT EXISTS address_profiles_name_key_uidx
    ON app.address_profiles (translate(lower(display_name), ' ._-', ''));
```

and `display_name::name_key` is that expression in Rust. The two are held together by a
database test, `the_rust_key_is_the_index_expression`, which runs the SQL expression and the Rust
function over the same corpus and then reads `pg_indexes` to check that the index exists under
the documented name, is unique, and is over that expression. Change either side alone and the
test names the string that split them. The stored value is still exactly what the person typed;
the key is a comparison form and is never stored or rendered.

**What a collision looks like.** The store is unchanged: `INSERT ... ON CONFLICT (address) DO
UPDATE`. When the row being written would give a second address a key that is already held, the
index refuses with SQLSTATE 23505 naming `address_profiles_name_key_uidx`. `db::is_name_collision`
matches on both the code AND the constraint name, so a unique violation on the primary key, a NOT
NULL violation, or a lost connection are all still outages and are never reported as "somebody
has that name". The handler answers:

> That name is already held by another address. Choose a different one.

It does not say who holds it. Finding that out would be the name-to-address lookup this track has
refused to build since phase 1, and a collision message is not a reason to build it.

**Re-setting your own name is not a collision.** `ON CONFLICT (address)` updates the row that
already holds the key, so `Alice` may become `alice` or `A.L.I.C.E` for the same address without
touching the index. `an_address_may_re_set_its_own_name_in_any_spelling` holds that.

**Clearing frees the key.** Clearing deletes the row; `clearing_frees_the_key` proves the next
address to ask gets the name, and that the previous holder is then the one refused. That is the
test that shows the index sees the DELETE and not only the INSERT.

**A pre-existing collision is a NAMED refusal, raised before the migrator.** `CREATE UNIQUE INDEX`
fails if two rows already share a key, and 0013 is applied at boot, so such a database refuses to
start. The owner runs a pre-check before landing, but the check and the deploy are not one act: a
stranger with two wallets can set `Alice` on one and `alice` on the other in the window between
them. `db::guard_display_name_key_collisions` runs ahead of the migrator and turns that into a
sentence:

> migration 0013 refused: a display-name key is held by more than one address

with a hint carrying the query to run. The pre-check, which is the same query and is safe to run
at any time:

```sql
SELECT translate(lower(display_name), ' ._-', ''), count(*)
  FROM app.address_profiles GROUP BY 1 HAVING count(*) > 1;
```

It must print no rows. If it prints any, take down all but one holder of each key with
`deploy/takedown-display-name.sh` and run it again.

**Why the guard is not inside 0013, which is where it belongs.** sqlx records a checksum per
applied migration and refuses to start when a file's bytes change
(`MigrateError::VersionMismatch`, sqlx-core 0.8.6 `run_direct`). 0013 is already applied in
production, so editing that file, even its comments, would stop the backend booting on its next
restart: the fix would cause the outage it prevents. A new migration cannot take its place
either, because migrations run in version order and any number above 13 runs AFTER the index it
is supposed to precede, where there is nothing left to catch. The only code that runs before 0013
in a database where 0013 has not run yet is the boot path, before the migrator, which is exactly
where it now is. The population it protects is a database restored from a pre-0013 backup, or a
second deployment (hostile critic 2026-09-07, B1).

---
## 3. Reserved names, the lookalike fold, and the attested suffix

The character policy from phase 1 admits ASCII letters, digits, space, hyphen, underscore and full
stop. `Covex Support` is made of nothing else, and it is exactly the name a scammer wants. A
character policy cannot close that; a list can.

`RESERVED_KEYS` in `backend/src/display_name.rs` is the exact list the owner decided: `covex`,
`covexstudio`, `covexteam`, `covexsupport`, `covexadmin`, `covexofficial`, `admin`,
`administrator`, `official`, `support`, `staff`, `team`, `moderator`, `mod`, `treasury`,
`system`, `root`, `owner`, `security`, `help`, `verified`, `bot`, `kaspa`, `kaspafoundation`,
`kns`. A test pins the list literally, so a change to it is a change to a test. On top of the
list, anything whose key CONTAINS `covex` is reserved, wherever it sits: `covexhelp`, `covex2`,
`covexplorer` at the front, and `Official Covex Support`, `Support Covex` and `The Covex Team`
anywhere else. That was a PREFIX rule until 2026-09-07, and those last three were accepted by it
(hostile critic, G1); the cost of the substring rule is stated rather than hidden, because
`my covex` and `not-covex` are refused with them.

A candidate is compared in its `reserved_key_form`: the uniqueness key, then one more fold that
reads the digits people use as letters as those letters (`0` as `o`, `3` as `e`, `5` as `s`) and
treats `i`, `l` and `1` as ONE upright stroke. The fold is applied to BOTH sides, so a reserved
word and every spelling that imitates it land on the same key. So `C0VEX 5upport`, `0fficial`,
`5y5t3m`, `R00t`, `Adm1n`, `Off1cial`, `Ver1fied`, `Secur1ty` and `OfficiaI` (a capital I) are
all refused with:

> That name is reserved.

The fold is deliberately small, and its limits are stated by a test rather than left to be
discovered:

- it is applied to the reserved comparison only, never to uniqueness: `l33t` and `leet` may be
  held by two different addresses;
- `4` and `7` are not folded, so `k4spa` and `supp7rt` are allowed;
- the stroke class is symmetric, so `admin`, `adm1n`, `AdmIn` and `admln` are one key. It was
  one-directional until 2026-09-07 (`1` read as `l`, nothing read as `i`, and a capital `I` was
  only lowercased), which is how `Adm1n`, `Off1cial`, `Ver1fied`, `Secur1ty` and `OfficiaI` were
  all accepted (hostile critic, G3);
- the role list is an exact match per WORD, not a substring match: `supporter`, `teamwork`,
  `admiral`, `rootbeer` and `kaspanaut` are all ordinary names. Only the product's own name is a
  substring rule;
- a reserved word standing as its own separator-split token is refused, so `Support Team`,
  `Treasury Wallet` and `Admin 1` are out. All three were accepted until 2026-09-07 (hostile
  critic, G2), because the role list matched the whole key only. The cost is stated rather than
  hidden: `security-minded` and `team-work` are refused with them. The operator deny list is NOT
  split this way and still matches the whole key.

This is not a confusables table and must not be mistaken for one. It catches the substitutions
that are actually made against a product name; a wider net would swallow ordinary names and be
switched off within a week.

**A self-chosen name may not end in `.kas`.** That is the shape of an ATTESTED name, the kind the
resolver is asked about on every read, and the two kinds are rendered beside each other on the
address page. A typed `alice.kas` would wear the attested shape with nothing behind it, so it is
refused with its own message rather than the reserved one, because it says something true about
the caller's own input and leaks nothing about any list (hostile critic 2026-09-07, G4). The rule
is the four-character suffix on the lowercased name, NOT the key: the key drops full stops, and a
key rule would refuse `Lukas`.

The reserved check runs LAST in `validate_display_name_with`, only on a string the character
policy has already accepted, so the fold is only ever computed over ASCII and the list is never
asked about markup. `display_name.rs` still reads no environment and touches no database: the
operator's list reaches it as a predicate over the key.

---

## 4. The operator deny lists

Two comma-separated variables, both read once at boot:

- `COVEX_DISPLAY_NAME_DENY_ADDRESSES`: an address on it may not SET a name. Both doors refuse it,
  the challenge mint (so it cannot even collect a signature for a change this service will not
  make) and the write, with `This address cannot set a display name.` It may still CLEAR its own
  name: a denial must never trap a name in place. Compared trimmed and case-insensitively.
- `COVEX_DISPLAY_NAME_DENY_NAMES`: a name on it is refused as reserved, in the same words as the
  built-in list, so a caller cannot tell which list refused them. Entries go through
  `reserved_key_form` at boot, so denying `Bad Name` denies `bad-name`, and a spelling with a
  digit is judged by the same documented limits as section 3 (`3` is folded, `4` is not).

All three are read with `env::var_os`, and a value that is not valid UTF-8 is a FATAL boot
refusal naming the variable, never silence. `env::var(..).ok()` returned `None` for both "unset"
and "not text", and `None` here means deny nobody and show every name: one stray byte in a pasted
address switched a refusing control off without a word, and the boot line below would have said
`deny list holds 0 address(es)` while the operator believed otherwise (hostile critic 2026-09-07,
B2). The refusal names the variable and never the value, which is not printable and, for one of
them, is a list of addresses.

"Read once at boot" is literal. `main()` forces both cells right after tracing starts and logs one
line with the brake's position and the two counts, never a value. A change to either list is an
edit to the unit's environment file and a restart, on purpose: the list in force is always the one
on disk, never something exported into one shell. Neither list removes a stored name; that is the
takedown (section 6). The two are meant to be used together, and the order is **deny first, then
take down**.

That order was the other way round until 2026-09-07, and the hostile critic (T3) was right about
what it cost. Taking down first empties the row while the deny list is still not in force, because
it is read at boot and the backend has not restarted yet, so the address can set the same name
again in that window with a fresh signature and the owner has to do the whole thing twice.
Denying first closes the door before the room is emptied. The only cost of the new order is that
the holder briefly cannot change their own name, which is the state the owner is heading for
anyway. `deploy/takedown-display-name.sh` now reads
`COVEX_DISPLAY_NAME_DENY_ADDRESSES` out of the backend's environment file before it deletes
anything and warns, by name, when the address is not on it; that reading is advisory and never
moves the exit code, because what the script grades is whether the name is still served.

---
## 5. The emergency brake

`COVEX_PROFILE_NAMES_PUBLIC`, read once at boot. Absent, blank, or anything but `0` means names
are shown. Exactly `0` (after trimming) closes the public route: `GET /profile/{address}/names`
answers, for every address, before it has even looked at the input,

```json
{"ok":false,"error":"Names are not being shown just now."}
```

and serves no name of either kind. Nothing is deleted, setting and clearing keep working, and
removing the line (or setting it to anything else) and restarting brings every name back.

Only that one value pulls the brake. A brake that a typo in an unrelated word could pull would be
pulled by accident, and `the_names_brake_is_on_only_when_the_value_is_exactly_zero` holds the
table: absent, blank, `1`, `true`, `false`, `off` and `00` all leave names showing.

The address page needed no change for this. Phase 3's reader (`frontend/src/lib/profileNames.js`,
rule 1) grades any `ok:false` body as `unavailable` and renders the stated reason, never "this
address has no name". That is the shape the brake relies on, and it was built for exactly this.

---

## 6. Takedown: a script that refuses to lie

`deploy/takedown-display-name.sh <address> [--attestation]`, run by the owner, by hand, on the
box. In order, stopping at the first failure:

1. prints the row as it stands, so the terminal shows what was removed;
2. deletes it, under `ON_ERROR_STOP`, inside one transaction (`--attestation` also removes the
   `.kas` claim; without it the claim is left alone, because an attested name is the resolver's
   answer and removing the pointer is a separate decision);
3. re-selects and demands zero rows;
4. asks the live service on loopback for the address's names and demands `self_chosen.name`
   null (and `attested.name` null with `--attestation`).

Step 4 is the one that matters. A row can be gone while a copy is still being served, and a
takedown that stops at the database has not taken anything down. Today nothing caches the
self-chosen name (Postgres per request, no `proxy_cache` in nginx, `no-store` at the edge), so
step 4 passes at once; it exists so that the day something does cache it, the script goes red
instead of green.

Exit codes follow AGENTS.md rule 7: `0` removed and confirmed unserved; `1` the delete was
refused, rows remain, or the service still serves the name; `2` could not check (bad address,
tool missing, service unreachable, or the service refused to answer, which is what the brake
makes it do, and a refusal proves nothing either way). The address reaches SQL only as a psql
variable, never interpolated into the statement, and anything that is not `kaspa:` followed by
lowercase letters and digits is refused before psql is looked up.

`deploy/takedown-display-name.selftest.sh` proves every one of those paths with stand-in `sudo`,
`psql` and `curl` on PATH: twelve runs, twenty-nine demands, including a psql that refuses the
DELETE (exit 1, and nothing after it runs), a service that still serves the name after the delete
(exit 1), the brake (exit 2, never 0), an unreachable service (exit 2), and an address carrying a
quote (exit 2, psql never called). It is wired into `scripts/ci-local.sh` beside the other deploy
selftests. The owner's step-by-step runbook for all of this lives outside the repository, beside
the other owner runbooks.

---
## 7. Before this lands: the one check the owner must run

sqlx applies `0013` at boot, and `CREATE UNIQUE INDEX` fails if two rows already share a key,
which would stop the service from starting. So, on the box, before the branch lands:

```sql
select translate(lower(display_name),' ._-',''), count(*)
  from app.address_profiles
 group by 1
having count(*) > 1;
```

It must print no rows. If it prints any, each row is a key held by more than one address: take
down all but one holder of each (section 6; the owner decides who keeps it), run the check again,
and only then land.

Nothing else is needed at deploy time. The deny lists and the brake are absent by default, which
means nobody denied and names shown, and the boot log line says so.

---

## 8. Decisions you can change

- **The reserved list.** `RESERVED_KEYS` in `backend/src/display_name.rs`, pinned by
  `every_reserved_key_is_refused_in_its_plain_spelling`. Adding or removing a word is one line in
  each. The prefix rule is `RESERVED_PREFIX`.
- **The digit fold.** Four swaps in `fold_digits`, with its limits stated by
  `the_digit_fold_is_the_four_documented_swaps_and_no_more`. Widening it is cheap; the cost is in
  ordinary names it would start refusing, which is why it is four and not a table.
- **What the key ignores.** `KEY_IGNORED_CHARS` and the `translate` in 0013 must change together,
  and a new migration is needed for the index; `the_rust_key_is_the_index_expression` refuses the
  half-change.
- **The attested claim's class.** Left customer-private on purpose (section 1). Reclassifying it
  is a one-rule edit to `docs/admin-console/exposure-policy.json` and a regeneration.

---

## 9. What this phase does not do

- **No name-to-address lookup.** Still refused. A collision says another address holds the name,
  and nothing more.
- **No confusables table, no Unicode.** The character policy admits ASCII only, so the whole
  homoglyph problem stays outside the door; the four digit swaps are the entire fold.
- **No live toggle.** Deny lists and brake need a restart. That is the design, not a gap.
- **No cache to invalidate.** Nothing caches the self-chosen name; the takedown's live re-read
  is how that stays true rather than assumed.
- **No automatic de-duplication of existing names.** The pre-check in section 7 is the owner's,
  and the choice of who keeps a contested name is the owner's.
- **No client change in this repository.** Nothing under `frontend/src` calls the name-challenge
  or display-name routes; the wallet is the signer, and the setter, wherever it runs, receives the
  three new messages in the backend's `error` field, the same field every earlier refusal already
  arrives in.

---

## 10. Evidence

Every gate below was run on this branch, on 2026-09-07, with the stable toolchain (rustc 1.95.0)
against a `postgres:18` container on port 5444, and the output is pasted as printed.

### Backend: format, lint, tests

```
$ cargo +stable fmt --all --check
FMT EXIT: 0

$ cargo +stable clippy --release -- -D warnings
    Finished `release` profile [optimized] target(s) in 29.02s
CLIPPY PLAIN EXIT: 0

$ cargo +stable test --release        (DATABASE_URL=postgresql://...@127.0.0.1:5444/covex_test)
     Running unittests src\main.rs
test result: ok. 557 passed; 0 failed; 30 ignored; 0 measured; 0 filtered out; finished in 27.24s
     Running tests\boot_refusal.rs
test result: ok. 7 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.69s
TEST EXIT: 0
```

The 30 ignored are the mainnet on-chain covenant tests, which only a human at the TUI runs. The
sixteen cases this phase added, every one of them in that run:

```
test db::address_profile_tests::the_rust_key_is_the_index_expression ... ok
test db::address_profile_tests::a_name_key_is_held_by_one_address ... ok
test db::address_profile_tests::an_address_may_re_set_its_own_name_in_any_spelling ... ok
test db::address_profile_tests::clearing_frees_the_key ... ok
test db::address_profile_tests::an_unrelated_failure_is_not_a_collision ... ok
test display_name::tests::every_reserved_key_is_refused_in_its_plain_spelling ... ok
test display_name::tests::reserved_names_are_refused_in_every_spelling_the_folds_cover ... ok
test display_name::tests::the_product_name_is_reserved_as_a_prefix ... ok
test display_name::tests::names_that_merely_contain_a_reserved_word_are_allowed ... ok
test display_name::tests::the_digit_fold_is_the_four_documented_swaps_and_no_more ... ok
test display_name::tests::the_operator_predicate_refuses_on_the_folded_key_and_only_then ... ok
test names_payload_tests::the_intent_is_the_policy_output_not_the_raw_input ... ok
test names_payload_tests::the_deny_list_is_parsed_and_compared_in_folded_form ... ok
test names_payload_tests::an_absent_or_blank_deny_list_denies_nothing ... ok
test names_payload_tests::the_names_brake_is_on_only_when_the_value_is_exactly_zero ... ok
test names_payload_tests::a_blank_submission_is_never_a_set_attempt ... ok
```

(Three more, `the_key_ignores_case_spaces_and_the_three_punctuation_marks`,
`spellings_of_one_name_share_a_key_and_different_names_do_not` and
`an_accepted_name_always_has_a_non_empty_key`, are in the same 557.)

### Clippy over every target is red, and not because of this phase

```
$ cargo +stable clippy --release --all-targets -- -D warnings
error: could not compile `covex-backend` (bin "covex-backend" test) due to 22 previous errors
CLIPPY ALL-TARGETS EXIT: 101
```

The 22 are in the TEST target only, which is why the invocation AGENTS.md prescribes (without
`--all-targets`) is green: `doc_lazy_continuation` and `doc_overindented_list_items` in
`src/wallet_covenant_fixture.rs` and `covenant/onchain_mainnet.rs`, `bool_assert_comparison`,
`map_identity`, `too_many_arguments`, `type_complexity` and one `clone` that could be
`std::slice::from_ref` in
`src/covenant_builder.rs` and `src/payment_verifier.rs` test modules, and two `assertions_on_constants`
at `src/db.rs:5786` and `:5792`. None of those files is in this branch's diff except `db.rs`, and
those two lines are unchanged since 2026-08-14. This branch DID add a twenty-third: with every
production caller moved to `validate_display_name_with`, the plain `validate_display_name` was
dead in the bin target. The wrapper now lives in the test module, which is the only place that
calls it, and that hit is gone from both invocations. The other 22 are a pre-existing red that
belongs to a lint-only pass over test code, not to a profile phase; it is reported, not hidden.

### The takedown script's selftest

```
$ bash deploy/takedown-display-name.selftest.sh
ok    normal takedown is green (exit 0)
ok    a refused delete is red (exit 1)
ok    nothing after the refused delete ran (the service was never asked)
ok    a name still served after the delete is red (exit 1)
ok    a refusing service (brake on) is exit 2, not green (exit 2)
ok    an unreachable service is exit 2, not green (exit 2)
ok    --attestation deletes both and is green when both are gone (exit 0)
ok    --attestation with an attested name still served is red (exit 1)
ok    an address carrying a quote is refused (exit 2)
ok    and psql was never called for it either
takedown-display-name selftest: 29 ok, 0 failed across 12 runs
```

(Ten of the twenty-nine lines shown; the run prints all of them.)

### Generated documents, verifier first

```
$ bash scripts/check-exposure-budget-drift.selftest.sh && bash scripts/check-exposure-budget-drift.sh
SELFTEST PASS: twenty-two refusal paths seen red, two ignored-by-design mutations seen green, green run byte-matches the committed budget.
OK: exposure budget matches its sources byte for byte (14 tables, 136 columns), and the generator carries none of the 106 schema names as a literal or a key.

$ bash scripts/check-profile-inventory-drift.selftest.sh && bash scripts/check-profile-inventory-drift.sh
SELFTEST PASS: eight refusal paths seen red, green run byte-matches the committed inventory.
OK: profile field inventory matches its sources byte for byte, and the generator carries none of the 110 field names as a literal or a bare word, and none of the disguise machinery.

$ bash scripts/check-account-lifecycle-drift.selftest.sh && bash scripts/check-account-lifecycle-drift.sh
SELFTEST PASS: 26 planted refusals seen red, 3 green cases held, and the green run byte-matches both committed outputs.
OK: the account lifecycle table and its markdown twin match their sources byte for byte, and the generator carries none of the 158 names and sentences the table reports on as a literal, a key, or a regex fragment.
```

### Language and neutrality gates

```
$ bash scripts/check-no-automatic-charge-claims.selftest.sh && node scripts/check-no-automatic-charge-claims.mjs
SELFTEST PASS: 6 planted claims refused, 3 green cases held, including the denial this repository ships and a renewal that names the person who approves it.
OK: 18 sentence(s) about renewal or charging, every one of them either a denial or naming the person's own action (208 shipped surface(s), 29 prose file(s), 65477 sentence(s) read).

$ bash scripts/check-no-emdash.sh main
OK: no new em/en dashes introduced.

$ bash scripts/check-forbidden-names.sh
OK: no forbidden project/product names.

$ bash scripts/check-banned-vocab.sh --diff main
OK [diff layer]: 1330 added line(s) inspected over main...HEAD.
BANNED-VOCAB GATE: clean.

$ bash scripts/check-doc-links.sh
DOC LINKS: clean (41 relative link(s) all resolve)
```

The banned-vocabulary and em-dash counts above are from the tree before this evidence section
was appended; both gates run again inside `scripts/ci-local.sh` below and at land time inside the
full gate.

### The local CI, whole

```
$ bash scripts/ci-local.sh          (53 gates, 2026-09-07T03:37Z to 04:04Z)
== backend: cargo test, fast slice (gate) ==
test result: ok. 22 passed; 0 failed; 2 ignored; 0 measured; 563 filtered out; finished in 0.03s
backend fast slice: 22 test(s) actually ran.

=============================
 CI-LOCAL: PASS - safe to push
=============================
CI-LOCAL EXIT: 0
```

The run includes the takedown selftest as its own gate (`deploy: display-name takedown deletes,
re-reads the live service, and goes red when the name is still served`). The eslint step is
advisory in this script and reported 26 pre-existing errors in files this branch does not touch.
