// grokbot3 CC-14 claim gaps 2: yes or no arguments, readable names, the tight network fee.
import { describe, expect, it } from 'vitest';
import { buildCallPlan, callFeeMass, encodeState, encodeWitness, tightCallFee } from '../claimCall.js';
import { fieldLabel, readableText, siteModel, typeLabel } from '../claimModel.js';

const hex = (b) => Buffer.from(b).toString('hex');

describe('yes or no arguments', () => {
  it('pushes OP_1 for yes and OP_0 for no, as silverc expects (size under 2, then truthiness)', () => {
    const entry = { name: 'f', dispatch_tag: '6f147342', params: [{ name: 'flag', type: { kind: 'bool' } }, { name: 'x', type: { kind: 'int' } }] };
    expect(hex(encodeWitness(entry, { flag: 'true', x: '7' }).witness)).toBe('5108070000000000000004' + '6f147342');
    expect(hex(encodeWitness(entry, { flag: 'false', x: '7' }).witness)).toBe('0008070000000000000004' + '6f147342');
    expect(() => encodeWitness(entry, { flag: '', x: '7' }, fieldLabel)).toThrow('Flag needs Yes or No.');
  });
  it('stores a state bool as one byte, 0 or 1, in an explicit push', () => {
    expect(hex(encodeState([{ name: 'open', type: 'bool' }], { open: 'true' }))).toBe('0101');
    expect(hex(encodeState([{ name: 'open', type: 'bool' }], { open: 'false' }))).toBe('0100');
    expect(() => encodeState([{ name: 'open', type: 'bool' }], { open: 'maybe' }, fieldLabel)).toThrow('Open needs Yes or No.');
  });
});

describe('readable names', () => {
  it('reads names from the code as words', () => {
    expect(readableText('only once the network clock (DAA score) reaches join_deadline')).toBe('only once the network clock (DAA score) reaches join deadline');
    expect(readableText('output 0 continues the covenant with phase = next_phase, o_pk = byte[32](byte[](joiner))')).toBe('output 0 continues the covenant with phase = next phase, O player key = joiner');
    expect(readableText('fee_bps is at most FEE_CAP and amount is a multiple of UNIT', ['FEE_CAP', 'UNIT'])).toBe('fee (basis points) is at most fee cap and amount is a multiple of unit');
    expect(readableText('pays kaspa:qrmft2yka0q9h2ajvf3u9q4mhrtjds89gx86wu5c6uyhwv29uh9wkx3aekhwm and aa20ff')).toBe('pays kaspa:qrmft2yka0q9h2ajvf3u9q4mhrtjds89gx86wu5c6uyhwv29uh9wkx3aekhwm and aa20ff');
    expect(readableText('receipt_template_hash is set')).toBe('receipt script hash is set');
    expect(fieldLabel('feeBasisPoints')).toBe('Fee basis points');
    expect(fieldLabel('FEE_CAP')).toBe('Fee cap');
    expect(typeLabel('byte[32]')).toBe('32 bytes');
    expect(typeLabel('bool')).toBe('yes or no');
    expect(typeLabel({ kind: 'int' })).toBe('whole number');
  });
  it('the site model carries no raw names in rule text', () => {
    const spec = {
      fields: [{ name: 'join_deadline', type: 'int', note: '' }],
      constants: [{ name: 'UNIT', value: '1000000' }],
      entries: [{ name: 'refund', who: 'Anyone', keyless: true, when: ['only once the network clock (DAA score) reaches join_deadline'], effect: ['output 0 pays x_pk in UNIT steps'], params: [] }],
    };
    const m = siteModel({ spec, claim: {}, state: { join_deadline: '5' } });
    const text = JSON.stringify([m.actions[0].when, m.actions[0].effect, m.readouts.map((r) => r.label)]);
    expect(text).not.toMatch(/[a-z]_[a-z]/);
    expect(m.actions[0].effect[0]).toBe('output 0 pays X player key in unit steps');
  });
});

describe('tight network fee', () => {
  const coin = { tx_id: 'ab'.repeat(32), index: 0, value_sompi: 20000000 };
  const entry = { name: 'cancel', dispatch_tag: 'a00eb493', params: [{ name: 's', type: { kind: 'sig' } }] };
  const redeemHex = `20${'11'.repeat(32)}ac${'51'.repeat(1400)}`;
  const plan = buildCallPlan({ entry, redeemHex, coin, values: {}, outputs: [{ address: 'kaspa:qrmft2yka0q9h2ajvf3u9q4mhrtjds89gx86wu5c6uyhwv29uh9wkx3aekhwm', sompi: 15000000n }] });
  it('prices the exact shape at 100 sompi a gram with 100 grams a budget unit', () => {
    const sig = plan.inputs[0].signature_script_hex.length / 2;
    const { size, compute, mass } = callFeeMass(plan);
    expect(size).toBe(BigInt(2 + 8 + 8 + 8 + 20 + 8 + 32 + 8 + (32 + 4 + 8 + sig + 8 + 2) + (8 + 2 + 8 + 34)));
    expect(compute).toBe(size + 36n * 10n + BigInt(plan.inputs[0].compute_budget) * 100n);
    expect(mass).toBe(compute > 2n * size ? compute : 2n * size);
    const fee = tightCallFee(plan);
    expect(fee >= mass * 100n).toBe(true);
    expect(fee <= (mass * 100n * 111n) / 100n + 1000n).toBe(true);
  });
  it('matches the mainnet mass of the tic_match claim genesis (version 1, budget 11): 7592', () => {
    const g = { payload_hex: '00'.repeat(5409), inputs: [{ signature_script_hex: '00'.repeat(66), compute_budget: 11 }], outputs: [{ script_public_key_hex: '00'.repeat(35), covenant: { authorizing_input: 0 } }, { script_public_key_hex: '00'.repeat(34) }] };
    expect(callFeeMass(g).compute).toBe(7592n);
  });
  it('adds the wallet coin (budget 11) and its change when the wallet pays', () => {
    const a = callFeeMass(plan).compute;
    const b = callFeeMass(plan, { walletInputs: 1, changeOutputs: 1 }).compute;
    expect(b - a).toBe(BigInt(32 + 4 + 8 + 66 + 8 + 2) + BigInt(8 + 2 + 8 + 34) + 36n * 10n + 1100n);
  });
});
