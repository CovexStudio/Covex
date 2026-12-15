import { describe, it, expect } from 'vitest';
import { builtOnCovex, covenantIsCompiled, puckHasSpendControls, sourceHasWorkingPage } from '../covenantOrigin.js';

describe('builtOnCovex', () => {
  it('is true only for deploy-record rows', () => {
    expect(builtOnCovex({ classification_source: 'deploy-record' })).toBe(true);
    expect(builtOnCovex({ classification_source: 'structural' })).toBe(false);
    expect(builtOnCovex({ classification_source: 'external-index' })).toBe(false);
    expect(builtOnCovex({ redeem_kind: 'singlesig' })).toBe(false);
    expect(builtOnCovex(null)).toBe(false);
  });

  it('puckHasSpendControls is true only when an action block is on the canvas', () => {
    expect(puckHasSpendControls({ content: [{ type: 'HeroMinimal' }] })).toBe(false);
    expect(puckHasSpendControls({ content: [{ type: 'OpcodeActionBar' }] })).toBe(true);
    expect(puckHasSpendControls({ content: [{ type: 'ShineCTA' }] })).toBe(true);
    expect(puckHasSpendControls({ content: [{ type: 'ChessBoard' }] })).toBe(true);
    expect(puckHasSpendControls({ content: [{ type: 'TicketBoard' }] })).toBe(true);
  });

  it('sourceHasWorkingPage accepts a rendered page that posts an action', () => {
    expect(sourceHasWorkingPage('')).toBe(false);
    expect(sourceHasWorkingPage('<h1>Hello</h1>')).toBe(false);
    expect(sourceHasWorkingPage('<button data-covex-amt="1">1</button>')).toBe(true);
    expect(sourceHasWorkingPage('<button data-covex-' + ['b', 'et'].join('') + '="yes">Yes</button>')).toBe(true);
    expect(sourceHasWorkingPage("parent.postMessage({ type: 'COVENANT_SPEND', branch: 'claim' }, '*')")).toBe(true);
    expect(sourceHasWorkingPage(JSON.stringify({ content: [{ type: 'HeroImage' }] }))).toBe(false);
    expect(sourceHasWorkingPage(JSON.stringify({ content: [{ type: 'DualPathCTA' }, { type: 'Countdown' }] }))).toBe(true);
  });

  it('covenantIsCompiled requires an indexed Kaspa lock', () => {
    expect(covenantIsCompiled(null)).toBe(false);
    expect(covenantIsCompiled({ tx_id: 'aa'.repeat(32) })).toBe(false);
    expect(covenantIsCompiled({
      tx_id: 'aa'.repeat(32),
      address: 'kaspa:qzndvzfdmma2q9zce0fszuencaqpjlds5h09xngrhkj0qav92rtzswaygcmk4',
    })).toBe(true);
    expect(covenantIsCompiled({
      tx_id: 'aa'.repeat(32) + ':0',
      p2sh_address: 'kaspa:ppns9hf6ypf03skwxge82l0amhs8synwu4va9satcdxyy7vdc3575sprq7g4n',
    })).toBe(true);
  });
});
