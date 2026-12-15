import { describe, expect, it } from 'vitest';
import { ensureSpendControls } from '../studioBuildSync.js';

describe('ensureSpendControls', () => {
  it('puts OpcodeActionBar first when the redeem has spend tools', () => {
    const kit = { tools: [{ id: 'sign_spend', label: 'Review in Covex Wallet', action: 'spend' }] };
    const next = ensureSpendControls({ content: [{ type: 'HeroImage', props: {} }] }, kit);
    expect(next.content[0].type).toBe('OpcodeActionBar');
    expect(next.content[1].type).toBe('HeroImage');
  });

  it('leaves a page that already has lock actions', () => {
    const kit = { tools: [{ id: 'sign_spend', action: 'spend' }] };
    const data = { content: [{ type: 'DualPathCTA', props: {} }] };
    expect(ensureSpendControls(data, kit).content.map((row) => row.type)).toEqual(['DualPathCTA']);
  });
});
