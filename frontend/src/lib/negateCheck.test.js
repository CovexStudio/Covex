import { describe, expect, it } from 'vitest';
import { NEGATE_SOURCE, negateReading, negateSpendBody, negateWrongTag } from './negateCheck.js';

const compiled = {
  success: true,
  script_hex: 'ab'.repeat(19),
  exec_verified: false,
  abi: { contracts: { Neg: { entries: { spend: { dispatch_tag: '18fef14c' } } } } },
};

describe('negate check', () => {
  it('posts the compiler tag and refuses a different tag', () => {
    const id = 'c529b877249a830b9c93b1ba0104e994e39c65302085dd2ae85b127b3026f8f8';
    const match = negateSpendBody(compiled, id);
    const wrong = negateSpendBody(compiled, id, negateWrongTag());
    expect(NEGATE_SOURCE).toContain('require(-1 == -1)');
    expect(match.entry).toBe('spend');
    expect(match.witness_hex).toBe('0418fef14c');
    expect(wrong.witness_hex).toBe('0400000000');
    expect(match.covenant_id).toBe(id);
    expect(match).not.toHaveProperty('outputs');
    expect(match).not.toHaveProperty('extra_inputs');
    expect(match).not.toHaveProperty('node_url');
    expect(negateSpendBody(compiled, '07'.repeat(32))).not.toHaveProperty('covenant_id');
    expect(negateSpendBody({ abi: {} }, id)).toBeNull();
    const reading = negateReading(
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
    expect(reading.negateBytes).toBe(19);
    expect(reading.negateAccepted).toBe(true);
    expect(reading.negateWrongAccepted).toBe(false);
    expect(reading.negateWrongVerify).toBe(true);
    expect(reading.negateWitness).toBe('0418fef14c');
    expect(reading.negateCovenantId).toBe(id);
    expect(reading.negateSimulationCovenantId).toBe(false);
    expect(reading.secondInputAdded).toBe(false);
    expect(reading.extraInputs).toBe(false);
    expect(reading.execVerified).toBe(false);
    expect(reading.submitted).toBe(false);
    expect(reading.broadcast).toBe(false);
    expect(reading.fundable).toBe(false);
    expect(reading.reason).toContain('Negative 1 equals negative 1');
    expect(reading.reason).toContain('EarlyReturn');
    expect(reading.reason).toContain('Verification stays unchecked');
    expect(JSON.stringify(match)).not.toContain('covenant-submit');
  });
});
