# Profile track, phase 2: a name somebody else vouches for

Phase 1 gave an address a label a person typed. Phase 2 gives it a second kind of name, one the
KNS resolver states belongs to that address, and the whole of this phase is about keeping the two
kinds from ever being mistaken for one another, and about never claiming the resolver said
something it did not.

> An attested name is served only on a fresh, matching, well-formed confirmation from the
> resolver. Every other path renders **no name**, and says why.

---

## 1. The design, and the fact that forced it

The master prompt describes phase 2 as read-only resolution through the existing resolver base:
ask about an address, render the name the resolver attests, or render nothing.

**The resolver cannot answer that question.** KNS exposes exactly one lookup, from a domain to
its owner (`/{net}/api/v1/{domain}/owner`). There is no documented endpoint from an address to
its domains, and probing the live API on 2026-09-05 found none: every address-shaped path tried
returned 404. A profile page cannot ask "what is this address called".

So the shape is this:

- The address holder **claims** a `.kas` domain, with the same wallet-signature proof phase 1
  uses. The claim is accepted only after the resolver confirms, live, that the domain is owned by
  that address. A claim that cannot be confirmed is refused, not queued.
- The claim is stored as a **pointer**, not a name. `app.address_attestations` has no name column,
  no verified flag, and no last-checked timestamp, on purpose: each would be a place for a stale
  answer to sit looking authoritative.
- On every read, the resolver is asked again about the claimed domain, within a stated freshness.
  The stored pointer is never echoed as the name. If the domain has been sold since, the resolver
  says so and this address stops having that name.

This is a deviation from the letter of the deliverable and it is stated here rather than hidden:
"read-only" is kept with respect to the resolver (this service never writes to KNS), but a small
write path exists on this service so that the read path has a question to ask. **If you would
rather have no write path at all, phase 2 cannot render any attested name for anyone**, because
there is nothing to resolve. That is the trade, and section 6 lists it as a decision you can make.

---

## 2. The oracle, and where it was watched red

| Oracle | What it grades | Red evidence |
|---|---|---|
| `attested_name::tests` (21 cases) | the character policy, and every resolver outcome against a real fixture server | one case corrected from a wrong expectation (section 4) |
| `names_payload_tests` (5 cases) | the two kinds of name never share a shape | the inverted run in section 8 |
| `db::address_attestation_tests` (7 cases) | claim storage on real Postgres; the two tables cannot serve each other's kind | run inside the full gate |
| `check-profile-strings.mjs` | the new column joins the taint set | selftest, nine reds |
| the hostile-critic workflow | four adversarial lenses, each finding attacked by a skeptic | section 5 |

### The fixtured resolver

Every network case drives the real `attest()` against a real HTTP server bound to an ephemeral
port on loopback, because the failure modes worth testing are not reachable by stubbing our own
types: a connection refused, a body that is not the documented shape, and a server that accepts
the connection and never answers. The cases the master prompt names, each asserting **no name**:

- resolved: a name, with its freshness stated
- unresolved (404): no name, `not_resolved`
- unreachable (bound then dropped port): no name, `resolver_unreachable`
- timeout (handler sleeps past the client timeout): no name, `resolver_unreachable`
- malformed (200 with a non-JSON body): no name, `resolver_malformed`
- hostile markup in the resolver's own `asset` field: no name, `refused_label`

And three the prompt did not name but the design needed:

- owner mismatch (resolver confirms the domain, for somebody else): no name, `owner_mismatch`
- the resolver confirms ownership of one domain while naming a different one: refused, not
  reconciled
- a hostile claim is refused by the character policy **before the network is touched**, proven by
  pointing the resolver at a dead port and asserting the refusal reason is the policy, not the
  port

### The character policy, applied twice

`validate_kas_domain` is applied to the claim a person submits **and** to the name the resolver
hands back. Both are strings written by somebody who is not this service. It accepts
`<label>.kas` where the label is 1 to 63 characters of lowercase ASCII letters, digits and
hyphens, not starting or ending with a hyphen, and nothing else: no uppercase, no dot inside the
label, no underscore, no character outside ASCII.

Refusing is stronger than escaping, and it is available here because a `.kas` domain has a
narrow, checkable shape. The test `every_accepted_domain_is_inert_by_construction` walks every
code point from 0 to 0x3000 and asserts that anything the policy accepts is one of the three
harmless kinds, so a widening fails the suite until somebody widens it on purpose.

---

## 3. The two kinds never share a shape

The read route returns both names in one payload. The two objects differ on three fields at
once, for every combination of present and absent:

| | self-chosen | attested |
|---|---|---|
| `kind` | `self_chosen` | `attested` |
| `vouched_by` | `nobody` | `kns`, or null with a `reason` |
| `label` | chosen by this address | attested by the name service |

A renderer that wants to show the two alike has to ignore three differing fields on purpose.
The test `an_identical_string_in_both_kinds_still_renders_as_two_kinds` covers the case a
lookalike attack needs: a self-chosen name that is byte-identical to a real attested domain. The
strings being equal does not make the objects equal.

The two challenge messages carry distinct prefixes, `covex-name:` and `covex-attest:`, so a
signature collected for one purpose cannot be replayed for the other. That is tested too.

---

## 4. The cache, and why it cannot become an authority

- Only **confirmations** are cached, for `ATTESTATION_TTL` (300 seconds), and the freshness is
  stated in the payload as `fresh_for_secs` so a caller sees what it is being given.
- A refusal is never cached, so an outage does not pin an address to "no name" after the resolver
  recovers. Proven by refusing from a dead port, then succeeding from a live one.
- The key is `net|address|domain`, so a changed claim cannot be answered by the previous domain's
  entry, and a different address cannot borrow a confirmation.
- Spent entries are removed on the read that finds them. The cache lives in process memory and
  does not survive a restart, which is a feature: nothing durable holds an answer.

**One test was wrong and is recorded.** The first draft of the hostile-vector list asserted that
`"kaspa.kas\n"` must be refused. It is not: surrounding whitespace is trimmed, deliberately and
exactly as the self-chosen name is trimmed, so a pasted value with a trailing newline is not
refused for a reason that would baffle the person who pasted it. Whitespace **inside** the label
is refused, which is the case that matters. The test now says so in its name.

**A second test was wrong in a subtler way, and it is the more useful record.** The first run
after the critic's fixes failed `fresh_for_secs_counts_down_on_a_cache_hit`: the second read,
1.2 seconds after the first, went back to the resolver instead of being served from memory. The
product code was right. The test suite was not: every case began by clearing one process-wide
cache, the harness runs cases in parallel, and a neighbour's clear landed inside this case's
sleep. Two things changed. Tests now forget only their own resolver base, which cannot touch
another case because every fixture binds its own ephemeral port. And the dead-port cases go
through one helper that forgets the base before handing it out, because a port that was bound
and dropped can be handed by the operating system to a later fixture, and a 30 second refusal
remembered under that base would have poisoned it. That second hazard was real and latent; the
flaky test is what exposed it.

---

## 5. What the hostile critic found

The review ran as a workflow of sixteen agents: four adversaries, one lens each (impersonation,
injection through third-party input, fail-closed correctness and the cache as an authority,
authentication and replay), and then one skeptic per finding briefed to refute it from the source
and to default to "refuted" when it could not reproduce the defect. Twelve findings came back.
Two were refuted. Ten were confirmed, every one of them rated low, and they collapse into six
defects. All six are fixed on this branch and each fix carries a test.

| Finding (confirmed) | What was true | What changed |
|---|---|---|
| The signed challenge bound the address and nonce but not the change | one signed string, obtained by handing a person an opaque message to sign, authorised any domain the address owned, or a clear; the phase 1 route had the same shape, so one phishing flow could remove a vouched name and plant a self-chosen one | both messages now commit to the intent: `covex-name:<addr>:<nonce>:set:<name>` or `:clear`, and `covex-attest:<addr>:<nonce>:claim:<domain>` or `:clear`. The wallet shows the person the exact change. A signature to set cannot clear. Tested. |
| Unverified request bytes reached the log | the signature-error path logged a prefix of an address that had not parsed, and the parser's error echoes the bytes; interior newlines survive a trim and a length cap, so an unauthenticated caller could write a forged log line | `log_pfx` keeps at most sixteen printable ASCII characters and replaces the rest; the parse error is no longer logged. Tested with a forged multi-line address. |
| The write path accepted a warm confirmation | a claim could be stored while the resolver was unreachable, inside the freshness window, on the strength of a question a READ had asked moments earlier | `attest_live` ignores remembered answers; the write path uses it. Tested with a hit counter on the fixture: two reads cost one call, the write costs another. |
| `fresh_for_secs` overstated remaining freshness | every cache hit stated the full lifetime | the cache returns what is left. Tested by observing it count down. |
| A database read failure rendered as "this address has not claimed a domain" | a claim about the address that nothing had checked | either read failing refuses the whole answer with an honest error rather than serving half of it as no name |
| One resolver call per read, from an unmetered route | refusals were never cached and the read route was outside the limiter, so any caller could make this service call the resolver at will | resolver-derived refusals are remembered for 30 seconds, keyed by resolver base as well as net, address and domain; refusals that never touched the network are still not cached; every `/profile/` route is metered, and both challenge mints cap the address length before touching the nonce store. Tested: five reads cost one call, a remembered refusal expires, a policy refusal costs no call. |

The two refuted findings are worth a line each, because a refusal is evidence too:

- "A self-chosen name may take the exact shape of an attested domain; only out-of-band metadata
  separates them." Refuted: the metadata is not out of band, it is three fields in the same
  object, and `an_identical_string_in_both_kinds_still_renders_as_two_kinds` is exactly that
  case. This is a phase 3 rendering obligation, and it is written into section 7.
- "A missing `asset` field disables the domain cross-check and renders the stored pointer."
  Refuted: when the field is absent the name falls back to the domain that was asked about,
  which has already passed the policy and was already compared to the resolver's owner answer.
  The pointer is rendered only when the resolver has just confirmed it.

One consequence of the intent-bound message is stated plainly: **the phase 1 challenge message
changed shape.** It landed as `covex-name:<address>:<nonce>` and is now `covex-name:<address>:<nonce>:<intent>`.
Nothing consumes the phase 1 routes yet (no page exists), so no caller breaks, and the route
that was live for a day could not have been used to set a name without a wallet that does not
exist yet. The phase 1 report is not rewritten; this paragraph is the record.

---

## 6. Decisions you can change

| Decision | What I chose | Change it by |
|---|---|---|
| A write path exists | the holder claims a domain, confirmed live | remove the claim route and table, and accept that no attested name can ever be rendered, because the resolver has no reverse lookup |
| Claim requires live confirmation | a claim the resolver cannot confirm right now is refused | store unconfirmed claims; the read path would still refuse to render them, so the only effect is a table that fills with junk |
| Freshness | 300 seconds | `ATTESTATION_TTL` in `attested_name.rs` |
| Resolver timeout | 5 seconds | `DEFAULT_RESOLVER_TIMEOUT` |
| One claim per address | the primary key is the address | a person with several domains picks one; allowing several needs a rule for which is shown |
| Label policy | lowercase ASCII letters, digits, hyphen; no uppercase | widen `validate_kas_domain`; the inertness test will fail until you extend it |
| Refusals carry a reason | code plus a fixed public note | collapse to one "no name" if you would rather not say why, but read section 1 of `attested_name.rs` first |
| Refusals are not cached | every refusal asks the resolver again next time | cache refusals briefly if the resolver's rate limit bites; that trades correctness after an outage for fewer calls |
| Storage | a separate table from the self-chosen name | a column beside `display_name` would break the phase 1 column-list test on purpose |

---

## 7. What this phase does not prove

- **No page renders either name yet.** The strings gate proves nothing reaches a dangerous
  position today. The payload's `attested.name` will be consumed by a phase 3 component, and
  that component's accessor must join the gate's taint set when it is written.
- **There is no end-to-end browser journey**, for the same reason as phase 1: no page calls
  these routes, and the local harness stubs the backend.
- **The resolver's rate limit is unmeasured.** Every read of an address with a claim can cost one
  resolver call every five minutes. Nobody has measured what a determined caller can do with that
  against a resolver this service does not own.
- **Restart clears the cache**, so the first read after a deploy always calls the resolver. That is
  correct and it is also a small thundering-herd if many profiles are read at once.

---

## 8. A fifth gate in another track refused this branch, and it was red on main

The fast gate went red on the browser asset-graph drift gate that landed with the script-policy
track while this branch was under review. My branch changes no frontend source, and the gate is
red on pristine `main` on this machine: the committed measurement names the main bundle
`index-SVofn--k.js`, and `main` builds `index-TWU6ZFOa.js` here.

The cause is the same as yesterday's, one level up. The bundler carries a CRLF inside a string
or template literal straight into the bundle, 417 of the 420 frontend source files are checked
out CRLF on this machine, and the content hash in the bundle name moves. Building the identical
sources normalised to LF produces `index-SVofn--k.js` exactly. The committed measurement is
right for the Linux box that builds and serves; the checkout is the odd one out again.

The durable fix is one line in `.gitattributes`, `frontend/src/** text eol=lf`, beside the pin
for `index.html`. The bootstrap problem from yesterday (a new line-ending rule does not rewrite
files whose content did not change) is solved this time without touching 417 files: an
LF-normalised working tree, re-added to the index, is clean to git (zero dirty, zero staged
lines, verified), so the primary checkout is normalised immediately before the land and the merge
brings the pin that makes LF its correct form from then on. **The gate itself was not touched.**

The first land with that pin got the bundle line green and moved the drift 44 lines down: the
cold-recovery tool, a 16 MB html the build embeds from a template, was 969 bytes larger than
measured. The template and the public page beside it live outside `frontend/src`, were checked
out CRLF, and 969 is their carriage-return count. The pin now covers `frontend/tools`,
`frontend/scripts` and the text files under `frontend/public` as well. The same land also refused
on `cargo fmt` and on clippy's dead-code lint for two test-only helpers, both mine, both fixed.

Proof, before spending another gate on it: with every frontend text input at LF, the builder's
own output in this worktree is 16,062,808 bytes, the committed measurement exactly; the primary
checkout, whose template still carried the 969 carriage returns, produced 16,063,777. The first
attempt to prove this read a stale copy under `dist/` and reported the wrong number twice, which
is recorded here because a measurement that is not of the thing you think it is looks exactly
like a measurement that is.

## 9. A sixth gate asked for a decision, which is the right thing to ask

The admin-console track landed an exposure-budget gate while this branch was under the gate. It
refuses any column that has no classification decision, so the three columns of
`app.address_attestations` turned the run red until somebody decided what a future admin console
may see. That is the gate working exactly as intended: a new table cannot inherit a privacy class
silently.

The decision, recorded in `docs/admin-console/exposure-policy.json` as
`address-attestations-claim`, is **customer-private, never-read**, classified beside the phase 1
display name rather than as public. The reasoning is the one nuance worth carrying: the stored row
and the public answer are not the same thing. `GET /profile/{address}/names` is unauthenticated
and does serve a domain, but only while the resolver confirms the address still owns it. A claim
the resolver refuses, or one whose domain has since been sold, stays in the table and is served to
nobody, so a console reading the table would see claims the public cannot.

## 10. Evidence

Verbatim output. Nothing in this section is retyped from memory.

### The resolver cases, the payload shape, and the phase 1 policy, in one run

```
$ cargo test --release -p covex-backend --bin covex-backend -- attested_name names_payload display_name
test attested_name::tests::accepts_ordinary_domains ... ok
test attested_name::tests::refuses_anything_that_is_not_a_plain_kas_domain ... ok
test attested_name::tests::refuses_hostile_markup_in_a_domain_position ... ok
test attested_name::tests::surrounding_whitespace_is_trimmed_but_interior_whitespace_is_refused ... ok
test attested_name::tests::a_domain_can_never_look_like_an_address ... ok
test attested_name::tests::every_accepted_domain_is_inert_by_construction ... ok
test attested_name::tests::resolved_gives_a_name_with_its_freshness_stated ... ok
test attested_name::tests::an_address_with_no_claim_shows_no_name ... ok
test attested_name::tests::an_unresolved_domain_shows_no_name ... ok
test attested_name::tests::an_unreachable_resolver_shows_no_name ... ok
test attested_name::tests::a_resolver_that_never_answers_shows_no_name ... ok
test attested_name::tests::a_malformed_response_shows_no_name ... ok
test attested_name::tests::a_server_error_shows_no_name_and_is_not_confused_with_absence ... ok
test attested_name::tests::a_domain_owned_by_somebody_else_shows_no_name ... ok
test attested_name::tests::hostile_markup_from_the_resolver_shows_no_name ... ok
test attested_name::tests::a_resolver_naming_a_different_domain_shows_no_name ... ok
test attested_name::tests::a_hostile_claim_is_refused_before_the_resolver_is_asked ... ok
test attested_name::tests::no_refusal_can_ever_produce_a_name ... ok
test attested_name::tests::every_refusal_says_something_useful_and_leaks_nothing ... ok
test attested_name::tests::the_cache_cannot_answer_for_a_different_claim ... ok
test attested_name::tests::a_refusal_is_not_cached ... ok
test names_payload_tests::the_two_kinds_of_name_are_never_the_same_shape ... ok
test names_payload_tests::an_identical_string_in_both_kinds_still_renders_as_two_kinds ... ok
test names_payload_tests::every_refusal_renders_no_name_and_a_reason ... ok
test names_payload_tests::the_self_chosen_name_is_never_vouched_for ... ok
test names_payload_tests::the_two_challenge_prefixes_are_distinct ... ok
(the fifteen display_name cases from phase 1 also ran and passed)

test result: ok. 41 passed; 0 failed; 0 ignored; 0 measured; 509 filtered out; finished in 0.39s
```

### The generated documents this branch moved, and the gates that read them

```
$ node scripts/generate-profile-field-inventory.mjs
OK: profile field inventory generated: docs/profile/field-inventory.json (13 tables, 127 columns, 31 backend writers, 110 operator-script writes, 3 attestors, 4 resolver fields; user-supplied 43, resolver-attested 5, chain-derived 0, covex-derived 79)
$ node scripts/generate-account-lifecycle.mjs
OK: lifecycle generated: docs/accounts/account-lifecycle.json + docs/accounts/account-lifecycle.md (5 states, 8 transitions, 7 distinct writes, 9 readers, 3 account-writing paths, 4 other surfaces)
$ bash scripts/check-profile-inventory-drift.sh
OK: profile field inventory matches its sources byte for byte, and the generator carries none of the 101 field names as a literal or a bare word, and none of the disguise machinery.
$ bash scripts/check-account-lifecycle-drift.sh
OK: the account lifecycle table and its markdown twin match their sources byte for byte, and the generator carries none of the 158 names and sentences the table reports on as a literal, a key, or a regex fragment.
```

The inventory classifies the new column `address_attestations.kas_domain` as **user-supplied**,
which is correct: the stored value is a pointer a person typed. The name that is rendered is the
resolver's answer and is never stored, so there is no column for it to be classified under.

### The strings gate, with the new column in its taint set

```
$ bash scripts/check-profile-strings.selftest.sh
SELFTEST PASS: nine refusal paths seen red, and the escaped twin of the server violation seen green.
$ node scripts/check-profile-strings.mjs
OK: 409 frontend file(s) parsed, 113 URL/markup position(s) checked, and 5 markup-building format! call(s) across 32 backend file(s) held to the 3 escaper(s) this repository defines; no person-composed string reaches any of them.
```

### The vocabulary gate over everything this branch adds

```
$ bash scripts/check-banned-vocab.sh
OK [diff layer]: 776 added line(s) inspected over the unstaged working tree.
BANNED-VOCAB GATE: clean.
```

### The strings oracle, watched red

The self-chosen half of `names_payload` was rewritten to carry the attested half's `kind`,
`vouched_by` and `label`, the oracle was run, and the file was restored byte for byte (proven by
an empty diff against the commit afterwards). This is the run the master prompt asks for:

```
== names_payload inverted: self_chosen now carries kind=attested, vouched_by=kns, and the attested label
$ cargo test --release -p covex-backend --bin covex-backend -- names_payload_tests
test names_payload_tests::log_prefix_is_one_line_and_bounded ... ok
test names_payload_tests::the_two_challenge_prefixes_are_distinct ... ok
test names_payload_tests::every_refusal_renders_no_name_and_a_reason ... ok
test names_payload_tests::the_signed_message_commits_to_the_exact_change ... ok
test names_payload_tests::an_identical_string_in_both_kinds_still_renders_as_two_kinds ... FAILED
test names_payload_tests::the_self_chosen_name_is_never_vouched_for ... FAILED
test names_payload_tests::the_intent_is_the_policy_output_not_the_raw_input ... ok
test names_payload_tests::the_two_kinds_of_name_are_never_the_same_shape ... FAILED
failures:
thread 'names_payload_tests::an_identical_string_in_both_kinds_still_renders_as_two_kinds' (26540) panicked at src\main.rs:3896:9:
  left: String("kns")
 right: String("kns")
thread 'names_payload_tests::the_self_chosen_name_is_never_vouched_for' (58188) panicked at src\main.rs:3928:13:
  left: String("kns")
 right: "nobody"
thread 'names_payload_tests::the_two_kinds_of_name_are_never_the_same_shape' (40828) panicked at src\main.rs:3872:17:
assertion `left != right` failed: kind must differ (Yes(Attested { domain: "alice.kas", fresh_for_secs: 300 }), None)
  left: String("attested")
 right: String("attested")
failures:
    names_payload_tests::an_identical_string_in_both_kinds_still_renders_as_two_kinds
    names_payload_tests::the_self_chosen_name_is_never_vouched_for
    names_payload_tests::the_two_kinds_of_name_are_never_the_same_shape
test result: FAILED. 5 passed; 3 failed; 0 ignored; 0 measured; 550 filtered out; finished in 0.00s
cargo exit=101
== main.rs restored byte for byte
```

### The full local gate

The full gate is the merge authority and it runs inside the land protocol on the merged tree. Its
complete output for this phase, including the seven database cases against a real Postgres, is
archived verbatim in the harness at `evidence/profile-phase-2/land.log`, alongside the phase 1
log. It is not retyped here because a 49 MB log is better read in place than summarised.
