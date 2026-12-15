import { describe, expect, it } from 'vitest';
import { gateCompileBody, pairCompileBody, poolRouteReading } from './poolRouteCheck.js';

describe('pair and gate check', () => {
  it('keeps routing closed and does not broadcast', () => {
    const pair = pairCompileBody();
    const gate = gateCompileBody();
    expect(pair.constructor_args).toHaveLength(2);
    expect(gate.constructor_args[0].value).toBe(1);
    expect(pair).not.toHaveProperty('node_url');
    expect(gate).not.toHaveProperty('node_url');
    const reading = poolRouteReading(
      { success: true, script_hex: 'aa'.repeat(107) },
      { success: true, script_hex: 'bb'.repeat(43) },
    );
    expect(reading.pairBytes).toBe(107);
    expect(reading.gateBytes).toBe(43);
    expect(reading.routesLeague).toBe(false);
    expect(reading.routesPool).toBe(false);
    expect(reading.identifiesContract).toBe(false);
    expect(reading.broadcast).toBe(false);
    expect(reading.submitted).toBe(false);
    expect(reading.reason).toContain('do not route a pool');
    expect(reading.reason).toContain('does not route a league');
    expect(reading.reason).toContain('does not identify which contract');
    expect(reading.reason).toContain('Input count compiled to 43 bytes.');
    expect(reading.reason).not.toMatch(/\bgate\b/i);
    expect(JSON.stringify(reading)).not.toContain('covenant-submit');
  });
});
