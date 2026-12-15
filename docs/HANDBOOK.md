# Covex handbook

This is the longer runbook: what the product is, how a covenant page is built, the public API, tiers, and how to run the stack. The repository front door is [README.md](../README.md). Where a sentence here and the code disagree, the code is the one to trust. Live numbers move. Read them from [covex.studio](https://covex.studio) and `GET /api/status`.

<div align="center">

  <h1>Covex</h1>

  <br><br>

  <a href="https://covex.studio"><img src="https://img.shields.io/website?url=https%3A%2F%2Fcovex.studio&label=covex.studio&up_message=live&down_message=down&style=flat-square" alt="Live site"></a>
  <img src="https://img.shields.io/badge/network-Kaspa%20·%20covenants%20live-1f6feb?style=flat-square" alt="Network: Kaspa, covenants live">
  <img src="https://img.shields.io/badge/backend-Rust%20·%20Axum-b7410e?style=flat-square" alt="Backend">
  <img src="https://img.shields.io/badge/frontend-React%2019%20·%20Vite-61dafb?style=flat-square" alt="Frontend">
  <img src="https://img.shields.io/badge/data-100%25%20on--chain%2C%20zero%20placeholders-2da44e?style=flat-square" alt="Data policy">

  <h3>The Covenant Explorer &amp; Studio for Kaspa</h3>

  <p><strong>Index every covenant. Make every covenant interactive. Design, verify, and ship covenants and the beautiful websites people use to act on them. Covenants are live on Kaspa.</strong></p>

  <p>
    <a href="https://covex.studio"><b>covex.studio</b></a> ·
    <a href="https://covex.studio/api/openapi.json">API (OpenAPI)</a> ·
    <a href="https://covex.studio/whitepaper">Whitepaper</a> ·
    <a href="https://covex.studio/treasury">Treasury</a> ·
  </p>
</div>

---

> **Status.** Covex runs on Kaspa mainnet. The live backend, covenant indexer, site, hosted wallet, and Studio are deployed together from one identified commit. `/api/status` is the live source for node connection, sync, network, and build identity.

> **Move the origin.** To stand this stack up on Azure (or any new VM) after the current box is gone, follow [deploy/HOSTING.md](deploy/HOSTING.md). Live nginx and systemd as of 29 Oct 2026 are under [deploy/live-box/](deploy/live-box/).

> **Product scope.** Covex ships chain-enforced covenant primitives, an Explorer, a compiler and deploy flow, a creator-controlled Studio page for each deployed covenant, and a first-party hosted wallet. Historical parimutuel tickets remain visible only for status and buyer recovery; new market funding and settlement broadcasting are disabled on mainnet.

> **What ships with real funds today.** Mainnet support is decided by the selected route and its live preflight. Supported built-in scripts and a freshly compiled SilverScript redeem can be funded when that exact route passes. Paying never widens deploy policy, wallet compatibility, or recovery support. Save the exact script and every required key, secret, witness, and delay before funding.

> **What the explorer shows.** No placeholder data, ever, but "real" is not the same as "created on Covex". Archival imports carry their provenance and conservative enforcement label. Counts and balances move, so use the live API rather than a dated README snapshot.

> **Script engine.** The in-tree Atlas is 256 opcode bytes: 210 engine-executable, 6 disabled (`OpLeft`, `OpRight`, `Op2Mul`, `Op2Div`, `OpLShift`, `OpRShift`), 38 reserved-unknown, and 2 always-illegal (`OpVerIf`, `OpVerNotIf`). The execution oracle is rusty-kaspa v2.0.1 with covenants enabled. The production node binary is kaspad 2.1.0 as of 2026-09-30. Script construction stays on kaspa-txscript 0.15.0. The public gap is [frontend/public/GAP.md](frontend/public/GAP.md). The changelog is [frontend/public/changelog.md](frontend/public/changelog.md). [SHIP.md](SHIP.md) is the handoff. Those files are not installed on the live site by being written here.

---

## 1. What Covex is 

Covex is the place where **Kaspa covenants live, get used, and get built**. A covenant is a script program embedded in a Kaspa UTXO that constrains how that UTXO may be spent: non-custodial, chain-enforced escrows (Covex never holds funds), vaults, vesting, fundraisers, multisig, atomic swaps, conditional payments, custom logic, and more. On Kaspa they are a first-class L1 smart-contract surface.

Covex has three jobs, and a fourth that ties them together:

| Pillar | What it means | Free? |
|--------|---------------|-------|
| **Explore** | Every covenant on the chain, discovered on-chain by independent indexers. Paginated API, keyword search, categories, a live activity feed and ticker, per-covenant lifecycle and action history, and address portfolios. | Free forever |
| **Interact** | Connect a Kaspa wallet and use the actions supported by the covenant's exact script and the current client. Review each funding, transfer, or supported recovery request before signing. | Free forever |
| **Create** | Free authoring, compiling, deployment review, and Covenant Studio. Start from a blank canvas, compose structured blocks and design tokens, or add isolated HTML, CSS, and JavaScript. Paid tiers affect labeled Explorer placement only. | Free |
| **Trust** | Every covenant page shows its lifecycle, finality, and an honest enforcement-reality badge (on-chain / hybrid / oracle-attested / decorative). The platform treasury, ranking formula, and payment history are public. | Always on |

**The big idea: covenants become websites.** A covenant can have a full interface on its public page. Studio starts from a blank canvas and offers structured blocks, responsive controls, design tokens, live data bindings, smart tools, and an advanced code terminal. Structured pages serialize to validated JSON rendered through supported components. Creator-authored HTML, CSS, and JavaScript runs inside an opaque-origin sandboxed iframe with no same-origin or wallet access. Creator code can only propose a typed request to the parent; the parent validates it, shows a native review, and routes user-originated transactions to the wallet for approval.

**Non-custodial key handling.** Covex servers and the operator do not receive or store wallet keys. The optional main-site signer keeps a key only in current-page memory while unlocked; the hosted wallet decrypts its device-local encrypted vault in the browser. Wallets approve user-originated funding, transfers, and buyer refunds. Some scripts intentionally allow a relayer spend once encoded conditions are met.

### Live on Kaspa

Covex runs on Kaspa. Covenants are live, the covenant indexer runs behind the honesty gate, and the node is live and at tip. The explorer shows **only real objects that exist on the chain**. Nothing here is seeded, simulated, or projected, and no placeholder data is ever shown. Rows that came from an archival import rather than from the Covex crawler say so in their own record (`source`, `enforcement_reality`, and a description that names the provenance), so a real-but-unverified row can never be mistaken for a Covex deployment.

| Component | Status |
|---------|--------|
| Covenant indexer | Live, running behind the honesty gate |
| Kaspa node | Live and at tip (behind_daa 0) |
| Covenants indexed | Real on-chain count, dominated today by archival imports labeled `decorative` |
| Provably paid covenants | On-chain count only. Zero so far |
| Total value locked | Real on-chain total |
| Covenant gate | `COVEX_MAINNET_COVENANTS_ENABLED` controls live covenant indexing |

The covenant gate (`backend/src/crawler.rs`) controls whether live covenant indexing is active. A bare P2SH commitment is indistinguishable from an ordinary output and is **not** counted as a covenant. That is the honesty gate: the explorer stays accurate rather than inflating numbers. ("Provably paid" always means a covenant deployed through the Covex paid flow with an on-chain treasury payment confirmed at the configured confirmation depth, never inferred from chain heuristics.)

```bash
# verify live covenant stats (a zero before the first covenant lands is the honest, expected state):
curl "https://covex.studio/api/covenants?network=mainnet&limit=1" | jq .stats
```

---

## 2. The honest enforcement-reality model

Covex labels every covenant by **who actually enforces its outcome**. This vocabulary is exact and never inflated. Read it before trusting anything.

The backend's `EnforcementReality` enum in `backend/src/covenant_catalog.rs` emits the four labels below. On the site, the `oracle-attested` enum value is displayed as "Resolver attested". Treat every label as a prompt to inspect the exact script and record, never as an audit.

| Label | What it means | Trust assumption |
|-------|---------------|------------------|
| **on-chain** | Kaspa consensus runs the redeem script and enforces its encoded spend conditions. | Verify the script, required witnesses, wallet support, and recovery path. |
| **oracle-attested** | The indexed record associates an off-chain assertion with the outcome. This label alone does not prove the redeem script checks it. | Funds are not established as script-gated to the assertion. Inspect the provider, key or hashes, status, relationship, and recovery path. |
| **hybrid** | Custody is script-locked, but release depends on an externally supplied secret or signature the DAG cannot evaluate as a real-world fact. | Kaspa checks the encoded hashes, keys, payouts, and timeouts. The outcome input is not trustless. |
| **decorative** | Discovery and display only. The covenant is a real on-chain object, but Covex is describing it, not enforcing it. Every archival import carries this label. | Trust nothing beyond "this is a real UTXO on the chain". |

### Which covenant types are genuinely on-chain vs resolver-attested

**Genuinely on-chain (the chain enforces the spend; the user's wallet redeems; no Covex key in the path):**

- **Single-sig** spend conditions.
- **Hashlock** (reveal a preimage to spend).
- **Absolute timelock** (CLTV): funds unlock at or after a block height.
- **Relative timelock** (CSV): funds unlock a number of blocks after confirmation. Verified end-to-end against the live BIP68 relative-locktime enforcement.
- **N-of-M multisig**.
- **HTLC** (hashed timelock contract), the atomic-swap and channel-funding primitive.

These script families are exercised against the real `kaspa-txscript` interpreter. Actual recovery still depends on the deployed script, required keys and witnesses, delay, network access, and compatible tooling.

HTLC, like every primitive, is covered by the engine test-suite; confirm the deployed binary version before relying on any primitive for real value.

**Outcome-dependent scripts.** These examples depend on an off-chain input. Route availability is decided by mainnet preflight and may be recovery-only or refused:

- **Two-party oracle escrow**: the redeem script requires the configured resolver key's Schnorr co-signature alongside the winner's signature.
- **Conditional-outcome covenants** (`binary_oracle_select`): the chain enforces `blake2b(revealed_secret)` and any encoded payout and timeout rules. The provider of the real-world result must be disclosed separately.
- **Conditional pool** (`conditional_pool`): two tickets (one YES, one NO) settle together. The winning ticket's owner receives both stakes minus a baked fee, bound on-chain (two inputs, one output). Same resolver hash model. v1 is exactly two tickets per settlement, not an N-bettor shared cell. Hybrid: custody on-chain; which side wins is resolver-decided.

The enforcement label advances only when the exact deployed script and live route evidence justify a stronger claim.

---

## 3. How to build a covenant and its interactive website

A full step-by-step guide with worked examples is not written yet. The short version:

1. **Create the covenant.** Open the Build page at [covex.studio/sandbox](https://covex.studio/sandbox), write and compile SilverScript, review the exact route preflight, and approve the funding transaction in your wallet. Save the redeem script and recovery material. Claim supported paths later at [/claim](https://covex.studio/claim).
2. **Design its website.** Open Covenant Studio for that covenant. Start from a blank canvas, then add, reorder, or remove structured blocks on desktop or mobile. Use responsive controls, design tokens, live `{{tokens}}`, typed action buttons, and the isolated code terminal when needed. The indexed covenant remains the source of truth for transaction targets.
3. **Preview in dark, light, and mobile.** The builder has a device-preview toggle and a page-theme picker. Every block has light-mode parity and is tested at 375px wide with zero horizontal overflow.
4. **Deploy the website.** Saving requires a server-issued single-use nonce signature from the covenant creator. The page serializes to validated JSON and renders to all visitors on the covenant page.
5. **Others interact.** Anyone who opens the covenant page sees the published interface. Creator code can propose a typed action, but the parent validates it and shows a native review. Users must verify the exact script and enforcement disclosure before approving anything.

---

## 4. The attestor model, honestly

- **The script decides what the DAG checks.** Release may depend on a committed secret reveal or a configured attestor signature. Kaspa checks only the hashes, keys, payout constraints, and timeout paths encoded by that covenant; it does not establish the underlying outside fact.
- **Disclosure is per record.** Inspect the provider identity, public endpoint, operator relationship, bound key or hashes, status, and timeout. If a required dependency is absent or unclear, do not fund it.
- **Markets are recovery-only.** Historical locked buyers retain their encoded CSV refund path. New mainnet joins, freezes, ticket funding, and Covex settlement broadcasts are disabled.

---

## 5. The non-custodial guarantee

- **Servers do not receive or store wallet keys.** The optional main-site signer holds a key only in current-page memory while unlocked. Covex Wallet decrypts its device-local encrypted vault in the browser and displays recovery material locally.
- **Covex does not custody user funds.** Wallets approve user-originated funding, transfers, and buyer refunds. Some scripts intentionally authorize a relayer spend once encoded conditions are met.
- **Destination is always derived on-chain.** When a creator-placed button on a covenant website triggers a spend, the destination address and script hash are derived server-side from the indexed covenant record, never from the button payload. A creator cannot redirect another user's funds.
- **Recovery is exact, not universal.** A supported path can be assembled locally from its redeem script and required witnesses. An arbitrary compiled script may need witness data or a satisfier the current recovery tool does not support.

### Legal & honesty

Covex hosts interfaces and records, routes wallet requests, charges disclosed platform fees, and may query an attestor or relay transactions when a feature is enabled. It has no built-in identity check or geofence. Legal classification and licensing depend on the actual product, jurisdiction, and operation.

- **Hosted market scope.** Covex exposes historical variable-stake YES/NO market records, a configured attestor integration, recovery status, and the fee encoded for that market, taken from the settlement pool. Mainnet funding and settlement broadcasting remain disabled in recovery-only mode.
- **Non-custodial.** Funds lock in on-chain covenants and are released by Kaspa consensus to the script-determined recipient. Covex holds no user keys and cannot move user funds.
- **Counsel hold.** Do not re-enable market funding or settlement broadcasting until qualified gambling, financial-regulation, AML, sanctions, and consumer counsel classifies the hosted interface, fee, records, attestor relationship, and automation.
- **Your responsibility.** You are responsible for compliance in your jurisdiction. Covenants that lock, escrow, or conditionally release value can be regulated activity depending on what you build with them and where you are. Whether any given use is lawful for you is your determination to make, not ours.

---

## 6. Architecture and stack

Covex is a Rust indexing and transaction-planning backend, a React Explorer and Studio, a first-party hosted wallet, and the Kaspa node it reads. Outcome-dependent records use the configured provider disclosed for that exact flow.

- **Frontend:** React 19 + Vite, Tailwind v4 (light mode via the `light:` variant), React Router 7, route-level code splitting, `@measured/puck` page builder, framer-motion. Deployed as a static SPA served by nginx on the box (`scripts/check-spa-only.sh` proves it stays browser-only, which is what justifies the audit exception documented in that script). `chess.js` and `react-chessboard` are still listed in `package.json` but no shipped module imports either: they are leftovers of the deferred games surface awaiting removal.
- **Backend:** Rust, Axum, `kaspa-wrpc-client` (Borsh wRPC), Postgres via `sqlx` (schema `app`, startup migrations), Tokio background tasks, `secp256k1` Schnorr signing. Three independent background workers per network give defense in depth: a *crawler* that walks the selected-parent chain recognizing covenant envelopes and reconciles reorgs every cycle (fail-safe, never deletes), a *live indexer* polling seed addresses for fresh UTXOs, and a *payment guardian* watching the treasury to confirm tier payments. Finality is derived honestly at read time (final / confirming / pending) from the live virtual tip.
- **Attestor integration:** hash-reveal and signature-dependent covenants are classified as hybrid or oracle-attested according to the exact script and record. The market detail API exposes the available identity, endpoint, relationship, committed hashes, fee terms, and status, or an explicit absence.
- **Infra, one box behind Cloudflare.** Both the **API** (`api.covex.studio`) and the **site** (`covex.studio`, plus `www.`) are served from a single Hetzner box: systemd + nginx in front of the Rust binary, the static bundle served from disk by the same nginx, Postgres and the Kaspa node on the same host, the node provisioned on the data volume and at tip, nightly verified database backups with a weekly restore drill. Graceful shutdown drains in-flight HTTP and WebSocket connections on restart. `deploy/nginx-covex-site.conf` owns the security headers and proxies `/api` same-origin, WebSocket upgrades included. Cloudflare provides DNS and the edge proxy.
- **Deploy state, and how drift is caught.** GitHub and the box used to drift silently: the site was once ten days behind `main` and the backend fifty commits behind, with nothing red anywhere. Since 2026-08-10 hosted CI is retired by owner decision and the whole ship path is the box pulling from GitHub: `ops/land.ps1` merges locally, runs the full local gate (`ops/ci-full.ps1`) on the merged tree, and pushes `main` with an annotated `gate-pass/<sha12>` tag only on exit 0; `covex-autodeploy.timer` on the box polls `main` every five minutes, verifies the tag, builds backend and frontend from that exact source and installs what it built ([deploy/server/AUTODEPLOY.md](deploy/server/AUTODEPLOY.md)). No SSH credential for the box exists anywhere but the box's operator, and no compiled artifact travels to it. Drift is caught on the box itself: the deploy-freshness check in `deploy/server/covex-selfcheck.sh` compares what production serves against `origin/main` every 30 minutes and alerts once a gap outlasts a day (its selftest proves it can go red; `scripts/check-deploy-freshness.sh` is the same comparison runnable from any workstation). `/status` reports the exact commit the live backend is running in `git_commit_full`, baked in at build time; the legacy `git_commit` field stays eight characters for the installed deployer's one-release transition. `dist/build-info.json` stamps the full commit of a frontend build. Read the full fields rather than assuming the default branch is what is live.

### How it all works (live on Kaspa)

These diagrams reflect Kaspa with covenants live. Covex servers do not store user keys, and Kaspa consensus enforces the conditions encoded in each deployed script. Outcome inputs and recovery tooling remain separate dependencies.

**System map.** Client wallet code handles keys in browser memory. Covex reads the chain; a disclosed provider may supply an off-chain outcome input; consensus enforces the script.

```mermaid
flowchart LR
  subgraph BR["Your browser - keys never leave the device"]
    WAL["Kaspa wallet / in-browser signer"]
    EXP["Covex Explorer + Studio"]
    RDM["Claim + Recover redeemer"]
  end
  subgraph CX["Covex backend (Rust, Axum) - read + tooling only, no custody"]
    CRW["Crawler + indexer, reorg-safe"]
    API["Read API"]
  end
  RES["Disclosed outcome provider, when a covenant uses one"]
  MAIN["Kaspa - covenant P2SH UTXOs"]
  PUB["Public Kaspa nodes - kaspa.stream, wRPC"]

  WAL -->|signs and broadcasts locally| MAIN
  EXP -->|reads| API
  API --> CRW
  CRW -->|wRPC, indexes covenants| MAIN
  EXP -->|outcome request or status| RES
  RES -->|returns the committed secret or signature when that mechanism applies| WAL
  RDM -->|build, sign, broadcast| PUB
  PUB --> MAIN
```

**Covenant lifecycle.** Author and compile a supported script, design its page, review and deploy it, then use only the actions its script and available tooling support.

```mermaid
flowchart TD
  A["Author: write SilverScript and compile a supported route"] --> B["Design: build its page from a blank Studio canvas"]
  B --> C["Review: inspect the script, amount, fees, and wallet request"]
  C --> D["Deploy: your wallet signs and broadcasts the funding transaction"]
  D --> E["Use: the public page exposes only supported actions"]
  E --> F{"What does this exact script require?"}
  F -->|key, secret, or time condition| G["Build a compatible witness and spend"]
  F -->|disclosed outcome input| H["Wait for a valid committed secret or signature"]
  F -->|unsupported witness path| I["Use compatible external tooling or do not fund"]
  G --> J["Review, sign when required, and broadcast"]
  H --> J
```

**Enforcement-reality model.** Every covenant is labeled by what actually backs the payout, never overclaimed.

```mermaid
flowchart TD
  Q["What actually enforces the payout?"]
  Q --> ON["on-chain"]
  Q --> OA["oracle-attested"]
  Q --> HY["hybrid"]
  Q --> MD["decorative"]
  ON --> ONx["Kaspa consensus enforces the exact script condition. Inspect the deployed script and available spend tooling before funding"]
  OA --> OAx["An off-chain attestation is recorded, but the script shape may not prove that it gates release. Inspect the record and script; this is not trustless"]
  HY --> HYx["A real on-chain script gates release and also needs an externally supplied input. Inspect the exact signer, secret, timeout, and refund conditions"]
  MD --> MDx["A descriptive label only; the chain does not enforce it. Every archival import carries it"]
```

**Recovery depends on the exact script.** The downloadable recovery tool supports specific paths. A successful spend may require one or more keys, a revealed secret, an elapsed delay, an outcome-provider input, the correct UTXO, and a witness shape the tool understands. Some scripts encode a timeout refund; others do not. Verify the path before funding.

```mermaid
flowchart TD
  W["Start from the deployed script and funding outpoint"] --> T["Identify the intended branch and every required witness"]
  T --> C{"Does the current recovery client support that witness shape?"}
  C -->|yes| S["Build the exact spend locally and verify its outputs"]
  C -->|no| X["Use compatible external tooling; do not improvise a witness"]
  S --> A["Approve any required local signature"]
  A --> B["Broadcast through a reachable Kaspa node"]
  B --> D["Kaspa consensus accepts or rejects the exact spend"]
```

---

## 7. Public API

The same API that powers the explorer. No key required for reads. Paginated (max 200 per page). Rate-limited on writes.

```bash
# List covenants
curl "https://covex.studio/api/covenants?network=mainnet&limit=20"

# Keyword search (pipe = OR)
curl "https://covex.studio/api/covenants?q=escrow|vesting&limit=10"

# One covenant, full detail + lifecycle
curl "https://covex.studio/api/covenants/<txid>"
curl "https://covex.studio/api/covenants/<txid>/actions"

# Live activity feed
curl "https://covex.studio/api/events?network=mainnet&limit=20"

# Address portfolio
curl "https://covex.studio/api/address/<kaspa_address>"

# Compile the Covex DSL to bytecode
curl -X POST https://covex.studio/api/compile \
  -H "Content-Type: application/json" -d '{"source":"contract T { ... }"}'
```

API reference: **OpenAPI at [/api/openapi.json](https://covex.studio/api/openapi.json)** · How it works: [covex.studio/readme](https://covex.studio/readme)

---

## 8. Tiers and visibility

A tier payment **per covenant** is verified on-chain against the public treasury. A covenant is "paid" only if it used the Covex paid flow. Every authoring, compile, Studio, and publishing tool is available on the Free tier. Paid tiers change labeled Explorer placement through the public deterministic ranking formula documented at [/treasury](https://covex.studio/treasury).

**A paid tier runs for a bounded validity period, and this is the one thing to read before paying.** The payment itself happens once: nothing recurs, no payment method is stored, and nothing auto-charges. What is bounded is the **benefit window**. `GET /api/paid-status?address=&network=` reports it on every call, and the fields are the contract:

| Field | Meaning |
|---|---|
| `status` | `active`, `lapsed`, `free` or `unavailable`. The only field that separates the three null-tier cases; `unavailable` means the read failed and is never a verdict about the wallet. |
| `highest_tier` | the tier while it is in force, else `null`. Unchanged meaning. |
| `paid_at` / `expires_at` | unix seconds; `expires_at_iso` is the same instant as RFC3339 UTC, ready to render. |
| `expires_in_secs` | seconds left, `0` when lapsed, `null` when free or unavailable. |
| `lapsed_tier` | which tier lapsed. Non-null **only** when `status` is `lapsed`. |
| `validity_secs` | how long a payment carries its benefits. **Read this rather than assuming a period**; the shipped build serves `2592000` (30 days), verifiable by calling the endpoint yourself. |

`POST /api/auth-session` carries the same facts as `tier_status` and `tier_expires_at` on its success path.

What a lapse costs, exactly: **priority placement stops**. Nothing else. A deployment credit that was already paid for is **not** revoked (`auth-session` mints its deploy token from the any-age read on purpose), every covenant already deployed stays on chain and stays claimable from its owner's own wallet, and no build capability was ever tier-gated in the first place. To carry on after the window, pay again.

Tier names, current prices, and validity come from the live `GET /api/tiers` response. Prices can change without a code release.

| Tier | Product effect |
|------|----------------|
| FREE | All authoring, compile, Studio, and publishing tools; standard Explorer placement |
| BUILDER | Explorer rank above Free while the benefit window is active |
| PRO | Featured Explorer placement while the benefit window is active |
| MAX | Top placement plus the disclosed value-weighted boost while the benefit window is active |

**PRICES ARE RUNTIME CONFIGURATION, NOT CODE.** What a tier costs is read from
`/etc/covex/tier-pricing.json` on the box, which the backend
re-reads whenever it changes, so a price change is an edit and a save: no rebuild, no gate run, no
deploy, no restart. The full procedure, the validation rules and the failure behaviour are in
[deploy/TIER-PRICING.md](deploy/TIER-PRICING.md).

A payment credits **the most valuable tier whose price it covers**. Distinct prices behave as a
ladder; a flat table credits the top tier, so a payer is never given less than the tier whose
advertised price they paid; a tier priced at 0 is free and can never be bought, so stray dust is
never mistaken for a purchase; anything below the cheapest paid price credits nothing. The
advertised figure, the amount the signer sends and the amount the verifier credits are all read
from that one table at the moment they act, so they cannot drift apart.

Verification is a fact, not a purchase: the VERIFIED badge means an on-chain tier payment was confirmed. Nothing else grants it. Live API data is the source of truth for current counts.

---

## 9. Run it

```bash
# Backend (Rust); needs a Kaspa wRPC node
cd backend && cargo build --release
#   BIND_ADDR=127.0.0.1:3006                                       # the default; loopback only
#   KASPA_NETWORK=mainnet
#   DATABASE_URL=postgresql://covex_priv@127.0.0.1:5432/covex_app   # REQUIRED; no fallback
#   (there is NO signing-key variable: see below)

# Frontend
cd frontend && npm install && npm run dev   # Vite proxies /api -> 127.0.0.1:3006

# Browser tests (real Chromium, real journeys)
cd frontend && npm run test:e2e:install && npm run test:e2e
```

Backend gates run in **release mode**, always. A vendored sighash `debug_assert` fires in debug builds and produces around twenty failures that are not real bugs:

```bash
cd backend && cargo fmt --all --check \
  && cargo clippy --release --all-targets -- -D warnings \
  && cargo test --release
```

### Configuration: no hostname is hard-coded

Every public web address the software emits comes from configuration with a production default, so an unconfigured build behaves exactly like production and a staging build can be pointed elsewhere without editing source. The full annotated list is in [.env.example](.env.example).

| Variable | Read by | Unset means | What it controls |
|----------|---------|-------------|------------------|
| `COVEX_PUBLIC_ORIGIN` | backend, [backend/src/site_config.rs](backend/src/site_config.rs) | `https://covex.studio` | Every absolute URL the backend emits: the OpenAPI `servers` entry, the Open Graph canonical and image URLs, the OG fallback redirect, the social-card footer |
| `COVEX_CORS_ORIGINS` | backend, same module | the six exact origins in `DEFAULT_CORS_ORIGINS` | Which browser origins may call the API cross-origin. Comma-separated, whole-origin match, never a wildcard |
| `VITE_API_BASE` | frontend, [frontend/src/lib/apiBase.js](frontend/src/lib/apiBase.js) | `/api` (same-origin, rewritten at the edge) | Where the browser sends backend calls. An absolute origin is called directly, including WebSocket upgrades |
| `VITE_SITE_ORIGIN` | frontend, [frontend/src/lib/siteOrigin.js](frontend/src/lib/siteOrigin.js) and the origin token in `index.html` | `https://covex.studio` | Canonical links, Open Graph URLs and the share fallback |

Three host lists stay literal **on purpose**, and should not be "fixed":

- `frontend/scripts/check-preview-env.mjs` hard-codes the production hosts because it is the guard that refuses to build a preview wired to production. A denylist that the environment can edit is not a denylist.
- `frontend/public/sitemap.xml` and `robots.txt` carry absolute canonical URLs by specification. A preview deployment must advertise the production canonical, not its own throwaway hostname.

A note on the CORS default: it is a CLOSED set of exact origins (the apex, `www.`, and the two loopback dev-server entries), and a test asserts the whole list rather than a few members, so any growth has to be deliberate. A wildcard or a bare suffix would hand every tenant of whatever host shares that suffix an allowed origin, and is deliberately not used. Staging and any other non-production origin belongs in `COVEX_CORS_ORIGINS` on a staging backend, never in the compiled-in production default.

**There is no wallet signing key on the server.** Mainnet raw-key and development signing requests are rejected. Outcome-dependent covenants may use a committed secret or a configured public key, and the public record must disclose the available provider identity, endpoint, and relationship rather than guessing them. Kaspa consensus checks the resulting script spend; it does not verify the underlying real-world fact.

This is enforced at boot, not merely documented: if `COVEX_ORACLE_KEY`, `REFEREE_KEY`, or `COVEX_REQUIRE_ORACLE_SIGNING` is present and non-empty in the environment, the backend prints a FATAL message naming the variable and exits 1 rather than starting. A stale deployment environment is a loud failure, not a silently ignored setting. Unset them and redeploy.

---

## 10. Documentation

- [Operations Runbook](docs/OPERATIONS_RUNBOOK.md): health checks, backups, restore drills, security verification, and what is still missing
- [Contributing](CONTRIBUTING.md): branch and gate expectations for a change
- [Environment reference](.env.example): every variable, with its default

### The gates

These run as steps of the local gate (`scripts/ci-local.sh`, which the full gate `ops/ci-full.ps1` runs on every land) except where a row says otherwise, and every one can be run on its own. They exist because each of them once caught something real, and the comment at the top of each script says what.

| Script | What it refuses to let through |
|--------|-------------------------------|
| `scripts/check-mvp-exclusions.sh` | a deferred route, module or router merge (games, poker, channels, markets) back in the launch build |
| `scripts/separation-guard.sh` | any reference to an unrelated organisation or legacy host, in the tree, the remotes, the commit authors or the commit messages |
| `scripts/check-forbidden-names.sh` | any named third-party oracle product, so Covex stays provider-neutral |
| `scripts/check-spa-only.sh` | server rendering creeping in, which is what makes the frontend audit exception honest |
| `scripts/check-doc-links.sh` | a relative link in this README, in `CONTRIBUTING.md` or in `docs/` pointing at a file that does not exist |
| `scripts/check-no-mysql.sh` | any path back to MySQL; this is a Postgres-only build |
| `scripts/check-no-emdash.sh` | new em or en dashes in added lines |
| `scripts/check-site-rules.sh` (with its `.selftest.sh` run first) | the browser tab leaving `Covex`, or an em dash anywhere in the shipped site |
| `scripts/check-no-payment-just-confirmed.sh` | the "confirmed at broadcast" lie coming back |
| `scripts/check-no-privacy-mixer.sh` | the removed mixer co-sign path returning |
| `scripts/check-treasury-address-agreement.sh` (with its `.selftest.sh` run first) | the address the site shows a paying customer drifting away from the address the payment verifier monitors, which on 2026-08-05 meant customers paying an address nothing was watching. The backend also refuses to boot on a disagreement; [the runbook](deploy/TREASURY-ADDRESS-MISMATCH.md) says why resolving it is an owner decision about funds, not a file edit |
| `scripts/check-no-lucide-barrel.sh` (with its `.selftest.sh` run first) | a static icon-barrel import quietly inflating the bundle. Its git pathspec used to require at least one directory level, so `frontend/src/App.jsx` and `frontend/src/main.jsx` (the eager entry pair, whose chunk is exactly what the gate protects) and every `.ts`/`.tsx` source were outside the scan; the selftest plants the import in each of those places and demands red |
| `frontend/scripts/check-preview-env.mjs` | a preview deployment built against production infrastructure |
| `frontend` `check:cold-tool`, `check:cold-tool-satisfier` | the offline recovery tool drifting from the backend's claim matrix and satisfier |
| `frontend` `test:e2e` ([the browser harness](frontend/e2e/README.md)) | a route, a build step or a money surface that compiles and passes in jsdom but is broken in a real browser |

### The browser harness

`npm run test:e2e` in `frontend/` drives a real Chromium over the real app: every registered
route, the consent gate, the explorer, the build flow, the wallet connect, the tier payment sheet
and the cold-recovery page. It was the `browser` job of hosted CI, which the `gate` job required;
since hosted CI retired on 2026-08-10 nothing runs it automatically (it is not a step of
`scripts/ci-local.sh` or `ops/ci-full.ps1`), so run it by hand before landing a change to any of
those surfaces.

**No test can spend.** [`frontend/e2e/fixtures/moneyGuard.js`](frontend/e2e/fixtures/moneyGuard.js)
is armed on every test and aborts, inside the browser, any request to a value-moving backend route
or a live Kaspa node, plus anything the config did not allowlist. Service workers are blocked
because their traffic would bypass that interception, and the stub wallet's signing methods all
throw. Journeys that really move funds sit behind an owner-only flag that is off by default and
refuses mainnet outright. The guard is itself gated: `money-guard.selftest.spec.js` drives a live
browser into attempting a broadcast and demands the guard go red.

A second, strictly read-only suite (`npm run test:e2e:smoke`) checks a DEPLOYED site: routes
render, no console errors, the security headers configured in `deploy/nginx-covex-site.conf` are actually
on the wire, no mixed content, and deep links hit the SPA fallback. Its scheduled leg retired
with hosted CI on 2026-08-10; it is now a workstation tool, run by hand after a deploy worth
double-checking, while the box curls the same public surface (reachability, headers, SPA
fallback, the `/embed/` carve-out) every 30 minutes from `deploy/server/covex-selfcheck.sh`.
Full documentation: [frontend/e2e/README.md](frontend/e2e/README.md).

### Staleness is a red build

The deploy-freshness check asks the one question none of the gates above can: is the box
actually serving the same code as `main`? Since 2026-08-10 it lives where the deploys happen, in
`deploy/server/covex-selfcheck.sh`: every 30 minutes it reads `git_commit_full` from the live
`/status` (baked into the binary at build time by `backend/build.rs`, so a directory reset
cannot fake it) and the bundle's `build-info.json`, compares both against `origin/main`, and
also demands the auto-deploy loop itself is alive (a `last-run.txt` that stopped being written
is its own alarm). A deploy that is merely pending is reported and not judged; a gap older than
24 hours is a failure, which raises one tracked issue through the box's alert path.

It exists because this drift is silent by nature: the backend was found running a binary fifty
commits behind `main` while the service was up, CI was green and every PR was merged.
`deploy/server/covex-selfcheck.selftest.sh` feeds the check a synthetic history and fixture
status files, demanding it go red on every kind of drift and green on a healthy deploy; it runs
in the local gate on every land. `scripts/check-deploy-freshness.sh` (with its own selftest) is
the same comparison runnable from any workstation. A check that spends its life printing PASS is
worth exactly what its selftest proves.

One script in `scripts/` is deliberately NOT in that list, because it is not a gate and saying otherwise would be the exact dishonesty these gates exist to prevent:

- `scripts/ci-local.sh` is the fast subset, not the authority. `ops/ci-full.ps1` runs it as one stage and adds `cargo fmt`, `cargo clippy`, the Postgres-backed `cargo test --release` and the TUI registration cross-check; a green from `ci-local.sh` alone is not a green full gate.

**Nothing runs the gate on a schedule.** Hosted CI, and with it the daily timer that used to catch rot while nobody touched the repository (advisory databases update daily, and `stable` Rust and runner images move on their own), was retired on 2026-08-10 by owner decision; the last workflow file was deleted on 2026-09-06, so no workflow file remains. The rot did not retire with it, so run the full gate on an unchanged tree now and then: a red on a tree nobody touched is the rot alarm.

## Sources

Toccata outlook and KIPs: [Michael Sutton, Medium](https://medium.com/@michaelsuttonil/kaspa-covenants-toccata-hard-fork-outlook-a4d81a40900c) · KIPs: [github.com/kaspanet/kips](https://github.com/kaspanet/kips) · Crescendo and 10 BPS: [Michael Sutton, Medium](https://medium.com/@michaelsuttonil/unveiling-the-crescendo-hard-fork-roadmap-10bps-and-more-6072329e177f) · SilverScript: [kasmedia](https://kasmedia.com/article/hail-the-silverscript), [github.com/kaspanet/silverscript](https://github.com/kaspanet/silverscript) · Node and SDK: [github.com/kaspanet/rusty-kaspa](https://github.com/kaspanet/rusty-kaspa)

---

Built on [Kaspa](https://kaspa.org) · [rusty-kaspa](https://github.com/kaspanet/rusty-kaspa) · [SilverScript](https://github.com/kaspanet/silverscript)
