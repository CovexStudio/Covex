# See / Claim / Design unification - design spec

Date: 2026-08-10. Status: approved by owner ("A then B go"). This document is phase A.
Phase B (covenant-logic-as-blocks composer) gets its own spec later and is gated on the
read-only mainnet script-corpus verification described in MAINNET-COVENANT-TESTING.md.

## Goal

Covex reads as three verbs, with no dead ends between them:

- **See**: every post-activation covenant on Kaspa mainnet, on the homepage explorer.
- **Claim**: if a covenant belongs to the connected wallet, the site says so and offers a
  one-click path to prove it (signature over a server challenge) and start customizing.
- **Design**: creating a covenant on covex.studio is one guided flow (template plate ->
  parameters -> honest enforcement preview -> deploy), and after deploy or claim the owner
  lands in a designer (Puck canvas plus theme presets) for their covenant's public page.

Verified starting state (2026-08-10, main = 4a06fe39): backend serves 61 official templates
with honest reality labels; live /studio renders all 61; production DB mainnet covenant count
(78,945) exactly matches /api/status; 173/173 template and Puck frontend tests green.

## Non-goals (phase A)

- No covenant-logic block composer. Logic stays template-parameterized. That is phase B.
- No community template publishing. /marketplace/publish stays fail-closed 501.
- Claiming never moves funds. It proves control to unlock customization and management only.
- No new enforcement claims anywhere. Reality labels and their vocabulary are untouched.

## Components

### A1. Template source-of-truth drift gate

The backend catalog served at /api/marketplace/templates is the single source of truth.
Frontend template surfaces (lib/templates/templates.ts, the interactive page's theme
presets, the zk circuit resolver) must provably map into it. A vitest gate asserts the
mapping is total in both directions that matter:

- every frontend template id that routes a "Use template" action resolves to a catalog id
  and a valid builder kind;
- every catalog kind has a builder route the frontend can actually open.

The gate fails red on an unmapped id, a dangling kind, or a reality label that the frontend
would display differently from what the backend serves. Per house rule 6, the gate lands
with a selftest that plants each mutation and demands red.

### A2. Explorer ownership surfacing ("yours" badge + claim path)

Explorer rows already carry creator_addr. When a wallet is connected and
address === creator_addr (mainnet-prefix guarded, same rule as the interactive page), the
row shows a "yours" badge and a "Claim & customize" affordance that deep-links to
/covenant/:id/studio. The claim moment itself is the existing challenge-signature flow
(ownership.js -> /terminal-config-challenge/:id); nothing new server-side. No wallet
connected means no badge and no claim affordance, and the explorer renders exactly as today.

### A3. Studio creation flow

/studio remains the creation entry. Selecting a plate opens a guided parameter form that
shows, in plain English and before any wallet interaction, exactly what the covenant will
enforce and what its reality label means. The form hands off to the existing sandbox and
enforced-deploy pipeline unchanged. The preview text derives from the catalog record
(kind + reality), never from free copy, so it cannot drift from what the backend serves.

### A4. Post-claim / post-deploy designer

After a successful claim or deploy the owner lands in the covenant studio designer:
the Puck canvas with the theme presets ("garage" themes) as starting points. Saves go
through the existing ownership-signed metadata path (/covenant-metadata, generated_uis)
and the public covenant page renders the result, as it does today. Phase A work here is
wiring and entry-point coherence, not a new editor.

## Data flow

No new backend endpoints and no schema changes are expected. All four components reuse:
/marketplace/templates, /covenants (creator_addr already in rows), /terminal-config-challenge,
/covenant-metadata, and the generated_uis table. If implementation discovers a missing field
in an existing response, that is a small additive backend change with its own test, not a
redesign.

## Error handling

- Wallet absent or wrong network prefix: ownership UI simply absent; no errors surfaced.
- Signature refused or wallet cannot sign: existing ownership.js errors surface verbatim
  ("signature required" style), never a silent failure.
- Metadata save rejected: the designer shows the server's error and keeps local state.
- Catalog fetch failure on /studio: the page keeps its current failure behavior (no
  fabricated templates, no cached lies).

## Testing

- A1 gate plus its selftest (red on planted drift).
- Unit tests: badge logic (address match, prefix guard, no-wallet), preview-text derivation
  (kind + reality -> copy, exhaustive over the catalog), designer entry wiring.
- Existing suites stay green: 173 template/Puck tests, full frontend vitest, and the full
  local gate (ops/ci-full.ps1 exit 0) before any merge; ops/land.ps1 is the only landing
  path. Autodeploy ships main, so a merge is a production deploy.
- No gate is weakened to make this land, per AGENTS.md. Money-path files untouched.

## Phase B pointer

The block composer (drag clauses: timelock, multisig, hashlock, zk gate; compile via
/compile) starts only after the read-only mainnet corpus verification exists in the gate:
real indexed redeem scripts run through the vendored consensus engine with accept/reject
mutation checks. That work is specified separately when phase A has landed.
