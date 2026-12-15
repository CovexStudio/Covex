import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement as e } from 'react';
import { installBrowserEnvStub } from './helpers/browserEnvStub.js';

// ── The action-triggered legal gate (2026-08-12 owner-approved rework) ──────
//
// The old TermsGate walled EVERY first visit behind LegalModal before any
// content rendered. The rework makes browsing free and forces the one-time
// acknowledgment exactly at the transactional entry points instead. These
// tests pin the three load-bearing properties:
//   1. the gate module is FAIL-CLOSED: no mounted host, or a dismissal, means
//      the caller's action is refused - never silently allowed;
//   2. acceptance is remembered (storage + in-session fallback) so the gate
//      never re-asks;
//   3. every transactional entry point actually calls the gate, and the app
//      shell no longer auto-mounts the wall (structural pins on real source,
//      the same style as the repo's other honesty pins).

const srcRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(srcRoot, rel), 'utf8');

beforeAll(() => { installBrowserEnvStub(); });

describe('lib/legalGate contract', () => {
  let gate;
  beforeEach(async () => {
    gate = await import('../lib/legalGate.js');
    gate.__resetForTests();
    try { localStorage.removeItem(gate.TERMS_ACCEPTED_KEY); } catch { /* stub */ }
  });

  it('fails closed when no gate host is mounted', async () => {
    await expect(gate.requireAcceptance()).resolves.toBe(false);
  });

  it('resolves true when the host reports acceptance, false on dismissal', async () => {
    gate.registerGateHost(() => Promise.resolve(true));
    await expect(gate.requireAcceptance()).resolves.toBe(true);
    gate.__resetForTests();
    gate.registerGateHost(() => Promise.resolve(false));
    await expect(gate.requireAcceptance()).resolves.toBe(false);
  });

  it('markAccepted persists: the gate never asks the host again', async () => {
    let hostCalls = 0;
    gate.registerGateHost(() => { hostCalls += 1; return Promise.resolve(true); });
    gate.markAccepted();
    await expect(gate.requireAcceptance()).resolves.toBe(true);
    expect(hostCalls).toBe(0);
    expect(localStorage.getItem(gate.TERMS_ACCEPTED_KEY)).toBe('1');
  });

  it('runs gesture-bound work for an already accepted action and fails closed when it cannot run', async () => {
    gate.markAccepted();
    let calls = 0;
    await expect(gate.requireAcceptance({ onAcceptGesture: () => { calls += 1; return true; } })).resolves.toBe(true);
    await expect(gate.requireAcceptance({ onAcceptGesture: () => { calls += 1; return false; } })).resolves.toBe(false);
    expect(calls).toBe(2);
  });

  it('passes gesture-bound work to the mounted gate host', async () => {
    let callback;
    gate.registerGateHost(({ onAcceptGesture }) => {
      callback = onAcceptGesture;
      return Promise.resolve(onAcceptGesture() !== false);
    });
    await expect(gate.requireAcceptance({ onAcceptGesture: () => 'opened' })).resolves.toBe(true);
    expect(callback).toBeTypeOf('function');
  });

  it('a stale host unregister does not clobber a newer host', async () => {
    const unregisterOld = gate.registerGateHost(() => Promise.resolve(false));
    gate.registerGateHost(() => Promise.resolve(true));
    unregisterOld();
    await expect(gate.requireAcceptance()).resolves.toBe(true);
  });
});

describe('gate surfaces (SSR)', () => {
  it('LegalGateHost renders nothing until an action asks for the gate', async () => {
    const { default: LegalGateHost } = await import('../components/LegalGateHost.jsx');
    expect(renderToStaticMarkup(e(LegalGateHost))).toBe('');
  });

  it('LegalModal offers "Not now" only in action-triggered mode (onDismiss)', async () => {
    const { default: LegalModal } = await import('../components/LegalModal.jsx');
    const withDismiss = renderToStaticMarkup(e(LegalModal, { onAccept: () => {}, onDismiss: () => {} }));
    expect(withDismiss).toContain('Not now');
    const wallMode = renderToStaticMarkup(e(LegalModal, { onAccept: () => {} }));
    expect(wallMode).not.toContain('Not now');
  });
});

describe('structural pins on real source', () => {
  it('every transactional entry point calls requireAcceptance', () => {
    // connectWallet AND connectDevMode both gate (two independent occurrences).
    const wallet = read('components/WalletContext.jsx');
    expect(wallet.match(/await requireAcceptance\s*\(/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
    expect(read('components/CosignRequestPanel.jsx')).toMatch(/await requireAcceptance\(\)/);
    expect(read('pages/EnforcedDeploy.jsx')).toMatch(/await requireAcceptance\(\)/);
    // The tier payment sheet is a complete pay path for an UNCONNECTED visitor
    // (QR + kaspa: URI + treasury address), so it carries its own gate - the
    // iter-03 critic BLOCKER. The wallet-lane gates do not cover it.
    expect(read('pages/Pricing.jsx')).toMatch(/await requireAcceptance\(\)/);
  });

  it('the app shell mounts the on-demand host, not the first-visit wall', () => {
    const app = read('App.jsx');
    expect(app).toContain('<LegalGateHost />');
    expect(app).not.toContain('TermsGate');
    expect(app).not.toMatch(/<LegalModal/);
  });

  it('the gate module itself is fail-closed on a missing host', () => {
    expect(read('lib/legalGate.js')).toMatch(/if \(!host\) return Promise\.resolve\(false\)/);
  });

  it('the Learn disclosure no longer claims menu semantics it does not implement', () => {
    expect(read('App.jsx')).not.toContain('aria-haspopup="menu"');
  });
});
