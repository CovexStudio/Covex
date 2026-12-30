import { describe, expect, it } from 'vitest';
import { readPublicRound, verifyEventRound } from '../eventRound.js';
import { eventStepBody, roundArgs } from '../eventSteps.js';

import { schnorr } from '@noble/curves/secp256k1';
import { blake2b } from '@noble/hashes/blake2b';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';

const ts = 1860000700;
const testOnly = new Uint8Array(32).fill(17);
const key = bytesToHex(schnorr.getPublicKey(testOnly));
const prefix = 'fixture:v2:KAS-USD:';
const message = prefix + '2816000:2512:' + ts + ':6701';
const digest = blake2b(utf8ToBytes(message), { dkLen: 32 });
const signed = { message, signature: bytesToHex(schnorr.sign(digest, testOnly, new Uint8Array(32))) };
const cv = { signer_pk: Array.from(Buffer.from(key, 'hex')), threshold_e8: 5000000, resolve_ts: ts, resolve_window: 600 };
const row = {
  kind: 'price_event', covenant_id: 'ab'.repeat(32), state: { phase: 1 }, ctor_values: cv,
  current_coin: { tx_id: 'de'.repeat(32), index: 0, unspent: true, value_sompi: 200000000 },
  redeem_hex: prefix.length.toString(16) + Buffer.from(prefix).toString('hex') + '20' + key + 'd7',
};
const review = (evidence = signed, event = row) => verifyEventRound('price_event', event, evidence);

describe('signed event observation imported from a public record', () => {
  it('checks a public signature and forwards only the original witness fields', () => {
    const json = JSON.stringify({ ...signed, symbol: 'KAS-USD', price_e8: 2816000, conf_e8: 2512,
      pubkey: key, round: 6701, ts, verified: true, fetched_at: ts + 4 });
    const checked = review(readPublicRound(json));
    expect(checked.round).toEqual(signed);
    const plan = eventStepBody(row.kind, row, 'propose', { round: checked.round });
    expect(plan.args).toEqual(roundArgs(signed).args);
    expect(plan.next_state).toMatchObject({ prop_ts: ts, prop_side: 1, phase: 2 });
  });
  it('accepts both endpoints and rejects observations outside the original window', () => {
    const at = resolve_ts => review(signed, { ...row, ctor_values: { ...cv, resolve_ts } });
    expect(at(ts).start).toBe(ts);
    expect(at(ts - 600).end).toBe(ts);
    for (const t of [ts - 601, ts + 1, 1798761600]) expect(() => at(t)).toThrow(/outside/);
  });
  it('only accepts an earlier signed time when replacing a proposal', () => {
    const replace = prop_ts => review(signed, { ...row, state: { phase: 2, prop_ts } });
    expect(replace(ts + 1).replaces).toBe(true);
    for (const t of [undefined, ts, ts - 1]) expect(() => replace(t)).toThrow(/earlier/);
  });
  it('rejects duplicate keys, rounded numbers, oversized or non-public fields', () => {
    for (const text of ['{"ts":1,"ts":2}', '{"ts":1.0}', '{"ts":1e4}', '{"extra":"unknown"}',
      '{"round":{}}'.repeat(500), 'null', '[]']) expect(() => readPublicRound(text)).toThrow();
  });
  it('requires an exact signed domain and canonical integer fields', () => {
    for (const [from, to] of [['KAS', 'BTC'], ['v2', 'v3'], ['2816000', '02816000'], ['2512', '-1'],
      ['2512', '1e3'], ['6701', '6701\n'], ['6701', '1234567890123'], ['6701', '6701:0']]) {
      expect(() => roundArgs({ ...signed, message: signed.message.replace(from, to) })).toThrow();
    }
  });
  it('rejects metadata conflicts, altered signatures, framing bytes and altered signed values', () => {
    for (const patch of [{ verified: false }, { round: 6702 }, { price_e8: '02816000' }, { conf_e8: true },
      { pubkey: '11'.repeat(32) }, { digest: '22'.repeat(32) }, { symbol: 'BTC-USD' }, { ts: ts + 1 },
      { signature: signed.signature + '01' }, { signature: '00'.repeat(64), verified: true },
      { message: signed.message.replace('2512', '2513') }]) expect(() => review({ ...signed, ...patch })).toThrow();
  });
  it('never obtains the signing key from the receipt, a guessed default or malformed bytes', () => {
    for (const signer_pk of [null, [], [256 + cv.signer_pk[0], ...cv.signer_pk.slice(1)], '11'.repeat(32)]) {
      expect(() => review({ ...signed, pubkey: key }, { ...row, ctor_values: { ...cv, signer_pk } })).toThrow();
    }
    expect(() => review(signed, { ...row, redeem_hex: '20' + key })).toThrow();
    expect(() => review(signed, { ...row, state: { phase: 1, oracle_pk: 'ff'.repeat(32) } })).toThrow();
  });
  it('rejects a stale, ambiguous, spent or wrong-network event context', () => {
    for (const patch of [{ network: 'testnet-12' }, { current_coin: { ...row.current_coin, unspent: null } },
      { current_coin: { ...row.current_coin, unspent: false } }, { state: { phase: 3 } },
      { ctor_values: { ...cv, threshold_e8: undefined } }, { state: { phase: 1, resolve_from: ts - 1 } }]) {
      expect(() => review(signed, { ...row, ...patch })).toThrow();
    }
  });
  it('preserves the range boundaries and observation deadlines of the other supported shapes', () => {
    const pool = { ...row, kind: 'pool_event', ctor_values: { ...cv, t1_e8: 2000000, t2_e8: 2816000, t3_e8: 5000000 } };
    const proof = verifyEventRound(pool.kind, pool, signed);
    expect(eventStepBody(pool.kind, pool, 'propose', proof).next_state.prop_side).toBe(2);
    for (const kind of ['guess_cent', 'guess_pips']) {
      const guess = { ...row, kind, ctor_values: { ...cv, attest_daa: 50 }, state: { phase: 1, pool: 120 } };
      expect(() => verifyEventRound(kind, guess, signed, 49)).toThrow(/DAA/);
      const accepted = verifyEventRound(kind, guess, signed, 50);
      expect(eventStepBody(kind, guess, kind === 'guess_cent' ? 'attest' : 'propose', accepted).next_state.settled)
        .toBe(kind === 'guess_cent' ? 3 : 282); // 2,816,000 at 1e8 scale rounds to 0.0282.
    }
  });
});
