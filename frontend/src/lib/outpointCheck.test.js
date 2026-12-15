import { describe, expect, it } from 'vitest';
import { OUTPOINT_SOURCE, outpointReading, outpointSpendBody, outpointWrongTag } from './outpointCheck.js';

const compiled = {
  success: true,
  script_hex: 'ab'.repeat(22),
  exec_verified: false,
  abi: { contracts: { Outpoint: { entries: { spend: { dispatch_tag: '18fef14c' } } } } },
};

describe('outpoint check', () => {
  it('posts the compiler tag and refuses a different tag', () => {
    const id = 'c529b877249a830b9c93b1ba0104e994e39c65302085dd2ae85b127b3026f8f8';
    const match = outpointSpendBody(compiled, id);
    const wrong = outpointSpendBody(compiled, id, outpointWrongTag());
    expect(OUTPOINT_SOURCE).toContain('OpOutpointTxId(0).length == 32');
    expect(match.entry).toBe('spend');
    expect(match.witness_hex).toBe('0418fef14c');
    expect(wrong.witness_hex).toBe('0400000000');
    expect(match.covenant_id).toBe(id);
    expect(match).not.toHaveProperty('outputs');
    expect(match).not.toHaveProperty('extra_inputs');
    expect(match).not.toHaveProperty('node_url');
    expect(outpointSpendBody(compiled, '07'.repeat(32))).not.toHaveProperty('covenant_id');
    expect(outpointSpendBody({ abi: {} }, id)).toBeNull();
    const reading = outpointReading(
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
    expect(reading.outpointBytes).toBe(22);
    expect(reading.outpointAccepted).toBe(true);
    expect(reading.outpointWrongAccepted).toBe(false);
    expect(reading.outpointWrongVerify).toBe(true);
    expect(reading.outpointWitness).toBe('0418fef14c');
    expect(reading.outpointCovenantId).toBe(id);
    expect(reading.outpointSimulationCovenantId).toBe(false);
    expect(reading.secondInputAdded).toBe(false);
    expect(reading.extraInputs).toBe(false);
    expect(reading.execVerified).toBe(false);
    expect(reading.submitted).toBe(false);
    expect(reading.broadcast).toBe(false);
    expect(reading.fundable).toBe(false);
    expect(reading.reason).toContain('first input outpoint id is 32 bytes');
    expect(reading.reason).toContain('EarlyReturn');
    expect(reading.reason).toContain('Verification stays unchecked');
    expect(JSON.stringify(match)).not.toContain('covenant-submit');
  });
});
