# Profile track - phase 0 report (the honest inventory and its drift gate)

Phase 0 of the profile track: before this product renders one thing about a wallet address to
anyone, every field it could render is classified by where its value comes from, by a
generator that reads the repository rather than by a person who reads the code once. This
report carries the oracle evidence verbatim, per the phase discipline: command output,
planted-red runs, never adjectives.

## What landed

- `scripts/generate-profile-field-inventory.mjs` - emits `docs/profile/field-inventory.json`
  from repo sources only. The script names no table, no column and no resolver field, not
  even as a bare word in a comment. It parses the schema from `backend/migrations/*.sql`,
  finds every INSERT and UPDATE string literal in `backend/src` with test code stripped
  (including SQL assembled with `format!` and SQL held in a module-level constant), the
  INSERT, UPDATE and psql copy statements inside `deploy/*.sh`, and the `*_BASE` environment
  reads that define the external attestors; then it traces each written value positionally
  (bind list, writer parameter, live caller argument, local binding made before the use,
  inlined helper, static store) to a structural origin and labels the column with the least
  trusted provenance among its live writers.
- `scripts/check-profile-inventory-drift.sh` - regenerates and byte-compares on every local
  gate run (exit 1 on drift), then scans the generator for every table, column and
  resolver-field name in the committed inventory, quoted or bare, in code or prose, and for
  the machinery a disguised row needs (character decoders, hashes, environment reads, hex
  keys, positional indexing into the table list); exit 1 on any hit, exit 2 when it cannot
  verify.
- `scripts/check-profile-inventory-drift.selftest.sh` - eight planted reds proven before the
  green is trusted, wired into `scripts/ci-local.sh` verifier-first, directly after the Atlas
  gate it mirrors.
- `.gitattributes` pins the inventory to LF so a Windows checkout cannot fake drift.

## The four provenance classes and what each may be rendered as

| Provenance | Meaning | Rendering rule |
|---|---|---|
| chain-derived | observed from this service's own node (the rpc client) | may be labelled as observed on chain; show the observation time or staleness; never round into a claim |
| covex-derived | computed by this service: clock, constant, decision, generator, store lookup, replay of its own store, schema default | label as derived by this service; never present as a chain fact |
| resolver-attested | arrived over the wire from an external service through a `*_BASE` variable, or fetched by an operator script before it wrote | escape to the ui_generator standard, state the external origin; never an href, style, class, payment destination or replacement for the identifier the profile is keyed by; absent on any failure |
| user-supplied | arrived in an HTTP request body, path or query string: a stranger chose it | hostile input: escape, cap the length, never an href, style, class, payment destination, or where it could replace the identifier the profile is keyed by; never authoritative |

Precedence is honesty's: a column with several live writers takes the LEAST trusted
provenance among them, because a stranger who can write a value once has written it. Four
structural rules carry the classification (receiver, source, values, decision); they are
stated in the generator's header and in the inventory's `classification_rules`, and each is a
claim about code shape, never about a particular field.

## What the inventory says (summary of the generated document)

Counts on this tree, from the generated summary:

| Measure | Value |
|---|---|
| tables in the live schema | 11 |
| columns | 117 |
| backend writers (INSERT/UPDATE literals in live code) | 26 |
| operator-script writes (`deploy/*.sh`, INSERT, UPDATE and psql copy) | 110 |
| routed handlers found | 42 |
| static stores shared between handlers | 13 |
| attestors (`*_BASE` readers) | 3 |
| resolver fields (resolver structs) | 4 |
| user-supplied columns | 39 |
| resolver-attested columns | 5 |
| chain-derived columns | 0 |
| covex-derived columns | 73 |
| columns whose trace falls back to a module label | 0 |
| writers that nothing live reaches | 1 |

The findings that matter for the profile, each read straight from the inventory:

1. **User-supplied strings are already stored and rendered.** The prompt's premise ("no
   user-supplied string rendered by covex to third parties") does not hold on this tree.
   `covenants.description`, `covenants.category`, `covenants.covenant_type`,
   `covenants.full_logic_summary`, `generated_uis.ui_html`, `generated_uis.ui_config` and
   `generated_uis.slug` are written from request bodies by routed handlers
   (`p2sh_deploy_handler`, `submit_deploy_handler`, `claim_covenant_handler`,
   `save_covenant_metadata_handler`, `save_terminal_config_handler`), and `ui_html` is served
   to every visitor inside an iframe. The display name will not be the first hostile string; it
   will be the first one attached to an ADDRESS rather than to a covenant. Phase 1's string
   gate must cover these paths too, not only the new column.
2. **No column is chain-derived by its column alone.** Six columns have a chain-derived
   backend path (`payments.tx_id`, `accounts.payment_tx_id`, `covenants.verified_payment_tx`,
   `covenants.block_hash`, `covenants.tx_id`, `p2sh_covenants.tx_id`: transaction ids and
   block hashes read from the node by the crawler and the payment verifier), but every one of
   them was also bulk-loaded by the one-time cutover copier `deploy/sqlite-to-pg.sh` (a
   hand-run replay of the previous store, which votes covex-derived), and two of them are also
   written from requests. A row does not record which writer produced it, so a profile cannot
   render any of these as a chain fact on the strength of the column; it can only say "as
   indexed by this service". Everything a profile would be tempted to show as a chain fact
   (`amount_kaspa`, `creator_addr`, the covenant `address`) has a live writer that takes the
   value from a request: the deploy handler records what the request asked to deploy, and the
   crawler's later observation of the same row does not raise the label. A profile that shows
   `amount_kaspa` must label it as the deploy-time request value, and show
   `current_balance_kas` (a service computation over node balance reads, with
   `balance_checked_at`) beside it.
3. **`accounts.expires_at` had no backend writer when this was measured. It has had one since
   2026-09-04, and this entry is corrected here on 2026-09-07 rather than left standing.** At
   phase 0 the column's only live writer was the cutover copier and the 30-day tier window was
   computed at read time from `paid_at`. The phase 2 renewal fix gave it a real writer:
   `db::upgrade_account_exec` sets `expires_at` on insert and EXTENDS it on a repeat payment,
   and `db::get_paid_tier_status` reads the stored column, falling back to `paid_at` only for
   rows written before that change. The guidance is unchanged and now holds for a second
   reason: a profile must not read `expires_at` directly; it must read
   `db::get_paid_tier_status`, as `/paid-status` and `/auth-session` already do. The
   no-backend-writer finding still stands as measured for `events.id`, `events.timestamp`,
   `generated_uis.id` and `payments.id` (identity and default columns the copier replayed once).
4. **Third-party data sits inside covenant rows.** `covenants.source`, `is_active`,
   `timestamp` and `tx_id` (via `deploy/import-archival-covenants.sh`) and
   `classification_source` (via `deploy/reclassify-covenants.sh`) are resolver-attested: the
   scripts fetch from a public archival index before writing. The inventory records the
   scripts as writers; the backend binary alone would have looked cleaner than the truth.
5. **The signer route was statically live and runtime-dead. It was DELETED on 2026-09-07, and
   this entry is corrected here rather than left standing.** Eleven rows took their least
   trusted label ONLY from `backend/src/signer.rs::sign_and_broadcast_handler`
   (`accounts.address`, `accounts.tier`, `accounts.network`, `covenants.category`,
   `covenants.verified_tier`, `covenants.tier_rank`, `payments.from_address`,
   `payments.amount_sompi`, `payments.amount_kaspa`, `payments.tier`, `payments.network`).
   The route was registered at `/sign-and-broadcast`; on mainnet it refused dev mode and
   refused a raw private key, and every non-mainnet network label was refused by
   `wrpc::url_for_network`. The inventory kept those votes deliberately: the label was what the
   code could do if either refusal regressed, and each path carried its `origin` so the
   dependence stayed visible. The over-caution cost a label; the opposite mistake would have
   cost the money path. What settled it was neither: the route credited a paid tier
   immediately after handing the transaction to the node, so it was removed in full, together
   with its handler and its file. Those eleven columns therefore lose that writer entirely and
   take their least trusted label from whatever else writes them. Read the regenerated
   `field-inventory.json`, not the list above. One reason on it outlives the route and applies
   to any future writer: `tier_rank_for` is a lookup table keyed by a tier string, so whoever
   picks the label picks the rank, and a profile must not use `tier_rank` as a paid-tier proxy
   any more than `verified_tier`.
6. **One writer is dead code**: `db::save_ui_trust_config` has no live caller; it is listed
   with `reachable: false` and does not vote. The two `zkmarket_*` tables have no writer at
   all (the market was removed on 2026-08-22; the tables remain in the schema).
7. **The name resolver is exactly one module** (`backend/src/resolve.rs`, `KNS_API_BASE`,
   default base host recorded, 5 s timeout, 300 s cache, two async remote fns, writes no
   table). Its four struct fields are inventoried as resolver-attested. The generator refuses
   with exit 1 if that variable is ever read from a second module, in any spelling of the read.
8. **Every live path resolves to a structural origin.** No column keeps a fallback label, and
   the inventory carries the full trace for each path (`resolution`), so a reader can check any
   row against the code without trusting the label.

## The hostile review, and what it changed

The generator was reviewed adversarially before this report: six readers each took a table
group and tried to refute the classification against the code; every disagreement above low
confidence was handed to an independent verifier told to refute the refutation; three
attackers worked in isolated worktree copies to slip a hand-written row past the gate, to find
writer and schema shapes the generator cannot see, and to break determinism. Two further
agents did not run at all: they hit the account's session usage cap. What replaced them is not
equivalent, and the difference is worth stating. The repo-discipline gates were run by hand and
their output is pasted below, which is the same evidence that agent would have produced. The
completeness critic has no substitute: its questions (is any oracle vacuous, what displayable
data is not covered, do the four classes suffice) are answered in "What this phase deliberately
does not do" by the author of the generator, not by an independent reader. That section is
therefore the one part of this report with no maker-checker separation behind it, and phase 1's
hostile critic should read it first.

What the review found, and what the rules now do about it:

- One finding in the UNSAFE direction: `p2sh_covenants.tx_id` on the claim path was labelled
  covex-derived because `db::p2sh_key_for(&input.covenant_id)` was treated as a store lookup;
  it is a synchronous string helper. The source rule now applies only to async fns of `db::`;
  a synchronous helper is inlined, and the row is user-supplied.
- One generator bug in the unsafe direction: `tier_rank_for(tier)` is a lookup table, and the
  match rule discarded its selector. A match or an if whose arms give a bare literal now
  lets its selector vote; `covenants.tier_rank` is user-supplied on the signer path.
- A missed writer: `deploy/sqlite-to-pg.sh` bulk-loads nine tables through a psql copy that
  the script scan could not read. Copy statements are now parsed, including the
  shell-variable form, which is why the operator-script count rose from 18 to 110 and the
  chain-derived column count fell from 4 to 0 (finding 2 above).
- Wrong traces (the label right, the explanation wrong): tuple destructuring bound every
  identifier to the whole tuple; error-arm bindings named `e` were conflated across a fn; a
  unit-returning statement voted as a block's value; `format!` inline captures were invisible;
  a static session store handed values between two handlers unseen; a same-named binding made
  later in a fn could feed an earlier use; a comma inside a signature comment became a
  parameter. Each is now handled structurally (positional tuple binding, error arms excluded,
  tail-only block values, format captures traced, static stores traced through their inserts,
  bindings scoped by position, signatures read with comments removed).
- Gate blind spots: nine of thirteen disguises passed the quoted-name scan (concatenation,
  character codes, regex sources, template interpolation, a side file, a hash-keyed table,
  unquoted object keys, bare prose). The scan now matches bare words in code and prose and
  refuses decoders, hashes, environment reads, hex keys and positional table indexing; the
  generator was renamed and reworded so that no field name appears in it at all. Two shapes
  remain out of reach of any grep and are stated in the gate's header: a name assembled from
  split literals, and a row selected by arithmetic position. Those are caught by reading the
  diff, which the phase-1 hostile critic does; the scan raises the cost of a hand-written row,
  it does not replace review.
- Writer shapes the generator could not see: a dynamic column name in `format!` SQL is now a
  refusal (exit 1, a column the generator cannot identify cannot be inventoried); an
  interpolated value is traced like a bind; `CREATE TABLE` and `ADD COLUMN` without
  `IF NOT EXISTS` are parsed; a column line the parser cannot read is a refusal instead of a
  silent omission; `env::var` in any spelling defines an attestor; an unqualified table in an
  operator script is read; SQL held in a module-level constant is traced to the fns that hand
  it to a query call.
- Determinism: byte-identical across CRLF and LF checkouts, a BOM, three working directories,
  eleven forced locales; an empty operator-script scan and an unwritable output are now exit
  2; string sorting no longer depends on the locale.

## Oracle evidence (verbatim)

Generator run and byte-identical regeneration (`evidence/profile-phase-0/generator.log`,
kept outside the repository):

```
OK: profile field inventory generated: docs/profile/field-inventory.json (11 tables, 117 columns, 26 backend writers, 110 operator-script writes, 3 attestors, 4 resolver fields; user-supplied 39, resolver-attested 5, chain-derived 0, covex-derived 73)
generator exit=0
byte-identical on regeneration
```

Drift-gate selftest, eight planted reds then green (the phase oracle requires the edited
provenance row and the planted fake field; the others follow this repo's standing verify-the-
verifier and cannot-verify discipline):

```
ok   [edited committed row: user-supplied relabelled as chain-derived]: red, exit 1, named as drift
ok   [fake field planted]: red, exit 1, named as drift
ok   [quoted row table planted]: red, exit 1, caught by the canary scan
ok   [unquoted object-key row table planted]: red, exit 1, caught by the bare-word scan
ok   [bare field name in a comment]: red, exit 1, caught by the bare-word scan
ok   [character-decoder disguise planted]: red, exit 1, caught by the disguise-machinery scan
ok   [inventory missing]: red, exit 2, cannot verify
ok   [sources missing]: generator red, exit 2, nothing emitted
ok   [real tree]: green
SELFTEST PASS: eight refusal paths seen red, green run byte-matches the committed inventory.
selftest exit=0
```

Drift gate direct run on the real tree:

```
OK: profile field inventory matches its sources byte for byte, and the generator carries none of the 94 field names as a literal or a bare word, and none of the disguise machinery.
gate exit=0
```

The scans were seen red against the author's own tree, not only against planted copies: a
doc comment quoted a resolver field in backticks (the quoted scan refused it), the prose of the
generator used three field names as ordinary words (the bare-word scan refused it), and a memo
key used a unicode escape as a separator (the disguise scan refused it). Each was reworded; no
scan was weakened.

Repo discipline gates, run by hand because the discipline reviewer hit the usage cap:

```
OK: no new em/en dashes introduced.
OK: no forbidden project/product names.
SEPARATION GUARD: clean (tree, remotes, authors, messages)
```

The fast local gate (`scripts/ci-local.sh`: every selftest and gate, the frontend suites, the
frontend build and the backend fast slice) on the branch tip:

```
 CI-LOCAL: PASS - safe to push
ci-local exit=0
```

That run also caught this branch once and was not argued with: the honesty gate refused three
comment lines of mine for a financial-performance word used in its ordinary sense. The word was
changed, not the gate. The FULL local gate (`ops/ci-full.ps1`, exit 0 the only pass) runs inside
the land protocol; its verdict and the land log are archived beside this report in
`evidence/profile-phase-0/`, which is outside the repository.

## What this phase deliberately does not do

- It classifies stored columns and resolver fields. Values a handler computes at request time
  and never stores (the totals on `/address/:addr`, the derived tier status) are the next
  layer; phase 3 reads them through the same four labels when it decides what to render.
- It does not scan the frontend: nothing in `frontend/src` writes the store.
- Reachability is static: routed or called from `main`. Runtime refusals (finding 5) are
  reported here, not encoded in the generator. The cutover copier refuses a non-empty target
  table, so on the live database it cannot run again; it votes anyway, because the rows it
  loaded are still there.
- The four classes cannot express "chain-observed, then replayed": a value the crawler read
  from the node and the copier later reloaded from a file is covex-derived, the cautious
  label. Making it chain-derived again would need a per-row provenance marker; `covenants`
  has one for a different purpose (`source`), the other tables have none. That is a phase 3
  design input, not a phase 0 gap.

## Preconditions still uncleared, and therefore what stays behind the flag

None of the three only-you items in the master prompt has been cleared:

1. the display-name policy (character set, length cap, uniqueness, impersonation handling);
2. profiles public by address or self-only. Note for that decision: `/address/:addr` already
   serves any address's covenants, deploy-time totals and paid-tier count to anyone,
   unauthenticated, so "self-only" would be stricter than what is live today;
3. the takedown path.

Until all three are cleared: names, if ever stored, are private to the address that set them;
public rendering stays behind a feature flag that is OFF; phase 4 does not start. Phases 1-3
deliver a shippable product without publishing a stranger's string.
