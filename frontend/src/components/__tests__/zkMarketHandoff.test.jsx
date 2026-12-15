import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ZkMarketHandoff from '../ZkMarketHandoff.jsx';
import { MARKET_FEE_KAS } from '../../lib/zkmarket/jobsApi';

// ZkMarketHandoff - the post-proof-due handoff (docs/ZK-MARKET.md). Pins:
//   1. Both choice buttons render, with the fee figure imported from jobsApi
//      (never re-typed): "Prove Myself (Free)" / "Send to ZK Market (5 KAS)".
//   2. The job modal opens on click. This project's vitest config uses the
//      default node environment (no jsdom devDep, no testing-library), the
//      same deliberate non-dependency RecoveryKitModal.test.jsx documents, so
//      the click is pinned against the source (onClick sets the open state)
//      and the OPEN state is rendered via the initialMarketOpen SSR seam.
//   3. The open modal is honest: circuit id and public inputs read-only, the
//      fee line, the total line, the mainnet gating sentence, and a DISABLED
//      Create button with user-facing copy ("ZK Market is not taking jobs yet")
//      while the market routes do not exist (availability defaults to false; the
//      client-side probe can only ever flip it to true). The copy is USER copy:
//      no repo, doc-file or release-pipeline vocabulary reaches a visitor.
//   4. The prove-free path opens a plain honest note (in-browser proving is not
//      switched on yet), never a spinner and never a fake prover.
//   5. No em dashes / en dashes in the component or this test (house rule).

const componentPath = fileURLToPath(new URL('../ZkMarketHandoff.jsx', import.meta.url));
const testPath = fileURLToPath(new URL('./zkMarketHandoff.test.jsx', import.meta.url));
const componentSource = readFileSync(componentPath, 'utf8');
const testSource = readFileSync(testPath, 'utf8');

const PROPS = {
  circuitId: 'chess_v1',
  publicInputs: ['0a11', '0b22'],
  originCovenantId: 'deadbeef01',
};

const render = (extra = {}) => renderToStaticMarkup(<ZkMarketHandoff {...PROPS} {...extra} />);

describe('ZkMarketHandoff buttons', () => {
  it('renders both choice labels, fee figure from MARKET_FEE_KAS', () => {
    const html = render();
    expect(MARKET_FEE_KAS).toBe(5);
    expect(html).toContain('Prove Myself (Free)');
    expect(html).toContain(`Send to ZK Market (${MARKET_FEE_KAS} KAS)`);
    expect(html).toContain('5 KAS');
  });

  it('keeps 44px touch targets on both buttons and the Create button', () => {
    expect(componentSource).toContain('min-h-[44px]');
    const html = render();
    expect(html).not.toContain('role="dialog"'); // modal closed by default
  });
});

describe('ZkMarketHandoff modal open on click', () => {
  it('the market button click sets the modal open state (source pin: node env cannot dispatch clicks)', () => {
    expect(componentSource).toContain('onClick={() => setMarketOpen(true)}');
    expect(componentSource).toContain('onClick={() => setProveOpen((v) => !v)}');
  });

  it('renders the a11y dialog contract when open', () => {
    const html = render({ initialMarketOpen: true });
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('aria-labelledby="zk-market-job-title"');
    expect(html).toMatch(/aria-label="Close"/);
  });

  it('auto-populates the job form read-only fields from props', () => {
    const html = render({ initialMarketOpen: true });
    expect(html).toContain('chess_v1');
    expect(html).toContain('0a11');
    expect(html).toContain('0b22');
    expect(html).toContain('deadbeef01');
    expect(html).toContain('Bounty (KAS)');
    expect(html).toContain('Deadline (DAA blocks)');
  });

  it('renders the fee line, the total line, and the mainnet gating sentence', () => {
    const html = render({ initialMarketOpen: true });
    expect(html).toContain(`plus the fixed ${MARKET_FEE_KAS} KAS marketplace fee`);
    expect(html).toContain('Total to lock:');
    // With no bounty typed yet the total stays symbolic, never a fake number.
    expect(html).toContain(`bounty + ${MARKET_FEE_KAS} KAS fee`);
    expect(html).toContain('Covex does not take a ZK market escrow.');
    expect(html).not.toContain('launch checklist');
  });

  it('keeps Create DISABLED with the honest backend-landing copy while the routes do not exist', () => {
    const html = render({ initialMarketOpen: true });
    // Availability defaults to false (the probe can only flip it to true after
    // listJobs actually answers), so SSR always shows the honest disabled state.
    expect(html).toMatch(/<button[^>]*\bdisabled=""[^>]*>Create job<\/button>/);
    expect(html).toContain('ZK Market is not taking jobs yet.');
  });

  it('probes availability once via listJobs on modal open, and Escape closes with a focus trap (source pins)', () => {
    expect(componentSource).toContain('listJobs({ limit: 1 })');
    expect(componentSource).toContain('probedRef.current');
    expect(componentSource).toMatch(/e\.key === 'Escape'/);
    expect(componentSource).toContain('FOCUSABLE_SELECTOR');
  });
});

describe('ZkMarketHandoff prove-free path', () => {
  it('opens the honest inline note: proving is not switched on yet, proofs pasted on the job page', () => {
    const closed = render();
    expect(closed).not.toContain('not switched on yet');
    const html = render({ initialProveOpen: true });
    expect(html).toContain('not switched on yet');
    expect(html).toContain('pasted onto the job page');
    // Self-proving is free, and the note says so rather than upselling.
    expect(html).toMatch(/always free/i);
  });

  it('never renders a dead spinner or a fake prover', () => {
    // The failure mode is a UI that LOOKS like it is proving: a spinner, a
    // progress bar, or a running-proof status. Naming the word 'proving' in a
    // sentence is fine; pretending to prove is not.
    expect(componentSource).not.toContain('animate-spin');
    const html = render({ initialProveOpen: true });
    expect(html).not.toMatch(/generating (the )?proof/i);
    expect(html).not.toMatch(/proving\.\.\./i);
    expect(html).not.toContain('role="progressbar"');
  });
});

describe('house rules', () => {
  it('no em dashes or en dashes in the component or this test', () => {
    // U+2013 (en dash) / U+2014 (em dash), written as escapes so this file
    // itself stays clean under the forward-only check-no-emdash gate.
    const dash = /[\u2013\u2014]/;
    expect(dash.test(componentSource)).toBe(false);
    expect(dash.test(testSource)).toBe(false);
  });
});
