// Node 22.15+ and a local Vite build. No live wallet, origin, provider or RPC.
// Example from frontend/ in a network namespace with no external interfaces
//   COVEX_PROJECT_BUILD=../preview node scripts/check-project-actions.mjs
import { expectCodeView } from './studio-open.mjs';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {readFile, mkdir, realpath, stat} from 'node:fs/promises';
import {resolve, sep, extname} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {chromium, firefox, webkit, devices} from 'playwright';
import {schnorr} from '@noble/curves/secp256k1';
import {createCovexProvider} from '../src/wallet/ext/providerShape.js';
import {PAGE_MESSAGES, PROVIDER_EVENTS} from '../src/wallet/ext/messages.js';
import {encodeKaspaAddress} from '../src/lib/multiparty/kaspaAddress.js';
import {TERMS_ACCEPTED_KEY} from '../src/lib/legalGate.js';
import {transactionIdFor} from '../src/wallet/core/broadcast.js';

// Resolve the project's extensionless JS import and Vite JSON modules in Node.
// Only the test process holds the generated key. No secret goes into the page.
const hook = registerHooks({resolve(id, context, next) {
  if (id.startsWith('.') && id.endsWith('.json')) return {...next(id, context), importAttributes:{type:'json'}};
  try {return next(id, context);}
  catch (e) {
    if (e.code !== 'ERR_MODULE_NOT_FOUND' || !id.startsWith('.') || extname(id)) throw e;
    return next(id + '.js', context);
  }
}});
const {signPsktWithKey} = await import('../src/wallet/ext/signPskt.js');
const {plannedTrace,plannedContext} = await import('../src/lib/plannedReplay.js');
const {example} = await import('../src/lib/logicProject.js');
const {buildProjectFunding} = await import('../src/lib/logicFunding.js');
const {buildProjectSpend, assembleSpend} = await import('../src/lib/logicSpend.js');
const {genesisBroadcastBodyFor, kasText} = await import('../src/lib/claim/genesisPlan.js');
hook.deregister();

const root = await realpath(process.env.COVEX_PROJECT_BUILD || 'dist');
const report = process.env.COVEX_REPORTS;
if (report) await mkdir(report,{recursive:true, mode:0o700});
const origin = 'https://covex.studio';
const types = {'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json','.woff2':'font/woff2','.wasm':'application/wasm','.svg':'image/svg+xml','.png':'image/png','.webp':'image/webp','.ico':'image/x-icon'};
const network = 'mainnet'; // wire label only, all HTTP(S) and sockets intercepted below
const hex = b => Buffer.from(b).toString('hex');
const coin = (address, transactionId, index, amount, scriptPublicKey) => ({
  address, outpoint:{transactionId,index},
  utxoEntry:{amount, blockDaaScore:'700000100',isCoinbase:false,scriptPublicKey:{version:0,scriptPublicKey}},
});

async function exercise(browser, engine, phone) {
  const size = phone ? 390 : 1440;
  const context = await browser.newContext({
    reducedMotion:'reduce', viewport:{width:size,height:phone ? 844 : 960},
    ...(phone ? {hasTouch:true, isMobile:engine!=='firefox', userAgent:devices['iPhone 13'].userAgent} : {}),
  });
  const errors = [];
  const privateKey = schnorr.utils.randomPrivateKey();
  const pub = schnorr.getPublicKey(privateKey), xonly = hex(pub);
  const address = encodeKaspaAddress(pub);
  const recipient = encodeKaspaAddress(schnorr.getPublicKey(schnorr.utils.randomPrivateKey()));
  const project = example('savings',network);
  project.actors[0].publicKey = address;
  const amount = '1.23456789';
  const funds = coin(address, 'f8'.repeat(32), 7, '200000000', '20'+xonly+'ac');
  const plan = buildProjectFunding({project,network,amount,xonly,coins:[{
    txid:funds.outpoint.transactionId,index:7,address,amount:200000000n,daa:funds.utxoEntry.blockDaaScore,
  }]});
  let expected = plan, signedBody, lastChecked, utxo, approval, permitSend = false;
  let checks = 0, sends = 0, requests = 0, scenarios = 0, walletLookups = 0;
  const approve = async (choice = 'sign') => {
    const pending = approval;
    assert.ok(pending, 'Expected exactly one explicit wallet approval');
    approval = null;
    if (choice === 'reject') return pending.reject(new Error('Fixture user rejected this request.'));
    const answer = signPsktWithKey({...pending.request,privateKey});
    if (choice === 'corrupt') answer.signatures[0].signatureHex = '00'.repeat(64);
    if (choice === 'sign') {
      signedBody = expected === plan ? genesisBroadcastBodyFor(plan, answer, {checkOnly:true,address})
        : assembleSpend(expected,{a:answer.signatures[0].signatureHex});
    }
    pending.resolve(answer);
  };
  try {
    context.setDefaultTimeout(7500);
    context.on('page', p => p.on('pageerror', e => errors.push(e.name+' '+e.message.slice(0,120))));
    await context.routeWebSocket('**/*', socket => socket.close());
    await context.route('**/*', async route => {
      const req = route.request(), url = new URL(req.url()), path = decodeURIComponent(url.pathname);
      const reply = (json,status=200) => route.fulfill({status,json});
      try {
        if (url.origin !== origin) {
          if (req.method() !== 'GET' || path.endsWith('/utxos')) errors.push('Unexpected third-party request');
          return route.abort('blockedbyclient');
        }
        if (req.method()==='POST' && path==='/api/script/scenario') {
          const scenario = req.postDataJSON();
          assert.equal(scenario.lock, '700000000');
          assert(!scenario.redeem.includes(xonly),'Rehearsal must use a temporary key');
          scenarios++;
          assert.equal(scenario.amount,'123456789');
          assert.equal(scenario.context,plannedContext);
          assert.equal(scenario.value,plan.exits[0].value);
          assert.equal(scenario.budget,plan.exits[0].budget);
          assert.equal(scenario.witness.slice(0,2),'41');
          return reply({context:plannedContext,broadcast:false,result:'accepted',missing:'rejected',
            trace:plannedTrace(scenario),missing_trace:plannedTrace(scenario,true)});
        }
        if (req.method()==='GET' && path==='/api/address/'+address+'/utxos') {
          walletLookups++;
          return reply([funds]);
        }
        if (req.method()==='GET' && path==='/api/address/'+plan.p2shAddress+'/utxos') {
          assert(utxo,'No contract output before mock funding');
          return reply([utxo, {...utxo, reorged:true},
            {...utxo,utxoEntry:{...utxo.utxoEntry,isCoinbase:true}},
            {...utxo,utxoEntry:{...utxo.utxoEntry,covenantId:'ef'.repeat(32)}},funds]);
        }
        if (req.method()==='POST' && path==='/api/covenant/broadcast') {
          const body = req.postDataJSON();
          assert.ok(signedBody && isDeepStrictEqual({...body,check_only:true}, signedBody), 'Unexpected signed transaction');
          if (body.check_only === true) {
            assert(!permitSend,'A replay cannot count as consent to send');
            checks++;
            lastChecked = body;
            return reply({checked:true, may_submit:true, accepted:false, submitted:false});
          }
          assert(body.check_only === false && permitSend && isDeepStrictEqual({...body,check_only:true},lastChecked),
            'Sending requires a separate click and identical checked bytes');
          permitSend = false;
          sends++;
          const id = transactionIdFor(body);
          if (sends===1) utxo = coin(plan.p2shAddress,id,0,'123456789',plan.p2shHex);
          return reply({submitted:true,accepted:true,transaction_id:id});
        }
        if (req.method()!=='GET') {
          if (path !== '/api/address/balances') errors.push('Unexpected write route');
          return reply({},404);
        }
        if (path.startsWith('/api/')) return reply({});
        // Offline fixtures must never install the application service worker,
        // which would serve subsequent navigations outside request routing.
        if (path === '/sw.js') return route.abort('blockedbyclient');
        if (path === '/dag/') return route.fulfill({contentType:'text/html',body:'<!doctype html><title>Offline graph</title>'});
        if (path.startsWith('/dag-api/')) return reply({});
        const file = resolve(root,'.'+(req.isNavigationRequest()?'/index.html':path));
        if (!file.startsWith(root+sep) || !types[extname(file)] || !(await stat(file).catch(()=>null))?.isFile())
          return route.fulfill({status:404});
        return route.fulfill({path:file,contentType:types[extname(file)]});
      } catch {
        errors.push('Invalid fixture request at '+path.split('/').slice(0,3).join('/'));
        return reply({error:'Invalid fixture request'},400);
      }
    });
    const page = await context.newPage();
    await page.exposeBinding('requestFixtureApproval', ({frame}, request) => {
      assert.equal(frame,page.mainFrame());
      assert.equal(new URL(frame.url()).origin, origin);
      requests++;
      assert.ok(!approval && isDeepStrictEqual(JSON.parse(request.txJsonString),expected.tx),
        'The extension must receive the reviewed synthetic transaction');
      assert.deepEqual(request.options.signInputs, expected === plan ? [{index:0,sighashType:1}] : expected.signInputs);
      assert.equal(request.options.covexReview.entry, expected === plan?'create':'spend');
      return new Promise((resolve,reject) => {approval = {request,resolve,reject};});
    });
    // Real extension message shape and a remembered, synthetic public address.
    await page.addInitScript({content:`(() => {
      if (window !== window.top || location.origin !== 'https://covex.studio') return;
      // Playwright's global serviceWorkers:block also accesses navigator inside
      // opaque previews. Disable registration only on the synthetic app origin.
      if ('serviceWorker' in navigator) navigator.serviceWorker.register = async () => ({});
      const PAGE_MESSAGES = ${JSON.stringify(PAGE_MESSAGES)}, PROVIDER_EVENTS = ${JSON.stringify(PROVIDER_EVENTS)};
      localStorage.setItem(${JSON.stringify(TERMS_ACCEPTED_KEY)},'1');
      localStorage.setItem('covex_connected_wallet','Covex');
      localStorage.setItem('covex_connected_wallet_at',String(Date.now()));
      window.covex = (${createCovexProvider.toString()})(async (type, payload) => {
        switch(type){
          case PAGE_MESSAGES.REQUEST_ACCOUNTS: case PAGE_MESSAGES.GET_ACCOUNTS: return ['${address}'];
          case PAGE_MESSAGES.GET_NETWORK: return 'mainnet';
          case PAGE_MESSAGES.GET_PUBLIC_KEY: return '${xonly}';
          case PAGE_MESSAGES.GET_BALANCE: return {confirmed:200000000,total:200000000};
          case PAGE_MESSAGES.SIGN_PSKT: return window.requestFixtureApproval(payload);
          default: throw new Error('Unsupported fixture method');
        }
      });
    })();`});
    await page.goto(origin+'/design',{waitUntil:'domcontentloaded'});
    const studio = page.getByTestId('logic-studio');
    const activate = locator => phone ? locator.tap() : locator.click();
    const actions = studio.locator('details').filter({has:page.getByText('Fund or spend this project',{exact:true})});
    const button = name => actions.getByRole('button',{name,exact:true});
    const click = name => activate(button(name));
    const status = actions.getByRole('status');
    const alert = actions.getByRole('alert');
    const wait = async (locator, text) => {
      await locator.filter({hasText:text}).waitFor({state:'visible'});
    };
    const snap = async (name,target = actions.locator('dl')) => {
      // The desktop summary is an independently scrolling sticky panel. Capture
      // the actual viewport at each checkpoint, including the reachable CTA.
      await target.evaluate(element => element.scrollIntoView({block:'center',behavior:'instant'}));
      await page.evaluate(()=>document.fonts.ready);
      assert(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth+1), 'Page overflow at '+size);
      assert(await target.evaluate(element=>{
        const box = element.getBoundingClientRect();
        const hit = document.elementFromPoint(box.x + box.width/2, box.y + box.height/2);
        return hit && element.contains(hit);
      }),'A review control is obstructed at '+size);
      if (report) {
        const path = resolve(report,engine+'-'+size+'-project-'+name+'.png');
        await page.screenshot({path});
      }
    };
    const review = async () => {
      const before = requests;
      await click('Review in Covex Wallet');
      await wait(status,/approval/);
      for (let i=0; i<100 && !approval; i++) await page.waitForTimeout(20);
      assert.equal(requests,before+1);
      assert(approval,'No pending approval');
      assert(await button('Review in Covex Wallet').isDisabled());
      assert.equal(await button('Send transaction').count(),0);
    };
    const send = async count => {
      await button('Send transaction').waitFor();
      assert.equal(checks,count);
      assert.equal(sends,count-1);
      const id = transactionIdFor(lastChecked);
      assert((await actions.innerText()).includes(id),'Verified transaction ID must appear before sending');
      await snap(count===1?'send-funding':'send-spend',button('Send transaction'));
      permitSend = true;
      await click('Send transaction');
      if(count===1){
        await page.waitForURL(origin+'/studio/w/'+id);
        await expectCodeView(page);
        const saved=await page.evaluate(()=>JSON.parse(localStorage.getItem('covex:my-covenants')||'[]'));
        const item=saved.find(item=>item.txid===id);
        assert.equal(item?.submission,'accepted');
        assert.equal(item.index,0);
        assert.equal(item.covenant_id,'');
        assert.equal(item.artifact.script_hex,plan.redeemHex);
        assert.equal(item.artifact.logic_project,exported);
        assert.equal(item.sompi,'123456789');
        assert.equal(item.owner,address);
      }else{
        await wait(status,/Confirmation pending/);
        assert((await status.innerText()).includes(id));
      }
      assert.equal(sends,count);
      assert.equal(await button('Send transaction').count(),0);
      assert.equal(await button('Review in Covex Wallet').count(),0);
    };
    await activate(studio.getByText('Participants and public keys',{exact:true}));
    assert.equal(await actions.count(),0);
    await studio.getByLabel('Public address or key').first().fill(address);
    await activate(studio.getByText('Fund or spend this project',{exact:true}));
    const prepare = 'Check paths and preview funding';
    await actions.getByLabel('Amount to lock in KAS').fill(amount);
    assert(await button(prepare).isDisabled(),'Funding must require saved-project acknowledgment');
    const file = page.waitForEvent('download');
    await click('Save project');
    const exported = await readFile(await (await file).path(),'utf8');
    assert(exported.includes(plan.redeemHex) && exported.includes(address));
    await actions.getByRole('checkbox').check();
    await click(prepare);
    await wait(actions.getByRole('heading', {name:/Lock funds/}),/mainnet/);
    assert.equal(scenarios,1);
    assert.equal(walletLookups,1);
    assert.equal(requests,0);
    const amounts = await actions.locator('dd').allTextContents();
    assert.deepEqual(amounts, ['2 KAS',amount+' KAS','16,205',kasText(plan.amountSompi+plan.feeSompi)+' KAS',kasText(plan.changeSompi)+' KAS',kasText(plan.feeSompi)+' KAS']);
    await snap('fund');
    await review();
    await approve('reject');
    await wait(alert,/reject/i);
    assert.equal(checks,0);
    await review();
    await click('Cancel request');
    await wait(alert,/stopped|expired/i);
    await approve('late');
    await review();
    await approve('corrupt');
    await wait(alert,/invalid signature/i);
    assert.equal(checks,0);
    await review();
    await approve();
    await send(1);
    if (report) await page.screenshot({path:resolve(report,engine+'-'+size+'-project-funded.png')});
    // Restore the downloaded project in a fresh document and locate its output.
    const restoreAndSelect = async () => {
      await page.goto(origin+'/design',{waitUntil:'domcontentloaded'});
      await studio.waitFor();
      await studio.getByLabel('Import project').setInputFiles({name:'saved.json',mimeType:'application/json',buffer:Buffer.from(exported)});
      await activate(studio.getByText('Fund or spend this project',{exact:true}));
      await actions.getByLabel('Receive at Kaspa address').fill(recipient);
      await click('Find matching outputs');
      const row = button('Review '+amount+' KAS spend');
      await row.waitFor();
      assert.equal(await actions.getByRole('button',{name:/KAS spend/}).count(),1);
      await activate(row);
      await wait(actions.getByRole('heading',{name:/Withdraw/}),/mainnet/);
    };
    await restoreAndSelect();
    expected = buildProjectSpend({project,network,branch:0,recipient,coin:{
      txid:utxo.outpoint.transactionId,index:0,amountSompi:'123456789',scriptHex:plan.p2shHex,
    }});
    assert((await actions.innerText()).includes(expected.digest));
    assert.deepEqual(await actions.locator('dd').allTextContents(),[
      amount+' KAS',kasText(expected.tx.outputs[0].value)+' KAS',kasText(expected.fee)+' KAS',
    ]);
    await snap('spend');
    await click('Check signed spend');
    await wait(alert,/required approvals/);
    assert.equal(checks,1);
    await review();
    await approve();
    await page.waitForFunction(()=>document.querySelector('input[maxlength="130"]')?.value.length===130);
    assert.equal(checks,1);
    assert.equal(sends,1);
    await click('Check signed spend');
    await send(2);
    // Simulate a lagging index that keeps reporting the now-reserved outpoint
    // after reload. The wallet must never receive another signing request.
    const spentId = transactionIdFor(lastChecked);
    await restoreAndSelect();
    await click('Review in Covex Wallet');
    await wait(actions,spentId);
    assert.equal(await button('Send transaction').count(),0);
    assert.equal(sends,2);
    assert.equal(checks,2);
    assert.equal(requests,5);
    assert.equal(context.pages().length,1);
    assert.equal(new URL(page.url()).pathname,'/design');
    assert.deepEqual(errors,[]);
    console.log(engine,size,'funding, rejection, cancellation, late response, bad signature, restoration, synthetic P2SH spend and stale output passed');
  } finally {
    privateKey.fill(0);
    await context.close();
  }
}

for (const name of (process.env.ENGINES||'chromium').split(' ')) {
  const browser = await ({chromium,firefox,webkit})[name].launch({
    executablePath:name==='webkit'?process.env.WEBKIT_EXECUTABLE_PATH:undefined,
  });
  try {
    for(const phone of [false,true]) await exercise(browser,name,phone);
  } finally {await browser.close();}
}
