/* Covex site SDK v1. Load it in a creator site with <script src="/site-sdk/v1.js"></script>.
   It only speaks the bridge protocol to the Covex page around the site: { cvx: 1, id, method,
   params }. It holds no key and knows no game. Every wallet signature is approved by the person
   in Covex Wallet. */
(function () {
  'use strict';
  var pending = {};
  var seq = 0;
  var listeners = [];
  var infoFns = [];
  var lastInfo = null;
  // Console lines and errors go to the Studio console. On a live event page they are ignored.
  var hasDom = typeof document !== 'undefined' && typeof console !== 'undefined';
  if (hasDom) ['log', 'info', 'warn', 'error', 'debug'].forEach(function (level) {
    var orig = console[level] ? console[level].bind(console) : function () {};
    console[level] = function () {
      var parts = Array.prototype.slice.call(arguments).map(function (a) {
        if (typeof a === 'string') return a;
        if (a instanceof Error) return a.name + ': ' + a.message;
        try { return JSON.stringify(a); } catch (e) { return String(a); }
      });
      try { window.parent.postMessage({ cvx: 1, log: level, text: parts.join(' ').slice(0, 2000) }, '*'); } catch (e) { /* ignore */ }
      return orig.apply(null, arguments);
    };
  });
  if (hasDom) window.addEventListener('error', function (e) {
    try { window.parent.postMessage({ cvx: 1, log: 'error', text: String(e.message || 'Error') + (e.lineno ? ' (line ' + e.lineno + ')' : '') }, '*'); } catch (x) { /* ignore */ }
  });
  if (hasDom) window.addEventListener('unhandledrejection', function (e) {
    var r = e.reason;
    try { window.parent.postMessage({ cvx: 1, log: 'error', text: 'Unhandled: ' + String((r && r.message) || r) }, '*'); } catch (x) { /* ignore */ }
  });
  // Top of the view on every in-site page or tab change (owner 2026-12-09 08:50). The Covex page
  // sizes the frame to the site's full height, so the outer page scrolls, not the frame. A site that
  // switches views calls window.scrollTo(0, 0) on itself, which moves nothing outside the frame.
  // The kit hears that call (and hash or history changes) and asks the Covex page to put the top of
  // the event in view. It only ever asks for the top; it never scrolls the reader down.
  if (hasDom && window.parent && window.parent !== window) {
    var lastTop = 0;
    var askTop = function () {
      var t = Date.now();
      if (t - lastTop < 120) return;
      lastTop = t;
      try { window.parent.postMessage({ cvx: 1, view: 'top' }, '*'); } catch (e) { /* ignore */ }
    };
    var wantsTop = function (a, b) {
      if (a && typeof a === 'object') return Number(a.top || 0) <= 0 && a.left === undefined ? true : Number(a.top || 0) <= 0;
      return Number(b || 0) <= 0 && Number(a || 0) <= 0;
    };
    try {
      var nativeScrollTo = window.scrollTo;
      window.scrollTo = function (a, b) {
        var r = nativeScrollTo.apply(window, arguments);
        if (wantsTop(a, b)) askTop();
        return r;
      };
      if (typeof window.scroll === 'function') {
        var nativeScroll = window.scroll;
        window.scroll = function (a, b) {
          var r = nativeScroll.apply(window, arguments);
          if (wantsTop(a, b)) askTop();
          return r;
        };
      }
    } catch (e) { /* read-only scrollTo: history and hash changes still report */ }
    window.addEventListener('hashchange', askTop);
    window.addEventListener('popstate', askTop);
    try {
      ['pushState', 'replaceState'].forEach(function (name) {
        var native = window.history && window.history[name];
        if (typeof native !== 'function') return;
        window.history[name] = function () {
          var before = window.location.href;
          var r = native.apply(window.history, arguments);
          if (window.location.href !== before) askTop();
          return r;
        };
      });
    } catch (e) { /* ignore */ }
  }
  // Pages (owner 2026-12-09). A site can be many.html pages. A link to another page of the site is
  // handed to the Covex page, which opens it at the top with its own address (?page=), so every
  // page can be shared and the back button works. Covex.pages.go(path) does the same from code.
  var PAGE_RE = /^[A-Za-z0-9_-]{1,60}(?:\/[A-Za-z0-9_-]{1,60}){0,3}\.html$/;
  function pageBase() {
    if (!hasDom || !window.location) return null;
    var m = /^(.*\/(?:site-bundle\/[^/]+\/[^/]+|platform\/studio\/view\/[^/]+\/[^/]+)\/)(.*)$/.exec(window.location.pathname);
    if (!m) return null;
    var path = '';
    try { path = decodeURIComponent(m[2] || ''); } catch (e) { path = m[2] || ''; }
    return { base: m[1], path: path || 'index.html' };
  }
  function pageOf(href) {
    var pb = pageBase();
    if (!pb || !href) return null;
    var u;
    try { u = new URL(href, window.location.href); } catch (e) { return null; }
    if (u.protocol !== window.location.protocol || u.host !== window.location.host || u.pathname.indexOf(pb.base) !== 0) return null;
    var p = u.pathname.slice(pb.base.length);
    try { p = decodeURIComponent(p); } catch (e) { /* keep */ }
    p = p || 'index.html';
    return PAGE_RE.test(p) ? p : null;
  }
  // Route values (increment 2): a page can carry named values in its address, like ?level=3, so a link
  // or the back button restores what the visitor saw. Covex.pages.params() reads them.
  var ROUTE_KEY = /^[A-Za-z0-9_-]{1,40}$/;
  var routeParams = {};
  function readQuery(search) {
    var out = {};
    var q = String(search || '').replace(/^\?/, '');
    if (!q) return out;
    q.split('&').forEach(function (kv) {
      var i = kv.indexOf('=');
      var k = i < 0 ? kv : kv.slice(0, i);
      var v = i < 0 ? '' : kv.slice(i + 1);
      try { k = decodeURIComponent(k.replace(/\+/g, ' ')); v = decodeURIComponent(v.replace(/\+/g, ' ')); } catch (e) { return; }
      if (ROUTE_KEY.test(k) && v.length <= 200 && Object.keys(out).length < 16) out[k] = v;
    });
    return out;
  }
  function cleanRoute(o) {
    var out = {};
    var keys = Object.keys(o || {});
    for (var i = 0; i < keys.length; i += 1) {
      var k = keys[i], v = o[k];
      if (!ROUTE_KEY.test(k)) throw new Error('A route name is 1 to 40 letters, digits, dashes or underscores.');
      if (v === null || v === undefined || v === false || v === '') continue;
      v = String(v);
      if (v.length > 200) throw new Error('A route value is at most 200 characters.');
      out[k] = v;
    }
    if (Object.keys(out).length > 16) throw new Error('A page keeps at most 16 route values.');
    return out;
  }
  if (hasDom && window.location) routeParams = readQuery(window.location.search);
  function goPage(path, params) {
    var p = String(path || '').replace(/^\.?\//, '');
    if (p && !/\.html$/.test(p)) p += '.html';
    if (!PAGE_RE.test(p)) return Promise.reject(new Error('A page is one .html file of this site, like rules.html.'));
    var rp;
    try { rp = cleanRoute(params || {}); } catch (e) { return Promise.reject(e); }
    var hasRp = Object.keys(rp).length > 0;
    if (window.parent === window) {
      var qs = Object.keys(rp).map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(rp[k]); }).join('&');
      window.location.href = p + (qs ? '?' + qs : '');
      return Promise.resolve(p);
    }
    try { window.parent.postMessage(hasRp ? { cvx: 1, page: p, params: rp } : { cvx: 1, page: p }, '*'); } catch (e) { /* ignore */ }
    return Promise.resolve(p);
  }
  function markCurrent() {
    var pb = pageBase();
    if (!pb || !document.querySelectorAll) return;
    var links = document.querySelectorAll('a[href]');
    for (var i = 0; i < links.length; i += 1) {
      var a = links[i];
      var raw = a.getAttribute('href') || '';
      if (raw.charAt(0) === '#') continue;
      if (pageOf(a.href) === pb.path) { if (!a.hasAttribute('aria-current')) a.setAttribute('aria-current', 'page'); }
    }
  }
  if (hasDom && window.parent && window.parent !== window) {
    document.addEventListener('click', function (e) {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
      if (!a || a.hasAttribute('download')) return;
      var target = a.getAttribute('target');
      if (target && target !== '_self') return;
      var raw = a.getAttribute('href') || '';
      if (raw.charAt(0) === '#') return;
      var p = pageOf(a.href);
      if (!p) return;
      var pb = pageBase();
      if (pb && p === pb.path && a.hash) return;
      e.preventDefault();
      var lp = {};
      try { lp = readQuery(new URL(a.href).search); } catch (x) { lp = {}; }
      goPage(p, lp);
    });
  }
  // The Studio terminal (owner 2026-12-09). Only in a Studio preview, never on a live event page:
  // the Covex Studio page sends a line, this page runs it through an interpreter loaded from Covex
  // (the site policy allows no eval) with the real page, DOM and Covex kit, and answers the result.
  if (hasDom && window.parent && window.parent !== window && /\/platform\/studio\/view\//.test(window.location.pathname)) {
    var replVm = null;
    var replWait = null;
    var replEngine = function () {
      if (replVm) return Promise.resolve(replVm);
      if (!replWait) {
        replWait = new Promise(function (resolve, reject) {
          var sc = document.createElement('script');
          sc.src = '/site-sdk/sval-0.6.12.min.js';
          sc.onload = function () {
            try { replVm = new window.Sval({ ecmaVer: 'latest', sourceType: 'script', sandBox: false }); resolve(replVm); } catch (e) { reject(e); }
          };
          sc.onerror = function () { replWait = null; reject(new Error('The terminal engine did not load. Reload the preview.')); };
          (document.head || document.documentElement).appendChild(sc);
        });
      }
      return replWait;
    };
    var replShow = function (v, depth) {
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
      if (typeof NodeList !== 'undefined' && v instanceof NodeList) return 'NodeList of ' + v.length;
      try {
        return JSON.stringify(v, function (k, x) { return typeof x === 'bigint' ? String(x) + 'n' : x; }, 2) || String(v);
      } catch (e) { return String(v); }
    };
    window.addEventListener('message', function (ev) {
      if (ev.source !== window.parent) return;
      var m = ev.data;
      if (!m || m.cvx !== 1 || typeof m.repl !== 'string' || typeof m.code !== 'string' || m.code.length > 200000) return;
      var answer = function (ok, text) {
        try { window.parent.postMessage({ cvx: 1, replOut: m.repl, ok: ok, text: String(text).slice(0, 8000) }, '*'); } catch (e) { /* ignore */ }
      };
      replEngine().then(function (vm) {
        var code = m.code;
        var isExpr = false;
        var awaits = /\bawait\b/.test(code);
        if (m.mode !== 'script') {
          try { vm.parse(awaits ? '(async () => (' + code + '\n))' : '(' + code + '\n)'); isExpr = true; } catch (e) { isExpr = false; }
        }
        var wrapped = isExpr
          ? (awaits ? 'exports.__covexOut = (async () => (' + code + '\n))();' : 'exports.__covexOut = (' + code + '\n);')
          : (awaits ? 'exports.__covexOut = (async () => {' + code + '\n})();' : code + '\n;exports.__covexOut = undefined;');
        vm.run(wrapped);
        var out = vm.exports.__covexOut;
        if (out && typeof out.then === 'function') {
          return out.then(function (v) { answer(true, replShow(v, 0)); }, function (e) { answer(false, replShow(e instanceof Error ? e : new Error(String(e)), 0)); });
        }
        answer(true, replShow(out, 0));
        return null;
      }).catch(function (e) {
        answer(false, (e && e.name ? e.name + ': ' : '') + String((e && e.message) || e));
      });
    });
  }
  // Built-in balance and history slots never round through floating point.
  function sompiInteger(value) {
    if (typeof value === 'number' && !Number.isSafeInteger(value)) return null;
    if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'bigint') return null;
    return /^\d+$/.test(String(value)) ? BigInt(value) : null;
  }
  function kasText(value) {
    var amount = sompiInteger(value);
    if (amount === null) return 'Amount unavailable';
    var digits = String(amount).padStart(9, '0');
    var fraction = digits.slice(-8).replace(/0+$/, '');
    var whole = digits.slice(0, -8).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return whole + (fraction ? '.' + fraction : '') + ' KAS';
  }
  // Slots: data-covex="name|locked|share|details|byline|cover" is filled and wired by the kit.
  function fillSlots(info) {
    if (!info || !hasDom || !document.querySelectorAll) return;
    var els = document.querySelectorAll('[data-covex]');
    for (var i = 0; i < els.length; i += 1) {
      var el = els[i];
      var what = el.getAttribute('data-covex');
      if (what === 'name') el.textContent = info.name || '';
      else if (what === 'locked') el.textContent = kasText(info.locked_sompi);
      else if (what === 'byline') el.textContent = 'by its creator';
      else if (what === 'cover' && info.cover_url) {
        if (el.tagName === 'IMG') { if (el.getAttribute('src') !== info.cover_url) el.setAttribute('src', info.cover_url); if (!el.getAttribute('alt')) el.setAttribute('alt', ''); }
        else el.style.backgroundImage = 'url("' + info.cover_url.replace(/"/g, '') + '")';
      }
      wire(el, what);
    }
  }
  function wire(el, what) {
    if (el.__covexWired || (what !== 'share' && what !== 'details')) return;
    el.__covexWired = true;
    if (!el.getAttribute('role') && el.tagName !== 'BUTTON' && el.tagName !== 'A') { el.setAttribute('role', 'button'); el.setAttribute('tabindex', '0'); }
    var attempt = 0, restoreTimer, original, feedback;
    function restoreLabel() {
      clearTimeout(restoreTimer);
      if (feedback && el.firstChild === feedback && el.childNodes.length === 1) el.replaceChildren(original);
      original = feedback = null;
    }
    var go = function (e) {
      if (e && e.preventDefault) e.preventDefault();
      if (what === 'share') {
        var current = ++attempt;
        restoreLabel();
        call('page.share', { copy: true }).then(function (result) {
          if (current !== attempt) return;
          if (!result || result.copied !== true) return;
          if (el.getAttribute('data-covex-copied') === null) return;
          original = document.createDocumentFragment();
          while (el.firstChild) original.appendChild(el.firstChild);
          feedback = document.createTextNode(el.getAttribute('data-covex-copied') || 'Copied');
          el.appendChild(feedback);
          restoreTimer = setTimeout(restoreLabel, 1400);
        }, function () {});
      } else {
        var part = el.getAttribute('data-covex-part');
        call('page.details', part ? { part: part } : {}).catch(function () {});
      }
    };
    el.addEventListener('click', go);
    el.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') go(e); });
  }
  function meta(name) {
    var m = document.querySelector && document.querySelector('meta[name="' + name + '"]');
    return m ? String(m.getAttribute('content') || '') : undefined;
  }
  // An event may offer its own shortcut. The host always keeps its trusted Details button.
  var lastChrome = null;
  function visibleDetailsTrigger() {
    if (!hasDom || !document.querySelectorAll) return false;
    if (/^\s*(own|site|event)\s*$/i.test(meta('covex:details') || '')) return true;
    var els = document.querySelectorAll('[data-covex="details"]');
    for (var i = 0; i < els.length; i += 1) {
      var el = els[i];
      var r = el.getBoundingClientRect ? el.getBoundingClientRect() : { width: 0, height: 0 };
      if (r.width < 8 || r.height < 8) continue;
      var cs = window.getComputedStyle ? window.getComputedStyle(el) : null;
      if (cs && (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0)) continue;
      return true;
    }
    return false;
  }
  function reportChrome() {
    var own = visibleDetailsTrigger();
    if (own === lastChrome) return;
    lastChrome = own;
    call('page.chrome', { details: own }).catch(function () {});
  }
  function watchChrome() {
    if (!hasDom) return;
    reportChrome();
    [400, 1200, 3000].forEach(function (ms) { setTimeout(reportChrome, ms); });
    if (typeof MutationObserver === 'function' && document.documentElement) {
      var queued = false;
      var mo = new MutationObserver(function () {
        if (queued) return;
        queued = true;
        setTimeout(function () { queued = false; reportChrome(); }, 250);
      });
      mo.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class', 'hidden', 'data-covex'] });
    }
    window.addEventListener('resize', reportChrome);
  }
  function boot() {
    markCurrent();
    watchChrome();
    var layout = meta('covex:layout');
    var theme = meta('covex:theme');
    var params = {};
    if (layout !== undefined) params.layout = layout.slice(0, 20);
    if (theme !== undefined) params.theme = theme.slice(0, 600);
    call('page.layout', params).catch(function () {});
    call('page.info').then(function (info) { lastInfo = info; fillSlots(info); infoFns.forEach(function (fn) { try { fn(info); } catch (e) { /* ignore */ } }); }, function () {});
  }
  if (hasDom) { if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else setTimeout(boot, 0); }
  window.addEventListener('message', function (ev) {
    if (ev.source !== window.parent) return;
    var m = ev.data;
    if (!m || m.cvx !== 1) return;
    if (m.event) {
      if (m.event === 'route' && m.data && typeof m.data === 'object') routeParams = m.data.params && typeof m.data.params === 'object' ? m.data.params : {};
      if (m.event === 'info') { lastInfo = m.data; fillSlots(m.data); infoFns.forEach(function (fn) { try { fn(m.data); } catch (e) { /* ignore */ } }); }
      listeners.forEach(function (fn) { try { fn(m.event, m.data); } catch (e) { /* ignore */ } });
      var lt = liveFns[m.event];
      if (lt) lt.slice().forEach(function (fn) { try { fn(m.data); } catch (e) { /* ignore */ } });
      (liveFns['*'] || []).slice().forEach(function (fn) { try { fn(m.event, m.data); } catch (e) { /* ignore */ } });
      return;
    }
    var p = pending[m.id];
    if (!p) return;
    delete pending[m.id];
    clearTimeout(p.timer);
    if (m.ok) p.resolve(m.result); else p.reject(new Error(m.error || 'The Covex page refused this request.'));
  });
  /* One postMessage carries at most 64 KB. A longer request goes in pieces of 40 KB that the Covex
     page puts back together (up to about 1 MB), so a long co-signed spend needs no workaround. */
  function post(id, method, params) {
    var msg = { cvx: 1, id: id, method: method, params: params };
    var text = JSON.stringify(msg);
    if (text.length <= 60000 || method === 'storage.set' || method === 'ui.download') { window.parent.postMessage(msg, '*'); return; }
    var size = 40960;
    var n = Math.ceil(text.length / size);
    if (n > 26) throw new Error('This request is too large to send to the Covex page.');
    for (var i = 0; i < n; i++) window.parent.postMessage({ cvx: 1, chunk: { id: id, i: i, n: n }, data: text.slice(i * size, (i + 1) * size) }, '*');
  }
  function call(method, params) {
    seq += 1;
    var id = 'r' + seq + '-' + Math.random().toString(36).slice(2, 8);
    return new Promise(function (resolve, reject) {
      pending[id] = { resolve: resolve, reject: reject };
      var waitsForReview = method === 'tx.complete' || method === 'tx.send' || method === 'steps.run' || method === 'ui.open' || method === 'ui.modal';
      var waitsForWallet = method.indexOf('tx.sign') === 0 || method === 'tx.partial' || method === 'tx.cosign' || method === 'wallet.signMessage' || method === 'wallet.publicKey' || method === 'session.key' || method === 'chat.setup' || method === 'chat.topup' || method === 'chat.sweep';
      pending[id].timer = setTimeout(function () {
        if (!pending[id]) return;
        delete pending[id];
        var message = waitsForWallet ? 'Covex Wallet did not answer in time, so this request was stopped. Open Covex Wallet and try again.'
          : waitsForReview ? 'The event review expired. Check the current event before trying again.' : 'No answer from the Covex page.';
        reject(new Error(message));
      }, waitsForWallet ? 600000 : waitsForReview ? 210000 : 30000);
      var send = function () { try { post(id, method, params === undefined ? {} : params); }
        catch (e) { clearTimeout(pending[id].timer); delete pending[id]; reject(e); } };
      var opensReview = waitsForReview || waitsForWallet || method === 'wallet.connect';
      var fsDoc = hasDom ? document : null;
      if (opensReview && fsDoc && (fsDoc.fullscreenElement || fsDoc.webkitFullscreenElement)) {
        var exitFs = fsDoc.exitFullscreen || fsDoc.webkitExitFullscreen;
        var left = null;
        try { left = exitFs ? exitFs.call(fsDoc) : null; } catch (e) { left = null; }
        if (left && typeof left.then === 'function') left.then(send, send); else send();
      } else send();
    });
  }
  // ---- Runtime additions (gap audit 2026-12-10, G3 and G11) ----------------------------------
  // Live updates: the Covex page pushes "tip", "coin", "live" and later types into the site, so
  // the site never polls. Covex.live.on(type, fn) returns a function that stops listening;
  // type '*' hears every event as fn(type, data).
  var liveFns = {};
  function liveOn(type, fn) {
    var t = String(type || '');
    if (typeof fn !== 'function' || !t) throw new Error('Covex.live.on needs a type and a function.');
    (liveFns[t] = liveFns[t] || []).push(fn);
    return function () { var l = liveFns[t] || []; var i = l.indexOf(fn); if (i >= 0) l.splice(i, 1); };
  }
  // Storage of this event in this browser, kept by the Covex page (the frame's own storage is
  // closed by its sandbox). Values: text, numbers, booleans, plain JSON or bytes, up to 8 MB each
  // and 50 MB an event.
  var storage = Object.freeze({
    get: function (key) { return call('storage.get', { key: String(key) }).then(function (r) { return r && r.found ? r.value : null; }); },
    set: function (key, value) { return call('storage.set', { key: String(key), value: value }); },
    remove: function (key) { return call('storage.delete', { key: String(key) }); },
    keys: function () { return call('storage.keys', {}); },
    clear: function () { return call('storage.clear', {}); },
    estimate: function () { return call('storage.estimate', {}); }
  });
  // localStorage and sessionStorage for libraries that expect them. sessionStorage lives as long as
  // the page; localStorage is kept through Covex.storage (keys "ls:" + name). Its saved values
  // arrive a moment after the page starts: await Covex.storageReady before the first read.
  var lsData = {};
  var lsReady = null;
  function makeStore(data, persist) {
    var api = {
      getItem: function (k) { k = String(k); return Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null; },
      setItem: function (k, v) { k = String(k); v = String(v); data[k] = v; if (persist) storage.set('ls:' + k, v).catch(function () {}); },
      removeItem: function (k) { k = String(k); delete data[k]; if (persist) storage.remove('ls:' + k).catch(function () {}); },
      clear: function () { Object.keys(data).forEach(function (k) { delete data[k]; if (persist) storage.remove('ls:' + k).catch(function () {}); }); },
      key: function (i) { var ks = Object.keys(data); return i >= 0 && i < ks.length ? ks[i] : null; }
    };
    Object.defineProperty(api, 'length', { get: function () { return Object.keys(data).length; } });
    return api;
  }
  function closedStorage(name) {
    try { var s = window[name]; s.getItem('x'); return false; } catch (e) { return true; }
  }
  if (hasDom && window.parent && window.parent !== window) {
    try {
      if (closedStorage('localStorage')) {
        Object.defineProperty(window, 'localStorage', { value: makeStore(lsData, true), configurable: true });
      }
      if (closedStorage('sessionStorage')) {
        Object.defineProperty(window, 'sessionStorage', { value: makeStore({}, false), configurable: true });
      }
    } catch (e) { /* the browser keeps its own */ }
    lsReady = call('storage.text', {}).then(function (all) {
      Object.keys(all || {}).forEach(function (k) { if (!Object.prototype.hasOwnProperty.call(lsData, k)) lsData[k] = String(all[k]); });
      return true;
    }, function () { return false; });
  } else {
    lsReady = Promise.resolve(true);
  }
  // Links out: an http, https or mailto link opens only through the Covex page, which shows the
  // address and opens it in a new tab when the visitor agrees. Links to the site's own pages and
  // files work as before.
  function openOut(url) { return call('ui.open', { url: String(url) }); }
  if (hasDom && window.parent && window.parent !== window) {
    document.addEventListener('click', function (e) {
      if (e.defaultPrevented || e.button !== 0) return;
      var a = e.target && e.target.closest ? e.target.closest('a[href], area[href]') : null;
      if (!a || a.hasAttribute('download')) return;
      var raw = a.getAttribute('href') || '';
      if (!/^\s*(https?:|mailto:)/i.test(raw)) return;
      var u;
      try { u = new URL(raw, window.location.href); } catch (x) { return; }
      if (u.protocol !== 'mailto:' && u.host === window.location.host) return;
      e.preventDefault();
      openOut(u.href).catch(function (x) { try { console.warn(String(x && x.message || x)); } catch (y) { /* ignore */ } });
    });
  }
  // Files of this site version, for fetch(), loaders and workers.
  function assetUrl(path) {
    var pb = pageBase();
    var p = String(path || '').replace(/^\.?\//, '');
    return pb ? window.location.origin + pb.base + p : p;
  }
  // A worker from one of the site's.js files. The frame may start workers from blob: URLs only,
  // so the kit reads the file and starts it from a blob. Inside it, self.COVEX_BASE is this site
  // version's folder, and fetch() of a relative path or of a file in that folder is answered by
  // the page through a private channel (Safari does not let a blob worker fetch them itself).
  var WORKER_HEAD = [
    '(function(){var B=self.COVEX_BASE,nf=self.fetch?self.fetch.bind(self):null,port=null,q=[],n=0,w={};',
    'self.addEventListener("message",function(e){if(!port&&e.data&&e.data.__covexPort){port=e.ports[0];port.onmessage=function(m){var d=m.data,p=w[d.id];if(!p)return;delete w[d.id];',
    'if(d.ok)p[0](new Response(d.buf,{status:d.status,headers:{"content-type":d.type||"application/octet-stream"}}));else p[1](new TypeError(d.error||"Load failed"));};',
    'q.forEach(function(f){f();});q=[];e.stopImmediatePropagation();}},true);',
    'self.fetch=function(input,init){var raw=typeof input==="string"?input:(input&&input.url)||String(input),u;try{u=new URL(raw,B).href;}catch(x){return Promise.reject(x);}',
    'if(u.indexOf(B)!==0||(init&&init.method&&String(init.method).toUpperCase()!=="GET"))return nf?nf(input,init):Promise.reject(new TypeError("Load failed"));',
    'return new Promise(function(res,rej){var go=function(){n+=1;w[n]=[res,rej];port.postMessage({id:n,url:u});};if(port)go();else q.push(go);});};})();'
  ].join('');
  function makeWorker(path, opts) {
    var url = assetUrl(path);
    var base = assetUrl('');
    return fetch(url).then(function (r) {
      if (!r.ok) throw new Error('Could not read ' + path + ' (' + r.status + ').');
      return r.text();
    }).then(function (code) {
      var head = 'self.COVEX_BASE=' + JSON.stringify(base) + ';\n' + WORKER_HEAD + '\n';
      var blob = new Blob([head + code], { type: 'text/javascript' });
      var wk = new Worker(URL.createObjectURL(blob), opts);
      var ch = new MessageChannel();
      ch.port1.onmessage = function (m) {
        var d = m.data || {};
        var u = String(d.url || '');
        if (u.indexOf(base) !== 0) { ch.port1.postMessage({ id: d.id, ok: false, error: 'Only this site version\'s files.' }); return; }
        fetch(u).then(function (resp) {
          return resp.arrayBuffer().then(function (buf) {
            ch.port1.postMessage({ id: d.id, ok: true, status: resp.status, type: resp.headers.get('content-type'), buf: buf }, [buf]);
          });
        }).catch(function (e) { ch.port1.postMessage({ id: d.id, ok: false, error: String(e && e.message || e) }); });
      };
      wk.postMessage({ __covexPort: 1 }, [ch.port2]);
      return wk;
    });
  }
  function fullscreen(el) {
    var node = typeof el === 'string' && hasDom ? document.querySelector(el) : (el || (hasDom ? document.documentElement : null));
    if (!node) return Promise.reject(new Error('fullscreen needs an element.'));
    var d = document;
    if (d.fullscreenElement || d.webkitFullscreenElement) {
      return Promise.resolve((d.exitFullscreen || d.webkitExitFullscreen).call(d)).then(function () { return false; });
    }
    var go = node.requestFullscreen || node.webkitRequestFullscreen;
    if (!go) return Promise.reject(new Error('This browser has no fullscreen here.'));
    return Promise.resolve(go.call(node)).then(function () { return true; });
  }

  // ---- Runtime additions: live data, bindings, time, QR,
  // dialogs, sound, haptics and languages. Data from APIs is information for visitors only; it
  // never settles the covenant. ------------------------------------------------------------------
  var dataFns = {};
  var dataLast = {};
  function dataKey(name) {
    var n = String(name || '');
    if (n.indexOf('chain.balance:') === 0) { var d = n.indexOf('.', 14); return d < 0 ? [n, ''] : [n.slice(0, d), n.slice(d + 1)]; }
    var parts = n.split('.');
    if (parts[0] === 'chain') return [parts.slice(0, 2).join('.'), parts.slice(2).join('.')];
    return [parts[0], parts.slice(1).join('.')];
  }
  function dataPick(v, field) {
    if (!field) return v;
    if (v && v.fields && Object.prototype.hasOwnProperty.call(v.fields, field)) return v.fields[field];
    return v && typeof v === 'object' ? (v[field] === undefined ? null : v[field]) : null;
  }
  function onData(key, v) {
    dataLast[key] = v;
    (dataFns[key] || []).slice().forEach(function (fn) { try { fn(v); } catch (e) { /* ignore */ } });
  }
  liveOn('data', function (d) { if (d && d.name) onData(d.name, d.value); });
  var data = Object.freeze({
    /* One value now: a source ("price"), a field ("price.usd") or a Covex feed ("chain.locked"). */
    get: function (name) {
      var k = dataKey(name);
      return call('data.get', { name: k[0] }).then(function (r) { var v = r ? r.value : null; onData(k[0], v); return dataPick(v, k[1]); });
    },
    /* fn(value) now and on every change. Returns a function that stops it. */
    subscribe: function (name, fn) {
      if (typeof fn !== 'function') throw new Error('Covex.data.subscribe needs a function.');
      var k = dataKey(name);
      var wrapped = function (v) { fn(dataPick(v, k[1]), v); };
      var first = !dataFns[k[0]] || !dataFns[k[0]].length;
      (dataFns[k[0]] = dataFns[k[0]] || []).push(wrapped);
      if (first) call('data.watch', { name: k[0] }).then(function (r) { if (r) onData(k[0], r.value); }, function (e) { wrapped({ ok: false, stale: true, error: String(e && e.message || e), fields: {} }); });
      else if (dataLast[k[0]] !== undefined) wrapped(dataLast[k[0]]);
      return function () {
        var l = dataFns[k[0]] || [];
        var i = l.indexOf(wrapped);
        if (i >= 0) l.splice(i, 1);
        if (!l.length) call('data.unwatch', { name: k[0] }).catch(function () {});
      };
    },
    list: function () { return call('data.list', {}); },
    note: 'Information for visitors only. It never settles the covenant.'
  });

  // Numbers, KAS and times the way a person reads them.
  function lang() { try { return (i18nLang || (navigator.languages && navigator.languages[0]) || navigator.language || 'en'); } catch (e) { return 'en'; } }
  function kasFromSompi(s) {
    var t = String(s == null ? '' : s).replace(/^\+/, '');
    if (!/^-?\d+$/.test(t)) return null;
    var neg = t[0] === '-'; if (neg) t = t.slice(1);
    t = t.padStart(9, '0');
    var w = t.slice(0, -8).replace(/^0+(?=\d)/, ''); var f = t.slice(-8).replace(/0+$/, '');
    return Number((neg ? '-' : '') + w + (f ? '.' + f : ''));
  }
  function fmtNumber(n, o) {
    o = o || {};
    var opt = {};
    if (o.decimals !== undefined && o.decimals !== null && o.decimals !== '') { opt.minimumFractionDigits = Number(o.decimals); opt.maximumFractionDigits = Number(o.decimals); }
    if (o.compact) opt.notation = 'compact';
    try { return new Intl.NumberFormat(o.lang || lang(), opt).format(n); } catch (e) { return String(n); }
  }
  function toDate(v) { if (v instanceof Date) return v; if (typeof v === 'number') return new Date(v < 1e12 ? v * 1000 : v); var d = new Date(String(v)); return isNaN(d.getTime()) ? null : d; }
  function fmtTime(v, zone) {
    var d = toDate(v); if (!d) return '';
    if (zone === 'utc') return d.toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
    try { return new Intl.DateTimeFormat(lang(), { dateStyle: 'medium', timeStyle: 'short' }).format(d); } catch (e) { return d.toString(); }
  }
  function fmtSpan(s) {
    s = Math.max(0, Math.round(s));
    var d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
    if (d) return d + ' d ' + h + ' h';
    if (h) return h + ' h ' + m + ' min';
    if (m) return m + ' min ' + x + ' s';
    return x + ' s';
  }
  function format(value, o) {
    o = o || {};
    var f = o.format || (typeof value === 'number' || (typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value)) ? 'number' : 'text');
    if (value === null || value === undefined || value === '') return null;
    var out;
    if (f === 'kas') { var k = kasFromSompi(value); if (k === null) return null; out = fmtNumber(o.rate ? k * Number(o.rate) : k, o); }
    else if (f === 'number' || f === 'compact' || f === 'percent') {
      var n = Number(value); if (!isFinite(n)) return null;
      if (o.rate) n = n * Number(o.rate);
      out = fmtNumber(f === 'percent' && o.ratio ? n * 100 : n, { decimals: o.decimals, compact: f === 'compact' || o.compact, lang: o.lang });
      if (f === 'percent') out += '%';
    }
    else if (f === 'utc') out = fmtTime(value, 'utc');
    else if (f === 'local') out = fmtTime(value, 'local');
    else if (f === 'json') out = JSON.stringify(value);
    else out = typeof value === 'object' ? JSON.stringify(value) : String(value);
    return (o.prefix || '') + out + (o.suffix || '');
  }

  // DAA scores to times. Kaspa runs about ten DAA a second; the measured rate is used when known.
  var lastDaa = null;
  function daaTime(target) {
    var get = lastDaa ? Promise.resolve(lastDaa) : call('data.get', { name: 'chain.daa' }).then(function (r) { return r && r.value; });
    return get.then(function (t) {
      if (!t) throw new Error('The chain tip is not known yet.');
      var cur = Number(t.daa), bps = Number(t.bps) || 10, tgt = Number(target);
      var at = Number(t.at) || Date.now();
      var when = new Date(at + ((tgt - cur) / bps) * 1000);
      var secs = (when.getTime() - Date.now()) / 1000; // the tip was read a moment ago, so count from now
      return { daa: String(target), current: String(t.daa), seconds: Math.round(secs), passed: secs <= 0, utc: fmtTime(when, 'utc'), local: fmtTime(when, 'local'), date: when, zone: (function () { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch (e) { return ''; } })() };
    });
  }

  // No-code bindings. Any element with data-covex-value shows a live value:
  //   <span data-covex-value="price.usd" data-format="number" data-decimals="2" data-prefix="$" data-fallback="..."></span>
  // data-format: number, kas (sompi to KAS), compact, percent, text, utc, local, json
  //   data-rate="price.usd" multiplies by another live value (KAS to a currency, for example).
  //   data-covex-countdown="<DAA>" counts down to a DAA score with its UTC estimate.
  // data-covex-qr="kaspa:..." draws a QR code. data-covex-connect opens Covex Wallet on a tap.
  //   data-covex-t="key" puts the text of the visitor's language (Covex.i18n).
  var bound = typeof WeakSet === 'function' ? new WeakSet() : null;
  function attr(el, n) { var v = el.getAttribute(n); return v === null ? undefined : v; }
  function bindValue(el) {
    var name = attr(el, 'data-covex-value');
    var rateName = attr(el, 'data-rate');
    var opts = { format: attr(el, 'data-format'), decimals: attr(el, 'data-decimals'), prefix: attr(el, 'data-prefix'), suffix: attr(el, 'data-suffix'), ratio: attr(el, 'data-ratio') !== undefined };
    var fallback = attr(el, 'data-fallback');
    var staleAfter = Number(attr(el, 'data-stale-after') || 0);
    var cur = null, whole = null, rate = null;
    var draw = function () {
      var stale = !whole || whole.stale === true || whole.ok === false || (staleAfter && whole.at && Date.now() - whole.at > staleAfter * 1000);
      var o = {}; for (var k in opts) o[k] = opts[k];
      if (rateName) { if (rate === null || rate === undefined) { el.textContent = fallback !== undefined ? fallback : ''; el.setAttribute('data-covex-stale', ''); return; } o.rate = rate; }
      var text = format(cur, o);
      if (text === null || (stale && fallback !== undefined)) text = fallback !== undefined ? fallback : '';
      el.textContent = text;
      if (stale) el.setAttribute('data-covex-stale', ''); else el.removeAttribute('data-covex-stale');
    };
    data.subscribe(name, function (v, w) { cur = v; whole = w; draw(); });
    if (rateName) data.subscribe(rateName, function (v) { rate = v; draw(); });
  }
  function bindCountdown(el) {
    var target = attr(el, 'data-covex-countdown');
    var style = attr(el, 'data-format') || 'full';
    var tick = function () {
      daaTime(target).then(function (t) {
        var left = t.passed ? (attr(el, 'data-passed') || 'Passed') : fmtSpan(t.seconds);
        el.textContent = style === 'short' ? left : style === 'local' ? t.local : style === 'utc' ? t.utc : left + ' (DAA ' + t.daa + ', about ' + t.utc + ')';
        el.setAttribute('datetime', t.date.toISOString());
      }, function () {});
    };
    data.subscribe('chain.daa', function (v) { if (v) lastDaa = v; tick(); });
    setInterval(tick, 1000);
  }
  function bindQr(el) {
    call('ui.qr', { text: String(attr(el, 'data-covex-qr') || ''), size: Number(attr(el, 'data-size') || 192) }).then(function (r) {
      if (r && typeof r.svg === 'string' && /^<svg[\s>]/.test(r.svg)) { el.innerHTML = r.svg; el.setAttribute('role', 'img'); if (!el.getAttribute('aria-label')) el.setAttribute('aria-label', 'QR code'); }
    }, function () {});
  }
  function bindConnect(el) {
    var show = attr(el, 'data-covex-connect') === 'address';
    var paint = function (a) { if (a) { el.setAttribute('data-covex-connected', ''); if (show) el.textContent = a.slice(0, 12) + '…' + a.slice(-6); } else el.removeAttribute('data-covex-connected'); };
    el.addEventListener('click', function (e) { e.preventDefault(); call('wallet.connect').then(function (r) { paint(typeof r === 'string' ? r : r && r.address); }, function () {}); });
    call('wallet.address').then(paint, function () {});
    listeners.push(function (ev, d) { if (ev === 'wallet') paint(d && d.address); });
  }
  function scan(root) {
    if (!hasDom || !root || !root.querySelectorAll) return;
    var pick = function (sel, fn) {
      var list = root.querySelectorAll(sel);
      for (var i = 0; i < list.length; i++) { var el = list[i]; if (bound && bound.has(el)) continue; if (bound) bound.add(el); try { fn(el); } catch (e) { /* ignore */ } }
    };
    pick('[data-covex-value]', bindValue);
    pick('[data-covex-countdown]', bindCountdown);
    pick('[data-covex-qr]', bindQr);
    pick('[data-covex-connect]', bindConnect);
    pick('[data-covex-go]', bindGo);
    pick('[data-covex-param]', bindParam);
    pick('[data-covex-when]', bindWhen);
    pick('[data-covex-stat]', bindStat);
    pick('[data-covex-leaderboard]', bindBoard);
    pick('[data-covex-history]', bindHistory);
    if (i18nDict) i18nApply(root);
  }
  if (hasDom && window.parent && window.parent !== window) {
    var startScan = function () {
      scan(document);
      if (typeof MutationObserver === 'function') new MutationObserver(function (ms) { ms.forEach(function (m) { for (var i = 0; i < m.addedNodes.length; i++) if (m.addedNodes[i].nodeType === 1) scan(m.addedNodes[i].parentNode || m.addedNodes[i]); }); }).observe(document.documentElement, { childList: true, subtree: true });
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startScan); else setTimeout(startScan, 0);
  }

  // ---- Runtime increment 2: route values, the event's history, and their no-code bindings -----------
  // Routing: Covex.pages.params() reads the values in the address, Covex.pages.set({tab: 'rules'})
  // changes them without reloading the page, Covex.pages.go('board.html', {level: 3}) opens a page
  //   with values, Covex.pages.link(...) gives a shareable address, Covex.pages.back() goes back and
  //   Covex.pages.on(fn) hears every change. Every page change opens at the top.
  //   <button data-covex-go="board.html" data-covex-p-level="3">  opens a page with values.
  //   <button data-covex-param="tab=rules">  sets a value (aria-current while it is set).
  //   <section data-covex-when="tab=rules|prizes">  is shown only while the value matches.
  // History: Covex.history.list / stats / leaderboard read the full on-chain history of the event.
  //   <div data-covex-leaderboard="received" data-limit="10">   <div data-covex-history="20">
  //   <span data-covex-stat="txs">  with txs, players, deposited, received, first_time, last_time.
  //   All of it is information for visitors. It never settles the covenant.
  function routeSet(patch, opts) {
    var next;
    try {
      var merged = Object.assign({}, routeParams);
      Object.keys(patch || {}).forEach(function (k) { merged[k] = patch[k]; });
      next = cleanRoute(merged);
    } catch (e) { return Promise.reject(e); }
    if (window.parent === window) {
      routeParams = next;
      try { var u = new URL(window.location.href); u.search = Object.keys(next).map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(next[k]); }).join('&'); window.history[opts && opts.push ? 'pushState' : 'replaceState'](null, '', u.href); } catch (e) { /* ignore */ }
      (liveFns.route || []).slice().forEach(function (fn) { try { fn({ page: pageBase() ? pageBase().path : 'index.html', params: Object.assign({}, next) }); } catch (e) { /* ignore */ } });
      return Promise.resolve(Object.assign({}, next));
    }
    return call('page.params', { params: next, push: !!(opts && opts.push), top: !!(opts && opts.top) }).then(function (r) { routeParams = r && r.params ? r.params : next; return Object.assign({}, routeParams); });
  }
  var routeApi = {
    params: function () { return Object.assign({}, routeParams); },
    set: routeSet,
    link: function (path, params) { return call('page.link', { page: path === undefined || path === null ? undefined : String(path), params: cleanRoute(params || {}) }).then(function (r) { return r && r.url; }); },
    back: function () { return call('page.back', {}); },
    on: function (fn) { return liveOn('route', fn); }
  };
  function attrsWith(el, prefix) {
    var out = {};
    for (var i = 0; i < el.attributes.length; i += 1) {
      var n = el.attributes[i].name;
      if (n.indexOf(prefix) === 0 && n.length > prefix.length) out[n.slice(prefix.length)] = el.attributes[i].value;
    }
    return out;
  }
  function bindGo(el) {
    var page = attr(el, 'data-covex-go');
    el.addEventListener('click', function (e) { e.preventDefault(); goPage(page, attrsWith(el, 'data-covex-p-')).catch(function () {}); });
  }
  function splitPair(text) { var i = String(text || '').indexOf('='); return i < 0 ? [String(text || ''), ''] : [text.slice(0, i), text.slice(i + 1)]; }
  function bindParam(el) {
    var pair = splitPair(attr(el, 'data-covex-param'));
    var paint = function () { if (routeParams[pair[0]] === pair[1] && pair[1] !== '') el.setAttribute('aria-current', 'true'); else el.removeAttribute('aria-current'); };
    el.addEventListener('click', function (e) { e.preventDefault(); var o = {}; o[pair[0]] = pair[1]; routeSet(o, { push: el.hasAttribute('data-covex-push'), top: el.hasAttribute('data-covex-top') }).then(paint, function () {}); });
    liveOn('route', paint);
    paint();
  }
  function bindWhen(el) {
    var pair = splitPair(attr(el, 'data-covex-when'));
    var want = pair[1].split('|');
    var paint = function () {
      var cur = routeParams[pair[0]] === undefined ? '' : routeParams[pair[0]];
      var show = want.indexOf(cur) >= 0;
      if (show) { el.removeAttribute('hidden'); el.style.removeProperty('display'); } else { el.setAttribute('hidden', ''); el.style.setProperty('display', 'none', 'important'); }
    };
    liveOn('route', paint);
    paint();
  }
  var histCache = {};
  function histRead(kind, o) {
    var key = kind + ':' + JSON.stringify(o || {});
    var hit = histCache[key];
    if (hit && Date.now() - hit.at < 15000) return hit.p;
    var p = call('history.' + kind, o || {});
    histCache[key] = { at: Date.now(), p: p };
    p.catch(function () { delete histCache[key]; });
    return p;
  }
  var histApi = {
    list: function (o) { return call('history.list', o || {}); },
    stats: function () { return call('history.stats', {}); },
    leaderboard: function (o) { return call('history.leaderboard', o || {}); },
    // Every entry, newest first, following the pages for you. max defaults to 1000, at most 5000.
    all: function (o, max) {
      var cap = Math.min(5000, Math.max(1, Number(max) || 1000));
      var out = [];
      var base = Object.assign({}, o || {}, { limit: 200 });
      var step = function (before) {
        var q = Object.assign({}, base); if (before) q.before = before;
        return call('history.list', q).then(function (r) {
          out = out.concat((r && r.items) || []);
          if (r && r.next && out.length < cap) return step(r.next);
          return { items: out.slice(0, cap), state: r && r.state };
        });
      };
      return step(null);
    }
  };
  function shortText(t, a, b) { t = String(t || ''); return t.length > a + b + 1 ? t.slice(0, a) + '\u2026' + t.slice(-b) : t; }
  function histRefresh(paint) {
    paint();
    liveOn('coin', function () { histCache = {}; paint(); });
    setInterval(paint, 60000);
  }
  function rowOf(cls, cells) {
    var row = document.createElement('div');
    row.className = cls;
    cells.forEach(function (c) { var s = document.createElement('span'); s.className = c[0]; s.textContent = c[1]; if (c[2]) s.title = c[2]; row.appendChild(s); });
    return row;
  }
  function bindBoard(el) {
    var by = attr(el, 'data-covex-leaderboard') || 'received';
    var o = { by: by, limit: Number(attr(el, 'data-limit') || 10) };
    if (attr(el, 'data-since')) o.since = Number(attr(el, 'data-since'));
    if (attr(el, 'data-until')) o.until = Number(attr(el, 'data-until'));
    var empty = attr(el, 'data-covex-empty');
    histRefresh(function () {
      histRead('leaderboard', o).then(function (r) {
        var rows = (r && r.rows) || [];
        while (el.firstChild) el.removeChild(el.firstChild);
        if (!rows.length) { if (empty) { var d = document.createElement('div'); d.className = 'covex-board-empty'; d.textContent = empty; el.appendChild(d); } return; }
        rows.forEach(function (x) {
          el.appendChild(rowOf('covex-board-row', [['covex-board-rank', String(x.rank)], ['covex-board-address', shortText(x.address, 14, 6), x.address], ['covex-board-value', by === 'moves' ? String(x.value) : kasText(x.value)]]));
        });
      }, function () { /* keep what is shown */ });
    });
  }
  function bindHistory(el) {
    var o = { limit: Number(attr(el, 'data-covex-history') || 20) };
    if (attr(el, 'data-address')) o.address = attr(el, 'data-address');
    if (attr(el, 'data-kind')) o.kind = attr(el, 'data-kind');
    var empty = attr(el, 'data-covex-empty');
    histRefresh(function () {
      histRead('list', o).then(function (r) {
        var items = (r && r.items) || [];
        while (el.firstChild) el.removeChild(el.firstChild);
        if (!items.length) { if (empty) { var d = document.createElement('div'); d.className = 'covex-history-empty'; d.textContent = empty; el.appendChild(d); } return; }
        items.forEach(function (e) {
          var moved = Array.isArray(e.outputs) ? e.outputs.reduce(function (sum, x) {
            var value = sompiInteger(x && x.sompi);
            return value === null || sum === null ? null : sum + value;
          }, BigInt(0)) : null;
          el.appendChild(rowOf('covex-history-row', [['covex-history-kind', e.kind || ''], ['covex-history-time', (e.daa ? 'DAA ' + e.daa + ', ' : '') + fmtTime(e.time, 'utc')], ['covex-history-tx', shortText(e.txid, 8, 6), e.txid], ['covex-history-amount', kasText(String(moved))]]));
        });
      }, function () { /* keep what is shown */ });
    });
  }
  function bindStat(el) {
    var name = attr(el, 'data-covex-stat');
    histRefresh(function () {
      histRead('stats').then(function (r) {
        var st = r && r.stats; if (!st || st[name] === undefined || st[name] === null) return;
        var v = st[name];
        el.textContent = name === 'deposited' || name === 'received' ? kasText(v) : /_time$/.test(name) ? fmtTime(v, 'utc') : fmtNumber(Number(v), {});
      }, function () { /* keep what is shown */ });
    });
  }

  // Sound with Web Audio from the site's own files, and haptics through the Covex page.
  var audio = null, buffers = {};
  function ctx() {
    if (!audio) { var A = window.AudioContext || window.webkitAudioContext; if (!A) throw new Error('This browser has no Web Audio.'); audio = new A(); }
    if (audio.state === 'suspended') audio.resume().catch(function () {});
    return audio;
  }
  if (hasDom) ['pointerdown', 'keydown', 'touchstart'].forEach(function (t) { window.addEventListener(t, function () { if (audio && audio.state === 'suspended') audio.resume().catch(function () {}); }, { passive: true }); });
  var sound = Object.freeze({
    load: function (path) {
      var url = assetUrl(path);
      if (buffers[url]) return buffers[url];
      buffers[url] = fetch(url).then(function (r) { if (!r.ok) throw new Error('Could not read ' + path + '.'); return r.arrayBuffer(); }).then(function (b) {
        var c = ctx();
        return new Promise(function (res, rej) { var p = c.decodeAudioData(b, res, rej); if (p && p.then) p.then(res, rej); });
      });
      return buffers[url];
    },
    /* Plays a sound file. o: volume 0 to 1, loop, rate. Returns a promise of stop(). */
    play: function (path, o) {
      o = o || {};
      return sound.load(path).then(function (buf) {
        var c = ctx(); var src = c.createBufferSource(); var g = c.createGain();
        src.buffer = buf; src.loop = !!o.loop; src.playbackRate.value = Number(o.rate || 1); g.gain.value = Math.max(0, Math.min(1, o.volume === undefined ? 1 : Number(o.volume)));
        src.connect(g); g.connect(c.destination); src.start();
        return function () { try { src.stop(); } catch (e) { /* stopped */ } };
      });
    },
    context: function () { return ctx(); }
  });
  function haptic(pattern) {
    var p = Array.isArray(pattern) ? pattern : [pattern === undefined ? 20 : pattern];
    return call('ui.haptic', { pattern: p.slice(0, 10).map(function (x) { return Math.max(0, Math.min(1000, Math.round(Number(x) || 0))); }) });
  }

  // Languages. Give the texts once, or keep them as i18n/<lang>.json in the site files.
  var i18nDict = null, i18nAll = null, i18nLang = '';
  function i18nPickLang(avail) {
    var want = [];
    try { want = (navigator.languages || [navigator.language || 'en']).slice(); } catch (e) { want = ['en']; }
    for (var i = 0; i < want.length; i++) {
      var w = String(want[i]).toLowerCase();
      for (var j = 0; j < avail.length; j++) if (avail[j].toLowerCase() === w) return avail[j];
      for (var k = 0; k < avail.length; k++) if (avail[k].toLowerCase().split('-')[0] === w.split('-')[0]) return avail[k];
    }
    return avail.indexOf('en') >= 0 ? 'en' : avail[0];
  }
  function i18nT(key, vars) {
    var s = i18nDict && Object.prototype.hasOwnProperty.call(i18nDict, key) ? String(i18nDict[key]) : String(key);
    return s.replace(/\{(\w+)\}/g, function (m, n) { return vars && vars[n] !== undefined ? String(vars[n]) : m; });
  }
  function i18nApply(root) {
    if (!hasDom || !i18nDict) return;
    var r = root || document;
    var list = r.querySelectorAll ? r.querySelectorAll('[data-covex-t],[data-covex-t-attr]') : [];
    for (var i = 0; i < list.length; i++) {
      var el = list[i];
      var k = el.getAttribute('data-covex-t'); if (k) el.textContent = i18nT(k);
      var a = el.getAttribute('data-covex-t-attr');
      if (a) a.split(';').forEach(function (pair) { var p = pair.split(':'); if (p.length === 2) el.setAttribute(p[0].trim(), i18nT(p[1].trim())); });
    }
    if (hasDom && document.documentElement) document.documentElement.setAttribute('lang', i18nLang);
  }
  var i18n = Object.freeze({
    /* use({ en: {...}, da: {...} }) or load(['en', 'da'], 'i18n/'), then t('key', { name: 'x' }). */
    use: function (all, forced) {
      i18nAll = all || {}; i18nLang = forced || i18nPickLang(Object.keys(i18nAll)); i18nDict = i18nAll[i18nLang] || {};
      i18nApply(hasDom ? document : null); return i18nLang;
    },
    load: function (langs, folder) {
      var l = i18nPickLang(langs && langs.length ? langs : ['en']);
      return fetch(assetUrl(String(folder || 'i18n/').replace(/\/?$/, '/') + l + '.json')).then(function (r) { if (!r.ok) throw new Error('No texts for ' + l + '.'); return r.json(); }).then(function (d) {
        var all = {}; all[l] = d; return i18n.use(all, l);
      });
    },
    t: i18nT,
    lang: function () { return i18nLang || lang(); },
    set: function (l) { if (i18nAll && i18nAll[l]) { i18nLang = l; i18nDict = i18nAll[l]; i18nApply(hasDom ? document : null); } return i18nLang; },
    apply: function (root) { i18nApply(root); }
  });

  var covexApi = Object.freeze({
    version: 1,
    call: call,
    on: function (fn) { listeners.push(fn); },
    chain: Object.freeze({
      tip: function () { return call('chain.tip'); },
      utxos: function (address) { return call('chain.utxos', { address: address }); },
      coin: function (covenantId) { return call('chain.coin', { covenant_id: covenantId }); },
      tx: function (txid) { return call('chain.tx', { txid: txid }); }
    }),
    store: Object.freeze({
      get: function (key) { return call('store.get', { key: String(key) }).then(function (r) { return r ? r.value : null; }); },
      set: function (key, value) { return call('store.set', { key: String(key), value: String(value) }); },
      remove: function (key) { return call('store.delete', { key: String(key) }); },
      keys: function () { return call('store.keys', {}); }
    }),
    net: Object.freeze({
      get: function (path) { return call('net.get', { path: String(path) }); }
    }),
    registry: Object.freeze({
      project: function () { return call('registry.project'); },
      instances: function (contract) { return call('registry.instances', contract ? { contract: contract } : {}); },
      /* Companion contracts of this event, compiled by Covex from the signed record: name,
         companion_of, source, code_prefix_hex, code_suffix_hex, state_fields, entries,
         code_hash, script_hash. Their coins are the site's to build and read. */
      companions: function () { return call('registry.companions'); },
      companion: function (name) {
        return call('registry.companions').then(function (l) {
          for (var i = 0; i < (l || []).length; i++) if (l[i].name === name) return l[i];
          throw new Error('This event has no companion contract ' + name + '.');
        });
      }
    }),
    wallet: Object.freeze({
      address: function () { return call('wallet.address'); },
      info: function () { return call('wallet.info'); },
      connect: function () { return call('wallet.connect'); },
      /* A message signature a covenant can check (checkMsgSig): Covex Wallet hashes the message
         itself with opts.hash (personal, sha256 or blake2b) and signs it after showing it in full. */
      signMessage: function (message, opts) { var o = opts || {}; return call('wallet.signMessage', { message: String(message), hash: o.hash, scheme: o.scheme, encoding: o.encoding }); },
      /* The wallet's public key as { xonly, compressed }. The compressed 33 byte form (for ECDSA
         checks) comes from one harmless ECDSA signature that Covex Wallet shows for review. An
         ECDSA signMessage answer also carries it as public_key. */
      publicKey: function () { return call('wallet.publicKey'); },
      /* Binds a tap on el (an element or a selector) to wallet.connect, so the Covex page opens the
         wallet inside the visitor's own tap. done(info, error) is called with the result. */
      connectOnTap: function (el, done) {
        var node = typeof el === 'string' && hasDom ? document.querySelector(el) : el;
        if (!node) throw new Error('connectOnTap needs an element.');
        var go = function (e) {
          if (e && e.preventDefault) e.preventDefault();
          call('wallet.connect').then(function (r) { if (done) done(r, null); }, function (x) { if (done) done(null, x); });
        };
        node.addEventListener('click', go);
        return function () { node.removeEventListener('click', go); };
      }
    }),
    // CC-111: open the Covex Details sheet, or go back to Explore, from the event's own header.
    openDetails: function (part) { return call('page.details', part ? { part: String(part) } : {}); },
    backToExplore: function () { return call('page.explore', {}); },
    page: Object.freeze({
      info: function () { return call('page.info'); },
      on: function (name, fn) {
        if (name !== 'info' || typeof fn !== 'function') return function () {};
        infoFns.push(fn);
        if (lastInfo) { try { fn(lastInfo); } catch (e) { /* ignore */ } }
        return function () { infoFns = infoFns.filter(function (f) { return f !== fn; }); };
      },
      share: function () { return call('page.share', { copy: true }); },
      // Older hosts always copy on page.share. Only ask them for a link.
      shareCard: function () { return call('page.link', { card: true, params: routeParams }).then(function (r) { return { url: r.url, image: r.image || '' }; }); },
      details: function (part) { return call('page.details', part ? { part: String(part) } : {}); },
      theme: function (vars) { return call('page.theme', vars || {}); },
      slots: function () { fillSlots(lastInfo); }
    }),
    session: Object.freeze({
      key: function (label, create) { return call('session.key', { label: String(label), create: create !== false }); },
      forget: function (label) { return call('session.forget', { label: String(label) }); },
      secret: function (label, create) { return call('session.secret', { label: String(label), create: create !== false }); },
      reveal: function (label) { return call('session.reveal', { label: String(label) }); },
      /* A message signed with this event's move key, for covenants that check one with checkMsgSig.
         No wallet prompt: the key lives in this browser and moves no coins by signing a message.
         Same options as Covex.wallet.signMessage. Answers { signature, xonly, public_key, digest }. */
      signMessage: function (label, message, opts) { var o = opts || {}; return call('session.signMessage', { label: String(label), message: String(message), hash: o.hash, scheme: o.scheme, encoding: o.encoding }); },
      /* The move key as { xonly, compressed }: x-only for Schnorr, 33 byte compressed for ECDSA. */
      publicKey: function (label) { return call('session.publicKey', { label: String(label) }); }
    }),
    tx: Object.freeze({
      sign: function (plan) { return call('tx.sign', { plan: plan }); },
      send: function (body, checkOnly) { return call('tx.send', { body: body, check_only: !!checkOnly }); },
      hint: function (h) { return call('tx.hint', h); },
      /* Spends more than one person signs. partial(plan, note) signs this person's part and gives
         back { code, link, file_name, partial, complete, signed, needed, waiting_on }. Pass the
         link or file on; cosign(partial) adds the next person's signatures; status(partial, other)
         reads one or joins two copies; complete(partial) gives the body for Covex.tx.send. */
      partial: function (plan, note, opts) {
        var p = { plan: plan };
        if (note) p.note = String(note);
        if (opts && opts.host) p.host = true;
        return call('tx.partial', p);
      },
      /* With opts.host the spend also waits on Covex (answer.slot has its id and link), so the
         other signers find it with waiting() in their own wallet. partial may be a code, a link,
         the object, or { slot: id } for a spend that waits on Covex. */
      cosign: function (partial, opts) { return call('tx.cosign', opts && opts.host ? { partial: partial, host: true } : { partial: partial }); },
      /* Spends waiting on Covex for the connected wallet in this event: [{ id, entry, note,
         slots, signed, expires_ms, link }]. Open one with cosign({ slot: id }). */
      waiting: function () { return call('tx.waiting').then(function (r) { return Array.isArray(r) ? r : (r && Array.isArray(r.spends) ? r.spends : []); }); },
      status: function (partial, other) { return call('tx.status', other ? { partial: partial, other: other } : { partial: partial }); },
      complete: function (partial, checkOnly) { return call('tx.complete', { partial: partial, check_only: !!checkOnly }); }
    }),
    attest: Object.freeze({
      list: function (label, prefix) { return call('attest.list', prefix ? { label: String(label), prefix: String(prefix) } : { label: String(label) }); },
      verify: function (message, signature, label) { return call('attest.verify', { message: String(message), signature: String(signature), label: String(label) }); }
    }),
    oracle: (function () {
      /* Oracle feeds a project declares. A feed is one or more signers: the signer keys, how many must agree
         and how often the source updates travel in each declared attester's plain-words format line. */
      var TAG = /\s?\(feed ([a-z0-9][a-z0-9_-]*), signer (\d+) of (\d+), (\d+) needed, (?:every (\d+) s|no schedule)\)$/;
      function group(list) {
        var feeds = [];
        var by = {};
        (list || []).forEach(function (a) {
          var fmt = String(a.format || '');
          var m = TAG.exec(fmt);
          var what = (m ? fmt.slice(0, m.index) : fmt).trim();
          var s = { label: a.label, key: a.pubkey, source: a.source_url || '' };
          if (!m) { feeds.push({ name: a.label, what: what, threshold: 1, every: 0, hash: a.hash || 'blake2b256', signers: [s] }); return; }
          var f = by[m[1]];
          if (!f) { f = by[m[1]] = { name: m[1], what: what, threshold: Number(m[4]), every: m[5] ? Number(m[5]) : 0, hash: a.hash || 'blake2b256', signers: [], order: [] }; feeds.push(f); }
          f.order.push([Number(m[2]), s]);
        });
        feeds.forEach(function (f) {
          if (f.order) { f.signers = f.order.sort(function (x, y) { return x[0] - y[0]; }).map(function (p) { return p[1]; }); delete f.order; }
        });
        return feeds;
      }
      function feeds() {
        return call('registry.project').then(function (p) { return group(p && p.record && p.record.attesters); });
      }
      function read(name, prefix) {
        return feeds().then(function (list) {
          var f = list.filter(function (x) { return x.name === String(name); })[0];
          if (!f) throw new Error('This project declares no oracle feed named ' + String(name) + '.');
          return Promise.all(f.signers.map(function (s) {
            if (!s.source) return { signer: s, items: [], error: 'This signer has no source address.' };
            return call('attest.list', prefix ? { label: s.label, prefix: String(prefix) } : { label: s.label }).then(
              function (r) { return { signer: s, items: (r && r.items) || [], error: null }; },
              function (e) { return { signer: s, items: [], error: String(e && e.message || e) }; }
            );
          })).then(function (rs) {
            var order = [];
            var by = {};
            rs.forEach(function (r) {
              r.items.forEach(function (it) {
                var g = by[it.message];
                if (!g) { g = by[it.message] = { message: it.message, message_hex: it.message_hex, parts_hex: it.parts_hex, digest: it.digest, signed_by: [], signatures: {} }; order.push(g); }
                if (g.signed_by.indexOf(r.signer.label) < 0) { g.signed_by.push(r.signer.label); g.signatures[r.signer.label] = it.signature || null; }
              });
            });
            order.forEach(function (g) { g.count = g.signed_by.length; g.agreed = g.count >= f.threshold; });
            var agreed = order.filter(function (g) { return g.agreed; });
            return {
              name: f.name, what: f.what, threshold: f.threshold, every: f.every, hash: f.hash,
              signers: rs.map(function (r) { return { label: r.signer.label, key: r.signer.key, items: r.items.length, error: r.error }; }),
              items: order, agreed: agreed, latest: agreed.length ? agreed[agreed.length - 1] : null
            };
          });
        });
      }
      function watch(name, fn, opts) {
        var stopped = false;
        var timer = null;
        var wait = (opts && opts.every) || 0;
        function tick() {
          if (stopped) return;
          read(name, opts && opts.prefix).then(
            function (r) { if (!stopped) { try { fn(r, null); } catch (e) { /* ignore */ } } return r; },
            function (e) { if (!stopped) { try { fn(null, e); } catch (x) { /* ignore */ } } return null; }
          ).then(function (r) {
            if (stopped) return;
            var secs = wait || (r && r.every) || 30;
            timer = setTimeout(tick, Math.max(5, secs) * 1000);
          });
        }
        tick();
        return function () { stopped = true; if (timer) clearTimeout(timer); };
      }
      return Object.freeze({ feeds: feeds, read: read, watch: watch });
    })(),
    pages: Object.freeze({
      current: function () { var pb = pageBase(); return pb ? pb.path : 'index.html'; },
      list: function () { return call('pages.list', {}); },
      go: goPage,
      params: routeApi.params,
      set: routeApi.set,
      link: routeApi.link,
      back: routeApi.back,
      on: routeApi.on,
      mark: markCurrent
    }),
    steps: Object.freeze({
      due: function () { return call('steps.due', {}); },
      run: function (label, covenantId) { return call('steps.run', { label: String(label), covenant_id: String(covenantId) }); }
    }),
    /* On-chain chat (chat stream). Each message is a small Kaspa transaction from a chat
       key the Covex page keeps for this event, room and seat. Player to player messages are end to
       end encrypted; open messages are signed and readable by anyone. The Covex page checks every
       signature and the link from each chat key to a player wallet. The site gets plain text only:
       show it with textContent, never as HTML. Docs: Build on Covex, /guide#chat. */
    chat: (function () {
      function seatOf(o) { return o && o.seat !== undefined ? String(o.seat) : 'player'; }
      function read(room, after, opts) {
        var p = { room: String(room), after: Number(after) || 0 };
        if (opts && opts.include_muted) p.include_muted = true;
        return call('chat.read', p);
      }
      function watch(room, fn, opts) {
        var stopped = false; var timer = null; var cursor = (opts && opts.after) || 0; var busy = false;
        var every = Math.max(2, Number((opts && opts.every) || 4));
        function tick() {
          if (stopped || busy) return;
          busy = true;
          read(room, cursor, opts).then(function (r) {
            busy = false;
            if (stopped || !r) return;
            if (r.next && r.next > cursor) cursor = r.next;
            if ((r.messages && r.messages.length) || (opts && opts.always)) { try { fn(r, null); } catch (e) { /* ignore */ } }
          }, function (e) { busy = false; if (!stopped) { try { fn(null, e); } catch (x) { /* ignore */ } } }).then(function () {
            if (stopped) return;
            if (timer) clearTimeout(timer);
            timer = setTimeout(tick, every * 1000);
          });
        }
        var hear = function (name, data) { if (name === 'chat' && data && data.room === String(room)) { if (timer) clearTimeout(timer); tick(); } };
        listeners.push(hear);
        tick();
        return function () { stopped = true; if (timer) clearTimeout(timer); listeners = listeners.filter(function (f) { return f !== hear; }); };
      }
      /* An unstyled building block: one li per message with textContent only and data attributes a site
         styles itself (data-mine, data-seat, data-kind, data-readable). It never writes HTML. */
      function render(list, messages) {
        if (!list || !hasDom) return;
        (messages || []).forEach(function (m) {
          if (list.querySelector && list.querySelector('[data-chat-id="' + String(m.id).replace(/[^0-9a-z:]/gi, '') + '"]')) return;
          var li = document.createElement('li');
          li.setAttribute('data-chat-id', String(m.id).replace(/[^0-9a-z:]/gi, ''));
          li.setAttribute('data-mine', m.mine ? '1' : '0');
          li.setAttribute('data-seat', String(m.from_seat || ''));
          li.setAttribute('data-kind', String(m.kind || ''));
          li.setAttribute('data-readable', m.readable ? '1' : '0');
          li.textContent = m.readable ? String(m.text) : 'A sealed message for other players';
          list.appendChild(li);
        });
      }
      return Object.freeze({
        cost: function () { return call('chat.cost', {}); },
        key: function (room, opts) { return call('chat.key', { room: String(room), seat: seatOf(opts) }); },
        setup: function (room, opts) { var p = { room: String(room), seat: seatOf(opts) }; if (opts && opts.fund_sompi) p.fund_sompi = String(opts.fund_sompi); return call('chat.setup', p); },
        topUp: function (room, opts) { var p = { room: String(room), seat: seatOf(opts) }; if (opts && opts.sompi) p.sompi = String(opts.sompi); return call('chat.topup', p); },
        sweep: function (room, opts) { return call('chat.sweep', { room: String(room), seat: seatOf(opts) }); },
        forget: function (room, opts) { return call('chat.forget', { room: String(room), seat: seatOf(opts) }); },
        send: function (room, text, opts) {
          var p = { room: String(room), seat: seatOf(opts), text: String(text) };
          if (opts && opts.open === true) p.open = true; else if (opts && opts.to) p.to = String(opts.to).toLowerCase();
          if (opts && opts.to_seat) p.to_seat = String(opts.to_seat);
          return call('chat.send', p);
        },
        read: read,
        watch: watch,
        render: render,
        mute: function (player, on) { return call('chat.mute', { player: String(player).toLowerCase(), on: on !== false }); },
        muted: function () { return call('chat.muted', {}); }
      });
    })(),
    live: Object.freeze({
      on: liveOn,
      state: function () { return call('live.state', {}).then(function (r) { return r && r.state; }); }
    }),
    history: Object.freeze(histApi),
    storage: storage,
    storageReady: lsReady,
    assets: Object.freeze({ url: assetUrl, worker: makeWorker }),
    data: data,
    format: Object.freeze({ value: format, number: fmtNumber, kas: function (sompi, o) { return format(sompi, Object.assign({}, o || {}, { format: 'kas' })); }, time: fmtTime, span: fmtSpan }),
    time: Object.freeze({ daa: daaTime, zone: function () { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch (e) { return ''; } } }),
    bind: function (root) { scan(root || document); },
    sound: sound,
    i18n: i18n,
    ui: Object.freeze({
      open: openOut,
      fullscreen: fullscreen,
      qr: function (text, size) { return call('ui.qr', { text: String(text), size: Number(size || 192) }).then(function (r) { return r && r.svg; }); },
      confirm: function (o) { o = o || {}; return call('ui.modal', { title: String(o.title || ''), text: String(o.text || ''), ok: String(o.ok || 'OK'), cancel: o.cancel === false ? '' : String(o.cancel || 'Cancel') }).then(function (r) { return !!(r && r.ok); }); },
      alert: function (o) { o = typeof o === 'string' ? { text: o } : (o || {}); return call('ui.modal', { title: String(o.title || ''), text: String(o.text || ''), ok: String(o.ok || 'OK'), cancel: '' }).then(function () { return true; }); },
      haptic: haptic,
      toast: function (text) { return call('ui.toast', { text: String(text) }); },
      copy: function (text) { return call('ui.copy', { text: String(text) }); },
      download: function (name, mime, base64) { return call('ui.download', { name: name, mime: mime, base64: base64 }); },
      resize: function (height) { return call('ui.resize', { height: Math.round(height) }); }
    })
  });

  // Older game pages add a marker and wrap wallet calls on window.Covex (full screen focus mode
  // leaves full screen before a wallet review). The API object and its parts stay frozen. This view
  // lets such a page keep its own extra properties. Assigning to an API member is accepted but does
  // not replace it, so no API function can be swapped for another.
  var PATCHABLE = { tx: 1, wallet: 1 };
  function patchView(target) {
    if (typeof Proxy !== 'function' || !target || typeof target !== 'object') return target;
    // The view sits on an extensible copy, so a page can read API objects and list keys freely.
    var frozenTarget = target;
    target = typeof frozenTarget === 'function' ? function () { return frozenTarget.apply(this, arguments); } : {};
    Object.getOwnPropertyNames(frozenTarget).forEach(function (k) {
      if (typeof frozenTarget === 'function' && (k === 'length' || k === 'name' || k === 'prototype' || k === 'caller' || k === 'arguments')) return;
      try { Object.defineProperty(target, k, { value: frozenTarget[k], writable: true, enumerable: Object.prototype.propertyIsEnumerable.call(frozenTarget, k), configurable: true }); } catch (e) { /* ignore */ }
    });
    Object.getOwnPropertySymbols(frozenTarget).forEach(function (k) {
      try { Object.defineProperty(target, k, { value: frozenTarget[k], writable: true, enumerable: false, configurable: true }); } catch (e) { /* ignore */ }
    });
    var extras = {};
    var views = [];
    function viewOf(k, v) {
      if (!v || typeof v !== 'object') return v;
      for (var i = 0; i < views.length; i++) if (views[i].k === k && views[i].v === v) return views[i].p;
      var p = patchView(v);
      views.push({ k: k, v: v, p: p });
      return p;
    }
    return new Proxy(target, {
      get: function (t, k) {
        if (typeof k === 'string' && Object.prototype.hasOwnProperty.call(extras, k)) return extras[k];
        var v = Reflect.get(t, k, t);
        if (typeof k === 'string' && v && typeof v === 'object' && PATCHABLE[k]) return viewOf(k, v);
        return v;
      },
      set: function (t, k, v) {
        if (typeof k === 'string' && !Object.prototype.hasOwnProperty.call(target, k)) extras[k] = v;
        return true;
      },
      defineProperty: function (t, k, d) {
        if (typeof k === 'string' && !Object.prototype.hasOwnProperty.call(target, k) && 'value' in d) extras[k] = d.value;
        return true;
      },
      deleteProperty: function (t, k) {
        if (typeof k === 'string') delete extras[k];
        return true;
      },
      has: function (t, k) { return (typeof k === 'string' && Object.prototype.hasOwnProperty.call(extras, k)) || Reflect.has(t, k); },
      ownKeys: function (t) {
        var keys = Reflect.ownKeys(t);
        Object.keys(extras).forEach(function (k) { if (keys.indexOf(k) < 0) keys.push(k); });
        return keys;
      },
      getOwnPropertyDescriptor: function (t, k) {
        if (typeof k === 'string' && Object.prototype.hasOwnProperty.call(extras, k) && !Object.prototype.hasOwnProperty.call(target, k)) return { value: extras[k], writable: true, enumerable: true, configurable: true };
        var d = Reflect.getOwnPropertyDescriptor(t, k);
        if (d && 'value' in d) {
          d.configurable = true;
          d.writable = true;
          if (typeof k === 'string' && d.value && typeof d.value === 'object' && PATCHABLE[k]) d.value = viewOf(k, d.value);
        }
        return d;
      }
    });
  }
  window.Covex = patchView(covexApi);
})();

