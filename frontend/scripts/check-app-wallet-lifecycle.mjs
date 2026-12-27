// Run from frontend with a local wallet/web build. Both origins are intercepted.
// This mounts the actual React WalletProvider and hosted consent surface. The
// simulated keyring returns only a marker and cannot sign or submit anything.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { build } from 'vite';
import { chromium, firefox, webkit } from 'playwright';
import react from '@vitejs/plugin-react';

const site = 'http://localhost:5173';
const wallet = 'http://localhost:5000';
const route = site + '/chess/fixture?mode=review#board';
const walletRoot = new URL('../../wallet/web/dist/', import.meta.url);
const bundle = readFileSync(new URL('app.js', walletRoot), 'utf8');
const boot = bundle.indexOf('//#region ../wallet/web/app.js');
assert(boot > 0 && bundle.includes('reviewVersion: 1'), 'Build the hosted wallet first.');
const consent = bundle.slice(0, boot) + `
  document.getElementById('app').dataset.screen = 'wallet';
  window.actionCount = 0;
  window.surface = startConnectSurface({
    refresh() {},
    keyring: {
      getState: async () => ({ address:'fixture', network:'mainnet', locked:false, hasVault:true }),
      isConnected: async origin => origin === '${site}',
      accountsFor: async origin => origin === '${site}' ? ['fixture'] : [],
      signMessage: async () => { window.actionCount++; return 'reviewed'; },
    },
  });
`;

const fixture = `
  import React from 'react';
  import { createRoot } from 'react-dom/client';
  import { WalletProvider, useWallet, touchWalletSession } from './src/components/WalletContext.jsx';
  import { encodeKaspaAddress } from './src/lib/multiparty/kaspaAddress.js';
  import { createHostedWalletConnection } from './src/wallet/hosted/hostedProvider.js';
  import { pendingChain } from './src/wallet/core/pendingChain.js';
  import { markAccepted } from './src/lib/legalGate.js';
  markAccepted();
  window.actions = [];
  window.withdrawals = 0;
  window.embeddedRefusal = async () => {
    const { provider } = createHostedWalletConnection({
      walletOrigin:'${wallet}', walletUrl:'${wallet}/', useIframe:true,
    });
    try { await provider.signMessage('isolated consent marker'); }
    catch (error) { return /embedded frame/i.test(error.message); }
    return false;
  };
  window.events = new Map();
  if (location.pathname.startsWith('/chess')) {
    Object.defineProperty(navigator,'standalone',{ value:true });
    localStorage.setItem('covex_connected_wallet', 'CovexWeb');
    localStorage.setItem('covex_hosted_wallet_address', 'fixture');
    touchWalletSession();
  } else {
    window.testChain = pendingChain;
    window.synthetic = encodeKaspaAddress(new Uint8Array(32).fill(42));
    window.mixed = {
      version:1,
      inputs:[
        { transactionId:'b1'.repeat(32), index:0, computeBudget:10, sequence:'0',
          utxo:{amount:'1000000', scriptPublicKey:'0000aa20' + '99'.repeat(32) + '87'} },
        { transactionId:'b2'.repeat(32), index:1, computeBudget:10, sequence:'0',
          utxo:{amount:'1000000', scriptPublicKey:'000020' + '2a'.repeat(32) + 'ac'} },
      ],
      outputs:[{ value:'1990000', scriptPublicKey:'000020' + '2a'.repeat(32) + 'ac' }],
    };
    window.reserveParent = () => pendingChain.submit('b3'.repeat(32), {
      inputs:[{previousOutpoint:{transactionId:mixed.inputs[0].transactionId, index:0}}],
      outputs:[],
    }, async () => { throw Object.assign(new Error('isolated interruption'), {outcomeUnknown:true}); })
      .catch(error => error.outcomeUnknown);
    window.covex = {
      isCovex: true,
      on(event, listener) { events.set(event, listener); },
      removeListener(event) { events.delete(event); },
      getAccounts: async () => [synthetic],
      requestAccounts: async () => [synthetic],
      getBalance: async () => ({ available:0 }),
      getNetwork: async () => 'mainnet',
      signMessage: () => Object.assign(new Promise(resolve => actions.push(resolve)), {
        // The test can deliver a stale reply even after withdrawal.
        cancelCovexReview() { window.withdrawals++; },
      }),
      signPskt: request => { window.review = request.options; throw new Error('Review declined'); },
      disconnect: async () => ({ revoked:true }),
    };
  }
  window.receipts = [];
  function Probe() {
    const current = useWallet();
    window.session = current;
    return <button id="review" onClick={() => {
      if (!current.prepareWalletWindow()) {
        window.blocked = true;
        return;
      }
      window.intent = new AbortController();
      current.signClaimMessage('isolated consent marker', null, intent.signal).then(
        result => receipts.push(result),
        () => receipts.push('refused')
      );
    }}>Review</button>;
  }
  createRoot(document.querySelector('main')).render(<WalletProvider><Probe/></WalletProvider>);
`;

const entry = process.cwd() + '/isolated-wallet.jsx';
const { output } = await build({
  configFile:false, envFile:false, publicDir:false, logLevel:'error',
  define: {
    'import.meta.env.VITE_SITE_ORIGIN': JSON.stringify(site),
    'import.meta.env.VITE_WALLET_ORIGIN': JSON.stringify(wallet),
  },
  plugins:[react(), {
    name:'isolated-wallet',
    resolveId: id => id === entry ? id : null,
    load: id => id === entry ? fixture : null,
  }],
  build: {
    write:false, minify:false, modulePreload:false,
    rolldownOptions:{ input:entry, output:{ entryFileNames:'fixture.js' } },
  },
});
const files = new Map(output.filter(f => f.type === 'chunk').map(f => [f.fileName, f.code]));
const html = '<!doctype html><main></main><script type="module" src="/fixture.js"></script>';

async function handle(route) {
  const request = route.request();
  const url = new URL(request.url());
  const file = url.pathname.slice(1) || 'index.html';
  const js = body => route.fulfill({ contentType:'text/javascript', body });
  if (request.method() !== 'GET') return route.abort();
  if (url.origin === site) {
    if (files.has(file)) return js(files.get(file));
    if (file === 'chess/fixture' || file === 'injected') return route.fulfill({ contentType:'text/html', body:html });
    if (url.pathname.includes('/balance/')) return route.fulfill({ json:{ balance:0 } });
  }
  if (url.origin === wallet && file === 'app.js') return js(consent);
  if (url.origin === wallet && file === 'build-info.json' && route.request().method() === 'GET') {
    return route.fulfill({ path:new URL(file, walletRoot).pathname, headers:{'Cache-Control':'no-store'} });
  }
  if (url.origin === wallet && /^(?:index\.html|style\.css|manifest\.webmanifest|(?:fonts|icons)\/[\w.-]+)$/.test(file)) {
    return route.fulfill({ path:new URL(file, walletRoot).pathname });
  }
  return route.abort();
}

async function injected(context) {
  const page = await context.newPage();
  await page.goto(site + '/injected');
  await page.waitForFunction(() => !!window.session);
  const checks = await page.evaluate(async () => {
    const rejects = promise => promise.then(() => 'unexpected success', error => error.message);
    const beforeConnect = session;
    const sign = () => session.signClaimMessage('isolated consent marker');
    const original = window.covex;
    const results = [];
    const connected = await session.connect('Covex');
    if (!connected.success) throw new Error('Fixture connection failed.');
    // Same user action retained the closure from before React re-rendered.
    const first = beforeConnect.signClaimMessage('isolated consent marker');
    await new Promise(resolve => setTimeout(resolve, 0));
    results.push(await rejects(sign()), (await session.connect('Covex')).busy);
    window.dispatchEvent(new Event('pageshow'));
    document.dispatchEvent(new Event('visibilitychange'));
    actions.shift()('reviewed');
    results.push(await first);
    covex.getNetwork = async () => 'testnet-10';
    results.push(await rejects(sign()));
    covex.getNetwork = async () => 'mainnet';
    covex.getAccounts = async () => ['other'];
    results.push(await rejects(sign()));
    covex.getAccounts = async () => [synthetic];
    window.covex = { ...original };
    results.push(await rejects(sign()));
    window.covex = original;
    covex.getNetwork = () => new Promise(resolve => { window.replyNetwork = resolve; });
    const replaced = rejects(sign());
    window.covex = { ...original };
    replyNetwork('mainnet');
    results.push(await replaced);
    window.covex = original;
    const navigating = rejects(sign());
    history.replaceState(null, '', '/injected?view=other');
    replyNetwork('mainnet');
    results.push(await navigating, actions.length);
    covex.getNetwork = async () => 'mainnet';
    const changed = rejects(sign());
    await new Promise(resolve => setTimeout(resolve, 0));
    events.get('accountsChanged')(['other']);
    events.get('accountsChanged')([synthetic]);
    actions.shift()('stale');
    results.push(await changed);
    const network = rejects(sign());
    await new Promise(resolve => setTimeout(resolve, 0));
    events.get('networkChanged')('testnet-10');
    events.get('networkChanged')('mainnet');
    actions.shift()('stale');
    results.push(await network);
    const delayed = rejects(sign());
    await new Promise(resolve => setTimeout(resolve, 0));
    const clock = Date.now;
    Date.now = () => clock() + 200000;
    window.dispatchEvent(new Event('pageshow'));
    Date.now = clock;
    results.push(await delayed);
    const retry = sign();
    await new Promise(resolve => setTimeout(resolve, 0));
    actions.shift()('stale');
    actions.shift()('retry reviewed');
    results.push(await retry);
    const intent = new AbortController();
    const cancelled = rejects(session.signClaimMessage('isolated consent marker', null, intent.signal));
    await new Promise(resolve => setTimeout(resolve, 0));
    intent.abort(new Error('Withdrawn by user'));
    actions.shift()('stale');
    results.push(await cancelled, withdrawals);
    const tx = JSON.stringify({
      version:1,
      inputs:[{
        transactionId:'aa'.repeat(32), index:0, computeBudget:10, sequence:'0',
        utxo:{ amount:'1000000', scriptPublicKey:'0000aa20' + '99'.repeat(32) + '87' },
      }],
      outputs:[{ value:'990000', scriptPublicKey:'000020' + '2a'.repeat(32) + 'ac' }],
    });
    results.push(await rejects(session.signTransactionInputs(tx, [{ index:0, scheme:'unknown' }])));
    results.push(await rejects(session.signTransactionInputs(tx, [{ index:0, scheme:'ecdsa', sighashType:132, p2sh:true }])));
    results.push(review.signInputs, actions.length);
    for (const signatures of [[], [{ index:null }], [{ index:0, sighashType:2 }], [{ index:0, signatureHex:'invalid' }]]) {
      covex.signPskt = async () => ({ signatures });
      results.push(await rejects(session.signTransactionInputs(tx, [0])));
    }
    return results;
  });
  const expected = [
    /request is open/, true, 'reviewed', /Switch your wallet/, /account changed or locked/, /connection changed/, /connection changed/,
    /Page changed/, 0, /account changed/, /network changed/, /expired/, 'retry reviewed', /Withdrawn by user/, 4, /Invalid signature type/,
    /Review declined/, [{ index:0, scheme:'ecdsa', sighashType:132, p2sh:true }], 0,
    /incomplete/, /Unexpected/, /different signature type/, /invalid signature/,
  ];
  assert.equal(checks.length, expected.length);
  expected.forEach((value, i) => value instanceof RegExp ? assert.match(checks[i], value) : assert.deepEqual(checks[i], value));
  // The older read loses even with the same account. A rapid account or
  // network round trip must refresh once and invalidate the pre-switch read.
  for (const [mode, amount] of [['refresh',101], ['account',202], ['network',303]]) {
    await page.evaluate(async ({ mode, amount }) => {
      covex.getBalance = () => new Promise(resolve => { window.completeBalance = resolve; });
      const old = session.refreshBalance();
      if (!window.completeBalance) throw new Error('Balance read did not start');
      covex.getBalance = async () => ({ available:amount });
      if (mode === 'refresh') await session.refreshBalance();
      else if (mode === 'account') {
        events.get('accountsChanged')(['other']);
        events.get('accountsChanged')([synthetic]);
      } else {
        events.get('networkChanged')('testnet-10');
        events.get('networkChanged')('mainnet');
      }
      window.releaseBalance = async () => {
        completeBalance({ available:999 });
        delete window.completeBalance;
        await old;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return [session.balance, session.balanceLoading];
      };
    }, { mode, amount });
    await page.waitForFunction(value => session.balance === value && !session.balanceLoading, amount);
    assert.deepEqual(await page.evaluate(() => releaseBalance()), [amount, false], mode);
  }
  await page.evaluate(() => events.get('networkChanged')('testnet-10'));
  await page.waitForFunction(() => session.networkMismatch && session.balance === null);
  await page.evaluate(() => session.refreshBalance());
  assert.equal(await page.evaluate(() => session.balance), null);
  await page.evaluate(() => events.get('networkChanged')('mainnet'));
  await page.waitForFunction(() => !session.networkMismatch && session.balance === 303);

  // A second tab takes the covenant input while this tab waits on the
  // fee input. The first tab must stop before any reply, even for an
  // injected wallet that cannot dismiss its own outstanding prompt.
  const second = await context.newPage();
  await second.goto(site + '/injected');
  await second.waitForFunction(() => !!window.reserveParent);
  await page.evaluate(() => {
    window.prompts = 0;
    covex.signPskt = () => new Promise(resolve => {
      window.prompts++;
      window.releaseStale = resolve;
    });
    window.tryMixed = () => session.signTransactionInputs(JSON.stringify(mixed), [1])
      .then(() => false, error => error.outcomeUnknown && error.txid === 'b3'.repeat(32));
    tryMixed().then(blocked => { window.stopped = blocked; });
  });
  await page.waitForFunction(() => window.prompts === 1);
  assert.equal(await second.evaluate(() => reserveParent()), true);
  await page.waitForFunction(() => window.stopped === true);
  assert.equal(await page.evaluate(async () => {
    releaseStale({ signatures:[] });
    mixed.outputs[0].value = '1980000';
    return await tryMixed() && window.prompts === 1;
  }), true);
  await second.close();
  // Both direct and note payments from Covex Wallet require a usable receipt.
  assert.deepEqual(await page.evaluate(async () => {
    let count = 0;
    covex.sendKaspaWithNote = async () => { count++; return { status:'unknown' }; };
    const result = await session.sendPayment('isolated fixture only', '0.01', { note:'test' });
    return [result.success, result.outcomeUnknown, result.method, count];
  }), [false, true, 'extension', 1]);
  // After handing a payment to the wallet, disconnect cannot prove that
  // broadcast failed. Never fall through to a second submission.
  await page.evaluate(() => {
    window.payments = 0;
    window.paymentWithdrawals = 0;
    covex.sendKaspa = () => {
      window.payments++;
      return Object.assign(new Promise(resolve => { window.completePayment = resolve; }), {
        cancelCovexReview() { window.paymentWithdrawals++; },
      });
    };
    window.payment = session.sendPayment('isolated fixture only', '0.01');
  });
  await page.waitForFunction(() => window.payments === 1);
  assert.deepEqual(await page.evaluate(async () => {
    await session.disconnect();
    const result = await payment;
    completePayment('late fixture');
    return [result.success, result.outcomeUnknown, result.method, payments, paymentWithdrawals];
  }), [false, true, 'extension', 1, 1]);
  await page.close();
}

// Exercise a real browser origin and its Web Locks. Each click reselects
// a different coin for the same initial lock. The relay is an inert counter.
async function competingFunding(context) {
  const dispatched = [];
  await context.exposeFunction('recordFundingAttempt', id => dispatched.push(id));
  const pages = await Promise.all([context.newPage(), context.newPage()]);
  for (const page of pages) {
    await page.goto(site + '/injected');
    await page.waitForFunction(() => !!window.testChain);
  }
  const attempt = n => {
    const id = String(500 + n).padStart(64,'0');
    const tx = {
      version:1,
      inputs:[{previousOutpoint:{transactionId:String(n).padStart(64,'0'),index:0},
        signatureScript:'41' + 'ee'.repeat(64) + '01'}],
      outputs:[{amount:'200123457',scriptPublicKey:{version:0,scriptPublicKey:'aa20'+'8a'.repeat(32)+'87'},
        covenant:{authorizingInput:0,covenantId:id}}],
    };
    return window.testChain.submit(id,tx,async () => {
      await window.recordFundingAttempt(id);
      throw new Error('simulated loss of relay response');
    },window.synthetic).then(() => 'unexpected success', error =>
      error.outcomeUnknown ? error.txid : error.beforeDispatch && /Another tab/.test(error.message) ? 'busy' : 'unexpected error');
  };
  const results = await Promise.all([pages[0].evaluate(attempt,1), pages[0].evaluate(attempt,2), pages[1].evaluate(attempt,3)]);
  assert.equal(dispatched.length,1);
  assert(results.every(value => value === dispatched[0] || value === 'busy'));
  const [first, second] = pages;
  await first.close();
  await second.addInitScript(() => {
    const now = Date.now;
    Date.now = () => now() + 86400000;
  });
  await second.reload();
  await second.waitForFunction(() => !!window.testChain);
  assert.equal(await second.evaluate(attempt,4), dispatched[0]);
  assert.equal(dispatched.length,1);
  await second.close();
}

async function hosted(context) {
  const page = await context.newPage();
  await page.goto(route);
  const ready = () => page.waitForFunction(() => window.session?.activeWalletId === 'CovexWeb' && session.address === 'fixture');
  const start = () => page.locator('#review').click();
  const open = async () => {
    const [popup] = await Promise.all([page.waitForEvent('popup'), start()]);
    await popup.getByRole('button',{name:'Approve', exact:true}).waitFor();
    assert.equal(popup.url(), wallet + '/');
    assert.equal(page.url(), route);
    assert.equal(await popup.evaluate(() => actionCount), 0);
    return popup;
  };
  const received = async expected => {
    await page.waitForFunction(n => receipts.length === n, expected.length);
    assert.deepEqual(await page.evaluate(() => receipts), expected);
  };
  await ready();
  assert.equal(await page.evaluate(() => embeddedRefusal()), true);
  assert.equal(context.pages().length, 1);
  await page.evaluate(() => { window.realOpen = window.open; window.open = () => null; });
  await start();
  assert.equal(await page.evaluate(() => window.blocked && !window.intent), true);
  assert.equal(context.pages().length, 1);
  await page.evaluate(() => { window.open = window.realOpen; });
  let popup = await open();
  assert(await page.evaluate(() => !JSON.stringify([localStorage,sessionStorage]).includes('isolated consent marker')));
  await page.reload();
  await ready();
  await start();
  await page.waitForSelector('#covex-wallet-approval-overlay');
  assert.equal(context.pages().length, 2);
  assert.equal(await popup.evaluate(() => surface.pendingList().length), 1);
  await popup.getByRole('button',{name:'Approve', exact:true}).click();
  await received(['reviewed']);
  assert.equal(page.url(), route);
  popup = await open();
  await popup.getByRole('button',{name:'Decline', exact:true}).click();
  await received(['reviewed','refused']);
  if (!popup.isClosed()) await popup.close();
  popup = await open();
  await page.evaluate(() => intent.abort());
  await received(['reviewed','refused','refused']);
  if (!popup.isClosed()) {
    await popup.waitForFunction(() => surface.pendingList().length === 0);
    assert.equal(await popup.evaluate(() => actionCount), 0);
  }
  await page.close();
}

const engines = { chromium, firefox, webkit };
for (const name of process.argv.length > 2 ? process.argv.slice(2) : ['chromium']) {
  const browser = await engines[name].launch({ executablePath:name === 'webkit' ? process.env.WEBKIT_EXECUTABLE_PATH : undefined });
  try {
    const context = await browser.newContext({ serviceWorkers:'block', viewport:{width:390,height:844}, hasTouch:true });
    context.setDefaultTimeout(8000);
    const errors = [];
    context.on('page', p => p.on('pageerror', e => errors.push(e.name)));
    await context.routeWebSocket('**/*', ws => ws.close());
    await context.route('**/*', handle);
    await injected(context);
    await competingFunding(context);
    console.log(name, 'two tabs, double activation, reselected funding coins and 24-hour reload held one uncertain attempt');
    await hosted(context);
    assert.deepEqual(errors, []);
    console.log(name, 'passed injected withdrawal, switch, expiry, retry, stale balance, mixed reservation, missing receipt, disconnect during payment, frame refusal and hosted reload, approval, rejection and cancellation');
  } finally { await browser.close(); }
}
