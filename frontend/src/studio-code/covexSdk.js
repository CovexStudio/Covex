// The covex object that runs inside the Code preview, and the parent host that
// talks to it. Every message is checked: unknown types and oversized payloads
// are dropped. The iframe can ask the parent to show a wallet request. It
// cannot sign, and it cannot send KAS.

export const SDK_FROM_IFRAME = Object.freeze([
  'covex:hello',
  'covex:locks',
  'covex:entries',
  'covex:read',
  'covex:request',
  'covex:log',
  'covex:error',
]);

export const SDK_FROM_PARENT = Object.freeze([
  'covex:result',
  'covex:state',
]);

export const SDK_MAX_BYTES = 1024 * 1024;

const FROM_IFRAME = new Set(SDK_FROM_IFRAME);
const FROM_PARENT = new Set(SDK_FROM_PARENT);

function payloadBytes(value) {
  try {
    return new TextEncoder().encode(JSON.stringify(value)).length;
  } catch {
    return SDK_MAX_BYTES + 1;
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function cleanId(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 128 ? value : '';
}

function cleanLockId(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 200 ? value : '';
}

function cleanItems(raw) {
  const list = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? [raw] : null;
  if (!list) return { ok: false, reason: 'The request must be one item or a list of items.' };
  if (list.length < 1) return { ok: false, reason: 'The request is empty.' };
  const items = [];
  for (const row of list) {
    if (!isPlainObject(row)) return { ok: false, reason: 'Each request item must be an object.' };
    const lockId = cleanLockId(row.lockId);
    const entry = typeof row.entry === 'string' && row.entry.length > 0 && row.entry.length <= 80 ? row.entry : '';
    if (!lockId) return { ok: false, reason: 'Each item needs a lockId.' };
    if (!entry) return { ok: false, reason: 'Each item needs an entry name.' };
    const args = {};
    const given = isPlainObject(row.args) ? row.args : {};
    for (const [key, value] of Object.entries(given)) {
      if (typeof key !== 'string' || key.length === 0 || key.length > 80) {
        return { ok: false, reason: 'An argument name is not valid.' };
      }
      if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
        return { ok: false, reason: `Argument ${key} must be text, a number, or true or false.` };
      }
      const text = String(value);
      if (text.length > 8_192) return { ok: false, reason: `Argument ${key} is too long.` };
      args[key] = value;
    }
    items.push({ lockId, entry, args });
  }
  return { ok: true, items };
}

/**
 * Validate a postMessage payload. direction is "from-iframe" or "from-parent".
 * Returns { ok: true, msg } or { ok: false, reason }.
 */
export function validateSdkMessage(data, { direction = 'from-iframe' } = {}) {
  if (!isPlainObject(data)) return { ok: false, reason: 'The message must be an object.' };
  const allow = direction === 'from-parent' ? FROM_PARENT : FROM_IFRAME;
  if (typeof data.type !== 'string' || !allow.has(data.type)) {
    return { ok: false, reason: 'Unknown message type.' };
  }
  const bytes = payloadBytes(data);
  if (bytes > SDK_MAX_BYTES) return { ok: false, reason: 'The message is too large.' };

  if (direction === 'from-parent') {
    if (data.type === 'covex:result') {
      const id = cleanId(data.id);
      if (!id) return { ok: false, reason: 'The result is missing an id.' };
      if (typeof data.ok !== 'boolean') return { ok: false, reason: 'The result needs an ok flag.' };
      return { ok: true, msg: { type: data.type, id, ok: data.ok, data: data.data, reason: typeof data.reason === 'string' ? data.reason.slice(0, 400) : '' } };
    }
    return { ok: true, msg: { type: 'covex:state', data: data.data } };
  }

  if (data.type === 'covex:log' || data.type === 'covex:error') {
    const level = data.type === 'covex:error' ? 'error' : (data.level === 'warn' || data.level === 'error' || data.level === 'info' ? data.level : 'log');
    const message = String(data.message ?? '').slice(0, 2_000);
    return { ok: true, msg: { type: data.type, level, message } };
  }

  const id = cleanId(data.id);
  if (!id) return { ok: false, reason: 'The message is missing an id.' };

  if (data.type === 'covex:hello' || data.type === 'covex:locks') {
    return { ok: true, msg: { type: data.type, id } };
  }
  if (data.type === 'covex:entries' || data.type === 'covex:read') {
    const lockId = cleanLockId(data.lockId);
    if (!lockId) return { ok: false, reason: 'A lockId is required.' };
    return { ok: true, msg: { type: data.type, id, lockId } };
  }
  const cleaned = cleanItems(data.items ?? data.request);
  if (!cleaned.ok) return cleaned;
  return { ok: true, msg: { type: 'covex:request', id, items: cleaned.items, combined: cleaned.items.length > 1 } };
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

/**
 * Carry out a validated iframe request against the parent callbacks.
 * There is no cap on the number of locks.
 */
export async function fulfillSdkRequest(msg, api) {
  const locksOf = () => asArray(typeof api.locks === 'function' ? api.locks() : api.locks);
  try {
    if (msg.type === 'covex:hello' || msg.type === 'covex:locks') {
      return { type: 'covex:result', id: msg.id, ok: true, data: locksOf() };
    }
    if (msg.type === 'covex:entries') {
      const rows = api.entriesFor ? await api.entriesFor(msg.lockId) : [];
      return { type: 'covex:result', id: msg.id, ok: true, data: asArray(rows) };
    }
    if (msg.type === 'covex:read') {
      const state = api.readLock ? await api.readLock(msg.lockId) : null;
      return { type: 'covex:result', id: msg.id, ok: true, data: state ?? null };
    }
    if (msg.type === 'covex:request') {
      const payload = msg.items.length === 1 ? msg.items[0] : msg.items;
      if (typeof api.onWalletRequest === 'function') {
        await api.onWalletRequest(payload);
      }
      return { type: 'covex:result', id: msg.id, ok: true, data: { accepted: true, signed: false, sent: false, count: msg.items.length } };
    }
    return { type: 'covex:result', id: msg.id, ok: false, reason: 'Unknown message type.' };
  } catch (error) {
    return { type: 'covex:result', id: msg.id, ok: false, reason: String(error?.message || error).slice(0, 400) };
  }
}

export function replyToIframe(win, payload) {
  const checked = validateSdkMessage(payload, { direction: 'from-parent' });
  if (!checked.ok || !win) return false;
  win.postMessage(checked.msg, '*');
  return true;
}

/**
 * Listen for messages from the preview iframe and answer them.
 * getWindow() must return the iframe's contentWindow (or null).
 */
export function attachSdkHost({ getWindow, locks, entriesFor, readLock, onWalletRequest, onLog, onError }) {
  const api = { locks, entriesFor, readLock, onWalletRequest };
  const onMessage = async (event) => {
    const win = typeof getWindow === 'function' ? getWindow() : null;
    if (!win || event.source !== win) return;
    const checked = validateSdkMessage(event.data, { direction: 'from-iframe' });
    if (!checked.ok) {
      const id = event.data && typeof event.data === 'object' ? event.data.id : '';
      if (typeof id === 'string' && id) {
        replyToIframe(win, { type: 'covex:result', id, ok: false, reason: checked.reason });
      }
      return;
    }
    const msg = checked.msg;
    if (msg.type === 'covex:log') {
      if (typeof onLog === 'function') onLog(msg);
      return;
    }
    if (msg.type === 'covex:error') {
      if (typeof onError === 'function') onError(msg);
      return;
    }
    const result = await fulfillSdkRequest(msg, api);
    replyToIframe(win, result);
  };
  window.addEventListener('message', onMessage);
  return {
    destroy() {
      window.removeEventListener('message', onMessage);
    },
    pushState(data) {
      const win = typeof getWindow === 'function' ? getWindow() : null;
      replyToIframe(win, { type: 'covex:state', data });
    },
  };
}

/** Runtime source injected into the preview, before the developer's scripts. */
export function sdkRuntimeSource() {
  return String.raw`(() => {
  'use strict';
  var host = window.parent;
  var pending = Object.create(null);
  var seq = 0;
  var stateFns = [];
  var readyResolve;
  var ready = new Promise(function (resolve) { readyResolve = resolve; });

  function send(payload) {
    try { host.postMessage(payload, '*'); } catch (err) { /* frame only */ }
  }
  function report(error) {
    send({ type: 'covex:error', message: String(error && error.message || error).slice(0, 2000) });
  }
  function stringify(value) {
    if (value instanceof Error) return String(value.message || value);
    if (typeof value === 'string') return value;
    try { return JSON.stringify(value); } catch (err) { return String(value); }
  }
  function call(type, extra) {
    var id = 'r' + (++seq);
    return new Promise(function (resolve, reject) {
      pending[id] = { resolve: resolve, reject: reject };
      var payload = Object.assign({ type: type, id: id }, extra || {});
      send(payload);
      setTimeout(function () {
        if (pending[id]) {
          delete pending[id];
          reject(new Error('Studio did not answer.'));
        }
      }, 20000);
    });
  }

  function append(el, child) {
    if (child == null || child === false || child === true) return;
    if (Array.isArray(child)) { child.forEach(function (c) { append(el, c); }); return; }
    el.appendChild(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  function h(tag, props) {
    var children = Array.prototype.slice.call(arguments, 2);
    if (props && props.children != null) {
      children = children.concat(props.children);
    }
    if (typeof tag === 'function') return tag(Object.assign({}, props || {}, { children: children }));
    var el = tag === Fragment ? document.createDocumentFragment() : document.createElement(String(tag));
    Object.keys(props || {}).forEach(function (key) {
      var value = props[key];
      if (key === 'children' || value == null || value === false) return;
      if (key === 'style' && typeof value === 'object') { Object.assign(el.style, value); return; }
      if (/^on[A-Z]/.test(key) && typeof value === 'function') {
        el.addEventListener(key.slice(2).toLowerCase(), value);
        return;
      }
      if (key === 'className') { el.setAttribute('class', value); return; }
      if (key === 'htmlFor') { el.setAttribute('for', value); return; }
      if (key === 'value' && 'value' in el) { el.value = value; return; }
      el.setAttribute(key, value === true ? '' : String(value));
    });
    append(el, children);
    return el;
  }
  var Fragment = 'covex-fragment';

  function hookConsole(level) {
    var original = console[level] ? console[level].bind(console) : null;
    console[level] = function () {
      var args = Array.prototype.slice.call(arguments);
      send({ type: 'covex:log', level: level, message: args.map(stringify).join(' ').slice(0, 2000) });
      if (original) original.apply(console, args);
    };
  }
  hookConsole('log');
  hookConsole('info');
  hookConsole('warn');
  hookConsole('error');
  window.addEventListener('error', function (event) { report(event.error || event.message); });
  window.addEventListener('unhandledrejection', function (event) { report(event.reason); });

  window.addEventListener('message', function (event) {
    if (event.source !== host) return;
    var data = event.data;
    if (!data || typeof data !== 'object') return;
    if (data.type === 'covex:state') {
      stateFns.slice().forEach(function (fn) {
        try { fn(data.data); } catch (err) { report(err); }
      });
      return;
    }
    if (data.type === 'covex:result' && pending[data.id]) {
      var job = pending[data.id];
      delete pending[data.id];
      if (data.ok) job.resolve(data.data);
      else job.reject(new Error(data.reason || 'The request was refused.'));
    }
  });

  var covex = {
    ready: ready,
    locks: function () { return call('covex:locks').then(function (rows) { return Array.isArray(rows) ? rows : []; }); },
    entries: function (lockId) { return call('covex:entries', { lockId: String(lockId || '') }); },
    read: function (lockId) { return call('covex:read', { lockId: String(lockId || '') }); },
    request: function (spec) {
      var items = Array.isArray(spec) ? spec : [spec];
      return call('covex:request', { items: items });
    },
    on: function (event, fn) {
      if (event !== 'state' || typeof fn !== 'function') return function () {};
      stateFns.push(fn);
      return function () { stateFns = stateFns.filter(function (row) { return row !== fn; }); };
    },
    h: h,
    Fragment: Fragment,
  };
  Object.freeze(covex);
  globalThis.covex = covex;
  call('covex:hello').then(function () { readyResolve(); }).catch(function (err) { report(err); readyResolve(); });
})();`;
}
