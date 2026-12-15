/* Studio market pages: quotes and outcome explanations only. No financial actions. */
(function () {
  'use strict';
  function boot() {
    var root = document.querySelector('[data-covex-market]');
    if (!root) return;
    var symbol = root.getAttribute('data-market-symbol') || '';
    var strike = Number(root.getAttribute('data-market-strike'));
    var cutoffText = root.getAttribute('data-market-cutoff') || '';
    var cutoff = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(cutoffText) ? Date.parse(cutoffText) : NaN;
    if (Number.isFinite(cutoff) && new Date(cutoff).toISOString().replace('.000Z', 'Z') !== cutoffText) cutoff = NaN;
    var maxAge = Number(root.getAttribute('data-market-max-age')) || 60;
    var roundWindow = Number(root.getAttribute('data-market-window')) || 120;
    var quote = null;
    var receivedAt = 0;
    var selected = 'yes';
    var configured = Number.isFinite(strike) && strike > 0 && Number.isFinite(cutoff);
    var digits = symbol === 'KAS-USD' ? 5 : 2;
    // Report intrinsic content height, not the frame's viewport-sized root. Using
    // document.scrollHeight here can feed the previous frame height back forever.
    function reportMarketHeight() {
      var shell = root.querySelector('.market-shell');
      if (!shell || window.parent === window) return;
      var style = window.getComputedStyle(root);
      var height = Math.ceil(shell.getBoundingClientRect().height
        + (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0));
      if (height > 0) window.parent.postMessage({ type: 'COVENANT_MARKET_HEIGHT', height: height }, '*');
    }
    function fill(selector, value) {
      root.querySelectorAll(selector).forEach(function (el) { el.textContent = value; });
    }
    function usd(n) {
      return n.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: digits, maximumFractionDigits: digits });
    }
    function showCondition(side) {
      selected = side;
      root.querySelectorAll('[data-market-outcome]').forEach(function (button) {
        button.setAttribute('aria-pressed', String(button.getAttribute('data-market-outcome') === side));
      });
      fill('[data-market-condition]', configured
        ? (side === 'yes' ? 'YES requires an eligible reference price at or above ' : 'NO requires an eligible reference price below ') + usd(strike) + '. The displayed spot quote does not resolve this event.'
        : 'Set a target and an exact UTC cutoff in the page code to define the ' + side.toUpperCase() + ' condition.');
    }
    function tick() {
      if (!configured) {
        fill('[data-market-countdown]', 'Set the UTC cutoff');
        fill('[data-market-phase]', 'Draft terms');
      } else if (Date.now() >= cutoff) {
        fill('[data-market-countdown]', 'Cutoff reached');
        fill('[data-market-phase]', 'Awaiting resolution');
      } else {
        var remaining = Math.max(0, Math.floor((cutoff - Date.now()) / 1000));
        var days = Math.floor(remaining / 86400);
        var hours = Math.floor(remaining % 86400 / 3600);
        var minutes = Math.floor(remaining % 3600 / 60);
        fill('[data-market-countdown]', (days ? days + 'd ' : '') + hours + 'h ' + minutes + 'm');
        fill('[data-market-phase]', 'Awaiting cutoff');
      }
      if (!quote) return;
      var knownAge = typeof quote.age_seconds === 'number' && Number.isFinite(quote.age_seconds) && quote.age_seconds >= 0;
      var age = knownAge ? quote.age_seconds + (Date.now() - receivedAt) / 1000 : NaN;
      var fresh = quote.fresh === true && knownAge && age <= maxAge;
      root.setAttribute('data-quote-state', fresh ? 'fresh' : 'stale');
      fill('[data-market-freshness]', !knownAge ? 'Freshness unavailable' : fresh ? 'Fresh quote' : 'Quote is stale');
      fill('[data-market-age]', knownAge ? Math.floor(age) + 's old' : 'Age not supplied');
    }
    function applyQuote(data) {
      if (!data || data.symbol !== symbol) return;
      if (typeof data.price !== 'number' || !Number.isFinite(data.price) || data.price <= 0) return;
      quote = data;
      receivedAt = Date.now();
      fill('[data-market-price]', usd(data.price));
      root.querySelectorAll('[data-market-price]').forEach(function (el) { el.removeAttribute('data-unavailable'); });
      fill('[data-market-provider]', symbol);
      fill('[data-market-request]', 'Live quote. Display only.');
      fill('[data-market-distance]', Number.isFinite(strike) && strike > 0
        ? usd(Math.abs(data.price - strike)) + (data.price >= strike ? ' above target' : ' below target')
        : 'Set a target to compare');
      tick();
    }
    function requestQuote() {
      if (document.hidden || !/^(BTC|KAS)-USD$/.test(symbol)) return;
      if (window.Covex && typeof window.Covex.feed === 'function') {
        window.Covex.feed({ source: 'signed', symbol: symbol }).catch(function () {});
      }
      fetch('/api/attestor/feed/' + encodeURIComponent(symbol)).then(function (r) {
        return r.ok ? r.json() : Promise.reject();
      }).then(function (feed) {
        var rnd = (feed && feed.round) || {};
        var price = Number(rnd.price);
        if (!isFinite(price) && rnd.price_e8 != null) price = Number(rnd.price_e8) / 1e8;
        applyQuote({
          symbol: symbol,
          price: price,
          source: 'signed feed',
          age_seconds: feed.age_seconds,
          fresh: feed.fresh === true,
        });
      }).catch(function () {});
    }
    fill('[data-market-symbol]', symbol);
    fill('[data-market-target]', Number.isFinite(strike) && strike > 0 ? usd(strike) : 'your target');
    fill('[data-market-cutoff]', Number.isFinite(cutoff) ? cutoffText.replace('T', ' ').replace('Z', ' UTC') : 'Not set');
    fill('[data-market-max-age]', maxAge + ' seconds');
    fill('[data-market-window]', roundWindow + ' seconds');
    showCondition(selected);
    root.querySelectorAll('[data-market-outcome]').forEach(function (button) {
      button.addEventListener('click', function () { showCondition(button.getAttribute('data-market-outcome')); });
    });
    root.querySelectorAll('[data-market-refresh]').forEach(function (button) {
      button.addEventListener('click', function () {
        requestQuote();
        fill('[data-market-request]', 'Quote requested. Waiting for the provider.');
      });
    });
    root.setAttribute('data-theme', 'dark');
    root.querySelectorAll('[data-market-theme]').forEach(function (button) {
      button.setAttribute('hidden', 'hidden');
      button.setAttribute('aria-hidden', 'true');
    });
    window.addEventListener('message', function (event) {
      if (event.source !== window.parent) return;
      var data = event.data;
      if (data && data.type === 'COVENANT_PRICE_ERROR' && data.symbol === symbol) {
        fill('[data-market-freshness]', quote ? 'Refresh unavailable' : 'Quote unavailable');
        fill('[data-market-request]', 'The provider did not return a valid quote.');
        return;
      }
      if (!data || data.type !== 'COVENANT_PRICE' || data.symbol !== symbol) return;
      applyQuote(data);
    });
    tick();
    reportMarketHeight();
    var shell = root.querySelector('.market-shell');
    if (shell && typeof ResizeObserver !== 'undefined') new ResizeObserver(reportMarketHeight).observe(shell);
    window.addEventListener('resize', reportMarketHeight);
    requestQuote();
    setInterval(tick, 1000);
    setInterval(requestQuote, 15000);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) { tick(); requestQuote(); } });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
