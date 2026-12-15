import { describe, expect, it } from 'vitest';
import { PRESS_LINES, positionPressLines } from './ownerActions.js';

describe('who presses which button', () => {
  it('names the logics and the three buttons that move KAS', () => {
    const blob = PRESS_LINES.join('\n');
    expect(blob).toContain('Shared pool');
    expect(blob).toContain('Return pool');
    expect(blob).toContain('Extra-amount split');
    expect(blob).toContain('Match');
    expect(blob).toContain('Balanced');
    expect(blob).toContain('Pay out with the published secret');
    expect(blob).toContain('Return position');
    expect(blob).toContain('Send the missing coins');
    expect(blob).toContain('does not come back');
    expect(blob).toContain('eight positions');
    expect(blob).not.toContain('High Table');
    expect(blob).not.toMatch(/\u2014|\u2013/);
  });

  it('tells the connected owner the amount and the refund button', () => {
    const lines = positionPressLines({
      viewer: 'kaspa:qqowner',
      refund: true,
      outcomes: ['Yes', 'No'],
      locked: new Set(['100000000']),
      positions: [
        { owner: 'kaspa:qqowner', side: 0, stake: '1', extra: '0.5', amount: '100000000' },
      ],
      outputs: [
        [{ role: 'owner', position: 0, amount: 140000000n }],
        [{ role: 'owner', position: 0, amount: 50000000n }],
      ],
    });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('Your wallet is this owner.');
    expect(lines[0]).toContain('receives 1.4 KAS');
    expect(lines[0]).toContain('The coin is locked.');
    expect(lines[0]).toContain('Return position 1');
    expect(lines[0]).toContain('extra of 0.5 KAS comes back');
    expect(lines[0]).toContain('amount is not paid back');
  });
});
