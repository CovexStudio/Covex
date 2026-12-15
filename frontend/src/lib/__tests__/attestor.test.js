import { describe, expect, it } from 'vitest';
import {
  loadAttestorBooking,
  parseHashlocks,
  parseRequestId,
  refundBlocksSuggested,
} from '../attestor.js';

const HASH_A = '31e1c2404b20ea5648e3a0a61ce83805ba50bd11f3096a6454d03b09ae37cc49';
const HASH_B = '2aa456f617d9e3aa247cd1feda6024bc64d703c9ac242b1a844de5f4f16ecfc9';
const RID = 'eedff348a37633998bbfa48cf31d98da07e603b6c9e2dc942f508efbed23173c';

describe('attestor booking loader', () => {
  it('parses a paid two-hash booking', () => {
    expect(parseRequestId(`  ${RID.toUpperCase()}  `)).toBe(RID);
    const parsed = parseHashlocks({
      ok: true,
      request_id: RID,
      hashlocks: [HASH_A, HASH_B],
      outcomes: ['Yes (KAS >= 0.08 USD)', 'No (KAS < 0.08 USD)'],
      scheme: 'blake2b256(secret)',
    });
    expect(parsed.hashA).toBe(HASH_A);
    expect(parsed.hashB).toBe(HASH_B);
    expect(parsed.outcomes[0]).toMatch(/Yes/);
  });

  it('refuses a missing, unpaid, or identical-hash booking', () => {
    expect(() => parseRequestId('short')).toThrow(/64-character/);
    expect(() => parseHashlocks({ ok: false, error: 'not found' })).toThrow(/not found/);
    expect(() => parseHashlocks({ ok: true, hashlocks: [HASH_A, HASH_A] })).toThrow(/same/);
  });

  it('keeps a silent-resolver refund at least one day of blocks', () => {
    expect(refundBlocksSuggested({ deadlineDaa: 100, tipDaa: 90 })).toBe(864000);
    expect(refundBlocksSuggested({ deadlineDaa: 2_000_000, tipDaa: 1_000_000 })).toBe(1_000_000);
  });

  it('loads hashes and refuses an unpaid status', async () => {
    const fetchImpl = async (url) => {
      const href = String(url);
      if (href.includes('/hashlocks')) {
        return { json: async () => ({ ok: true, request_id: RID, hashlocks: [HASH_A, HASH_B], outcomes: ['Yes', 'No'] }) };
      }
      return { json: async () => ({ ok: true, paid: false, request: { question: 'Q' }, deadline_daa: 9, tip_daa: 1 }) };
    };
    await expect(loadAttestorBooking(RID, fetchImpl)).rejects.toThrow(/Pay the attestor booking/);
  });
});
