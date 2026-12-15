Both sessions coordinate in COORDINATION.md: claim a task there before starting, mark it done with the release id.

## PUBLISH procedure: no pre-made pages (mandatory for every session: studio, build, research)

Owner rule t55u: Covex's own pre-made pages, events, markets or rooms never return; only user-published covenants appear.

Before every flip of `/var/www/covex`, from `/srv/covex/studio/frontend`:

1. `npx vitest run src/lib/__tests__/noPremadePages.test.js` must pass. It is in the gate list. It fails if App.jsx mounts a removed page (the old URLs may only be `<Navigate>` redirects), if Explorer lists house rows, halls, tables, market cards or search table hits, or if nav, footer, home, RouteMeta or the sitemap link to a removed route.
2. `node scripts/check-no-premade.mjs <built dist>` must exit 0. It fails on a route folder for a removed page, or on a house site name or hall label as visible copy in JS reachable from the root index.html. The list is `scripts/no-premade-denylist.json`.
3. `node scripts/check-no-premade.mjs <staged release> --allow-redirect-shells` must exit 0 just before the flip. In a staged release a removed route may only hold an index.html identical to the root shell, so nginx serves the client redirect.

4. From `/srv/covex/studio`: `nice -n 10 node conformance/run.mjs --only no-premade` must exit 0. Point it at the dist and the staged release with `COVEX_LIVE_ROOT=<dir>`; with no variable it reads the live site.

A non-zero exit aborts the publish. Never edit the denylist or the test to get green. The studio publish script (`/tmp/covex-studio-publish.sh`) runs steps 2 and 3 itself.


# AGENTS.md - house rules for changing this repository

Operational rules for anyone (human or agent) about to change something here. Every rule below
cost real time or a real outage. For each one you get the rule, the mechanism that enforces it,
and what actually breaks when it is ignored.

**This file is the agent-facing operational reference.** For project philosophy, what kinds of
contribution are wanted, and the honesty labelling policy, read [CONTRIBUTING.md](CONTRIBUTING.md)
instead. Setup and how to run the stack live in [the README](README.md#9-run-it) and
[.env.example](.env.example). Nothing here is repeated there.

---

## 0. The 60 second version

| Do this | Not this |
|---|---|
| Write with plain hyphens `-` | Em dash or en dash (a local gate rejects new ones) |
| Keep the browser tab on `Covex`, with no em dash on the site | A route name in the tab, or an em dash a visitor can see |
| Keep text inside its card or table | A long id painting past the box |
| Commit as `CovexStudio <307423056+CovexStudio@users.noreply.github.com>` | Any other name, including a near miss |
| Branch, then open a PR, then merge **locally** and push | Merge via the GitHub web UI or API |
| `cargo test --release` | `cargo test` (about 20 fake failures) |
| Run `bash scripts/ci-local.sh` before pushing, `ops/ci-full.ps1` before landing | Assume a clean tree would pass the gate |
| Prove a gate can go red, then trust it | Trust a gate because it printed OK |
| Exit non-zero when a check could not observe anything | Let "could not check" look like a pass |
| Paste the real output when you claim green | Claim green from memory |

---

## 1. No em dashes, no en dashes

**Rule.** Use a plain hyphen `-`, a comma, or a sentence break. Never U+2014 (em dash) or
U+2013 (en dash), in any file, in any language, including prose in Markdown.

**Enforced by.** `scripts/check-no-emdash.sh`, run by `scripts/ci-local.sh` and the full
local gate `ops/ci-full.ps1`. (There is no hosted CI since 2026-08-10; the local gate is the
authority.)

**The trap.** It is a **forward-only** gate: it inspects only lines your change **adds**, because
roughly 600 legacy occurrences in old comments and dated docs are grandfathered. So a repo-wide
`grep` for em dashes will show hundreds of hits and tell you nothing about whether your change
passes. Diff your own change, not the tree.

**What goes wrong.** One em dash in a docs file turned the push-triggered CI run red. The then
`deploy` workflow (retired 2026-08-10 with hosted CI) only started when a CI run **completed
successfully**, so the `bundle` job never ran, so no build artifact was ever published, so
`deploy/ship-frontend.sh` had nothing to fetch and nothing could be shipped. A punctuation choice
took out the entire deploy path for days, and nothing in the failure message said "deploy". The
gate survives the workflow: the same check is a hard step of `scripts/ci-local.sh`, which the
full local gate runs on every land.

---

## 2. Commit identity is exact and is scanned across all history

**Rule.** Every commit must be authored as exactly:

```
CovexStudio <307423056+CovexStudio@users.noreply.github.com>
```

Set it per repository, never rely on an ambient global identity:

```bash
git config user.name  "CovexStudio"
git config user.email "307423056+CovexStudio@users.noreply.github.com"
```

**Enforced by.** `scripts/separation-guard.sh` (step 3), run by the local gate. It runs,
over **all refs**:

```
git log --all --format='%an %ae %cn %ce' | sort -u | grep -i -v -E '^CovexStudio '
```

Run it against a full clone: a shallow checkout hides exactly the history it scans.

**What goes wrong.** A near miss is a hard gate failure, and **you cannot fix it with a follow-up
commit**, because the guard scans history rather than the tip. The bad commits have to be rebuilt
with `git commit-tree` (or an equivalent history rewrite) and force-pushed to your branch. Discover
this at PR time and you rewrite your branch under pressure.

**Know what this actually covers.** The check is a prefix match on one concatenated line, so it
asserts the **author name** only. Verified locally:

```
$ printf 'CovexStudio 307423056+CovexStudio@users.noreply.github.com GitHub noreply@github.com\n' \
    | grep -i -v -E '^CovexStudio '
(no output - the guard PASSES this line)

$ printf 'someone-else someone@example.com GitHub noreply@github.com\n' \
    | grep -i -v -E '^CovexStudio '
someone-else someone@example.com GitHub noreply@github.com   <- the guard FAILS this line
```

A wrong author name is caught. A committer of `GitHub <noreply@github.com>` is **not**. Do not
treat a green separation-guard run as proof the identity is fully clean.

---

## 3. Never merge through the GitHub web UI or API

**Rule.** Merge locally under the repo identity and push the result. Never click Merge, never call
the merge endpoint.

```bash
git fetch origin main
git checkout main && git merge --no-ff <your-branch>
GIT_TERMINAL_PROMPT=0 git -c credential.helper= \
  push "https://x-access-token:${TOKEN}@github.com/CovexStudio/covex.git" main
```

**Enforced by.** **Partially, and less than you would hope.** A UI merge writes the committer as
`GitHub <noreply@github.com>` and can write an account email into history. Per the evidence in
rule 2, `separation-guard.sh` does **not** reject that shape, because the author name is still
`CovexStudio`. What it does catch is a squash merge that reattributes authorship to a different
account. **Treat this rule as a discipline you keep, not a gate that will catch you.**

**What goes wrong.** Merge metadata written by GitHub is permanent. Removing it later means
rewriting history on the default branch, which invalidates every open branch and PR.

---

## 4. Never name another project, product, or company

**Rule.** No external organisation, competing project, third-party oracle product, or legacy host
appears anywhere: not in source, not in docs, not in a commit message, not in a test fixture.
Use generic wording instead ("the oracle service", "an external resolver", "a provider").

**Enforced by.** Two gates, both run by the local gate:

| Script | Scans | Scope |
|---|---|---|
| `scripts/separation-guard.sh` | tracked tree, **git remotes**, **commit authors**, **commit messages** | full history, all refs |
| `scripts/check-forbidden-names.sh` | tracked tree (excludes `node_modules`, `dist`, lockfiles) | whole tree, must be zero |

Both assemble their patterns from string fragments so the guard files never contain a forbidden
name verbatim and can pass their own scan. If you add a pattern, keep that trick.

**What goes wrong.** A commit **message** hit is as fatal as a source hit, and just like rule 2 it
cannot be fixed forward. Also note the gap: **branch names are not scanned by either gate.** Keep
them clean anyway, because a branch name ends up in the default merge commit message, and the
message *is* scanned.

---

## 5. Test and lint invocation is repo-specific

Getting this wrong produces fake failures **or** fake passes. Both have happened here.

### Backend (`backend/`)

```bash
cd backend
cargo fmt --all -- --check
cargo build --release
cargo test --release        # RELEASE IS MANDATORY
cargo clippy --release -- -D warnings
```

**`--release` is not an optimisation, it is correctness.** A `debug_assert` tripwire in the
vendored sighash implementation fires in debug builds and produces about twenty failures that are
not bugs. A plain `cargo test` makes a healthy tree look broken, and people then "fix" things that
were never wrong.

**The tests need a real Postgres.** There are 29 `#[sqlx::test]` cases; each creates its own
ephemeral database, so the login role must be able to `CREATE DATABASE`. The full local gate
(`ops/ci-full.ps1`) stands up a `postgres:18` container on port 5433 and exports the matching
`DATABASE_URL` itself.

Without a reachable database those cases cannot run. **A run whose database-backed tests did not
execute is not a pass**, whatever the summary line says. Check the test count, not just the colour.

### zk tooling

The zk tooling that lived under `zk/` was removed from the product on 2026-08-12 (commit
`d1d9043`), and the last covenant kinds that depended on a proof went on 2026-09-07: there is
nothing to install, build or check.

### Frontend (`frontend/`)

```bash
cd frontend
npm ci
npx vitest run
npm run build
```

### Before you push

```bash
bash scripts/ci-local.sh
```

It runs the fast gates locally. **It is a strict subset, never the authority**: no
`cargo fmt`/`clippy`, no `cargo audit`, no Postgres-backed test run, no `npm audit`.
`ops/ci-full.ps1` is the gate (see rule 9). There is no git hook installed in this repository,
so nothing runs any of this for you automatically.

---

## 6. A gate is not trusted until you have watched it fail

**Rule.** Before relying on any check, break the thing it protects, watch it go red, restore, watch
it go green. When you add a gate, add a `.selftest.sh` beside it that does this automatically.

**Enforced by.** The convention is real and visible: the selftest runs **first**, immediately
before the gate it proves (`scripts/ci-local.sh` labels every such step `verifier first`, and
the full local gate runs that script).

```
scripts/check-no-lucide-barrel.selftest.sh
scripts/check-treasury-address-agreement.selftest.sh
scripts/check-deploy-freshness.selftest.sh
deploy/server/covex-selfcheck.selftest.sh      (proves the on-box watchdog checks can go red)
deploy/server/covex-autodeploy.selftest.sh     (proves a dead credential kills the deployer loudly)
```

(Two selftests died with the things they proved. `check-backfill-public-guard` went on
2026-08-10 with the resolver failover - there is no public-node mode left to guard.
`check-ci-gates-ran` went on 2026-09-06 with `ci.yml`, the last workflow file: it graded hosted
runs, and there are none to grade; see rule 9.)

**The two failure shapes that keep recurring here.** Both are real incidents, not hypotheticals:

**(a) The gate's input is pre-filtered by its own caller.** The lucide barrel gate passed a git
pathspec that required a directory level, so `frontend/src/App.jsx` and `main.jsx` (the eager entry
pair the gate exists to protect) were never scanned at all, and neither was any `.ts`/`.tsx`
source. The gate was green because it was reading a set that could not contain a violation.

**(b) A check pinned to a literal quietly stops matching.** On 2026-08-06 the backfill guard
reported "intact" for a tree whose forward-window clamp had been rewritten to
`forward_window_for(false)`. The gate only asked whether the clamp was **called**, never whether it
was fed the public-node signal, and it accepted a renamed callee on a prefix match. (That gate and
the failover it guarded are both gone now; the lesson is what remains.)

A selftest that plants each of those specific mutations and demands red is what stops a gate rotting
into decoration.

**The gate of gates is dead - watch its grave.** `check-ci-gates-ran.sh` existed (deleted
2026-09-06 with the last workflow file) because a hosted run is green when nothing *failed*,
which is not the same as everything *passing*. Hosted CI is gone, and so is that script, but the
failure shape is not: if you add a step to `scripts/ci-local.sh` or `ops/ci-full.ps1`, make sure
a step that silently stops running would be NOTICED (the full gate prints per-stage verdicts and
exits 2 on "could not run"; keep it that way).

---

## 7. "Cannot verify" must exit non-zero, and must not look like a pass

**Rule.** A check that could not observe what it grades exits **2**, distinct from pass (0) and
fail (1). Never let missing inputs, a missing tool, or an unreachable endpoint fall through to
success.

**Enforced by.** Convention, applied consistently and worth copying:

| Script | Refuses to pass when |
|---|---|
| `scripts/check-deploy-freshness.sh` | endpoint unreachable or repo unusable (exit codes documented in its header) |
| `scripts/check-doc-links.sh` | it extracted zero links, so it graded nothing |
| `scripts/check-spa-only.sh` | `frontend/src` is absent |
| `scripts/check-no-mysql.sh` | the manifest it reads is missing |
| `ops/ci-full.ps1` | a stage could not run at all (exit 2, never a pass) |

**What goes wrong.** Silence is the most dangerous verdict a gate can return, because it is
indistinguishable from success in a green summary. Everything in rule 6 happened downstream of a
check that had nothing to say and said "OK".

---

## 8. Never claim a green you did not see

**Rule.** If you say a gate passed, paste its actual output. If you could not run it, say exactly
that and say why. An honest gap is useful; an unsupported claim poisons every later decision that
rests on it.

**Enforced by.** **Nothing. There is no gate for this one.** It is the only rule in this file that
depends entirely on the person writing the summary, which is precisely why it is written down.

---

## 9. There is no hosted CI - the local gate is the only gate

**Hosted CI was deleted on 2026-08-10 by owner decision.** It had been sitting behind a billing
block, which meant a green-looking repository whose gates could not actually run - the exact
silent failure this file exists to prevent. The deploy workflows and the external liveness alarm
(`ops-watch.yml`) went that day. The last workflow file, `ci.yml`, survived a merge and was
deleted on 2026-09-06 together with `scripts/check-ci-gates-ran.sh`, the script that only ever
graded hosted runs. **No workflow file remains**, and nothing on GitHub builds, grades or ships
anything.

What this means in practice:

- `ops/ci-full.ps1` (exit 0 only; exit 2 "could not verify" is NOT a pass) is the merge
  authority. `scripts/ci-local.sh` is the fast subset for the inner loop, and the full gate runs
  it as one of its stages.
- Nothing runs the gate for you. No push, PR, or schedule triggers anything anywhere.
  If you did not watch the gate finish green on your tree, it did not run.
- The old scheduled-run rot-catching (advisory databases, toolchain drift) is nobody's job
  now. Run the full gate on an unchanged tree once in a while; a red on a tree nobody touched
  is the rot alarm.
- The box-is-dead alarm that `ops-watch.yml` used to provide from outside has no replacement;
  `deploy/server/ALERTING.md` states that gap on purpose rather than papering over it.

**So: nothing on GitHub grades a commit, and nothing on GitHub ships one.** The run that ships
is the FULL local gate inside `ops/land.ps1`, recorded as the `gate-pass/<sha12>` tag the box's
autodeploy demands (rule 11). If you are asking "did this commit produce something shippable",
the answer is that tag, not any run list.

---

## 10. Secrets

**Rule.** Read credentials **by name** from the environment. Never echo one, never paste one into
a file, never commit a token, key, seed, or connection string. Sanitise any output that could
contain one before quoting it.

**Enforced by.** Partly by design rather than by a scanner:

- `deploy/ship-frontend.sh` and `deploy/ship-backend.sh` read `COVEX_HOST`, `COVEX_SSH_KEY` and a
  GitHub token by name and state it: *"These are read by name and never printed."*
- There is **no SSH credential for the production box in repository secrets**, deliberately.
  The retired deploy workflows refused to SSH from CI, and the reasoning outlived them: a key to
  this box reaches the mainnet node, Postgres, and the service that confirms payments, and anyone
  who could land a workflow file (plus every third-party action any workflow pulls in) would be
  one step from it. The box pulls instead ([deploy/server/AUTODEPLOY.md](deploy/server/AUTODEPLOY.md)),
  so no credential for it exists off the box. Never add one.
- [.env.example](.env.example) documents every variable with its default. Add new variables there,
  with a placeholder value, never a real one.

**Related non-negotiable.** The backend holds no oracle key, referee key, or signing key of any
kind, and it refuses to boot if `COVEX_ORACLE_KEY`, `REFEREE_KEY`, or
`COVEX_REQUIRE_ORACLE_SIGNING` is set. See [CONTRIBUTING.md](CONTRIBUTING.md) for the full policy.

---

## 11. Operational traps (this repo touches a live box)

Everything below is substantiated from `deploy/` in this repository.

### `COVEX_HOST` already contains the username

**Rule.** `COVEX_HOST` is a full ssh destination, `user@host`. Never prepend a user to it.

**Enforced by.** A preflight in both `deploy/ship-frontend.sh` and `deploy/ship-backend.sh` that
hard-fails before any connection is opened:

```
FATAL: COVEX_HOST must already include the user (user@host). Prepending one by hand is how
       an agent got a box's fail2ban to lock it out for an hour and a half.
```

**What goes wrong.** A doubled user produces repeated failed auth attempts, fail2ban bans the
source address, and the operator is locked out of the box for about 90 minutes. That is 90 minutes
with no way in during a deploy. The whole environment is validated **before** the first connection
for exactly this reason: a deploy that dies halfway with a cryptic ssh error is how a box ends up
in an unknown state.

### Shipping is AUTOMATIC again, and the box builds what it ships

**Updated 2026-08-12: the autodeploy is live, rebuilt on the evening of 2026-08-10 to build on
the box.** The history matters, so it stays. The first `covex-autodeploy` polled `main` and
installed hosted-CI artifacts for it; when hosted CI was retired on 2026-08-10, that
precondition became one that could silently never fire again. Owner decision: an automation
whose precondition can silently never fire again is a zombie, and this repo does not keep
zombies - things die fast and loudly here. The timer was disabled, the unit was deleted from
`deploy/server/`, and for part of that day shipping really was a manual owner action. The same
evening the autodeploy came back REBUILT with the zombie precondition designed out: no CI
artifact anywhere in its path, the box builds backend and frontend itself from gate-pass-tagged
source, and the timer was re-enabled once `gate-pass/558f0bb0e7aa` had proved the rebuilt path
end to end. Guidance that still calls shipping manual is describing that same-day gap, not the
present; [deploy/server/AUTODEPLOY.md](deploy/server/AUTODEPLOY.md) is the current operating
manual.

**Rule.** The merge authority is the FULL local gate (`ops/ci-full.ps1`, exit 0 only; exit 2
"could not verify" is not a pass), and landing is `ops/land.ps1`: it merges locally, runs the
full gate on the merged tree, and pushes `main` with an annotated `gate-pass/<sha12>` tag. That
tag is what the box trusts: `covex-autodeploy` refuses any commit that does not carry one, so a
hand-pushed `main` with no tag sits undeployed by design. When production is behind `main`, do
not widen `COVEX_MAX_DEPLOY_LAG_HOURS` to quiet the freshness alarm; find out why the deployer
is refusing, or revert the merge.

**Rule.** Treat a merge to `main` as a production deploy, because it is one. Once `ops/land.ps1`
pushes the merge together with its `gate-pass/<sha12>` tag, the box installs that exact commit
on its own, usually within minutes: `covex-autodeploy.timer` polls the head of `main` every five
minutes, verifies the tag, builds backend and frontend from that source, and runs
`deploy/install-binary.sh` for it, if and only if the box is well enough to take it (structured pause
absent, node healthy, commit not quarantined, no backup running, rate limit clear - the full
precondition list is in [deploy/server/AUTODEPLOY.md](deploy/server/AUTODEPLOY.md)). The manual
scripts, `bash deploy/ship-backend.sh` and `bash deploy/ship-frontend.sh`, remain the recovery
and fallback path: for a paused timer, a quarantined commit, or shipping a specific non-HEAD
commit (they still speak the retired artifact protocol, so what they can ship shrinks as those
artifacts age out; see deploy/SESSION-A-RUNBOOK.md). Do not merge to `main` anything you would
not put in front of a paying customer five minutes later.

**Enforced by.** The shipping itself by `deploy/server/covex-autodeploy.{sh,timer}` on the box
(its decision functions graded by `deploy/server/covex-autodeploy.selftest.sh`), and the
installer's refusal and rollback paths by `deploy/install-binary.selftest.sh`. The staleness
watchdog moved ONTO the box with the 2026-08-10 retirement of hosted CI: the deploy-freshness
block in `deploy/server/covex-selfcheck.sh` runs every 30 minutes, reads the deployer's
`last-run.txt` (so a dead deploy loop is itself an alarm), and compares `/status.git_commit_full`
from the live service (baked in at compile time by `backend/build.rs`, so a runtime directory
reset cannot fake it) plus the bundle's `build-info.json` commit against `origin/main`. A
pending deploy is reported; a gap older than `COVEX_MAX_DEPLOY_LAG_HOURS` (default 24) fails,
which raises a tracked issue through the box's own alert path (`OnFailure=covex-alert@`).
`deploy/server/covex-selfcheck.selftest.sh` proves those checks can go red;
`scripts/check-deploy-freshness.sh` remains the same comparison runnable from any workstation.
What staleness MEANS has changed: production behind `main` for hours no longer means a human
forgot to ship, it means the automation is refusing or broken - read
`/var/lib/covex-autodeploy/last-run.txt` and the quarantine file before reaching for the manual
path.

**What goes wrong.** On 2026-08-05 the live backend was **fifty commits behind `main`** and nothing
was red anywhere: the service was up, CI was green, every PR was merged. The frontend had the same
disease, ten days stale and serving no security headers. Twenty commits of drift again on
2026-08-08. That is why deploys are no longer manual: the alarm worked both times and the gap
reopened anyway, because every merge still needed a human at a keyboard. The grace period stays
short and deliberate, because an alarm that is always on gets muted, and that is how the
50-commit drift survived. One more iteration of the disease is worth remembering: the first
autodeploy waited silently on a CI artifact precondition that stopped being able to fire,
which was the same failure with better branding (fixed by the 2026-08-10 move to on-box
builds from gate-pass-tagged source). The freshness alarm is the one piece that survived
every iteration, because it watches the OUTCOME (what is live vs what is merged) rather
than any mechanism.

### Line endings are pinned, and a CRLF is a production outage

**Rule.** Do not fight `.gitattributes`, and do not commit CRLF into the files it pins.

**Enforced by.** `.gitattributes` pins `*.sh`, `deploy/server/*`, `*.service`, `*.timer`, `*.conf`
and `*.address` to `eol=lf`.

**What goes wrong.** These files are copied **verbatim** onto a Linux box by the ship scripts. A
CRLF in a systemd unit or an nginx config is a parse error there, not a cosmetic issue. Worse,
`*.address` files are embedded byte for byte by both builds (Rust `include_str!`, Vite `?raw`) and
compared by `scripts/check-treasury-address-agreement.sh`. A Windows checkout without these rules
would make the two sides differ by a line ending alone, on the money path.

### The binary that installs is built from source the gate proved

**Rule.** Do not hand-build and hand-copy a backend binary or a frontend bundle to the box, ever.
When the owner deploys (manually, since the autodeploy died on 2026-08-10), the box builds for
itself, from source it verified is at a `gate-pass/<sha12>`-tagged commit (the tag is pushed by
`ops/land.ps1` only after the full local gate exited 0 on that exact tree). No compiled artifact
travels from a workstation to production (owner directive 2026-08-10).

**Enforced by.** Discipline plus `deploy/install-binary.sh`, which still runs as root, still
verifies the sha256 it is handed, and still reinstalls the previous binary on a failed restart.
(The autodeploy script that enforced the tag check mechanically is deleted; its tag-verification
pattern - exact match, `git rev-parse HEAD` equality, `cargo build --locked` - is the template
for the future server-build deploy script.)

### The money gate

`scripts/check-treasury-address-agreement.sh` asserts that the address the site shows a paying
customer and the address the payment verifier monitors are the same. They were different on
2026-08-05: customers paid an address nothing was watching, no tier was ever credited, and nothing
was red. Its selftest runs first and feeds it trees where the address is absent, renamed, emptied,
or unwired, demanding red for each. **Never weaken this gate to make a change land.**

`POST /broadcast` (`backend/src/broadcast.rs`) is on the browser test harness's value-moving list
and stays there, but it is worth saying what it is: a relay. It accepts a transaction the CLIENT
already signed and hands it to this box's own node, exactly as a public indexer's submit endpoint
would. It holds no key, signs nothing, writes no row and credits no account, so by itself it moves
nothing; the signing happened in the caller's wallet before the request existed. What makes it
value-moving in the harness is that a spec which reaches it has already signed with a real key,
and that is the thing no test may do. Its unit tests drive a fake node and prove that every
refusal (wrong network, malformed body) happens before the node is touched and that a silent
node is reported as "outcome unknown" (504), never as a rejection.

---

## 12. The tab stays Covex, and the site shows no em dash

**Rule.** Two rules, and they do not change.

1. The browser tab title is exactly `Covex` on every page of this site. Route names stay in the share card. They do not go in the tab.
2. This site never shows an em dash (U+2014). A missing figure is a hyphen.
3. Text stays inside its box. A long id must not paint past a card or a table. `frontend/src/index.css` wraps `p, li, dd, dt, td, th, h1, h2, h3, h4, figcaption, label, a` with `overflow-wrap: anywhere`.

**Enforced by.** `scripts/check-site-rules.sh`, proved first by `scripts/check-site-rules.selftest.sh`, and run by `scripts/ci-local.sh`. The words live in `frontend/src/siteRules.js`. `RouteMeta` assigns `document.title = SITE_TAB_TITLE` and nothing else. The gate reads the whole shipped frontend, not the diff, so an old em dash on a page is still a failure. It also refuses a checkout whose stylesheet dropped the wrap rule.

**What goes wrong.** The tab used to take the route name after every click (`About · Covex`, `Pricing · Covex`). A visitor who moved around the site never stayed on the name of the product. Empty figures also rendered an em dash. Rule 1 does not catch that, because it only grades lines a change adds.

---

## Adding a new rule here

1. Verify it against this repository first. A rule stated wrongly is worse than one omitted,
   because someone will follow it.
2. Name the script or job that enforces it, or say plainly that nothing does.
3. Say what actually broke. "No em dashes" is arbitrary; "an em dash killed the deploy path for
   days" is remembered.
