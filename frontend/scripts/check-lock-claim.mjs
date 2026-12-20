// Browser-only fixture with disposable account, synthetic UTXO and no external network.
import { createServer } from 'vite';
import { chromium, firefox, webkit } from 'playwright';
import assert from 'node:assert/strict';

const fixture = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { schnorr } from '@noble/curves/secp256k1';
import { bytesToHex } from '@noble/hashes/utils';
import { expectedP2shScriptHex, hexToBytes } from '/src/lib/redeemer/covenantRedeemer.js';
import { encodeKaspaAddress, spendPlan } from '/src/lib/redeemer/__tests__/walletSignerFixtures.js';
import { spendPlanSighashHex } from '/src/lib/redeemer/spendSighash.js';
import { reviewWalletSpend } from '/src/lib/p2shSubmit.js';
import EnforcedDeploy from '/src/pages/EnforcedDeploy.jsx';

const root = createRoot(document.querySelector('main'));
const key=schnorr.utils.randomPrivateKey();
const pub=schnorr.getPublicKey(key);
const signerXonly=bytesToHex(pub);
const address=encodeKaspaAddress('kaspa',0,pub);
const redeemHex='20'+signerXonly+'ac';
const plan=spendPlan({redeem_hex:redeemHex,destination_addr:address,branch:''});
plan.input.transaction_id=signerXonly;
const script=expectedP2shScriptHex(hexToBytes(redeemHex));
const intent={ networkId:'mainnet',kind:'singlesig',transactionId:plan.input.transaction_id,index:0,
  signerXonly,intendedDest:address,redeemHex };
const prep={ success:true, session_id:'offline', spend_plan:plan,
  signer_xonly:signerXonly, redeem_script_hex:redeemHex,
  p2sh_address:encodeKaspaAddress('kaspa',8,hexToBytes(script.slice(4,-2))),
  sighash:spendPlanSighashHex(plan,{...intent,payloadHex:plan.payload_hex}) };
const {txid}=reviewWalletSpend(prep,intent);
const initial={ tx:intent.transactionId, redeem_script_hex:redeemHex, outpoint:0, kind:'singlesig' };
const log=window.calls={prepare:0,review:0,submit:0,errors:0};
const wallet=window.fixtureWallet={address,activeWalletId:'fixture',network:'mainnet',canSignCovenant:true,
  prepareWalletWindow:()=>true,
  signCovenantSpend:async(request,opts)=>{
    log.review++;
    if (opts.signerXonly!==signerXonly || !opts.signal || request.input.index!==0)log.errors++;
    if(window.hold)await new Promise(resolve=>{window.finish=resolve;});
    if(opts.signal.aborted)window.cancelled=true;
    return {signatures:[{index:0,signature_hex:bytesToHex(schnorr.sign(prep.sighash,key))}]};
  }};
const render=()=>root.render(<MemoryRouter><EnforcedDeploy claimOnly={!window.balanceMode} initialRedeem={window.balanceMode?null:initial}/></MemoryRouter>);
window.switchAccount=()=>{wallet.address=prep.p2sh_address;render();};
window.localSigner=()=>{wallet.isDevMode=true;wallet.devMode={privateKeyHex:bytesToHex(key)};render();};
window.fetch=async (url,opts)=>{
  if(url.endsWith('/status'))return Response.json({network:'mainnet',node_connected:true,node_sync:{mainnet:{connected:true,stalled:false,tip_daa:300,last_ok_age_secs:0}}});
  if(url.endsWith('/catalog'))return Response.json({catalog:[]});
  if(url.includes('/balance/')){
    if(window.holdBalance)await new Promise(resolve=>{window.releaseBalance=resolve;});
    return Response.json({balance_sompi:'123456789'});
  }
  const body=JSON.parse(opts.body);
  if(url.endsWith('/prepare-spend')){
    log.prepare++;
    if(body.destination_addr!==address || body.deploy_tx_id!==intent.transactionId || body.outpoint_index!==0 || body.preimage_hex)log.errors++;
    return Response.json(window.wrong?{...prep,spend_plan:{...plan,input:{...plan.input,index:1}}}:prep);
  }
  if(url.endsWith('/submit-signed')){
    log.submit++;
    if(body.session_id!==prep.session_id || body.signatures.length!==1 || !schnorr.verify(body.signature_hex,prep.sighash,pub))log.errors++;
    return Response.json({success:true,spend_tx_id:window.conflict?'f'.repeat(64):txid});
  }
  log.errors++;
  throw new Error('Unexpected request.');
};
render();
`;

const server=await createServer({configFile:false,resolve:{alias:{'@':process.cwd()+'/src'}},publicDir:false,logLevel:'silent',server:{host:'127.0.0.1',port:0,hmr:false},
  optimizeDeps:{noDiscovery:true,include:['react','react-dom/client','react-dom','react/jsx-runtime','react/jsx-dev-runtime','react-router-dom','@noble/curves/secp256k1','@noble/hashes/blake2b']},
  plugins:[{
    name:'lock-claim-fixture',
    enforce:'pre',
    configureServer(server){server.middlewares.use((req,res,next)=>{
      if(req.url!=='/fixture')return next();
      res.setHeader('content-type','text/html');
      res.end('<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><main></main><script type="module" src="/fixture.jsx"></script>');
    });},
    resolveId(id,importer) {
      if(id==='/fixture.jsx')return id;
      if(!importer)return;
      if(id.endsWith('/ClaimSite.jsx'))return '\0site';
      if(id.endsWith('/WalletContext'))return '\0account';
      if(id.endsWith('/legalGate'))return '\0legal';
    },
    load(id){
      if(id==='/fixture.jsx')return fixture;
      if(id==='\0account')return 'export function useWallet(){return window.fixtureWallet;} export const getCurrentNetwork=()=>"mainnet",onNetworkChange=()=>()=>{};';
      if(id==='\0site')return 'export default function IsolatedClaimSite(){return null;}';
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
      const review=()=>click('Review the spend in your wallet');
      const counts=()=>page.evaluate(()=>Object.values(window.calls));
      const index=page.getByLabel('Output index',{exact:true});
      const start=async()=>{
        await page.goto(origin+'/fixture');
        await index.waitFor();
        assert.deepEqual(await counts(),[0,0,0,0]);
      };
      stage='invalid index';
      await start();
      await index.fill('2.5');
      await review();
      await page.getByText(/whole output index/).first().waitFor();
      assert.deepEqual(await counts(),[0,0,0,0]);
      stage='sibling input swap';
      await index.fill('0');
      await page.evaluate(()=>{window.wrong=true;});
      await review();
      await page.getByText(/coin, amount, fee or timing/).first().waitFor();
      assert.deepEqual(await counts(),[1,0,0,0]);
      stage='stale approval after network suspension and account change';
      await start();
      await page.evaluate(()=>{window.hold=true;});
      await review();
      await page.waitForFunction(()=>window.finish);
      await page.evaluate(()=>{window.dispatchEvent(new Event('pagehide'));window.switchAccount();});
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      await page.evaluate(()=>{window.dispatchEvent(new Event('pageshow'));window.finish();});
      await page.waitForFunction(()=>window.cancelled);
      await page.getByRole('alert').first().waitFor();
      assert.deepEqual(await counts(),[1,1,0,0]);
      stage='wallet claim and duplicate';
      await start();
      await review();
      await page.getByText(/spend submitted/).first().waitFor();
      assert.deepEqual(await counts(),[1,1,1,0]);
      await review();
      await page.getByText(/already submitted/).first().waitFor();
      assert.deepEqual(await counts(),[1,1,1,0]);
      stage='local review and cancellation';
      await start();
      await page.evaluate(()=>window.localSigner());
      await review();
      await page.getByRole('dialog').first().waitFor();
      await click('Cancel');
      await page.getByText(/review cancelled/i).first().waitFor();
      assert.deepEqual(await counts(),[1,0,0,0]);
      stage='conflicting receipt';
      await page.evaluate(()=>{window.conflict=true;});
      await review();
      await click('Sign and submit');
      await page.getByText(/submission status is unknown/i).first().waitFor();
      assert.equal(await page.getByText(/spend submitted/).count(),0);
      assert.deepEqual(await counts(),[2,0,1,0]);
      stage='exact Max and stale balance';
      await page.addInitScript(()=>{window.balanceMode=true;});
      await page.goto(origin+'/fixture');
      await click('Max');
      await page.locator('input[value="1.23356789"]').first().waitFor();
      const amount=page.locator('input[value="1.23356789"]').first();
      await amount.fill('8');
      await page.evaluate(()=>{window.holdBalance=true;});
      await click('Max');
      await page.waitForFunction(()=>window.releaseBalance);
      await page.evaluate(()=>{window.holdBalance=false;window.switchAccount();});
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      await page.evaluate(()=>window.releaseBalance());
      await page.getByText(/avail 1.23456789 KAS/).first().waitFor();
      assert.equal(await page.locator('input[value="8"]').count(),1);
      assert.equal(errors+external,0);
      console.log(name+' passed outpoint, account change, wallet claim, duplicate, local cancel, uncertain answer and Max.');
    }catch(error){
      throw new Error(name+' failed during '+stage+' ('+error.name+')',{cause:new Error('Private fixture details omitted.')});
    }finally{await browser.close();}
  }
} finally {await server.close();}
