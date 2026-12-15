;(function () {
  if (window.__cvxStudioMarket) return;
  window.__cvxStudioMarket = true;
  var body = document.body;
  var HA = body.getAttribute('data-hash-a') || '';
  var HB = body.getAttribute('data-hash-b') || '';
  var RID = body.getAttribute('data-request-id') || '';
  var LOCK = Number(body.getAttribute('data-lock') || '200000');
  var DEADLINE = Number(body.getAttribute('data-deadline-daa') || '0');
  var RESOLVE_ISO = body.getAttribute('data-resolve-at') || '';
  var DAA_PER_SEC = 10;
  var ATTESTOR = '/api/attestor';
  var TICKET_KEY = 'cvx.ticket.' + (RID || 'none');
  var side = 0;
  var lastTicket = null;
  var tipDaa = 0;
  var observationDue = false;
  var attested = false;
  try {
    var saved = localStorage.getItem(TICKET_KEY);
    if (saved) lastTicket = JSON.parse(saved);
  } catch (e) { lastTicket = null; }
  var $ = function (id) { return document.getElementById(id); };
  function redeemFor(s) {
    return {
      kind: 'conditional_pool',
      side: s,
      hash_a_hex: HA,
      hash_b_hex: HB,
      lock_daa: LOCK,
      fee_sompi: 600000
    };
  }
  function setText(id, t) { if ($(id)) $(id).textContent = t; }
  function fmtInt(n) {
    return Math.max(0, Math.floor(n)).toLocaleString();
  }
  function pad(n) { return ('0' + Math.max(0, Math.floor(n))).slice(-2); }
  function requireMainnet() {
    var net = (window.Covex && Covex.boot && Covex.boot.network) || '';
    var n = String(net).toLowerCase();
    if (n && n !== 'mainnet' && n !== 'mainnet-1' && n.indexOf('kaspa_mainnet') < 0 && n.indexOf('test') >= 0) {
      throw new Error('Mainnet only. This wallet is not on Kaspa mainnet.');
    }
    if (n && (n.indexOf('test') >= 0 || n.indexOf('tn12') >= 0 || n.indexOf('devnet') >= 0)) {
      throw new Error('Mainnet only. Refusing testnet or TN12.');
    }
  }
  function setBuyEnabled(on) {
    var b = $('buy');
    if (!b) return;
    b.disabled = !on;
    b.setAttribute('aria-disabled', on ? 'false' : 'true');
  }
  function ensureTicks() {
    if ($('tD')) return;
    var host = $('countTime');
    if (!host) return;
    host.className = 'clock-row';
    host.innerHTML = '<div class="tick"><b id="tD">0</b><span>days</span></div>'
      + '<div class="tick"><b id="tH">00</b><span>hours</span></div>'
      + '<div class="tick"><b id="tM">00</b><span>min</span></div>'
      + '<div class="tick"><b id="tS">00</b><span>sec</span></div>';
    if (!document.getElementById('cvx-tick-css')) {
      var s = document.createElement('style');
      s.id = 'cvx-tick-css';
      s.textContent = '.clock-row{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}'
        + '.tick{min-width:64px;flex:1;text-align:center;background:#05070b;border:1px solid rgba(255,255,255,.12);border-radius:12px;padding:8px 6px}'
        + '.tick b{display:block;font-size:clamp(20px,4.4vw,28px);font-weight:800;color:#49EACB;font-variant-numeric:tabular-nums;line-height:1.1}'
        + '.tick span{display:block;margin-top:4px;font-size:10px;letter-spacing:.14em;text-transform:uppercase;color:#e8eef3;font-weight:800}';
      document.head.appendChild(s);
    }
  }
  function paintClock() {
    ensureTicks();
    var dateLabel = '';
    if (RESOLVE_ISO) {
      var when = new Date(RESOLVE_ISO);
      if (!isNaN(when.getTime())) {
        dateLabel = when.toUTCString().replace(' GMT', ' UTC');
      }
    }
    if ($('countDate')) {
      $('countDate').textContent = dateLabel
        ? ('Observation ' + dateLabel)
        : (DEADLINE ? ('Observation at DAA ' + fmtInt(DEADLINE)) : '');
    }
    var sec = null;
    if (RESOLVE_ISO) {
      var t = new Date(RESOLVE_ISO).getTime();
      if (!isNaN(t)) sec = (t - Date.now()) / 1000;
    }
    if (sec == null && DEADLINE && tipDaa) sec = (DEADLINE - tipDaa) / DAA_PER_SEC;
    if (sec == null) return;
    if (sec <= 0) {
      observationDue = true;
      setBuyEnabled(false);
      setText('tD', '0'); setText('tH', '00'); setText('tM', '00'); setText('tS', '00');
      setText('countDaa', 'Observation due. DAA ' + fmtInt(DEADLINE) + (tipDaa ? ' | tip ' + fmtInt(tipDaa) : '') + '. A timer is not a proven outcome.');
      if ($('deadline')) $('deadline').textContent = attested ? 'Attested' : 'Observation due';
      return;
    }
    observationDue = false;
    if (!attested) setBuyEnabled(true);
    setText('tD', String(Math.floor(sec / 86400)));
    setText('tH', pad((sec % 86400) / 3600));
    setText('tM', pad((sec % 3600) / 60));
    setText('tS', pad(sec % 60));
    var remainDaa = DEADLINE && tipDaa ? Math.max(0, DEADLINE - tipDaa) : Math.floor(sec * DAA_PER_SEC);
    setText('countDaa', 'Chain deadline DAA ' + fmtInt(DEADLINE || 0)
      + (tipDaa ? ' | ' + fmtInt(remainDaa) + ' DAA left | tip ' + fmtInt(tipDaa) : ''));
    if ($('deadline')) {
      $('deadline').textContent = (dateLabel || '') + (DEADLINE ? ' | DAA ' + fmtInt(DEADLINE) : '');
    }
  }
  function fetchTip() {
    fetch('https://api.kaspa.org/info/blockdag')
      .then(function (r) { return r.json(); })
      .then(function (d) {
        var n = Number(d.virtualDaaScore || d.virtual_daa_score || 0);
        if (n > 0) tipDaa = n;
        paintClock();
      })
      .catch(function () { paintClock(); });
  }
  function poll() {
    if (!RID) return;
    fetch(ATTESTOR + '/status?request_id=' + encodeURIComponent(RID))
      .then(function (r) { return r.json(); })
      .then(function (st) {
        if (st.tip_daa) tipDaa = Number(st.tip_daa) || tipDaa;
        paintClock();
        if (st.waiting_for_deadline) {
          attested = false;
          setText('status', 'Watching. Waiting for the DAA deadline. Creator cannot resolve early.');
          return;
        }
        if (st.resolved) {
          attested = true;
          setBuyEnabled(false);
          setText('status', 'Attested: ' + (st.outcome_label || ('outcome ' + st.outcome))
            + '. Winning preimage is public. Claim only works on the matching side with your key. A countdown hitting zero is not this.');
          if ($('deadline')) $('deadline').textContent = 'Attested';
          return;
        }
        attested = false;
        setText('status', st.paid
          ? 'Paid. Sources attest when the DAA deadline is reached.'
          : 'Attestor request is not paid yet.');
      })
      .catch(function () { setText('status', 'Attestor status unavailable.'); });
  }
  document.querySelectorAll('[data-amt]').forEach(function (b) {
    b.onclick = function () {
      var i = $('stake');
      if (i) i.value = b.getAttribute('data-amt');
    };
  });
  if ($('rowYes')) $('rowYes').onclick = function () {
    side = 0; $('rowYes').classList.add('on'); if ($('rowNo')) $('rowNo').classList.remove('on');
  };
  if ($('rowNo')) $('rowNo').onclick = function () {
    side = 1; $('rowNo').classList.add('on'); if ($('rowYes')) $('rowYes').classList.remove('on');
  };
  if ($('buy')) $('buy').onclick = function () {
    try { requireMainnet(); } catch (e) { setText('msg', e.message); return; }
    if (observationDue || attested) {
      setText('msg', 'Participation is closed. Observation is due or already attested.');
      return;
    }
    if (!window.Covex) { setText('msg', 'Open this event on Covex with a wallet.'); return; }
    var n = Number($('stake') && $('stake').value) || 1;
    setText('msg', 'Wallet will deploy YOUR ticket on mainnet. Creator key is not in the redeem.');
    Covex.deploy(n, redeemFor(side)).then(function (d) {
      lastTicket = d;
      try { localStorage.setItem(TICKET_KEY, JSON.stringify(d)); } catch (e) { /* private mode */ }
      setText('msg', 'Ticket on-chain. Only your key can claim it.\n' + d.hostTx + '\n' + d.hostP2sh);
    }).catch(function (e) { setText('msg', e.message || String(e)); });
  };
  if ($('claim')) $('claim').onclick = function () {
    try { requireMainnet(); } catch (e) { setText('msg', e.message); return; }
    if (!window.Covex || !lastTicket) {
      setText('msg', 'Buy a ticket first, or spend from Details with your redeem. Saved tickets are not payout evidence.');
      return;
    }
    setText('msg', 'Checking attestor reveal');
    fetch(ATTESTOR + '/attestation?request_id=' + encodeURIComponent(RID))
      .then(function (r) { return r.json(); })
      .then(function (att) {
        var secret = att.revealed_secret || att.secret
          || (att.attestation && att.attestation.revealed_secret);
        if (!secret) throw new Error(att.error || 'Attestor has not revealed yet. A timer is not a reveal.');
        var dest = (window.Covex.boot && Covex.boot.address) || '';
        return Covex.spend(dest, lastTicket.hostTx, lastTicket.redeemHex, {
          proofHex: secret, feeBps: 200, redeemKind: 'conditional_pool'
        });
      })
      .then(function (d) { setText('msg', 'Claim sent ' + (d.txid || '')); })
      .catch(function (e) { setText('msg', e.message || String(e)); });
  };
  paintClock();
  fetchTip();
  poll();
  setInterval(paintClock, 1000);
  setInterval(fetchTip, 5000);
  setInterval(poll, 15000);
})();
