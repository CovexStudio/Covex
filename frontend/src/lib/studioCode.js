// The Studio Code tab: files a developer writes (HTML, CSS, a script in JavaScript,
// JSX, TypeScript or TSX, and Markdown), turned into one document that runs only
// inside the opaque-origin creator frame (sandbox="allow-scripts", no
// allow-same-origin, its own strict policy with no network). The document gets a
// read-only `covex` object. It talks to Studio only through postMessage, and the
// only thing it can ask for is a wallet request that Studio validates and shows.
// The frame never signs, never holds a key, and never sends KAS.
import { validateWalletRequest } from './studioEntries.js';

export const CODE_FRAME_SANDBOX = 'allow-scripts';
export const SDK_MESSAGE_TYPES = Object.freeze(['COVEX_SDK_HELLO', 'COVEX_SDK_REQUEST_WALLET', 'COVEX_SDK_ERROR', 'COVEX_SDK_LOG']);

/** The blank files. One line each, no starter page. */
export const BLANK_CODE = Object.freeze({
  html: '<!-- Your page markup. -->\n',
  css: '/* Your styles. */\n',
  script: '// Your code. The covex object is ready here.\n',
  markdown: '',
  scriptLang: 'js',
});

export const SCRIPT_LANG_LABELS = Object.freeze({ js: 'JavaScript', jsx: 'JSX', ts: 'TypeScript', tsx: 'TSX' });

function escapeHtml(text) {
  return String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function safeHref(raw) {
  const href = String(raw || '').trim();
  if (/^(https?:\/\/|#|\/)/i.test(href) && !/^\/\//.test(href)) return href;
  return '';
}

function inline(text) {
  let out = escapeHtml(text);
  out = out.replace(/`([^`]+)`/g, '<code>$1</code>');
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>');
  out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, label, href) => {
    const url = safeHref(href.replace(/&amp;/g, '&'));
    return url ? `<a href="${escapeHtml(url)}">${label}</a>` : label;
  });
  return out;
}

/** A small, safe Markdown to HTML. Raw HTML in Markdown is shown as text. */
export function markdownToHtml(md) {
  const lines = String(md || '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let para = [];
  let list = null;
  let code = null;
  const flushPara = () => { if (para.length) { out.push(`<p>${inline(para.join(' '))}</p>`); para = []; } };
  const flushList = () => { if (list) { out.push(`<${list.tag}>${list.items.map((item) => `<li>${inline(item)}</li>`).join('')}</${list.tag}>`); list = null; } };
  for (const line of lines) {
    if (code) {
      if (/^```/.test(line)) { out.push(`<pre><code>${escapeHtml(code.join('\n'))}</code></pre>`); code = null; } else code.push(line);
      continue;
    }
    if (/^```/.test(line)) { flushPara(); flushList(); code = []; continue; }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) { flushPara(); flushList(); out.push(`<h${heading[1].length}>${inline(heading[2])}</h${heading[1].length}>`); continue; }
    const bullet = /^\s*[-*]\s+(.*)$/.exec(line);
    const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (bullet || numbered) {
      flushPara();
      const tag = bullet ? 'ul' : 'ol';
      if (!list || list.tag !== tag) { flushList(); list = { tag, items: [] }; }
      list.items.push((bullet || numbered)[1]);
      continue;
    }
    if (!line.trim()) { flushPara(); flushList(); continue; }
    flushList();
    para.push(line.trim());
  }
  if (code) out.push(`<pre><code>${escapeHtml(code.join('\n'))}</code></pre>`);
  flushPara();
  flushList();
  return out.join('\n');
}

/**
 * Turn the script file into plain JavaScript the frame can run. JSX becomes
 * covex.h calls. TypeScript types are stripped. Imports are refused, because the
 * frame has no network: the covex object is the only library.
 */
export async function transpileScript(source, lang = 'js') {
  const code = String(source || '');
  if (/^\s*import\s[^(]/m.test(code) || /^\s*export\s/m.test(code)) {
    return { ok: false, error: 'Imports and exports do not load in the preview. The covex object is the library here.' };
  }
  if (lang === 'js') return { ok: true, code };
  const transforms = lang === 'ts' ? ['typescript'] : lang === 'tsx' ? ['typescript', 'jsx'] : ['jsx'];
  try {
    const { transform } = await import('sucrase');
    const out = transform(code, { transforms, jsxPragma: 'covex.h', jsxFragmentPragma: 'covex.Fragment', production: true, disableESTransforms: true });
    return { ok: true, code: out.code };
  } catch (error) {
    return { ok: false, error: String(error?.message || error).slice(0, 400) };
  }
}

// The runtime the frame gets. It is plain text placed in the document; it reads
// locks only from Studio's messages and can post only the message types above.
export const SDK_RUNTIME = String.raw`(function () {
  'use strict';
  var host = window.parent;
  var locks = Object.freeze([]);
  var resolveReady;
  var ready = new Promise(function (r) { resolveReady = r; });
  var pending = {};
  var seq = 0;
  var routeFns = [];
  var appState = {};
  var stateFns = [];
  function freeze(value) {
    if (value && typeof value === 'object') {
      Object.keys(value).forEach(function (k) { freeze(value[k]); });
      return Object.freeze(value);
    }
    return value;
  }
  function append(el, child) {
    if (child == null || child === false || child === true) return;
    if (Array.isArray(child)) { child.forEach(function (c) { append(el, c); }); return; }
    el.appendChild(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  function h(tag, props) {
    var children = Array.prototype.slice.call(arguments, 2);
    if (typeof tag === 'function') return tag(Object.assign({}, props || {}, { children: children }));
    var el = tag === Fragment ? document.createDocumentFragment() : document.createElement(tag);
    Object.keys(props || {}).forEach(function (key) {
      var value = props[key];
      if (key === 'children' || value == null || value === false) return;
      if (key === 'style' && typeof value === 'object') { Object.assign(el.style, value); return; }
      if (/^on[A-Z]/.test(key) && typeof value === 'function') { el.addEventListener(key.slice(2).toLowerCase(), value); return; }
      if (key === 'className') { el.setAttribute('class', value); return; }
      if (key === 'htmlFor') { el.setAttribute('for', value); return; }
      if (key === 'value' && 'value' in el) { el.value = value; return; }
      el.setAttribute(key, value === true ? '' : String(value));
    });
    append(el, children);
    return el;
  }
  var Fragment = 'covex-fragment';
  function render(node, target) {
    var root = target || document.getElementById('app') || document.body;
    root.replaceChildren();
    append(root, node);
    return root;
  }
  function currentRoute() {
    var hash = String(location.hash || '').replace(/^#/, '');
    return hash.charAt(0) === '/' ? hash : '/' + hash;
  }
  window.addEventListener('hashchange', function () {
    var path = currentRoute();
    routeFns.slice().forEach(function (fn) { try { fn(path); } catch (e) { report(e); } });
  });
  function report(error) {
    try { host.postMessage({ type: 'COVEX_SDK_ERROR', message: String(error && error.message || error).slice(0, 400) }, '*'); } catch (e) { /* frame only */ }
  }
  window.addEventListener('error', function (event) { report(event.error || event.message); });
  window.addEventListener('unhandledrejection', function (event) { report(event.reason); });
  window.addEventListener('message', function (event) {
    if (event.source !== host) return;
    var data = event.data || {};
    if (data.type === 'COVEX_SDK_INIT' && Array.isArray(data.locks)) {
      locks = freeze(JSON.parse(JSON.stringify(data.locks)));
      resolveReady(api);
      return;
    }
    if (data.type === 'COVEX_SDK_WALLET_RESULT' && pending[data.id]) {
      var p = pending[data.id];
      delete pending[data.id];
      if (data.ok) p.resolve(freeze({ shown: true, items: Number(data.items) || 0 }));
      else p.reject(new Error(String(data.reason || 'Studio refused the request.')));
    }
  });
  function lockAt(i) { return locks[Number(i) || 0] || null; }
  var api = {
    get locks() { return locks; },
    ready: ready,
    lock: lockAt,
    entries: function (i) { var l = lockAt(i); return l ? l.entries : Object.freeze([]); },
    entryArgs: function (i, name) { var l = lockAt(i); var e = l && l.entries.filter(function (row) { return row.name === name; })[0]; return e ? e.args : Object.freeze([]); },
    scriptHash: function (i) { var l = lockAt(i); return l ? l.script_hash : ''; },
    address: function (i) { var l = lockAt(i); return l ? l.address : ''; },
    coinValue: function (i, field) { var l = lockAt(i); if (!l) return ''; if (field === 'amount') return l.amount_kas == null ? '' : String(l.amount_kas); return String(l[field] || ''); },
    requestWallet: function (request) {
      seq += 1;
      var id = seq;
      return new Promise(function (resolve, reject) {
        pending[id] = { resolve: resolve, reject: reject };
        host.postMessage({ type: 'COVEX_SDK_REQUEST_WALLET', id: id, request: JSON.parse(JSON.stringify(request || {})) }, '*');
      });
    },
    h: h,
    Fragment: Fragment,
    render: render,
    route: function () { return currentRoute(); },
    go: function (path) { location.hash = String(path || '/'); },
    onRoute: function (fn) { if (typeof fn === 'function') { routeFns.push(fn); fn(currentRoute()); } },
    state: Object.freeze({
      get: function (key) { return appState[key]; },
      set: function (key, value) { appState[key] = value; stateFns.slice().forEach(function (fn) { try { fn(key, value); } catch (e) { report(e); } }); },
      subscribe: function (fn) { if (typeof fn === 'function') stateFns.push(fn); return function () { stateFns = stateFns.filter(function (f) { return f !== fn; }); }; },
    }),
    log: function () { try { host.postMessage({ type: 'COVEX_SDK_LOG', message: Array.prototype.map.call(arguments, String).join(' ').slice(0, 400) }, '*'); } catch (e) { /* frame only */ } },
  };
  window.covex = Object.freeze(api);
  host.postMessage({ type: 'COVEX_SDK_HELLO' }, '*');
})();`;

const BASE_STYLE = 'html,body{margin:0;background:#05050a;color:#f3f5f8;font:16px/1.6 system-ui,-apple-system,Segoe UI,sans-serif}body{padding:16px}a{color:#49eacb}pre,code{font-family:ui-monospace,monospace}';

/** One document for the creator frame. User text cannot close the style or script tags. */
export function buildCodeDocument({ html = '', css = '', script = '', markdown = '' } = {}) {
  const md = markdownToHtml(markdown);
  const safeCss = String(css).replace(/<\/style/gi, '<\\/style');
  const safeScript = String(script).replace(/<\/script/gi, '<\\/script');
  return [
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">',
    `<style>${BASE_STYLE}</style><style>${safeCss}</style></head><body>`,
    md ? `<section data-covex-markdown>${md}</section>` : '',
    String(html),
    `<script>${SDK_RUNTIME}</script>`,
    `<script>try {\n${safeScript}\n} catch (error) { window.parent.postMessage({ type: 'COVEX_SDK_ERROR', message: String(error && error.message || error).slice(0, 400) }, '*'); }</script>`,
    '</body></html>',
  ].join('');
}

/**
 * Check a message from the frame. Only the listed types pass, and a wallet request
 * must name locks and entries the page has. Returns { ok, kind, ... } or { ok:false, reason }.
 */
export function validateSdkMessage(data, model) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { ok: false, reason: 'Not a Studio message.' };
  if (!SDK_MESSAGE_TYPES.includes(data.type)) return { ok: false, reason: 'Not a Studio message.' };
  if (data.type === 'COVEX_SDK_HELLO') return { ok: true, kind: 'hello' };
  if (data.type === 'COVEX_SDK_ERROR' || data.type === 'COVEX_SDK_LOG') {
    return { ok: true, kind: data.type === 'COVEX_SDK_ERROR' ? 'error' : 'log', message: String(data.message || '').slice(0, 400) };
  }
  const id = Number(data.id);
  if (!Number.isInteger(id) || id < 1 || id > 1e9) return { ok: false, reason: 'A wallet request carries a numeric id.' };
  const checked = validateWalletRequest(data.request, Array.isArray(model) ? model : []);
  if (!checked.ok) return { ok: false, id, reason: checked.reason };
  return { ok: true, kind: 'wallet', id, items: checked.items };
}

/** What the frame may read: locks, entries, args, script hash. Never a key or a plan. */
export function sdkLocks(model, lockRows = []) {
  return (Array.isArray(model) ? model : []).map((lock, i) => ({
    index: i,
    name: lock.name,
    address: lock.address,
    script_hash: lock.script_hash,
    amount_kas: typeof lockRows[i]?.amount_kas === 'number' ? lockRows[i].amount_kas : null,
    opcodes: lock.opcodes,
    entries: lock.entries.map((entry) => ({ name: entry.name, args: entry.args })),
  }));
}
