import { describe, expect, it } from 'vitest';
import puckConfig from './puckConfig.jsx';
import { buildStudioRecipe, STUDIO_RECIPES, suggestedRecipeId } from './studioRecipes.js';
import { handBuiltPage } from './studioHandPage.js';

const verifiedTime = { kind: 'timelock', confidence: 'verified', params: { lockDaa: 1000 } };
const actions = { hasScript: true, tools: [{ id: 'claim', action: 'spend', label: 'Claim' }] };

describe('Studio finished layouts', () => {
  // Studio has no recipes. Each old recipe assertion is now the empty-canvas rule:
  // no id, kind, or sentence builds a page; a page is built one tool at a time.
  const OLD_IDS = ['key', 'secret', 'vault', 'deadman', 'gift', 'sealed', 'shared', 'keys', 'cooling', 'decay', 'refresh', 'paylist', 'paths', 'explain', 'site', 'lucky', 'draw', 'desk', 'chess', 'grid', 'names'];

  it('offers no finished page for any lock', () => {
    expect(STUDIO_RECIPES).toEqual([]);
    for (const id of OLD_IDS) expect(() => buildStudioRecipe({ id, name: id }), id).toThrow(/no recipes/i);
  });

  it('builds nothing from a name and one sentence', () => {
    expect(() => buildStudioRecipe({ id: 'vault', name: 'Vault', sentence: 'Wait for the deadline.', profile: verifiedTime, actions })).toThrow(/no recipes/i);
  });

  it('adds no time bar or lock actions by itself', () => {
    expect(() => buildStudioRecipe({ id: 'key', name: 'Key', profile: verifiedTime, actions })).toThrow(/no recipes/i);
  });

  it('suggests no layout from the covenant', () => {
    for (const redeemKind of ['deadman', 'timelock', 'htlc', 'singlesig', 'raffle_ten', 'chess_clock', 'tictactoe_grid', 'binary_oracle_select']) {
      expect(suggestedRecipeId({ redeemKind }), redeemKind).toBe('');
    }
    expect(suggestedRecipeId({ text: 'a vault with a deadline' })).toBe('');
  });

  it('gives no kind a stamped spend board', () => {
    expect(() => buildStudioRecipe({ id: 'paths', name: 'Paths', actions })).toThrow(/no recipes/i);
  });

  it('hosts no desk layout', () => {
    expect(() => buildStudioRecipe({ id: 'desk', name: 'Desk' })).toThrow(/no recipes/i);
  });

  it('builds no ticket hall', () => {
    expect(() => buildStudioRecipe({ id: 'draw', name: 'Draw' })).toThrow(/no recipes/i);
    expect(Object.keys(puckConfig.components)).toContain('TicketBoard');
  });

  it('keeps a hand-written code page free of markup from the title', () => {
    const html = handBuiltPage({ name: '<script>alert(1)</script>', sentence: 'Stay & read' });
    expect(html).not.toContain('<script>alert');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('Stay &amp; read');
    expect(html).toContain("action:'interact'");
    expect(html).not.toMatch(/kaspa:[a-z0-9]+/);
  });
});
