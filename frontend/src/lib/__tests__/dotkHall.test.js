import { describe, expect, it } from 'vitest';
import { restFromTx, hallQuote } from '../dotkHall.js';
import { NAMES_HALL_CREATOR_ADDRESS, REGISTRATION_BUFFER, VENUE_SOMPI } from '../dotkVenue.js';

describe('names hall tx adapter', () => {
  it('broadcasts REST outputs as amount plus versioned scriptPublicKey', () => {
    const body = restFromTx({
      version: 1,
      inputs: [{
        previousOutpoint: { transactionId: 'ab'.repeat(32), index: 1 },
        signatureScript: '41' + '11'.repeat(64) + '01',
        sequence: 0n,
        computeBudget: 20,
      }],
      outputs: [{
        value: 100_000_000n,
        scriptVersion: 0,
        scriptPublicKey: '20' + '22'.repeat(32) + 'ac',
      }],
      lockTime: 0n,
      subnetworkId: '00'.repeat(20),
      gas: 0n,
      payload: '',
    });
    expect(body.allowOrphan).toBe(false);
    expect(body.transaction.outputs[0].amount).toBe('100000000');
    expect(body.transaction.outputs[0].value).toBeUndefined();
    expect(body.transaction.outputs[0].scriptPublicKey).toEqual({
      version: 0,
      scriptPublicKey: '20' + '22'.repeat(32) + 'ac',
    });
    expect(body.transaction.inputs[0].computeBudget).toBe(20);
    expect(body.transaction.inputs[0].previousOutpoint.index).toBe(1);
  });

  it('adds the creator output on top of the posted registry tier', () => {
    const quoted = hallQuote({
      fee: 4_000_000_000n,
      bond: 200_000_000n,
      deposit: 200_000_000n,
      lockedValue: 400_000_000n,
      totalToFund: 4_400_000_000n,
    });
    expect(quoted.registryFeeSompi).toBe(4_000_000_000n);
    expect(quoted.creatorSompi).toBe(VENUE_SOMPI);
    expect(quoted.creatorAddress).toBe(NAMES_HALL_CREATOR_ADDRESS);
    expect(quoted.walletSompi).toBe(4_400_000_000n + REGISTRATION_BUFFER);
    expect(quoted.lines.some((line) => line.includes('destfund'))).toBe(true);
    expect(quoted.lines.some((line) => line.includes(NAMES_HALL_CREATOR_ADDRESS))).toBe(true);
  });
});
