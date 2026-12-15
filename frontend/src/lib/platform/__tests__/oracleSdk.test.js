import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { feedsToAttesters, blankFeed } from '../oracleFeed.js';

const SRC = readFileSync(join(process.cwd(), 'public/site-sdk/v1.js'), 'utf8');
const K = (n) => String(n).repeat(64);

function boot(handlers) {
  const listeners = [];
  const win = {
    addEventListener: (t, fn) => { if (t === 'message') listeners.push(fn); },
    parent: null,
  };
  win.parent = { postMessage: (msg) => {
    Promise.resolve().then(async () => {
      let out;
      try { out = { cvx: 1, id: msg.id, ok: true, result: await handlers[msg.method](msg.params) }; } catch (e) { out = { cvx: 1, id: msg.id, ok: false, error: e.message }; }
      listeners.forEach((fn) => fn({ source: win.parent, data: out }));
    });
  } };
  new Function('window', 'setTimeout', 'clearTimeout', SRC)(win, setTimeout, clearTimeout);
  return win.Covex;
}

const feed = { ...blankFeed(), name: 'price', what: 'A price in cents', sourceUrl: 'https://d.example.org/p.json', every: 60, threshold: 2, signers: [{ key: K(1), source: '', signaturePath: '' }, { key: K(2), source: '', signaturePath: '' }, { key: K(3), source: '', signaturePath: '' }] };
const record = { attesters: [...feedsToAttesters([feed]), { label: 'plain', pubkey: K(9), hash: 'sha256', source_url: 'https://d.example.org/x.json', format: 'Old signer' }] };
const item = (m, s) => ({ message: m, signature: s, message_hex: 'aa', digest: 'dd' });

describe('Covex.oracle in the site SDK', () => {
  it('lists declared feeds, one per group, and a plain attester as a one signer feed', async () => {
    const C = boot({ 'registry.project': () => ({ record }) });
    const f = await C.oracle.feeds();
    expect(f.map((x) => [x.name, x.threshold, x.every, x.signers.length])).toEqual([['price', 2, 60, 3], ['plain', 1, 0, 1]]);
    expect(f[0].signers.map((s) => s.label)).toEqual(['price-1', 'price-2', 'price-3']);
    expect(f[0].what).toBe('A price in cents');
  });

  it('merges the signers items and marks the ones enough agree on', async () => {
    const C = boot({
      'registry.project': () => ({ record }),
      'attest.list': ({ label }) => {
        if (label === 'price-1') return { items: [item('r1:100', 's1'), item('r2:101', 's1')] };
        if (label === 'price-2') return { items: [item('r1:100', 's2')] };
        throw new Error('source down');
      },
    });
    const r = await C.oracle.read('price');
    expect(r.items.map((i) => [i.message, i.count, i.agreed])).toEqual([['r1:100', 2, true], ['r2:101', 1, false]]);
    expect(r.latest.message).toBe('r1:100');
    expect(r.latest.signatures).toEqual({ 'price-1': 's1', 'price-2': 's2' });
    expect(r.signers.map((s) => [s.label, s.items, !!s.error])).toEqual([['price-1', 2, false], ['price-2', 1, false], ['price-3', 0, true]]);
    expect(r.threshold).toBe(2);
  });

  it('refuses a feed the project does not declare, and watch reports and stops', async () => {
    const C = boot({ 'registry.project': () => ({ record }), 'attest.list': () => ({ items: [item('m', 's')] }) });
    await expect(C.oracle.read('nope')).rejects.toThrow(/no oracle feed named nope/);
    const seen = [];
    const stop = C.oracle.watch('plain', (r, e) => { seen.push([r && r.latest && r.latest.message, e]); });
    await new Promise((res) => setTimeout(res, 30));
    stop();
    expect(seen[0]).toEqual(['m', null]);
    expect(Object.isFrozen(C.oracle)).toBe(true);
  });
});
