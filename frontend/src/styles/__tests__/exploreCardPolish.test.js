import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import postcss from 'postcss';

const css = postcss.parse(readFileSync(new URL('../covexDefaultUpgrade.css', import.meta.url), 'utf8'));

function rulesFor(suffix) {
  const found = [];
  css.walkRules(rule => {
    if (rule.selectors.some(selector => selector.trim().endsWith(suffix))) found.push(rule);
  });
  return found;
}

function declarations(rule) {
  return Object.fromEntries((rule?.nodes || []).filter(n => n.type === 'decl').map(n => [n.prop, n.value]));
}

describe('Explore card polish', () => {
  it('keeps TVL on one line and wraps the card footer when space runs out', () => {
    const footer = rulesFor('.cx-card-foot').at(-1);
    const value = rulesFor('.cx-card-foot .cx-pmeta-tvl').at(-1);
    expect(footer.parent.type).toBe('root');
    expect(value.parent.type).toBe('root');
    expect(declarations(footer)['flex-wrap']).toBe('wrap');
    expect(declarations(value)).toMatchObject({
      'white-space': 'nowrap',
      'min-width': 'max-content',
      'font-variant-numeric': 'tabular-nums',
    });
  });

  it('gives the bookmark a centered 44 px touch area', () => {
    const hit = rulesFor('.cx-card-save .ev-bookmark::after').at(-1);
    expect(hit.parent.type).toBe('root');
    expect(declarations(hit)).toMatchObject({
      position: 'absolute',
      width: '44px',
      height: '44px',
      top: '50%',
      left: '50%',
      transform: 'translate(-50%, -50%)',
    });
  });

  it('lets long event titles take the height their text needs', () => {
    const title = rulesFor('.cx-card-head .cs-xcard-title').at(-1);
    expect(declarations(title)).toMatchObject({ display: 'block', height: 'auto', 'max-height': 'none' });
  });
});
