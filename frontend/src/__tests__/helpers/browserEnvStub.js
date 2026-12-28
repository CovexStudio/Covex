// Boundary-only browser environment stubs for the runtime smoke oracle
// (eagerSmoke.render.test.jsx) and the import-integrity sweep
// (importIntegrity.sweep.test.js). Both suites execute REAL src/ modules in
// the repo's default node test environment (no jsdom).
//
// HARD SCOPE RULE: only ENVIRONMENT boundaries are stubbed here - network
// (fetch / WebSocket / XHR), storage (localStorage / sessionStorage), and the
// window / document / history shell that a browser provides for free. No src/
// module is EVER mocked by these suites: the whole point of the smoke oracle
// is that real module top-levels and real render paths execute, so an
// undefined identifier (the f3923364 "useCallback used without importing it
// in WalletButton.jsx" incident class) throws a ReferenceError and goes RED.
//
// Everything is install-if-missing, so a future node version that grows a
// real global (as node already did for fetch / navigator / WebSocket) keeps
// working - except the network globals, which are ALWAYS replaced with inert
// stubs so a smoke test can never touch the real network.

function makeStorageStub() {
  const store = new Map();
  return {
    getItem: (k) => (store.has(String(k)) ? store.get(String(k)) : null),
    setItem: (k, v) => { store.set(String(k), String(v)); },
    removeItem: (k) => { store.delete(String(k)); },
    clear: () => { store.clear(); },
    key: (i) => [...store.keys()][i] ?? null,
    get length() { return store.size; },
  };
}

function makeEventTargetStub() {
  const listeners = new Map();
  return {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      const set = listeners.get(type);
      if (set) set.delete(fn);
    },
    dispatchEvent(evt) {
      const set = listeners.get(evt && evt.type);
      if (set) [...set].forEach((fn) => fn(evt));
      return true;
    },
  };
}

function makeClassListStub() {
  const set = new Set();
  return {
    add: (...cs) => { cs.forEach((c) => set.add(c)); },
    remove: (...cs) => { cs.forEach((c) => set.delete(c)); },
    contains: (c) => set.has(c),
    toggle: (c) => { if (set.has(c)) { set.delete(c); return false; } set.add(c); return true; },
  };
}

function makeElementStub() {
  return {
    style: {},
    classList: makeClassListStub(),
    setAttribute: () => {},
    getAttribute: () => null,
    removeAttribute: () => {},
    appendChild: (child) => child,
    removeChild: (child) => child,
    insertBefore: (child) => child,
    contains: () => false,
    focus: () => {},
    blur: () => {},
    getBoundingClientRect: () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 }),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
}

function makeDocumentStub(win) {
  const et = makeEventTargetStub();
  return {
    addEventListener: et.addEventListener,
    removeEventListener: et.removeEventListener,
    dispatchEvent: et.dispatchEvent,
    defaultView: win,
    documentElement: makeElementStub(),
    head: makeElementStub(),
    body: makeElementStub(),
    hidden: false,
    visibilityState: 'visible',
    title: '',
    cookie: '',
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => makeElementStub(),
    createTextNode: (t) => ({ textContent: String(t) }),
    createEvent: () => ({ initEvent: () => {} }),
  };
}

const matchMediaStub = (query) => ({
  matches: false,
  media: String(query),
  onchange: null,
  addEventListener: () => {},
  removeEventListener: () => {},
  addListener: () => {},
  removeListener: () => {},
  dispatchEvent: () => false,
});

export function installBrowserEnvStub() {
  const g = globalThis;

  // window IS globalThis (as in a real browser), so both `window.foo` and
  // bare-global `foo` resolve to the same stub - components in this codebase
  // legitimately use both spellings (e.g. ThemeProvider guards on
  // `typeof window` then reads bare `localStorage`).
  if (typeof g.window === 'undefined') g.window = g;
  if (typeof g.self === 'undefined') g.self = g;
  if (typeof g.top === 'undefined') g.top = g.window;

  if (typeof g.addEventListener !== 'function') {
    const et = makeEventTargetStub();
    g.addEventListener = et.addEventListener;
    g.removeEventListener = et.removeEventListener;
    g.dispatchEvent = et.dispatchEvent;
  }

  if (typeof g.localStorage === 'undefined') g.localStorage = makeStorageStub();
  if (typeof g.sessionStorage === 'undefined') g.sessionStorage = makeStorageStub();
  if (typeof g.matchMedia === 'undefined') g.matchMedia = matchMediaStub;

  if (typeof g.location === 'undefined') {
    g.location = {
      href: 'http://localhost/',
      origin: 'http://localhost',
      protocol: 'http:',
      host: 'localhost',
      hostname: 'localhost',
      port: '',
      pathname: '/',
      search: '',
      hash: '',
      assign: () => {},
      replace: () => {},
      reload: () => {},
      toString: () => 'http://localhost/',
    };
  }

  if (typeof g.history === 'undefined') {
    g.history = {
      state: null,
      length: 1,
      scrollRestoration: 'auto',
      pushState: () => {},
      replaceState: () => {},
      go: () => {},
      back: () => {},
      forward: () => {},
    };
  }

  // react-router's <BrowserRouter> resolves its window via
  // `document.defaultView`, so the document stub must exist and point back at
  // the window stub for App.jsx to SSR-render with its REAL router.
  if (typeof g.document === 'undefined') g.document = makeDocumentStub(g.window);

  if (typeof g.requestAnimationFrame !== 'function') {
    g.requestAnimationFrame = (fn) => setTimeout(() => fn(Date.now()), 0);
    g.cancelAnimationFrame = (id) => clearTimeout(id);
  }
  if (typeof g.getComputedStyle !== 'function') {
    g.getComputedStyle = () => ({ getPropertyValue: () => '' });
  }
  if (typeof g.scrollY !== 'number') g.scrollY = 0;
  if (typeof g.scrollX !== 'number') g.scrollX = 0;
  if (typeof g.scrollTo !== 'function') g.scrollTo = () => {};
  if (typeof g.innerWidth !== 'number') g.innerWidth = 1280;
  if (typeof g.innerHeight !== 'number') g.innerHeight = 800;
  if (typeof g.devicePixelRatio !== 'number') g.devicePixelRatio = 1;

  if (typeof g.StorageEvent === 'undefined') {
    g.StorageEvent = class StorageEvent extends Event {
      constructor(type, init = {}) {
        super(type);
        this.key = init.key ?? null;
        this.newValue = init.newValue ?? null;
        this.oldValue = init.oldValue ?? null;
      }
    };
  }
  if (typeof g.IntersectionObserver === 'undefined') {
    g.IntersectionObserver = class IntersectionObserverStub {
      observe() {} unobserve() {} disconnect() {} takeRecords() { return []; }
    };
  }
  if (typeof g.ResizeObserver === 'undefined') {
    g.ResizeObserver = class ResizeObserverStub {
      observe() {} unobserve() {} disconnect() {}
    };
  }
  if (typeof g.MutationObserver === 'undefined') {
    g.MutationObserver = class MutationObserverStub {
      observe() {} disconnect() {} takeRecords() { return []; }
    };
  }
  if (typeof g.Image === 'undefined') {
    g.Image = class ImageStub {
      constructor() { this.style = {}; }
      addEventListener() {}
      removeEventListener() {}
    };
  }
  if (typeof g.Audio === 'undefined') {
    g.Audio = class AudioStub {
      play() { return Promise.resolve(); }
      pause() {}
      addEventListener() {}
      removeEventListener() {}
    };
  }

  // ── Network boundary: ALWAYS inert. A smoke test must never hit the real
  // network, and node's real fetch/WebSocket would try to. fetch resolves an
  // honest "nothing here" response (ok:false) instead of rejecting, so
  // fire-and-forget loaders settle quietly.
  const inertResponse = {
    ok: false,
    status: 0,
    statusText: 'smoke-stub',
    headers: { get: () => null },
    json: () => Promise.resolve(null),
    text: () => Promise.resolve(''),
    arrayBuffer: () => Promise.resolve(new ArrayBuffer(0)),
  };
  g.fetch = () => Promise.resolve({ ...inertResponse });
  g.WebSocket = class WebSocketStub {
    constructor() { this.readyState = 3; }
    addEventListener() {}
    removeEventListener() {}
    send() {}
    close() {}
  };
  g.XMLHttpRequest = class XMLHttpRequestStub {
    open() {} send() {} abort() {} setRequestHeader() {}
    addEventListener() {} removeEventListener() {}
  };
}
