import { describe, expect, it } from 'vitest';
import { LOCK_TIME_SOURCE, lockTimeReading, lockTimeSpendBody, lockTimeWrongTag } from './lockTimeCheck.js';

const compiled = {
  success: true,
  script_hex: 'ab'.repeat(17),
  exec_verified: false,
  abi: { contracts: { LockTime: { entries: { spend: { dispatch_tag: '18fef14c' } } } } },
};

describe('lock time check', () => {
  it('posts the compiler tag and refuses a different tag', () => {
    const id = 'c529b877249a830b9c93b1ba0104e994e39c65302085dd2ae85b127b3026f8f8';
    const match = lockTimeSpendBody(compiled, id);
    const wrong = lockTimeSpendBody(compiled, id, lockTimeWrongTag());
    expect(LOCK_TIME_SOURCE).toContain('OpTxLockTime() >= 0');
    expect(match.entry).toBe('spend');
    expect(match.witness_hex).toBe('0418fef14c');
    expect(wrong.witness_hex).toBe('0400000000');
    expect(match.covenant_id).toBe(id);
    expect(match.lock_time).toBe(0);
    expect(match).not.toHaveProperty('outputs');
    expect(match).not.toHaveProperty('extra_inputs');
    expect(match).not.toHaveProperty('node_url');
    expect(lockTimeSpendBody(compiled, '07'.repeat(32))).not.toHaveProperty('covenant_id');
    expect(lockTimeSpendBody({ abi: {} }, id)).toBeNull();
    const reading = lockTimeReading(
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
    expect(reading.lockTimeBytes).toBe(17);
    expect(reading.lockTimeAccepted).toBe(true);
    expect(reading.lockTimeWrongAccepted).toBe(false);
    expect(reading.lockTimeWrongVerify).toBe(true);
    expect(reading.lockTimeWitness).toBe('0418fef14c');
    expect(reading.lockTimeCovenantId).toBe(id);
    expect(reading.lockTimeSimulationCovenantId).toBe(false);
    expect(reading.secondInputAdded).toBe(false);
    expect(reading.extraInputs).toBe(false);
    expect(reading.execVerified).toBe(false);
    expect(reading.submitted).toBe(false);
    expect(reading.broadcast).toBe(false);
    expect(reading.fundable).toBe(false);
    expect(reading.reason).toContain('lock time is at least 0');
    expect(reading.reason).toContain('EarlyReturn');
    expect(reading.reason).toContain('Verification stays unchecked');
    expect(JSON.stringify(match)).not.toContain('covenant-submit');
  });
});
