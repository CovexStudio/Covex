// Hosted wallet, fully intercepted. Public address examples are ephemeral.
// The keyring, connection surface and network are replaced before boot.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { chromium, firefox, webkit } from 'playwright';
import { WALLET_STYLES, APPEARANCE_KEY } from '../../wallet/web/walletAppearance.js';
import { encodeKaspaAddress, decodeKaspaAddress } from '../src/lib/multiparty/kaspaAddress.js';

const root = new URL('../../wallet/web/dist/', import.meta.url);
const origin = 'http://localhost:5000';
const captures = process.env.COVEX_REVIEW_DIR;
if (captures) mkdirSync(captures, { recursive:true, mode:0o700 });
const bundle = readFileSync(new URL('app.js', root), 'utf8')
  .replace('const kr = createSessionKeyring(storage, { persistUnlock: true });', 'const kr = window.home.keyring;')
  .replace(/dapp = startConnectSurface\(\{[^}]*\}\);/, 'dapp = window.home.dapp;')
  .concat('\nwindow.home.refresh = refresh;');
assert(bundle.includes('const kr = window.home.keyring;') && bundle.includes('dapp = window.home.dapp;'));
function syntheticAddress() {
  for (let i=0;i<64;i++) {
    try { return encodeKaspaAddress(randomBytes(32)); }
    catch { /* An arbitrary 32-byte value may not represent an address. */ }
  }
  throw Error('Could not generate an isolated address fixture.');
}
const [account, peer, other] = Array.from({length:3}, syntheticAddress);
function fixture({ account, peer, other, otherScript }) {
  const x = window.home = {
    state:{address:account,network:'mainnet',hasVault:true,locked:false,settings:{autoLockMinutes:10}},
    dapp:{ refreshRequests() {}, setReceiptAccount(state) { x.receipts = state.locked ? null : state.address; } }, historyCalls:0, balance:1245678901,
  };
  x.keyring = { getState:async () => structuredClone(x.state) };
  Object.defineProperty(navigator,'clipboard',{value:{ writeText:async text=>{x.copied=text;} }});
  localStorage.setItem('covex.wallet.addressBook.v1', JSON.stringify([{name:'River Studio',address:peer}]));
  window.fetch = async raw => {
    const url = new URL(String(raw),location.href);
    const path = decodeURIComponent(url.pathname);
    if (path.endsWith('/build-info.json')) return Response.json({});
    if (path.endsWith('/info/price')) return Response.json({price:0.038});
    if (path.endsWith('/utxos')) {
      if (x.holdCoins) await new Promise(resolve => { x.releaseCoins = resolve; });
      return Response.json(path.includes(other) ? [0,1].map(index => ({
        outpoint:{transactionId:'cc'.repeat(32),index},
        utxoEntry:{amount:'10000000',scriptPublicKey:otherScript},
      })) : []);
    }
    if (path.endsWith('/balance')) return x.unavailable ? Response.error() : Response.json({balance:x.balance});
    if (path.endsWith('/full-transactions')) {
      x.historyCalls++;
      if (x.hold) await new Promise(resolve=>{ x.resume=resolve; });
      if (x.offline) return Response.json({}, {status:503});
      if (path.includes(other)) return Response.json([]);
      const now = Date.now();
      const transactions = Array.from({length:21},(_,n)=>{
        const from = n%4 === 0 ? peer : account;
        const to = n%4 === 0 || n%4 === 3 ? account : peer;
        const amount = String((n+1)*200000001);
        return {
          transaction_id:n.toString(16).padStart(2,'0').repeat(32), is_accepted:n !== 1, block_time:now-6000000*n,
          inputs:[{previous_outpoint_address:from,previous_outpoint_amount:amount}],
          outputs:[{script_public_key_address:to,amount:String(BigInt(amount)-1n),covenant_id:n%4 === 2 ? 'ab'.repeat(32) : null}],
        };
      });
      return Response.json(transactions.slice(0,Number(url.searchParams.get('limit'))));
    }
    x.unexpected=true;
    throw Error('Unexpected request in the hosted wallet fixture.');
  };
}
const appearance = process.argv.includes('--appearance');
const engines = process.argv.slice(2).filter(arg => arg !== '--appearance');
for(const name of engines.length ? engines : ['chromium']) {
  const browser = await ({chromium,firefox,webkit}[name]).launch({
    executablePath:name==='webkit'?process.env.WEBKIT_EXECUTABLE_PATH:undefined,
  });
  try {
    const issues=[];
    const context=await browser.newContext({serviceWorkers:'block',reducedMotion:'reduce'});
    context.setDefaultTimeout(5000);
    await context.route('**/*',route=>{
      const url = new URL(route.request().url());
      const file = url.pathname.slice(1) || 'index.html';
      if (url.origin === origin && route.request().method()==='GET') {
        if (file==='app.js') return route.fulfill({ contentType:'text/javascript',body:bundle });
        if (/^(?:index\.html|style\.css|manifest\.webmanifest|(?:fonts|icons)\/[\w.-]+)$/.test(file))
          return route.fulfill({path:new URL(file,root).pathname});
      }
      issues.push('Unexpected request');
      return route.abort();
    });
    const page=await context.newPage();
    page.on('pageerror',err=>issues.push(err.name));
    await page.addInitScript(fixture,{account,peer,other,otherScript:'20'+Buffer.from(decodeKaspaAddress(other).payload).toString('hex')+'ac'});
    const byId=id=>page.locator('#'+id);
    const click=id=>byId(id).click();
    const search=byId('history-search');
    const filter=byId('history-filter');
    const visible=page.locator('#history-list .history-row:visible');
    const widthCheck=async (width,height,view)=>{
      await page.setViewportSize({width,height});
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      assert(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth+1),view+' overflow at '+width);
      if (captures && [320,390,1440].includes(width)) await page.waitForTimeout(380); // Let the mobile fold and fonts settle.
      if (captures && [320,390,1440].includes(width))
        await page.screenshot({path:captures+'/'+name+'-'+view+'-'+width+'.png',animations:'disabled'});
    };
    await page.goto(origin);
    await page.locator('#balance[data-state="ready"]').waitFor();
    await visible.first().waitFor();
    assert.equal(await visible.count(),20);
    assert.equal(await page.evaluate(()=>window.home.receipts),account);
    const widths=[[320,568],[360,740],[375,667],[390,844],[393,852],[412,915],[430,932],[740,360],
      [768,1024],[1024,768],[1280,720],[1440,960],[1920,1080]];
    if (appearance) {
      const defects = [];
      const find = id => page.locator('.style-card[data-style="'+id+'"]');
      const selected = page.locator('.style-card[aria-checked="true"]');
      const shot = async label => {
        if (captures) await page.screenshot({path:captures+'/'+name+'-'+label+'.png',animations:'disabled'});
      };
      const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await click('wallet-tab-tools');
      await page.getByText('0 coins',{exact:true}).waitFor();
      assert.equal(await page.locator('.style-card').count(),WALLET_STYLES.length);
      for (const [width,height] of widths) {
        await page.setViewportSize({width,height});
        await byId('appearance-heading').evaluate(node => node.scrollIntoView({block:'start'}));
        await settle();
        const clipped = await page.evaluate(() => [...document.querySelectorAll('.style-card,.style-text,.style-vibe,.style-meta')]
          .filter(node => node.scrollWidth > node.clientWidth+1).map(node=>node.closest('button').dataset.style+':'+node.className));
        if (clipped.length) defects.push(width+' clipped labels '+clipped.join(','));
        assert(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth+1));
        if ([320,375,390,768,1440].includes(width)) await shot('styles-'+width);
      }
      await page.setViewportSize({width:390,height:844});
      await find('kaspa').focus();
      for (const [key,expected] of [['ArrowRight','tide'],['ArrowDown','gilded'],['End','onyx'],['ArrowLeft','evergreen'],['ArrowUp','orchid'],['Home','kaspa']]) {
        await page.keyboard.press(key);
        await settle();
        const state = await page.evaluate(()=>({
          focus:document.activeElement?.dataset.style,
          selected:document.querySelector('.style-card[aria-checked="true"]')?.dataset.style,
          tabStops:[...document.querySelectorAll('.style-card')].filter(n => n.tabIndex === 0).length,
        }));
        if (state.focus !== expected || state.selected !== expected || state.tabStops !== 1)
          defects.push(key+' expected '+expected+', received '+JSON.stringify(state));
      }
      for (const {id,accent} of WALLET_STYLES) {
        await find(id).click();
        await settle();
        assert.equal(await selected.getAttribute('data-style'),id);
        assert.equal(await page.evaluate(()=>document.documentElement.dataset.walletStyle),id);
        assert.equal(await page.evaluate(key=>JSON.parse(localStorage.getItem(key)).style,APPEARANCE_KEY),id);
        assert.equal(await page.evaluate(()=>getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()),accent);
        for (const [w,h] of [[390,844],[768,1024],[1440,900]]) {
          await page.setViewportSize({width:w,height:h});
          for (const tab of ['portfolio','receive','send','tools']) {
            await click('wallet-tab-'+tab);
            await settle();
            assert(await byId('wallet-view-'+tab).isVisible());
            assert(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth+1),id+' '+tab+' at '+w);
            if (w===390 || (tab==='portfolio' && ['gilded','onyx'].includes(id))) await shot(id+'-'+tab+'-'+w);
          }
        }
      }
      await page.reload();
      await page.locator('#balance[data-state="ready"]').waitFor();
      assert.equal(await page.evaluate(()=>document.documentElement.dataset.walletStyle),'onyx');
      await page.evaluate(()=>{
        window.home.holdCoins = true;
        document.getElementById('cov-preimage').value='fixture';
      });
      await click('wallet-tab-tools');
      await page.waitForFunction(()=>!!window.home.releaseCoins);
      await page.evaluate(async address=>{
        const x=window.home;
        x.holdCoins = false;
        x.state.address = address;
        await x.refresh();
        x.releaseCoins();
      },other);
      await settle();
      if (await byId('cov-preimage').inputValue()) defects.push('Claim preimage survived an account switch');
      await page.getByText('2 coins',{exact:true}).waitFor();
      assert(await byId('combine-coins').isEnabled());
      assert.deepEqual(issues,[]);
      assert.equal(await page.evaluate(()=>window.home.unexpected),undefined);
      assert.deepEqual(defects,[]);
      console.log(name,'six wallet styles, 13 widths, keyboard selection, 72 tabs and account reset passed');
      continue;
    }
    for (const [w,h] of widths) await widthCheck(w,h,'home');
    await page.setViewportSize({width:320,height:568});
    await click('history-toggle');
    await filter.selectOption('pending');
    assert.equal(await visible.count(),1);
    await click('history-toggle');
    assert(await search.isHidden());
    assert.equal(await visible.count(),20);
    await widthCheck(390,844,'compact');
    await click('unit-sompi');
    assert(await byId('balance').isHidden());
    assert.match(await byId('asset-kas-amount').innerText(),/1,245,678,901\s*sompi/);
    await widthCheck(390,844,'sompi');
    await byId('unit-kas').press('Enter');
    assert.match(await byId('balance').innerText(),/12\.45678901/);
    await byId('address').press('Enter');
    assert.equal(await byId('address').innerText(),account);
    await widthCheck(320,568,'expanded');
    await click('copy-addr');
    await page.setViewportSize({width:1440,height:960});
    assert.equal(await page.evaluate(()=>window.home.copied),account);
    await byId('address').press('Space');
    await filter.selectOption('pending');
    assert.equal(await visible.count(),1);
    await search.fill('RIVER');
    assert.equal(await visible.count(),1);
    await filter.selectOption('covenant');
    assert.equal(await visible.count(),5);
    await widthCheck(1440,960,'filtered');
    await search.fill('11111111');
    assert.equal(await visible.count(),0);
    await click('history-clear');
    assert.equal(await visible.count(),20);
    assert(await search.evaluate(el=>el===document.activeElement));
    await search.fill(peer);
    assert.equal(await visible.count(),15);
    await filter.selectOption('in');
    assert.equal(await visible.count(),5);
    assert.equal(await page.evaluate(()=>window.home.historyCalls),1);
    await click('history-more');
    await page.waitForFunction(()=>document.querySelectorAll('#history-list .history-row:not([hidden])').length===6);
    await search.fill('14'.repeat(32));
    assert.equal(await visible.count(),1);
    await visible.first().click();
    await page.getByRole('dialog').getByRole('button',{name:'Close',exact:true}).click();
    await page.evaluate(()=>{window.home.offline=true;});
    await click('quick-refresh');
    await page.getByText('Activity could not load').waitFor();
    assert.equal(await visible.count(),0);
    await page.evaluate(()=>{window.home.offline=false;});
    await page.getByRole('button',{name:'Try again'}).click();
    await visible.first().waitFor();
    assert.equal(await visible.count(),1);
    await click('unit-sompi');
    await page.evaluate(()=>{window.home.unavailable=true;});
    await click('quick-refresh');
    // An earlier read can be cached for eight seconds. Allow two normal poll cycles.
    await page.locator('#balance[data-state="unknown"]').waitFor({timeout:18000});
    assert(await byId('asset-kas-amount').isHidden());
    assert.equal(await byId('asset-kas-amount').innerText(),'');
    await page.evaluate(()=>{window.home.unavailable=false;window.home.hold=true;});
    await click('quick-refresh');
    await page.waitForFunction(()=>!!window.home.resume);
    await page.evaluate(async address=>{
      const x=window.home;
      x.hold=false; x.state.address=address; x.balance=1;
      await x.refresh();
      x.resume();
    },other);
    await page.getByText('No activity yet').waitFor();
    await page.locator('#balance[data-state="ready"]').waitFor();
    assert.match(await byId('balance').innerText(),/0\.00000001/);
    assert.equal(await search.inputValue(),'');
    assert.equal(await filter.inputValue(),'all');
    assert.equal(await visible.count(),0);
    assert.equal(await page.evaluate(()=>window.home.receipts),other);
    await page.evaluate(async()=>{window.home.state.hasVault=false;window.home.state.locked=true;await window.home.refresh();});
    await page.locator('.wallet-toast').first().waitFor({state:'hidden'});
    assert.equal(await page.evaluate(()=>window.home.receipts),null);
    for(const [w,h] of widths) await widthCheck(w,h,'setup');
    await byId('setup-tab-create').press('ArrowRight');
    assert(await byId('setup-restore').isVisible());
    await byId('setup-tab-restore').press('Home');
    assert(await byId('setup-create').isVisible());
    assert.equal(await page.evaluate(()=>window.home.unexpected),undefined);
    assert.deepEqual(issues,[]);
    console.log(name,'13 widths, exact balances, keyboard address, local filters, pagination, stale replies and setup passed');
  } finally {await browser.close();}
}
