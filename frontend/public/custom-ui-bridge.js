/* Covex custom-UI bridge: wires reviewed intents and display data in sandboxed
   creator pages. The parent validates every request and the wallet remains the
   approval boundary for user-originated transactions. */
(function () {
  var hist = [];
  var lastYes = 0.5;

  function amt() {
    var el = document.getElementById('amt');
    var n = el ? Number(el.value) : 1;
    return Number.isFinite(n) && n > 0 ? n : 1;
  }
  function pick(side) {
    var a = document.getElementById('rowA');
    var b = document.getElementById('rowB');
    if (a) {
      a.classList.toggle('active-a', side === 'yes');
      a.classList.toggle('on-a', side === 'yes');
    }
    if (b) {
      b.classList.toggle('active-b', side === 'no');
      b.classList.toggle('on-b', side === 'no');
    }
  }
  function set(id, text) {
    var el = document.getElementById(id);
    if (el) el.textContent = text;
  }
  function fmtKas(n) {
    if (!Number.isFinite(n)) return '0';
    if (n >= 1000) return n.toLocaleString(undefined, { maximumFractionDigits: 1 });
    return n.toLocaleString(undefined, { maximumFractionDigits: 4 });
  }
  function chartPoints(values, w, h) {
    if (!values.length) return '';
    var n = values.length;
    return values.map(function (v, i) {
      var x = n === 1 ? 0 : (i / (n - 1)) * w;
      var y = (1 - v) * h;
      return x.toFixed(1) + ',' + y.toFixed(1);
    }).join(' ');
  }
  function drawChart(pA) {
    lastYes = pA;
    hist.push(pA);
    if (hist.length > 18) hist.shift();
    while (hist.length < 2) hist.unshift(pA);
    var w = 360, h = 170;
    var aPts = chartPoints(hist, w, h);
    var bPts = chartPoints(hist.map(function (v) { return 1 - v; }), w, h);
    var area = '0,' + h + ' ' + aPts + ' ' + w + ',' + h;
    var lineA = document.getElementById('lineA');
    var lineB = document.getElementById('lineB');
    var areaA = document.getElementById('areaA');
    if (lineA) lineA.setAttribute('points', aPts);
    if (lineB) lineB.setAttribute('points', bPts);
    if (areaA) areaA.setAttribute('points', area);
    var by = document.getElementById('barYes');
    var bn = document.getElementById('barNo');
    if (by) by.style.width = (pA * 100).toFixed(2) + '%';
    if (bn) bn.style.width = ((1 - pA) * 100).toFixed(2) + '%';
    var histEl = document.getElementById('hist');
    if (histEl) {
      var bars = histEl.querySelectorAll('b');
      var totScale = Math.max.apply(null, hist.map(function (v) { return 0.35 + v * 0.65; })) || 1;
      for (var i = 0; i < bars.length; i++) {
        var src = hist[Math.min(hist.length - 1, Math.floor(i * hist.length / bars.length))];
        bars[i].style.height = Math.max(12, Math.round((0.28 + src * 0.72) * 100 / totScale)) + '%';
      }
    }
  }
  function applyPools(yesKas, noKas) {
    var ya = Number(yesKas);
    var na = Number(noKas);
    if (!Number.isFinite(ya)) ya = 0;
    if (!Number.isFinite(na)) na = 0;
    var tot = ya + na;
    var pA = tot > 0 ? ya / tot : 0.5;
    var pB = tot > 0 ? na / tot : 0.5;
    set('volA', fmtKas(ya) + ' KAS in pool');
    set('volB', fmtKas(na) + ' KAS in pool');
    set('pctA', Math.round(pA * 100) + '%');
    set('pctB', Math.round(pB * 100) + '%');
    set('oddsA', (pA > 0 ? (1 / pA) : 0).toFixed(2) + 'x');
    set('oddsB', (pB > 0 ? (1 / pB) : 0).toFixed(2) + 'x');
    set('vol', fmtKas(tot) + ' KAS');
    set('liq', fmtKas(tot) + ' KAS');
    set('chanceBig', Math.round(pA * 100) + '%');
    drawChart(pA);
  }
  function tickClock() {
    var el = document.getElementById('clock');
    if (!el) return;
    var end = Date.UTC(2026, 8, 16, 18, 0, 0);
    var ms = end - Date.now();
    if (ms <= 0) { el.textContent = 'Awaiting attestation'; return; }
    var s = Math.floor(ms / 1000);
    var d = Math.floor(s / 86400); s -= d * 86400;
    var h = Math.floor(s / 3600); s -= h * 3600;
    var m = Math.floor(s / 60);
    el.textContent = (d ? d + 'd ' : '') + h + 'h ' + m + 'm';
  }
  function bet(side) {
    pick(side);
    var err = document.getElementById('err');
    if (err) err.textContent = '';
    try {
      if (!window.parent || window.parent === window) {
        if (err) err.textContent = 'Open this market on covex.studio to sign with your wallet.';
        return;
      }
      window.parent.postMessage({
        type: 'COVENANT_ACTION',
        action: 'outcome',
        outcome: side,
        amountKas: amt(),
      }, '*');
    } catch (e) {
      if (err) err.textContent = e.message || String(e);
    }
  }
  function boot() {
    document.querySelectorAll('[data-covex-bet]').forEach(function (el) {
      el.addEventListener('click', function (e) {
        e.preventDefault();
        bet(el.getAttribute('data-covex-bet') || 'yes');
      });
    });
    document.querySelectorAll('[data-covex-amt]').forEach(function (el) {
      el.addEventListener('click', function () {
        var input = document.getElementById('amt');
        if (input) input.value = el.getAttribute('data-covex-amt') || '1';
      });
    });
    document.querySelectorAll('[data-covex-pick]').forEach(function (el) {
      el.addEventListener('click', function () {
        pick(el.getAttribute('data-covex-pick') || 'yes');
      });
    });
    document.querySelectorAll('[data-covex-nav]').forEach(function (el) {
      el.addEventListener('click', function (e) {
        var href = el.getAttribute('data-covex-nav') || el.getAttribute('href');
        if (!href) return;
        e.preventDefault();
        try { parent.postMessage({ type: 'COVENANT_NAV', href: href }, '*'); } catch { /* The parent frame may already have closed. */ }
      });
    });
    function covexReq(type, extra, replyType) {
      return new Promise(function (resolve, reject) {
        var id = 'r' + Date.now().toString(36) + Math.random().toString(16).slice(2);
        var done = false;
        function on(e) {
          var msg = e && e.data;
          if (!msg || msg.reqId !== id) return;
          if (replyType && msg.type !== replyType) return;
          done = true;
          window.removeEventListener('message', on);
          if (msg.ok === false) reject(new Error(msg.error || 'request failed'));
          else resolve(msg);
        }
        window.addEventListener('message', on);
        try { parent.postMessage(Object.assign({ type: type, reqId: id }, extra || {}), '*'); }
        catch (err) { done = true; window.removeEventListener('message', on); reject(err); return; }
        setTimeout(function () {
          if (done) return;
          window.removeEventListener('message', on);
          reject(new Error('timeout'));
        }, 120000);
      });
    }
    window.Covex = {
      BOARD: { light: '#eeeed2', dark: '#769656' },
      engines: {
        chess: 'https://covex.studio/vendor/chess.esm.js',
        checkers: 'https://covex.studio/vendor/checkers.esm.js',
      },
      bet: function (side, n) {
        if (n) {
          var input = document.getElementById('amt');
          if (input) input.value = String(n);
        }
        bet(side);
      },
      nav: function (href) {
        parent.postMessage({ type: 'COVENANT_NAV', href: href }, '*');
      },
      stateGet: function (tableId) {
        return covexReq('COVENANT_STATE_GET', { tableId: tableId }, 'COVENANT_STATE');
      },
      stateSet: function (tableId, data) {
        return covexReq('COVENANT_STATE_SET', { tableId: tableId, chess: data, data: data }, 'COVENANT_STATE');
      },
      watchState: function (tableId, cb, ms) {
        var tick = function () {
          window.Covex.stateGet(tableId).then(cb).catch(function () {});
        };
        tick();
        var id = setInterval(tick, ms || 1500);
        return function () { clearInterval(id); };
      },
      deploy: function (stakeKas, redeem) {
        return covexReq('COVENANT_DEPLOY', { stakeKas: stakeKas, redeem: redeem || { kind: 'singlesig' } }, 'COVENANT_DEPLOYED');
      },
      send: function (to, amountKas) {
        return covexReq('COVENANT_SEND', { to: to, amountKas: amountKas }, 'COVENANT_SENT');
      },
      spend: function (destination, deployTxId, redeemHex, extra) {
        extra = extra || {};
        return covexReq('COVENANT_SPEND', {
          destination: destination,
          deployTxId: deployTxId,
          redeemHex: redeemHex,
          redeemKind: extra.redeemKind,
          branch: extra.branch,
        }, 'COVENANT_SPENT');
      },
      // CC-47: call one entry of ANY covenant coin. req = { target: { covenantId | address, redeemHex? },
      // source, constructorArgs, entry, values, stateFields, outputs: [{ to, kas } | { keep: true, state, kas | rest }
      // | { spawn: true, source, constructorArgs, kas, group }], lockTime?, sequence? }. The wallet pays the fee and
      // shows every output; the engine checks it before it is sent. Resolves { txid, next, spawned }.
      call: function (req) {
        req = req || {};
        return covexReq('COVENANT_CALL', {
          target: req.target, source: req.source, constructorArgs: req.constructorArgs, entry: req.entry,
          values: req.values, stateFields: req.stateFields, outputs: req.outputs, lockTime: req.lockTime, sequence: req.sequence,
        }, 'COVENANT_CALLED');
      },
      // CC-47: the live coin of a covenant ({ covenantId } or { address }) with its script when known.
      coin: function (q) {
        q = q || {};
        return covexReq('COVENANT_COIN_GET', { covenantId: q.covenantId, address: q.address }, 'COVENANT_COIN');
      },
      assignSides: function (a, b, salt) {
        var s = String([String(a || '').toLowerCase(), String(b || '').toLowerCase()].sort().join('|') + '|' + (salt || ''));
        var h = 2166136261;
        for (var i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
        return (h >>> 0) % 2 === 0
          ? { white: String(a).toLowerCase(), black: String(b).toLowerCase() }
          : { white: String(b).toLowerCase(), black: String(a).toLowerCase() };
      },
      onBoot: function (cb) {
        if (window.Covex.boot) cb(window.Covex.boot);
        window.addEventListener('covex-boot', function (e) { cb(e.detail); });
      },
      feed: function (spec) {
        spec = spec || {};
        parent.postMessage({
          type: 'COVENANT_FEED_SUBSCRIBE',
          source: spec.source,
          symbol: spec.symbol,
          url: spec.url,
          path: spec.path || spec.jsonPath,
          strike: spec.strike,
        }, '*');
        if (spec.url) {
          return covexReq('COVENANT_FEED_GET', { url: spec.url, path: spec.path || spec.jsonPath }, 'COVENANT_FEED');
        }
        return Promise.resolve({ ok: true, subscribed: true });
      },
      names: {
        lookup: function (name) {
          return covexReq('COVENANT_NAMES', { op: 'lookup', name: name }, 'COVENANT_NAMES');
        },
        quote: function (name) {
          return covexReq('COVENANT_NAMES', { op: 'quote', name: name }, 'COVENANT_NAMES');
        },
        inscribe: function (name) {
          return covexReq('COVENANT_NAMES', { op: 'inscribe', name: name }, 'COVENANT_NAMES');
        },
        finish: function (name) {
          return covexReq('COVENANT_NAMES', { op: 'finish', name: name }, 'COVENANT_NAMES');
        },
        transfer: function (name, to) {
          return covexReq('COVENANT_NAMES', { op: 'transfer', name: name, to: to }, 'COVENANT_NAMES');
        },
        release: function (name) {
          return covexReq('COVENANT_NAMES', { op: 'release', name: name }, 'COVENANT_NAMES');
        },
        records: function (name, records) {
          return covexReq('COVENANT_NAMES', { op: 'records', name: name, records: records }, 'COVENANT_NAMES');
        },
        directory: function () {
          return covexReq('COVENANT_NAMES', { op: 'directory' }, 'COVENANT_NAMES');
        },
        prices: function () {
          return covexReq('COVENANT_NAMES', { op: 'prices' }, 'COVENANT_NAMES');
        },
      },
      help: function () {
        return {
          board: window.Covex.BOARD,
          engines: window.Covex.engines,
          oracles: {
            custom: 'data-covex-feed="https://…" data-covex-json="path.to.price"',
          },
          methods: [
            'Covex.deploy(kas, redeem) → propose one supported covenant deployment',
            'Covex.send(kaspa:addr, kas) → propose an ordinary wallet transfer, never a pooled contribution',
            'Covex.spend(destination, currentPageTx, redeemHex, { branch }) → propose a supported spend of this page covenant only',
            'Covex.call({ target, source, entry, values, outputs }) → call any covenant entry; outputs pay, keep with new state, or spawn a new covenant',
            'Covex.coin({ covenantId | address }) → the live coin of a covenant and its script when known',
            'Covex.stateGet / stateSet / watchState → shared game JSON',
            'Covex.assignSides(a,b,salt) → random White/Black',
            'Covex.bet(yes|no, kas) → Request a wallet action; support depends on the decoded covenant',
            'Covex.feed({ source, symbol, url, path, strike }) → display quote; not a final attestation',
            'Covex.names.lookup(name) / quote(name) / directory() / prices() → live .k directory through the host',
            'Covex.names.inscribe(name) → host Inscribe board; iframe clicks cannot open Covex Wallet',
            'Covex.names.finish / transfer / release / records → host board for wallet signing',
            'data-covex-price="BTC-USD" data-covex-feed="https://…"',
          ],
        };
      },
    };
    window.addEventListener('message', function (e) {
      var d = e && e.data;
      if (!d || d.type !== 'COVENANT_POOL') return;
      applyPools(d.yesKas, d.noKas);
    });
    window.addEventListener('message', function (e) {
      var d = e && e.data;
      if (!d || d.type !== 'COVENANT_LIVE') return;
      applyLive(d);
    });
    window.addEventListener('message', function (e) {
      var d = e && e.data;
      if (!d || d.type !== 'COVENANT_BOOT') return;
      window.Covex = window.Covex || {};
      window.Covex.boot = d;
      try { window.dispatchEvent(new CustomEvent('covex-boot', { detail: d })); } catch { /* The parent frame may already have closed. */ }
    });
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({ type: 'COVENANT_POOL_READY' }, '*');
    }
    function reportHeight() {
      var h = Math.max(
        document.body ? document.body.scrollHeight : 0,
        document.documentElement ? document.documentElement.scrollHeight : 0
      );
      if (window.parent && window.parent !== window && h) {
        window.parent.postMessage({ type: 'COVENANT_UI_HEIGHT', height: h }, '*');
      }
    }
    reportHeight();
    setTimeout(reportHeight, 50);
    setTimeout(reportHeight, 400);
    if (typeof ResizeObserver !== 'undefined' && document.body) {
      new ResizeObserver(reportHeight).observe(document.body);
    }
    window.addEventListener('resize', reportHeight);
    tickClock();
    setInterval(tickClock, 30000);
    drawChart(lastYes);
    pollDisplayPrices();
    setInterval(pollDisplayPrices, 8000);
    pollLocked();
    setInterval(pollLocked, 15000);
    window.addEventListener('message', function (e) {
      var d = e && e.data;
      if (!d || d.type !== 'COVENANT_PRICE') return;
      applyPrice(d);
    });
  }
  function priceWidgets() {
    var nodes = document.querySelectorAll('[data-covex-price]');
    var out = [];
    for (var i = 0; i < nodes.length; i++) {
      var raw = (nodes[i].getAttribute('data-covex-price') || '').trim();
      if (raw) out.push(nodes[i]);
    }
    if (out.length) return out;
    if (document.body && (document.body.getAttribute('data-covex-price') || '').trim()) return [document.body];
    return [];
  }
  function widgetSymbol(el) {
    return ((el && el.getAttribute('data-covex-price')) || '').trim().toUpperCase();
  }
  function widgetStrike(el, symbol) {
    var s = Number(el && el.getAttribute('data-covex-strike'));
    if (Number.isFinite(s) && s > 0) return s;
    var bodyStrike = Number(document.body && document.body.getAttribute('data-covex-strike'));
    if (Number.isFinite(bodyStrike) && bodyStrike > 0) return bodyStrike;
    if ((symbol || '').indexOf('KAS') >= 0) return 0.2074;
    if ((symbol || '').indexOf('BTC') >= 0) return 78000;
    return NaN;
  }
  function pageTx() {
    return (document.body && document.body.getAttribute('data-covex-tx')) || '';
  }
  function fmtUsd(n, digits) {
    if (!Number.isFinite(n)) return '-';
    return n.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: digits, maximumFractionDigits: digits });
  }
  function fillSel(root, sel, text) {
    var list = root.querySelectorAll(sel);
    for (var i = 0; i < list.length; i++) list[i].textContent = text;
    if (sel.charAt(0) === '#') {
      var el = document.getElementById(sel.slice(1));
      if (el) el.textContent = text;
    }
  }
  function applyPrice(d, root) {
    if (!d) return;
    var price = Number(d.price);
    var symbol = String(d.symbol || '').toUpperCase();
    var pageSymbol = inferSymbol(document.body, Number(document.body && document.body.getAttribute('data-covex-strike')));
    if (symbol && pageSymbol && symbol !== pageSymbol) return;
    if (root && root.getAttribute) {
      var widgetSym = inferSymbol(root, widgetStrike(root, widgetSymbol(root)));
      if (widgetSym && symbol && widgetSym !== symbol) return;
    }
    var digits = (symbol.indexOf('KAS') >= 0) ? 5 : 2;
    var strike = Number(d.strike);
    var scope = root || document;
    if (Number.isFinite(price)) {
      var formatted = fmtUsd(price, digits);
      fillSel(scope, '[data-covex-price-value]', formatted);
      var spot = document.getElementById('spot');
      if (spot) {
        spot.textContent = formatted;
        spot.classList.toggle('up', d.up !== false);
        spot.classList.toggle('down', d.up === false);
      }
    }
    if (Number.isFinite(price) && Number.isFinite(strike) && strike > 0) {
      var delta = price - strike;
      var pct = (delta / strike) * 100;
      var toGo = (delta >= 0 ? fmtUsd(delta, digits) + ' above strike' : fmtUsd(Math.abs(delta), digits) + ' to strike')
        + ' · ' + (pct >= 0 ? '+' : '') + pct.toFixed(2) + '%';
      fillSel(scope, '[data-covex-price-delta]', toGo);
      var deltaEl = document.getElementById('spotDelta');
      if (deltaEl) deltaEl.textContent = toGo;
    }
    var source = d.source || (d.sources_used != null
      ? (d.sources_used + '/' + (d.sources_available || '?') + ' sources')
      : '');
    if (source) {
      fillSel(scope, '[data-covex-price-source]', source);
      var src = document.getElementById('srcCount');
      if (src) src.textContent = source;
    }
    if (d.age_seconds != null) {
      var age = Number(d.age_seconds);
      var ageLabel = (age < 60 ? Math.round(age) + 's ago' : Math.round(age / 60) + 'm ago') + (d.fresh === false ? ' · stale' : '');
      var ageEl = document.getElementById('spotAge');
      if (ageEl) ageEl.textContent = ageLabel;
    }
  }

  function fillLive(attr, text) {
    var nodes = document.querySelectorAll('[data-covex-live="' + attr + '"]');
    for (var i = 0; i < nodes.length; i++) nodes[i].textContent = text;
  }
  function applyLive(d) {
    if (!d || typeof d !== 'object') return;
    if (d.lockedKas != null && isFinite(Number(d.lockedKas))) {
      var locked = Number(d.lockedKas).toLocaleString() + ' KAS';
      fillLive('locked', locked);
      var lockedNodes = document.querySelectorAll('[data-covex-locked]');
      for (var i = 0; i < lockedNodes.length; i++) lockedNodes[i].textContent = locked;
    }
    if (d.tipDaa != null && isFinite(Number(d.tipDaa))) fillLive('daa', Number(d.tipDaa).toLocaleString());
    if (d.blocksRemaining != null && isFinite(Number(d.blocksRemaining))) fillLive('remaining', Number(d.blocksRemaining).toLocaleString());
    if (d.blocksAged != null && isFinite(Number(d.blocksAged))) fillLive('age', Number(d.blocksAged).toLocaleString());
    if (d.txCount != null) fillLive('actions', String(d.txCount));
    if (d.status) fillLive('status', String(d.status));
    try { window.dispatchEvent(new CustomEvent('covex-live', { detail: d })); } catch (e) { /* preview */ }
  }
  function pollLocked() {
    var nodes = document.querySelectorAll('[data-covex-locked]');
    for (var i = 0; i < nodes.length; i++) {
      (function (el) {
        var addr = (el.getAttribute('data-covex-locked') || '').trim();
        if (!addr) return;
        fetch('https://covex.studio/api/balance/' + encodeURIComponent(addr) + '?network=mainnet')
          .then(function (r) { return r.ok ? r.json() : Promise.reject(); })
          .then(function (d) {
            var sompi = Number(d.balance != null ? d.balance : d.balance_sompi);
            if (!isFinite(sompi)) return;
            el.textContent = (sompi / 1e8).toFixed(2) + ' KAS';
          })
          .catch(function () {});
      })(nodes[i]);
    }
  }
  function signedFeedQuote(symbol) {
    return fetch('https://covex.studio/api/attestor/feed/' + encodeURIComponent(symbol)).then(function (r) {
      return r.ok ? r.json() : Promise.reject();
    }).then(function (feed) {
      var rnd = (feed && feed.round) || {};
      var price = Number(rnd.price);
      if (!isFinite(price) && rnd.price_e8 != null) price = Number(rnd.price_e8) / 1e8;
      if (!isFinite(price) || price <= 0) return Promise.reject();
      return {
        symbol: symbol,
        price: price,
        source: 'signed feed',
        age_seconds: feed.age_seconds,
        fresh: feed.fresh,
        sources_used: rnd.sources_used,
        sources_available: rnd.sources_available,
        spread_bps: rnd.spread_bps,
        used_names: rnd.used_names,
      };
    });
  }
  function studioQuote(symbol) {
    var tx = pageTx();
    if (!tx) return Promise.reject();
    return fetch('https://covex.studio/api/terminal-config/' + encodeURIComponent(tx)).then(function (r) {
      return r.ok ? r.json() : Promise.reject();
    }).then(function (d) {
      var theme = d && d.config && d.config.theme;
      var k = theme && (theme.feed || theme.oracle || theme.kaspa);
      if (!k || k.price == null) return Promise.reject();
      if (symbol && String(k.symbol || '').toUpperCase() !== symbol) return Promise.reject();
      k.source = k.source || 'signed feed';
      return k;
    });
  }
  function inferSymbol(el, strike) {
    var s = widgetSymbol(el);
    if (s === 'BTC' || s === 'BTCUSD' || s === 'XBT-USD' || s === 'XBTUSD') return 'BTC-USD';
    if (s === 'KAS' || s === 'KASUSD') return 'KAS-USD';
    if (s) return s;
    var body = document.body;
    var fromBody = ((body && (body.getAttribute('data-covex-price') || body.getAttribute('data-asset') || body.getAttribute('data-symbol'))) || '').trim().toUpperCase();
    if (fromBody === 'BTC' || fromBody === 'BTCUSD') return 'BTC-USD';
    if (fromBody === 'KAS' || fromBody === 'KASUSD') return 'KAS-USD';
    if (fromBody) return fromBody;
    if (Number.isFinite(strike) && strike >= 100) return 'BTC-USD';
    if (Number.isFinite(strike) && strike > 0 && strike < 10) return 'KAS-USD';
    return '';
  }
  function pollOne(el) {
    var symbolHint = widgetSymbol(el);
    var strike = widgetStrike(el, symbolHint);
    var symbol = inferSymbol(el, strike);
    if (!symbol) return;
    function done(d) {
      if (!d) return;
      d.symbol = d.symbol || symbol;
      if (d.symbol !== symbol) return;
      d.strike = Number.isFinite(Number(d.strike)) ? d.strike : strike;
      applyPrice(d, el);
    }
    signedFeedQuote(symbol).then(done).catch(function () {
      studioQuote(symbol).then(done).catch(function () {});
    });
  }
  function pollDisplayPrices() {
    var widgets = priceWidgets();
    if (!widgets.length) {
      var fallback = inferSymbol(document.body, Number(document.body && document.body.getAttribute('data-covex-strike')));
      if (fallback) {
        try {
          parent.postMessage({ type: 'COVENANT_FEED_SUBSCRIBE', source: (document.body && document.body.getAttribute('data-covex-oracle')) || '', symbol: fallback, strike: widgetStrike(document.body, fallback) }, '*');
        } catch { /* preview */ }
        pollOne(document.body);
      }
      return;
    }
    widgets.forEach(function (el) {
      var symbol = inferSymbol(el, widgetStrike(el, widgetSymbol(el)));
      if (!symbol) return;
      var strike = widgetStrike(el, symbol);
      var url = (el.getAttribute('data-covex-feed') || '').trim();
      if (/kaspa\.org\/info\/price/i.test(url)) url = '';
      var path = (el.getAttribute('data-covex-json') || '').trim();
      try {
        parent.postMessage({
          type: 'COVENANT_FEED_SUBSCRIBE',
          source: (el.getAttribute('data-covex-oracle') || '').trim(),
          symbol: symbol,
          url: url,
          path: path,
          strike: strike,
        }, '*');
      } catch { /* preview */ }
      pollOne(el);
    });
  }
  function showWebsiteNotice(text) {
    var note = String(text || '');
    if (!note) return;
    var el = document.getElementById('msg') || document.getElementById('err');
    if (!el) {
      el = document.createElement('p');
      el.id = 'msg';
      el.setAttribute('role', 'status');
      var host = document.body || document.documentElement;
      if (host) host.appendChild(el);
    }
    el.textContent = note;
  }
  window.addEventListener('message', function (e) {
    var d = e && e.data;
    if (!d || d.type !== 'COVENANT_NOTICE') return;
    showWebsiteNotice(d.message || d.notice || '');
  });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();

;(function () {
  if (document.getElementById('cvx-readable-text')) return;
  var s = document.createElement('style');
  s.id = 'cvx-readable-text';
  s.textContent = [
    'html,body{color:#f4f7fa!important}',
    'body::before{content:"";position:fixed;inset:0;pointer-events:none;z-index:0;background:linear-gradient(180deg,rgba(5,7,11,.58) 0%,rgba(5,7,11,.72) 42%,rgba(5,7,11,.94) 100%)}',
    '.wrap,.page{position:relative;z-index:1}',
    'h1,.sub,.clock-date,.live-price,.live-meta,.you,.status,.name{color:#f7fbff!important;text-shadow:0 2px 14px rgba(0,0,0,.95),0 0 2px #000}',
    '.sub,.meta,.clock-daa,.live-src,.msg,.deadline,.trust{color:#e4edf4!important;text-shadow:0 1px 8px rgba(0,0,0,.9)}',
    '.card,.clock,.live,.amt{background:rgba(5,7,11,.92)!important}',
    '.kicker span{background:rgba(5,7,11,.88)!important;color:#49EACB!important}',
    '.live-sym{color:#49EACB!important;text-shadow:0 1px 8px #000}'
  ].join('');
  document.head.appendChild(s);
})();
