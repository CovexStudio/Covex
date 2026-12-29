#!/usr/bin/env node
// measure-asset-graph.mjs - measure what the browser actually loads, executes and connects to
// on EVERY page the site serves, so a Content-Security-Policy can be derived from a measurement
// instead of from somebody's memory of the site. Phase 0 of the CSP track: this script changes
// no served bytes and sets no policy. It observes.
//
// WHAT IS MEASURED, per page (routes from the router, static pages from the built artifact, and
// a few named variants such as the light theme and a creator-authored covenant page):
//   * every request the page's OWN documents make (the top frame, same-origin frames, and
//     srcdoc frames, which inherit the page's policy), as a set of origin x resource type;
//     requests made INSIDE a third-party frame are recorded separately, because the page's
//     policy does not govern them (only the frame's own origin, under frame-src, is a subject);
//   * every websocket the page opens (taken from the interception handler, never from the
//     "websocket" event, which does not fire for a socket the harness closes);
//   * every inline script and style in the served DOM with the hash a policy would carry
//     (sha256 over the element's text content, which is post-parser and therefore newline
//     normalized), cross-checked against the same hash computed from the artifact's bytes;
//   * every violation a STRICT PROBE POLICY reports. The probe is a
//     Content-Security-Policy-Report-Only header the harness adds to the document response
// (nothing is served differently to anyone else): `default-src 'self'` with every fetch
//     directive pinned to 'self'. Chromium then reports, from every frame including srcdoc,
// exactly what such a policy would block: inline scripts, handler attributes, style
// attributes written from markup, data: images, wasm compilation, blob: imports. That is the
//     browser's own verdict, not a proxy for it. Style writes through the CSSOM (what React and
// the animation library do) are NOT reported, and rightly so: CSP does not govern them.
// * WebAssembly compilation and blob: URL creation, hooked before any page script runs;
//   * handler attributes and markup-written style attributes, hooked at setAttribute/innerHTML.
//
// TWO TARGETS.
//   --target local        (default) serves the built artifact (frontend/dist) with Vite's
//                         in-process preview server on an ephemeral port, with the same
//                         stubbed backend and the same money guard the browser test harness
// uses. Every third-party request is ABORTED and recorded: the attempt
//                         is what a policy governs, and aborting keeps the run hermetic and
//                         deterministic (a third party's answer can never change the document).
//                         This is the document the drift gate byte-compares.
//   --target production   drives a deployed site READ-ONLY (--base-url is required and has no
//                         default). Fatal verdicts from the money guard abort the request AND
//                         fail the run; reads of live chain hosts are aborted (recorded) so a
//                         measurement never fans out onto a public indexer; other external
//                         reads (a font stylesheet and the font files behind it) are allowed so
//                         transitive loads are observed; third-party frames are never loaded.
//
// DETERMINISM. Same-origin URLs are recorded as the token `self`, never with a host or port.
// Every browser context is pinned (device, locale, timezone, color scheme, reduced motion,
// service workers blocked, theme and consent seeded). The wait after load is a quiescence
// predicate with a hard cap, not a fixed sleep: the page's own idle callback has fired, at
// least 3.6 s have passed (the error collector in index.html arms a 3 s timer), no request
// has started for 1.5 s, and no style attribute has mutated for 1 s. Everything that is a
// COUNT or a TIMING lives in the `observed` section, which the gate ignores; everything the
// gate compares is a SET in `canonical`.
//
// NO LITERAL ORIGIN, HOSTNAME OR ROUTE PATH LIVES IN THIS FILE. The gate extracts every origin
// and route the committed document records and fails if one appears here as a quoted string:
// the routes come from the router, the samples come from the fixtures or the live API, the
// production base comes from the command line.
//
// EXIT CODES (the check rule: "cannot verify" is never a pass)
//   0  the document was written
//   1  a read-only breach in production mode (something tried to write; it was blocked)
// 2 cannot verify: no browser, no dist, a VITE_* variable set in local mode, zero pages,
//      a page that could not be loaded, the budget exceeded, or the DOM hashes disagreeing
//      with the artifact in local mode
//
//   node scripts/measure-asset-graph.mjs [--target local|production] [--base-url URL]
//        [--out FILE] [--root DIR] [--dist DIR] [--static-only] [--only key,key]
//        [--concurrency N] [--budget-ms N] [--page-timeout-ms N]
//   node scripts/measure-asset-graph.mjs --render OUT.md --local L.json [--production P.json]

import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium, devices } from '@playwright/test';
import { preview } from 'vite';
import { classifyRequest, FATAL_VERDICTS } from '../e2e/fixtures/moneyGuard.js';
import { STUB_COVENANT, STUB_CUSTOM_UI_COVENANT, stubBackend } from '../e2e/fixtures/apiStubs.js';
import { readRouterRoutes } from './asset-graph-routes.mjs';
import {
  SELF,
  byteOrder,
  cspSha256,
  inventoryEdgeHeaders,
  parseHtmlSurfaces,
  scanStatic,
  scriptTypeExecutes,
  sortedUnique,
  sortedUniqueObjects,
  stableStringify,
  toPosix,
  walkFiles,
} from './asset-graph-static.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const FRONTEND = resolve(HERE, '..');
const require = createRequire(import.meta.url);

const SCHEMA = 'covex-asset-graph/1';

// The strict probe. Every fetch directive pinned to 'self', nothing inline, nothing eval-like.
// It is a MEASURING INSTRUMENT, deliberately stricter than any policy that will ship, so that
// every relaxation a real policy needs shows up as a recorded violation with its directive.
const PROBE_POLICY =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; " +
  "connect-src 'self'; frame-src 'self'; worker-src 'self'; media-src 'self'; manifest-src 'self'; " +
  "object-src 'none'; base-uri 'self'; form-action 'self'";

// Playwright resource types -> the CSP directive that governs the load from a page's own frames.
const DIRECTIVE_BY_TYPE = {
  document: 'frame-src', // only ever a CHILD document here; the top document is not a subject
  script: 'script-src',
  stylesheet: 'style-src',
  image: 'img-src',
  font: 'font-src',
  media: 'media-src',
  manifest: 'manifest-src',
  fetch: 'connect-src',
  xhr: 'connect-src',
  eventsource: 'connect-src',
  websocket: 'connect-src',
  ping: 'connect-src',
  texttrack: 'media-src',
  other: 'connect-src',
};

// ---- CLI -------------------------------------------------------------------------------------

function parseArgs(argv) {
  const a = {
    target: 'local',
    baseUrl: null,
    out: null,
    root: resolve(FRONTEND, '..'),
    dist: null,
    staticOnly: false,
    only: null,
    concurrency: 4,
    budgetMs: 8 * 60 * 1000,
    pageTimeoutMs: 45 * 1000,
    render: null,
    localDoc: null,
    productionDoc: null,
    probe: true,
    // --candidate FILE: instead of the strict probe, attach the report-only policy a header
    // source module renders for each page's variant (its reportOnlyCsp and variantForPath).
    // The violations the browser then reports are exactly what that candidate would block.
    candidate: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const k = argv[i];
    const v = argv[i + 1];
    switch (k) {
      case '--target': a.target = v; i += 1; break;
      case '--base-url': a.baseUrl = v; i += 1; break;
      case '--out': a.out = v; i += 1; break;
      case '--root': a.root = resolve(v); i += 1; break;
      case '--dist': a.dist = resolve(v); i += 1; break;
      case '--static-only': a.staticOnly = true; break;
      case '--no-probe': a.probe = false; break;
      case '--candidate': a.candidate = v; i += 1; break;
      case '--only': a.only = v.split(',').map((s) => s.trim()).filter(Boolean); i += 1; break;
      case '--concurrency': a.concurrency = Math.max(1, Number(v) || 4); i += 1; break;
      case '--budget-ms': a.budgetMs = Number(v) || a.budgetMs; i += 1; break;
      case '--page-timeout-ms': a.pageTimeoutMs = Number(v) || a.pageTimeoutMs; i += 1; break;
      case '--render': a.render = v; i += 1; break;
      case '--local': a.localDoc = v; i += 1; break;
      case '--production': a.productionDoc = v; i += 1; break;
      default:
        cannot(`unknown argument ${k}`);
    }
  }
  if (!a.dist) a.dist = join(a.root, 'frontend', 'dist');
  return a;
}

function cannot(msg) {
  process.stderr.write(`CANNOT VERIFY: ${msg}\n`);
  process.exit(2);
}

function log(msg) {
  process.stderr.write(`${msg}\n`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- URL normalization ---------------------------------------------------------------------

function originOf(url) {
  try {
    const u = new URL(url);
    if (u.protocol === 'data:' || u.protocol === 'blob:' || u.protocol === 'about:') return u.protocol;
    return u.origin;
  } catch {
    return 'unparseable';
  }
}

/** The set of origins that count as the page itself: the base over http(s) and over ws(s). */
function selfOrigins(baseUrl) {
  const u = new URL(baseUrl);
  const wsProto = u.protocol === 'https:' ? 'wss:' : 'ws:';
  return new Set([u.origin, `${wsProto}//${u.host}`]);
}

function normalizeOrigin(url, selves) {
  const o = originOf(url);
  return selves.has(o) ? SELF : o;
}

// ---- the in-page instrument ----------------------------------------------------------------

/**
 * Runs in EVERY frame before any page script. Seeds the persisted state a returning visitor
 * has, then hooks the APIs whose use decides a directive value and forwards every observation
 * to the harness through the exposed binding. Records only names, hashes and stacks: never a
 * page's text, never the bytes handed to a compiler.
 */
function initScript(cfg) {
  try {
    localStorage.setItem('covex-theme', cfg.theme);
    localStorage.setItem('covex_terms_accepted', '1');
    // The first-run screen is a one-time acknowledgment. The measurement is of
    // the app behind it, the same way a returning visitor sees every route.
    localStorage.setItem('covex.welcome.v1', JSON.stringify({
      terms: '1.3',
      risk: '1.3',
      privacyAck: '1.3',
      acceptedAt: '2026-09-21T00:00:00.000Z',
    }));
    if (cfg.network) localStorage.setItem('kaspaNetwork', cfg.network);
  } catch {
    /* opaque-origin frames have no storage; nothing to seed there */
  }
  const send = (rec) => {
    try {
      window.__agRecord(rec);
    } catch {
      /* binding absent: never break the page */
    }
  };
  const top3 = () => String(new Error().stack || '').split('\n').slice(2, 5).map((s) => s.trim()).join(' | ');

  document.addEventListener(
    'securitypolicyviolation',
    (e) => {
      send({
        kind: 'csp',
        directive: e.effectiveDirective || e.violatedDirective || '',
        blocked: e.blockedURI || '',
        disposition: e.disposition || '',
        source: e.sourceFile || '',
        line: e.lineNumber || 0,
      });
    },
    true,
  );

  const W = window.WebAssembly;
  if (W) {
    for (const name of ['compile', 'compileStreaming', 'instantiate', 'instantiateStreaming']) {
      const orig = W[name];
      if (typeof orig !== 'function') continue;
      W[name] = function hooked(...args) {
        send({ kind: 'wasm', api: name, stack: top3() });
        return orig.apply(this, args);
      };
    }
    const OrigModule = W.Module;
    if (typeof OrigModule === 'function') {
      const Hooked = function Module(...args) {
        send({ kind: 'wasm', api: 'Module', stack: top3() });
        return new OrigModule(...args);
      };
      Hooked.prototype = OrigModule.prototype;
      Object.setPrototypeOf(Hooked, OrigModule);
      for (const k of ['validate', 'exports', 'imports', 'customSections']) {
        if (typeof OrigModule[k] === 'function') Hooked[k] = OrigModule[k].bind(OrigModule);
      }
      W.Module = Hooked;
    }
  }

  const origCreate = URL.createObjectURL;
  if (typeof origCreate === 'function') {
    URL.createObjectURL = function hooked(obj) {
      send({ kind: 'blob', mime: (obj && obj.type) || '', stack: top3() });
      return origCreate.call(URL, obj);
    };
  }

  const origSet = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function hooked(name, value) {
    const n = String(name).toLowerCase();
    if (n === 'style') send({ kind: 'style-attr-write', tag: this.tagName.toLowerCase() });
    else if (/^on[a-z]+$/.test(n)) send({ kind: 'handler-attr-write', tag: this.tagName.toLowerCase(), attr: n });
    return origSet.call(this, name, value);
  };
  const desc = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
  if (desc && desc.set) {
    Object.defineProperty(Element.prototype, 'innerHTML', {
      ...desc,
      set(v) {
        const s = String(v);
        const handlers = (s.match(/\bon[a-z]+\s*=/gi) || []).map((x) => x.replace(/\s*=$/, '').toLowerCase());
        if (/\bstyle\s*=/i.test(s) || handlers.length) {
          send({ kind: 'markup-write', tag: this.tagName.toLowerCase(), style: /\bstyle\s*=/i.test(s), handlers });
        }
        return desc.set.call(this, v);
      },
    });
  }

  // Script elements that arrive AFTER parsing: a parser-inserted script is already in the
  // census, a script inserted by code later is what a policy author cannot see from the HTML.
  new MutationObserver((muts) => {
    for (const m of muts) {
      for (const n of m.addedNodes) {
        if (n.nodeType === 1 && n.tagName === 'SCRIPT') {
          send({ kind: 'script-inserted', src: n.src || '', type: n.type || '', inline: !n.src, late: document.readyState !== 'loading' });
        }
      }
    }
  }).observe(document, { childList: true, subtree: true });

  // Minted once per DOCUMENT: this init script runs on every new document and never on a
  // same-document URL change, so a change in this value is the one reliable sign that the page
  // replaced itself (window.location.replace, a full navigation) rather than merely rewriting
  // its URL (router replace, hash). The settle loop keys on it.
  window.__agDocId = Date.now().toString(36) + Math.random().toString(36).slice(2);
  window.__agIdle = false;
  const go = () => {
    window.__agIdle = true;
  };
  if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(go, { timeout: 2500 });
  else setTimeout(go, 600);
  window.__agLastStyleMutation = performance.now();
  new MutationObserver(() => {
    window.__agLastStyleMutation = performance.now();
  }).observe(document, { attributes: true, attributeFilter: ['style'], subtree: true });
  // Element INSERTIONS are a separate clock from style mutations. A lazily mounted iframe (the
  // DAG background mounts after its own idle callback plus a cross-fade) is a childList mutation,
  // invisible to the style observer above, so a census taken as soon as styles went quiet could
  // miss it on a slow host and record a frame origin as absent that a fast host records as
  // present. Stamping insertions of every element that can carry a governed load lets the settle
  // loop wait for the DOM to be quiet on both axes, with no knowledge of any particular page.
  window.__agLastDomMutation = performance.now();
  const LOADERS = new Set(['IFRAME', 'SCRIPT', 'LINK', 'IMG', 'OBJECT', 'EMBED', 'VIDEO', 'AUDIO', 'SOURCE']);
  new MutationObserver((muts) => {
    for (const m of muts) {
      for (const n of m.addedNodes) {
        if (n.nodeType !== 1) continue;
        if (LOADERS.has(n.tagName) || (n.querySelector && n.querySelector('iframe,script,link,img,object,embed,video,audio,source'))) {
          window.__agLastDomMutation = performance.now();
          break;
        }
      }
    }
  }).observe(document, { childList: true, subtree: true });
}

/** The DOM census of one frame. Hashes are computed in the frame, over textContent. */
async function probeFrame() {
  const enc = new TextEncoder();
  const subtle = (globalThis.crypto && globalThis.crypto.subtle) || null;
  const digest = async (text) => {
    if (!subtle) return null;
    const buf = await subtle.digest('SHA-256', enc.encode(text));
    let bin = '';
    for (const b of new Uint8Array(buf)) bin += String.fromCharCode(b);
    return 'sha256-' + btoa(bin);
  };
  const executes = (type) => {
    const t = String(type || '').trim().toLowerCase();
    if (t === '' || t === 'module' || t === 'importmap') return true;
    return /^(text|application)\/(x-)?(javascript|ecmascript|jscript)$|^text\/(livescript|x-ecmascript|x-javascript)$|^application\/x-ecmascript$|^text\/javascript1\.[0-5]$/.test(t);
  };
  const scripts = [];
  for (const s of document.scripts) {
    if (s.src) {
      scripts.push({ inline: false, src: s.src, type: s.type || '' });
      continue;
    }
    const type = s.type || '';
    const text = s.textContent || '';
    const executable = executes(type);
    scripts.push({
      inline: true,
      type,
      executable,
      bytes: enc.encode(text).length,
      sha256: executable ? await digest(text) : null,
      // Only when no digest is possible AND the text is small: the harness hashes it itself.
      text: !subtle && executable && text.length < 200000 ? text : null,
    });
  }
  const styles = [];
  for (const st of document.querySelectorAll('style')) {
    const text = st.textContent || '';
    styles.push({ bytes: enc.encode(text).length, sha256: await digest(text), text: !subtle && text.length < 200000 ? text : null });
  }
  const handlers = [];
  for (const el of document.querySelectorAll('*')) {
    for (const a of el.attributes) {
      if (/^on[a-z]+$/i.test(a.name)) handlers.push({ tag: el.tagName.toLowerCase(), attr: a.name.toLowerCase() });
    }
  }
  const javascriptHrefs = [...document.querySelectorAll('[href]')].some((el) => /^\s*javascript:/i.test(el.getAttribute('href') || ''));
  const iframes = [...document.querySelectorAll('iframe')].map((f) => ({ src: f.getAttribute('src') || '', srcdoc: f.hasAttribute('srcdoc') }));
  const main = document.querySelector('#main-content');
  const bodyText = ((main || document.body || {}).innerText || '').slice(0, 6000);
  return {
    scripts,
    styles,
    handlers,
    javascriptHrefs,
    iframes,
    styleAttrCount: document.querySelectorAll('[style]').length,
    appShell: !!main,
    bodyEmpty: !document.body || document.body.children.length === 0,
    notFound: /\b404\b|not found/i.test(bodyText),
    creatorScriptRan: !!(document.body && document.body.dataset && document.body.dataset.creatorScript === 'ran'),
  };
}

// ---- the page list -------------------------------------------------------------------------

function fillParams(routePath, samples) {
  if (routePath === '*') return '/__asset-graph-no-such-route__';
  return routePath.replace(/:([a-zA-Z]+)/g, (_, name) => {
    if (name === 'id') return encodeURIComponent(samples.covenantId);
    if (name === 'addr') return samples.address;
    return encodeURIComponent(samples.covenantId);
  });
}

function buildPages({ routes, dist, samples, target }) {
  const pages = [];
  for (const r of routes) {
    pages.push({ key: r.path, kind: 'route', url: fillParams(r.path, samples), router: r, theme: 'dark', device: 'desktop' });
  }
  // Static pages: everything the artifact serves as HTML except the SPA shell itself.
  for (const file of walkFiles(dist, (p) => /\.html$/i.test(p))) {
    const rel = toPosix(relative(dist, file));
    if (rel === 'index.html') continue;
    pages.push({ key: '/' + rel, kind: 'static', url: '/' + rel, router: null, theme: 'dark', device: 'desktop' });
  }
  // Variants: the same route under a different theme, viewport, or sample. Recorded beside the
  // routes, never counted as coverage, and asserted against the default pass where it matters.
  const home = routes.find((r) => r.path === '/');
  if (home) {
    pages.push({ key: '/#theme=light', kind: 'variant', url: '/', router: home, theme: 'light', device: 'desktop', variantOf: '/' });
    pages.push({ key: '/#viewport=mobile', kind: 'variant', url: '/', router: home, theme: 'dark', device: 'mobile', variantOf: '/' });
  }
  const covenantRoute = routes.find((r) => /^\/[a-z]+\/:id$/.test(r.path) && !r.redirect);
  if (covenantRoute && samples.creatorPageId) {
    pages.push({
      key: `${covenantRoute.path}#creator-page`,
      kind: 'variant',
      url: fillParams(covenantRoute.path, { ...samples, covenantId: samples.creatorPageId }),
      router: covenantRoute,
      theme: 'dark',
      device: 'desktop',
      variantOf: covenantRoute.path,
    });
  }
  if (covenantRoute && samples.designedPageId) {
    pages.push({
      key: `${covenantRoute.path}#designed-page`,
      kind: 'variant',
      url: fillParams(covenantRoute.path, { ...samples, covenantId: samples.designedPageId }),
      router: covenantRoute,
      theme: 'dark',
      device: 'desktop',
      variantOf: covenantRoute.path,
    });
  }
  if (covenantRoute && target === 'production') {
    // The unfurl document: what a link-preview fetcher receives for a covenant page. Served by
    // the edge to a bot user agent, under the same policy, with its own inline script. It is
    // FETCHED, not driven: its script redirects to the canonical URL, which a JS-executing
    // client with the same user agent is served the unfurl document for again, without end.
    // No real fetcher executes it, so the loop is theirs to know about and not this run's to
    // sit in.
    pages.push({
      key: `${covenantRoute.path}#unfurl`,
      kind: 'variant',
      url: fillParams(covenantRoute.path, samples),
      router: covenantRoute,
      theme: 'dark',
      device: 'desktop',
      userAgent: 'Twitterbot/1.0',
      fetchOnly: true,
      variantOf: covenantRoute.path,
    });
  }
  return pages;
}

// ---- production samples ----------------------------------------------------------------------

async function productionSamples(baseUrl) {
  const get = async (path) => {
    const res = await fetch(baseUrl + path, { method: 'GET', headers: { accept: 'application/json' } });
    if (res.headers.get('cf-mitigated')) cannot(`the edge answered ${path} with a challenge (cf-mitigated), so the measurement would grade a challenge page`);
    if (!res.ok) throw new Error(`${path} -> HTTP ${res.status}`);
    return res.json();
  };
  let info;
  try {
    info = await get('/build-info.json');
  } catch (e) {
    cannot(`could not read the provenance stamp of the deployed site (${e.message})`);
  }
  if (!info || typeof info.commit !== 'string') cannot('the deployed provenance stamp carries no commit field');
  const samples = { productionCommit: info.commit, covenantId: null, address: null, creatorPageId: null, designedPageId: null, pagesScanned: 0 };
  // Read-only paging for one covenant of each surface variant. Bounded: four pages of fifty.
  for (let offset = 0; offset < 200; offset += 50) {
    let body;
    try {
      body = await get(`/api/covenants?limit=50&offset=${offset}`);
    } catch (e) {
      if (offset === 0) cannot(`could not list covenants on the deployed site (${e.message})`);
      break;
    }
    const list = Array.isArray(body && body.covenants) ? body.covenants : [];
    samples.pagesScanned += 1;
    for (const c of list) {
      if (!c || typeof c.tx_id !== 'string') continue;
      if (!samples.covenantId) {
        samples.covenantId = c.tx_id;
        samples.address = typeof c.address === 'string' ? c.address : null;
      }
      if (!samples.creatorPageId && c.custom_ui_source === 'creator' && typeof c.custom_ui_html === 'string' && c.custom_ui_html.length > 10) {
        samples.creatorPageId = c.tx_id;
      }
      const puck = c.custom_ui_config && c.custom_ui_config.puck_data && c.custom_ui_config.puck_data.content;
      if (!samples.designedPageId && Array.isArray(puck) && puck.length > 0) samples.designedPageId = c.tx_id;
    }
    if (samples.covenantId && samples.creatorPageId && samples.designedPageId) break;
    if (list.length < 50) break;
  }
  if (!samples.covenantId) cannot('the deployed site listed no covenant, so no parameterized route can be filled');
  if (!samples.address) samples.address = samples.covenantId;
  return samples;
}

// ---- measuring one page ----------------------------------------------------------------------

/**
 * A document that is fetched rather than driven: one GET with the given user agent, parsed
 * from its bytes. Produces the same result shape as measurePage with an empty request log, so
 * the record builder treats it like any other page whose only content is its own HTML.
 */
async function fetchDocument(spec, ctx) {
  const { baseUrl, selves } = ctx;
  const t0 = Date.now();
  const result = { key: spec.key, ok: false, error: null, records: [], requests: [], websockets: [], consoleHashes: [], consoleMessages: { reportOnly: 0, error: 0, samples: [] }, violations: [], documentResponse: null, fetched: true };
  try {
    const res = await fetch(new URL(spec.url, baseUrl).href, { method: 'GET', headers: { 'user-agent': spec.userAgent || 'asset-graph-measurement' }, redirect: 'manual' });
    const html = await res.text();
    const surfaces = parseHtmlSurfaces(html);
    result.documentResponse = {
      status: res.status,
      csp: res.headers.get('content-security-policy'),
      csp_report_only: res.headers.get('content-security-policy-report-only'),
      server: res.headers.get('server'),
      url: res.url,
    };
    result.finalUrl = res.url;
    result.frames = [{
      tag: 'top',
      census: {
        scripts: surfaces.inline_scripts.map((s) => ({ inline: true, type: s.type, executable: s.executable, bytes: s.bytes, sha256: s.sha256, text: null })).concat(surfaces.external_scripts.map((src) => ({ inline: false, src, type: '' }))),
        styles: surfaces.inline_styles.map((s) => ({ bytes: s.bytes, sha256: s.sha256, text: null })),
        handlers: surfaces.event_handler_attributes,
        javascriptHrefs: surfaces.javascript_hrefs,
        iframes: surfaces.iframe_srcs.map((src) => ({ src, srcdoc: false })),
        styleAttrCount: surfaces.style_attributes.length,
        appShell: false,
        bodyEmpty: !/<body[\s\S]*?<\/body>/i.test(html) || html.length < 64,
        notFound: false,
        creatorScriptRan: false,
      },
    }];
    // The document itself, so the evidence floors see a loaded page of its own origin.
    result.requests.push({ url: new URL(spec.url, baseUrl).href, type: 'document', method: 'GET', frame: 'top' });
    for (const src of surfaces.external_scripts) result.requests.push({ url: new URL(src, baseUrl).href, type: 'script', method: 'GET', frame: 'top' });
    for (const href of surfaces.stylesheet_links) result.requests.push({ url: new URL(href, baseUrl).href, type: 'stylesheet', method: 'GET', frame: 'top' });
    result.ok = res.status >= 200 && res.status < 400;
    if (!result.ok) result.error = `HTTP ${res.status}`;
    void selves;
  } catch (e) {
    result.error = e && e.message ? e.message : String(e);
  }
  result.elapsedMs = Date.now() - t0;
  result.settleMs = 0;
  return result;
}

async function measurePage(browser, spec, ctx) {
  const { target, baseUrl, selves, pageTimeoutMs, expectWasm, probe, candidate } = ctx;
  const device = spec.device === 'mobile' ? devices['Pixel 7'] : devices['Desktop Chrome'];
  const context = await browser.newContext({
    ...device,
    ...(spec.userAgent ? { userAgent: spec.userAgent } : {}),
    baseURL: baseUrl,
    locale: 'en-US',
    timezoneId: 'UTC',
    colorScheme: 'dark',
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
    ignoreHTTPSErrors: false,
  });
  const records = [];
  const requests = [];
  const websockets = [];
  const consoleHashes = new Set();
  const consoleMessages = { reportOnly: 0, error: 0, samples: [] };
  const violations = [];
  const t0 = Date.now();
  let lastRequestAt = Date.now();
  let documentResponse = null;
  let frameTagOf;

  await context.addInitScript(initScript, { theme: spec.theme, network: STUB_COVENANT.network });
  await context.exposeBinding('__agRecord', (source, rec) => {
    records.push({ ...rec, frame: frameTagOf(source.frame) });
  });
  const page = await context.newPage();
  frameTagOf = (frame) => {
    if (!frame) return 'unknown';
    if (frame === page.mainFrame()) return 'top';
    const url = frame.url() || '';
    if (url.startsWith('about:srcdoc')) return 'srcdoc';
    try {
      if (new URL(url).pathname === '/creator-frame.html') return 'creator-frame';
    } catch {
      /* an unparseable frame url is classified below */
    }
    const o = originOf(url);
    if (selves.has(o)) return 'same-origin-frame';
    if (url === '' || url === 'about:blank') {
      // A frame still navigating: attribute by its parent chain, which is what the browser does
      // for an initial about:blank document.
      let p = frame.parentFrame();
      while (p && p !== page.mainFrame()) p = p.parentFrame();
      return 'child-frame';
    }
    return `cross-origin-frame:${o}`;
  };

  page.on('console', (msg) => {
    const text = msg.text();
    if (/\[Report Only\]/.test(text)) {
      consoleMessages.reportOnly += 1;
      for (const m of text.matchAll(/sha256-[A-Za-z0-9+/=]+/g)) consoleHashes.add(m[0]);
    }
    if (msg.type() === 'error') {
      consoleMessages.error += 1;
      // A few bounded samples so a red run can be read; never a page's own text.
      if (consoleMessages.samples.length < 5) consoleMessages.samples.push(text.replace(/https?:\/\/[^\s"']+/g, '<url>').slice(0, 160));
    }
  });
  // A fast document replacement can finish before the first evaluate()
  // reads its token. Partition requests on the committed top-level
  // navigation, before any destination code can run. Hash changes and
  // history.replaceState have no document request and stay together.
  const replacedDocuments = [];
  let activeDocument = null, nextDocument = null;
  page.on('framenavigated', frame => {
    if (frame !== page.mainFrame() || !nextDocument) return;
    if (activeDocument) {
      const earlier = requests.filter(r => r !== nextDocument);
      replacedDocuments.push({
        url: activeDocument.url,
        distinct_requests: sortedUnique(earlier.map(r => `${r.method} ${r.type} ${r.url}`)),
        request_count: earlier.length,
        probe_violation_count: records.filter(r => r.kind === 'csp').length,
        websocket_count: websockets.length,
        browser_reported_hashes: sortedUnique([...consoleHashes]),
      });
      requests.splice(0, requests.length, nextDocument);
      records.length = 0;
      websockets.length = 0;
      consoleHashes.clear();
    }
    activeDocument = nextDocument;
    nextDocument = null;
  });
  page.on('request', (req) => {
    lastRequestAt = Date.now();
    let frame = null;
    try {
      frame = req.frame();
    } catch {
      frame = null;
    }
    const row = { url: req.url(), type: req.resourceType(), method: req.method(), frame: frame ? frameTagOf(frame) : 'worker' };
    requests.push(row);
    if (row.frame === 'top' && row.type === 'document' && req.isNavigationRequest()) nextDocument = row;
  });

  await page.route('**/*', async (route) => {
    const req = route.request();
    const url = req.url();
    let frame = null;
    try {
      frame = req.frame();
    } catch {
      frame = null;
    }
    const tag = frame ? frameTagOf(frame) : 'worker';
    const type = req.resourceType();
    const verdict = classifyRequest(url, req.method(), { allowOrigins: [baseUrl] });
    if (FATAL_VERDICTS.has(verdict.verdict)) {
      // A write the page attempted in read-only mode is BLOCKED and recorded: the attempt is a
      // fact about the page (a covenant page posts its redeem script to the decoder), the
      // block is what keeps this measurement read-only. A value-moving or live-node write is
      // a different matter and fails the run.
      const fatal = verdict.verdict !== 'write';
      violations.push({ verdict: verdict.verdict, reason: verdict.reason, url, method: req.method(), fatal });
      await route.abort('blockedbyclient');
      return;
    }
    // The page's own document: fetch it and hand it back with the probe attached.
    if (type === 'document' && tag === 'top') {
      if (verdict.verdict !== 'allow') {
        await route.abort('blockedbyclient');
        return;
      }
      try {
        const res = await route.fetch({maxRedirects: 0});
        const headers = { ...res.headers() };
        delete headers['content-encoding'];
        delete headers['content-length'];
        delete headers['transfer-encoding'];
        const served = res.headers()['content-security-policy-report-only'] || null;
        // With the probe, the harness policy is added beside whatever the site serves and the
        // violations are the union. Without it (--no-probe) the served report-only policy, if
        // any, is the only reporter: that run answers "what would the SITE'S OWN candidate
        // policy block", which is the phase 3 question.
        // With --candidate the policy a header source renders for this page's variant REPLACES
        // whatever is served, so the browser reports exactly what THAT candidate would block.
        if (candidate) {
          headers['content-security-policy-report-only'] = candidate.reportOnlyCsp(candidate.variantForPath(new URL(url).pathname));
        } else if (probe) headers['content-security-policy-report-only'] = served ? `${served}, ${PROBE_POLICY}` : PROBE_POLICY;
        documentResponse = {
          status: res.status(),
          csp: res.headers()['content-security-policy'] || null,
          csp_report_only: served,
          server: res.headers()['server'] || null,
          url: res.url(),
        };
        await route.fulfill({ response: res, headers });
      } catch (e) {
        documentResponse = { status: 0, csp: null, server: null, url, error: e.message };
        await route.abort('failed');
      }
      return;
    }
    // The creator runner is a first-party child document. Creator HTML is installed into
    // it after load, so the measurement has to fetch this one child document. Every other
    // child document stays unloaded: its origin is the frame-src fact, and a third-party
    // frame is never rendered.
    let requestPath = '';
    try { requestPath = new URL(url).pathname; } catch { requestPath = ''; }
    if (verdict.verdict === "allow" && type === "document" && requestPath === '/creator-frame.html') {
      try {
        const res = await route.fetch({maxRedirects: 0});
        const headers = { ...res.headers() };
        delete headers['content-encoding'];
        delete headers['content-length'];
        delete headers['transfer-encoding'];
        const served = res.headers()['content-security-policy-report-only'] || null;
        if (candidate) {
          headers['content-security-policy-report-only'] = candidate.reportOnlyCsp('creator');
        } else if (probe) {
          headers['content-security-policy-report-only'] = served ? `${served}, ${PROBE_POLICY}` : PROBE_POLICY;
        }
        await route.fulfill({ response: res, headers });
      } catch {
        await route.abort('failed');
      }
      return;
    }
    if (type === 'document') {
      await route.abort('blockedbyclient');
      return;
    }
    // Anything initiated inside a third-party frame is not governed by this page's policy.
    // The runner's own script is first-party and has to load while the frame url is still
    // about:blank, which classifies as child-frame.
    const creatorRunnerAsset = requestPath === '/creator-frame.html' || requestPath === '/creator-frame.js';
    if ((tag.startsWith('cross-origin-frame') || tag === 'child-frame') && !creatorRunnerAsset) {
      await route.abort('blockedbyclient');
      return;
    }
    if (target === 'local') {
      if (verdict.verdict === 'allow') await route.continue();
      else await route.abort('blockedbyclient');
      return;
    }
    // Record off-origin attempts but never let the census contact those services.
    if (verdict.verdict === 'live-node') await route.abort('blockedbyclient');
    else await route.continue();
  });
  if (target === 'local') {
    // Registered AFTER the recorder so they run FIRST (Playwright runs the last-registered
    // handler first): the stubbed backend answers /api before the recorder ever sees it.
    await stubBackend(page, baseUrl);
    // Use a blank profile. No extension, wallet account or provider is installed.
  }
  await page.routeWebSocket('**/*', (ws) => {
    let tag = 'top';
    try {
      tag = frameTagOf(ws.page ? ws.page().mainFrame() : null);
    } catch {
      tag = 'top';
    }
    websockets.push({ url: ws.url(), frame: tag });
    ws.close({ code: 1008, reason: 'asset-graph measurement records sockets and never connects them' });
  });

  const result = { key: spec.key, ok: false, error: null };
  try {
    const nav = await page.goto(spec.url, { waitUntil: 'load', timeout: pageTimeoutMs });
    let loadAt = Date.now();
    const gotoAt = loadAt;
    let settlingDoc = await page.evaluate(() => window.__agDocId).catch(() => null);
    // A token that cannot be read is not 'unchanged': the only thing that makes it unreadable is
    // a document being replaced under the evaluate. Remembered so the reconciliation below runs.
    let sawUnreadable = settlingDoc === null;
    if (!documentResponse && nav) documentResponse = { status: nav.status(), csp: null, server: null, url: nav.url() };
    await page.waitForFunction(() => window.__agIdle === true, null, { timeout: 4000 }).catch(() => {});
    // Wait for the app shell to MOUNT, not merely for time to pass. The evidence floor below
    // reports `the app shell did not mount` from `#main-content` being absent at census time,
    // so the generator waits for that same element on exactly the pages the floor judges. A
    // fixed floor measures the machine: under a concurrent backend build a page that renders
    // fine was recorded as never having mounted, failing a land whose tree was healthy.
    // Static pages and the fetched unfurl document have no shell by design and are skipped.
    if (spec.kind === 'route' || spec.kind === 'variant') {
      await page
        .waitForFunction(() => !!document.querySelector('#main-content'), null, { timeout: 8000 })
        .catch(() => {});
    }
    const since = () => Date.now() - loadAt;
    if (since() < 3600) await sleep(3600 - since());
    const cap = expectWasm ? 30000 : 12000;
    // The cap is measured from the ORIGINAL goto, so a page that keeps navigating cannot hold
    // the loop forever; the floor and the quiet clocks restart per document.
    while (Date.now() - gotoAt < cap) {
      // A document REPLACEMENT mid-settle (e.g. /tool does window.location.replace in a useEffect
      // right after mount) is detected by the per-document token, never by the URL: routes that
      // rewrite their URL in place are still the same document and must not be restarted.
      const nowDoc = await page.evaluate(() => window.__agDocId).catch(() => null);
      if (nowDoc === null) sawUnreadable = true;
      if (nowDoc && settlingDoc && nowDoc !== settlingDoc) {
        settlingDoc = nowDoc;
        // The navigation listener has already separated the two documents.
        // Keep requests made by the destination before this polling tick.
        await page.waitForLoadState('load', { timeout: 4000 }).catch(() => {});
        await page.waitForFunction(() => window.__agIdle === true, null, { timeout: 4000 }).catch(() => {});
        loadAt = Date.now();
        lastRequestAt = Date.now();
        if (since() < 3600) await sleep(3600 - since());
        continue;
      }
      const sinceReq = Date.now() - lastRequestAt;
      // Quiet on BOTH clocks: no style mutation AND no governed-element insertion. See the
      // injected observer for why insertions are a clock of their own.
      const sinceMut = await page.evaluate(() => Math.min(
        performance.now() - window.__agLastStyleMutation,
        performance.now() - (window.__agLastDomMutation || 0),
      )).catch(() => 1e9);
      const wasmSeen = records.some((r) => r.kind === 'wasm');
      if (expectWasm && !wasmSeen) {
        await sleep(500);
        continue;
      }
      // A mounted DAG frame schedules its first relay check four seconds
      // later. A quiet shell can settle before that, while a busy shell
      // observes the fetch. Wait for the real top-level request in both
      // cases. Keep the existing document cap and post-request quiet period.
      if (sinceReq > 1500 && sinceMut > 1000) {
        const probing = await page.evaluate(() => !!document.querySelector('iframe.dag-frame'))
          .catch(() => true);
        if (!probing || requests.some(r => r.frame === 'top' && r.type === 'fetch' &&
          r.method === 'GET' && r.url.startsWith(new URL('/dag/?', baseUrl).href))) break;
      }
      await sleep(250);
    }
    // FINAL RECONCILIATION. The per-tick check can miss a replacement whose whole transition
    // happened while the token was unreadable, which is what a loaded machine produces. Read it
    // once more here: if the document is not the one that was settled, or the token was ever
    // unreadable, settle the new document again without erasing its requests before the
    // census. Without this, /tool measured a DAG frame and a font request on a static page that
    // can contain neither, on some runs and not others.
    const finalDoc = await page.evaluate(() => window.__agDocId).catch(() => null);
    if (finalDoc && settlingDoc && (finalDoc !== settlingDoc || sawUnreadable)) {
      await page.waitForLoadState('load', { timeout: 4000 }).catch(() => {});
      await page.waitForFunction(() => window.__agIdle === true, null, { timeout: 4000 }).catch(() => {});
      await sleep(1200);
    }

    // Census of every frame the page's policy governs.
    const frames = [];
    for (const f of page.frames()) {
      const tag = frameTagOf(f);
      if (tag !== 'top' && tag !== 'srcdoc' && tag !== 'same-origin-frame' && tag !== 'creator-frame') continue;
      try {
        frames.push({ tag, census: await f.evaluate(probeFrame) });
      } catch (e) {
        frames.push({ tag, census: null, error: e.message });
      }
    }
    result.ok = true;
    result.finalUrl = page.url();
    result.frames = frames;
    result.settleMs = since();
  } catch (e) {
    result.error = e && e.message ? e.message : String(e);
  } finally {
    result.elapsedMs = Date.now() - t0;
    await context.close().catch(() => {});
  }
  result.replacedDocuments = replacedDocuments;
  result.records = records;
  result.requests = requests;
  result.websockets = websockets;
  result.consoleHashes = [...consoleHashes];
  result.consoleMessages = consoleMessages;
  result.violations = violations;
  result.documentResponse = documentResponse;
  return result;
}

// ---- turning a measurement into the two sections ---------------------------------------------

function normalizeBlocked(blocked, selves) {
  const b = String(blocked || '');
  if (b === '' || b === 'inline' || b === 'eval' || b === 'wasm-eval' || b === 'data' || b === 'blob' || b === 'self') return b || 'inline';
  return normalizeOrigin(b, selves);
}

function buildPageRecord(spec, m, selves, baseUrl) {
  const governedTags = new Set(['top', 'srcdoc', 'same-origin-frame', 'creator-frame']);
  const requestsByOrigin = {};
  const childFrameRequests = {};
  const frameOrigins = new Set();
  const seenUrls = new Map();
  for (const r of m.requests) {
    const origin = normalizeOrigin(r.url, selves);
    const k = `${r.method} ${r.type} ${r.url}`;
    seenUrls.set(k, (seenUrls.get(k) || 0) + 1);
    if (r.type === 'document' && r.frame !== 'top') {
      frameOrigins.add(origin);
      continue;
    }
    if (governedTags.has(r.frame)) {
      (requestsByOrigin[origin] ||= new Set()).add(r.type);
    } else {
      (childFrameRequests[r.frame] ||= new Set()).add(`${origin} ${r.type}`);
    }
  }
  const websockets = [];
  for (const w of m.websockets) {
    const origin = normalizeOrigin(w.url, selves);
    let path = '';
    try {
      path = new URL(w.url).pathname;
    } catch {
      path = '';
    }
    websockets.push(origin === SELF ? `${SELF}${path}` : origin);
  }
  const inlineScripts = [];
  const dataBlocks = [];
  const inlineStyles = [];
  const handlers = [];
  let javascriptHrefs = false;
  let srcdocFrames = false;
  let appShell = false;
  let notFound = false;
  let bodyRendered = false;
  let creatorScriptRan = false;
  let styleAttrCount = 0;
  const frameCensus = [];
  for (const f of m.frames || []) {
    if (f.tag === 'srcdoc') srcdocFrames = true;
    if (!f.census) {
      frameCensus.push({ frame: f.tag, error: f.error || 'no census' });
      continue;
    }
    const c = f.census;
    frameCensus.push({ frame: f.tag, scripts: c.scripts.length, styles: c.styles.length, styleAttrCount: c.styleAttrCount });
    if (f.tag === 'top') {
      appShell = c.appShell;
      notFound = c.notFound;
      bodyRendered = !c.bodyEmpty;
      styleAttrCount = c.styleAttrCount;
    }
    if (c.creatorScriptRan) creatorScriptRan = true;
    for (const s of c.scripts) {
      if (!s.inline) continue;
      const sha = s.sha256 || (s.text != null ? cspSha256(s.text) : null);
      if (s.executable) inlineScripts.push({ frame: f.tag, type: s.type, sha256: sha, bytes: s.bytes });
      else dataBlocks.push({ frame: f.tag, type: s.type, bytes: s.bytes });
    }
    for (const st of c.styles) {
      inlineStyles.push({ frame: f.tag, sha256: st.sha256 || (st.text != null ? cspSha256(st.text) : null), bytes: st.bytes });
    }
    for (const h of c.handlers) handlers.push({ frame: f.tag, tag: h.tag, attr: h.attr, via: 'markup' });
    if (c.javascriptHrefs) javascriptHrefs = true;
    for (const fr of c.iframes) {
      if (fr.srcdoc) srcdocFrames = true;
      else if (fr.src) frameOrigins.add(normalizeOrigin(new URL(fr.src, baseUrl).href, selves));
    }
  }
  const markupStyleWrites = [];
  const blobUrls = [];
  const wasmCalls = [];
  const probeViolations = [];
  const dynamicScripts = [];
  for (const r of m.records) {
    const governed = governedTags.has(r.frame);
    if (r.kind === 'csp' && governed) {
      probeViolations.push({ frame: r.frame, directive: r.directive, blocked: normalizeBlocked(r.blocked, selves) });
    } else if (r.kind === 'wasm' && governed) {
      wasmCalls.push({ frame: r.frame, api: r.api, stack: r.stack });
    } else if (r.kind === 'blob' && governed) {
      blobUrls.push({ frame: r.frame, mime: r.mime });
    } else if (r.kind === 'style-attr-write' && governed) {
      markupStyleWrites.push({ frame: r.frame, tag: r.tag, via: 'setAttribute' });
    } else if (r.kind === 'handler-attr-write' && governed) {
      handlers.push({ frame: r.frame, tag: r.tag, attr: r.attr, via: 'setAttribute' });
    } else if (r.kind === 'markup-write' && governed) {
      if (r.style) markupStyleWrites.push({ frame: r.frame, tag: r.tag, via: 'innerHTML' });
      for (const h of r.handlers || []) handlers.push({ frame: r.frame, tag: r.tag, attr: h, via: 'innerHTML' });
    } else if (r.kind === 'script-inserted' && governed && r.late) {
      dynamicScripts.push({ frame: r.frame, inline: !!r.inline, type: r.type || '', src: r.inline ? null : normalizeOrigin(r.src, selves) });
    }
  }
  const finalPath = (() => {
    try {
      const u = new URL(m.finalUrl || spec.url, baseUrl);
      return u.pathname + u.search;
    } catch {
      return null;
    }
  })();
  const requestedPath = (() => {
    try {
      const u = new URL(spec.url, baseUrl);
      return u.pathname + u.search;
    } catch {
      return spec.url;
    }
  })();
  const redirectedTo = finalPath && finalPath !== requestedPath ? finalPath : null;

  const canonical = {
    kind: spec.kind,
    router_path: spec.router ? spec.router.path : null,
    router_redirect: spec.router ? spec.router.redirect : null,
    router_gated_by: spec.router ? spec.router.gated_by : null,
    variant_of: spec.variantOf || null,
    document: {
      status_ok: !!(m.documentResponse && m.documentResponse.status >= 200 && m.documentResponse.status < 400),
      app_shell: appShell,
      body_rendered: bodyRendered,
      not_found: notFound,
      redirected_to: redirectedTo && spec.router && spec.router.redirect ? spec.router.redirect : redirectedTo,
      csp_header: (m.documentResponse && m.documentResponse.csp) || 'none',
      csp_report_only_header: (m.documentResponse && m.documentResponse.csp_report_only) || 'none',
      creator_script_ran: creatorScriptRan,
      fetched: !!m.fetched,
    },
    governed_requests: Object.fromEntries(
      Object.keys(requestsByOrigin)
        .sort(byteOrder)
        .map((o) => [o, sortedUnique([...requestsByOrigin[o]]).map((t) => ({ type: t, directive: DIRECTIVE_BY_TYPE[t] || 'connect-src' }))]),
    ),
    websockets: sortedUnique(websockets),
    frame_origins: sortedUnique([...frameOrigins]),
    srcdoc_frames: srcdocFrames,
    inline_scripts: sortedUniqueObjects(inlineScripts),
    inline_styles: sortedUniqueObjects(inlineStyles),
    dynamic_scripts: sortedUniqueObjects(dynamicScripts),
    handler_attributes: sortedUniqueObjects(handlers),
    javascript_hrefs: javascriptHrefs,
    markup_style_writes: sortedUniqueObjects(markupStyleWrites),
    wasm_compile_observed: wasmCalls.length > 0,
    wasm_apis: sortedUnique(wasmCalls.map((w) => w.api)),
    blob_urls: sortedUniqueObjects(blobUrls),
    probe_violations: sortedUniqueObjects(probeViolations),
  };
  const observed = {
    url: spec.url,
    final_url: m.finalUrl || null,
    elapsed_ms: m.elapsedMs,
    settle_ms: m.settleMs || null,
    request_count: m.requests.length,
    replaced_documents: m.replacedDocuments || [],
    distinct_requests: [...seenUrls.keys()].sort(byteOrder).slice(0, 400),
    child_frame_requests: Object.fromEntries(Object.keys(childFrameRequests).sort(byteOrder).map((k) => [k, sortedUnique([...childFrameRequests[k]])])),
    data_blocks: sortedUniqueObjects(dataBlocks),
    dom_style_attribute_count: styleAttrCount,
    frames: frameCensus,
    wasm_calls: wasmCalls,
    console: m.consoleMessages,
    browser_reported_hashes: sortedUnique(m.consoleHashes),
    document_response: m.documentResponse,
    probe_violation_count: m.records.filter((r) => r.kind === 'csp').length,
    theme: spec.theme,
    device: spec.device,
    user_agent_override: spec.userAgent || null,
  };
  return { canonical, observed };
}

// ---- cross-checks --------------------------------------------------------------------------------

/**
 * The hashes the browser computed must equal the hashes the artifact's bytes produce. Any
 * disagreement means either the served HTML is not the artifact (a CDN rewrite: reportable in
 * production) or the harness's own hash rule is wrong (fatal in local mode: the verifier is
 * disagreeing with itself, and nothing built on it may pass).
 */
function crossCheckHashes(pageRecords, observedPages, staticHtml, target) {
  const problems = [];
  const matches = [];
  for (const [key, rec] of Object.entries(pageRecords)) {
    const c = rec.canonical;
    const observed = observedPages[key] || {};
    if (c.document.fetched) continue; // a fetched document is not the artifact; nothing to compare it with
    // Which served HTML did this page end on? A static page is its own file; a route that
    // hard-navigated to a static page ended on that page's file; every other route, redirected
    // client-side or not, is the SPA shell.
    let artifact = null;
    if (c.kind === 'static') artifact = staticHtml[key.replace(/^\//, '')];
    else {
      const landed = c.document.redirected_to || '';
      const candidate = landed.replace(/[?#].*$/, '').replace(/\/$/, '/index.html').replace(/^\//, '');
      artifact = (candidate && staticHtml[candidate]) || staticHtml['index.html'];
    }
    if (!artifact) continue;
    const domTop = c.inline_scripts.filter((s) => s.frame === 'top').map((s) => s.sha256);
    const fileTop = artifact.inline_scripts.filter((s) => s.executable).map((s) => s.sha256);
    const domSet = sortedUnique(domTop).join(',');
    const fileSet = sortedUnique(fileTop).join(',');
    if (domSet === fileSet) matches.push(key);
    else problems.push({ page: key, dom: sortedUnique(domTop), artifact: sortedUnique(fileTop) });
    // The browser's own hashes (from its report-only console lines) must be ones we computed.
    const reported = observed.browser_reported_hashes || [];
    const known = new Set([...domTop, ...c.inline_styles.map((s) => s.sha256), ...fileTop]);
    for (const h of reported) {
      if (!known.has(h)) problems.push({ page: key, browser_reported_unknown_hash: h });
    }
  }
  return { problems, matches, fatal: target === 'local' && problems.length > 0 };
}

// ---- rendering ------------------------------------------------------------------------------------

function renderMarkdown({ local, production }) {
  const out = [];
  const w = (s = '') => out.push(s);
  const code = (s) => `\`${s}\``;
  w('# Browser asset graph');
  w();
  w('GENERATED by `frontend/scripts/measure-asset-graph.mjs`. Do not edit by hand: regenerate.');
  w('Every row below is a measurement of what the browser attempted, executed or connected to,');
  w('or a count taken from the built artifact and its sources. Nothing here is a policy.');
  w();
  w('| Document | Target | Pages | Generated | Instrument |');
  w('|---|---|---|---|---|');
  for (const [name, doc] of [['local', local], ['production', production]]) {
    if (!doc) continue;
    w(`| ${name} | ${doc.target} | ${Object.keys(doc.canonical.pages).length} | ${doc.observed.generated_at} | playwright ${doc.canonical.instrument.playwright} |`);
  }
  w();
  const docs = [local, production].filter(Boolean);
  const primary = local || production;

  // 1. Origins the page's own documents contact, with the directive each load falls under.
  w('## Origins the browser contacts from the page itself');
  w();
  w('`self` is the site origin. A row marks the resource types seen on at least one page, per document.');
  w();
  const originRows = new Map();
  for (const doc of docs) {
    for (const [key, rec] of Object.entries(doc.canonical.pages)) {
      for (const [origin, types] of Object.entries(rec.canonical.governed_requests)) {
        const row = originRows.get(origin) || (originRows.set(origin, { local: new Set(), production: new Set(), pages: new Set() }), originRows.get(origin));
        for (const t of types) row[doc.target].add(`${t.type} (${t.directive})`);
        row.pages.add(key);
      }
      for (const ws of rec.canonical.websockets) {
        const origin = ws.startsWith(SELF) ? SELF : ws;
        const row = originRows.get(origin) || (originRows.set(origin, { local: new Set(), production: new Set(), pages: new Set() }), originRows.get(origin));
        row[doc.target].add(`websocket ${ws.startsWith(SELF) ? ws.slice(SELF.length) : ''} (connect-src)`.replace('  ', ' '));
        row.pages.add(key);
      }
      for (const fo of rec.canonical.frame_origins) {
        const row = originRows.get(fo) || (originRows.set(fo, { local: new Set(), production: new Set(), pages: new Set() }), originRows.get(fo));
        row[doc.target].add('frame document (frame-src)');
        row.pages.add(key);
      }
    }
  }
  w('| Origin | Local | Production | Pages |');
  w('|---|---|---|---|');
  for (const origin of [...originRows.keys()].sort(byteOrder)) {
    const r = originRows.get(origin);
    w(`| ${code(origin)} | ${[...r.local].sort(byteOrder).join(', ') || '-'} | ${[...r.production].sort(byteOrder).join(', ') || '-'} | ${r.pages.size} |`);
  }
  w();

  // 2. What the strict probe reported, by directive and blocked source.
  w('## What a strict `default-src \'self\'` probe would block');
  w();
  w('Reported by the browser itself (report-only, harness-injected, nothing served differently).');
  w('`inline` is an inline script, style or handler; `wasm-eval` is WebAssembly compilation; `data`');
  w('and `blob` are those URL schemes. `srcdoc` rows come from creator-authored covenant pages,');
  w('which inherit the page policy.');
  w();
  w('| Directive | Blocked | Frame | Local pages | Production pages |');
  w('|---|---|---|---|---|');
  const vRows = new Map();
  for (const doc of docs) {
    for (const [key, rec] of Object.entries(doc.canonical.pages)) {
      for (const v of rec.canonical.probe_violations) {
        const k = `${v.directive}|${v.blocked}|${v.frame}`;
        const row = vRows.get(k) || (vRows.set(k, { local: new Set(), production: new Set() }), vRows.get(k));
        row[doc.target].add(key);
      }
    }
  }
  for (const k of [...vRows.keys()].sort(byteOrder)) {
    const [d, b, f] = k.split('|');
    const r = vRows.get(k);
    w(`| ${code(d)} | ${code(b)} | ${f} | ${r.local.size} | ${r.production.size} |`);
  }
  w();

  // 3. Inline scripts and styles with their hashes.
  w('## Inline scripts and styles');
  w();
  w('Hashes are sha256 over the element text as the browser parsed it. A data block (JSON-LD, a');
  w('text/plain wasm carrier) is not executed and carries no hash. A `srcdoc` row is creator content');
  w('whose hash is data-dependent and cannot be pinned by a static policy.');
  w();
  w('| Kind | Frame | Type | Hash | Bytes | Pages (local) | Pages (production) |');
  w('|---|---|---|---|---|---|---|');
  const hRows = new Map();
  for (const doc of docs) {
    for (const [key, rec] of Object.entries(doc.canonical.pages)) {
      for (const s of rec.canonical.inline_scripts) {
        const k = `script|${s.frame}|${s.type}|${s.sha256}|${s.bytes}`;
        const row = hRows.get(k) || (hRows.set(k, { local: new Set(), production: new Set() }), hRows.get(k));
        row[doc.target].add(key);
      }
      for (const s of rec.canonical.inline_styles) {
        const k = `style|${s.frame}||${s.sha256}|${s.bytes}`;
        const row = hRows.get(k) || (hRows.set(k, { local: new Set(), production: new Set() }), hRows.get(k));
        row[doc.target].add(key);
      }
    }
  }
  for (const k of [...hRows.keys()].sort(byteOrder)) {
    const [kind, frame, type, sha, bytes] = k.split('|');
    const r = hRows.get(k);
    w(`| ${kind} | ${frame} | ${type || '(classic)'} | ${code(sha)} | ${bytes} | ${r.local.size} | ${r.production.size} |`);
  }
  w();

  // 4. Handler attributes, markup style writes, wasm, blob.
  w('## Handler attributes, markup-written styles, WebAssembly, blob URLs');
  w();
  w('| Page | Handler attributes | Markup style writes | wasm compile | blob URLs | srcdoc frames |');
  w('|---|---|---|---|---|---|');
  for (const [key, rec] of Object.entries(primary.canonical.pages)) {
    const c = rec.canonical;
    const h = c.handler_attributes.map((x) => `${x.tag}[${x.attr}] via ${x.via}`).join('; ') || '-';
    const s = c.markup_style_writes.map((x) => `${x.tag} via ${x.via}`).join('; ') || '-';
    w(`| ${code(key)} | ${h} | ${s} | ${c.wasm_compile_observed ? c.wasm_apis.join(', ') : '-'} | ${c.blob_urls.map((b) => b.mime || '(no type)').join('; ') || '-'} | ${c.srcdoc_frames ? 'yes' : '-'} |`);
  }
  w();

  // 5. Per page summary.
  w('## Pages');
  w();
  w('| Page | Kind | Loaded | App shell | 404 | Redirect | Origins | Frames | Sockets | Probe violations |');
  w('|---|---|---|---|---|---|---|---|---|---|');
  for (const [key, rec] of Object.entries(primary.canonical.pages)) {
    const c = rec.canonical;
    w(`| ${code(key)} | ${c.kind} | ${c.document.status_ok ? 'yes' : 'NO'} | ${c.document.app_shell ? 'yes' : '-'} | ${c.document.not_found ? 'yes' : '-'} | ${c.document.redirected_to ? code(c.document.redirected_to) : '-'} | ${Object.keys(c.governed_requests).length} | ${c.frame_origins.length} | ${c.websockets.length} | ${c.probe_violations.length} |`);
  }
  w();

  // 6. Static: origin literals in shipped code with their sinks.
  w('## Origin literals in the shipped code and where they are used');
  w();
  w('From the built chunks (what ships) and the sources (the sink on the same line, classified');
  w('mechanically: a link, a fetch, a socket, a frame, a popup). An origin with a sink and no');
  w('observed request is reached only by a user action; a policy that omits it breaks that action.');
  w();
  w('| Origin | Built chunks | Source sinks | Observed on a page load |');
  w('|---|---|---|---|');
  const st = primary.canonical.static;
  const observedOrigins = new Set();
  for (const doc of docs) {
    for (const rec of Object.values(doc.canonical.pages)) {
      for (const o of Object.keys(rec.canonical.governed_requests)) observedOrigins.add(o);
      for (const o of rec.canonical.frame_origins) observedOrigins.add(o);
      for (const ws of rec.canonical.websockets) observedOrigins.add(ws.startsWith(SELF) ? SELF : ws);
    }
  }
  const literalOrigins = new Set();
  for (const c of Object.values(st.chunks)) for (const o of Object.keys(c.origins)) literalOrigins.add(o);
  for (const o of Object.keys(st.source_origins)) literalOrigins.add(o);
  for (const origin of [...literalOrigins].sort(byteOrder)) {
    const inChunks = Object.entries(st.chunks).filter(([, c]) => c.origins[origin]).map(([stem, c]) => `${stem} (${c.origins[origin]})`);
    const src = st.source_origins[origin];
    const sinks = src ? Object.entries(src.sinks).sort().map(([s, n]) => `${s} ${n}`).join(', ') : '-';
    const observedHere = observedOrigins.has(origin) || (st.advertised_origin === origin && observedOrigins.has(SELF));
    w(`| ${code(origin)} | ${inChunks.join('; ') || '-'} | ${sinks} | ${observedHere ? 'yes' : 'no (user action or navigation only)'} |`);
  }
  w();
  if (st.testnet_hosts.length) {
    w(`Hosts that name a test network appear in the shipped code: ${st.testnet_hosts.map(code).join(', ')}. This is a mainnet-only product; a policy must not bless them, and their presence is a finding for the owner.`);
    w();
  }

  // 7. API uses per chunk.
  w('## Browser APIs that decide a directive, per built chunk');
  w();
  w('| Chunk | API | Count |');
  w('|---|---|---|');
  for (const [stem, c] of Object.entries(st.chunks).sort(([a], [b]) => byteOrder(a, b))) {
    for (const [api, n] of Object.entries(c.apis).sort()) w(`| ${code(stem)} | ${code(api)} | ${n} |`);
  }
  w();

  // 8. Static-only rows: things no headless load produces.
  w('## Rows only the artifact can show');
  w();
  w('Preconnect hints produce no request and no CSP check; icon and manifest links are not fetched');
  w('by a headless load; the service worker is blocked in every measurement so its registration and');
  w('its own fetches are never observed. They are subjects of a policy all the same.');
  w();
  for (const [file, h] of Object.entries(st.html).sort(([a], [b]) => byteOrder(a, b))) {
    w(`- ${code(file)}: ${h.inline_scripts.filter((s) => s.executable).length} executable inline script(s), ${h.inline_scripts.filter((s) => !s.executable).length} data block(s), ${h.inline_styles.length} inline style(s), ${h.style_attributes.length} style attribute shape(s), handler attributes ${h.event_handler_attributes.length ? h.event_handler_attributes.map((e) => `${e.tag}[${e.attr}]`).join(', ') : 'none'}, scripted handler names ${h.scripted_event_handlers.join(', ') || 'none'}, preconnect ${h.preconnect_links.map(code).join(', ') || 'none'}, external stylesheets ${h.stylesheet_links.filter((l) => /^[a-z]+:\/\//i.test(l)).map(code).join(', ') || 'none'}`);
  }
  w();
  if (st.service_worker) {
    w(`- ${code(st.service_worker.file)}: registered from ${st.service_worker.registered_from.map(code).join(', ') || 'nowhere in the built chunks'}; fetches ${st.service_worker.fetch_targets.map(code).join(', ') || 'nothing literal'} (governed by the policy on its own response, under worker-src for the registration).`);
    w();
  }

  // 9. Edge inventory.
  w('## Where the edge sets headers today');
  w();
  w('Every `add_header` block in the committed edge configs, per server and location. A policy');
  w('change is an edit in each row that carries the header, and a new location without the set is');
  w('a location that serves pages with no policy.');
  w();
  w('| File | Context | Headers |');
  w('|---|---|---|');
  for (const [file, blocks] of Object.entries(primary.canonical.edge).sort(([a], [b]) => byteOrder(a, b))) {
    for (const [ctx, headers] of Object.entries(blocks).sort(([a], [b]) => byteOrder(a, b))) {
      w(`| ${code(file)} | ${code(ctx)} | ${Object.keys(headers).sort(byteOrder).map(code).join(', ')} |`);
    }
  }
  w();

  // 10. Local vs production.
  if (local && production) {
    w('## Local measurement against production measurement');
    w();
    // Per ORIGIN, not per page: a transitive load only a live site shows (the font files behind
    // the font stylesheet) differs on every page, and forty identical lines say less than one.
    const count = (doc) => {
      const m = new Map();
      for (const rec of Object.values(doc.canonical.pages)) {
        for (const o of Object.keys(rec.canonical.governed_requests)) m.set(o, (m.get(o) || 0) + 1);
        for (const o of rec.canonical.frame_origins) m.set(`${o} (frame)`, (m.get(`${o} (frame)`) || 0) + 1);
      }
      return m;
    };
    const lc = count(local);
    const pc = count(production);
    const diffs = [];
    for (const o of sortedUnique([...lc.keys(), ...pc.keys()])) {
      const a = lc.get(o) || 0;
      const b = pc.get(o) || 0;
      if (a !== b) diffs.push(`- ${code(o)}: on ${a} local page(s), ${b} production page(s)`);
    }
    for (const key of Object.keys(local.canonical.pages)) {
      const l = local.canonical.pages[key];
      const p = production.canonical.pages[key];
      if (!p) {
        diffs.push(`- ${code(key)}: measured locally only.`);
        continue;
      }
      const lh = l.canonical.inline_scripts.filter((s) => s.frame === 'top').map((s) => s.sha256).sort(byteOrder).join(',');
      const ph = p.canonical.inline_scripts.filter((s) => s.frame === 'top').map((s) => s.sha256).sort(byteOrder).join(',');
      if (lh !== ph) diffs.push(`- ${code(key)}: the served HTML carries different inline scripts than the artifact (a rewrite between origin and browser, or a different commit). Local ${lh || '(none)'}; production ${ph || '(none)'}.`);
    }
    for (const key of Object.keys(production.canonical.pages)) {
      if (!local.canonical.pages[key]) diffs.push(`- ${code(key)}: measured on production only.`);
    }
    if (diffs.length) w(diffs.join('\n'));
    else w('No difference in origin sets or inline script hashes on any page.');
    w();
    w(`Production commit measured: ${code(production.observed.samples.productionCommit || 'unknown')}. Served report-only policy present on ${Object.values(production.canonical.pages).filter((p) => p.canonical.document.csp_report_only_header !== 'none').length} of ${Object.keys(production.canonical.pages).length} production documents.`);
    w();
  }

  w('## What this measurement cannot see');
  w();
  w('- Loads that need a user action: wallet connection, wasm initialization on the app pages, the fallback broadcast socket. The static rows above name their origins and APIs.');
  w('- The service worker, blocked in every run. Its rows come from the artifact.');
  w('- Requests inside third-party frames. They are not governed by this page\'s policy and are kept out of the canonical sets on purpose.');
  w('- Style writes through the CSSOM, which no policy governs. Only markup-written style attributes and inline style elements are subjects.');
  w();
  return out.join('\n') + '\n';
}

// ---- main ------------------------------------------------------------------------------------------

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args.render) {
    if (!args.localDoc && !args.productionDoc) cannot('--render needs --local and/or --production');
    const local = args.localDoc ? JSON.parse(readFileSync(args.localDoc, 'utf8')) : null;
    const production = args.productionDoc ? JSON.parse(readFileSync(args.productionDoc, 'utf8')) : null;
    mkdirSync(dirname(resolve(args.render)), { recursive: true });
    writeFileSync(args.render, renderMarkdown({ local, production }));
    log(`rendered ${args.render}`);
    return 0;
  }

  if (args.target !== 'local' && args.target !== 'production') cannot(`--target must be local or production, got ${args.target}`);
  if (args.target === 'production' && !args.baseUrl) cannot('--target production needs --base-url (it has no default on purpose)');
  if (args.target === 'local') {
    const set = Object.keys(process.env).filter((k) => /^VITE_/.test(k));
    if (set.length) cannot(`VITE_* is set in this environment (${set.join(', ')}); the artifact would not be the pinned one`);
    // The preview server carries the DAG relay plugin. Off, it answers /dag/ with a first-party
    // placeholder and this run stays hermetic; on, it would fetch a third party's page from node
    // and the measurement would record whatever that party served this minute.
    if (process.env.COVEX_DAG_RELAY) cannot('COVEX_DAG_RELAY is set; the preview server would fetch the DAG backdrop from its upstream and this measurement would not be hermetic');
  }
  if (!existsSync(join(args.dist, 'index.html'))) cannot(`no built artifact at ${args.dist}; run the frontend build first`);
  // Every static page in the sources must exist in the artifact, including the generated one,
  // or the measurement would silently cover fewer pages than the site serves.
  const publicDir = join(args.root, 'frontend', 'public');
  for (const file of walkFiles(publicDir, (p) => /\.html$/i.test(p))) {
    const rel = toPosix(relative(publicDir, file));
    if (!existsSync(join(args.dist, rel))) cannot(`static page ${rel} exists in the sources but not in the artifact; the build is stale`);
  }
  const gitignore = existsSync(join(args.root, '.gitignore')) ? readFileSync(join(args.root, '.gitignore'), 'utf8') : '';
  for (const line of gitignore.split('\n')) {
    const m = /^frontend\/public\/(.+\.html)\s*$/.exec(line.trim());
    if (m && !existsSync(join(args.dist, m[1]))) cannot(`the generated page ${m[1]} named in .gitignore is missing from the artifact; run the frontend build (its prebuild generates it)`);
  }

  const started = Date.now();
  let candidateModule = null;
  if (args.candidate) {
    if (!existsSync(args.candidate)) cannot(`--candidate module missing: ${args.candidate}`);
    candidateModule = await import(pathToFileURL(resolve(args.candidate)).href);
    if (typeof candidateModule.reportOnlyCsp !== 'function' || typeof candidateModule.variantForPath !== 'function') {
      cannot(`--candidate module must export reportOnlyCsp(variant) and variantForPath(pathname): ${args.candidate}`);
    }
  }
  const timing = process.env.AG_TIMING ? (label, t) => log(`  [main] ${label} ${Date.now() - t} ms`) : () => {};
  timing('module load', started - Math.round(process.uptime() * 1000));
  let t = Date.now();
  const routes = readRouterRoutes(args.root);
  const staticScan = scanStatic({ root: args.root, dist: args.dist });
  if (staticScan.problems.length) cannot(staticScan.problems.join('; '));
  timing('static scan', t);
  t = Date.now();
  const edge = inventoryEdgeHeaders(args.root);
  timing('edge inventory', t);
  const playwrightVersion = require('@playwright/test/package.json').version;

  const doc = {
    schema: SCHEMA,
    target: args.target,
    canonical: {
      instrument: { playwright: playwrightVersion, probe_policy: PROBE_POLICY },
      build_inputs: { advertised_origin: staticScan.canonical.advertised_origin, vite_env_unset: args.target === 'local' },
      static: staticScan.canonical,
      edge,
      pages: {},
    },
    observed: {
      generated_at: new Date().toISOString(),
      node: process.version,
      base_url: null,
      samples: null,
      static: staticScan.observed,
      pages: {},
      context: { locale: 'en-US', timezoneId: 'UTC', colorScheme: 'dark', reducedMotion: 'reduce', serviceWorkers: 'block' },
    },
  };

  if (args.staticOnly) {
    doc.observed.static_only = true;
    const text = stableStringify(doc);
    if (args.out) {
      mkdirSync(dirname(resolve(args.out)), { recursive: true });
      writeFileSync(args.out, text);
    } else process.stdout.write(text);
    log(`static-only: ${Object.keys(staticScan.canonical.chunks).length} chunk stem(s), ${Object.keys(staticScan.canonical.html).length} HTML document(s), ${Object.keys(edge).length} edge config(s)`);
    return 0;
  }

  // ---- the server and the samples
  let server = null;
  let baseUrl = args.baseUrl;
  let samples;
  if (args.target === 'local') {
    server = await preview({
      root: FRONTEND,
      configFile: join(FRONTEND, 'vite.config.js'),
      logLevel: 'silent',
      build: { outDir: args.dist },
      preview: { host: '127.0.0.1', port: 0, strictPort: true, open: false, proxy: {} },
    });
    const addr = server.httpServer.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
    samples = {
      covenantId: STUB_COVENANT.tx_id,
      address: STUB_COVENANT.address,
      creatorPageId: STUB_CUSTOM_UI_COVENANT.tx_id,
      designedPageId: null,
      productionCommit: null,
    };
  } else {
    baseUrl = baseUrl.replace(/\/+$/, '');
    samples = await productionSamples(baseUrl);
  }
  doc.observed.base_url = baseUrl;
  doc.observed.samples = samples;
  const selves = selfOrigins(baseUrl);

  let pages = buildPages({ routes, dist: args.dist, samples, target: args.target });
  if (args.only) {
    // Exact keys only: a prefix match on "/" would select every page.
    pages = pages.filter((p) => args.only.includes(p.key));
    doc.observed.only = args.only;
  }
  if (pages.length === 0) cannot('zero pages to measure');

  const shutdown = async () => {
    if (server) await server.close().catch(() => {});
  };
  process.once('SIGINT', async () => {
    await shutdown();
    process.exit(130);
  });
  process.once('SIGTERM', async () => {
    await shutdown();
    process.exit(143);
  });

  let browser;
  try {
    browser = await chromium.launch({ headless: true });
  } catch (e) {
    await shutdown();
    cannot(`could not launch Chromium (${e.message}). Run: cd frontend && npm run test:e2e:install`);
  }

  // A page whose artifact compiles WebAssembly on load gets a longer quiescence cap, so the
  // compile is observed rather than raced. Derived from the static scan, never from a path.
  const wasmHtml = new Set(
    Object.entries(staticScan.canonical.chunks)
      .filter(([, c]) => Object.keys(c.apis).some((a) => /^WebAssembly\./.test(a) || a === 'new WebAssembly.Module'))
      .map(([stem]) => '/' + stem),
  );

  const results = new Map();
  const failures = [];
  let budgetHit = false;
  const queue = [...pages];
  const worker = async () => {
    while (queue.length) {
      if (Date.now() - started > args.budgetMs) {
        budgetHit = true;
        return;
      }
      const spec = queue.shift();
      const expectWasm = spec.kind === 'static' && wasmHtml.has(spec.key);
      const ctx = { target: args.target, baseUrl, selves, pageTimeoutMs: expectWasm ? Math.max(args.pageTimeoutMs, 90000) : args.pageTimeoutMs, expectWasm, probe: args.probe, candidate: candidateModule };
      const r = spec.fetchOnly ? await fetchDocument(spec, ctx) : await measurePage(browser, spec, ctx);
      results.set(spec.key, { spec, r });
      if (!r.ok) failures.push(`${spec.key}: ${r.error}`);
      log(`${r.ok ? 'ok  ' : 'FAIL'} ${spec.key.padEnd(40)} ${String(r.elapsedMs).padStart(6)} ms  requests=${r.requests.length} records=${r.records.length}${r.violations.length ? `  VIOLATIONS=${r.violations.length}` : ''}`);
    }
  };
  await Promise.all(Array.from({ length: Math.min(args.concurrency, pages.length) }, worker));
  await browser.close().catch(() => {});
  await shutdown();

  if (budgetHit) cannot(`the run budget of ${args.budgetMs} ms was exceeded after ${results.size} of ${pages.length} pages`);
  if (failures.length) cannot(`page(s) could not be measured:\n  ${failures.join('\n  ')}`);

  const breaches = [];
  const blockedWrites = [];
  for (const [, { spec, r }] of results) {
    for (const v of r.violations) {
      if (v.fatal) breaches.push(`${spec.key}: [${v.verdict}] ${v.reason}`);
      else blockedWrites.push(`${spec.key}: ${v.method} ${normalizeOrigin(v.url, selves)}${(() => { try { return new URL(v.url).pathname; } catch { return ''; } })()}`);
    }
    const rec = buildPageRecord(spec, r, selves, baseUrl);
    doc.canonical.pages[spec.key] = { canonical: rec.canonical };
    doc.observed.pages[spec.key] = rec.observed;
  }
  doc.observed.blocked_writes = sortedUnique(blockedWrites);
  if (blockedWrites.length) log(`read-only: ${blockedWrites.length} write attempt(s) blocked and recorded (observed.blocked_writes)`);
  if (breaches.length) {
    process.stderr.write(`READ-ONLY BREACH: a request that could move value or write to a live node was attempted and blocked:\n  ${breaches.join('\n  ')}\n`);
    return 1;
  }

  // Evidence floors: a listed page that did not really load is a hole, not a row.
  const holes = [];
  for (const [key, rec] of Object.entries(doc.canonical.pages)) {
    const c = rec.canonical;
    if (!c.document.status_ok) holes.push(`${key}: document not loaded`);
    // A fetched document (the unfurl page) is its own HTML and nothing else; it is judged like
    // a static page. A route that stayed on the app must have mounted the shell; one that
    // navigated away (a hard redirect to a static page) is judged by where it landed instead.
    // A route that navigated away (document.redirected_to) is judged by where it landed on BOTH
    // floors: with the abandoned shell's records no longer leaking into its log, /tool is
    // measured as the static page the user ends up on, which loads no app and must not be
    // asked to have.
    const staticLike = c.kind === 'static' || c.document.fetched || !!c.document.redirected_to;
    if (!staticLike && !c.document.redirected_to && !c.document.app_shell) {
      holes.push(`${key}: the app shell did not mount`);
    }
    const selfScript = c.governed_requests[SELF] && c.governed_requests[SELF].some((t) => t.type === 'script');
    if (!staticLike && !selfScript) holes.push(`${key}: no same-origin script was loaded, so the app was not measured`);
    if (staticLike && !c.document.body_rendered) holes.push(`${key}: the page rendered an empty body`);
    if (c.kind === 'route' && c.router_path === '*' && !c.document.not_found) holes.push(`${key}: the catch-all did not render the not-found page`);
    if (c.kind === 'route' && c.router_gated_by && !c.document.not_found) holes.push(`${key}: a flag-gated route rendered although its flag is off in a pinned build`);
    if (c.kind === 'variant' && key.endsWith('#creator-page') && !c.srcdoc_frames && !c.document.creator_script_ran) holes.push(`${key}: the creator page did not run its document inside the creator frame`);
  }
  if (holes.length) cannot(`measurement holes:\n  ${holes.join('\n  ')}`);
  doc.canonical.build_inputs.composer_route_serves_not_found = Object.values(doc.canonical.pages).some((p) => p.canonical.router_gated_by && p.canonical.document.not_found);

  const xc = crossCheckHashes(doc.canonical.pages, doc.observed.pages, staticScan.canonical.html, args.target);
  doc.observed.hash_cross_check = { matched_pages: xc.matches.length, problems: xc.problems };
  if (xc.fatal) cannot(`the browser's inline hashes disagree with the artifact's:\n${JSON.stringify(xc.problems, null, 2)}`);

  // Variants must not change the governed origin set of the page they vary.
  const variantDiffs = [];
  for (const [key, rec] of Object.entries(doc.canonical.pages)) {
    const base = rec.canonical.variant_of && doc.canonical.pages[rec.canonical.variant_of];
    if (!base || key.includes('#creator-page') || key.includes('#designed-page') || key.includes('#unfurl')) continue;
    const a = Object.keys(rec.canonical.governed_requests).sort(byteOrder).join(',');
    const b = Object.keys(base.canonical.governed_requests).sort(byteOrder).join(',');
    if (a !== b) variantDiffs.push({ variant: key, origins: a, base: b });
  }
  doc.observed.variant_origin_differences = variantDiffs;
  doc.observed.elapsed_ms = Date.now() - started;
  doc.observed.page_count = Object.keys(doc.canonical.pages).length;

  const text = stableStringify(doc);
  if (args.out) {
    mkdirSync(dirname(resolve(args.out)), { recursive: true });
    writeFileSync(args.out, text);
    log(`wrote ${args.out}`);
  } else process.stdout.write(text);
  const origins = new Set();
  for (const p of Object.values(doc.canonical.pages)) for (const o of Object.keys(p.canonical.governed_requests)) origins.add(o);
  log(`measured ${doc.observed.page_count} page(s) in ${Math.round(doc.observed.elapsed_ms / 1000)} s: ${origins.size} distinct governed origin(s), hash cross-check ${xc.problems.length ? `${xc.problems.length} problem(s)` : 'clean'}, variant differences ${variantDiffs.length}`);
  return 0;
}

main().then(
  (code) => process.exit(code),
  (e) => {
    process.stderr.write(`CANNOT VERIFY: ${e && e.stack ? e.stack : String(e)}\n`);
    process.exit(2);
  },
);
