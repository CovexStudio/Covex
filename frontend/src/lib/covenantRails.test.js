import { describe, expect, it } from 'vitest';
import { LINEAGE_SOURCE } from './covenantCatalog.js';
import { CHESS_RAIL, planCovenant } from './covenantRails.js';

describe('covenant rails', () => {
  it('keeps an empty source off Kaspa and describes the chess gap', () => {
    const plan = planCovenant('');
    expect(plan.posts).toBe(false);
    expect(plan.fundable).toBe(false);
    expect(plan.onKaspa).toBe(false);
    expect(plan.publishes).toBe(false);
    expect(plan.steps.find((step) => step.id === 'compile').state).toBe('blocked');
    expect(plan.steps.find((step) => step.id === 'post').state).toBe('blocked');
    expect(plan.steps.find((step) => step.id === 'post').detail).toContain('No node is connected');
    expect(plan.chess).toBe(CHESS_RAIL);
    expect(CHESS_RAIL.codeBytes).toBe(1024);
    expect(CHESS_RAIL.pushLimit).toBe(1_000_000);
    expect(CHESS_RAIL.onKaspa).toBe(false);
    expect(CHESS_RAIL.detail).toContain('not on Kaspa');
  });

  it('names the amount-state entry and does not give it a move witness', () => {
    const plan = planCovenant(LINEAGE_SOURCE);
    expect(plan.template).toBe(true);
    expect(plan.entries.map((entry) => entry.name)).toContain('main');
    expect(plan.entries.find((entry) => entry.name === 'main').witness).toContain('No tested witness');
    expect(plan.steps.find((step) => step.id === 'witness').state).toBe('blocked');
    expect(plan.steps.find((step) => step.id === 'studio').detail).toContain('rejects a page script');
  });
});
