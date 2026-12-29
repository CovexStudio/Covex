import { describe, it, expect } from 'vitest';
import { chessDepositLabel } from '../gameAmounts.js';

describe('Chess deposit amounts shown alongside a board', () => {
  it('distinguishes a single opening deposit from the combined amount', () => {
    expect(chessDepositLabel('500000001', true)).toBe('Opening deposit 5.00000001 KAS');
    expect(chessDepositLabel(500000001, false)).toBe('Combined deposits 10.00000002 KAS');
    expect(chessDepositLabel('9007199254740993', false)).toBe('Combined deposits 180,143,985.09481986 KAS');
  });
  it('never promotes an unknown or rounded deposit to a known balance', () => {
    for (const value of [false, null, '', -1, 0, '0', 0.1, '1.2', 9007199254740992, '0xff', '12e2']) {
      expect(chessDepositLabel(value, false)).toBe('Deposit unavailable');
    }
    expect(chessDepositLabel('9223372036854775808', false)).toBe('Deposit unavailable');
  });
});
