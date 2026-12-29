import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Every component/page source, for the "nobody re-implements the scroll reset" guard.
const SRC_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const SRC_FILES = (function walk(dir, acc = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) { if (name !== 'node_modules') walk(full, acc); }
    else if (/\.(jsx?|tsx?)$/.test(name) && !/__tests__/.test(full)) acc.push(full);
  }
  return acc;
})(SRC_ROOT);
import { hashTargetId, scrollToHash, followHash } from '../scrollToHash.js';

describe('fragment focus', () => {
  it('moves focus once for an opted-in heading, and never for ordinary anchors', () => {
    const calls = [];
    const doc = {getElementById: id => ({
      hasAttribute: attr => attr === 'data-focus-fragment' && id === 'studio',
      focus: options => calls.push([id,options]),
      scrollIntoView: () => calls.push([id,'scroll']),
    })};
    scrollToHash('#studio',doc);
    scrollToHash('#unrelated',doc);
    expect(calls).toEqual([['studio',{preventScroll:true}],['studio','scroll'],['unrelated','scroll']]);
  });
});

// /about#indexed NEVER SCROLLED TO #indexed.
//
// Measured two ways on the working tree. (1) Hard load of /about#indexed:
// location.hash is '#indexed', document.getElementById('indexed') exists with the
// heading 'What "Indexed" means on a covenant', its absolute top is 4738 in a
// 6407px document, and scrollY is 0. (2) From the explorer, clicking the "Indexed"
// chip on a card: the URL becomes /about#indexed, the target is still at 4738, and
// scrollY stays at 658, the explorer's own position, so the reader is not even
// reset to the top of the page they were sent to. The covenant page's "What
// indexed means" link is the same journey.
//
// A repo-wide search for location.hash, useLocation().hash, ScrollRestoration and
// hashchange found nothing outside one same-page anchor: the app had no fragment
// handling at all. On a client-side navigation the browser never scrolls (the URL
// changed through pushState), and on a hard load it scrolls before the LAZY /about
// route has mounted the section, then never tries again.
//
// Those are two different failures with one fix, so the retry budget is tested,
// not assumed.

function fakeDoc(ids = {}) {
  return {
    scrolled: [],
    getElementById(id) {
      if (!(id in ids)) return null;
      const doc = this;
      return { scrollIntoView(opts) { doc.scrolled.push([id, opts]); } };
    },
  };
}

describe('hashTargetId', () => {
  it('reads the element id a fragment names', () => {
    expect(hashTargetId('#indexed')).toBe('indexed');
    expect(hashTargetId('indexed')).toBe('indexed');
    expect(hashTargetId('#a%20b')).toBe('a b');
  });

  it('names nothing for an empty or bare fragment', () => {
    for (const v of ['', '#', '   ', null, undefined]) expect(hashTargetId(v)).toBe('');
  });
});

describe('scrollToHash', () => {
  it('updates the shared header immediately even when WebKit defers the scroll event', () => {
    const dataset = {};
    let offset = 384;
    const doc = {
      defaultView: { scrollY: 0 },
      documentElement: { dataset },
      getElementById: () => ({ scrollIntoView: () => { doc.defaultView.scrollY = offset; } }),
    };
    scrollToHash('#product', doc);
    expect(dataset.headerScrolled).toBe('1');
    offset = 0;
    scrollToHash('#intro', doc);
    expect(dataset.headerScrolled).toBeUndefined();
  });

  it('scrolls the target the fragment names', () => {
    const doc = fakeDoc({ indexed: true });
    expect(scrollToHash('#indexed', doc)).toBe(true);
    expect(doc.scrolled).toEqual([['indexed', { block: 'start' }]]);
  });

  it('does nothing when there is no fragment, so ordinary navigation is untouched', () => {
    const doc = fakeDoc({ indexed: true });
    expect(scrollToHash('', doc)).toBe(false);
    expect(scrollToHash('#', doc)).toBe(false);
    expect(doc.scrolled).toEqual([]);
  });

  it('reports a miss instead of throwing when the target is not mounted yet', () => {
    const doc = fakeDoc({});
    expect(scrollToHash('#indexed', doc)).toBe(false);
  });
});

describe('followHash survives the lazy route mounting after the fragment resolves', () => {
  it('scrolls immediately when the target is already there', () => {
    const doc = fakeDoc({ indexed: true });
    const queue = [];
    followHash('#indexed', { doc, schedule: (fn) => queue.push(fn) });
    expect(doc.scrolled).toHaveLength(1);
    expect(queue, 'no retry needed when the first attempt lands').toHaveLength(0);
  });

  it('keeps trying until the lazily mounted section appears', () => {
    // This is /about#indexed on a hard load: the route is a Suspense fallback for
    // the first frames, so the element does not exist when the fragment resolves.
    const ids = {};
    const doc = fakeDoc(ids);
    const queue = [];
    followHash('#indexed', { doc, schedule: (fn) => queue.push(fn) });
    expect(doc.scrolled).toHaveLength(0);

    for (let frame = 0; frame < 3; frame += 1) {
      expect(queue.length, 'a retry must be scheduled').toBe(1);
      queue.shift()();
    }
    ids.indexed = true;              // the About chunk finishes and renders the section
    queue.shift()();
    expect(doc.scrolled).toEqual([['indexed', { block: 'start' }]]);
  });

  it('gives up after its budget rather than spinning forever', () => {
    const doc = fakeDoc({});
    const queue = [];
    followHash('#nowhere', { doc, schedule: (fn) => queue.push(fn), attempts: 4 });
    let frames = 0;
    while (queue.length && frames < 50) { queue.shift()(); frames += 1; }
    expect(frames).toBe(3);
    expect(doc.scrolled).toEqual([]);
  });

  it('stops when the caller navigates away mid-budget', () => {
    const ids = {};
    const doc = fakeDoc(ids);
    const queue = [];
    const cancel = followHash('#indexed', { doc, schedule: (fn) => queue.push(fn) });
    cancel();
    ids.indexed = true;
    while (queue.length) queue.shift()();
    expect(doc.scrolled).toEqual([]);
  });

  it('schedules nothing at all without a fragment', () => {
    const doc = fakeDoc({ indexed: true });
    const queue = [];
    followHash('', { doc, schedule: (fn) => queue.push(fn) });
    expect(queue).toHaveLength(0);
    expect(doc.scrolled).toEqual([]);
  });
});

// The shell has to actually call it, on hash change as well as on pathname change:
// /about -> /about#indexed keeps the same pathname.
describe('the app shell follows the fragment', () => {
  const ROUTE_META = readFileSync(fileURLToPath(new URL('../../components/RouteMeta.jsx', import.meta.url)), 'utf8');

  it('RouteMeta reads the hash and follows it', () => {
    expect(ROUTE_META).toMatch(/import \{ followHash, isLegacyExploreLink \} from '\.\.\/lib\/scrollToHash'/);
    // `key` joined the destructure so a SAME-ROUTE navigation still resets the
    // scroll; the hash contract this file guards is unchanged.
    expect(ROUTE_META).toMatch(/const \{ pathname, hash, key \} = useLocation\(\)/);
    // An old /#explorer-results link goes to /explore instead of following the hash.
    expect(ROUTE_META).toMatch(/useEffect\(\(\) => \(legacyExplore \? undefined : followHash\(hash\)\), \[pathname, hash, legacyExplore\]\)/);
  });

  // THE TOP-OF-PAGE RULE IS THE SHELL'S, NOT EACH BUTTON'S. lib/scrollToTop.js was
  // added for the footer recovery card and then called from that one component, so
  // every other control in the product kept whatever offset the reader had. Guarded
  // here, beside the fragment contract it has to co-operate with, because the two
  // are the only things in this app that move the viewport on a navigation and a
  // change to either can silently break the other.
  it('RouteMeta resets the scroll on navigation, and defers to the fragment', () => {
    expect(ROUTE_META).toMatch(/import \{ scrollToTop, scrollToTopSettled, shouldResetScroll \} from '\.\.\/lib\/scrollToTop'/);
    expect(ROUTE_META).toMatch(/useNavigationType/);
    // The shell asks the policy; the policy is driven as a truth table (POP excluded,
    // fragments handed to followHash) in scrollToTop.test.js.
    expect(ROUTE_META).toMatch(/shouldResetScroll\(\{ navigationType, hash \}\)\) return scrollToTopSettled\(\)/);
  });

  it('no control re-implements the reset with its own onClick', () => {
    // A per-button onClick is exactly the shape that made this a one-control rule
    // the first time. The shell handles it now, so a new caller means someone is
    // rebuilding the drift.
    const callers = SRC_FILES.filter((f) => /onClick=\{\(\) => scrollToTop\(\)\}/.test(readFileSync(f, 'utf8')));
    expect(callers).toEqual([]);
  });

  it('the two cross-route fragment links still point at a section that exists', () => {
    const read = (p) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');
    const about = read('../../pages/About.jsx');
    expect(about).toContain('id="indexed"');
    expect(read('../../pages/Explorer.jsx')).toContain("navigate('/about#indexed')");
    expect(read('../../pages/CovenantInteractive.jsx')).toContain('to="/about#indexed"');
  });
});

// explore-fix-1216: /explore landed mid hero because the hero above the results band
// grew after the one scroll. The settle phase puts the target back while it drifts
// and gives way to the reader at once.
describe('followHash settles a target that content above pushes down', () => {
  const makeEl = (state) => ({
    scrollIntoView: () => { state.calls += 1; state.top = state.margin; },
    getBoundingClientRect: () => ({ top: state.top }),
    ownerDocument: { documentElement: { scrollHeight: 5000 }, defaultView: { scrollY: 0, innerHeight: 900, getComputedStyle: (n) => (n && n.scrollHeight ? { scrollPaddingTop: (state.pad || 0) + 'px' } : { scrollMarginTop: (state.margin - (state.pad || 0)) + 'px' }) } },
  });
  const makeWin = () => {
    const l = {};
    return { l, addEventListener: (t, f) => { l[t] = f; }, removeEventListener: (t) => { delete l[t]; } };
  };

  it('re-aligns when the target drifts, then stops after its budget and lets go of the listeners', () => {
    const state = { top: 900, margin: 64, calls: 0 };
    const el = makeEl(state);
    const doc = { getElementById: (id) => (id === 'explorer-results' ? el : null) };
    const win = makeWin();
    const queue = [];
    followHash('#explorer-results', { doc, win, schedule: (fn) => queue.push(fn), settleFrames: 5 });
    expect(state.calls).toBe(1);
    expect(Object.keys(win.l).sort()).toEqual(['keydown', 'pointerdown', 'touchstart', 'wheel']);
    state.top = 470;                 // hero images load above the band
    queue.shift()();
    expect(state.calls).toBe(2);
    expect(state.top).toBe(64);
    queue.shift()();                 // stable: no extra scroll
    expect(state.calls).toBe(2);
    while (queue.length) queue.shift()();
    expect(Object.keys(win.l)).toEqual([]);
  });

  it('counts the page scroll padding, so a target already in place is left alone', () => {
    const state = { top: 900, margin: 148, pad: 84, calls: 0 };
    const el = makeEl(state);
    const queue = [];
    followHash('#explorer-results', { doc: { getElementById: () => el }, win: makeWin(), schedule: (fn) => queue.push(fn), settleFrames: 4 });
    expect(state.top).toBe(148);
    while (queue.length) queue.shift()();
    expect(state.calls).toBe(1);
  });

  it('gives way to the reader as soon as they scroll', () => {
    const state = { top: 900, margin: 64, calls: 0 };
    const el = makeEl(state);
    const doc = { getElementById: () => el };
    const win = makeWin();
    const queue = [];
    followHash('#explorer-results', { doc, win, schedule: (fn) => queue.push(fn) });
    win.l.wheel();
    state.top = 470;
    while (queue.length) queue.shift()();
    expect(state.calls).toBe(1);
    expect(Object.keys(win.l)).toEqual([]);
  });

  it('cancel from the caller also ends the settle phase', () => {
    const state = { top: 900, margin: 64, calls: 0 };
    const el = makeEl(state);
    const win = makeWin();
    const queue = [];
    const cancel = followHash('#x', { doc: { getElementById: () => el }, win, schedule: (fn) => queue.push(fn) });
    cancel();
    state.top = 300;
    while (queue.length) queue.shift()();
    expect(state.calls).toBe(1);
    expect(Object.keys(win.l)).toEqual([]);
  });
});
