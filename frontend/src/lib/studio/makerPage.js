// The public page for one lock. It runs inside the covenant iframe and asks the
// parent to deploy or spend. The parent is what signs. This file never holds a key.

const ROLES = {
  switch: {
    kicker: "Dead man's switch",
    title: "I'm still here",
    sentence: 'Your wallet can restart the window. If it stays quiet, the heir can take the locked KAS after the deadline.',
    accent: '#3ddc97',
    glow: 'rgba(61,220,151,0.28)',
    ownLabel: 'Restart this switch',
    makeLabel: 'Arm your own switch',
    party: 'Heir address',
  },
  vault: {
    kicker: 'Time vault',
    title: 'Locked until the window ends',
    sentence: 'Nothing moves before the deadline, including your own wallet. After that, only the wallet that locked it can open it.',
    accent: '#e8af34',
    glow: 'rgba(232,175,52,0.30)',
    ownLabel: 'Open this vault',
    makeLabel: 'Send to your own vault',
    party: '',
  },
  sealed: {
    kicker: 'Sealed payment',
    title: 'Opened with a secret',
    sentence: 'Give the secret to the receiver. Their connected wallet claims it. If they never do, your wallet can take the payment back after the window.',
    accent: '#c084fc',
    glow: 'rgba(192,132,252,0.30)',
    ownLabel: 'Take this payment back',
    makeLabel: 'Seal a payment',
    party: 'Receiver address',
  },
};

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[char]));
}

/**
 * A finished public page. `bundleJs` is the IIFE that defines globalThis.COVEX_MAKERS.
 * txId, lockDaa and ownerXonly describe the covenant this page belongs to.
 */
export function renderMakerPage({
  role,
  txId,
  lockDaa,
  ownerXonly,
  bundleJs,
  partyValue = '',
  publishedTip,
  publishedAt,
} = {}) {
  const look = ROLES[role];
  if (!look) throw new Error('A maker page is a switch, a vault, or a sealed payment.');
  if (!/^[0-9a-f]{64}$/i.test(String(txId || ''))) throw new Error('A maker page needs the covenant transaction id.');
  const lock = Number(lockDaa);
  if (!Number.isSafeInteger(lock) || lock <= 0) throw new Error('A maker page needs the lock DAA.');
  const owner = String(ownerXonly || '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(owner)) throw new Error('A maker page needs the owner key.');
  const tipAtPublish = Number(publishedTip);
  const atPublish = Number(publishedAt);
  if (!Number.isSafeInteger(tipAtPublish) || tipAtPublish < 474165565) throw new Error('A maker page needs the DAA score from when it was published.');
  if (!Number.isSafeInteger(atPublish) || atPublish < 1_700_000_000_000) throw new Error('A maker page needs the time it was published.');
  const partyField = look.party
    ? `<label>${esc(look.party)}<input id="party" placeholder="kaspa:q..." spellcheck="false" value="${esc(partyValue)}"></label>`
    : '';
  const story = role === 'switch'
    ? ['You name an heir and a window.', 'Any wallet can arm its own switch.', 'Press before the window ends and the KAS stays. Stay quiet and the heir can take it.']
    : role === 'vault'
      ? ['You choose how long the door stays shut.', 'Any wallet can lock its own vault.', 'Nothing moves before the deadline, including the wallet that locked it.']
      : ['You seal a payment with a secret.', 'Any wallet can seal its own payment.', 'The receiver opens it with that secret. If they never do, you can take it back after the window.'];
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(look.kicker)}</title>
<style>
  :root { color-scheme: dark; --accent: ${look.accent}; --glow: ${look.glow}; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; color: #f4f1ea; font-family: Inter, ui-sans-serif, system-ui, sans-serif;
    background:
      radial-gradient(900px 480px at 80% -10%, var(--glow), transparent 60%),
      radial-gradient(700px 420px at -10% 20%, rgba(255,255,255,.05), transparent 55%),
      #07080c; }
  .nav { display: flex; justify-content: space-between; align-items: center; max-width: 1080px; margin: 0 auto; padding: 22px 22px 0; }
  .brand { letter-spacing: .22em; text-transform: uppercase; font-size: 12px; font-weight: 700; color: var(--accent); }
  .live { font-size: 12px; color: #f3f6f4; }
  main { max-width: 1080px; margin: 0 auto; padding: 28px 22px 88px; }
  .hero { display: grid; grid-template-columns: 1.15fr .85fr; gap: 28px; align-items: start; }
  h1 { margin: 10px 0 16px; font-size: clamp(46px, 7vw, 84px); line-height: .96; letter-spacing: -.045em; }
  .lead { margin: 0 0 22px; max-width: 38rem; font-size: 19px; line-height: 1.45; color: #f4f6f4; }
  .steps { display: grid; gap: 10px; margin: 0; padding: 0; list-style: none; }
  .steps li { display: grid; grid-template-columns: 28px 1fr; gap: 10px; color: #f7f6f3; font-size: 15px; line-height: 1.4; }
  .n { color: var(--accent); font-weight: 700; }
  #make, #renew { background: rgba(10,10,14,.72); border: 1px solid rgba(255,255,255,.12); border-radius: 28px; padding: 22px; box-shadow: 0 30px 80px rgba(0,0,0,.35); }
  #renew { margin-top: 18px; }
  #renew h2, .panel h2 { margin: 8px 0 12px; font-size: clamp(32px, 5vw, 48px); line-height: 1.02; letter-spacing: -.03em; }
  label { display: block; margin: 0 0 14px; font-size: 12px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; color: #f3f6f4; }
  input { display: block; width: 100%; margin-top: 8px; border: 1px solid rgba(255,255,255,.14); background: rgba(0,0,0,.45);
    color: white; border-radius: 14px; padding: 14px 16px; font: inherit; font-size: 16px; letter-spacing: 0; text-transform: none; font-weight: 500; }
  .row { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
  button { appearance: none; border: 0; cursor: pointer; display: inline-flex; align-items: center; justify-content: center;
    min-height: 52px; padding: 0 18px; border-radius: 980px; font: inherit; font-weight: 750; font-weight: 700; }
  .primary { background: var(--accent); color: #14120c; width: 100%; margin-top: 4px; font-size: 16px; }
  .ghost { background: transparent; color: #f4f1ea; border: 1px solid rgba(255,255,255,.18); width: 100%; margin-top: 10px; }
  .note { margin: 14px 0 0; font-size: 15px; line-height: 1.45; color: #f7f6f3; }
  .warn { color: #f6d98a; }
  .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; margin-top: 28px; }
  .card { border-radius: 22px; padding: 18px; background: rgba(255,255,255,.035); border: 1px solid rgba(255,255,255,.08); }
  .card b { display: block; margin-bottom: 6px; font-size: 15px; }
  .card span { color: #f3f6f4; font-size: 14px; line-height: 1.4; }
  .clock { margin-top: 18px; font-variant-numeric: tabular-nums; color: var(--accent); }
  @media (max-width: 800px) {
    .hero, .grid { grid-template-columns: 1fr; }
    h1 { font-size: 46px; }
  }
</style>
</head>
<body>
<div class="nav"><div class="brand">${esc(look.kicker)}</div><div class="live" id="clock-live">Window counted in Kaspa time</div></div>
<main>
  <section class="hero">
    <div>
      <h1>${esc(look.title)}</h1>
      <p class="lead">${esc(look.sentence)}</p>
      <ol class="steps">
        <li><span class="n">01</span><span>${esc(story[0])}</span></li>
        <li><span class="n">02</span><span>${esc(story[1])}</span></li>
        <li><span class="n">03</span><span>${esc(story[2])}</span></li>
      </ol>
    </div>
    <div id="make">
      ${partyField}
      <div class="row">
        <label>Window (days)<input id="days" type="number" min="1" max="365" value="7"></label>
        <label>Amount (KAS)<input id="stake" type="number" min="1" step="0.01" value="1"></label>
      </div>
      <button class="primary" id="create" type="button">${esc(look.makeLabel)}</button>
      <button class="ghost" id="own" type="button">${esc(look.ownLabel)}</button>
      <p class="note" id="status">Any connected wallet can create its own lock. Use the button on the covex.studio bar for Covex Wallet. Moving the lock already on this page needs the wallet that funded it.</p>
    </div>
  </section>
  <section class="grid">
    <article class="card"><b>Your wallet</b><span>The lock is created by the wallet you connect. There is no shared locked amount and no limit on how many people arm one.</span></article>
    <article class="card"><b>Your terms</b><span>Heir or receiver, window, and amount are yours. One day on Kaspa is 864000 DAA.</span></article>
    <article class="card"><b>The chain</b><span>The script, not this page, decides who can move the coins. A different wallet cannot take someone else's lock.</span></article>
  </section>
  ${role === 'switch' ? `<section id="renew" hidden>
    <p class="brand">Your switch</p>
    <h2>Press this so it is not sent</h2>
    <p class="lead" id="renew-lead">If this button stays quiet until the window ends, the locked KAS is sent to the heir.</p>
    <button class="primary" id="renew-btn" type="button">I'm still here</button>
    <p class="note" id="renew-status"></p>
  </section>` : ''}
</main>
<script>${bundleJs}</script>
<script>
(function () {
  var ROLE = ${JSON.stringify(role)};
  var TX = ${JSON.stringify(String(txId).toLowerCase())};
  var LOCK = ${lock};
  var OWNER = ${JSON.stringify(owner)};
  var TIP0 = ${tipAtPublish};
  var AT0 = ${atPublish};
  var boot = { address: '' };
  var pendingSecret = '';
  var mine = null;
  var pendingNextHex = '';
  var makers = globalThis.COVEX_MAKERS || {};
  var status = document.getElementById('status');
  function say(text, warn) {
    status.textContent = text;
    status.className = warn ? 'note warn' : 'note';
  }
  function keyOf(address) {
    if (!makers.addressToXonly) throw new Error('This page cannot read a Kaspa address.');
    return makers.addressToXonly(address, 'mainnet');
  }
  function fit() {
    parent.postMessage({ type: 'COVENANT_UI_HEIGHT', height: Math.max(720, document.documentElement.scrollHeight) }, '*');
  }
  function tip() {
    // This frame cannot call Kaspa. Mainnet moves about 10 DAA a second, which is
    // the same rate a day of 864000 uses, so the window is counted from publish time.
    var elapsed = Math.max(0, Date.now() - AT0);
    var estimate = TIP0 + Math.floor(elapsed / 1000) * 10;
    if (!isFinite(estimate) || estimate < TIP0) throw new Error('The window clock is not usable.');
    return estimate;
  }
  window.addEventListener('message', function (event) {
    var data = event.data || {};
    if (data.type === 'COVENANT_BOOT') {
      boot.address = data.address || '';
      if (ROLE === 'switch' && data.armed && data.armed.txId && data.armed.redeemHex) {
        mine = data.armed;
        showRenew('Press the button before the window ends, or the KAS is sent to the heir.');
      }
    }
    if (data.type === 'COVEX_COLLECT' && event.source === window.parent) {
      var collectId = data.action === 'own' ? 'own' : data.action === 'renew' ? 'renew-btn' : 'create';
      var collected = document.getElementById(collectId);
      if (collected) collected.click();
    }
    if (data.type === 'COVENANT_DEPLOYED') {
      if (!data.ok) { say(data.error || 'The lock was not created.', true); return; }
      var secret = pendingSecret;
      pendingSecret = '';
      if (ROLE === 'switch' && data.hostTx && data.redeemHex) {
        mine = { txId: String(data.hostTx).toLowerCase(), redeemHex: String(data.redeemHex).toLowerCase(), p2sh: data.hostP2sh || '', heir: (document.getElementById('party') || {}).value || '', days: Number(document.getElementById('days').value) || 7, owner: keyOf(boot.address) };
        showRenew('Your switch is armed. Press the button before the window ends, or the KAS is sent to the heir.');
        return;
      }
      say(secret
        ? ('Locked at ' + data.hostP2sh + '. Give this secret to the receiver, then leave this page. ' + secret)
        : ('Locked. Open /covenant/' + data.hostTx + '.'), !!secret);
    }
    if (data.type === 'COVENANT_SPENT') {
      if (data.ok && mine && data.txid && pendingNextHex) {
        mine.txId = String(data.txid).toLowerCase();
        mine.redeemHex = pendingNextHex;
        pendingNextHex = '';
        showRenew('Renewed. The window starts again. Press the button again before it ends, or the KAS is sent.');
        return;
      }
      say(data.ok ? 'The wallet broadcast the spend.' : (data.error || 'The spend was not broadcast.'), !data.ok);
    }
  });
  function showRenew(text) {
    var panel = document.getElementById('renew');
    var make = document.getElementById('make');
    if (make) make.hidden = true;
    if (panel) panel.hidden = false;
    var lead = document.getElementById('renew-lead');
    if (lead && mine) lead.textContent = 'Heir ' + (mine.heir || 'not set') + '. Window ' + mine.days + ' days. ' + text;
    var note = document.getElementById('renew-status');
    if (note) note.textContent = mine && mine.p2sh ? ('Locked at ' + mine.p2sh) : '';
    fit();
  }
  var renewBtn = document.getElementById('renew-btn');
  if (renewBtn) renewBtn.addEventListener('click', function () {
    try {
      if (!mine) throw new Error('Arm your own switch first.');
      if (!boot.address || keyOf(boot.address) !== mine.owner) throw new Error('Connect the wallet that armed this switch.');
      var now = tip();
      var built = makers.buildMakerRedeem({
        maker: 'switch', ownerXonly: keyOf(boot.address), counterparty: mine.heir,
        days: mine.days, tipDaa: now, network: 'mainnet'
      });
      var nextHex = makers.deadmanRedeemHex(keyOf(boot.address), built.counterparty, built.lockDaa);
      pendingNextHex = String(nextHex).toLowerCase();
      parent.postMessage({
        type: 'COVENANT_SPEND',
        destination: makers.nextSwitchAddress(keyOf(boot.address), built.counterparty, built.lockDaa),
        branch: 'owner',
        deployTxId: mine.txId,
        redeemHex: mine.redeemHex,
        nextRedeemHex: pendingNextHex,
        nextKind: 'deadman:' + built.lockDaa,
      }, '*');
      var note = document.getElementById('renew-status');
      if (note) note.textContent = 'Your wallet is reviewing the renewal. The KAS stays locked. It is not sent.';
    } catch (error) {
      var failed = document.getElementById('renew-status');
      if (failed) failed.textContent = error.message || String(error);
    }
  });
  document.getElementById('create').addEventListener('click', async function () {
    try {
      if (!boot.address) throw new Error('Connect Covex Wallet on this page first.');
      var party = (document.getElementById('party') || {}).value || '';
      var days = Number(document.getElementById('days').value);
      var stake = Number(document.getElementById('stake').value);
      var preimage = ROLE === 'sealed' ? makers.randomPreimageHex() : '';
      var built = makers.buildMakerRedeem({
        maker: ROLE, ownerXonly: keyOf(boot.address), counterparty: party,
        days: days, tipDaa: await tip(), preimageHex: preimage, network: 'mainnet'
      });
      pendingSecret = preimage;
      parent.postMessage({ type: 'COVENANT_DEPLOY', reqId: String(Math.random()).slice(2), stakeKas: stake, redeem: built.redeem, heir: party, days: days }, '*');
      say('Your wallet is reviewing the lock.');
    } catch (error) { say(error.message || String(error), true); }
  });
  document.getElementById('own').addEventListener('click', async function () {
    try {
      if (!boot.address) throw new Error('Connect Covex Wallet on this page first. Every wallet can create its own lock.');
      if (keyOf(boot.address) !== OWNER) throw new Error('This lock belongs to a different wallet. Use the button above to create one with the wallet you have connected.');
      var now = await tip();
      var destination = boot.address;
      var branch;
      if (ROLE === 'switch') {
        var built = makers.buildMakerRedeem({
          maker: 'switch', ownerXonly: OWNER, counterparty: (document.getElementById('party') || {}).value || '',
          days: Number(document.getElementById('days').value), tipDaa: now, network: 'mainnet'
        });
        destination = makers.nextSwitchAddress(OWNER, built.counterparty, built.lockDaa);
        branch = 'owner';
      } else if (ROLE === 'sealed') {
        if (now < LOCK) throw new Error('You can take it back at DAA ' + LOCK + '. The chain is at ' + now + '.');
        branch = 'refund';
      } else if (now < LOCK) {
        throw new Error('This vault opens at DAA ' + LOCK + '. The chain is at ' + now + '.');
      }
      parent.postMessage({ type: 'COVENANT_SPEND', destination: destination, branch: branch, deployTxId: TX }, '*');
      say('Your wallet is reviewing the spend.');
    } catch (error) { say(error.message || String(error), true); }
  });
  if (ROLE === 'sealed') {
    var secretLabel = document.createElement('label');
    secretLabel.appendChild(document.createTextNode('Secret'));
    var secretInput = document.createElement('input');
    secretInput.id = 'secret';
    secretInput.spellcheck = false;
    secretInput.autocomplete = 'off';
    secretInput.placeholder = 'hex secret from the sender';
    secretLabel.appendChild(secretInput);
    var claim = document.createElement('button');
    claim.className = 'ghost';
    claim.type = 'button';
    claim.textContent = 'Claim with the secret';
    claim.addEventListener('click', function () {
      try {
        if (!boot.address) throw new Error('Connect the receiver wallet on this page first.');
        var party = (document.getElementById('party') || {}).value || '';
        if (keyOf(boot.address) !== keyOf(party)) throw new Error('Connect the receiver wallet named above. This claim belongs to that wallet.');
        var raw = String(secretInput.value || '').trim().toLowerCase().replace(/^0x/, '');
        if (!/^[0-9a-f]+$/.test(raw) || raw.length < 2 || raw.length % 2 !== 0 || raw.length > 128) {
          throw new Error('The secret must be 1 to 64 bytes of hex.');
        }
        parent.postMessage({ type: 'COVENANT_SPEND', destination: boot.address, branch: 'claim', preimageHex: raw, deployTxId: TX }, '*');
        say('Your wallet is reviewing the claim.');
      } catch (error) { say(error.message || String(error), true); }
    });
    var form = document.getElementById('make');
    form.appendChild(secretLabel);
    form.appendChild(claim);
  }
  var clock = document.createElement('p');
  clock.className = 'note';
  clock.textContent = 'This lock uses DAA ' + LOCK + '.';
  document.getElementById('make').appendChild(clock);
  function paintClock() {
    var el = document.getElementById('clock-live');
    if (!el) return;
    try {
      var left = LOCK - tip();
      el.textContent = left > 0
        ? ('About ' + Math.max(1, Math.ceil(left / 864000)) + ' days until this page\\'s lock, DAA ' + LOCK)
        : ('This page\\'s window has passed. DAA ' + LOCK);
    } catch (error) { el.textContent = 'Kaspa time unavailable'; }
  }
  paintClock();
  setInterval(paintClock, 1000);
  fit();
})();
</script>
</body>
</html>`;
}
