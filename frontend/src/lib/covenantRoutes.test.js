import { describe, expect, it } from 'vitest';
import { LINEAGE_SOURCE, PLAIN_SOURCE } from './covenantCatalog.js';
import { familyRoutes, routesForSource } from './covenantRoutes.js';

describe('covenant family routes', () => {
  it('reads the amount-state entry and marks it as state', () => {
    const routed = routesForSource(LINEAGE_SOURCE);
    expect(routed.state).toBe(true);
    expect(routed.contracts[0].name).toBe('CovenantId');
    expect(routed.contracts[0].constructor.map((row) => row.name)).toEqual(['maxIns', 'maxOuts', 'initAmount']);
    expect(routed.entries[0].name).toBe('main');
    expect(routed.entries[0].params[0].name).toBe('outputAmounts');
  });

  it('reads a spending script without calling it state', () => {
    const routed = routesForSource(PLAIN_SOURCE);
    expect(routed.state).toBe(false);
    expect(routed.entries[0].name).toBe('spend');
    const family = familyRoutes([
      { title: 'Amount state', source: LINEAGE_SOURCE },
      { title: 'One signature', source: PLAIN_SOURCE },
    ]);
    expect(family).toHaveLength(2);
    expect(family[1].entries[0].params[0].name).toBe('s');
  });
});
