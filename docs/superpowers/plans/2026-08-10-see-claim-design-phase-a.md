# See / Claim / Design phase A Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Pin the official template catalog as a cross-language contract so backend, frontend routing, and enforcement copy can never drift apart, add the plain-English enforcement line the studio cards are missing, and lock the already-shipped explorer ownership ("YOURS" + claim) behavior under regression tests.

**Architecture:** A committed JSON contract (`shared/templates-catalog.json`) becomes the single bridge: a Rust test asserts the backend handler serves exactly it, and a vitest gate asserts every entry routes to a real builder destination with a known reality label. Frontend routing moves out of the page component into a pure lib module so it is unit-testable (the established `catalogIndex.js` pattern). No new endpoints, no schema changes, no behavior changes to the money path.

**Tech Stack:** Rust (axum backend, `cargo test --release` only), React 19 + vitest 4 (jsdom, `renderToStaticMarkup` idiom from `src/__tests__/eagerSmoke.render.test.jsx`), plain JS lib modules.

**Spec deltas found during planning:** the spec's A2 (explorer YOURS badge + claim path) and A4
(post-deploy and post-claim studio entry) turned out to be ALREADY IMPLEMENTED in
`pages/Explorer.jsx` (CovenantCard: `isMine`, the YOURS chip, the claim button to
`/covenant/:id/studio`, with the mainnet-prefix guard) and `pages/EnforcedDeploy.jsx`
("Open in Studio" link after deploy). They shipped untested. This plan therefore pins them
under regression tests (Task 5) instead of rebuilding them; the net-new work is the catalog
contract (Tasks 1-3) and the plain-English enforcement line (Task 4).

## Global Constraints

- Plain hyphens only. Never an em dash or en dash in any added line (CI gate, AGENTS.md rule 1).
- Commit identity exactly `CovexStudio <307423056+CovexStudio@users.noreply.github.com>` (rule 2).
- Backend tests: `cargo test --release` always; plain `cargo test` produces ~20 fake failures (rule 5).
- Never name another project, product, or company in code, docs, or commit messages (rule 4).
- Never weaken an honesty label, badge word, or gate to make anything land (AGENTS.md).
- Working branch: `feature/see-claim-design` (already created; spec committed at `docs/superpowers/specs/2026-08-10-see-claim-design-unification-design.md`).
- Landing is `ops/land.ps1` only, after `ops/ci-full.ps1` exits 0. Merging to main IS a production deploy.
- Every test added must be proven able to fail (plant a mutation, watch red, revert) before it is trusted.

---

### Task 1: Backend catalog contract (`shared/templates-catalog.json`)

**Files:**
- Modify: `backend/src/main.rs` (function `marketplace_templates_handler`, around line 2946, and the test module at the bottom of the file)
- Create: `shared/templates-catalog.json` (generated, then committed)

**Interfaces:**
- Produces: `fn official_catalog_json() -> serde_json::Value` in `main.rs` (the exact value the handler serves), and the committed contract file `shared/templates-catalog.json` whose shape is `{"templates": [{id, name, category, reality, description, kind, author, official, downloads, price_kas}, ...]}`. Tasks 3 and 4 read this file from vitest.

- [x] **Step 1: Extract the pure catalog function**

In `backend/src/main.rs`, `marketplace_templates_handler` currently builds the whole catalog inline and ends by wrapping it in `Json(...)`. Move the entire body into a new function directly above it, and make the handler a one-liner. The tail of the moved body keeps whatever the current final expression builds (a `json!` object with a `templates` key); only the `Json(...)` wrapper stays behind:

```rust
/// The official catalog as a pure value. Extracted from the handler so the
/// contract test below can pin it byte-for-byte against
/// shared/templates-catalog.json without spinning up axum.
fn official_catalog_json() -> serde_json::Value {
    // ... the ENTIRE former body of marketplace_templates_handler, unchanged,
    // with the final `Json(json!({ ... }))` reduced to `json!({ ... })` ...
}

async fn marketplace_templates_handler() -> Json<serde_json::Value> {
    Json(official_catalog_json())
}
```

- [x] **Step 2: Write the failing contract test**

In the existing `#[cfg(test)]` module of `main.rs` (search for `mod tests` in the file; add alongside the other plain `#[test]` functions, not the `#[sqlx::test]` ones):

```rust
/// CONTRACT: the served official catalog equals shared/templates-catalog.json.
/// That file is the cross-language bridge: the frontend drift gate
/// (frontend/src/lib/__tests__/catalogContract.test.js) validates routing and
/// reality vocabulary against the same bytes. To re-bless after an intentional
/// catalog change: COVEX_BLESS_CATALOG=1 cargo test --release official_catalog_matches
/// then re-run the frontend gate.
#[test]
fn official_catalog_matches_shared_contract() {
    let got = official_catalog_json();
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../shared/templates-catalog.json");
    if std::env::var("COVEX_BLESS_CATALOG").as_deref() == Ok("1") {
        let pretty = serde_json::to_string_pretty(&got).expect("catalog serializes");
        std::fs::write(path, pretty + "\n").expect("write shared/templates-catalog.json");
    }
    let raw = std::fs::read_to_string(path).expect(
        "shared/templates-catalog.json missing: run COVEX_BLESS_CATALOG=1 cargo test --release official_catalog_matches",
    );
    let want: serde_json::Value = serde_json::from_str(&raw).expect("contract file parses");
    assert_eq!(
        got, want,
        "official catalog drifted from shared/templates-catalog.json; if the change is intentional, re-bless and re-run the frontend catalogContract gate"
    );
}
```

- [x] **Step 3: Run it, expect red (file missing)**

```bash
cd backend && cargo test --release official_catalog_matches
```
Expected: FAIL with "shared/templates-catalog.json missing".

- [x] **Step 4: Bless the contract, run again, expect green**

```bash
cd backend && COVEX_BLESS_CATALOG=1 cargo test --release official_catalog_matches
cd backend && cargo test --release official_catalog_matches
```
Expected: both PASS; `shared/templates-catalog.json` now exists. Sanity-check it: `templates` array present, 61 entries, ids unique.

- [x] **Step 5: Prove the gate can fail**

Temporarily change one template name string inside `official_catalog_json` (for example `"Single-Key Vault"` to `"Single-Key VaultX"`), rerun the test, and demand FAIL with the drift message. Revert the mutation, rerun, demand PASS.

- [x] **Step 6: Commit**

```bash
git add backend/src/main.rs shared/templates-catalog.json
git commit -m "test: pin the official template catalog as a shared cross-language contract"
```

---

### Task 2: Extract catalog routing into `lib/templateRouting.js`

**Files:**
- Create: `frontend/src/lib/templateRouting.js`
- Modify: `frontend/src/pages/TemplateLibrary.jsx:106-121` (delete the inline `ENFORCED_KINDS` + `hrefFor`, import them instead)
- Test: `frontend/src/lib/__tests__/templateRouting.test.js`

**Interfaces:**
- Produces: `export const ENFORCED_KINDS` (array of kind strings) and `export function hrefFor(t)` taking a catalog entry `{id, kind, name}` and returning either `/deploy/enforced?kind=<kind>` or `/sandbox?circuit=<id>&kind=<kind>&name=<name>` (URL-encoded). Task 3 consumes both.

- [x] **Step 1: Write the failing test**

```js
// frontend/src/lib/__tests__/templateRouting.test.js
import { describe, it, expect } from 'vitest';
import { ENFORCED_KINDS, hrefFor } from '../templateRouting.js';

describe('templateRouting', () => {
  it('routes genuine on-chain primitive kinds to the enforced builder', () => {
    for (const kind of ['singlesig', 'hashlock', 'timelock', 'multisig']) {
      expect(ENFORCED_KINDS).toContain(kind);
      expect(hrefFor({ id: 'x', kind, name: 'X' })).toBe(`/deploy/enforced?kind=${kind}`);
    }
  });

  it('routes zk and oracle kinds to the sandbox with the circuit preloaded', () => {
    const href = hrefFor({ id: 'zk-range-proof', kind: 'zk', name: 'Range Proof' });
    expect(href.startsWith('/sandbox?')).toBe(true);
    const p = new URLSearchParams(href.slice('/sandbox?'.length));
    expect(p.get('circuit')).toBe('zk-range-proof');
    expect(p.get('kind')).toBe('zk');
    expect(p.get('name')).toBe('Range Proof');
  });

  it('tolerates missing fields without throwing', () => {
    const href = hrefFor({});
    expect(href.startsWith('/sandbox?')).toBe(true);
  });
});
```

- [x] **Step 2: Run it, expect red (module not found)**

```bash
cd frontend && npx vitest run src/lib/__tests__/templateRouting.test.js
```
Expected: FAIL, cannot resolve `../templateRouting.js`.

- [x] **Step 3: Create the module (verbatim move from TemplateLibrary.jsx:109-121)**

```js
// frontend/src/lib/templateRouting.js
// Routing for OFFICIAL catalog entries served by /api/marketplace/templates.
// Moved verbatim out of pages/TemplateLibrary.jsx so the table is pure,
// unit-testable, and gated against the shared catalog contract
// (see __tests__/catalogContract.test.js). Same pattern as catalogIndex.js
// owning TEMPLATE_TO_ENFORCED_KIND for the frontend's own starters.
//
// All genuine on-chain primitive kinds reach the free enforced-deploy builder. The
// two oracle_* kinds are HYBRID (oracle co-signature is consensus-required): routing
// them here is fine because DeployDisclosure self-labels them hybrid, never trustless.
export const ENFORCED_KINDS = [
  'singlesig', 'hashlock', 'timelock', 'multisig',
  'htlc', 'channel', 'deadman', 'relative_timelock', 'timedecay',
  'oracle_enforced', 'oracle_escrow',
];

export const hrefFor = (t) => {
  // Genuine on-chain primitives reach the free enforced-deploy builder.
  if (ENFORCED_KINDS.includes(t.kind)) return `/deploy/enforced?kind=${t.kind}`;
  // ZK proofs, oracle markets and advanced patterns reach the sandbox with the
  // matching circuit preloaded (real build destination, no more dead-end).
  const p = new URLSearchParams({ circuit: t.id || '', kind: t.kind || '', name: t.name || '' });
  return `/sandbox?${p.toString()}`;
};
```

- [x] **Step 4: Run the test, expect green**

```bash
cd frontend && npx vitest run src/lib/__tests__/templateRouting.test.js
```
Expected: PASS (3 tests).

- [x] **Step 5: Swap TemplateLibrary.jsx to the import**

In `frontend/src/pages/TemplateLibrary.jsx`: delete the inline `const ENFORCED_KINDS = [...]` and `const hrefFor = (t) => {...}` block (lines 106-121, inside the official-templates IIFE) and add to the imports at the top of the file:

```js
import { hrefFor } from '../lib/templateRouting';
```

(`ENFORCED_KINDS` is not referenced elsewhere in the page; only `hrefFor` is.)

- [x] **Step 6: Full frontend suite, expect green**

```bash
cd frontend && npx vitest run
```
Expected: PASS, no count lower than before the change.

- [x] **Step 7: Commit**

```bash
git add frontend/src/lib/templateRouting.js frontend/src/lib/__tests__/templateRouting.test.js frontend/src/pages/TemplateLibrary.jsx
git commit -m "refactor: official-catalog routing extracted to a pure, tested lib module"
```

---

### Task 3: The drift gate (`catalogContract.test.js`)

**Files:**
- Test: `frontend/src/lib/__tests__/catalogContract.test.js` (new)

**Interfaces:**
- Consumes: `shared/templates-catalog.json` (Task 1), `ENFORCED_KINDS`/`hrefFor` (Task 2), `resolveCircuit(raw, kind)` from `frontend/src/lib/zk/resolveCircuit.js`, `ZK_CIRCUIT_TYPES` from `frontend/src/lib/zk/circuitCatalog.js`, `KNOWN_REALITIES` + `REALITY_HEADLINE` from `frontend/src/lib/enforcement-copy.js`, `kindDeployment` from `frontend/src/lib/catalogIndex.js`.

- [x] **Step 1: Write the gate**

```js
// frontend/src/lib/__tests__/catalogContract.test.js
// THE DRIFT GATE. shared/templates-catalog.json is pinned to the backend handler
// by a Rust test (official_catalog_matches_shared_contract). This suite pins the
// FRONTEND side of the same contract: every served template must route to a real
// builder destination, resolve to a real circuit when sandbox-routed, carry a
// reality label from the known vocabulary, and have a plain-English enforcement
// headline. Red here means backend and frontend no longer agree about the catalog.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { ENFORCED_KINDS, hrefFor } from '../templateRouting.js';
import { resolveCircuit } from '../zk/resolveCircuit.js';
import { ZK_CIRCUIT_TYPES } from '../zk/circuitCatalog.js';
import { KNOWN_REALITIES, REALITY_HEADLINE } from '../enforcement-copy.js';
import { kindDeployment } from '../catalogIndex.js';

const contract = JSON.parse(
  readFileSync(new URL('../../../../shared/templates-catalog.json', import.meta.url), 'utf8'),
);
const templates = contract.templates;
const circuitIds = new Set(ZK_CIRCUIT_TYPES.map((c) => c.id));

describe('official catalog contract', () => {
  it('is non-empty with unique, complete entries', () => {
    expect(Array.isArray(templates)).toBe(true);
    expect(templates.length).toBeGreaterThanOrEqual(50);
    const ids = templates.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const t of templates) {
      for (const field of ['id', 'name', 'category', 'reality', 'description', 'kind']) {
        expect(t[field], `${t.id || '?'} missing ${field}`).toBeTruthy();
      }
    }
  });

  it('serves only known reality labels, each with a plain-English headline', () => {
    for (const t of templates) {
      expect(KNOWN_REALITIES.has(t.reality), `${t.id}: unknown reality ${t.reality}`).toBe(true);
      expect(REALITY_HEADLINE[t.reality], `${t.id}: no headline for ${t.reality}`).toBeTruthy();
    }
  });

  it('routes every template to a real builder destination', () => {
    for (const t of templates) {
      const href = hrefFor(t);
      if (ENFORCED_KINDS.includes(t.kind)) {
        expect(href, t.id).toBe(`/deploy/enforced?kind=${t.kind}`);
      } else {
        expect(href.startsWith('/sandbox?'), `${t.id}: ${href}`).toBe(true);
        const circuit = resolveCircuit(t.id, t.kind);
        expect(circuitIds.has(circuit), `${t.id}: resolved to nonexistent circuit ${circuit}`).toBe(true);
      }
    }
  });

  it('has an honest deploy-reach derivation for every served kind', () => {
    for (const t of templates) {
      const d = kindDeployment(t.kind);
      expect(d && typeof d.cta === 'string' && d.cta.length > 0, `${t.id}: kind ${t.kind} has no deployment derivation`).toBe(true);
    }
  });
});
```

- [x] **Step 2: Run it, expect green (the catalog is currently consistent)**

```bash
cd frontend && npx vitest run src/lib/__tests__/catalogContract.test.js
```
Expected: PASS (4 tests). If any assertion fails here, STOP: that is a real, pre-existing drift; report it rather than adjusting the gate to pass.

- [x] **Step 3: Prove the gate can fail (three planted mutations, one per failure class)**

Each mutation: edit `shared/templates-catalog.json`, rerun the gate, demand FAIL, revert, rerun, demand PASS.
1. Append a copy of the first template with `"id": "bogus-drift-probe", "kind": "bogus"` -> the routing test must go red (bogus kind resolves to a sandbox route whose circuit resolution still succeeds via fallback, but `kindDeployment('bogus')` must fail the reach test; if it does not, tighten that assertion until it does).
2. Change one entry's `"reality"` to `"trustless"` -> the vocabulary test must go red.
3. Delete one entry's `"description"` -> the completeness test must go red.

- [x] **Step 4: Commit**

```bash
git add frontend/src/lib/__tests__/catalogContract.test.js
git commit -m "test: frontend drift gate over the shared official-catalog contract"
```

---

### Task 4: Plain-English enforcement line on official catalog cards

**Files:**
- Modify: `frontend/src/pages/TemplateLibrary.jsx` (official-templates card, around lines 163-176)
- Test: covered by the vocabulary assertion in Task 3 plus one explicit derivation test added to `frontend/src/lib/__tests__/catalogContract.test.js`

**Interfaces:**
- Consumes: `enforcementSummary(reality)` from `frontend/src/lib/enforcement-copy.js` (returns `{headline, body, badge, oracleNote}`).

- [x] **Step 1: Add the derivation test to catalogContract.test.js**

```js
// appended inside the describe block of catalogContract.test.js
  it('derives the card enforcement line from the catalog record, never free copy', async () => {
    const { enforcementSummary } = await import('../enforcement-copy.js');
    for (const t of templates) {
      const s = enforcementSummary(t.reality);
      expect(s.headline).toBe(REALITY_HEADLINE[t.reality]);
    }
  });
```

- [x] **Step 2: Run it, expect green**

```bash
cd frontend && npx vitest run src/lib/__tests__/catalogContract.test.js
```
Expected: PASS (5 tests).

- [x] **Step 3: Render the line on the card**

In `frontend/src/pages/TemplateLibrary.jsx`, add the import at the top:

```js
import { enforcementSummary } from '../lib/enforcement-copy';
```

and inside the official-templates card JSX, directly under the description `<p>` (after line 169, before `<DeployReachNote ...>`), add:

```jsx
{t.reality && (
  <p className="text-[11px] text-gray-500 light:text-slate-600 mb-3 leading-snug">
    {enforcementSummary(t.reality).headline}
  </p>
)}
```

- [x] **Step 4: Full frontend suite + build, expect green**

```bash
cd frontend && npx vitest run
cd frontend && npm run build
```
Expected: both PASS.

- [x] **Step 5: Commit**

```bash
git add frontend/src/pages/TemplateLibrary.jsx frontend/src/lib/__tests__/catalogContract.test.js
git commit -m "feat: official template cards state their enforcement reality in plain English"
```

---

### Task 5: Ownership regression tests for the explorer card

**Files:**
- Test: `frontend/src/pages/__tests__/covenantCard.ownership.test.jsx` (new)

**Interfaces:**
- Consumes: `CovenantCard` (named export of `frontend/src/pages/Explorer.jsx`, signature `({covenant, liveBalance, ownerAddress})`), `installBrowserEnvStub` from `frontend/src/__tests__/helpers/browserEnvStub.js`. Follow the provider-wrapping idiom of `frontend/src/__tests__/eagerSmoke.render.test.jsx` exactly (env stub first, then dynamic imports, then `renderToStaticMarkup` inside MemoryRouter + Theme + Toast + Wallet providers).

- [x] **Step 1: Write the regression suite (expected to pass immediately: it pins SHIPPED behavior)**

```jsx
// frontend/src/pages/__tests__/covenantCard.ownership.test.jsx
// Pins the shipped explorer ownership surface: the YOURS badge and the
// claim-and-customize affordance render if and only if the connected wallet is
// the recorded mainnet deployer. This behavior is the product's "claim it if it
// is your wallet" promise; it existed untested, which is the exact failure
// shape AGENTS.md rule 6 exists for.
import { describe, it, expect, beforeAll } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement as e } from 'react';
import { installBrowserEnvStub } from '../../__tests__/helpers/browserEnvStub.js';

installBrowserEnvStub();

const P = {};
beforeAll(async () => {
  P.router = await import('react-router-dom');
  P.theme = await import('../../components/ThemeProvider.jsx');
  P.toast = await import('../../components/ToastProvider.jsx');
  P.wallet = await import('../../components/WalletContext.jsx');
  P.explorer = await import('../Explorer.jsx');
}, 30000);

const OWNER = 'kaspa:qqowner000000000000000000000000000000000000000000000000000000';
const OTHER = 'kaspa:qqother000000000000000000000000000000000000000000000000000000';

const baseCovenant = {
  tx_id: 'a'.repeat(64),
  network: 'mainnet',
  address: 'kaspa:pcov0000000000000000000000000000000000000000000000000000000000',
  creator_addr: OWNER,
  interactive: true,
  amount_sompi: '100000000',
  balance_sompi: '100000000',
  covenant_type: 'singlesig',
  category: 'general',
  name: 'Test Vault',
  description: '',
  timestamp: 1786000000,
};

function renderCard(covenant, ownerAddress) {
  const { MemoryRouter } = P.router;
  const card = e(P.explorer.CovenantCard, { covenant, ownerAddress });
  const tree = e(
    P.theme.default ?? P.theme.ThemeProvider,
    null,
    e(P.toast.default ?? P.toast.ToastProvider, null,
      e(P.wallet.default ?? P.wallet.WalletProvider, null,
        e(MemoryRouter, null, card))),
  );
  return renderToStaticMarkup(tree);
}

describe('CovenantCard ownership surface', () => {
  it('shows YOURS and the claim affordance when the connected wallet deployed it', () => {
    const html = renderCard(baseCovenant, OWNER);
    expect(html).toContain('YOURS');
    expect(html).toContain('You deployed this covenant');
  });

  it('shows neither for a different connected wallet', () => {
    const html = renderCard(baseCovenant, OTHER);
    expect(html).not.toContain('YOURS');
    expect(html).not.toContain('You deployed this covenant');
  });

  it('shows neither when no wallet is connected', () => {
    const html = renderCard(baseCovenant, undefined);
    expect(html).not.toContain('YOURS');
  });

  it('never trusts a testnet-prefixed deployer on a mainnet row (the stale-derivation guard)', () => {
    const stale = 'kaspatest:qqowner0000000000000000000000000000000000000000000000000000';
    const html = renderCard({ ...baseCovenant, creator_addr: stale }, stale);
    expect(html).not.toContain('YOURS');
  });
});
```

Notes for the implementer: the provider components' export names may differ (default vs named); check the top of `eagerSmoke.render.test.jsx` for how it wraps and mirror that exactly. If a provider is not needed for `CovenantCard` to render, drop it rather than fight it; MemoryRouter is the one hard requirement (the card renders `Link` and calls `useNavigate`). If `renderCard` throws on a missing covenant field, add the minimal field with a realistic value rather than mocking any src module.

- [x] **Step 2: Run it, expect green**

```bash
cd frontend && npx vitest run src/pages/__tests__/covenantCard.ownership.test.jsx
```
Expected: PASS (4 tests). A failure here is a real finding: report it, do not weaken the test.

- [x] **Step 3: Prove the suite can fail**

In `frontend/src/pages/Explorer.jsx`, temporarily comment out the YOURS span (the `{isMine && (...)}` block around line 1460), rerun the suite, demand FAIL on the first test. Restore, rerun, demand PASS. Then temporarily change `deployer === ownerAddress` (line 1421) to `!!deployer`, rerun, demand FAIL on the second test. Restore, rerun, demand PASS.

- [x] **Step 4: Commit**

```bash
git add frontend/src/pages/__tests__/covenantCard.ownership.test.jsx
git commit -m "test: pin the explorer YOURS badge and claim affordance to wallet ownership"
```

---

### Task 6: Gates and landing

**Files:** none (verification and merge only)

- [ ] **Step 1: Fast local gates**

```bash
cd "C:\Users\kisel\Documents\AI Work\Claude\Projects\Covex Here\covex" && bash scripts/ci-local.sh
```
Expected: exit 0. This includes the no-emdash diff gate and forbidden-names gate over the branch's additions.

- [ ] **Step 2: Full frontend + backend suites**

```bash
cd frontend && npx vitest run && npm run build
```
```bash
cd backend && cargo fmt --all -- --check && cargo test --release && cargo clippy --release -- -D warnings
```
Expected: all green; backend Postgres-backed tests need the local container on port 5433 per `ops/ci-full.ps1` (use that wrapper if running them standalone is awkward). Paste real outputs; check the test COUNT executed, not just the color (AGENTS.md rule 5).

- [ ] **Step 3: The authority gate**

```powershell
.\ops\ci-full.ps1
```
Expected: exit 0. Exit 2 ("could not verify") is NOT a pass.

- [ ] **Step 4: Land (this ships to production)**

```powershell
.\ops\land.ps1
```
Expected: merges `feature/see-claim-design` into `main` locally, re-runs the full gate on the merged tree, pushes main with the `gate-pass/<sha12>` tag. The box autodeploys within minutes; confirm afterwards that `https://covex.studio/api/status` reports the new `git_commit`.

- [ ] **Step 5: Delete the temporary branch (owner directive: branches are temporary)**

```bash
git branch -d feature/see-claim-design
```
