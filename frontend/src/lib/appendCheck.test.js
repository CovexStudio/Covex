import { describe, expect, it } from 'vitest';
import { APPEND_SOURCE, appendReading, appendSpendBody, appendWrongTag } from './appendCheck.js';

const compiled = {
  success: true,
  script_hex: 'ab'.repeat(36),
  exec_verified: false,
  abi: { contracts: { AppendOne: { entries: { spend: { dispatch_tag: '18fef14c' } } } } },
};

describe('append check', () => {
  it('posts the compiler tag and refuses a different tag', () => {
    const id = 'c529b877249a830b9c93b1ba0104e994e39c65302085dd2ae85b127b3026f8f8';
    const match = appendSpendBody(compiled, id);
    const wrong = appendSpendBody(compiled, id, appendWrongTag());
    expect(APPEND_SOURCE).toContain('x.append(7)');
    expect(match.entry).toBe('spend');
    expect(match.witness_hex).toBe('0418fef14c');
    expect(wrong.witness_hex).toBe('0400000000');
    expect(match.covenant_id).toBe(id);
    expect(match).not.toHaveProperty('outputs');
    expect(match).not.toHaveProperty('extra_inputs');
    expect(match).not.toHaveProperty('node_url');
    expect(appendSpendBody(compiled, '07'.repeat(32))).not.toHaveProperty('covenant_id');
    expect(appendSpendBody({ abi: {} }, id)).toBeNull();
    const reading = appendReading(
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
    expect(reading.appendBytes).toBe(36);
    expect(reading.appendAccepted).toBe(true);
    expect(reading.appendWrongAccepted).toBe(false);
    expect(reading.appendWrongVerify).toBe(true);
    expect(reading.appendWitness).toBe('0418fef14c');
    expect(reading.appendCovenantId).toBe(id);
    expect(reading.appendSimulationCovenantId).toBe(false);
    expect(reading.secondInputAdded).toBe(false);
    expect(reading.extraInputs).toBe(false);
    expect(reading.execVerified).toBe(false);
    expect(reading.submitted).toBe(false);
    expect(reading.broadcast).toBe(false);
    expect(reading.fundable).toBe(false);
    expect(reading.reason).toContain('compiler tag was accepted');
    expect(reading.reason).toContain('EarlyReturn');
    expect(reading.reason).toContain('Verification stays unchecked');
    expect(JSON.stringify(match)).not.toContain('covenant-submit');
  });

  it('does not treat a compile that claims execution as a redeem', () => {
    const reading = appendReading({ success: true, script_hex: 'ab'.repeat(36), exec_verified: true }, null, null, '');
    expect(reading.appendBytes).toBe(0);
    expect(reading.appendAccepted).toBe(false);
    expect(reading.execVerified).toBe(false);
    expect(reading.reason).toContain('was not checked');
  });
});
