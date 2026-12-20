// Build steps 03, 04 and 05 for any compiled SilverScript covenant.
import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { buildProgressState } from '../BuildProgress.jsx';
import { buildChecklist } from '../../lib/buildSteps.js';
import { claimPathOf, handoffFrom } from '../../lib/claim/publishHandoff.js';
import counter from '../../lib/claim/__tests__/fixtures/compile-counter.json';

let wallet = { address: '', signTransactionInputs: vi.fn(), signMessage: vi.fn() };
vi.mock('../WalletContext', () => ({ useWallet: () => wallet }));
const { default: BuildReviewPanel } = await import('../BuildReviewPanel.jsx');
const { STAGE_LINES } = await import('../../lib/buildFunding.js');
const { default: BuildCustomFund } = await import('../BuildCustomFund.jsx');

const SRC = `pragma silverscript ^0.1.0;
contract Counter(int init_count, byte[32] init_owner) {
    int count = init_count;
    byte[32] owner = init_owner;
    entry bump(sig s, int step) {
        require(checkSig(s, pubkey(owner)));
        require(step >= 1 && step <= 10);
        validateOutputState(0, State { count: count + step, owner: owner });
    }
}`;
const ok = { result: { ...counter, language: 'silverscript', constructor_args: [{ kind: 'int', value: 0, data: 0 }, { kind: 'bytes', value: Array(32).fill(7) }] }, stale: false };
const html = (el) => renderToStaticMarkup(createElement(MemoryRouter, null, el));

describe('step rail', () => {
  it('does not call Review done just because the compile passed', () => {
    const s = buildProgressState({ source: SRC, compiled: ok, stage: 'script' });
    expect(s.reached).toBe(2);
    expect(s.done(1)).toBe(true);
    expect(s.done(2)).toBe(false);
    expect(s.steps[2].label).toBe('Deploy');
    expect(s.steps[3].label).toBe('Studio');
    expect(s.line).toContain('Check spending paths before funding');
    expect(s.action).toBeNull();
  });
  it('marks Review done once the person moves to Fund, and Fund is the active step', () => {
    const s = buildProgressState({ source: SRC, compiled: ok, stage: 'fund' });
    expect(s.reached).toBe(2);
    expect(s.done(1)).toBe(true);
    expect(s.active).toBe(2);
    expect(s.line).not.toMatch(/cannot hold|does not fund/);
  });
  it('opens Studio after a create, keyed by the script hash', () => {
    const handoff = handoffFrom({ source: SRC, redeemHex: ok.result.script_hex, scriptHash: 'ab'.repeat(32), address: 'kaspa:pabc', contract: 'Counter' });
    expect(claimPathOf(handoff)).toBe('/sandbox?claim=kaspa%3Apabc#claim'); //  claiming lives in Build
    const s = buildProgressState({ source: SRC, compiled: ok, stage: 'fund', handoff });
    expect(s.reached).toBe(3);
    expect(s.action).toMatchObject({ kind: 'link', to: `/studio/w/${'ab'.repeat(32)}`, label: 'Open Studio' });
  });
  it('opens Studio for a covenant with a covenant id, keyed by that id', () => {
    const handoff = handoffFrom({ source: SRC, redeemHex: ok.result.script_hex, scriptHash: 'ab'.repeat(32), address: 'kaspa:pabc', covenantId: 'cd'.repeat(32), contract: 'Counter' });
    const s = buildProgressState({ source: SRC, compiled: ok, stage: 'fund', handoff });
    expect(s.action).toMatchObject({ kind: 'link', to: `/studio/w/${'cd'.repeat(32)}`, label: 'Open Studio' });
  });
  it('lists Review and preview as the next thing to do and Fund as later', () => {
    const list = buildChecklist({ source: SRC, compiled: ok });
    expect(list.map((i) => i.state)).toEqual(['done', 'done', 'next', 'todo', 'todo']);
  });
});

describe('BuildReviewPanel', () => {
  it('shows a compact compiled summary and the way on to Deploy', () => {
    const out = html(createElement(BuildReviewPanel, { compiled: ok, source: SRC, onFund: () => {}, onDesign: () => {} }));
    expect(out).toContain('data-testid="build-details"');
    expect(out).not.toContain('data-testid="build-site-preview"');
    expect(out).toContain('data-testid="build-review-continue"');
    expect(out).not.toContain('Design UI');
    expect(out).toContain('1 way to spend');
    expect(out).toContain('Review &amp; Fund');
    const readOnly = html(createElement(BuildReviewPanel, { compiled: ok, source: SRC }));
    expect(readOnly).toContain('data-testid="build-details"');
    expect(readOnly).not.toContain('build-review-continue');
    expect(out).not.toMatch(/template|[\u2013\u2014]/i);
  });
  it('renders nothing before a clean compile or after the source moved on', () => {
    expect(html(createElement(BuildReviewPanel, { compiled: { result: null }, source: SRC }))).toBe('');
    expect(html(createElement(BuildReviewPanel, { compiled: { ...ok, stale: true }, source: SRC }))).toBe('');
  });
  it('says so when the source is not a contract', () => {
    expect(html(createElement(BuildReviewPanel, { compiled: ok, source: 'nope' }))).toContain('The details show once the source reads as a SilverScript contract.');
  });
});

describe('BuildCustomFund', () => {
  it('asks to compile first, and refuses a rule block with no script of its own', () => {
    expect(html(createElement(BuildCustomFund, { compiled: { result: null }, source: SRC }))).toContain('Compile your covenant first.');
    const rule = html(createElement(BuildCustomFund, { compiled: { result: { ...ok.result, script_hex: '' }, stale: false }, source: SRC }));
    expect(rule).toContain('rule block');
    expect(rule).not.toContain('template');
    // The compile client flags a covenant program and blanks its p2sh fields. That must not block funding.
    const flagged = html(createElement(BuildCustomFund, { compiled: { result: { ...ok.result, covenant_template: true, p2sh_script_hex: null, address: null, lock_script_hex: null }, stale: false }, source: SRC }));
    expect(flagged).toContain('data-testid="build-custom-fund"');
    expect(flagged).not.toContain('rule block');
    expect(flagged).toContain('Compiled covenant');
  });
  it('offers Connect wallet without a wallet and Review with one', () => {
    wallet = { address: '', signTransactionInputs: vi.fn(), signMessage: vi.fn() };
    const a = html(createElement(BuildCustomFund, { compiled: ok, source: SRC }));
    expect(a).toContain('Connect Covex Wallet');
    expect(a).not.toContain('data-testid="build-fund-check"');
    wallet = { address: 'kaspa:qqqq', signTransactionInputs: vi.fn(), signMessage: vi.fn() };
    const b = html(createElement(BuildCustomFund, { compiled: ok, source: SRC }));
    expect(b).toContain('data-testid="build-fund-check"');
    expect(b).toContain('Deploy on Kaspa');
    expect(b).toContain('keeps state');
    expect(b).not.toContain('aria-label="Deploy progress"');
    expect(b).not.toContain('build-fund-pick');
    expect(b).not.toMatch(/does not fund|stays closed|[\u2013\u2014]/i);
  });
  it('distinguishes node admission from uncertain submission and warns against repeating', () => {
    expect(STAGE_LINES.uncertain).toContain('Do not send it again');
    expect(STAGE_LINES.submitted).toContain('Confirmation is pending');
    expect(STAGE_LINES.signing).toContain('Confirm in your wallet');
    for (const line of Object.values(STAGE_LINES)) expect(line).not.toMatch(/[\u2013\u2014]/);
  });
  it('asks for the constructor values that are still missing', () => {
    wallet = { address: 'kaspa:qqqq', signTransactionInputs: vi.fn(), signMessage: vi.fn() };
    const none = html(createElement(BuildCustomFund, { compiled: { result: { ...ok.result, constructor_args: null }, stale: false }, source: SRC }));
    expect(none).toContain('Values not set yet');
  });
});
