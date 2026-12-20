import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { scrollToTop, scrollToTopSettled, shouldResetScroll } from '../scrollToTop.js';

// "RECOVER A COVENANT NOW" DID NOT GO TO THE TOP OF ANYTHING.
//
// The button lives in FooterRecoveryCard, which renders in the closing band of
// every page. Two failures, one fix:
//   1. Cross-route. react-router changes the URL through history.pushState and
//      carries the current scroll offset with it, and this app resets that offset
//      nowhere (scrollToHash.js handles a fragment and nothing else). Pressed from
//      the footer, the click delivered /recover scrolled a page-height down.
//   2. Same-route. The card renders ON /recover too, so the click is a navigation
// to the path already showing: nothing unmounts, nothing scrolls, and the
//      reader stays exactly where they were.
//
// The scroll is therefore issued by the click rather than inferred from a route
// change, which is what makes case 2 work at all.

function fakeWin() {
  return { calls: [], scrollTo(...args) { this.calls.push(args); } };
}

describe('scrollToTop', () => {
  it('jumps the window to the top', () => {
    const win = fakeWin();
    expect(scrollToTop(win)).toBe(true);
    expect(win.calls).toEqual([[0, 0]]);
  });

  it('is instant, because the reader is leaving this page as it fires', () => {
    const win = fakeWin();
    scrollToTop(win);
    const [args] = win.calls;
    expect(args, 'no options object, so no smooth tween').toEqual([0, 0]);
  });

  it('reports a miss instead of throwing when there is nothing to scroll', () => {
    expect(scrollToTop({}), 'a window object without scrollTo').toBe(false);
    expect(scrollToTop({ scrollTo: null })).toBe(false);
  });
});

// Something has to actually call it. A helper nothing wires up is the exact shape of
// bug this file exists to close, so the wiring is asserted, not assumed.
//
// WHAT CHANGED 2026-08-18: this used to assert the wiring on FooterRecoveryCard,
// because that card was the only caller. That was the defect, not the contract. The
// owner reported the general case ("all buttons on covex need to redirect to the top
// of the page"), and a per-button onClick cannot deliver it: it is opt-in, so it is
// only ever true of the buttons someone remembered. The caller is now the shell, on
// every navigation, and the assertions moved with it. The detailed behaviour guard
// (POP excluded, fragments handed to followHash) lives in scrollToHash.test.js,
// beside the fragment contract it has to co-operate with.
describe('the app shell is what calls it, so the rule covers every control', () => {
  const SHELL = readFileSync(
    fileURLToPath(new URL('../../components/RouteMeta.jsx', import.meta.url)),
    'utf8'
  );

  it('RouteMeta imports the helper', () => {
    expect(SHELL).toMatch(/import \{ scrollToTop, scrollToTopSettled, shouldResetScroll \} from '\.\.\/lib\/scrollToTop'/);
  });

  it('and runs it from a navigation effect, not from a click handler', () => {
    expect(SHELL).toMatch(/shouldResetScroll\(\{ navigationType, hash \}\)\) return scrollToTopSettled\(\)/);
    // `key` is in the dependency list so a SAME-ROUTE navigation still resets.
    expect(SHELL).toMatch(/\}, \[pathname, hash, key, navigationType\]\);/);
    expect(SHELL).not.toMatch(/onClick/);
  });

  it('the footer recovery card no longer carries its own copy of the rule', () => {
    const CARD = readFileSync(
      fileURLToPath(new URL('../../components/FooterRecoveryCard.jsx', import.meta.url)),
      'utf8'
    );
    expect(CARD).not.toMatch(/scrollToTop/);
  });
});

// The policy itself, as a truth table. This is the part that decides whether the
// owner's rule ("all buttons on covex need to redirect to the top of the page")
// actually holds, so it is driven directly rather than recognised in JSX.
describe('shouldResetScroll', () => {
  it('resets on an ordinary forward navigation', () => {
    expect(shouldResetScroll({ navigationType: 'PUSH', hash: '' })).toBe(true);
    expect(shouldResetScroll({ navigationType: 'REPLACE', hash: '' })).toBe(true);
  });

  it('does NOT fight the browser on back/forward', () => {
    // history.scrollRestoration is 'auto', so a POP already restores the offset the
    // reader left. Forcing the top here is the bug, not the fix.
    expect(shouldResetScroll({ navigationType: 'POP', hash: '' })).toBe(false);
    expect(shouldResetScroll({ navigationType: 'POP', hash: '#indexed' })).toBe(false);
  });

  it('hands every fragment navigation to followHash', () => {
    // /about#indexed must land on #indexed, which sits ~4,700px down the page.
    expect(shouldResetScroll({ navigationType: 'PUSH', hash: '#indexed' })).toBe(false);
    expect(shouldResetScroll({ navigationType: 'REPLACE', hash: '#anything' })).toBe(false);
  });

  it('treats a same-route click as a navigation worth resetting', () => {
    // The footer recovery card renders ON /recover. react-router still issues a
    // PUSH with a fresh location key, which is why `key` is a dependency upstream.
    expect(shouldResetScroll({ navigationType: 'PUSH', hash: '' })).toBe(true);
  });

  it('defaults to resetting when called with nothing', () => {
    expect(shouldResetScroll()).toBe(true);
  });
});

it('stops delayed route resets when the reader takes control of scrolling', () => {
  for (const type of ['pointerdown', 'keydown', 'wheel', 'touchstart']) {
    const w = Object.assign(new EventTarget(), fakeWin(), {
      setTimeout: fn => fn,
      clearTimeout: () => {},
      requestAnimationFrame: fn => fn,
    });
    const pending = [];
    w.setTimeout = w.requestAnimationFrame = fn => { pending.push(fn); return fn; };
    w.clearTimeout = w.cancelAnimationFrame = fn => pending.splice(pending.indexOf(fn), 1);
    const cleanup = scrollToTopSettled(w);
    expect(pending.length).toBeGreaterThan(0);
    w.dispatchEvent(new Event(type));
    expect(pending).toEqual([]);
    cleanup();
    expect(w.calls).toEqual([[0, 0]]);
  }
});

it('never schedules a delayed reset over the public directory or home jump',()=>{
  for (const pathname of ['/','/explore']) {
    const w=Object.assign(fakeWin(),{location:{pathname},
      requestAnimationFrame(){throw Error('queued a frame');},
      setTimeout(){throw Error('queued a timer');}});
    scrollToTopSettled(w)();
    expect(w.calls).toEqual([[0,0]]);
  }
});
