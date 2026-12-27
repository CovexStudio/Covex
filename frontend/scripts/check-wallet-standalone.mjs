// Run after npm run build:webwallet. The Playwright context serves bundled files
// from memory. Synthetic public addresses, unsigned plans and click counters only.
import assert from 'node:assert/strict';
import { readFileSync, mkdirSync } from 'node:fs';
import { chromium, firefox, webkit } from 'playwright';
import { encodeKaspaAddress } from '../src/lib/multiparty/kaspaAddress.js';
import { sendFeeSompi } from '../src/wallet/core/feeMass.js';

const root = new URL('../../wallet/web/dist/', import.meta.url);
const bundle = readFileSync(new URL('app.js', root), 'utf8');
const wallet = 'http://localhost:5000';
const captures = process.env.COVEX_REVIEW_DIR;
if (captures) mkdirSync(captures, { recursive:true, mode:0o700 });
const point = '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
const account = encodeKaspaAddress(Buffer.from(point, 'hex'));
const payee = encodeKaspaAddress(Buffer.alloc(32, 35));
const txid = 'ab'.repeat(32);
const balance = 1245678901;
const buildInfo = JSON.parse(readFileSync(new URL('build-info.json', root), 'utf8'));
const init = { account, payee, point, txid, balance, buildInfo };

// Installed before the app loads. No session keyring or broadcast code is run.
function fixtures({ account, payee, point, txid, balance, buildInfo }) {
  const x = window.scenario = {
    state:{ address:account, network:'mainnet', hasVault:true, locked:false, settings:{autoLockMinutes:10} },
    actions:0, summaries:0, attempts:0, lookups:0,
  };
  const timer = window.setTimeout.bind(window);
  window.setTimeout = (fn, delay, ...args) =>
    timer(fn, x.fastTimeout && delay === 45000 ? 150 : delay, ...args);
  Object.defineProperty(navigator, 'share', {value:undefined});
  Object.defineProperty(navigator, 'clipboard', {value:{
    writeText:async text => { x.copied = text; }, readText:async () => x.paste || '',
  }});
  x.kr = {
    getState:async () => structuredClone(x.state),
    spendAddresses:async () => [x.state.address, x.state.kip22Address].filter(Boolean),
    buildSend(params) {
      x.summaries++;
      const built = x.plan({ ...params, changeAddress:x.state.address, senderXonlyHex:point });
      return { preview:{
        feeQuote:built.feeQuote, from:x.state.address, to:params.toAddress, network:'mainnet', inputs:params.utxos,
        feeSompi:String(built.feeSompi), feePolicy:built.feePolicy,
        amountSompi:params.amountSompi, totalInSompi:String(built.totalInSompi),
        totalFeeSompi:String(built.feeSompi + built.foldedDustSompi), foldedDustSompi:String(built.foldedDustSompi),
        totalDebitSompi:String(built.totalInSompi - built.changeSompi), changeSompi:String(built.changeSompi),
        binding:(x.drift ? 'cd' : 'ab').repeat(32),
      }};
    },
    withCurrentWallet:async task => task(),
    confirmSend:() => { x.actions++; return 'marker'; },
  };
  x.dapp = {
    refreshRequests:()=>{}, assertTopLevelApproval:()=>{},
    setReceiptAccount(state) { x.receipts = state.locked ? null : state.address; },
    transactionJournal:{
      assertReady:()=>{},
      async submit({ sign }) {
        x.attempts++;
        if (x.holdConsent) await new Promise(resolve => { x.grant = resolve; });
        if (await sign() !== 'marker') throw new Error('Bad fixture decision');
        if (x.noReply) await new Promise(resolve => { x.reply = resolve; });
        if (x.unknown) throw Object.assign(new Error('Payment outcome unknown. Check the explorer.'), { outcomeUnknown:true, txid });
        return txid;
      },
    },
  };
  window.fetch = async (raw, { signal } = {}) => {
    const url = new URL(String(raw), window.location.href);
    const path = url.pathname;
    const stall = async () => new Promise((resolve, reject) => {
      x.resume = resolve;
      signal?.addEventListener('abort', () => reject(new DOMException('Stopped', 'AbortError')), {once:true});
    });
    if (url.origin === window.location.origin && path === '/build-info.json') {
      if (!url.searchParams.get('check')) throw new Error('Missing freshness challenge');
      x.identityReads = (x.identityReads || 0) + 1;
      if (x.noBuild) return new Response(null, {status:404});
      return Response.json(x.staleBuild ? { ...buildInfo, protocol_version:buildInfo.protocol_version + 1 } : buildInfo);
    }
    if (path.endsWith('/info/price')) return Response.json({price:0.038});
    if (path.endsWith('/balance')) return Response.json({balance});
    if (path.endsWith('/full-transactions')) {
      if (x.badHistory) return Response.json({error:'offline'}, {status:503});
      return Response.json([{transaction_id:'cd'.repeat(32), is_accepted:true, block_time:Date.now(),
        inputs:[{previous_outpoint_address:account,previous_outpoint_amount:'200000001'}],
        outputs:[{script_public_key_address:payee,amount:'199999999'}]}]);
    }
    if (path.endsWith('/utxos')) {
      if (x.hold) await stall();
      x.coinReads = (x.coinReads || 0) + 1;
      if (x.spent) return Response.json([]);
      const entry = {amount:String(balance),scriptPublicKey:'20'+point+'ac'};
      if (x.badLock) entry.scriptPublicKey = '20'+'00'.repeat(32)+'ac';
      return Response.json([{outpoint:{transactionId:'cc'.repeat(32),index:1},utxoEntry:entry}]);
    }
    if (path.endsWith('/transactions/'+txid)) {
      x.lookups++;
      return Response.json({transaction_id:x.wrong ? '10'.repeat(32) : txid, is_accepted:true, accepting_block_blue_score:'101'});
    }
    if (path.endsWith('/info/virtual-chain-blue-score')) return Response.json({blueScore:'111'});
    x.unexpected = path.slice(-30);
    throw new Error('No external activity in wallet fixture');
  };
}

const patched = bundle
  .replace('const kr = createSessionKeyring(storage, { persistUnlock: true });',
    'window.scenario.plan = planSendTransaction; const kr = window.scenario.kr;')
  .replace(/dapp = startConnectSurface\(\{[^}]*\}\);/, 'dapp = window.scenario.dapp;')
  .concat('\nwindow.scenario.refresh = refresh;');
assert(patched.includes('const kr = window.scenario.kr;') && patched.includes('dapp = window.scenario.dapp;'), 'Rebuild web wallet first');
const engines = { chromium, firefox, webkit };
for (const name of process.argv.length > 2 ? process.argv.slice(2) : ['chromium']) {
  const browser = await engines[name].launch({ executablePath:name === 'webkit' ? process.env.WEBKIT_EXECUTABLE_PATH : undefined });
  try {
    const context = await browser.newContext({serviceWorkers:'block', hasTouch:true, reducedMotion:'reduce'});
    context.setDefaultTimeout(4500);
    const issues = [];
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      const file = url.pathname.slice(1) || 'index.html';
      if (url.origin === wallet && route.request().method() === 'GET') {
        if (file === 'app.js') return route.fulfill({ contentType:'text/javascript', body:patched });
        if (/^(?:index\.html|style\.css|manifest\.webmanifest|(?:fonts|icons)\/[\w.-]+)$/.test(file))
          return route.fulfill({path:new URL(file, root).pathname});
      }
      issues.push('Unexpected request');
      return route.abort();
    });
    const page = await context.newPage();
    page.on('pageerror', err => issues.push(err.name));
    await page.addInitScript(fixtures, init);
    const byId = id => page.locator('#'+id);
    const click = id => byId(id).click();
    const tab = id => click('wallet-tab-'+id);
    const input = (id,text) => byId(id).fill(text);
    const sender = () => byId('send-form').getByRole('button',{name:'Review payment'});
    const sign = byId('send-preview').getByRole('button',{name:'Sign and send'});
    const cancel = byId('send-preview').getByRole('button',{name:'Cancel'});
    const update = patch => page.evaluate(p=>Object.assign(window.scenario,p) && true,patch);
    const prop = key => page.evaluate(k=>window.scenario[k],key);
    const open = async () => {
      await page.goto(wallet);
      await page.locator('#balance[data-state="ready"]').waitFor();
      await page.locator('#history-list .history-row').first().waitFor();
      assert.equal(await prop('receipts'),account);
    };
    const prepare = async () => {
      await tab('send');
      await input('send-to', payee);
      await input('send-amount', '0.50000001');
    };
    const review = async () => { await prepare(); await sender().click(); await sign.waitFor(); };
    const capture = async (w,label) => {
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth+1),true,name+' '+label+' '+w);
      if (captures && name==='chromium' && [320,390,1440,740].includes(w))
        await page.screenshot({path:captures+'/wallet-'+label+'-'+w+'.png',animations:'disabled'});
    };
    const widths = [[320,568],[360,740],[375,667],[390,844],[393,852],[412,915],[430,932],
      [740,360],[768,1024],[1024,768],[1280,720],[1440,960],[1920,1080]];
    await open();
    for (const [width,height] of widths) {
      await page.setViewportSize({width,height});
      await tab('portfolio');
      assert.match(await byId('balance').innerText(),/12\.45678901/);
      await capture(width,'portfolio');
      await page.locator('#history-list .history-row').first().click();
      await capture(width,'activity');
      await page.locator('dialog[open]').getByRole('button',{name:'Close',exact:true}).click();
      await tab('receive');
      await input('receive-amount','1.00000001');
      await capture(width,'receive');
      await prepare();
      await capture(width,'send');
      await sender().click();
      await sign.waitFor();
      await capture(width,'review');
      if (height <= 440) {
        await sign.evaluate(button=>button.scrollIntoView({block:'center',behavior:'instant'}));
        await capture(width,'review-scrolled');
      }
      for (const button of [cancel,sign]) {
        assert(await button.evaluate(el => {
          const r = el.getBoundingClientRect();
          return r.height >= 44 && r.bottom <= innerHeight && el.contains(document.elementFromPoint(r.x+r.width/2,r.bottom-3));
        }), name+' decision covered at '+width);
      }
      assert.equal(await prop('actions'),0);
      const detail = byId('send-preview').locator('details');
      await detail.evaluate(el=>{el.open=true});
      const fee = detail.getByText(/203600 sompi.*25%/);
      await fee.scrollIntoViewIfNeeded();
      assert.match(await fee.innerText(),/v0.*100 sompi/);
      await capture(width,'fee');
      await cancel.click();
      if (width===320) {
        // One sompi below the change threshold at the two-output fee.
        await input('send-amount','12.42424402');
        await sender().click();
        await sign.waitFor();
        await detail.locator('summary').click();
        const explanation = detail.getByText(/162400 sompi.*203000 sompi.*254500 sompi/);
        await explanation.scrollIntoViewIfNeeded();
        assert.match(await explanation.innerText(),/avoid tiny change/);
        assert.match(await detail.innerText(),/2999999 sompi/);
        assert.match(await byId('send-preview').innerText(),/0\.03254499 KAS/);
        assert.equal(await prop('attempts'),0);
        assert.equal(await prop('actions'),0);
        await capture(width,'fee-boundary');
        await cancel.click();
      }
      assert.equal(await prop('unexpected'),undefined);
    }
    console.log(name,widths.length,'standalone viewports and touch targets passed');
    const ready = async () => {
      await page.setViewportSize({width:390,height:844});
      await page.reload();
      await page.locator('#balance[data-state="ready"]').waitFor();
      await page.locator('#history-list .history-row').first().waitFor();
    };
    await ready();
    await tab('receive');
    await input('receive-amount','1.00000001');
    await click('share-receive');
    assert.equal(await prop('copied'), account+'?amount=1.00000001');
    await input('receive-amount','0.000000001');
    assert(await byId('share-receive').isDisabled());
    assert(await byId('receive-qr').isHidden());
    await input('receive-amount','');
    assert(await byId('receive-qr').isVisible());
    await prepare();
    await update({badLock:true});
    await sender().click();
    await page.getByText(/inconsistent coin/).waitFor();
    assert.equal(await prop('attempts'),0);
    await update({badLock:false});
    await update({hold:true});
    await click('send-max');
    await page.waitForFunction(()=>!!window.scenario.resume);
    await input('send-amount','1.5');
    await page.evaluate(()=>window.scenario.resume());
    await page.waitForFunction(()=>!document.querySelector('#send-max').disabled);
    assert.equal(await byId('send-amount').inputValue(),'1.5');
    await update({hold:false});
    await click('send-max');
    const exactMax = String(BigInt(balance)-sendFeeSompi(1,1,['p2pk']));
    await page.waitForFunction(expected=>document.querySelector('#send-amount').value===expected,
      exactMax.slice(0,-8)+'.'+exactMax.slice(-8).replace(/0+$/,''));
    await update({drift:true});
    await sender().click();
    await byId('error').waitFor();
    assert(await sign.isHidden());
    assert.equal(await prop('actions'),0);

    await ready();
    await prepare();
    await update({hold:true});
    await sender().click();
    await page.waitForFunction(()=>!!window.scenario.resume);
    await input('send-amount','2.3');
    await page.evaluate(()=>window.scenario.resume());
    await page.waitForFunction(()=>!document.querySelector('.send-submit').disabled);
    assert(await sign.isHidden());

    await ready();
    await review();
    assert.match(await byId('send-preview').innerText(),/0\.002545 KAS/);
    await cancel.click();
    assert.equal(await byId('send-amount').inputValue(),'0.50000001');
    assert.equal(await prop('attempts'),0);
    await sender().click();
    await sign.waitFor();
    await update({drift:true});
    await sign.click();
    await byId('error').waitFor();
    assert.equal(await prop('actions'),0);

    if (buildInfo.release) {
      for (const fault of [{noBuild:true}, {staleBuild:true}]) {
        await ready();
        await review();
        const priorReads = await prop('identityReads') || 0;
        await update(fault);
        await sign.click();
        await page.getByText(/Could not verify the current wallet version/).first().waitFor();
        assert(await prop('identityReads') > priorReads);
        assert.equal(await prop('actions'),0);
      }
      console.log(name, 'absent or stale wallet identity blocked before signing');
    } else {
      console.log(name, 'local preview only. Release identity checks require a paired release build.');
    }

    await ready();
    await review();
    const reads = await prop('coinReads');
    await update({spent:true});
    await sign.click();
    await byId('error').waitFor();
    assert.equal(await prop('coinReads'),reads+1);
    assert.equal(await prop('actions'),0);

    await ready();
    await review();
    await update({holdConsent:true});
    await sign.click();
    await page.waitForFunction(()=>!!window.scenario.grant);
    assert(await cancel.isDisabled());
    await page.evaluate(async () => {
      const fixture = window.scenario;
      fixture.state.address = 'changed-account';
      await fixture.refresh();
      fixture.grant();
    });
    await page.waitForFunction(()=>document.querySelector('#send-preview').hidden);
    assert.equal(await prop('actions'),0);
    assert.equal(await byId('send-amount').inputValue(),'');

    await ready();
    await review();
    await update({fastTimeout:true, holdConsent:true});
    await sign.click();
    await byId('error').waitFor();
    await page.evaluate(()=>window.scenario.grant());
    await page.waitForFunction(()=>!!window.scenario.grant);
    assert.equal(await prop('actions'),0);

    await ready();
    await review();
    await update({fastTimeout:true,noReply:true});
    await sign.click();
    await byId('send-preview').getByText(/outcome unknown/i).first().waitFor();
    await page.evaluate(()=>window.scenario.reply());
    assert.equal(await prop('actions'),1);
    assert.equal(await page.locator('.tx-finished').count(),0);

    await ready();
    await review();
    await cancel.click();
    await input('send-to',account);
    await sender().click();
    await sign.waitFor();
    assert.match(await byId('send-preview').innerText(),/within this wallet/);
    assert.doesNotMatch(await byId('send-preview').innerText(),/Total debit/);
    await cancel.click();
    await review();
    await update({wrong:true});
    await sign.evaluate(button=>{button.click(); button.click();});
    await page.locator('.tx-status').waitFor();
    await page.waitForFunction(()=>window.scenario.lookups>0);
    assert.doesNotMatch(await page.locator('.tx-status').innerText(),/^Confirmed|^Accepted/);
    await update({wrong:false});
    await page.waitForFunction(()=>/^Accepted/.test(document.querySelector('.tx-status').textContent));
    assert.equal(await prop('actions'),1);
    assert.equal(await prop('attempts'),1);

    await ready();
    await review();
    await update({unknown:true});
    await sign.click();
    await byId('send-preview').getByText(/outcome unknown/i).first().waitFor();
    assert(await sign.isHidden() || await sign.isDisabled());
    assert.equal(await prop('actions'),1);
    await capture(390,'unknown');

    await ready();
    await review();
    await tab('portfolio');
    await page.locator('#history-list .history-row').first().click();
    assert.equal(await page.getByRole('button',{name:'Send again'}).count(),0);
    assert.equal(await prop('actions'),0);
    await ready();
    await update({badHistory:true});
    await click('quick-refresh');
    await page.getByText('Activity could not load').waitFor();
    assert(!/Balance and activity refreshed/.test(await byId('wallet-action-status').innerText()));
    await update({badHistory:false});
    await page.getByRole('button',{name:'Try again'}).click();
    await page.locator('#history-list .history-row').first().waitFor();
    await page.evaluate(async () => {
      const fixture = window.scenario;
      fixture.state.locked = true;
      await fixture.refresh();
      fixture.state.locked = false;
      await fixture.refresh();
    });
    await page.locator('#history-list .history-row').first().waitFor();
    assert.equal(await prop('actions'),0);
    console.log(name,'exact receive, stale MAX, preview drift, consent, switch, status and recovery passed');
    assert.deepEqual(issues,[]);
  } finally { await browser.close(); }
}
