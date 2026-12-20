import { describe, it, expect } from 'vitest';
import { pickerRows, pickerId, walletRows } from '../projectRows.js';

const A = 'a'.repeat(64); const B = 'b'.repeat(64); const C = 'c'.repeat(64);
describe('studio picker rows', () => {
  it('lists covenants, drafts and saved workspaces once each, newest first', () => {
    const rows = pickerRows(
      [{ covenant_id: A, contract: 'Raffle', sompi: '150000000', saved_at: 10 }],
      [{ id: B, contract: 'Pot', saved_at: 30 }, { id: A, contract: 'dup', saved_at: 99 }],
      [{ covenant: C, name: 'Site', updated: 0.02, rev: 4 }],
    );
    expect(rows.map((r) => r.id)).toEqual([B, C, A]);
    expect(rows.find((r) => r.id === A).detail).toBe('1.5 KAS');
    expect(rows.find((r) => r.id === B).kind).toBe('Draft');
  });
  it('drops anything that is not a 64 hex id', () => {
    expect(pickerRows([{ covenant_id: 'xyz' }], [{ id: '12' }], [{}])).toEqual([]);
  });
});

describe('studio picker precision and identity', () => {
  it('only accepts complete identifiers, normalizing a hex prefix and case', () => {
    expect(pickerId(' 0x' + A.toUpperCase())).toBe(A);
    expect(pickerId(A + 'f')).toBe('');
    expect(pickerId('prefix' + A)).toBe('');
  });
  it('does not round sompi into a different balance', () => {
    const rows = pickerRows([{ covenant_id: A, sompi: '1' }, { covenant_id: B, sompi: '9007199254740993' }]);
    expect(rows.map(r => r.detail)).toEqual(['0.00000001 KAS', '90,071,992.54740993 KAS']);
  });
  it('keeps owner and activity time from the correct wallet', () => {
    const projects = ['mine', 'other'].map((owner_address, i) => ({ owner_address, updated_at: 4, record: { name: 'Site', roots: [{ covenant_id: [A, B][i] }] } }));
    expect(pickerRows([], [], walletRows(projects, 'mine'))).toMatchObject([{ id: A, kind: 'On Covex', at: 4000, name: 'Site' }]);
    expect(walletRows(projects, '')).toEqual([]);
  });
});
