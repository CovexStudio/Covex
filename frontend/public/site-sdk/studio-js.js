/* Covex Studio terminal, local JavaScript before the preview runs (2026-12-16).
   Loaded only inside a hidden frame of the Studio page that is sandboxed without same origin
   access, so this document has an opaque origin: it cannot read the Studio page, its storage or
   its cookies, and it sends no cookies with requests. It runs a line through the same sval
   interpreter the preview terminal uses (the site policy allows no eval) and answers the result.
   It never talks to a wallet and never sends a transaction. */
(function () {
  'use strict';
  if (window.parent === window) return;
  var vm = null;
  var loading = null;
  // Network access is not part of local JavaScript. Take it away before any user line runs.
  var blocked = function () { throw new Error('Network requests are off in local JavaScript.'); };
  try { window.fetch = function () { return Promise.reject(new Error('Network requests are off in local JavaScript.')); }; } catch (e) { /* ignore */ }
  try { window.XMLHttpRequest = blocked; } catch (e) { /* ignore */ }
  try { window.WebSocket = blocked; } catch (e) { /* ignore */ }
  try { window.EventSource = blocked; } catch (e) { /* ignore */ }
  try { if (navigator.sendBeacon) navigator.sendBeacon = function () { return false; }; } catch (e) { /* ignore */ }
  try { window.open = function () { return null; }; } catch (e) { /* ignore */ }

  var engine = function () {
    if (vm) return Promise.resolve(vm);
    if (!loading) {
      loading = new Promise(function (resolve, reject) {
        var sc = document.createElement('script');
        sc.src = '/site-sdk/sval-0.6.12.min.js';
        sc.onload = function () {
          try { vm = new window.Sval({ ecmaVer: 'latest', sourceType: 'script', sandBox: true }); resolve(vm); } catch (e) { reject(e); }
        };
        sc.onerror = function () { loading = null; reject(new Error('The JavaScript engine did not load. Reload Studio and try again.')); };
        (document.head || document.documentElement).appendChild(sc);
      });
    }
    return loading;
  };
  var show = function (v, depth) {
    if (v === undefined) return 'undefined';
    if (v === null) return 'null';
    if (typeof v === 'string') return depth ? JSON.stringify(v) : v;
    if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'bigint') return String(v) + (typeof v === 'bigint' ? 'n' : '');
    if (typeof v === 'function') return 'function ' + (v.name || '(anonymous)');
    if (typeof v === 'symbol') return String(v);
    if (v instanceof Error) return v.name + ': ' + v.message;
    if (typeof Element !== 'undefined' && v instanceof Element) {
      return '<' + v.tagName.toLowerCase() + (v.id ? ' id="' + v.id + '"' : '') + (v.className && typeof v.className === 'string' ? ' class="' + v.className + '"' : '') + '>';
    }
    try {
      return JSON.stringify(v, function (k, x) { return typeof x === 'bigint' ? String(x) + 'n' : x; }, 2) || String(v);
    } catch (e) { return String(v); }
  };
  window.addEventListener('message', function (ev) {
    if (ev.source !== window.parent) return;
    var m = ev.data;
    if (!m || m.cvxLocal !== 1 || typeof m.id !== 'string' || typeof m.code !== 'string' || m.code.length > 200000) return;
    var answer = function (ok, text) {
      try { window.parent.postMessage({ cvxLocal: 1, localOut: m.id, ok: ok, text: String(text).slice(0, 8000) }, '*'); } catch (e) { /* ignore */ }
    };
    engine().then(function (engineVm) {
      var code = m.code;
      var isExpr = false;
      var awaits = /\bawait\b/.test(code);
      if (m.mode !== 'script') {
        try { engineVm.parse(awaits ? '(async () => (' + code + '\n))' : '(' + code + '\n)'); isExpr = true; } catch (e) { isExpr = false; }
      }
      var wrapped = isExpr
        ? (awaits ? 'exports.__covexOut = (async () => (' + code + '\n))();' : 'exports.__covexOut = (' + code + '\n);')
        : (awaits ? 'exports.__covexOut = (async () => {' + code + '\n})();' : code + '\n;exports.__covexOut = undefined;');
      engineVm.run(wrapped);
      var out = engineVm.exports.__covexOut;
      if (out && typeof out.then === 'function') {
        return out.then(function (v) { answer(true, show(v, 0)); }, function (e) { answer(false, show(e instanceof Error ? e : new Error(String(e)), 0)); });
      }
      answer(true, show(out, 0));
      return null;
    }).catch(function (e) {
      answer(false, (e && e.name ? e.name + ': ' : '') + String((e && e.message) || e));
    });
  });
  try { window.parent.postMessage({ cvxLocal: 1, localReady: true }, '*'); } catch (e) { /* ignore */ }
})();
