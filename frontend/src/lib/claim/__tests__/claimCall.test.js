import { describe, expect, it } from 'vitest';
import { buildCallPlan, computeBudgetP2sh, encodeState, encodeWitness, pushBytes, redeemWithState, scriptNum8, scriptOfAddress } from '../claimCall.js';
import { fieldLabel, humanize, plainText } from '../claimModel.js';

const hex = (b) => Buffer.from(b).toString('hex');

describe('claim calls', () => {
  it('encodes ints, keys, signature slots and the dispatch tag like the backend', () => {
    const entry = { name: 'move', dispatch_tag: 'a00eb493', params: [{ name: 'cell', type: { kind: 'int' } }, { name: 'player_sig', type: { kind: 'sig' } }] };
    const { witness, slots } = encodeWitness(entry, { cell: '4' });
    expect(hex(witness)).toBe(`080400000000000000410${'0'.repeat(129)}04a00eb493`);
    expect(slots).toEqual([{ param: 'player_sig', kind: 'schnorr_sighash_all', witness_offset: 10 }]);
    expect(hex(scriptNum8(-1))).toBe('0100000000000080');
    expect(() => encodeWitness(entry, { cell: 'x' }, fieldLabel)).toThrow('Cell must be a whole number.');
  });
  it('pushes and addresses', () => {
    expect(hex(pushBytes(new Uint8Array(0)))).toBe('00');
    expect(hex(pushBytes(new Uint8Array(80))).slice(0, 4)).toBe('4c50');
    expect(scriptOfAddress('kaspa:qrmft2yka0q9h2ajvf3u9q4mhrtjds89gx86wu5c6uyhwv29uh9wkx3aekhwm')).toBe('20f695a896ebc05babb26263c282bbb8d726c0e5418fa77298d709773145e5caebac');
  });
  it('builds a version 1 plan with a compute budget from the script', () => {
    const redeem = `51${'00'.repeat(10)}ac`;
    const plan = buildCallPlan({ entry: { name: 'cancel', dispatch_tag: 'a0893109', params: [{ name: 's', type: 'sig' }] }, redeemHex: redeem, coin: { tx_id: 'ab'.repeat(32), index: 0, value_sompi: 20000000 }, values: {}, outputs: [{ address: 'kaspa:qrmft2yka0q9h2ajvf3u9q4mhrtjds89gx86wu5c6uyhwv29uh9wkx3aekhwm', sompi: 17500000n }] });
    expect(plan.tx_version).toBe(1);
    expect(plan.inputs[0].sig_slots[0].witness_offset).toBe(1);
    expect(plan.inputs[0].compute_budget).toBe(computeBudgetP2sh(Buffer.from(plan.inputs[0].signature_script_hex, 'hex')));
    expect(plan.outputs[0].value_sompi).toBe('17500000');
  });
  it('replaces the state span for an output that stays in the covenant', () => {
    const st = encodeState([{ name: 'n', type: 'int' }, { name: 'k', type: 'byte[2]' }], { n: '2', k: 'beef' });
    expect(hex(st)).toBe('08020000000000000002beef');
    expect(redeemWithState('aa080100000000000000bb', { offset: 1, len: 9 }, st)).toBe('aa08020000000000000002beefbb');
  });
  it('never puts the word template on screen', () => {
    expect(fieldLabel('init_receipt_template')).toBe('Receipt script');
    expect(humanize('template_hash')).toBe('script hash');
    expect(plainText('The template and its TEMPLATES')).toBe('The script and its Scripts');
  });
});
