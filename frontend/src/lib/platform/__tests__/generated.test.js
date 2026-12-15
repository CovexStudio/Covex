import { describe, it, expect } from 'vitest';
import { coinsOf, callRecord, hintOutputs, scriptHash } from '../generated.js';

const comp = { code_prefix_hex: '51', code_suffix_hex: '75', state_len: 2, state_offset: 1, script_hex: '51aaaa75', address: 'kaspa:pq' };
const project = { id: 'p', record: { contracts: [{ name: 'Box', source: 'src', ctor_args: [] }], roots: [{ contract: 'Box', txid: 't0', index: 0, covenant_id: 'c0' }, { contract: 'Box', txid: 't1', index: 0, covenant_id: 'c1' }] }, compiled: { Box: comp } };

describe('generated page helpers', () => {
  it('lists tracked unspent coins and untracked roots', () => {
    const coins = coinsOf(project, 'Box', [{ contract: 'Box', covenant_id: 'c0', txid: 't9', index: 1, value: '5', state_hex: 'bbbb', unspent: true, address: 'kaspa:pz' }, { contract: 'Box', covenant_id: 'c2', unspent: false }]);
    expect(coins.map((c) => c.covenant_id)).toEqual(['c0', 'c1']);
    expect(coins[0].redeem).toBe('51bbbb75');
    expect(coins[1].redeem).toBe('51aaaa75');
  });
  it('builds the call record from the contract and the coin', () => {
    const rec = callRecord(project.record.contracts[0], comp, { redeem: '51bbbb75', address: 'kaspa:pz' });
    expect(rec.source_compile.state_span).toEqual({ offset: 1, len: 2 });
    expect(rec.script_hash).toBe(scriptHash('51bbbb75'));
    expect(rec.covenant_id).toBe('');
  });
  it('turns remembered scripts of kept outputs into hint outputs', () => {
    const h = scriptHash('51cccc75');
    const outs = hintOutputs(project, [{ index: 0, script_public_key: `aa20${h}87` }, { index: 1, script_public_key: '20ab' }, { index: 2, script_public_key: `aa20${'00'.repeat(32)}87` }], (x) => (x === h ? '51cccc75' : ''));
    expect(outs).toEqual([{ index: 0, contract: 'Box', state_hex: 'cccc' }]);
  });
});
