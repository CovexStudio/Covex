// Exercise the packaged popup against a mock worker. All addresses are
// public fixtures. The stand-in refuses any signature or submission.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { quoteWalletFee } from '../src/wallet/core/feeMass.js';
import { chromium, firefox, webkit } from 'playwright';
import { rolldown } from 'rolldown';
import { APPROVAL_STORE_KEY } from '../src/wallet/ext/approvalContract.js';
import { POPUP_MESSAGES } from '../src/wallet/ext/messages.js';
import { encodeKaspaAddress } from '../src/lib/multiparty/kaspaAddress.js';

const dir = process.env.COVEX_REVIEW_DIR;
if (dir) mkdirSync(dir, {recursive:true, mode:0o700});
const extension = new URL('../../wallet/extension/dist/', import.meta.url);
const fixture = 'https://extension.invalid/';
const site = 'https://isolated.invalid';
const key = '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
const account = encodeKaspaAddress(Buffer.from(key,'hex'));
const script = '000020' + key + 'ac';
const branch = '0000aa20' + '99'.repeat(32) + '87';
const tx = {
  version:1, lockTime:'0', subnetworkId:'00'.repeat(20), payload:'', gas:'0',
  inputs:[script,branch].map((scriptPublicKey,index) => ({
    transactionId:'ab'.repeat(32), index, sequence:'0', computeBudget:10, sigOpCount:0,
    utxo:{ amount:'100000000', scriptPublicKey },
  })),
  outputs:[{ value:'149000000', scriptPublicKey:branch }, { value:'50000000', scriptPublicKey:script }],
};
const payload = { txJsonString:JSON.stringify(tx), options:{ signInputs:[
  { index:0, sighashType:1 }, { index:1, sighashType:129, p2sh:true },
] } };
const module = await rolldown({
  input:new URL('../src/wallet/ext/signPskt.js', import.meta.url).pathname,
  external:[/^@onekeyfe\/kaspa-wasm/], platform:'node',
});
const { output } = await module.generate({ format:'es', codeSplitting:false });
await module.close();
const { reviewWalletPskt } = await import('data:text/javascript;base64,' + Buffer.from(output[0].code).toString('base64'));
const preview = reviewWalletPskt(payload);
const limited = reviewWalletPskt({ ...payload, options:{ signInputs:[{ index:1, sighashType:2, p2sh:true }] } });
const ecdsaScript = '00002102' + key + 'ab';
const ecdsaPayload = { txJsonString:JSON.stringify({ ...tx,
  inputs:[{...tx.inputs[0], utxo:{amount:'100000000',scriptPublicKey:ecdsaScript}}],
  outputs:[{value:'99700000',scriptPublicKey:ecdsaScript}],
}), options:{signInputs:[{index:0,sighashType:1,scheme:'ecdsa'}]} };
const ecdsa = reviewWalletPskt(ecdsaPayload);
const sizes = [[320,568],[360,720],[375,667],[390,844],[393,852],[412,915],[430,932],[568,320],[844,390],[768,1024],[1024,768],[1280,720],[1440,900],[1920,1080]];

const sendQuote = quoteWalletFee({ version:0, payloadLen:0,
  inputs:[{value:'100000000',scriptLen:34,sigScriptLen:66,sigOps:1}],
  outputs:[{value:'50000001',scriptLen:34},{value:'49745499',scriptLen:34}] });
async function fixtureWorker({ sendQuote, account, payloadScript, site, storeKey, kinds, preview, payload, limited, ecdsaPayload, ecdsa }) {
  const name = location.search.slice(1);
  const request = { id:'review', kind:name==='connect' ? 'connect':'signPskt', origin:site, payload, expiresAt:Date.now()+90000 };
  if (name==='queue') {
    request.kind = 'signMessage';
    request.payload = { message:'First fixture', options:{ hash:'sha256', scheme:'schnorr', encoding:'text' } };
  }
  if (name==='ecdsa') request.payload = ecdsaPayload;
  if (name==='limited') request.payload.options.signInputs = [{ index:1, sighashType:2, p2sh:true }];
  if (['send','changed','slow'].includes(name)) {
    request.kind = 'send';
    request.payload = { toAddress:account, sompi:'50000001' };
  }
  if (name==='interrupted') {
    request.kind = 'send';
    request.interrupted = true;
    request.sendOperation = { state:'unknown', txid:'22'.repeat(32) };
  }
  const state = {
    hasVault:name!=='fresh', locked:['fresh','locked','locked-request'].includes(name), address:account,
    settings:{ autoLockMinutes:10 }, network:'mainnet',
    pending:!['fresh','locked','wallet','unknown'].includes(name) ? [request] : [],
    walletOperations:name==='unknown' ? [{
      id:'test', kind:'dapp-send', origin:site, state:'unknown', txid:'11'.repeat(32),
      explorerUrl:'https://receipt.invalid/fixture',
    }] : [],
  };
  if (name==='slow') state.pending.push({ ...request, id:'later', kind:'connect' });
  window.decisions = [];
  if (name === 'queue') {
    const listeners = [];
    if (!window.chrome) window.chrome = {};
    Object.defineProperty(window.chrome, 'storage', { value:{ onChanged:{ addListener(fn) { listeners.push(fn); } } } });
    window.editQueue = action => {
      if (action === 'add') state.pending.push({ ...request, id:'later', kind:'connect', origin:'https://second.invalid', payload:{} });
      if (action === 'remove') state.pending = state.pending.filter(p => p.id !== request.id);
      if (action === 'replace') request.payload.message = 'Changed locally';
      if (action === 'drop') window.loseDecision = true;
      if (action === 'change') state.address = 'other-test-account';
      if (action === 'expiry') request.expiresAt = Date.now() - 1;
      if (action === 'notify') for (const fn of listeners) fn({[storeKey]:{}}, 'local');
    };
  }
  window.coinReads = 0;
  window.fetch = async url => {
    if (!String(url).includes('utxos')) return Response.json({balance:123400001});
    window.coinReads++;
    return Response.json(window.spent ? [] : [{outpoint:{transactionId:'cc'.repeat(32),index:1},
      utxoEntry:{amount:'100000000',scriptPublicKey:payloadScript}}]);
  };
  const runtime = {
    sendMessage:async ({ type, id, payload:decision }) => {
      if (type === kinds.GET_STATE) return { ok:true, id, result:structuredClone(state) };
      if (type === kinds.PREVIEW_PSKT) {
        if (name==='refused') return { ok:false, id, error:'Unknown script. Review unavailable.' };
        return { ok:true, id, result:name==='limited' ? limited : name==='ecdsa' ? ecdsa : preview };
      }
      if (type === kinds.BUILD_SEND) {
        if (name==='changed') state.address = 'other-test-account';
        if (name==='slow') await new Promise(resolve=>{ window.completePreview = resolve; });
        return { ok:true, id, result:{preview:{
          feeQuote:sendQuote, amountSompi:'50000001', totalFeeSompi:'254500', feeSompi:'254500', changeSompi:'49745499', foldedDustSompi:'0', to:account,
        }} };
      }
      window.decisions.push(type);
      if (name === 'queue') {
        if (window.loseDecision) throw new Error('Fixture closed');
        if (type !== kinds.CANCEL_APPROVAL && type !== kinds.CONFIRM_MESSAGE) return { ok:false, id, error:'Unexpected action' };
        window.selected = decision.id;
        state.pending = state.pending.filter(item => item.id !== decision.id);
        return {ok:true, id};
      }
      if (type === kinds.CANCEL_APPROVAL) {
        state.pending = [];
        return { ok:true, id };
      }
      return { ok:false, id, error:'Unexpected decision' };
    },
  };
  if (!window.chrome) window.chrome = {};
  Object.defineProperty(window.chrome, 'runtime', { value:runtime });
}

const browsers = { chromium,firefox,webkit };
for (const name of process.argv.slice(2).length ? process.argv.slice(2) : ['chromium']) {
  const browser = await browsers[name].launch({executablePath:name==='webkit' ? process.env.WEBKIT_EXECUTABLE_PATH : undefined});
  try {
    const context = await browser.newContext({ serviceWorkers:'block' });
    context.setDefaultTimeout(5000);
    const issues = [];
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin+'/' === fixture && /^\/(popup\.(js|css|html)|wordmark\.png)$/.test(url.pathname)) {
        return route.fulfill({ path:new URL(url.pathname.slice(1), extension).pathname });
      }
      issues.push('Unexpected request');
      return route.abort();
    });
    await context.addInitScript(fixtureWorker, { sendQuote, account, payloadScript:script, site, storeKey: APPROVAL_STORE_KEY, kinds:POPUP_MESSAGES, preview, payload, limited, ecdsaPayload, ecdsa });
    const page = await context.newPage();
    page.on('pageerror', e => issues.push(e.name));
    const pending = page.locator('#pending');
    const yes = pending.locator('.primary');
    const assertFit = async (label) => {
      const bad = await page.evaluate(() => {
        const controls = Array.from(document.querySelectorAll('button, a, summary, select, input, textarea'));
        return [
          document.documentElement.scrollWidth > innerWidth+1 ? 'overflow':'',
          ...controls.filter(el => {
            // Firefox retains layout boxes inside a closed details element.
            // These controls are measured separately with their panels open.
            if (el.tagName !== 'SUMMARY' && el.closest('details:not([open])')) return false;
            const b = el.getBoundingClientRect();
            return b.width && b.height && (b.height < 43.9 || b.left < -1 || b.right > innerWidth+1);
          }).map(el => [el.id || el.tagName, el.offsetWidth, el.offsetHeight, el.getBoundingClientRect().right]),
        ].filter(Boolean);
      });
      assert.deepEqual(bad,[],label);
    };
    for (const state of ['fresh','locked','wallet','connect','locked-request','unknown','interrupted','refused','contract','limited','ecdsa','send']) {
      await page.goto(fixture+'popup.html?'+state);
      await page.locator('#app:not([data-screen="loading"])').waitFor();
      assert.equal(await page.locator('.net').innerText(),'Kaspa mainnet');
      if (state==='wallet') await page.getByText('1.23400001 KAS',{exact:true}).waitFor();
      if (state==='unknown') {
        assert.match(await page.getByRole('alert').innerText(),/Do not repeat this payment/);
        // The untrusted fixture URL must never decide where a receipt opens.
        const link=page.getByRole('link',{name:'Check on explorer'});
        assert.equal(await link.getAttribute('href'),'https://kaspa.stream/transactions/'+'11'.repeat(32));
        assert.equal(await link.getAttribute('target'),'_blank');
        assert.equal(await link.getAttribute('rel'),'noopener noreferrer');
      }
      if (state==='interrupted' || state==='locked-request') {
        assert(await yes.isDisabled());
        assert.equal(await pending.locator('.account').count(),0);
        if (state==='locked-request') await page.locator('#unlock-pass').waitFor();
        else await pending.getByText(/payment outcome is unknown/).waitFor();
      }
      if (state==='refused') {
        await pending.getByRole('alert').waitFor();
        assert.match(await pending.getByRole('alert').innerText(),/Unknown script/);
        assert.doesNotMatch(await pending.innerText(),/Inspecting transaction/);
        assert(await yes.isDisabled());
      }
      if (state==='send') {
        await pending.getByText('Sign and broadcast').waitFor();
        await pending.getByText(/203600 sompi.*25%/).waitFor();
        for (const amount of ['0.50000001 KAS (50000001 sompi)','0.002545 KAS (254500 sompi)','0.49745499 KAS (49745499 sompi)']) {
          await pending.getByText(amount,{exact:true}).waitFor();
        }
      }
      if (['contract','limited','ecdsa'].includes(state)) {
        await page.waitForFunction(()=>document.querySelector('#pending .primary')?.disabled===false);
        await pending.getByText(/sompi.*final witness/).waitFor();
        assert.equal(await pending.locator('.origin').innerText(),site);
        const accountSummary = pending.locator('.account summary');
        await accountSummary.focus();
        await page.keyboard.press('Enter');
        assert.equal(await pending.locator('.account code').innerText(),account);
        await page.keyboard.press('Enter');
        if (state==='ecdsa') {
          await pending.getByText('Input 1 · ECDSA · ALL',{exact:true}).waitFor();
          assert.equal(await pending.locator('.review-output code').count(),1);
          assert.equal(await pending.locator('.warn').count(),0);
        } else {
          await pending.getByText(/cannot verify the contract rules/).waitFor();
          await pending.getByText('0.01 KAS (1000000 sompi)',{exact:true}).waitFor();
          if (state==='contract') {
            await pending.getByText('Input 1 · Schnorr · ALL',{exact:true}).waitFor();
            await pending.getByText('Input 2 · Schnorr · ALL_ANYONE',{exact:true}).waitFor();
          } else {
            await pending.getByText(/covers no outputs/).waitFor();
          }
        }
        await page.evaluate(()=>window.scrollTo(0,0));
      }
      for (const [width,height] of sizes) {
        await page.setViewportSize({width,height});
        await assertFit(name+' '+state+' '+width);
        if (dir && name==='chromium' && [320,1440,844].includes(width)) {
          await page.screenshot({path:dir+'/popup-'+width+'-'+state+'.png'});
          if (['contract','limited'].includes(state)) {
            await yes.evaluate(el => el.scrollIntoView({block:'end'}));
            await page.screenshot({path:dir+'/popup-'+width+'-'+state+'-buttons.png'});
            await page.evaluate(()=>window.scrollTo(0,0));
          }
        }
      }
      if (['fresh','wallet','contract'].includes(state)) {
        const disclosures = page.locator('details');
        await disclosures.evaluateAll(nodes => nodes.forEach(el => { el.open = true; }));
        for (const [width,height] of sizes) {
          await page.setViewportSize({width,height});
          await assertFit(name+' '+state+' expanded '+width);
        }
        await disclosures.evaluateAll(nodes => nodes.forEach(el => { el.open = false; }));
      }
      assert.equal(await page.evaluate(() => window.decisions.length),0);
      if (state==='send') {
        await page.evaluate(()=>{ window.spent = true; });
        await yes.click();
        await pending.getByText('Review required').waitFor();
        assert.equal(await page.evaluate(()=>window.coinReads),2);
        assert.deepEqual(await page.evaluate(()=>window.decisions),[]);
        assert(await pending.getByRole('button',{name:'Decline'}).isEnabled());
      }
      if (state==='contract') {
        await page.setViewportSize({width:320,height:568});
        await pending.getByText('Scripts and signature digests').click();
        for (const digest of preview.digests) await pending.getByText(digest.sighashHex,{exact:true}).waitFor();
        await assertFit(name+' technical data');
        const no = page.getByRole('button',{name:'Decline',exact:true});
        await no.focus();
        await page.keyboard.press('Enter');
        await pending.waitFor({state:'hidden'});
        assert.deepEqual(await page.evaluate(() => window.decisions),[POPUP_MESSAGES.CANCEL_APPROVAL]);
      }
      console.log(name,state,sizes.length,'viewports passed');
    }
    await page.goto(fixture+'popup.html?changed');
    await pending.getByRole('alert').waitFor();
    assert.match(await pending.innerText(),/active wallet or request changed/);
    assert(await yes.isDisabled());
    assert.deepEqual(await page.evaluate(()=>window.decisions),[]);
    await page.goto(fixture+'popup.html?slow');
    await page.waitForFunction(()=>typeof window.completePreview==='function');
    assert.equal(await pending.locator('.approval-deadline').count(),2);
    assert.match(await pending.locator('.approval-deadline').first().innerText(),/expires in/);
    assert(await yes.first().isDisabled());
    await pending.getByRole('button',{name:'Decline'}).first().click();
    await pending.waitFor({state:'hidden'});
    await page.evaluate(async () => {
      window.completePreview();
      await new Promise(resolve=>requestAnimationFrame(resolve));
    });
    assert.equal(await pending.locator('button').count(),0);
    assert.deepEqual(await page.evaluate(()=>window.decisions),[POPUP_MESSAGES.CANCEL_APPROVAL]);
    console.log(name,'changed account blocked, slow preview and queue cancelled');
    const queue = async () => {
      await page.goto(fixture+'popup.html?queue');
      await pending.getByText('First fixture').waitFor();
    };
    const edit = action => page.evaluate(action => window.editQueue(action), action);
    const decisions = () => page.evaluate(() => window.decisions);
    await queue();
    await edit('change');
    await yes.click();
    await page.getByText(/account or request changed/i).first().waitFor();
    assert.deepEqual(await decisions(), []);
    await queue();
    await edit('replace');
    await yes.click();
    await page.getByText(/account or request changed/i).first().waitFor();
    assert.deepEqual(await decisions(), []);

    for (const change of ['change', 'replace']) {
      await queue();
      await page.evaluate(()=>{ document.getElementById('cov-preimage').value='fixture'; });
      await edit(change);
      await edit('notify');
      await pending.getByRole('alert').waitFor();
      assert.match(await pending.innerText(), /active wallet or request changed/);
      if (change==='change') assert.equal(await page.locator('#cov-preimage').inputValue(),'');
      assert(await yes.isDisabled());
      assert.deepEqual(await decisions(), []);
    }

    await queue();
    await edit('add');
    await edit('notify');
    await page.getByRole('status').filter({ hasText:/2 requests/ }).waitFor();
    const first = pending.getByRole('group', {name:/Sign a message.*isolated/});
    const second = pending.getByRole('group', {name:/Connection request.*second/});
    await first.getByText(/SHA256/).waitFor();
    await second.getByRole('button', {name:'Decline'}).waitFor();
    await first.getByRole('button', {name:'Sign this message'}).focus();
    await edit('remove');
    await page.evaluate(() => window.dispatchEvent(new Event('pageshow')));
    await first.waitFor({state:'hidden'});
    await page.waitForFunction(() => document.activeElement?.id === 'review-updates');
    await page.keyboard.press('Enter');
    assert.deepEqual(await decisions(), []);
    await second.getByRole('button', {name:'Decline'}).focus();
    await page.keyboard.press('Enter');
    await pending.waitFor({state:'hidden'});
    assert.deepEqual(await decisions(), [POPUP_MESSAGES.CANCEL_APPROVAL]);
    assert.equal(await page.evaluate(() => window.selected), 'later');

    await queue();
    await edit('expiry');
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.waitForFunction(() => !document.querySelector('#pending .primary:not(:disabled)'));
    assert.deepEqual(await decisions(), []);

    await queue();
    await edit('drop');
    await yes.click();
    await page.getByText(/approval outcome is unknown/).waitFor();
    assert.equal(await yes.isDisabled(), true);
    assert.deepEqual(await decisions(), [POPUP_MESSAGES.CONFIRM_MESSAGE]);

    await queue();
    await yes.evaluate(button => { button.click(); button.click(); });
    await pending.waitFor({state:'hidden'});
    assert.deepEqual(await decisions(), [POPUP_MESSAGES.CONFIRM_MESSAGE]);
    assert.equal(await page.evaluate(() => window.selected), 'review');
    console.log(name, 'isolated simultaneous requests, exact payload, expiry, keyboard and double-click passed');
    assert.deepEqual(issues,[]);
  } finally { await browser.close(); }
}
