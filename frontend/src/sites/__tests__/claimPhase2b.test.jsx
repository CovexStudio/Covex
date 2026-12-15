// grokbot3 CC-29: typed inputs on a claimed site, auto derived outputs, themes.
import { describe, expect, it, vi } from 'vitest';
import { createElement, useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { MemoryRouter } from 'react-router-dom';
import { extractSpec } from '../../lib/covenantSpec/extract.js';
import { addressOfXonly, siteModel } from '../../lib/claim/claimModel.js';

vi.mock('../../components/WalletContext', () => ({ useWallet: () => ({ address: '', signMessage: vi.fn() }) }));
const { ArgInput, THEMES } = await import('../ClaimedSite.jsx');
const { default: ClaimCallPanel } = await import('../ClaimCallPanel.jsx');

const XONLY = 'ab'.repeat(32);
const COUNTER = `pragma silverscript ^0.1.0;
contract Counter(int init_count, byte[32] init_owner) {
    int count = init_count;
    byte[32] owner = init_owner;
    entry bump(sig s, int step) {
        require(checkSig(s, pubkey(owner)));
        require(step >= 1 && step <= 10);
        require(tx.outputs[0].value >= tx.inputs[0].value - 1000000);
        validateOutputState(0, State { count: count + step, owner: owner });
    }
}`;

function Harness({ p, init = {} }) {
  const [vals, setVals] = useState(init);
  return createElement(ArgInput, { p, vals, setVals, me: 'kaspa:qme' });
}
const arg = (name, type) => ({ name, type });
const html = (el) => renderToStaticMarkup(createElement(MemoryRouter, null, el));

describe('typed inputs', () => {
  it('shows KAS with its sompi line', () => {
    const out = html(createElement(Harness, { p: arg('amount', 'int'), init: { amount: '1.5' } }));
    expect(out).toContain('Amount in KAS, such as 1.5');
    expect(out).toContain('1.5 KAS (150,000,000 sompi)');
  });
  it('shows a DAA score with its UTC reading and a UTC picker', () => {
    const out = html(createElement(Harness, { p: arg('unlock_daa', 'int'), init: { unlock_daa: '700000000' } }));
    expect(out).toMatch(/DAA score 700,000,000 \(about [^)]* UTC\)/);
    expect(out).toContain('or a UTC moment');
  });
  it('offers My wallet for a key, a text box for a string and a list box for int[]', () => {
    expect(html(createElement(Harness, { p: arg('owner', 'pubkey') }))).toContain('My wallet');
    expect(html(createElement(Harness, { p: arg('note', 'string') }))).toContain('placeholder="Text"');
    expect(html(createElement(Harness, { p: arg('picks', 'int[]') }))).toContain('Whole numbers separated by commas');
    expect(html(createElement(Harness, { p: arg('ok', 'bool') }))).toContain('<option value="true">Yes</option>');
    expect(html(createElement(Harness, { p: arg('tag', 'byte[4]') }))).toContain('8 hex characters');
  });
});

describe('themes', () => {
  it('keeps stored theme ids for older pages and does not offer named looks', () => {
    expect(THEMES.map((t) => t.id)).toEqual(['', 'obsidian', 'mint', 'midnight', 'amber', 'emerald']);
    const src = readFileSync(new URL('../ClaimedSite.jsx', import.meta.url), 'utf8');
    expect(src).not.toMatch(/site-theme-obsidian|Mint Glass|Editorial Paper/);
    expect(src).toContain('cl-field-label">Accent');
  });
});

describe('call panel', () => {
  const spec = extractSpec(COUNTER);
  const state = { count: '4', owner: XONLY };
  const model = siteModel({ spec, claim: { site: {}, named_keys: [] }, state });
  const bump = model.actions.find((a) => a.name === 'bump');
  const claim = { source: COUNTER, constructor_args: [], redeem_hex: '51', script_hash: 'cd'.repeat(32), address: 'kaspa:pabc', site: { name: 'x' } };
  const base = { a: bump, vals: { step: '3' }, claim, fields: spec.fields, state, coinValue: 50000000, wallet: { address: addressOfXonly(XONLY) }, live: { address: 'kaspa:pabc', hash: claim.script_hash, redeemHex: '51' } };
  it('works the outputs out from the covenant code and hides the manual form under Advanced', () => {
    const out = html(createElement(ClaimCallPanel, base));
    expect(out).toContain('The coin stays in this covenant with count = 7.');
    expect(out).toContain('Advanced: set outputs by hand');
    expect(out).not.toContain('Add an output');
    expect(out).not.toMatch(/[\u2013\u2014]/);
  });
  it('pauses calls when the newest script is not on file', () => {
    const out = html(createElement(ClaimCallPanel, { ...base, live: { address: 'kaspa:pnew', hash: 'ee'.repeat(32), redeemHex: '' } }));
    expect(out).toContain('This covenant has moved on since it was claimed');
    expect(out).toMatch(/<button[^>]*disabled=""[^>]*>Sign and check/);
  });
});

describe('one Connect wallet', () => {
  it('leaves the wallet button to the header', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../ClaimedSite.jsx', import.meta.url), 'utf8');
    expect(src).not.toMatch(/>\s*Connect wallet\s*</);
  });
});
