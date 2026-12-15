import { describe, expect, it } from 'vitest';
import { NOT_SOURCE, notReading, notSpendBody, notWrongTag } from './notCheck.js';

const compiled = {
  success: true,
  script_hex: 'ab'.repeat(18),
  exec_verified: false,
  abi: { contracts: { NotBool: { entries: { spend: { dispatch_tag: '18fef14c' } } } } },
};

describe('not check', () => {
  it('posts the compiler tag and refuses a different tag', () => {
    const id = 'c529b877249a830b9c93b1ba0104e994e39c65302085dd2ae85b127b3026f8f8';
    const match = notSpendBody(compiled, id);
    const wrong = notSpendBody(compiled, id, notWrongTag());
    expect(NOT_SOURCE).toContain('require(!(1 == 0))');
    expect(match.entry).toBe('spend');
    expect(match.witness_hex).toBe('0418fef14c');
    expect(wrong.witness_hex).toBe('0400000000');
    expect(match.covenant_id).toBe(id);
    expect(match).not.toHaveProperty('outputs');
    expect(match).not.toHaveProperty('extra_inputs');
    expect(match).not.toHaveProperty('node_url');
    expect(notSpendBody(compiled, '07'.repeat(32))).not.toHaveProperty('covenant_id');
    expect(notSpendBody({ abi: {} }, id)).toBeNull();
    const reading = notReading(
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
    expect(reading.notBytes).toBe(18);
    expect(reading.notAccepted).toBe(true);
    expect(reading.notWrongAccepted).toBe(false);
    expect(reading.notWrongVerify).toBe(true);
    expect(reading.notWitness).toBe('0418fef14c');
    expect(reading.notCovenantId).toBe(id);
    expect(reading.notSimulationCovenantId).toBe(false);
    expect(reading.secondInputAdded).toBe(false);
    expect(reading.extraInputs).toBe(false);
    expect(reading.execVerified).toBe(false);
    expect(reading.submitted).toBe(false);
    expect(reading.broadcast).toBe(false);
    expect(reading.fundable).toBe(false);
    expect(reading.reason).toContain('1 is not 0');
    expect(reading.reason).toContain('EarlyReturn');
    expect(reading.reason).toContain('Verification stays unchecked');
    expect(JSON.stringify(match)).not.toContain('covenant-submit');
  });
});
