import { describe, expect, it } from 'vitest';
import { fulfillSdkRequest, SDK_MAX_BYTES, validateSdkMessage } from '../covexSdk.js';

function locks(count) {
  return Array.from({ length: count }, (_, i) => ({
    id: `lock-${i + 1}`,
    name: `Lock ${i + 1}`,
    address: `kaspa:lock${i + 1}`,
    scriptHash: `ab${i + 1}`,
  }));
}

describe('SDK message validation', () => {
  it('rejects an unknown type', () => {
    const result = validateSdkMessage({ type: 'COVEX_STEAL', id: 'r1' }, { direction: 'from-iframe' });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('Unknown message type.');
  });

  it('rejects an oversized payload', () => {
    const result = validateSdkMessage({
      type: 'covex:log',
      level: 'log',
      message: 'x',
      pad: 'n'.repeat(SDK_MAX_BYTES + 50),
    }, { direction: 'from-iframe' });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('The message is too large.');
  });

  it('accepts a well-formed request', () => {
    const result = validateSdkMessage({
      type: 'covex:request',
      id: 'r9',
      items: [{ lockId: 'lock-1', entry: 'claim', args: { amount: '1' } }],
    }, { direction: 'from-iframe' });
    expect(result.ok).toBe(true);
    expect(result.msg.items).toEqual([{ lockId: 'lock-1', entry: 'claim', args: { amount: '1' } }]);
  });
});

describe('SDK host', () => {
  it('returns all locks with no cap (20 locks)', async () => {
    const twenty = locks(20);
    const result = await fulfillSdkRequest({ type: 'covex:locks', id: 'r1' }, { locks: () => twenty });
    expect(result.ok).toBe(true);
    expect(result.data).toHaveLength(20);
    expect(result.data[19].id).toBe('lock-20');
  });

  it('hands a combined request to the parent and never signs', async () => {
    const received = [];
    const items = [
      { lockId: 'lock-1', entry: 'claim', args: { a: '1' } },
      { lockId: 'lock-2', entry: 'refund', args: {} },
    ];
    const result = await fulfillSdkRequest(
      { type: 'covex:request', id: 'r2', items, combined: true },
      { onWalletRequest: (request) => { received.push(request); } },
    );
    expect(result.ok).toBe(true);
    expect(result.data).toEqual({ accepted: true, signed: false, sent: false, count: 2 });
    expect(received).toHaveLength(1);
    expect(received[0]).toEqual(items);
  });

  it('returns entries and reads for a lock id', async () => {
    const entries = await fulfillSdkRequest(
      { type: 'covex:entries', id: 'r3', lockId: 'lock-1' },
      { entriesFor: (id) => id === 'lock-1' ? [{ name: 'claim', args: [{ name: 'amount', type: 'int' }], opcodes: ['OpTrue'] }] : [] },
    );
    expect(entries.data[0].name).toBe('claim');
    expect(entries.data[0].opcodes).toEqual(['OpTrue']);
    const read = await fulfillSdkRequest(
      { type: 'covex:read', id: 'r4', lockId: 'lock-1' },
      { readLock: async (id) => ({ id, value: '3.5' }) },
    );
    expect(read.data).toEqual({ id: 'lock-1', value: '3.5' });
  });
});
