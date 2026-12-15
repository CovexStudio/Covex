import { describe, it, expect } from 'vitest';
import { revealActiveTab, markTabBarOverflow, tabFromHash } from '../tabBarScroll.js';

// A tab bar of 390px showing six tabs of 70px with 4px gaps (about 452px of content).
function bar({ clientWidth = 390, scrollWidth = 452, scrollLeft = 0, active = 5, tabW = 70, gap = 4, pad = 6 } = {}) {
  // A plain object stands in for the element, so the test needs no DOM.
  const attrs = new Map();
  const el = {
    clientWidth, scrollWidth, scrollLeft,
    setAttribute: (k, v) => attrs.set(k, v),
    removeAttribute: (k) => attrs.delete(k),
    hasAttribute: (k) => attrs.has(k),
    getBoundingClientRect: () => ({ left: 0, right: clientWidth, width: clientWidth, top: 0, bottom: 44, height: 44 }),
  };
  const tab = {
    getBoundingClientRect: () => {
      const left = pad + active * (tabW + gap) - el.scrollLeft;
      return { left, right: left + tabW, width: tabW, top: 0, bottom: 44, height: 44 };
    },
  };
  el.querySelector = (sel) => (sel === '.cs-tab-on' ? tab : null);
  el.tab = tab;
  return el;
}

describe('tab bar keeps the active tab in view', () => {
  it('scrolls the last tab fully into view when it sits past the right edge', () => {
    const el = bar({ active: 5 });
    expect(revealActiveTab(el)).toBe(true);
    const t = el.tab.getBoundingClientRect();
    expect(t.right).toBeLessThanOrEqual(390);
    expect(t.left).toBeGreaterThanOrEqual(0);
    expect(el.scrollLeft).toBeLessThanOrEqual(452 - 390);
  });
  it('does nothing when the bar fits', () => {
    const el = bar({ scrollWidth: 390, active: 5 });
    expect(revealActiveTab(el)).toBe(false);
    expect(el.scrollLeft).toBe(0);
  });
  it('does nothing when the active tab is already inside', () => {
    const el = bar({ active: 1 });
    expect(revealActiveTab(el)).toBe(false);
  });
  it('scrolls back left when the active tab is the first one', () => {
    const el = bar({ active: 0, scrollLeft: 30 });
    expect(revealActiveTab(el)).toBe(true);
    expect(el.scrollLeft).toBe(0);
  });
  it('names the tab a URL fragment points at', () => {
    expect(tabFromHash('#details')).toBe('terminal');
    expect(tabFromHash('#Create')).toBe('create');
    expect(tabFromHash('#how')).toBe('how');
    expect(tabFromHash('#history')).toBe('history');
    expect(tabFromHash('#unknown')).toBe('');
    expect(tabFromHash('')).toBe('');
  });
  it('marks the edges that still hide tabs', () => {
    const el = bar({ scrollLeft: 0 });
    markTabBarOverflow(el);
    expect(el.hasAttribute('data-more-right')).toBe(true);
    expect(el.hasAttribute('data-more-left')).toBe(false);
    el.scrollLeft = 62;
    markTabBarOverflow(el);
    expect(el.hasAttribute('data-more-right')).toBe(false);
    expect(el.hasAttribute('data-more-left')).toBe(true);
  });
});
