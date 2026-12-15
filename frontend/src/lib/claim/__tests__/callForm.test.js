// grokbot3 CC-29: typed controls, value encoding and the derived outputs of a call.
import { describe, expect, it } from 'vitest';
import { tryEncodedValues, controlOf, daaFromUtc, daaLine, deriveCall, encodedValue, encodedValues, evalInt, keyHexOf, kasLine, readoutFace, utcOfDaa } from '../callForm.js';
import { extractSpec } from '../../covenantSpec/extract.js';
import { addressOfXonly, siteModel } from '../claimModel.js';

const XONLY = 'ab'.repeat(32);
const ADDR = addressOfXonly(XONLY);
const P = (name, kind, extra = {}) => ({ name, type: { kind, ...extra } });

describe('controls', () => {
  it('gives each parameter the control that fits its type and name', () => {
    expect(controlOf(P('s', 'sig')).control).toBe('sig');
    expect(controlOf(P('flag', 'bool')).control).toBe('bool');
    expect(controlOf(P('note', 'string')).control).toBe('string');
    expect(controlOf(P('picks', 'dynamic_array', { item: { kind: 'int' } })).control).toBe('list');
    expect(controlOf(P('amount', 'int')).control).toBe('kas');
    expect(controlOf(P('withdraw_sompi', 'int')).control).toBe('kas');
    expect(controlOf(P('step', 'int')).control).toBe('int');
    expect(controlOf(P('fee_bps', 'int')).control).toBe('int');
    expect(controlOf(P('unlock_daa', 'int')).control).toBe('daa');
    expect(controlOf(P('deadline', 'int')).control).toBe('daa');
    expect(controlOf(P('owner', 'pubkey')).control).toBe('key');
    expect(controlOf({ name: 'heir_pk', type: 'byte[32]' }).control).toBe('key');
    expect(controlOf({ name: 'secret', type: 'byte[32]' })).toEqual({ control: 'hex', bytes: 32 });
    expect(controlOf(P('tag', 'fixed_bytes', { len: 4 }))).toEqual({ control: 'hex', bytes: 4 });
  });
});

describe('typed values', () => {
  it('turns KAS into sompi', () => {
    expect(encodedValue(P('amount', 'int'), '1.5')).toBe('150000000');
    expect(() => encodedValue(P('amount', 'int'), '1.123456789', () => 'Amount')).toThrow('Amount must be an amount in KAS, such as 1.5.');
    expect(kasLine('1.5')).toBe('1.5 KAS (150,000,000 sompi)');
    expect(kasLine('x')).toBe('');
  });
  it('turns a kaspa address into its key and refuses a script address', () => {
    expect(encodedValue(P('owner', 'pubkey'), ADDR)).toBe(XONLY);
    expect(keyHexOf(XONLY.toUpperCase())).toBe(XONLY);
    expect(keyHexOf('kaspa:pqxqs')).toBe('');
    expect(() => encodedValue(P('owner', 'pubkey'), 'nope', () => 'Owner')).toThrow('Owner must be a kaspa:q wallet address');
  });
  it('reads a DAA score with commas and offers the UTC both ways', () => {
    expect(encodedValue(P('unlock_daa', 'int'), '700,000,000')).toBe('700000000');
    expect(() => encodedValue(P('unlock_daa', 'int'), 'soon', () => 'Unlock')).toThrow(/must be a DAA score/);
    expect(daaLine('700000000')).toMatch(/^DAA score 700,000,000 \(about .* UTC\)$/);
    const daa = daaFromUtc('2027-03-01 12:00');
    expect(daa).toBeGreaterThan(608266830);
    expect(utcOfDaa(daa)).toBe('2027-03-01 12:00');
    expect(daaFromUtc('')).toBe(null);
    expect(daaFromUtc('not a date')).toBe(null);
  });
  it('encodes every non signature value of an entry', () => {
    const params = [P('s', 'sig'), P('amount', 'int'), P('owner', 'pubkey'), P('step', 'int')];
    expect(encodedValues(params, { amount: '2', owner: ADDR, step: '3' })).toEqual({ amount: '200000000', owner: XONLY, step: '3' });
  });
});

describe('readouts', () => {
  it('shows the creator fee as a percent, a score with UTC and an amount in KAS', () => {
    expect(readoutFace('fee_bps', 'int', '200')).toEqual({ label: 'Creator fee', display: '2%' });
    expect(readoutFace('init_fee_bps', 'int', '150').display).toBe('1.5%');
    expect(readoutFace('unlock_daa', 'int', '700000000').display).toMatch(/^DAA score 700,000,000 \(about .* UTC\)$/);
    expect(readoutFace('price', 'int', '150000000').display).toBe('1.5 KAS');
    expect(readoutFace('count', 'int', '7').display).toBe(null);
    expect(readoutFace('round_count', 'int', '9000000').display).toBe(null);
  });
});

describe('evalInt', () => {
  it('computes a next state from names and arithmetic', () => {
    expect(evalInt('count + step', { count: '4', step: '3' })).toBe(7n);
    expect(evalInt('(a + 2) * 3 - 1', { a: '1' })).toBe(8n);
    expect(evalInt('count + missing', { count: '4' })).toBe(null);
    expect(evalInt('1 / 0', {})).toBe(null);
    expect(evalInt('blake2b(x)', { x: '1' })).toBe(null);
  });
});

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
    entry close(sig s) {
        require(checkSig(s, pubkey(owner)));
        require(tx.daa >= 700000000);
        require(tx.outputs[0].scriptPubKey == byte[](new ScriptPubKeyP2PK(pubkey(owner))));
    }
}`;

describe('derived outputs', () => {
  const spec = extractSpec(COUNTER);
  const claim = { site: {}, named_keys: [] };
  const state = { count: '4', owner: XONLY };
  const model = siteModel({ spec, claim, state });
  const bump = model.actions.find((a) => a.name === 'bump');
  const close = model.actions.find((a) => a.name === 'close');
  it('carries the rules of the entry into the model', () => {
    expect(bump.stateUpdates).toEqual([{ index: 0, changed: [{ field: 'count', value: 'count + step' }] }]);
    expect(bump.floors.length).toBe(1);
    expect(close.pays).toEqual([{ index: 0, key: 'owner' }]);
  });
  it('keeps the coin in the covenant with count + step and has the wallet pay the fee', () => {
    const d = deriveCall({ action: bump, state, fields: spec.fields, coinValue: 50000000, vals: { step: '3' } });
    expect(d.outs).toEqual([{ keep: true, address: '', kas: '', rest: true, values: { count: '7' } }]);
    expect(d.feeFromWallet).toBe(true);
    expect(d.manual).toEqual([]);
  });
  it('pays the key named in the covenant when the covenant ends', () => {
    const d = deriveCall({ action: close, state, fields: spec.fields, coinValue: 50000000, vals: {} });
    expect(d.outs).toEqual([{ keep: false, address: ADDR, kas: '', rest: true }]);
    expect(d.feeFromWallet).toBe(false);
  });
  it('asks for what it cannot work out and defaults to the wallet when nothing is stated', () => {
    const d = deriveCall({ action: bump, state, fields: spec.fields, coinValue: 1, vals: {} });
    expect(d.manual).toEqual(['count']);
    const none = deriveCall({ action: { stateUpdates: [], pays: [], floors: [] }, coinValue: 1, me: ADDR });
    expect(none.outs[0]).toMatchObject({ keep: false, address: ADDR, rest: true });
  });
});

describe('live preview values', () => {
  it('leaves out what is empty or invalid so a preview never throws', () => {
    const params = [P('amount', 'int'), P('step', 'int'), P('owner', 'pubkey')];
    expect(tryEncodedValues(params, { amount: '1', step: '', owner: 'nope' })).toEqual({ amount: '100000000' });
  });
});

import { extractSpec as extractForClock } from '../../covenantSpec/extract.js';
import { siteModel as modelForClock } from '../claimModel.js';
import { deriveCall as deriveForClock } from '../callForm.js';

describe('time locks', () => {
  const SRC = `pragma silverscript ^0.1.0;
contract Vault(pubkey owner) {
    entry withdraw(sig s) {
        require(tx.daa >= 1000000);
        require(checkSig(s, owner));
    }
    entry later(sig s) {
        require(tx.daa > 2000000);
        require(this.ageDaa >= 300);
        require(checkSig(s, owner));
    }
}`;
  const spec = extractForClock(SRC);
  const model = modelForClock({ spec, claim: { site: {}, named_keys: [] }, state: { owner: 'ab'.repeat(32) } });
  const act = (n) => model.actions.find((a) => a.name === n);
  it('carries the lock time a tx.daa rule needs', () => {
    const d = deriveForClock({ action: act('withdraw'), state: {}, fields: [], coinValue: 50000000, vals: {}, constants: {}, me: 'kaspa:qme' });
    expect(d.lockTime).toBe(1000000);
    expect(d.sequence).toBe(0);
    expect(d.explain.join(' ')).toMatch(/lock time 1,000,000/);
  });
  it('adds one for a strict compare and carries the age as the sequence', () => {
    const d = deriveForClock({ action: act('later'), state: {}, fields: [], coinValue: 50000000, vals: {}, constants: {}, me: 'kaspa:qme' });
    expect(d.lockTime).toBe(2000001);
    expect(d.sequence).toBe(300);
  });
});
