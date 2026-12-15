# Outbound network posture (egress)

Every destination this backend (and its operator scripts) can open a connection to, with the
knob that configures it, its timeout, its retry/cap behaviour, and its cache. **There is no
egress allowlist (no `IPAddressAllow=`, no ufw outbound rules), and that is a reviewed
decision, not an omission** - every destination is enumerated here, and the set is now fully
static: the public-resolver failover (the one runtime-discovered destination this file used to
carry) was DELETED by owner decision on 2026-08-10. On 2026-08-07 the box sat on public
resolver nodes for 22.4 continuous hours and nothing said so; the failover hid a dead node
behind borrowed data. Now a dead kaspad is a loud outage: the crawler stalls, /status says
stalled, and the alarms fire.

## Backend, at runtime

| Destination | Configured by | Timeout / cap | Notes |
|---|---|---|---|
| Own kaspad, wRPC (`ws://127.0.0.1:...`) | `KASPA_WRPC_URL`, `KASPA_WRPC_URL_MAINNET`, `KASPA_WRPC_URL_TN10`, `KASPA_WRPC_URL_TN12` (explicit, required - no defaults) | client-internal reconnect loop | The ONLY chain-read destination. There is no failover: a kaspad outage is a product outage by design (die fast, loudly), never a silent switch to community infrastructure. |
| `https://api.knsdomains.org` | `KNS_API_BASE` (defaults to that host) | per-request HTTP timeout in `resolve.rs` | KNS domain -> owner lookups for named covenants. |
| `https://indexer.kaspa.com` (`/health` only) | `COVEX_EXTERNAL_CROSSCHECK=1` gates it entirely (ships OFF); `COVEX_EXTERNAL_CROSSCHECK_BASE` exists for tests only, production never sets it | one GET per 180 s tick, 20 s timeout, at most 4 attempts per tick with 2/4/8 s backoff; a fully failing tick is proven in tests to fit inside the interval | `backend/src/external_crosscheck.rs`. Read-only smoke alarm against a public third-party covenant index; since 2026-08-12 the explorer's "Total Kaspa covenants" headline also reads the cached snapshot, source-labelled. Never written to our tables, never read by a money path, never on a request path (handlers read the cache). This row was missing when the module landed on 2026-08-06; it is the first runtime egress to this host and belongs in this table. |
| `https://api.kaspa.org` (`/transactions/{id}` only) | always on for mainnet payment attribution; `COVEX_PAYER_RESOLVER_BASE` exists for tests only, production never sets it | one GET per PENDING tier payment per 15 s verifier tick, 20 s timeout; a failed lookup is retried at most once per 60 s per tx; confirmed payments are never re-queried (treasury UTXOs are never swept, so the settled set only grows) | `backend/src/payer_resolver.rs`, added 2026-08-17. Resolves WHO PAID a treasury funding tx (input[0]'s previous address), because the UTXO scan cannot name a sender, and misreading its owning address as the payer credited every mainnet sale to the treasury's own account. This one IS read by a money path - the single owner-approved exception (2026-08-17) to the crosscheck rule above - and the exposure is bounded on purpose: it decides only WHICH address an already-node-verified payment credits, never whether a payment exists, its amount, or its finality (all still our node); every answer is validated (echoed tx id, accepted flag, parseable mainnet address) and any failure leaves the payment pending rather than crediting a guess. |
| `https://api.kaspa.org` (`/info/market-data` only) | runs ONLY while the pricing file says `"currency": "EUR"` (`backend/src/pricing.rs` `needs_rate`): a KAS file, and a box with no file, never contact it; there is no separate switch. `COVEX_RATE_SOURCE_BASE` exists for tests only, production never sets it | one GET per 300 s, 20 s timeout, at most 4 attempts per refresh with 2/4/8 s backoff (the whole schedule is proven in tests to fit inside one interval); no credential, no identity header; the rate is cached in memory with its fetch time and is STALE after 1800 s, after which nothing is quoted (no fallback rate, no last-known-good) | `backend/src/rate.rs`, added 2026-09-06 with euro pricing (deploy/TIER-PRICING.md). Reads `current_price.eur` and nothing else. This one IS read by a money path, the second owner-approved exception to the crosscheck rule above, and its exposure is bounded the same way: it decides only what a euro price is in KAS today, never whether a payment exists, its amount, or its finality (all still our node). Every answer is validated (finite, above zero, inside 0.0001..100 EUR per KAS) and a failed or stale fetch takes the paid tiers OFF SALE rather than pricing them from a guess. Every quote shown is first written to `tier_quotes` (migration 0014) and the verifier credits a payment against the LOWEST figure quoted in the last 3600 s, so a rate that moves after a page quoted a figure never makes an honest payer's payment short. |

## Edge (nginx), at runtime

The reverse proxy is the newest thing on this box that opens an outbound connection, and the
only one that opens one for a PLAIN PAGE LOAD rather than for an API call (the KNS lookups above)
or for a timer. Both rows are the same feature:
the live DAG backdrop, relayed so that no visitor's address reaches the party that renders it
(`deploy/dag-relay.mjs`, and the two `location ^~ /dag` blocks in `deploy/nginx-covex-site.conf`).

| Destination | Configured by | Timeout / cap | Notes |
|---|---|---|---|
| `https://kgi.kaspad.net` (the visualizer's page and its static assets) | the `location ^~ /dag/` block; resolved per request through the box's own resolver, so a DNS failure there is a 502 on the backdrop and never a refused nginx start | `proxy_connect_timeout 5s`, `proxy_read_timeout 20s`, `limit_req` 15r/s per address with a burst of 30, `proxy_cache_valid 200 10m` | About 380 KB per cold cache window. Upstream TLS is verified against the system trust store, because these bytes are re-served from this origin as first-party script. No cookie, referer, language or client address is forwarded; the only identity sent is `covex-dag-relay/1.0`. |
| `https://kgi.kaspad.net:3147` (the visualizer's data API) | the `location ^~ /dag-api/` block | same timeouts and limiter, `proxy_cache_valid 200 1s` with `proxy_cache_lock on` | One upstream request per distinct URL per second at most, no matter how many viewers are open: that is what the one second cache buys, and its cost is that every viewer sees the same second of DAG. Measured 2026-09-08 over three 60 s windows: one open viewer is 0.9 to 1.05 requests a second and about 47 MB of egress an hour, so the 300 GB monthly alarm below is roughly 5,700 viewer hours of headroom. The 200 ms constant in the upstream's code is its render tick, not its poll: with a one second cache answering half the polls in about a millisecond the client rate did not move, so one a second is the app's own cadence. An `/embed/` widget on somebody else's page carries the backdrop too and costs the same per open page. |

## Operator scripts (run by hand, on the box)

| Script | Destination | Timeout / cap |
|---|---|---|
| `deploy/import-archival-covenants.sh` | `https://indexer.kaspa.com` | `curl -sf --max-time 60`, `MAX_PAGES=200` (refuses, never truncates, at the cap), 1.5 s throttle between pages |
| `deploy/reclassify-covenants.sh` (supersedes `enrich-imported-categories.sh`, removed) | `https://indexer.kaspa.com` | same shape: `--max-time 60`, `MAX_PAGES=200` with the same refuse-at-cap rule, 1.5 s throttle, named UA |

## Scheduled operator units (systemd timers, on the box)

| Unit | Destination | Timeout / cap | Notes |
|---|---|---|---|
| `covex-offsite.service` | `git@github.com` (ssh, port 22) | `TimeoutStartSec=1800`; twice daily at 06:30 and 18:30 UTC; one window is about 40 MB pushed and the same re-downloaded to verify | The only destination this box pushes DATA to. What leaves is age ciphertext only, and the script refuses to send anything whose first 21 bytes are not the age header. |
| `covex-reclassify.timer` (daily 05:10 UTC, added 2026-08-12 with classification v2) | `https://indexer.kaspa.com` | one bounded pass: ~93 paginated GETs at a 1.5 s throttle, `curl --max-time 60`, 4 retries with backoff, named UA (`covex-reclassify/1.0`); `TimeoutStartSec=1800` kills a wedged run | Runs `deploy/reclassify-covenants.sh` from the autodeploy's gate-verified checkout. Refuses at the page cap rather than truncating, refuses a mass retraction above `RECLASSIFY_MAX_RETRACT_PCT` (default 20%), and any refusal fails the unit into `covex-alert@` - a pass that stops running raises an issue instead of rotting. |

`covex-offsite.service` is the first scheduled outbound connection on this box, so it is the
first entry that is not an operator typing a command. Two things bound it. It is a single host
reached over ssh with a fixed key, so there is no resolver-discovered failover set to reason
about, and it carries a **deploy key scoped to one repository**: authenticating with it answers
`Hi CovexStudio/covex-backups!` and it can reach nothing else, so a stolen box key is not a
foothold in anything but a pile of ciphertext.
## Alerting, on a timer

| Unit | Destination | Timeout / cap |
|---|---|---|
| `covex-alert@.service` (fired by `OnFailure=`) and `covex-selfcheck.timer` (every 30 min) | `https://api.github.com` | `curl --max-time 25`; one request to list issues plus one to create or comment. Repeat failures are suppressed to at most one comment per 6 h, so a flapping unit cannot turn into a request loop. |
| `covex-node-watchdog.timer` (every 5 min) | nothing, unless it needs to alert | The probe itself is entirely local: loopback HTTP to `127.0.0.1:3006`, `systemctl`, and the journal. It contacts the network ONLY to deliver an alert, and then only through the two rows below. Three consecutive bad probes are required before the first message and at most 4 messages are sent per continuous incident, so a flapping money path cannot become a request loop. |
| `covex-notify.sh`, Telegram backend (only when this project's own bot credential exists) | `https://api.telegram.org` | `curl --max-time 25`; one POST per alert, body truncated to 3800 characters. The bot token is fed to curl on stdin via `--config -`, so it never appears in `ps`. |
| `covex-staging-autodeploy.timer` (every 15 min) | `https://api.github.com`, and on a change the artifact storage host GitHub redirects to | `curl --max-time 40` to list artifacts; when nothing has changed that is the whole tick. On a change: one redirect fetch plus one `--max-time 300` download of about 56 MB. Bounded by how often `main` goes green, not by the timer. |
| `covex-autodeploy.timer` (every 5 min; this row added 2026-08-10 with the move to on-box builds - the unit predates it and was missing from this file) | `https://api.github.com` (head of `main`), `https://github.com` git-over-https (ls-remote of `gate-pass/*` tags; on a new commit, fetch of the source) | When production matches `main`, the tick is one API read plus one ls-remote. On a NEW gate-passed commit only, the build additionally reaches `https://index.crates.io` + `https://static.crates.io` (cargo, pinned by the committed `Cargo.lock` via `--locked`, served from the local cache thereafter) and `https://registry.npmjs.org` (`npm ci`, pinned by the committed lockfile, cached the same way). Bounded by how often a gate-pass tag appears, not by the timer. |
| one-time operator action, 2026-08-10 (not a unit) | `https://sh.rustup.rs`, `https://static.rust-lang.org` | The Rust toolchain install to `/opt/rustup` + `/opt/cargo` (and a user-level copy for interactive work). Re-contacted only when an operator deliberately updates the toolchain; nothing scheduled touches these hosts. |

Nothing is sent unless something has failed, and the body is redacted before it leaves the box
(tokens, age identities, connection strings, `password=`/`token=`/`api_key=` pairs, private-key
blocks). See `deploy/server/ALERTING.md`.

## Identity rule

Covex must never present a shared identity to a third-party endpoint. No API key, account,
custom `User-Agent`, contact address, or analytics identifier used by this backend may be one
that is also used anywhere else by its operator. The backend sets no `User-Agent`; the two
archival scripts each send a per-script UA naming only this project
(`covex-archival-import/1.0` and `covex-reclassify/1.0`, both `+https://covex.studio`), which
identifies the traffic to the third party without borrowing an identity from anywhere else.

The offsite sync is the one place a credential does leave the box, and it holds to the same rule:
it uses a dedicated ed25519 deploy key generated on this box, never the account-wide token, and
that key is authorised on exactly one repository. It is not shared with any other destination and
grants no access beyond it.

## What watches all of this

Enumerating every destination is only half the job: the list above is what egress is *supposed* to
be, and nothing in it notices when reality diverges. `covex-selfcheck.sh` (every 30 min, alerting
via `deploy/server/ALERTING.md`) is the other half. It reads only local sources - **no hosting-
provider API token lives on this box**, because that credential can power off and rebuild the
server - and fails on any of:

- a port-53 socket bound anywhere but `127.0.0.0/8` or `::1` (an open resolver is the amplification
  vector that gets a host to send an abuse notice);
- a warning above 300 GB and a hard failure above 600 GB out this month, accumulated from
  `/proc/net/dev` across reboots. The split preserves the early signal while the 50 Mbit/s rate
  gate catches an active flood immediately;
- more than 50 Mbit/s sustained since the previous sample, against a measured 0.048 Mbit/s;
- any process holding more than 40 established **outbound** sockets, against a measured maximum of
  8-10 (kaspad's peers).

(The resolver-failover checks that used to sit in this list - supervisor silence, prolonged
public-node residency, failover flapping - died with the failover itself on 2026-08-10.)

Every threshold is env-overridable, so a legitimate change (more peers, a busier month) is an
operator decision recorded in the unit rather than a code change. Every check has been driven red,
green, and blind - see ALERTING.md, "Proving the egress gate can fail".

## What is deliberately NOT here

- No telemetry, no error-reporting SaaS, no package-registry calls at runtime.
- The frontend is a static bundle; its egress is the browser's, governed by the CSP at the
  serving edge, not by this document. Until 2026-09-05 that sentence hid a gap: the edge's
  policy constrained nothing but plugins, framing, base tags and form targets, and this file
  named no browser-side destination at all. The table below closes the naming half; the
  policy half is the CSP track.

## Browser-side egress (measured, not recalled)

What a visitor's browser contacts on a page load, measured in a real browser on every route the
router registers and every static page the artifact serves, by
`frontend/scripts/measure-asset-graph.mjs`. The measurement is committed as
`docs/security/asset-graph.local.json`, rendered as `docs/security/ASSET-GRAPH.md`, and held
true by `scripts/check-asset-graph-drift.sh` on every land. Counts below are the number of
measured pages (41 in the local measurement) on which the origin is contacted; each row is a
third party that sees the visitor's IP address and page.

| Destination | Contacted from | What for | Pages |
|---|---|---|---|
| `https://api.kaspa.org` | fallback only (`lib/kaspaPublicApi.js` for the recover page, `wallet/core/broadcast.js`, `lib/redeemer/covenantRedeemer.js`) | live locked balances and UTXOs for the recover page, and the signed-transaction submit, ONLY when this site's own API is unreachable or answers 5xx; the explorer and the covenant page ask this site's API alone and never fall back; a page load reaches it on no route | 0 |
| `https://www.youtube-nocookie.com`, `https://player.vimeo.com` | user action only (`lib/puckBlocks.jsx` VideoFacade) | a creator's video, framed when a reader presses play on a first-party cover that names the host; a page load reaches neither | 0 |
| `wss://api.kaspa.org`, `wss://kas.fyi` | user action only (`lib/kaspaPublicApi.js`, the fallback broadcast path) | a direct node socket when both this site's relay and the public REST endpoint are down; never opened by a page load | 0 |

**Every count in that column is 0, and that is the point of the table now.** Three changes over
three days empty it: on 2026-09-06 the chain reads, the broadcast and the creator videos moved
behind this origin or behind a click, on 2026-09-07 the brand fonts moved onto this origin, and
on 2026-09-08 the live DAG backdrop came back ON by default with every byte relayed through this
origin, so it is not browser egress at all any more and has no row here. The regenerated local
measurement records no third-party frame on any of the 41 pages and no third-party request on any
of them. A visitor who loads a page and does nothing tells nobody but this site that they were
here.

The DAG backdrop is where that sentence costs something, and the cost is a row in the edge table
above rather than a row here: the requests did not stop, they moved onto this box, which now
makes them on the visitor's behalf and sees them. That is a real trade and it is stated on
the privacy page. The header control only pauses the motion.

Same-origin traffic (`/api/`, `/api/ws`, the assets) is not egress and is not listed. The chain
reads and the broadcast the first row used to carry on every explorer load are served by this
backend since 2026-09-06 (`backend/src/broadcast.rs`: `GET /address/{addr}/balance`,
`GET /address/{addr}/utxos`, `GET /address/balances`, `POST /broadcast`, all answered by the
node this box runs). The origins stay allowlisted by exact origin for the fallback and the user
action named in each row, and this table is the record of when each one can be reached.

Fonts are not in the table because they stopped being egress on 2026-09-07. The brand faces
(Inter, JetBrains Mono, Chakra Petch) are served from this origin out of `frontend/public/fonts/`,
declared by `frontend/src/fonts.css`, and the policy's `font-src` and `style-src` name no font
provider. Until that change the shell fetched a font stylesheet from `https://fonts.googleapis.com`
on every page (38 of the 41 measured) and the font files behind it from `https://fonts.gstatic.com`;
this table also carried a row for `https://rsms.me`, a stylesheet the page designer's dependency
imports, which `frontend/vite-plugin-drop-external-css-imports.js` had already been stripping from
the build, so that row described a fetch no measured page made. The production measurement
(`docs/security/asset-graph.production.json`) still records the two provider origins until it is
next taken against a deployment that carries this change.
