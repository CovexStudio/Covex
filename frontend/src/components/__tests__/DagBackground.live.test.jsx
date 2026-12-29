import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';

// The backdrop animates unless this browser stored covex.dag.paused = "1", or the visitor
// asked for reduced motion. The legacy key covex_dag_live is migrated once and deleted.
// Pausing freezes the frame. It does not swap in a second picture and it does not name a host.

vi.mock('../useTheme', () => ({
  useTheme: () => ({ theme: 'dark' }),
}));

function installStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  const storage = {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    clear: () => map.clear(),
    _map: map,
  };
  globalThis.localStorage = storage;
  return storage;
}

function installMotion(matches) {
  const listeners = new Set();
  const mql = {
    matches,
    media: '(prefers-reduced-motion: reduce)',
    addEventListener(type, fn) { if (type === 'change') listeners.add(fn); },
    removeEventListener(type, fn) { listeners.delete(fn); },
    addListener(fn) { listeners.add(fn); },
    removeListener(fn) { listeners.delete(fn); },
  };
  const created = typeof globalThis.window === 'undefined';
  if (created) globalThis.window = {};
  const prevMatch = globalThis.window.matchMedia;
  const prevAdd = globalThis.window.addEventListener;
  const prevRemove = globalThis.window.removeEventListener;
  globalThis.window.matchMedia = (q) => (
    String(q).includes('prefers-reduced-motion')
      ? mql
      : { matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }
  );
  if (typeof globalThis.window.addEventListener !== 'function') globalThis.window.addEventListener = () => {};
  if (typeof globalThis.window.removeEventListener !== 'function') globalThis.window.removeEventListener = () => {};
  return {
    set(next) {
      mql.matches = next;
      for (const fn of [...listeners]) fn({ matches: next });
    },
    restore() {
      if (prevMatch) globalThis.window.matchMedia = prevMatch;
      else delete globalThis.window.matchMedia;
      if (prevAdd) globalThis.window.addEventListener = prevAdd;
      else delete globalThis.window.addEventListener;
      if (prevRemove) globalThis.window.removeEventListener = prevRemove;
      else delete globalThis.window.removeEventListener;
      if (created) delete globalThis.window;
    },
  };
}

let motion = null;

beforeEach(() => { vi.resetModules(); });
afterEach(() => {
  delete globalThis.localStorage;
  if (motion) {
    motion.restore();
    motion = null;
  }
});

describe('lib/dagLive - covex.dag.paused', () => {
  it('plays when nothing is stored, when storage is missing, and when a read throws', async () => {
    delete globalThis.localStorage;
    const { isDagPaused } = await import('../../lib/dagLive.js');
    expect(isDagPaused()).toBe(false);
    installStorage({});
    expect(isDagPaused()).toBe(false);
    globalThis.localStorage = {
      getItem: () => { throw new Error('denied'); },
      setItem: () => { throw new Error('denied'); },
      removeItem: () => { throw new Error('denied'); },
    };
    expect(isDagPaused()).toBe(false);
  });

  it('keeps a page-local pause when storage refuses the write', async () => {
    globalThis.localStorage = {
      getItem: () => { throw new Error('denied'); },
      setItem: () => { throw new Error('denied'); },
      removeItem: () => { throw new Error('denied'); },
    };
    const { isDagPaused, setDagPaused } = await import('../../lib/dagLive.js');
    expect(() => setDagPaused(true)).not.toThrow();
    expect(isDagPaused()).toBe(true);
    setDagPaused(false);
    expect(isDagPaused()).toBe(false);
  });

  it('migrates legacy still into covex.dag.paused and deletes the old key', async () => {
    const s = installStorage({ covex_dag_live: '0' });
    const { isDagPaused, DAG_PAUSE_KEY } = await import('../../lib/dagLive.js');
    expect(DAG_PAUSE_KEY).toBe('covex.dag.paused');
    expect(isDagPaused()).toBe(true);
    expect(s.getItem('covex.dag.paused')).toBe('1');
    expect(s.getItem('covex_dag_live')).toBe(null);
  });

  it('migrates any other legacy value to playing and lets the new key win', async () => {
    const legacyOn = installStorage({ covex_dag_live: '1' });
    const { isDagPaused } = await import('../../lib/dagLive.js');
    expect(isDagPaused()).toBe(false);
    expect(legacyOn.getItem('covex.dag.paused')).toBe('0');
    expect(legacyOn.getItem('covex_dag_live')).toBe(null);

    vi.resetModules();
    const both = installStorage({ 'covex.dag.paused': '1', covex_dag_live: '1' });
    const again = await import('../../lib/dagLive.js');
    expect(again.isDagPaused()).toBe(true);
    expect(both.getItem('covex.dag.paused')).toBe('1');
    expect(both.getItem('covex_dag_live')).toBe(null);

    both.setItem('covex_dag_live', '0');
    expect(again.isDagPaused()).toBe(true);
    expect(both.getItem('covex.dag.paused')).toBe('1');
    expect(both.getItem('covex_dag_live')).toBe(null);
  });

  it('writes "1" or "0", tells subscribers, and announces only when motion changes', async () => {
    const s = installStorage({});
    const { isDagPaused, setDagPaused, toggleDagPaused, subscribeDagPaused } = await import('../../lib/dagLive.js');
    const seen = [];
    const unsub = subscribeDagPaused(() => seen.push(isDagPaused()));
    expect(toggleDagPaused()).toBe('DAG paused');
    expect(s.getItem('covex.dag.paused')).toBe('1');
    expect(s.getItem('covex_dag_live')).toBe(null);
    expect(toggleDagPaused()).toBe('DAG resumed');
    expect(s.getItem('covex.dag.paused')).toBe('0');
    setDagPaused(true);
    expect(seen).toEqual([true, false, true]);
    unsub();
    setDagPaused(false);
    expect(seen).toEqual([true, false, true]);
  });

  it('starts paused while reduced motion is set, then re-reads the stored bit when it lifts', async () => {
    const s = installStorage({ 'covex.dag.paused': '0' });
    motion = installMotion(true);
    const { isDagPaused, subscribeDagPaused, toggleDagPaused } = await import('../../lib/dagLive.js');
    expect(isDagPaused()).toBe(true);
    expect(toggleDagPaused()).toBe('');
    expect(isDagPaused()).toBe(true);
    expect(s.getItem('covex.dag.paused')).toBe('0');
    const seen = [];
    const unsub = subscribeDagPaused(() => seen.push(isDagPaused()));
    motion.set(false);
    expect(seen.at(-1)).toBe(false);
    expect(isDagPaused()).toBe(false);
    unsub();

    motion.set(true);
    vi.resetModules();
    installStorage({ 'covex.dag.paused': '1' });
    const held = await import('../../lib/dagLive.js');
    expect(held.isDagPaused()).toBe(true);
    motion.set(false);
    const after = [];
    const unsubHeld = held.subscribeDagPaused(() => after.push(held.isDagPaused()));
    motion.set(false);
    expect(held.isDagPaused()).toBe(true);
    unsubHeld();
  });
});

describe('DagBackground - motion flag, path source, freeze in place', () => {
  it('is moving by default and carries no third-party host in its markup', async () => {
    installStorage({});
    const { default: DagBackground } = await import('../DagBackground.jsx');
    const html = renderToStaticMarkup(<DagBackground />);
    expect(html).toContain('dag-background');
    expect(html).toContain('data-dag-paused="0"');
    expect(html).toContain('data-dag-live="1"');
    expect(html).not.toContain('kgi.kaspad.net');
    const source = readFileSync(new URL('../DagBackground.jsx', import.meta.url), 'utf8');
    expect(source).toContain('covex-hide-kgi-logo');
    const sheet=readFileSync(new URL('../../../public/dag-frame.css',import.meta.url),'utf8');
    expect(source).toContain('/dag-frame.css');
    expect(source).not.toContain("doc.createElement('style')");
    expect(sheet).toContain('canvas{background:#000!important}');
    expect(sheet).toContain('svg[viewBox="-4 -4 132 132"]');
    expect(sheet).toContain('#kgi-root button,#kgi-root [role="group"]');
    expect(source).toContain('heightContainer');
    expect(html).not.toContain('<iframe');
    expect(html).toContain('dag-sketch');
    expect(html).not.toContain('dag-still');
    expect(html).not.toContain('<img');
  });

  it('reads a stored pause and still does not swap the sketch in for the frame', async () => {
    installStorage({ 'covex.dag.paused': '1' });
    const { default: DagBackground } = await import('../DagBackground.jsx');
    const html = renderToStaticMarkup(<DagBackground />);
    expect(html).toContain('data-dag-paused="1"');
    expect(html).toContain('data-dag-live="0"');
    expect(html).toContain('dag-sketch');
    expect(html).not.toContain('<iframe');
  });

  it('the sketch is drawn from a deterministic layout: same picture every render', async () => {
    installStorage({});
    const { default: DagBackground } = await import('../DagBackground.jsx');
    const a = renderToStaticMarkup(<DagBackground />);
    const b = renderToStaticMarkup(<DagBackground />);
    expect(a).toBe(b);
    const rects = (a.match(/<rect /g) || []).length;
    const lines = (a.match(/<line /g) || []).length;
    expect(rects).toBeGreaterThan(30);
    expect(lines).toBeGreaterThan(rects);
  });

  it('the frame source is a path on this origin, and pause freezes instead of unmounting', async () => {
    const { readFileSync } = await import('node:fs');
    const { fileURLToPath } = await import('node:url');
    const src = readFileSync(fileURLToPath(new URL('../DagBackground.jsx', import.meta.url)), 'utf8');
    expect(src).toContain("dark: '/dag/?theme=dark'");
    expect(src).toContain("light: '/dag/?theme=light'");
    expect(src).not.toMatch(/src=\{?['"`]https?:\/\//);
    expect(src).toMatch(/mountLayers && layers\.map/);
    expect(src).toContain('probeDagRelay');
    expect(src).toContain('watchAndGuardDagFrame');
    expect(src).toMatch(/\[layers, theme, mountLayers, paused, handleLoad\]/);
    expect(src).toMatch(/const mountLayers = idle;/);
    expect(src).toContain('unfreezeVisualizer');
    expect(src).not.toContain('dag-still');
    // Mount the selected frame on first layout. A document preload is
    // unsupported and would always request the dark theme, even in light mode.
    expect(src).toMatch(/useLayoutEffect\(\(\) => \{\s*setIdle\(true\);\s*\}, \[\]\)/);
    expect(src).toMatch(/<iframe\s[\s\S]*?src=\{SRC\[l\.theme\]\}[\s\S]*?loading="eager"/);
    expect(src).not.toMatch(/\.rel\s*=\s*['"]preload['"]/);
    expect(src).not.toContain('pausedRaf');
    expect(src).not.toMatch(/if \(frameRef\.current\) reconnect\(\)/);
    expect(src).toContain('useLayoutEffect');
    expect(src).not.toContain('requestIdleCallback');
    expect(src).not.toContain('saveData');
    expect(src).toMatch(/if \(paused\) \{[\s\S]*freezeVisualizer\(frameRef\.current\)/);
    expect(src).not.toContain('Still DAG');
    expect(src).not.toContain('useWallet');
    expect(src).not.toContain('fetch(');
  });
});

describe('Dag pause control - header punchlines', () => {
  it('shows the playing punchline, a pause glyph, and a pressed state of false', async () => {
    installStorage({});
    const { default: DagLiveToggle } = await import('../DagLiveToggle.jsx');
    const html = renderToStaticMarkup(<DagLiveToggle />);
    expect(html).toContain('data-testid="dag-pause-toggle"');
    expect(html).toContain('type="button"');
    expect(html).toContain('aria-pressed="false"');
    expect(html).toContain('aria-label="Pause the live BlockDAG"');
    expect(html).toContain('focus-visible:ring-[#49EACB]');
    expect(html).toContain('min-h-10');
    expect(html).toContain('py-2.5');
    expect(html).toContain('rounded-xl');
    expect(html).toContain('bg-[#111111]');
    expect(html).toContain('border-[#1f1f1f]');
    expect(html).toContain('gap-2');
    expect(html).toContain('inline-grid');
    expect(html).toContain('data-pause-mark="even"');
    const rects = [...html.matchAll(/<rect x="(\d+)" y="(\d+)" width="(\d+)" height="(\d+)"/g)]
      .map((match) => match.slice(1).map(Number));
    expect(rects).toHaveLength(2);
    const [left, right] = rects;
    expect(left[1]).toBe(right[1]);
    expect(left[2]).toBe(right[2]);
    expect(left[3]).toBe(right[3]);
    expect(right[0] - (left[0] + left[2])).toBe(left[2]);
    expect(left[0]).toBe(16 - (right[0] + right[2]));
    expect(left[1]).toBe(16 - (left[1] + left[3]));
    expect(html).not.toContain('animate-pulse');
    expect(html).not.toContain('animate-ping');
    expect(html).not.toContain('h-1.5');
    expect(html).not.toContain('bg-gray-500');
    expect(html).not.toContain('rounded-full');
    const playing = html.match(/data-dag-pause-label="playing"[^>]*/);
    const held = html.match(/data-dag-pause-label="paused"[^>]*/);
    expect(playing?.[0]).not.toContain('invisible');
    expect(held?.[0]).toContain('invisible');
    expect(html).not.toContain('DAG paused');
    expect(html).not.toContain('Still DAG');
    expect(html).not.toContain('Live DAG');
    expect(html).not.toContain('dag-live-toggle');
    expect(html).not.toMatch(/IP address|relayed by this site/);
    expect(html).not.toContain('kgi.kaspad.net');
  });

  it('shows the paused punchline and a play glyph when the stored bit is paused', async () => {
    installStorage({ 'covex.dag.paused': '1' });
    const { default: DagLiveToggle } = await import('../DagLiveToggle.jsx');
    const html = renderToStaticMarkup(<DagLiveToggle />);
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('aria-label="Continue the live BlockDAG"');
    const playing = html.match(/data-dag-pause-label="playing"[^>]*/);
    const held = html.match(/data-dag-pause-label="paused"[^>]*/);
    expect(playing?.[0]).toContain('invisible');
    expect(held?.[0]).not.toContain('invisible');
    expect(html).toContain('data-play-mark="even"');
    expect(html).not.toContain('data-pause-mark');
    expect(html).not.toContain('animate-pulse');
    expect(html).not.toContain('animate-ping');
    expect(html).not.toContain('h-1.5');
    expect(html).not.toContain('bg-gray-500');
    expect(html).not.toContain('rounded-full');
    expect(html).toContain('border-[#1f1f1f]');
    expect(html).not.toContain('DAG resumed');
  });

  it('the Proof of work Pause and Continue are both a mint disc with a white mark', async () => {
    installStorage({});
    const { default: DagLiveToggle } = await import('../DagLiveToggle.jsx');
    const live = renderToStaticMarkup(<DagLiveToggle variant="pow" />);
    expect(live).toContain('data-dag-pause-variant="pow"');
    expect(live).toContain('data-dag-pause-tone="stop"');
    expect(live).toContain('rounded-full');
    expect(live).toContain('h-11 w-11');
    expect(live).toContain('bg-[#49eacb]');
    expect(live).toContain('text-white');
    expect(live).toContain('data-pause-mark="even"');
    expect(live).not.toContain('data-dag-pause-label');
    installStorage({ 'covex.dag.paused': '1' });
    const held = renderToStaticMarkup(<DagLiveToggle variant="pow" />);
    expect(held).toContain('data-dag-pause-tone="go"');
    expect(held).toContain('bg-[#49eacb]');
    expect(held).toContain('text-white');
    expect(held).toContain('data-play-mark="even"');
  });

  it('the icon fallback keeps the punchline as its name and hides the text', async () => {
    installStorage({});
    const { default: DagLiveToggle } = await import('../DagLiveToggle.jsx');
    const html = renderToStaticMarkup(<DagLiveToggle variant="icon" />);
    expect(html).toContain('data-dag-pause-variant="icon"');
    expect(html).toContain('hidden sm:inline-flex md:hidden');
    expect(html).toContain('aria-label="Pause the live BlockDAG"');
    expect(html).not.toContain('data-dag-pause-label');
  });

  it('keeps Pause and Continue in the header on every page, and on the Explore bar when that header is hidden', async () => {
    const { readFileSync } = await import('node:fs');
    const { fileURLToPath } = await import('node:url');
    const app = readFileSync(fileURLToPath(new URL('../../App.jsx', import.meta.url)), 'utf8');
    const explorer = readFileSync(fileURLToPath(new URL('../../pages/Explorer.jsx', import.meta.url)), 'utf8');
    const cue = readFileSync(fileURLToPath(new URL('../DagPowCue.jsx', import.meta.url)), 'utf8');
    const bar = readFileSync(fileURLToPath(new URL('../ExploreReturn.jsx', import.meta.url)), 'utf8');
    expect(app).toContain('DagPowCue');
    expect(app).toContain('<DagPowCue />');
    expect(app).toContain('<KaspaDagEater />');
    expect(app).toContain("location.pathname === '/' && !siteMode");
    const eater = readFileSync(fileURLToPath(new URL('../KaspaDagEater.jsx', import.meta.url)), 'utf8');
    expect(eater).toContain('#e10600');
    expect(eater).toContain('kaspa-fiat');
    expect(eater).toContain('data-mouth="right"');
    expect(eater).toContain('(hover: hover) and (pointer: fine)');
    expect(app).toContain("import DagLiveToggle from './components/DagLiveToggle'");
    const clusterAt = app.indexOf('ml-8 lg:ml-10 flex shrink-0 items-center gap-4');
    const cluster = app.slice(clusterAt, app.indexOf('</div>', clusterAt));
    expect(cluster).toContain('<DagLiveToggle variant="header" />');
    expect(cluster.indexOf('<DagLiveToggle')).toBeLessThan(cluster.indexOf('<WalletButton />'));
    const mobile = app.slice(app.indexOf('md:hidden ml-auto'), app.indexOf('Mobile Menu Drawer'));
    expect(mobile).toContain('<DagLiveToggle variant="header" labeled />');
    expect(app).toContain('siteMode && !isEventRoute(location.pathname)');
    expect(bar).toContain('<DagLiveToggle variant="header" />');
    const footer = app.slice(app.indexOf('<footer'));
    expect(footer).not.toContain('DagLiveToggle');
    expect(footer).not.toContain('dag-pause-toggle');
    expect(footer).not.toContain('Live DAG');
    expect(footer).not.toContain('Still DAG');
    expect(explorer).not.toContain('DagLiveToggle');
    expect(cue).toContain('Fastest proof of work');
    expect(cue).not.toContain('DagLiveToggle');
    expect(cue).toContain('dag-pow-hand');
    expect(cue).toContain('dag-pow-arrow');
    expect(cue).toContain('dag-pow-mark');
    expect(cue).not.toContain('fastest-proof-of-work.svg');
    expect(cue).toContain('M 148 10 C 96 42, 46 64, 16 72');
    expect(cue).toContain('placeCue');
    const css = readFileSync(fileURLToPath(new URL('../../index.css', import.meta.url)), 'utf8');
    expect(css).toContain('.kaspa-eater');
    expect(css).toContain('.kaspa-fiat');
    const fiatAt = css.indexOf('.kaspa-fiat {');
    const fiatCss = css.slice(fiatAt, css.indexOf('.kaspa-fiat-face', fiatAt));
    expect(fiatCss).toContain('border-radius: 50%');
    expect(fiatCss).not.toContain('#49eacb');
    expect(css).toContain('.dag-pow-arrow');
    expect(css).toContain('min(7.2rem, 19vw)');
    expect(css).toContain('padding-bottom: 3.4rem');
    expect(css).toContain('max-width: 1023px');
    expect(css).toContain('#49eacb');
    expect(cue).toContain('fixed right-3');
    expect(cue).toContain('hidden items-start gap-3 sm:right-6 lg:flex');
    expect(cue).not.toContain('hidden items-start gap-3 sm:right-6 md:flex');
    expect(cue).not.toContain('flex items-start gap-3 sm:right-6');
    expect(cue).toContain('#explorer-results, footer');
    expect(cue).not.toContain('#covenant-type-panel');
    expect(cue).toContain('.covex-studio');
    expect(cue).toContain('#build-editor');
    expect(cue).toContain('[data-welcome-notice]');
    expect(cue).toContain('elementFromPoint');
    expect(cue).toContain('MutationObserver');
    expect(cue).toContain('getBoundingClientRect');
    expect(cue).toContain('data-pow-covered');
    expect(cue).toContain("covered ? 'invisible opacity-0'");
    expect(app).toContain('studioWork');
    expect(app).toContain('/studio');
    expect(app).toContain('/sandbox');
    expect(app).toContain('dataset.studioWork');
    expect(css).toContain('html[data-studio-work="1"]');
    expect(app).toContain('fixed top-0');
    const toggle = readFileSync(fileURLToPath(new URL('../DagLiveToggle.jsx', import.meta.url)), 'utf8');
    expect(toggle).toContain("variant === 'pow'");
    expect(toggle).toContain('rounded-full');
    expect(toggle).toContain("paused ? 'go' : 'stop'");
    expect(toggle).not.toContain('text-[#ff3b3b]');
    const fonts = readFileSync(fileURLToPath(new URL('../../fonts.css', import.meta.url)), 'utf8');
    expect(fonts).toContain("font-family: 'Rock Salt'");
    expect(fonts).toContain('rock-salt-400-latin.woff2');
  });

  it('the header control is a compact icon-only square and keeps the accessible name', async () => {
    installStorage({});
    const { default: DagLiveToggle } = await import('../DagLiveToggle.jsx');
    const html = renderToStaticMarkup(<DagLiveToggle variant="header" />);
    expect(html).toContain('data-dag-pause-variant="header"');
    expect(html).toContain('aria-label="Pause the live BlockDAG"');
    expect(html).toContain('h-11 w-11');
    expect(html).toContain('rounded-[12px]');
    expect(html).toContain('bg-transparent');
    expect(html).toContain('data-pause-mark="even"');
    expect(html).not.toContain('data-dag-pause-words');
    expect(html).not.toContain('data-dag-pause-label');
    const labeled = renderToStaticMarkup(<DagLiveToggle variant="header" labeled />);
    expect(labeled).toContain('aria-label="Pause the live BlockDAG"');
    expect(labeled).not.toContain('data-dag-pause-words');
  });

  it('the control source does not pause wallet, indexer, or chain code', async () => {
    const { readFileSync } = await import('node:fs');
    const { fileURLToPath } = await import('node:url');
    const toggle = readFileSync(fileURLToPath(new URL('../DagLiveToggle.jsx', import.meta.url)), 'utf8');
    const store = readFileSync(fileURLToPath(new URL('../../lib/dagLive.js', import.meta.url)), 'utf8');
    expect(toggle).not.toContain('preventDefault');
    expect(toggle).toContain('type="button"');
    expect(toggle).not.toContain('useWallet');
    expect(toggle).not.toContain('fetch(');
    expect(store).not.toContain('fetch(');
    expect(store).toContain("matchMedia('(prefers-reduced-motion: reduce)')");
    expect(store).toContain('covex.dag.paused');
    expect(store).not.toContain('Still DAG');
  });
});

describe('freezeVisualizer and unfreezeVisualizer', () => {
  function mockFrame() {
    const queue = [];
    let nextId = 0;
    const win = {
      requestAnimationFrame(cb) {
        const id = ++nextId;
        queue.push({ id, cb });
        return id;
      },
      cancelAnimationFrame(id) {
        const i = queue.findIndex((item) => item.id === id);
        if (i >= 0) queue.splice(i, 1);
      },
      performance: { now: () => 1000 },
      PIXI: {
        Ticker: {
          shared: { lastTime: 12, elapsedMS: 40, stop() { this.stopped = true; this.started = false; }, start() { this.started = true; this.stopped = false; } },
          system: { lastTime: 12, elapsedMS: 40, stop() { this.stopped = true; this.started = false; }, start() { this.started = true; this.stopped = false; } },
        },
      },
    };
    win.requestAnimationFrame = win.requestAnimationFrame.bind(win);
    win.cancelAnimationFrame = win.cancelAnimationFrame.bind(win);
    return { iframe: { contentWindow: win }, win, flush() {
      const batch = queue.splice(0, queue.length);
      for (const item of batch) item.cb(1000);
    } };
  }

  it('holds animation frames while frozen and continues them on the same window after play', async () => {
    const { freezeVisualizer, unfreezeVisualizer } = await import('../DagBackground.jsx');
    const { iframe, win, flush } = mockFrame();
    expect(freezeVisualizer(iframe)).toBe(true);
    expect(win.PIXI.Ticker.shared.stopped).toBe(true);
    let calls = 0;
    const loop = () => { calls += 1; };
    win.requestAnimationFrame(loop);
    flush();
    expect(calls).toBe(0);
    expect(unfreezeVisualizer(iframe)).toBe(true);
    expect(win.PIXI.Ticker.shared.started).toBe(true);
    expect(win.PIXI.Ticker.shared.lastTime).toBe(1000);
    expect(win.PIXI.Ticker.shared.elapsedMS).toBe(0);
    flush();
    expect(calls).toBe(1);
    expect(String(win.requestAnimationFrame.name || '')).not.toBe('heldRaf');
  });

  it('does not reload or throw when the frame is missing', async () => {
    const { freezeVisualizer, unfreezeVisualizer } = await import('../DagBackground.jsx');
    expect(freezeVisualizer(null)).toBe(false);
    expect(unfreezeVisualizer({})).toBe(false);
  });
});
