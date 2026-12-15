import { describe, it, expect } from 'vitest';
import { pickerRows } from '../IdePicker.jsx';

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
