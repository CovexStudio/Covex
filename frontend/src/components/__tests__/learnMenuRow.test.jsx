import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { EDGE, LEARN_ITEMS, placeLearnPanel } from '../LearnMenu.jsx';

const here = path.dirname(fileURLToPath(import.meta.url));
const css = readFileSync(path.join(here, '../../styles/covex-ds.css'), 'utf8');
const menu = readFileSync(path.join(here, '../LearnMenu.jsx'), 'utf8');

function mockEl(width) {
  return {
    style: {},
    querySelector: () => ({
      getBoundingClientRect: () => ({ width, left: 0, right: width }),
      offsetWidth: width,
    }),
    getBoundingClientRect: () => ({ width, left: 0, right: width }),
    offsetWidth: width,
    scrollWidth: width * 3,
  };
}

describe('Docs menu column', () => {
  it('lists all thirteen links in one panel and labels the trigger Docs', () => {
    expect(LEARN_ITEMS).toHaveLength(13);
    expect(LEARN_ITEMS.map(([label]) => label)).toEqual([
      'About Covex',
      'How Covex works',
      'What is Kaspa',
      'Whitepaper',
      'Opcodes',
      'Placement payments',
      'Developer API',
      'Roadmap',
      'Recover funds', 'Offline tool', 'Terms', 'Privacy', 'Risk disclosure',
    ]);
    expect(menu).toContain('Docs <ChevronDown');
    expect(menu).toContain('aria-label="Docs"');
    expect(menu).toContain("e.key === 'Escape'");
    expect(menu).not.toContain('Learn <ChevronDown');
    expect(EDGE).toBe(16);
  });

  it('styles the panel as a single vertical column', () => {
    const start = css.indexOf('.cx-learn-panel {');
    const end = css.indexOf('html[data-cx-chrome="1"] .cx-learn-item', start);
    const block = css.slice(start, end);
    expect(start).toBeGreaterThan(-1);
    expect(block).toMatch(/display:\s*flex/);
    expect(block).toMatch(/flex-direction:\s*column/);
    expect(block).not.toMatch(/grid-template-columns:\s*1fr\s+1fr/);
  });

  it('anchors the panel right edge to the Docs trigger and ignores a wider scroll width', () => {
    const trigger = { getBoundingClientRect: () => ({ left: 900, right: 980, width: 80, top: 10, bottom: 54, height: 44 }) };
    const a = placeLearnPanel(trigger, mockEl(220), 1440, { left: 900 });
    expect(a.panelLeft).toBe(980 - 220);
    expect(a.left).toBe(980 - 220 - 900);
    expect(900 + a.left + 220).toBe(980);
  });

  it('keeps a 16px viewport margin when the panel would overflow', () => {
    const trigger = { getBoundingClientRect: () => ({ left: 20, right: 100, width: 80, top: 10, bottom: 54, height: 44 }) };
    const b = placeLearnPanel(trigger, mockEl(400), 1440, { left: 20 });
    expect(b.panelLeft).toBe(16);
    expect(20 + b.left).toBe(16);
  });
});
