import { describe, expect, it } from 'vitest';
import { PACK_SOURCE, packReading, packSpendBody, packWrongTag } from './packCheck.js';

const compiled = {
  success: true,
  script_hex: 'ab'.repeat(24),
  exec_verified: false,
  abi: { contracts: { Pack: { entries: { spend: { dispatch_tag: '18fef14c' } } } } },
};

describe('pack check', () => {
  it('posts the compiler tag and refuses a different tag', () => {
    const id = 'c529b877249a830b9c93b1ba0104e994e39c65302085dd2ae85b127b3026f8f8';
    const match = packSpendBody(compiled, id);
    const wrong = packSpendBody(compiled, id, packWrongTag());
    expect(PACK_SOURCE).toContain('OpNum2Bin(5, 2).length == 2');
    expect(match.entry).toBe('spend');
    expect(match.witness_hex).toBe('0418fef14c');
    expect(wrong.witness_hex).toBe('0400000000');
    expect(match.covenant_id).toBe(id);
    expect(match).not.toHaveProperty('outputs');
    expect(match).not.toHaveProperty('extra_inputs');
    expect(match).not.toHaveProperty('node_url');
    expect(packSpendBody(compiled, '07'.repeat(32))).not.toHaveProperty('covenant_id');
    expect(packSpendBody({ abi: {} }, id)).toBeNull();
    const reading = packReading(
      compiled,
      {
        engineAccepted: true,
        submitted: false,
        broadcast: false,
        exec_verified: false,
        simulationCovenantId: false,
        covenantId: id,
        reason: 'accepted',
      },
      {
        engineAccepted: false,
        submitted: false,
        broadcast: false,
        exec_verified: false,
        simulationCovenantId: false,
        covenantId: id,
        reason: 'EarlyReturn',
      },
      id,
    );
    expect(reading.packBytes).toBe(24);
    expect(reading.packAccepted).toBe(true);
    expect(reading.packWrongAccepted).toBe(false);
    expect(reading.packWrongVerify).toBe(true);
    expect(reading.packWitness).toBe('0418fef14c');
    expect(reading.packCovenantId).toBe(id);
    expect(reading.packSimulationCovenantId).toBe(false);
    expect(reading.secondInputAdded).toBe(false);
    expect(reading.extraInputs).toBe(false);
    expect(reading.execVerified).toBe(false);
    expect(reading.submitted).toBe(false);
    expect(reading.broadcast).toBe(false);
    expect(reading.fundable).toBe(false);
    expect(reading.reason).toContain('number 5 packs into 2 bytes');
    expect(reading.reason).toContain('EarlyReturn');
    expect(reading.reason).toContain('Verification stays unchecked');
    expect(JSON.stringify(match)).not.toContain('covenant-submit');
  });
});
