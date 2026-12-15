import { describe, expect, it } from 'vitest';
import { PAYLOAD_SOURCE, payloadReading, payloadSpendBody, payloadWrongTag } from './payloadCheck.js';

const compiled = {
  success: true,
  script_hex: 'ab'.repeat(17),
  exec_verified: false,
  abi: { contracts: { PayloadLen: { entries: { spend: { dispatch_tag: '18fef14c' } } } } },
};

describe('payload length check', () => {
  it('posts the compiler tag and refuses a different tag', () => {
    const id = 'c529b877249a830b9c93b1ba0104e994e39c65302085dd2ae85b127b3026f8f8';
    const match = payloadSpendBody(compiled, id);
    const wrong = payloadSpendBody(compiled, id, payloadWrongTag());
    expect(PAYLOAD_SOURCE).toContain('OpTxPayloadLen() >= 0');
    expect(match.entry).toBe('spend');
    expect(match.witness_hex).toBe('0418fef14c');
    expect(wrong.witness_hex).toBe('0400000000');
    expect(match.covenant_id).toBe(id);
    expect(match).not.toHaveProperty('outputs');
    expect(match).not.toHaveProperty('extra_inputs');
    expect(match).not.toHaveProperty('node_url');
    expect(payloadSpendBody(compiled, '07'.repeat(32))).not.toHaveProperty('covenant_id');
    expect(payloadSpendBody({ abi: {} }, id)).toBeNull();
    const reading = payloadReading(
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
    expect(reading.payloadBytes).toBe(17);
    expect(reading.payloadAccepted).toBe(true);
    expect(reading.payloadWrongAccepted).toBe(false);
    expect(reading.payloadWrongVerify).toBe(true);
    expect(reading.payloadWitness).toBe('0418fef14c');
    expect(reading.payloadCovenantId).toBe(id);
    expect(reading.payloadSimulationCovenantId).toBe(false);
    expect(reading.secondInputAdded).toBe(false);
    expect(reading.extraInputs).toBe(false);
    expect(reading.execVerified).toBe(false);
    expect(reading.submitted).toBe(false);
    expect(reading.broadcast).toBe(false);
    expect(reading.fundable).toBe(false);
    expect(reading.reason).toContain('payload length is at least 0');
    expect(reading.reason).toContain('EarlyReturn');
    expect(reading.reason).toContain('Verification stays unchecked');
    expect(JSON.stringify(match)).not.toContain('covenant-submit');
  });
});
