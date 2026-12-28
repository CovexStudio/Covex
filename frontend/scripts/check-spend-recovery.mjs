// Run from frontend. The browser has no network access outside the in-memory
// test origin. Real signer, generated keys, synthetic coins and mocked relay.
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwind from '@tailwindcss/vite';
import { chromium, firefox, webkit } from 'playwright';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { checkActivityReceipt } from './check-spend-activity.mjs';

// Include the same cascade that ships in the application, including mobile
// wrapping rules. Missing the final phase stylesheet can mask or invent faults.
const styles = Array.from(readFileSync('src/main.jsx', 'utf8').matchAll(/^import ['"]\.\/([^'"]+\.css)['"]/gm),
  ([,path]) => `import '/src/${path}';`).join('\n');
const harness = `
import React from 'react';
import { createRoot } from 'react-dom/client';
${styles}
import { WalletContext } from '/src/components/WalletContext.jsx';
import { MemoryRouter } from 'react-router-dom';
import StudioManage, { SpendForm } from '/src/pages/StudioManage.jsx';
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
import { nodeRow, planRows } from '/src/lib/platform/__tests__/cosignNode.fixture.js';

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
let previousAnswer;
const wallet = { address, activeWalletId:'Covex', appNetwork:'mainnet',
  async signTransactionInputs(txJsonString, signInputs) {
    window.signatures++;
    return new Promise((resolve, reject) => {
      window.rejectRequest = () => reject(new Error('Signature declined'));
      window.returnPreviousAnswer = () => resolve(previousAnswer);
      window.approve = () => {
        const { signedJson } = signPsktWithKey({ privateKey, txJsonString, options:{signInputs} });
        verifyPlanSignatures({ txJsonString, signInputs, address, answer:signedJson });
        previousAnswer = signedJson;
        resolve(signedJson);
      };
    });
  }
};
window.fixtureCoins = [...planRows(plan), nodeRow(walletCoin.txid, 0, p2pkLock(xonly), walletCoin.amount)];
window.readCount = 0;
const readProject = { id:'1'.repeat(64), owner_xonly:'99'.repeat(32), listed_now:true, record:{ name:'Local coin check' } };
// The tracked parent is spent. The two remaining child outputs count towards
// the locked value but neither is a withdrawable parent in Studio Manage.
const parentCoin = { ...coin, project_id:readProject.id, covenant_id:'a'.repeat(64),
  address:window.fixtureCoins[0].address };
const childCoins = [
  { txid:'44'.repeat(32), index:1, address:parentCoin.address, value:40000001 },
  { txid:'55'.repeat(32), index:2, address:parentCoin.address, value:59999999 },
];
function readInstances(fault) {
  const children = { complete:true, checked_at:Math.floor(Date.now()/1000),
    count:2, sompi:'100000000', coins:childCoins };
  const snapshot = { ok:true, project:readProject.id, instances:[{ ...parentCoin, unspent:false }], children };
  if (fault === 'unavailable') return Response.json({ ok:false }, { status:502 });
  if (fault === 'subtotal-only') return Response.json({ instances:[], children:{ sompi:'100000000' } });
  if (fault === 'wrong-project') snapshot.project = '2'.repeat(64);
  if (fault === 'stale') children.checked_at -= 60;
  if (fault === 'incomplete') children.complete = false;
  if (fault === 'wrong-count') children.count = 1;
  if (fault === 'duplicate') {
    children.coins = [childCoins[0], childCoins[0]];
    children.sompi = '80000002';
  }
  if (fault === 'wrong-total') children.sompi = '100000001';
  return Response.json(snapshot);
}
window.fetch = async (url, opts = {}) => {
  if (location.pathname === '/studio/wallet-reads') {
    if (url.endsWith('/events/templates')) return Response.json({ templates:[] });
    if (url.includes('/platform/projects?owner=')) {
      if (!url.endsWith(encodeURIComponent(address))) return Response.json({ projects:[] });
      return Response.json({ projects:[readProject] });
    }
    if (url.endsWith('/platform/projects/'+readProject.id)) return Response.json({ project:readProject });
    if (url.endsWith('/platform/coins/'+parentCoin.covenant_id)) {
      return Response.json({ ok:true, coin:parentCoin, unspent:false });
    }
    if (url.endsWith('/address/'+encodeURIComponent(parentCoin.address)+'/utxos')) {
      const script = window.fixtureCoins[0].utxoEntry.scriptPublicKey.scriptPublicKey;
      return Response.json(childCoins.map(c => nodeRow(c.txid,c.index,script,c.value,parentCoin.covenant_id)));
    }
    if (url.endsWith('/platform/projects/'+readProject.id+'/instances')) {
      window.readCount++;
      return readInstances(window.readCount === 1 ? new URLSearchParams(location.search).get('fault') || 'unavailable' : null);
    }
    throw new Error('Unexpected dashboard request');
  }
  if (url.endsWith('/utxos')) {
    window.coinChecks = (window.coinChecks || 0) + 1;
    const rows = window.fixtureCoins;
    return Response.json(rows.filter(row => url.includes(encodeURIComponent(row.address)) && !(window.coinMissing && row.address === address) && !(window.lockMissing && row.address !== address)));
  }
  if (url.includes('/platform/pending?')) return Response.json({spends:[]});
  if (url.includes('/transactions/')) {
    const receipt = { transaction_id:window.txid, is_accepted:true };
    if (!window.indexReady) return Response.json(receipt);
    const {inputs,outputs} = window.submitted;
    return Response.json({ ...receipt,
      inputs:inputs.map((input,index)=>({ index,
        previous_outpoint_hash:input.previousOutpoint.transactionId,
        previous_outpoint_index:input.previousOutpoint.index,
        signature_script:input.signatureScript })),
      outputs:outputs.map((output,index)=>({ index, amount:output.amount,
        script_public_key:output.scriptPublicKey.scriptPublicKey })),
    });
  }
  if (!url.endsWith('/covenant/broadcast')) throw new Error('Unexpected request in test');
  const body = JSON.parse(opts.body);
  window.posted.push(body.check_only === true ? 'check' : 'send');
  const {check_only: checkOnly, ...intent} = body;
  if (checkOnly) {
    if (window.denyCheck) return Response.json({ checked:true, may_submit:false, accepted:false,
      submitted:false, error:'The previous output is unavailable.' }, {status:200});
    window.checked = JSON.stringify(intent);
    return Response.json({ checked:true, may_submit:true, accepted:false, submitted:false });
  }
  window.matchesCheck = window.checked === JSON.stringify(intent);
  window.txid = transactionIdFor(body);
  window.submitted = body.transaction;
  if (window.uncertain) {
    await window.recordAcceptance({ address, signer:xonly, id:window.txid,
      inputs:body.transaction.inputs.map(({previousOutpoint:p})=>({
        previous_outpoint_hash:p.transactionId, previous_outpoint_index:p.index })),
    });
    throw new Error('Lost network response');
  }
  return Response.json({ submitted:true, accepted:true, transaction_id:transactionIdFor(body) });
};
const root = createRoot(document.getElementById('root'));
window.renderSession = (overrides = {}) => {
  const session = { ...wallet, ...overrides };
  if (location.pathname === '/studio/wallet-reads') {
    root.render(React.createElement(MemoryRouter, null, React.createElement(WalletContext.Provider, { value:session }, React.createElement(StudioManage))));
    return;
  }
  root.render(location.pathname === '/cosign' ? React.createElement(WalletContext.Provider, { value:session }, React.createElement(Cosign)) :
    React.createElement('main',{ className:'dk-page me-page' },React.createElement(SpendForm, {
      coin, me: { address, xonly }, wallet:session, project: { record: { name:'Local test' } }, contract })));
};
window.renderSession();
`;
const sizes = [[320,568],[360,720],[375,667],[390,844],[393,852],[412,915],[430,932],[568,320],[844,390],[768,1024],[1024,768],[1280,720],[1440,900],[1920,1080]];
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
    for (const [path, width] of [['/studio/wallet-reads', 375], ['/studio/manage', 320], ['/cosign', 390], ['/studio/manage', 1440]]) {
      const page = await browser.newPage({ serviceWorkers:'block', viewport:{ width, height:width < 400 ? 640 : 900 }, hasTouch: width < 400 });
      const issues = [];
      const accepted = [];
      await page.exposeFunction('recordAcceptance', record => { accepted.push(record); });
      await page.context().routeWebSocket('**/*', socket => socket.close());
      page.setDefaultTimeout(6000);
      page.on('pageerror', e => { issues.push(e.message); console.error(e.message.slice(0,120)); });
      page.on('popup', () => issues.push('Unexpected handoff'));
      await page.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.origin === 'https://review.test' && route.request().method() === 'GET') {
          if (url.pathname === path) return route.fulfill({ contentType:'text/html', body:html });
          if (/^\/fonts\/[\w-]+\.woff2$/.test(url.pathname)) {
            return route.fulfill({ path:'public'+url.pathname });
          }
          const asset = assets.get(url.pathname);
          if (asset) return route.fulfill({ contentType:asset.type === 'chunk' ? 'text/javascript':'text/css', body:asset.code || asset.source });
        }
        issues.push('Unexpected network request');
        return route.abort();
      });
      const shot = async stage => {
        if (dir && name === 'chromium') {
          await page.evaluate(() => document.fonts.ready);
          await page.screenshot({path:dir+'/signing-'+width+'-'+stage+'.png'});
        }
      };
      const click = label => page.getByRole('button',{name:label,exact:true}).click();
      const start = path === '/cosign' ? 'Sign in Covex Wallet' : 'Sign and send';
      const approve = path === '/cosign' ? 'Continue to wallet' : 'Sign and submit';
      const original = 'https://review.test'+path+'?view=coin';
      await page.goto(original);
      if (path === '/studio/wallet-reads') {
        const locked = page.getByTestId('manage-event-locked');
        for (const fault of ['unavailable','subtotal-only','wrong-project','stale','incomplete','wrong-count','duplicate','wrong-total']) {
          if (fault !== 'unavailable') await page.goto(original+'&fault='+fault);
          await page.getByText(/Some coins could not be checked/).waitFor();
          assert.match(await locked.innerText(),/Balance unavailable/,fault);
          assert.equal(await page.getByText(/No coin of this event holds KAS/).count(),0);
          assert.equal(await page.getByText(/This event holds KAS/).count(),0);
          assert.equal(await page.getByRole('button',{name:'Close and withdraw'}).count(),0);
          assert.equal(await page.evaluate(() => window.readCount),1);
          if (fault === 'subtotal-only') await shot('unavailable');
          await click('Retry coin check');
          await page.getByText(/This event holds KAS, but no coin is available/).waitFor();
          assert.match(await locked.innerText(),/1(?:\.0+)? KAS/);
          assert.equal(await locked.getByText('1 KAS',{exact:true}).getAttribute('title'),'Includes 1 KAS in child outputs');
          assert.equal(await page.getByText(/no coin holds KAS/).count(),0);
          assert.equal(await page.getByText(/Some coins could not be checked/).count(),0);
          assert.equal(await page.getByRole('button',{name:'Close and withdraw'}).count(),0);
          assert.equal(await page.evaluate(() => window.readCount),2);
          assert.equal(await page.evaluate(() => window.signatures),0);
          assert.deepEqual(await page.evaluate(() => window.posted),[]);
          if (fault === 'subtotal-only') await shot('recovered');
          console.log(name,path,fault,'retry passed');
        }
        await page.evaluate(() => window.renderSession({ address:'' }));
        const account = page.getByTestId('connected-account');
        await account.getByRole('button',{name:'Connect Covex Wallet',exact:true}).waitFor();
        assert.equal(await account.getAttribute('data-state'),'none');
        assert.equal(await page.getByRole('button',{name:/Connect Covex Wallet/i}).count(),1);
        assert.equal(await page.getByTestId('connected-account-key').count(),0);
        assert.equal(await page.getByTestId('connected-account-switch').count(),0);
        assert.equal(await page.getByTestId('manage-event').count(),0);
        assert.equal(await page.evaluate(() => window.signatures),0);
        assert.deepEqual(issues,[]);
        console.log(name,path,width,'passed');
        await page.close();
        continue;
      }
      if (path === '/cosign') {
        const open = async partial => {
          await page.getByRole('textbox',{name:'Link or code'}).fill(partial);
          await click('Open');
        };
        const exchange = () => page.getByText('Exchange signing files',{exact:true}).click();
        const download = async label => {
          const [file] = await Promise.all([page.waitForEvent('download'), click(label)]);
          const data = readFileSync(await file.path(), 'utf8');
          await file.delete();
          return data;
        };
        const importReply = async contents => {
          const [dialog] = await Promise.all([page.waitForEvent('filechooser'), click('Import signature reply')]);
          await dialog.setFiles({ name:'reply.json', mimeType:'application/json', buffer:Buffer.from(contents) });
        };
        const originalFile = await page.evaluate(()=>window.partial);
        const originalCoins = await page.evaluate(()=>window.fixtureCoins);
        await open(originalFile);
        await exchange();
        await page.getByText('Wallet input 2, Schnorr ALL.', { exact:true }).waitFor();
        for (const size of [320, 1440, width]) {
          await page.setViewportSize({ width:size, height:size < 400 ? 640 : 900 });
          await page.getByText('Exchange signing files',{exact:true}).evaluate(el => el.scrollIntoView({ block:'start' }));
          await shot('exchange-' + size);
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),true);
        }
        const request = JSON.parse(await download('Save signing request'));
        assert.equal(request.id === JSON.parse(originalFile).id, true);
        assert.deepEqual(request.options.signInputs.map(s => s.index), [0,1]);
        assert.equal(await page.evaluate(()=>window.signatures === 0 && window.coinChecks >= 2), true);
        await click(start);
        await page.getByRole('dialog').getByText(/Wallet input 2, Schnorr ALL/).waitFor();
        await click(approve);
        await page.waitForFunction(()=>window.signatures === 1);
        await page.evaluate(()=>window.approve());
        const reply = await download('Save signature reply');
        assert.equal(JSON.parse(reply).id === request.id, true);
        // Reopening the sender's file under a different ephemeral wallet
        // must not send a signature request or upload the reply.
        await page.reload();
        await page.evaluate(coins=>{ window.fixtureCoins = coins; }, originalCoins);
        await open(originalFile);
        await exchange();
        await importReply(JSON.stringify({ ...JSON.parse(reply), id:'0'.repeat(64) }));
        await page.getByText(/reply belongs to a different spend/).waitFor();
        await importReply(reply);
        await page.getByText(/Reply verified on this device/).waitFor();
        await page.getByRole('button',{name:'Send to Kaspa',exact:true}).waitFor();
        assert.equal(await page.evaluate(() => !window.signatures && !window.coinChecks && !window.posted.length), true);
        assert.equal(page.url(),original);
        // Replay the complete imported file. A refusal must remain a visible
        // check result, with neither a paid receipt nor a second request.
        await page.evaluate(()=>{ window.denyCheck = true; });
        await click('Check without sending');
        await page.getByRole('alert').filter({hasText:'The previous output is unavailable.'}).waitFor();
        assert.equal(await page.locator('.cv-spend-status').count(),0);
        assert.equal(await page.getByText(/accepted|pending confirmation/i).count(),0);
        assert.deepEqual(await page.evaluate(()=>window.posted),['check']);
        assert.deepEqual(await page.evaluate(()=>JSON.parse(localStorage.getItem('covex.mainnet.outpoints.v2') || '[]')),[]);
        await shot('check-refused');
        await page.evaluate(()=>{ window.denyCheck = false; });
        await click('Check without sending');
        await page.getByText(/The engine accepted this spend. Nothing was sent/).waitFor();
        assert.deepEqual(await page.evaluate(()=>window.posted),['check','check']);
        assert.equal(await page.evaluate(()=>window.signatures),0);
        assert.equal(await page.getByRole('alert').count(),0);
        assert.equal(await page.locator('.cv-spend-status').count(),0);
        console.log(name, 'A5a · HTTP 200 refusal on a complete imported file, reason visible, zero sends or paid receipts');
        await page.reload();
        await open(await page.evaluate(()=>window.partial));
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
        const recipient = page.getByLabel('Output 1 goes to');
        await recipient.fill('aa20' + '99'.repeat(32) + '87');
        await click(start);
        await page.getByRole('note').getByText(/Script outputs can lock funds/).waitFor();
        await shot('script');
        await page.keyboard.press('Escape');
        await page.getByRole('alert').waitFor();
        assert.equal(await page.evaluate(()=>window.signatures),0);
        await click('Reset');
        await recipient.fill('me');
        // A wallet network switch invalidates the displayed review even
        // before any provider prompt opens. It must not be possible to sign
        // on that network or resume the invalidated prompt when returning.
        await click(start);
        await page.getByRole('dialog').waitFor();
        await page.evaluate(() => window.renderSession({ networkMismatch:{ wallet:'testnet-10', app:'mainnet' } }));
        await page.getByRole('dialog').waitFor({ state:'detached' });
        await click(start);
        await page.getByText(/Switch Covex and your wallet to Kaspa mainnet/).waitFor();
        assert.equal(await page.evaluate(() => window.signatures),0);
        await page.evaluate(() => window.renderSession());
        await page.getByRole('alert').waitFor({ state:'detached' });
      }
      if (path === '/studio/manage') {
        await page.evaluate(() => { window.lockMissing = true; });
        await click(start);
        await page.getByText(/Could not match input 1 to an unspent coin/).waitFor();
        assert.equal(await page.getByRole('dialog').count(),0);
        assert.equal(await page.evaluate(() => window.signatures),0);
        assert.deepEqual(await page.evaluate(() => window.posted),[]);
        await page.evaluate(() => { window.lockMissing = false; });
        await click('Reset');
      }
      await click(start);
      const dialog = page.getByRole('dialog');
      await dialog.waitFor();
      assert.equal(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1),true);
      await shot('review');
      if (path === '/cosign') await dialog.getByRole('note').getByText(/Verify the rules and arguments/).waitFor();
      const signer = dialog.locator('details').first();
      await signer.locator('summary').click();
      assert(await signer.locator('code').evaluate(el=>el.innerText.startsWith('kaspa:')));
      const originalSize = page.viewportSize();
      if (width !== 1440) {
        for (const [w,h] of sizes) {
          await page.setViewportSize({width:w,height:h});
          assert(await dialog.evaluate(el => {
            const scroll = el.querySelector('.cv-spend-scroll');
            return scroll.clientHeight > 64 && scroll.scrollWidth <= scroll.clientWidth + 1 &&
              [...el.querySelectorAll('.cv-spend-actions button')].every(button => {
                const b = button.getBoundingClientRect();
                return b.height >= 44 && b.left >= 0 && b.right <= innerWidth+1 && b.bottom <= innerHeight+1 &&
                  button.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2));
              });
          }), name + ' approval controls at '+w);
        }
        await page.setViewportSize(originalSize);
      }
      await page.keyboard.press('Escape');
      await page.getByRole('alert').waitFor();
      assert.equal(await page.evaluate(()=>window.signatures),0);
      if (path === '/cosign') {
        await click('Retry Sign');
        await dialog.waitFor();
        await page.evaluate(() => history.replaceState(null, '', '#changed-route'));
        await click(approve);
        await page.getByText('The active page changed. Review the spend again.').waitFor();
        assert.equal(await page.evaluate(()=>window.signatures),0);
        await page.evaluate(url => history.replaceState(null, '', url), original);
        await page.evaluate(() => { window.coinMissing = true; });
        await click('Retry Sign');
        await click(approve);
        await page.getByText(/Could not match input 2 to an unspent coin/).waitFor();
        assert.equal(await page.evaluate(()=>window.signatures),0);
        await page.evaluate(() => { window.coinMissing = false; });
      }
      const revised = width === 1440;
      if (revised) await page.getByLabel('Output 1 goes to').fill('2a'.repeat(32));
      await click('Retry Sign');
      await click(approve);
      await page.waitForFunction(()=>window.signatures === 1);
      await click('Cancel');
      if (revised) {
        const amount = page.getByLabel('Output 1 KAS');
        assert.equal(await amount.inputValue(),'0.68');
        await amount.fill('0.67999999');
        await click('Retry Sign');
        await dialog.waitFor();
        await page.evaluate(()=>window.approve()); // Late answer to the withdrawn prompt.
        assert.equal(await page.evaluate(()=>window.signatures),1);
        assert.deepEqual(await page.evaluate(()=>window.posted),[]);
        assert.match(await dialog.locator('summary').first().innerText(),/^0\.67999999 KAS to /);
        await dialog.getByRole('note').getByText(/Output 1 changed from 0\.68 KAS to 0\.67999999 KAS/).waitFor();
        const notice = dialog.getByRole('note');
        assert.equal(await dialog.getAttribute('aria-describedby'), await notice.getAttribute('id'));
        await shot('revised');
        await page.setViewportSize({width:320,height:568});
        assert(await notice.evaluate(el=>el.clientWidth > 0 && el.scrollWidth <= el.clientWidth + 1));
        await shot('revised-small');
        await page.setViewportSize(originalSize);
        await click(approve);
        await page.waitForFunction(()=>window.signatures === 2);
        // Also challenge the new prompt with the old wallet answer.
        await page.evaluate(()=>window.returnPreviousAnswer());
        await page.getByRole('alert').filter({hasText:'Wallet returned a different transaction.'}).waitFor();
        assert.deepEqual(await page.evaluate(()=>window.posted),[]);
        assert.equal(await page.locator('.cv-spend-status').count(),0);
        await amount.fill('0.68');
        await page.getByLabel('Output 1 goes to').fill('me');
        console.log(name, 'D1a · one-sompi change disclosed, late and reused approvals cannot submit');
      } else {
        await page.evaluate(()=>window.approve());
      }
      await click('Retry Sign');
      await click(approve);
      await page.waitForFunction(n=>window.signatures === n, revised ? 3 : 2);
      await page.evaluate(()=>window.rejectRequest());
      await page.getByText('Signature declined').waitFor();
      await shot('rejected');
      assert.deepEqual(await page.evaluate(()=>window.posted),[]);
      if (width === 1440) {
        await click(start);
        await click(approve);
        await page.waitForFunction(()=>window.signatures === 4);
        await page.evaluate(() => window.renderSession({ activeWalletId:'CovexWeb' }));
        await page.getByRole('button',{name:start,exact:true,disabled:false}).waitFor();
        await page.evaluate(() => { window.renderSession(); window.approve(); });
        await page.waitForFunction(() => document.querySelector('fieldset')?.disabled === false);
        assert.deepEqual(await page.evaluate(()=>window.posted),[]);
        await page.getByLabel('Output 1 KAS').fill('0.67999999');
        await click('Check, nothing is sent');
        await dialog.waitFor();
        assert.equal(await dialog.getByText(/Output 1 changed/).count(),0);
        await click('Sign for check');
        await page.waitForFunction(()=>window.signatures === 5);
        await page.evaluate(()=>window.approve());
        await page.getByText(/The engine accepted/).waitFor();
        assert.deepEqual(await page.evaluate(()=>window.posted),['check']);
        await page.getByLabel('Output 1 KAS').fill('0.68');
      }
      await click(start);
      await click(approve);
      await page.waitForFunction(count=>window.signatures === count,width === 1440 ? 6 : 3);
      await page.evaluate(lose=>{ window.uncertain = lose;window.approve(); },width===320);
      if (path === '/cosign') {
        await click('Check without sending');
        await page.getByText(/The engine accepted this spend. Nothing was sent/).waitFor();
        assert.deepEqual(await page.evaluate(()=>window.posted),['check']);
        assert.equal(await page.locator('.cv-spend-status').count(),0);
        const beforeSend = await page.evaluate(() => window.coinChecks);
        await click('Send to Kaspa');
        await dialog.waitFor();
        assert.deepEqual(await page.evaluate(()=>window.posted),['check']);
        await dialog.getByRole('button',{name:'Send to Kaspa'}).click();
        await page.waitForFunction(n => window.coinChecks >= n+2, beforeSend);
      }
      await page.getByRole('button',{name:'Check confirmation'}).waitFor();
      await page.getByText(width===320 ? /Submission is uncertain/ : /Confirmation is pending/).waitFor();
      if (path === '/cosign') {
        assert.deepEqual(await page.evaluate(()=>window.posted),['check','send']);
        assert.equal(await page.evaluate(()=>window.matchesCheck),true);
        console.log(name, 'D1b · complete co-sign check sent nothing, separate approval dispatched identical bytes once');
      }
      const status = page.locator('.cv-spend-status');
      // Both a lost reply and explicit acceptance lock the original review.
      // Another wallet must neither see that receipt nor clear it on return.
      await page.evaluate(() => window.renderSession({ activeWalletId:'CovexWeb' }));
      await status.waitFor({ state:'detached' });
      await page.evaluate(() => window.renderSession());
      await page.getByText(width===320 ? /Submission is uncertain/ : /Confirmation is pending/).waitFor();
      assert.equal(await page.getByRole('button',{name:start,exact:true,disabled:false}).count(),0);
      assert.equal(await page.evaluate(()=>window.posted.filter(x=>x==='send').length),1);
      await status.evaluate(el => el.scrollIntoView({block:'center'}));
      if (width === 320) {
        assert.match(await status.getByRole('alert').innerText(),/Submission is uncertain/);
        assert.equal(await page.getByRole('button',{name:'Retry Sign'}).count(),0);
      }
      assert(await status.evaluate(el => {
        const bounds = el.getBoundingClientRect();
        const copy = el.querySelector('.cvx-id-copy').getBoundingClientRect();
        const message = el.querySelector('p').getBoundingClientRect();
        const check = el.querySelector('.cs-btn').getBoundingClientRect();
        const separate = copy.bottom <= check.top || copy.right <= check.left;
        return copy.height >= 44 && copy.width >= 44 && copy.top >= message.bottom && separate &&
          bounds.left >= -1 && bounds.right <= innerWidth+1 && el.scrollWidth <= el.clientWidth+1;
      }), name + ' status at '+width);
      await shot('submitted');
      // An incomplete index record must keep the original receipt locked.
      await click('Check confirmation');
      await page.getByText(/Confirmation unavailable/).waitFor();
      assert.equal(await page.getByRole('button',{name:start,exact:true,disabled:false}).count(),0);
      await page.evaluate(() => { window.indexReady = true; });
      await click('Check confirmation');
      await page.getByText(/index reports this transaction accepted on chain/).waitFor();
      assert.equal(await page.getByText(/Submission is uncertain|Confirmation is pending/).count(),0);
      await shot('confirmed');
      assert.equal(await page.getByRole('button',{name:'Retry Sign'}).count(),0);
      assert.equal(await page.evaluate(()=>window.posted.filter(x=>x==='send').length),1);
      assert.equal(page.url(),original);
      if (width === 320) {
        assert.equal(accepted.length,1);
        if (process.env.COVEX_TEST_SITE_DIST) {
          await checkActivityReceipt(page,process.env.COVEX_TEST_SITE_DIST,accepted[0],issues);
          assert.equal(accepted.length,1);
        } else console.log('A5b Activity reload omitted. Set COVEX_TEST_SITE_DIST to a built preview.');
      }
      assert.deepEqual(issues,[]);
      console.log(name,path,width,'passed');
      await page.close();
    }
  } finally { await browser.close(); }
}
