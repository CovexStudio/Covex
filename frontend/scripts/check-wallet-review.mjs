// Run after npm run build:webwallet. The local dist HTML, CSS and bundled modules
// run in a fresh context. An in-memory test bootstrap starts the real connect
// surface with a mock keyring. A click returns a marker, never a signature.
import assert from 'node:assert/strict';
import { readFileSync, mkdirSync } from 'node:fs';
import { chromium, firefox, webkit } from 'playwright';
import { makeHostedRequest } from '../src/wallet/hosted/protocol.js';
import { PAGE_MESSAGES } from '../src/wallet/ext/messages.js';
import { encodeKaspaAddress } from '../src/lib/multiparty/kaspaAddress.js';

const root = new URL('../../wallet/web/dist/', import.meta.url);
const fixture = file => readFileSync(new URL(file, root));
const site = 'http://localhost:5173';
const wallet = 'http://localhost:5000';
const captures = process.env.COVEX_REVIEW_DIR;
if (captures) mkdirSync(captures, { recursive: true, mode: 0o700 });
const info = JSON.parse(fixture('build-info.json'));
const app = fixture('app.js').toString();
const boot = app.indexOf('//#region ../wallet/web/app.js');
assert(boot > 0, 'Expected unminified local web wallet build');
assert(app.includes('needsScriptReview(review)') && app.includes('assertReviewedSigner('), 'Rebuild the local wallet first');
// Public test point from the existing wallet review fixtures. No secret is used.
const point = '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
const account = encodeKaspaAddress(Buffer.from(point, 'hex'));
const script = '000020' + point + 'ac';
// Keep bundled production modules, replace only the standalone app bootstrap.
const mockApp = app.slice(0, boot) + `
  document.getElementById('app').dataset.screen = 'wallet';
  window.fixtureState = { address: ${JSON.stringify(account)}, network: 'mainnet', locked:false, hasVault:true };
  window.actionCount = 0;
  startConnectSurface({
    refresh() {},
    keyring: {
      getState: async () => ({ ...window.fixtureState }),
      isConnected: async origin => origin === ${JSON.stringify(site)},
      accountsFor: async origin => origin === ${JSON.stringify(site)} ? [window.fixtureState.address] : [],
      signPsktSummary: reviewWalletPskt,
      signPskt: async () => { window.actionCount++; return { signedJson: 'test-click' }; },
    },
  });
`;
function request(id, output) {
  const tx = {
    version: 1, lockTime: '0', gas: '0', payload: '', subnetworkId: '00'.repeat(20),
    inputs: [{
      previousOutpoint: { transactionId: 'ab'.repeat(32), index: 0 }, sequence:'0', computeBudget: 10,
      utxo: { amount:'200000000', scriptPublicKey:script },
    }],
    outputs: [{ value:'149000000', scriptPublicKey:output }, { value:'50000000', scriptPublicKey:script }],
  };
  return makeHostedRequest(PAGE_MESSAGES.SIGN_PSKT, {
    txJsonString: JSON.stringify(tx), options: { signInputs:[{ index:0, sighashType:1 }] },
  }, id);
}

const engines = { chromium, firefox, webkit };
for (const name of process.argv.length > 2 ? process.argv.slice(2) : ['chromium']) {
  const browser = await engines[name].launch({ executablePath:name === 'webkit' ? process.env.WEBKIT_EXECUTABLE_PATH : undefined });
  try {
    const context = await browser.newContext({ serviceWorkers:'block', hasTouch:true });
    context.setDefaultTimeout(5000);
    const issues = [];
    let servedIdentity = info;
    let identityReads = 0;
    context.on('page', p => p.on('pageerror', () => issues.push('Page exception')));
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin === site && url.pathname === '/') {
        return route.fulfill({ contentType:'text/html', body:'<!doctype html><button>Open</button>' });
      }
      if (url.origin === wallet && route.request().method() === 'GET') {
        const path = url.pathname.slice(1) || 'index.html';
        if (path === 'build-info.json') {
          identityReads++;
          if (!url.searchParams.get('check')) issues.push('Missing freshness challenge');
          if (!servedIdentity) return route.fulfill({ status:404, body:'' });
          return route.fulfill({ json:servedIdentity, headers:{'Cache-Control':'no-store'} });
        }
        if (path === 'app.js') return route.fulfill({ contentType:'text/javascript', body:mockApp });
        if (/^(?:index\.html|style\.css|manifest\.webmanifest|(?:fonts|icons)\/[\w.-]+)$/.test(path)) {
          return route.fulfill({ path:new URL(path, root).pathname });
        }
      }
      issues.push('Unexpected request ' + route.request().resourceType());
      return route.abort();
    });
    const opener = await context.newPage();
    await opener.goto(site);
    await opener.evaluate(target => {
      window.replies = [];
      window.addEventListener('message', e => {
        if (e.source === window.peer && e.origin === target && e.data.id) {
          window.replies.push({ id:e.data.id, ok:e.data.ok, marker:e.data.result === 'test-click' });
        }
      });
      document.querySelector('button').onclick = () => { window.peer = window.open(target); };
    }, wallet);
    const [page] = await Promise.all([opener.waitForEvent('popup'), opener.locator('button').click()]);
    await page.waitForFunction(() => window.actionCount === 0);
    const submit = page.getByRole('button',{name:'Sign transaction', exact:true});
    const decline = page.getByRole('button',{name:'Decline', exact:true});
    const ack = page.locator('.review-ack input');
    const card = page.locator('#dapp-request');
    const shot = async label => {
      await page.evaluate(() => Promise.all(document.getAnimations().filter(a => a.effect.getTiming().iterations === 1).map(a => a.finished.catch(()=>{}))));
      if (captures && name === 'chromium') await page.screenshot({path:captures + '/wallet-' + label + '.png'});
    };
    const custom = '0000aa20' + '99'.repeat(32) + '87';
    const count = () => page.evaluate(() => window.actionCount);
    let next = 0;
    async function open(output) {
      const msg = request('review-' + (++next), output);
      await opener.evaluate(({ msg, wallet }) => window.peer.postMessage(msg,wallet), { msg, wallet });
      // A completely unknown output is rejected earlier by the transaction
      // decoder. A valid but unfamiliar P2SH lock requires explicit consent.
      if (output === '00006a') {
        await page.getByText(/Unknown script data is present/).waitFor();
        assert(await page.getByRole('button',{name:'Approve', exact:true}).isDisabled());
        await shot('unavailable');
        return;
      }
      await submit.waitFor();
      assert.equal((await page.locator('.review-account strong').innerText()).toLowerCase(),'mainnet');
      assert.equal(await page.locator('.review-account code').getAttribute('title'),account);
      assert.equal(await page.locator('.approval-origin code').innerText(),site);
      assert.equal(await ack.count(),output === script ? 0 : 1);
      assert.equal(await submit.isDisabled(),output !== script);
    }
    async function finish(accepted) {
      await (accepted ? submit : decline).click();
      await card.waitFor({state:'hidden'});
      await opener.waitForFunction(n => window.replies.length === n,next);
      assert.deepEqual(await opener.evaluate(() => window.replies.at(-1)),{ id:'review-'+next, ok:accepted, marker:accepted });
    }
    async function fits(locator) {
      assert(await locator.evaluate(el => {
        const box = el.getBoundingClientRect();
        const hit = document.elementFromPoint(box.x + box.width/2, box.y + box.height/2);
        return box.width > 0 && box.height > 0 && box.left >= -1 && box.top >= -1 &&
          box.right <= innerWidth+1 && box.bottom <= innerHeight+1 && el.contains(hit);
      }), 'Control is clipped or obscured');
    }
    for (const [width,height] of [[320,568],[360,720],[375,667],[390,844],[393,852],[412,915],[430,932],[568,320],[844,390],[768,1024],[1024,768],[1280,720],[1440,900],[1920,1080]]) {
      await page.setViewportSize({width,height});
      await open(custom);
      await page.evaluate(() => document.fonts.ready);
      assert(await page.locator('.approval-sheet').evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'Sheet overflows');
      await shot(width+'-summary');
      await fits(submit);
      await fits(decline);
      assert(await page.locator('.req-actions button').evaluateAll(nodes=>nodes.every(el=>el.getBoundingClientRect().height >= 44)));
      if (width===320 || width===568 || width===844) {
        assert(await page.locator('.approval-amount p').first().evaluate(el => {
          const amount = el.getBoundingClientRect();
          return amount.top > 0 && amount.bottom < document.querySelector('.req-actions').getBoundingClientRect().top;
        }), 'Initial amount hidden by approval actions at ' +width);
      }
      await ack.check();
      await fits(ack);
      await fits(submit);
      await fits(decline);
      assert.equal(await submit.isEnabled(),true);
      await shot(width+'-consent');
      await ack.uncheck();
      const detail = page.locator('.approval-technical:not(.review-inputs)');
      await detail.evaluate(el => { el.open = true; });
      const quote = detail.getByText(/sompi.*final witness/);
      await quote.scrollIntoViewIfNeeded();
      assert.match(await quote.innerText(),/v1.*100 sompi/);
      await shot(width+'-floor');
      assert(await detail.evaluate(el=>el.scrollWidth <= el.clientWidth+1));
      await detail.evaluate(el => { el.open = false; });
      assert.equal(await submit.isDisabled(),true);
      await finish(false);
      assert.equal(await count(),0);
      console.log(name,width,height,'approval controls fit, consent and decline passed');
    }
    await page.setViewportSize({width:390,height:844});
    const initial = await page.evaluate(() => ({...window.fixtureState}));
    for (const change of [{network:'testnet'}, {address:'different-account'}, {locked:true}]) {
      await open(custom);
      await ack.check();
      await page.evaluate(change => Object.assign(window.fixtureState, change), change);
      await submit.click();
      await page.getByText(/active wallet or network changed/).waitFor();
      assert.equal(await count(),0);
      assert.equal(await page.getByRole('button', { name: 'Review expired' }).isDisabled(), true);
      await shot('changed');
      await finish(false);
      await page.evaluate(initial => { window.fixtureState = initial; },initial);
    }
    if (info.release) {
      // Only the intercepted wallet can supply this receipt. Check again at
      // every decision, including after a previously successful fetch.
      const changed = value => (value[0] === '0' ? '1' : '0') + value.slice(1);
      const { wallet_commit, ...missingPin } = info;
      for (const receipt of [
        null, missingPin, { ...info, commit:changed(info.commit) },
        { ...info, wallet_commit:changed(wallet_commit) },
        { ...info, shell_hash:changed(info.shell_hash) },
        { ...info, protocol_version:info.protocol_version + 1 },
        { ...info, dirty:true },
      ]) {
        await open(script);
        const before = identityReads;
        servedIdentity = receipt;
        await submit.click();
        await page.getByText(/Could not verify the current wallet version/).waitFor();
        assert(identityReads > before);
        assert.equal(await count(),0);
        assert(await page.getByRole('button',{name:'Review expired'}).isDisabled());
        await finish(false);
        servedIdentity = info;
      }
      console.log(name, 'missing, incomplete, stale site, wallet, shell, protocol and dirty identity refused');
    } else {
      console.log(name, 'local preview only. Release identity checks require a paired release build.');
    }
    await open('00006a');
    await finish(false);
    assert.equal(await count(),0);
    await open(custom);
    await ack.check();
    await finish(true);
    assert.equal(await count(),1);
    await open(script);
    await finish(true);
    assert.equal(await count(),2);
    assert.deepEqual(issues,[]);
    console.log(name,info.shell_hash,'account/network/lock changes blocked, unknown output refused, P2SH and ordinary mock approval passed');
  } finally { await browser.close(); }
}
