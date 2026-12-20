// Offline browser exercise of BuildDeploy and the real funding verifier.
// Only the test suite's synthetic transactions are signed. Refuse all remote traffic.
import { createServer } from 'vite';
import { chromium, firefox, webkit } from 'playwright';
import assert from 'node:assert/strict';

const fixture = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { deployPlan, deployOpts, encodeKaspaAddress, signDigests, serverSighashes } from '/src/lib/redeemer/__tests__/walletSignerFixtures.js';
import { deployPlanSighashes } from '/src/lib/redeemer/spendSighash.js';
import { reviewedFunding } from '/src/lib/deploySubmission.js';
import BuildDeploy from '/src/components/BuildDeploy.jsx';

const root = createRoot(document.querySelector('main'));
const render = () => root.render(<MemoryRouter><BuildDeploy /></MemoryRouter>);
const plan = deployPlan();
const intent = deployOpts(plan);
const bytes = plan.outputs[0].script_public_key_hex.slice(8, -2).match(/../g).map(h => parseInt(h, 16));
const p2sh = encodeKaspaAddress('kaspa', 8, Uint8Array.from(bytes));
const hashes = deployPlanSighashes(plan, intent);
const prep = { success:true, session_id:'offline', deploy_plan:plan, inputs:serverSighashes(hashes),
  signer_xonly:intent.signerXonly, redeem_script_hex:plan.redeem_hex, p2sh_address:p2sh, stake_sompi:intent.stakeSompi };
const {txid} = reviewedFunding(prep,intent);
const receipt = { success:true, deploy_tx_id:txid, outpoint:txid+':0', p2sh_address:p2sh,
  locked_sompi:intent.stakeSompi, locked_kas_exact:'5.00000000', redeem_script_hex:plan.redeem_hex };
const log = window.calls = {prepare:0, review:0, submit:0, errors:0};
window.fixtureWallet = {address:intent.deployerAddress,activeWalletId:'fixture',network:'mainnet',canSignCovenant:true,
  prepareWalletWindow:()=>true,
  signCovenantDeploy:async (request, opts) => {
    log.review++;
    if (opts.signerXonly!==intent.signerXonly || !opts.signal || request.session_id!==prep.session_id) log.errors++;
    if (window.hold) await new Promise(resolve=>{window.finish=resolve;});
    if (opts.signal.aborted) window.cancelled=true;
    return { signatures:signDigests(hashes) };
  }};
window.switchAccount=()=>{window.fixtureWallet.address=p2sh;render();};
window.fetch=async (url,opts)=>{
  const body=JSON.parse(opts.body);
  if(url.endsWith('/prepare-deploy')){
    log.prepare++;
    if(body.stake_kas!=='5.00000000'||body.deployer_addr!==intent.deployerAddress||body.redeem.kind!=='singlesig')log.errors++;
    return Response.json(prep);
  }
  if(url.endsWith('/submit-deploy')){
    log.submit++;
    if(body.session_id!==prep.session_id || body.signatures.length!==2)log.errors++;
    return Response.json(window.conflict?{...receipt,outpoint:'0'.repeat(64)+':0'}:receipt);
  }
  log.errors++;
  throw new Error('Unexpected request.');
};
render();
`;

const server=await createServer({configFile:false,resolve:{alias:{'@':process.cwd()+'/src'}},publicDir:false,logLevel:'silent',server:{host:'127.0.0.1',port:0,hmr:false},
  optimizeDeps:{noDiscovery:true,include:['react','react-dom/client','react-dom','react/jsx-runtime','react/jsx-dev-runtime','react-router-dom','@noble/curves/secp256k1','@noble/hashes/blake2b']},
  plugins:[{
    name:'lock-funding-fixture',
    enforce:'pre',
    configureServer(server){server.middlewares.use((req,res,next)=>{
      if(req.url!=='/fixture')return next();
      res.setHeader('content-type','text/html');
      res.end('<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><main></main><script type="module" src="/fixture.jsx"></script>');
    });},
    resolveId(id,importer) {
      if(id==='/fixture.jsx')return id;
      if(!importer)return;
      if(id.endsWith('/WalletContext'))return '\0account';
      if(id.endsWith('/legalGate'))return '\0legal';
    },
    load(id){
      if(id==='/fixture.jsx')return fixture;
      if(id==='\0account')return 'export function useWallet(){return window.fixtureWallet;} export const getCurrentNetwork=()=>"mainnet",onNetworkChange=()=>()=>{};';
      if(id==='\0legal')return 'export const isAccepted=()=>true, requireAcceptance=async()=>true;';
    },
  }]});
try {
  await server.listen();
  const origin=new URL(server.resolvedUrls.local[0]).origin;
  for(const name of (process.argv.length>2 ? process.argv.slice(2) : ['chromium','firefox','webkit'])){
    const engine={chromium,firefox,webkit}[name];
    const browser=await engine.launch({executablePath:name==='webkit'?process.env.WEBKIT_EXECUTABLE_PATH:undefined});
    let stage='start';
    try {
      const page=await browser.newPage({viewport:{width:375,height:720}});
      page.setDefaultTimeout(7500);
      let errors=0,external=0;
      page.on('pageerror',()=>errors++);
      await page.route('**/*',route=>{
        const url=new URL(route.request().url());
        if(url.origin!==origin){external++;return route.abort();}
        if(url.pathname.startsWith('/event-photos/'))return route.fulfill({status:204});
        return route.continue();
      });
      const click=name=>page.getByRole('button',{name,exact:true}).first().click();
      const stake=page.locator('#build-deploy-stake');
      const sign=page.locator('[data-sign-deploy]');
      const counts=()=>page.evaluate(()=>Object.values(window.calls));
      const start=async()=>{
        await page.goto(origin+'/fixture');
        await stake.fill('5');
        await click('Deploy');
        await sign.waitFor();
        assert.deepEqual(await counts(),[1,0,0,0]);
      };
      stage='exact amount and quoted account';
      await page.goto(origin+'/fixture');
      await stake.fill('5.000000009');
      await click('Deploy');
      await page.getByText(/at most 8 decimal/).first().waitFor();
      assert.deepEqual(await counts(),[0,0,0,0]);
      await start();
      await page.evaluate(()=>window.switchAccount());
      await page.getByText(/lock, account or network changed/).waitFor();
      assert.equal(await sign.isDisabled(),true);
      stage='cancellation during review';
      await start();
      await page.evaluate(()=>{window.hold=true;});
      await sign.click();
      await page.waitForFunction(()=>window.finish);
      await click('Cancel');
      await page.evaluate(()=>window.finish());
      await page.waitForFunction(()=>window.cancelled);
      await page.getByRole('alert').first().waitFor();
      assert.deepEqual(await counts(),[1,1,0,0]);
      stage='exact receipt';
      await start();
      await sign.click();
      await page.locator('[data-deploy-receipt="txid"]').waitFor();
      assert.deepEqual(await counts(),[1,1,1,0]);
      stage='ambiguous response';
      // A fresh tab has separate in-memory state. Clear only this synthetic origin.
      await page.evaluate(()=>localStorage.clear());
      await start();
      await page.evaluate(()=>{window.conflict=true;});
      await sign.click();
      await page.getByText(/funding status is unknown/i).first().waitFor();
      assert.equal(await page.locator('[data-deploy-receipt]').count(),0);
      assert.equal(await sign.count(),0);
      assert.deepEqual(await counts(),[1,1,1,0]);
      assert.equal(errors+external,0);
      console.log(name+' passed exact funding, stale quote, cancel, receipt, uncertain submission.');
    }catch(error){
      throw new Error(name+' failed during '+stage+' ('+error.name+')',{cause:new Error('Private fixture details omitted.')});
    }finally{await browser.close();}
  }
} finally {await server.close();}
