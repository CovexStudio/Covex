# Profile track, phase 1: a person can name their own address

Phase 0 answered "where does a string come from, and who vouches for it" for every field this
service already stores. Phase 1 adds the first field where the answer is **a stranger typed it**,
and it adds it to the one thing on this platform that is not a covenant: an address.

The whole of phase 1 is one sentence with three loud clauses.

> The controller of an address, **and only the controller**, may attach a short label to it, and
> that label is **never** a payment destination, a covenant id, or an account.

Everything below exists to make each clause checkable by something other than a person reading
the diff.

---

## 1. What this phase must not be allowed to become

Two failures are specific to naming, and neither is caught by ordinary input validation.

**A name that can be mistaken for an address.** Kaspa addresses are long bech32 strings that
people copy by eye. If a display name can contain a colon, or can be made to look like
`kaspa:qp...`, then a name is a place to put a lookalike address and wait for somebody to copy
the wrong one. This is a money bug wearing the costume of a cosmetic feature.

**A name that stops being text.** A label composed by a stranger is rendered in a page, and in
this repository some pages are built on the server with `format!`. A name is the first
person-composed string that reaches those templates, and the difference between a label and a
script is one unescaped interpolation.

Both are addressed by construction rather than by filtering, which is the point of the character
policy in section 3.

---

## 2. The oracle, and where it was watched red

Phase 1 lands two gates and a test suite. Each was seen refusing before it was trusted.

| Oracle | What it grades | Red evidence |
|---|---|---|
| `scripts/check-profile-strings.selftest.sh` | the gate below | nine planted refusals, plus one green twin |
| `scripts/check-profile-strings.mjs` | every position where a person-composed string stops being inert | run over the real tree |
| `backend/src/display_name.rs` tests | the character policy itself | fifteen cases, including a refusal proof |
| `backend/src/db.rs` profile tests | storage, against a real database | six cases on real Postgres |

### The gate

`check-profile-strings.mjs` parses the entire frontend with the babel parser already present on
disk (it arrives with eslint, so the gate adds no dependency), and grades the syntactic positions
where a string stops being inert text:

- a URL or a scheme (`href`, `src`, `action`, `formAction`, `window.location`, `open`)
- raw markup (`dangerouslySetInnerHTML`)
- an assignment into the parser (`.innerHTML`, `.outerHTML`, `insertAdjacentHTML`, `document.write`)

The backend half is graded at the `format!` boundary: a `format!` call whose template literal
contains markup, and whose arguments include a person-composed field, must route that field
through one of the escaper functions this repository defines.

**The escaper set is derived, not listed.** The gate finds functions matching the signature
`fn <name>_escape(s: &str) -> String` and reports how many it found. It currently finds three.
This is deliberate: a hand-written list rots the day somebody adds a fourth escaper, and the
count in the pass line is what makes a silent drop from three to one visible.

### Three corrections that are worth more than the gate

Each of these was a false red produced by the first version, and each is kept in the gate's
header because it is why the gate is worth trusting now.

1. **Rust generics are not markup.** Version one treated `Option<String>` and
   `row.try_get::<String, _>(3)` as markup because they contain angle brackets. Markup is now
   recognised only inside a string literal.

2. **Escaping happens in the argument list, below the template.** Version one graded a single
   line and therefore called `ui_generator.rs` a violation for doing exactly the right thing: its
   template is on one line and its `html_escape(...)` calls are on the lines beneath. The unit is
   now the whole paren-matched `format!(...)` call.

3. **A spend path is not an escaper.** Version one counted `redeem_cosigner_escape`, a covenant
   redemption function, as an HTML escaper on a name match, which inflated the escaper set and
   would have let a real violation pass by pointing at it. Signature matching fixed it.

### The green that matters more than the reds

Red four plants a Rust `format!` that builds markup around a person-composed field with no
escaper, and demands a refusal. On its own that proves very little: the gate could be refusing
because the field name is present at all.

So green A plants **the same template with the escaper applied** and demands a pass. The pair
together show that the escaper is what makes the difference, which is the property the gate
claims to hold.

---

## 3. The character policy, and why it is a whitelist

`validate_display_name` accepts a name of at most 32 characters drawn from exactly this set:

```
a-z  A-Z  0-9  space  hyphen  underscore  full stop
```

It additionally refuses a name with no alphanumeric character at all, and a name containing two
spaces in a row. Leading and trailing whitespace is trimmed before any of this, and the trimmed
form is what gets stored.

**Why a whitelist rather than a filter.** A blacklist of dangerous characters is a claim that you
have thought of all of them. A whitelist of harmless ones is a claim you can actually check, and
the test `every_accepted_name_is_inert_by_construction` checks it: it walks every code point from
0 to 0x3000 and asserts that every character the policy accepts is one of the seven kinds above.
Add a character to the allowed set and that test fails until you have justified it.

This closes both of section 1's failures at once:

- **No colon is accepted**, so a name can never carry the shape of a Kaspa address. The test
  `a_name_can_never_look_like_an_address` asserts this directly.
- **No character outside printable ASCII is accepted**, so the whole Unicode impersonation
  surface is gone without needing to enumerate it: bidirectional overrides, zero-width joiners,
  Cyrillic homoglyphs, fullwidth Latin, and combining marks are all refused by the same rule that
  refuses an emoji. The test `refuses_the_unicode_impersonation_surface` names them explicitly so
  a future widening cannot happen quietly.

**One test exists purely to stop a false proof.** An early version tested that a planted script
vector is refused, and it was, but for the wrong reason: the vector was 38 characters, so the
length cap refused it before the character policy ever looked. That is a test that would keep
passing after somebody deleted the character policy. It is now split, and
`short_vectors_are_refused_by_the_character_policy_not_by_length` uses only vectors under the cap.

---

## 4. Who is allowed to set a name

Only the controller of the address, proven by a wallet signature over a server-issued nonce, and
checked by the same real schnorr verifier the covenant ownership path already uses. No key ever
reaches this server.

The flow is two calls:

1. `GET /api/profile/name-challenge/{address}` mints a single-use nonce bound to that address and
   hands back the exact message to sign. Minting costs nothing, works for any address
   including one never seen before, and proves nothing on its own.
2. `POST /api/profile/display-name` carries the address, the name, the nonce, and the signature.
   The signature is verified, then the nonce is spent, then the name is parsed, then it is stored.
   Nothing is written until every one of those passes.

**The signed message carries its own prefix.** It is `covex-name:<address>:<nonce>`, deliberately
distinct from the `covex-config:` prefix the covenant ownership path signs. Without that
separation, a signature a person produced for one purpose would be replayable for the other, which
is how a proof of control over there silently becomes permission over here. The message is built
in exactly one function so the issuing side and the verifying side cannot drift apart.

The nonce store is reused unchanged. Its second argument was always an opaque bound id, so binding
a nonce to an address rather than to a covenant id needed no new machinery.

---

## 5. Where the name is stored, and what that costs

A new table, `app.address_profiles`, not a column on `accounts`.

The reason is written into the migration header and is worth repeating. `accounts` has exactly one
live writer, `upgrade_account_exec`, which runs when a payment is credited. A row in `accounts`
therefore means **this address has paid**. Adding a display name column would have meant either
creating account rows for people who have not paid, which corrupts what an account row means, or
carrying a name that can only exist after payment, which is a different feature.

The test `naming_yourself_does_not_create_an_account` holds this line, and
`the_profile_table_carries_no_destination_and_no_money` asserts the table's exact column list, so
a future column that could hold a destination or an amount fails the suite rather than passing
review.

**Absence is the only way to have no name.** Clearing deletes the row. There is no empty string, no
null name, no tombstone, so a reader has exactly one shape to handle.

---

## 6. Decisions you can change

Every line here was a judgment call with a defensible alternative. Each says what to change.

| Decision | What I chose | Change it by |
|---|---|---|
| Character set | printable ASCII letters, digits, space, hyphen, underscore, full stop | widening `is_allowed` in `display_name.rs`; the inertness test will fail until you extend it deliberately |
| Length cap | 32 characters | `MAX_DISPLAY_NAME_CHARS` |
| Uniqueness | none: two addresses may hold the same name | add a unique index in a new migration, and decide what happens to the loser of a race |
| Storage | a separate table | fold into `accounts` only if you also decide what an account row means for a non-payer |
| Clearing | the address itself may clear its own name | it is the `submitted.trim().is_empty()` branch in the handler |
| Moderation | none in this phase | belongs with public exposure, which is phase 3 |
| Repeated spaces | refused | drop the `RepeatedSpace` arm |
| Case | stored as typed, no lowercasing | storage deliberately does not rewrite; see `storage_does_not_rewrite_the_name` |
| `className` and `style` | not graded by the gate | React will not let a string break out of either, and grading them flagged correct code in `Treasury.jsx`; add them back only with a plan for that |
| Network column | recorded, defaults to mainnet | it is descriptive only, nothing reads it yet |

---

## 7. What this phase does not prove

Stated plainly, because a report that only lists successes is not evidence.

- **No page renders a display name yet.** The gate proves that nothing reaches a dangerous
  position today. It cannot prove a page written next month is inert, which is why the gate runs on
  every change rather than once.
- **There is no end-to-end browser journey through these two routes**, because there is no user
  interface for them yet. The local end-to-end harness stubs the backend, so a specification
  written now would be asserting against a stub. These routes join that harness in phase 3, with
  the page that calls them.
- **The gate grades positions, not intent.** A name rendered into a plain text node is inert and
  correctly ignored. A name written into a position the gate does not know about would be missed,
  which is why the position list is short, explicit, and in one place.
- **Rate limiting is inherited, not new.** The write route joins the existing expensive bucket.
  Nobody has measured what a determined caller can do to the nonce store.

---

## 8. Four gates in other tracks refused this branch

### The account lifecycle document

This branch changed `docs/accounts/account-lifecycle.json` and its markdown twin, which belong to
the accounts track, not this one.

That is the accounts gate working correctly. Its generator reads the migration list and the
backend sources, so adding a migration and a module genuinely changes its output. The gate noticed
and refused. The document was regenerated with its own generator, and both its drift gate and its
selftest are green again. No hand editing was involved, which is the whole point of a generated
document.

### The vocabulary gate refused my own gate

`check-profile-strings.mjs` walked the syntax tree with a JavaScript generator, and the generator
delegation keyword is a word the repository's honesty gate refuses as financial-performance
wording. The gate cannot tell prose from source in the same file, and it should not have to: that
word means something specific on a platform that touches money, and one file is not worth an
exception. The traversal became an explicit stack. The output on the real tree is unchanged, and
the selftest still watches all nine refusals, so nothing about the gate's strength moved.

### The identity-circuit removal gate refused a comment

An ordinary English compound word in a comment of mine contains, as a bare substring, one of the
phrases `check-identity-circuit-removed.sh` refuses. That gate matches case-insensitively and
without word boundaries, and its own header explains why the id-shaped patterns are matched
loosely while the prose patterns are matched as whole phrases: the bare three-letter root is far
too common to match on its own.

The phrase matching is one boundary short of that intent, so a compound word can carry a phrase
by accident. **I did not touch that gate.** Loosening a removal gate to land an unrelated comment
is exactly the move that turns a gate into decoration, and the fix belongs to whoever owns that
track, with its own selftest case proving the compound word passes and the real phrase still
fails. My comment was reworded instead, which cost nothing.

The first three were correct refusals of genuinely new text. That is the gate set behaving
exactly as intended. The fourth was not, and it is the one worth reading.

### The script-policy gate was red for everyone on this machine

A fourth track landed a hash-pinned content security policy while this branch was under the gate.
Its gate, `check-csp-inline-hashes.mjs`, recomputes the sha256 of every executable inline script
in the built html and refuses when the nginx config disagrees. It refused this branch.

My branch changes no frontend file. Every input that gate reads is byte-identical here to what is
on the default branch, so the refusal could not be about my work, and it was not: the gate is red
on the default branch too, on this machine, for every change anyone tries to land.

The cause is line endings. `frontend/index.html` is stored LF and was checked out CRLF, because
nothing pinned it. Vite copies that file through to `dist/` unchanged, so the built html was CRLF
here and LF on the Linux box that actually builds and serves it. A content policy hash covers the
exact bytes the browser receives, so the two differ:

```
  #3 raw (CRLF)      = sha256-XkJ7SMGK6OSAXRzeNw5CqmiX9BDSOF24Zm0hmggk4gQ=   not pinned
     LF normalised   = sha256-ePyNBvlWj7IuA7bo9i0xutvKbWvS6XebcYWYztcKVNo=   PINNED
```

The config was right, and so was the gate. The checkout was the odd one out.

The fix is one line in `.gitattributes`, and it is the rule this repository already applies to
every other file copied verbatim onto the box, including the nginx config that does the pinning:

```
frontend/index.html text eol=lf
```

**Nothing in that gate was touched.** Its selftest still passes all seven cases, three of which
are the reds that prove it can still refuse an unpinned script, a stale pin, and an empty config.
The single-line inline script was never affected, because with no line breaks it hashes the same
either way, which is why the failure looked like one arbitrary script rather than a systematic
problem.

One earlier belief here was wrong and is worth recording. A first pass suggested a second inline
script was executable and unpinned, which would have meant the live site was one deploy away from
a blocked script. It carries `type="application/ld+json"`, the browser never executes it, and the
gate ignores it deliberately. The gate was right and my reading of it was wrong.

---

## 9. Evidence

Verbatim output. Nothing in this section is retyped from memory.

### The gate's selftest, every refusal watched

```
$ bash scripts/check-profile-strings.selftest.sh
ok   [name in an href]: red, exit 1
ok   [name in dangerouslySetInnerHTML]: red, exit 1
ok   [name assigned into innerHTML]: red, exit 1
ok   [server markup without the escaper]: red, exit 1
ok   [same template, escaped]: green - the escaper is what makes the difference
ok   [inventory missing]: red, exit 2
ok   [a graded name lost its user-supplied classification]: red, exit 2
ok   [frontend with no URL or markup position]: red, exit 2
ok   [backend with no markup-building format!]: red, exit 2
ok   [parser not installed]: red, exit 2, cannot verify
ok   [real tree]: green
SELFTEST PASS: nine refusal paths seen red, and the escaped twin of the server violation seen green.
```

### The gate on the real tree

```
$ node scripts/check-profile-strings.mjs
OK: 409 frontend file(s) parsed, 113 URL/markup position(s) checked, and 5 markup-building format! call(s) across 30 backend file(s) held to the 3 escaper(s) this repository defines; no person-composed string reaches any of them.
```

Phase 0's gate is still green on the same tree, which matters because this branch adds a field it
classifies:

```
OK: profile field inventory matches its sources byte for byte, and the generator carries none of
the 97 field names as a literal or a bare word, and none of the disguise machinery.
```

### The character policy

```
$ cargo test --release -p covex-backend --bin covex-backend -- display_name
test display_name::tests::a_name_can_never_look_like_an_address ... ok
test display_name::tests::enforces_the_cap_in_characters ... ok
test display_name::tests::accepts_ordinary_names ... ok
test display_name::tests::public_messages_say_something_useful_and_leak_nothing ... ok
test display_name::tests::refuses_blank_and_whitespace_only ... ok
test display_name::tests::an_enormous_input_is_refused_by_length_not_by_content ... ok
test display_name::tests::refuses_control_characters_including_the_ones_that_look_like_nothing ... ok
test display_name::tests::refuses_every_planted_xss_vector ... ok
test display_name::tests::refuses_punctuation_only_and_repeated_spaces ... ok
test display_name::tests::short_vectors_are_refused_by_the_character_policy_not_by_length ... ok
test display_name::tests::trims_the_ends_and_stores_what_is_left ... ok
test display_name::tests::refuses_the_unicode_impersonation_surface ... ok
test display_name::tests::validation_is_idempotent ... ok
test display_name::tests::validation_never_returns_something_the_caller_did_not_type ... ok
test display_name::tests::every_accepted_name_is_inert_by_construction ... ok
```

### Storage, against a real database

The six cases below are `#[sqlx::test]`, so each stood up its own database and applied the real
migration chain. They can only run where a Postgres is reachable, which on this machine means
inside the full gate: it starts its own container, on its own port, under its own name, so a
concurrent gate run in another worktree cannot share or reset its database.

```
DATABASE_URL is set, so the #[sqlx::test] cases will run
...
test db::address_profile_tests::a_name_round_trips_and_absence_is_none ... ok
test db::address_profile_tests::the_profile_table_carries_no_destination_and_no_money ... ok
test db::address_profile_tests::setting_again_replaces_and_leaves_other_addresses_alone ... ok
test db::address_profile_tests::storage_does_not_rewrite_the_name ... ok
test db::address_profile_tests::clearing_deletes_the_row_and_is_safe_to_repeat ... ok
test db::address_profile_tests::naming_yourself_does_not_create_an_account ... ok
...
test result: ok. 458 passed; 0 failed; 30 ignored; 0 measured; 0 filtered out; finished in 14.30s
```


### The fast local gate

```
$ bash scripts/ci-local.sh
=============================
 CI-LOCAL: PASS - safe to push
=============================
ci-local exit=0
```

### The full local gate, which is the merge authority

```
$ powershell -File ops/ci-full.ps1 -Repo <this worktree> -PgName covex-test-pg-profile1 -PgPort 5443
CARGO AUDIT GATE: PASS (advisories graded against backend/.cargo/audit.toml exceptions)
TREASURY ADDRESS GATE: PASS
COVENANT TUI FILTER GATE: OK - all 24 filter(s) resolve to a test.

==================================================
 FULL LOCAL GATE: PASS
 Valid to land while hosted CI is billing-blocked.
 It still cannot publish the artifact the box installs, so it is not a deploy.
==================================================
ci-full exit=0
```

It was given its own container name and port deliberately. The gate's own header records that two
concurrent runs sharing one container reset each other's database mid-run, which was seen on
2026-08-10, and another track is active in a neighbouring worktree.


### One run that is not archived here, and why

An attempt to run the database cases against a Postgres found on port 5433 by a plain TCP probe
produced six `PoolTimedOut` failures. The probe was wrong: `psql` against the same port answered
`Connection refused`, so no server was listening and the shell probe had reported a port that was
not there. That is a false negative caused by my own tooling and not a fact about this branch, and
it is recorded because a reader comparing timestamps would otherwise find six failures with no
explanation. The database cases are run above by the full gate, which stands up its own container.
