// Run from frontend. The browser has no network access outside the in-memory
// test origin. Real signer, generated keys, synthetic coins and mocked relay.
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwind from '@tailwindcss/vite';
import { chromium, firefox, webkit } from 'playwright';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';

const harness = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import '/src/index.css';
import '/src/styles/covex-ds.css';
import { WalletContext } from '/src/components/WalletContext.jsx';
import { SpendForm } from '/src/pages/StudioManage.jsx';
import Cosign from '/src/pages/CosignPage.jsx';
import { schnorr } from '@noble/curves/secp256k1';
import { encodeKaspaAddress } from '/src/lib/multiparty/kaspaAddress.js';
import { signPsktWithKey } from '/src/wallet/ext/signPskt.js';
import { verifyPlanSignatures } from '/src/lib/verifyPlanSignatures.js';
import { transactionIdFor } from '/src/wallet/core/broadcast.js';
import { tableContract } from '/src/lib/tableCoins.js';
import fx from '/src/lib/__tests__/tableCoins.fixture.json';
import { planInput, planOutput, p2pkLock } from '/src/lib/platform/covenantKit.js';
import { cleanPlan, chooseFunding, walletRequest } from '/src/lib/platform/txSign.js';
import { buildPartial } from '/src/lib/platform/partialSpend.js';

const privateKey = schnorr.utils.randomPrivateKey();
const pub = schnorr.getPublicKey(privateKey);
const xonly = Array.from(pub, i => i.toString(16).padStart(2,'0')).join('');
const address = encodeKaspaAddress(pub);
const contract = tableContract(fx.family_open);
const coin = { txid: '22'.repeat(32), index: 0, value: '70000000', daa_score: '5',
  contract: 'ChessOpen', redeem_hex: fx.template.instances.waiting[0].current_coin.redeem_hex };
const walletCoin = { txid: '33'.repeat(32), index: 0, amount: 200000000n, daa: '5', address };
const plan = cleanPlan({ inputs: [planInput(contract, coin, 'cancel', {}, { signer:xonly, budget:40 })],
  outputs:[planOutput(p2pkLock(xonly),68000000n)] },xonly);
const funding = chooseFunding(plan,[walletCoin]);
const request = walletRequest(plan,funding,xonly);
window.partial = JSON.stringify(buildPartial({ plan, request, funding, madeBy:xonly, walletAddress:address }));
window.posted = [];
window.signatures = 0;
const wallet = { address, activeWalletId:'Covex', appNetwork:'mainnet',
  async signTransactionInputs(txJsonString, signInputs) {
    window.signatures++;
    return new Promise((resolve, reject) => {
      window.rejectRequest = () => reject(new Error('Signature declined'));
      window.approve = () => {
        const { signedJson } = signPsktWithKey({ privateKey, txJsonString, options:{signInputs} });
        verifyPlanSignatures({ txJsonString, signInputs, address, answer:signedJson });
        resolve(signedJson);
      };
    });
  }
};
window.fetch = async (url, opts = {}) => {
  if (url.endsWith('/utxos')) return Response.json([{ address, outpoint: { transactionId:walletCoin.txid, index:0 },
    utxoEntry: { amount:String(walletCoin.amount), blockDaaScore:'5', scriptPublicKey:p2pkLock(xonly) } }]);
  if (url.includes('/platform/pending?')) return Response.json({spends:[]});
  if (url.includes('/transactions/')) return Response.json({ transaction_id:window.txid, is_accepted:true });
  if (!url.endsWith('/covenant/broadcast')) throw new Error('Unexpected request in test');
  const body = JSON.parse(opts.body);
  window.posted.push(body.check_only === true ? 'check' : 'send');
  if (body.check_only) return Response.json({ checked:true, may_submit:true, accepted:false, submitted:false });
  window.txid = transactionIdFor(body);
  if (window.uncertain) throw new Error('Lost network response');
  return Response.json({ submitted:true, accepted:true, transaction_id:transactionIdFor(body) });
};
createRoot(document.getElementById('root')).render(location.pathname === '/cosign' ? React.createElement(WalletContext.Provider, { value:wallet }, React.createElement(Cosign)) :
  React.createElement('main',{ className:'dk-page me-page' },React.createElement(SpendForm, {
    coin, me: { address, xonly }, wallet, project: { record: { name:'Local test' } }, contract })));
`;
const dir = process.env.COVEX_REVIEW_DIR;
if (dir) mkdirSync(dir, { recursive: true, mode: 0o700 });
const result = await build({ configFile: false, publicDir:false, logLevel:'error',
  plugins: [react(), tailwind(), {
    name: 'review-fixtures',
    resolveId(id) {
      if (id === 'review-test') return '/review-test.jsx';
    },
    load(id) {
      if (id === '/review-test.jsx') return harness;
    }
  }], build:{ write:false, rollupOptions:{ input:'review-test' } } });
const assets = new Map(result.output.map(f => ['/' + f.fileName, f]));
const entry = result.output.find(f => f.isEntry);
const css = result.output.filter(f=>f.fileName.endsWith('.css')).map(f=>'<link rel="stylesheet" href="/'+f.fileName+'">').join('');
const html = '<!doctype html><html data-cx-chrome="1"><meta name="viewport" content="width=device-width,initial-scale=1">'+css+'<div id="root"></div><script type="module" src="/'+entry.fileName+'"></script>';
const engines = { chromium, firefox, webkit };
for (const name of (process.argv.length > 2 ? process.argv.slice(2) : ['chromium'])) {
  const browser = await engines[name].launch({ executablePath: name === 'webkit' ? process.env.WEBKIT_EXECUTABLE_PATH : undefined });
  try {
    for (const [path, width] of [['/studio/manage', 320], ['/cosign', 390], ['/studio/manage', 1440]]) {
      const page = await browser.newPage({ viewport:{ width, height:width < 400 ? 640 : 900 }, hasTouch: width < 400 });
      const issues = [];
      page.setDefaultTimeout(6000);
      page.on('pageerror', e => { issues.push(e.message); console.error(e.message.slice(0,120)); });
      page.on('popup', () => issues.push('Unexpected handoff'));
      await page.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.origin === 'https://review.test' && route.request().method() === 'GET') {
          if (url.pathname === path) return route.fulfill({ contentType:'text/html', body:html });
          const asset = assets.get(url.pathname);
          if (asset) return route.fulfill({ contentType:asset.type === 'chunk' ? 'text/javascript':'text/css', body:asset.code || asset.source });
        }
        issues.push('Unexpected network request');
        return route.abort();
      });
      const shot = async stage => {
        if (dir && name === 'chromium') await page.screenshot({path:dir+'/signing-'+width+'-'+stage+'.png'});
      };
      const click = label => page.getByRole('button',{name:label,exact:true}).click();
      const start = path === '/cosign' ? 'Sign in Covex Wallet' : 'Sign and send';
      const approve = path === '/cosign' ? 'Continue to wallet' : 'Sign and submit';
      const original = 'https://review.test'+path+'?view=coin';
      await page.goto(original);
      if (path === '/cosign') {
        await page.getByRole('textbox',{name:'Link or code'}).fill(await page.evaluate(()=>window.partial));
        await click('Open');
      } else if (width === 1440) {
        const amount = page.getByLabel('Output 1 KAS');
        const originalAmount = await amount.inputValue();
        await amount.fill('0.1');
        await click(start);
        await page.getByText(/of unallocated value/).waitFor();
        await click('Reset');
        assert.equal(await amount.inputValue(),'0.1');
        assert.equal(await page.evaluate(()=>window.signatures),0);
        await amount.fill(originalAmount);
      }
      await click(start);
      const dialog = page.getByRole('dialog');
      await dialog.waitFor();
      assert.equal(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1),true);
      await shot('review');
      await page.keyboard.press('Escape');
      await page.getByRole('alert').waitFor();
      assert.equal(await page.evaluate(()=>window.signatures),0);
      await click('Retry Sign');
      await click(approve);
      await page.waitForFunction(()=>window.signatures === 1);
      await click('Cancel');
      await page.evaluate(()=>window.approve());
      await click('Retry Sign');
      await click(approve);
      await page.waitForFunction(()=>window.signatures === 2);
      await page.evaluate(()=>window.rejectRequest());
      await page.getByText('Signature declined').waitFor();
      await shot('rejected');
      assert.deepEqual(await page.evaluate(()=>window.posted),[]);
      if (width === 1440) {
        await click('Check, nothing is sent');
        await click('Sign for check');
        await page.waitForFunction(()=>window.signatures === 3);
        await page.evaluate(()=>window.approve());
        await page.getByText(/The engine accepted/).waitFor();
        assert.deepEqual(await page.evaluate(()=>window.posted),['check']);
      }
      await click(start);
      await click(approve);
      await page.waitForFunction(count=>window.signatures === count,width === 1440 ? 4 : 3);
      await page.evaluate(lose=>{ window.uncertain = lose;window.approve(); },width===320);
      if (path === '/cosign') {
        await click('Send to Kaspa');
        await dialog.getByRole('button',{name:'Send to Kaspa'}).click();
      }
      await page.getByRole('button',{name:'Check confirmation'}).waitFor();
      await page.getByText(width===320 ? /Submission is uncertain/ : /Confirmation is pending/).waitFor();
      await shot('submitted');
      await click('Check confirmation');
      await page.getByText(/index reports this transaction accepted on chain/).waitFor();
      assert.equal(await page.getByRole('button',{name:'Retry Sign'}).count(),0);
      assert.equal(await page.evaluate(()=>window.posted.filter(x=>x==='send').length),1);
      assert.equal(page.url(),original);
      assert.deepEqual(issues,[]);
      console.log(name,path,width,'passed');
      await page.close();
    }
  } finally { await browser.close(); }
}
