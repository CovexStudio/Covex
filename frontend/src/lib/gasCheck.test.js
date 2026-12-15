import { describe, expect, it } from 'vitest';
import { GAS_SOURCE, gasReading, gasSpendBody, gasWrongTag } from './gasCheck.js';

const compiled = {
  success: true,
  script_hex: 'ab'.repeat(17),
  exec_verified: false,
  abi: { contracts: { TxGas: { entries: { spend: { dispatch_tag: '18fef14c' } } } } },
};

describe('gas check', () => {
  it('posts the compiler tag and refuses a different tag', () => {
    const id = 'c529b877249a830b9c93b1ba0104e994e39c65302085dd2ae85b127b3026f8f8';
    const match = gasSpendBody(compiled, id);
    const wrong = gasSpendBody(compiled, id, gasWrongTag());
    expect(GAS_SOURCE).toContain('OpTxGas() >= 0');
    expect(match.entry).toBe('spend');
    expect(match.witness_hex).toBe('0418fef14c');
    expect(wrong.witness_hex).toBe('0400000000');
    expect(match.covenant_id).toBe(id);
    expect(match).not.toHaveProperty('outputs');
    expect(match).not.toHaveProperty('extra_inputs');
    expect(match).not.toHaveProperty('node_url');
    expect(gasSpendBody(compiled, '07'.repeat(32))).not.toHaveProperty('covenant_id');
    expect(gasSpendBody({ abi: {} }, id)).toBeNull();
    const reading = gasReading(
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
    expect(reading.gasBytes).toBe(17);
    expect(reading.gasAccepted).toBe(true);
    expect(reading.gasWrongAccepted).toBe(false);
    expect(reading.gasWrongVerify).toBe(true);
    expect(reading.gasWitness).toBe('0418fef14c');
    expect(reading.gasCovenantId).toBe(id);
    expect(reading.gasSimulationCovenantId).toBe(false);
    expect(reading.secondInputAdded).toBe(false);
    expect(reading.extraInputs).toBe(false);
    expect(reading.execVerified).toBe(false);
    expect(reading.submitted).toBe(false);
    expect(reading.broadcast).toBe(false);
    expect(reading.fundable).toBe(false);
    expect(reading.reason).toContain('gas field is at least 0');
    expect(reading.reason).toContain('EarlyReturn');
    expect(reading.reason).toContain('Verification stays unchecked');
    expect(JSON.stringify(match)).not.toContain('covenant-submit');
  });
});
