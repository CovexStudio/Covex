import { describe, expect, it } from 'vitest';
import { extractSpec, summarize } from '../extract.js';

const SRC = `pragma silverscript ^0.1.0;
// Tiny pot. One coin is one pot.
// phase: 0 open, 1 done
contract Pot(int init_phase, int init_fee_bps, byte[32] init_owner_pk) {
    int phase = init_phase;
    int fee_bps = init_fee_bps;
    byte[32] owner_pk = init_owner_pk;
    int constant WAIT = 6000;
    function listed() : (int) {
        require(fee_bps >= 100 && fee_bps <= 200);
        return (1);
    }
    entry close() {
        require(phase == 0);
        require(this.ageDaa >= WAIT);
        require(OpAuthOutputCount(this.activeInputIndex) == 0);
    }
    // Only the owner takes the fee.
    entry owner_claim(sig owner_sig) {
        require(phase == 1);
        require(checkSig(owner_sig, pubkey(owner_pk)));
        require(tx.outputs[1].scriptPubKey == byte[](new ScriptPubKeyP2PK(pubkey(owner_pk))));
    }
}`;

describe('covenant spec extractor', () => {
  const s = extractSpec(SRC);
  it('reads the contract, phases, constants and bounds', () => {
    expect(s.contract).toBe('Pot');
    expect(s.phases).toEqual({ 0: 'open', 1: 'done' });
    expect(s.constants[0]).toMatchObject({ name: 'WAIT', value: '6000' });
    expect(s.bounds[0]).toMatchObject({ field: 'fee_bps', min: '100', max: '200' });
  });
  it('tells keyless from keyed paths and finds time locks and payouts', () => {
    const close = s.entries.find((e) => e.name === 'close');
    const claim = s.entries.find((e) => e.name === 'owner_claim');
    expect(close.keyless).toBe(true);
    expect(close.ends).toBe(true);
    expect(close.when.join(' ')).toMatch(/waited WAIT/);
    expect(claim.keyless).toBe(false);
    expect(claim.signer_keys).toEqual(['owner_pk']);
    expect(claim.effect.join(' ')).toMatch(/pays the owner key/);
    expect(claim.notes).toEqual(['Only the owner takes the fee.']);
  });
  it('writes a plain summary with the fee rule and no dashes', () => {
    const text = summarize(s).join(' ');
    expect(text).toMatch(/1% to 2%/);
    expect(text).toMatch(/only the owner key can take it out/);
    expect(text).not.toMatch(/[\u2013\u2014]/);
  });
});
