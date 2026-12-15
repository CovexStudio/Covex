import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { decodeStatePrefix } from './decodeStatePrefix.js';
import { TESTED_STATE_REDEEM_HEX } from './genesisCovenant.js';
import LiveCoinPanel from '../components/LiveCoinPanel.jsx';

// Compiled by pinned silverc 1548bbdd442ae3bc. int amount = 1000.
const AMOUNT_SCRIPT = '6b08e8030000000000006c7604546eecfe8763757600a2697551676a68';
// int amount = 7, byte[4] mark = 01020304. state_span offset 1, len 14.
const PAIR_SCRIPT = '6b08070000000000000004010203046c7604546eecfe8763757800a26954549c69757551676a68';
const KNOWN_LOCK = 'aa206111fe522aedc4012bb32c171fe43e4c78b3b0c69e6395d60a971cf7c04d438c87';
const BIG = '9007199254740993';

function leHex(value) {
  let n = BigInt(value);
  if (n < 0n) n += 1n << 64n;
  let out = '';
  for (let i = 0; i < 8; i += 1) out += Number((n >> BigInt(i * 8)) & 0xffn).toString(16).padStart(2, '0');
  return out;
}

describe('decode the state prefix', () => {
  it('reads the compiler span and keeps a large integer as a decimal string', () => {
    const amount = decodeStatePrefix({
      redeemHex: AMOUNT_SCRIPT,
      span: { offset: 1, len: 9 },
      fields: [{ name: 'amount', kind: 'int' }],
    });
    expect(amount.decoded).toBe(true);
    expect(amount.stateHex).toBe('08e803000000000000');
    expect(amount.fields).toEqual([{ name: 'amount', kind: 'int', text: '1000' }]);
    expect(typeof amount.fields[0].text).toBe('string');
    expect(amount.transactionId).toBe('');
    expect(amount.sendsKas).toBe(false);
    expect(amount.submit).toBe(false);
    expect(amount.broadcast).toBe(false);
    expect(amount.signable).toBe(false);
    expect(amount.transaction).toBeUndefined();
    expect(amount.reason).toContain('does not build the next output');
    expect(amount.reason).toContain('does not send KAS');
    const pair = decodeStatePrefix({
      redeemHex: PAIR_SCRIPT,
      span: { offset: 1, len: 14 },
      fields: [{ name: 'amount', kind: 'int' }, { name: 'mark', kind: 'bytes' }],
    });
    expect(pair.decoded).toBe(true);
    expect(pair.stateHex).toHaveLength(28);
    expect(pair.fields[0]).toEqual({ name: 'amount', kind: 'int', text: '7' });
    expect(pair.fields[1]).toEqual({ name: 'mark', kind: 'bytes', text: '01020304' });
    const wrong = decodeStatePrefix({ redeemHex: PAIR_SCRIPT, span: { offset: 1, len: 9 } });
    expect(wrong.decoded).toBe(false);
    expect(wrong.stateHex).toBe('');
    expect(wrong.reason).toContain('does not match');
    const big = decodeStatePrefix({ redeemHex: `6b08${leHex(BIG)}6c51` });
    expect(big.decoded).toBe(true);
    expect(big.fields[0].text).toBe(BIG);
    expect(typeof big.fields[0].text).toBe('string');
    expect(big.transactionId).toBe('');
  });

  it('does not invent a prefix for a lock, a probe redeem, or a closer swallowed by the length', () => {
    const lock = decodeStatePrefix({ lockHex: KNOWN_LOCK });
    expect(lock.decoded).toBe(false);
    expect(lock.stateHex).toBe('');
    expect(lock.fields).toEqual([]);
    expect(lock.reason).toContain('not visible');
    expect(lock.reason).not.toContain('18000000');
    expect(lock.reason).not.toContain('c529b877');
    expect(lock.transactionId).toBe('');
    const namedLock = decodeStatePrefix({ redeemHex: KNOWN_LOCK });
    expect(namedLock.decoded).toBe(false);
    expect(namedLock.stateHex).toBe('');
    const probe = decodeStatePrefix({ redeemHex: TESTED_STATE_REDEEM_HEX });
    expect(probe.decoded).toBe(false);
    expect(probe.stateHex).toBe('');
    expect(probe.reason).toContain('no state prefix');
    expect(probe.reason).toContain('does not invent one');
    const swallowed = decodeStatePrefix({ redeemHex: '6b026c51' });
    expect(swallowed.decoded).toBe(false);
    expect(swallowed.stateHex).toBe('');
    expect(swallowed.reason).toContain('does not invent the missing bytes');
    const inside = decodeStatePrefix({ redeemHex: '6b016c6c51' });
    expect(inside.decoded).toBe(true);
    expect(inside.stateHex).toBe('016c');
    expect(inside.fields[0]).toEqual({ name: '', kind: 'bytes', text: '6c' });
  });

  it('shows the prefix on a live coin and leaves the idle form without one', () => {
    const html = renderToStaticMarkup(createElement(LiveCoinPanel, { readCoin: () => {} }));
    expect(html).toContain('35-byte lock does not show the state');
    expect(html).toContain('does not send KAS');
    expect(html).not.toContain('08e803000000000000');
    expect(html).not.toContain('data-testid="live-coin-state"');
    const panel = readFileSync(new URL('../components/LiveCoinPanel.jsx', import.meta.url), 'utf8');
    const decoder = readFileSync(new URL('./decodeStatePrefix.js', import.meta.url), 'utf8');
    expect(panel).toContain('decodeStatePrefix');
    expect(panel).toContain('data-testid="live-coin-state"');
    expect(decoder).toContain('does not build the next output');
    expect(panel).not.toContain('broadcastTransaction');
    expect(panel).not.toContain('openBuildStage');
  });
});
