// Run from the frontend folder in a loopback-only network namespace.
// Use only the test suite's temporary inputs. Capture no signing material,
// wallet data, download contents, secrets or page text, even on failure.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { createServer } from 'vite';
import tailwind from '@tailwindcss/vite';
import { chromium, firefox, webkit } from 'playwright';
import process from 'node:process';

const fixture = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { deployPlan, deployOpts, encodeKaspaAddress, signDigests, serverSighashes, spendPlan,
  DEPLOYER_ADDR, DEPLOYER_XONLY, OTHER_XONLY, OTHER_PRIV, SPEND_DEST_ADDR } from '/src/lib/redeemer/__tests__/walletSignerFixtures.js';
import { bytesToHex, hexToBytes, expectedP2shScriptHex, deployPayload } from '/src/lib/redeemer/covenantRedeemer.js';
import { deployPlanSighashes, spendPlanSighashHex } from '/src/lib/redeemer/spendSighash.js';
import { intendedDeployRedeemHex } from '/src/lib/redeemer/intendedDeployRedeem.js';
import { reviewedFunding } from '/src/lib/deploySubmission.js';
import { reviewJointSpend } from '/src/lib/lockSpend.js';
import { reviewWalletSpend } from '/src/lib/p2shSubmit.js';
import { readPrivateClaim } from '/src/lib/studio/sealedBackup.js';
import { commitmentHex } from '/src/lib/deployLocks.js';
import LockRoom from '/src/pages/LockRoom.jsx';
import CovenantMakers from '/src/components/CovenantMakers.jsx';
import '/src/index.css';

const root=createRoot(document.querySelector('main'));
let funding, spend, saved, blob, current='sealed', account=0, generation=0;
const actors=[DEPLOYER_XONLY,OTHER_XONLY];
const counter=window.counts={approvals:0,signs:0,submits:0,prepares:0,external:0,exposed:0,saved:0};
const create=URL.createObjectURL;
URL.createObjectURL=function(value) { blob=value; return create.call(this,value); };
const click=HTMLAnchorElement.prototype.click;
HTMLAnchorElement.prototype.click=function() {
  if (!this.download.startsWith('covex-private-')) return click.call(this);
  // Only test data, never produce an actual download or clipboard write.
  saved=blob;
  counter.saved++;
};
window.copyTo=async (input,wrong=false)=>{
  const data = new DataTransfer();
  data.items.add(new File([wrong?'{}':saved],'offline.json',{type:'application/json'}));
  input.files=data.files;
  input.dispatchEvent(new Event('change',{bubbles:true}));
};
window.fixtureWallet = {address:DEPLOYER_ADDR,canSignCovenant:true,appNetwork:'mainnet',
  prepareWalletWindow:()=>true,
  signCovenantDeploy:async (prep,opts)=>{
    counter.approvals++;
    if(window.reject)throw Error('Declined fixture.');
    return {signatures:signDigests(deployPlanSighashes(prep.deploy_plan,opts))};
  },
  signCovenantSpend:async (plan,opts)=>{
    counter.signs++;
    if(window.delay)await new Promise(resolve=>{window.finish=resolve;});
    if(opts.signal.aborted)throw Error('Cancelled.');
    const digest=spendPlanSighashHex(plan,{intendedDest:opts.intendedDest,payloadHex:plan.payload_hex});
    return {signatures:signDigests([digest],account ? OTHER_PRIV : undefined)};
  },
};
function render() {
  const view=current==='maker'? <CovenantMakers key={generation} covenant={{redeem_kind:'htlc',tx_id:'ac'.repeat(32)}}/> :
    <LockRoom key={generation} kind={current} embedded/>;
  root.render(view);
}
window.fresh=view=>{generation++;current=view;window.switchAccount(0);};
window.switchAccount=i=>{
  account=i;
  window.fixtureWallet.address=i?SPEND_DEST_ADDR:DEPLOYER_ADDR;
  render();
};
window.fillRecipient=field=>{
  const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;
  set.call(field,SPEND_DEST_ADDR);
  field.dispatchEvent(new Event('input',{bubbles:true}));
};
window.clean=async()=>{
  if (!saved) return false;
  const secret=readPrivateClaim(await saved.text());
  return ![JSON.stringify(sessionStorage),JSON.stringify(localStorage),location.href,document.body.innerText].some(t=>t.includes(secret));
};

window.fetch=async (url,options={})=>{
  const path=new URL(url,location.origin).pathname;
  const data=options.body?JSON.parse(options.body):{};
  const json=body=>Response.json(body);
  if (path.endsWith('/status')) return json({network:'mainnet',node_connected:true,node_sync:{mainnet:{connected:true,
    last_ok_age_secs:0,tip_daa:550000000,behind_daa:0,stalled:false}}});
  if (saved && !path.endsWith('/submit-signed') && JSON.stringify(data).includes(readPrivateClaim(await saved.text())))counter.exposed++;
  if (path.endsWith('/prepare-deploy')) {
    if(data.redeem.kind==='htlc' && (!saved||commitmentHex(readPrivateClaim(await saved.text()))!==data.redeem.hash_hex))
      return json({success:false,error:'Wrong copy.'});
    const bytes=hexToBytes(intendedDeployRedeemHex(data.redeem,DEPLOYER_XONLY));
    const spk='0000'+expectedP2shScriptHex(bytes);
    const p2sh=encodeKaspaAddress('kaspa',8,hexToBytes(spk.slice(8,-2)));
    const plan=deployPlan({redeem_hex:bytesToHex(bytes),payload_hex:bytesToHex(deployPayload(bytes))});
    plan.inputs[0].transaction_id=(current==='agree'?'6a':'7b').repeat(32);
    plan.inputs[1].transaction_id=(current==='agree'?'3a':'8b').repeat(32);
    plan.outputs[0].script_public_key_hex=spk;
    const intent=deployOpts(plan,{intendedRedeemHex:plan.redeem_hex});
    const digests=deployPlanSighashes(plan,intent);
    const prep={ success:true, session_id:'offline', deploy_plan:plan, inputs:serverSighashes(digests),
      signer_xonly:DEPLOYER_XONLY,redeem_script_hex:plan.redeem_hex,p2sh_address:p2sh,stake_sompi:intent.stakeSompi };
    const {txid}=reviewedFunding(prep,intent);
    funding={ success:true, deploy_tx_id:txid, outpoint:txid+':0', p2sh_address:p2sh,
      locked_sompi:intent.stakeSompi,locked_kas_exact:'5.00000000',redeem_script_hex:plan.redeem_hex };
    return json(prep);
  }
  if (path.endsWith('/submit-deploy')) {
    counter.submits++;
    return json(funding);
  }
  if (path.endsWith('/prepare-spend')) {
    counter.prepares++;
    const joint=current==='agree';
    const branch=joint?'close':'claim';
    if(data.outpoint_index!==0||data.deploy_tx_id!==funding.deploy_tx_id||data.branch!==branch||data.preimage_hex)
      return json({success:false,error:'Wrong fixture branch.'});
    const plan=spendPlan({branch,kind_base:joint?'channel':'htlc',redeem_hex:funding.redeem_script_hex,
      input:{transaction_id:funding.deploy_tx_id,index:0,amount_sompi:500000000},
      output_amount_sompi:499990000,sig_op_count:joint?3:2,destination_addr:data.destination_addr});
    const intent={kind:plan.kind_base,branch,redeemHex:plan.redeem_hex,signerXonly:actors[account],networkId:'mainnet',
      transactionId:funding.deploy_tx_id,index:0,intendedDest:plan.destination_addr};
    const digest=spendPlanSighashHex(plan,{intendedDest:intent.intendedDest,payloadHex:plan.payload_hex});
    const prep={success:true,session_id:'review',sighash:digest,spend_plan:plan,
      required_signers:(joint?actors:[OTHER_XONLY]).map(xonly=>({xonly}))};
    const {txid}=(joint?reviewJointSpend:reviewWalletSpend)(prep,intent);
    spend=txid;
    return json(prep);
  }
  if (path.endsWith('/submit-signed')) {
    if (current==='agree' ? data.signatures.length!==2||data.preimage_hex : data.preimage_hex!==readPrivateClaim(await saved.text()))
      throw Error('Wrong fixture witness.');
    counter.submits++;
    return json({success:true,spend_tx_id:spend});
  }
  counter.external++;
  throw Error('Unexpected request.');
};
render();
`;
const server=await createServer({
  configFile:false, publicDir:false, logLevel:'error', server:{host:'127.0.0.1',port:0,hmr:false},
  optimizeDeps:{noDiscovery:true,include:['react','react-dom/client','react-dom','react/jsx-runtime','react/jsx-dev-runtime','@noble/hashes/blake2b','@noble/curves/secp256k1']},
  plugins:[tailwind(),{
    name:'lock-room',enforce:'pre',
    configureServer(s){s.middlewares.use((req,res,next)=>{
      if(req.url!=='/fixture')return next();
      res.setHeader('content-type','text/html');
      res.end('<!doctype html><html class="dark"><meta name="viewport" content="width=device-width, initial-scale=1"><main style="padding:12px"></main><script type="module" src="/isolated-review.jsx"></script></html>');
    });},
    resolveId(id,importer){
      if(id==='/isolated-review.jsx') return id;
      if(id.endsWith('/WalletContext'))return '\0review';
      if(id.endsWith('/EventChrome.jsx'))return '\0chrome';
    },
    load(id){
      if(id==='/isolated-review.jsx')return fixture;
      if(id==='\0chrome')return 'export default function Chrome(){return null}';
      if(id==='\0review')return 'export function useWallet(){return window.fixtureWallet} export const getCurrentNetwork=()=>"mainnet", onNetworkChange=()=>()=>{};';
    },
  }],
});
const out=process.env.REPORT_DIR;
try {
  if(out)await mkdir(out,{recursive:true});
  await server.listen();
  const origin=new URL(server.resolvedUrls.local[0]).origin;
  for (const [name,engine] of Object.entries({ chromium,firefox,webkit }).filter(([name])=>(process.env.BROWSERS||'chromium firefox webkit').split(' ').includes(name))) {
    const browser=await engine.launch({executablePath:name==='webkit'?process.env.WEBKIT_EXECUTABLE_PATH:undefined});
    try {
      for (const width of (process.env.WIDTHS||'320 390 1440').split(' ').map(Number)) {
        const page=await browser.newPage({viewport:{width,height:820}});
        let errors=0,external=0,stage='load';
        page.setDefaultTimeout(7500);
        page.on('pageerror',error=>{
          errors++;
          if(stage==='load')console.error(error.name,String(error.message).replace(/[^a-zA-Z/ ._-]/g,'').slice(0,142));
        });
        await page.route('**/*',route=>{
          const u=new URL(route.request().url());
          if (u.origin===origin) return route.continue();
          external++;
          return route.abort();
        });
        const button=label=>page.getByRole('button',{name:label,exact:true});
        const click=label=>button(label).click();
        const wait=text=>page.getByText(text).first().waitFor();
        const count=()=>page.evaluate(()=>window.counts);
        const account=i=>page.evaluate(index=>window.switchAccount(index),i);
        const recipient=()=>page.locator('input[placeholder="kaspa:q..."]').first().evaluate(field=>window.fillRecipient(field));
        const copy=async (wrong=false)=>page.locator('input[type="file"]').last().evaluate((field,bad)=>window.copyTo(field,bad),wrong);
        const fits=async label=>{
          assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
          if(out)await page.screenshot({path:out+'/'+[name,width,label].join('-')+'.png',fullPage:true});
        };
        try {
          await page.goto(origin+'/fixture');
          await recipient();
          await page.locator('[data-lock-amount]').fill('5');
          const start='Review sealed payment';
          const generate='Generate claim secret';
          stage='unverified';
          assert(await button(start).isDisabled());
          await click(generate);
          await click('Download private copy');
          await copy(true);
          await wait(/Choose the matching/);
          assert(await button(start).isDisabled());
          await copy();
          await wait(/Private copy verified/);
          await page.locator('[data-lock-days]').fill('5');
          await button(generate).waitFor();
          assert(await button(start).isDisabled());
          await click(generate);
          await click('Download private copy');
          await copy();
          await wait(/Private copy verified/);
          assert.equal((await count()).approvals,0);
          assert(await page.evaluate(()=>window.clean()));
          const chipRows = await page.locator('[data-lock-chip=days]').evaluateAll(buttons=>new Set(buttons.map(b=>b.offsetTop)).size);
          assert(chipRows<=2);
          await fits('backup');
          stage='refused funding';
          await page.evaluate(()=>{window.reject=true;});
          await click(start);
          await wait(/Declined fixture/);
          assert.equal((await count()).submits,0);
          stage='approved funding';
          await page.evaluate(()=>{window.reject=false;});
          await click(start);
          await wait(/Funding submitted/);
          assert.equal((await count()).submits,1);
          assert.equal(await button(start).count(),0);
          await account(1);
          stage='wrong preimage';
          await page.locator('input[type=password]').fill('00');
          await click('Open it with the secret');
          await wait(/does not match this payment/);
          assert.equal((await count()).prepares,0);
          stage='review';
          await copy();
          await page.waitForFunction(()=>document.querySelector('input[type=password]')?.value?.length>2);
          await click('Open it with the secret');
          const review='Review in your wallet';
          await button(review).waitFor();
          await wait(/reveals the secret publicly/);
          assert.equal((await count()).signs,0);
          assert(await page.evaluate(()=>window.clean()));
          await fits('spend');
          stage='late review';
          await page.evaluate(()=>{window.delay=true;});
          await click(review);
          await page.waitForFunction(()=>!!window.finish);
          await click('Cancel request');
          await page.evaluate(()=>{window.finish();window.delay=false;});
          await wait(/cancelled/i);
          assert.equal((await count()).submits,1);
          stage='confirmed spend review';
          await click(review);
          await wait(/Submitted [0-9a-f]{64}/);
          assert.equal((await count()).submits,2);
          stage='shared agreement';
          await page.evaluate(()=>window.fresh('agree'));
          await recipient();
          await page.locator('[data-lock-amount]').fill('5');
          await click('Create this lock');
          await wait(/Funding submitted/);
          await click('Review release');
          await button(review).waitFor();
          await click(review);
          await wait(/First signature checked/);
          await fits('joint');
          await click('Add the second signature');
          await wait(/Connect the other wallet/);
          assert.equal((await count()).submits,3);
          await account(1);
          await click('Add the second signature');
          await wait(/Submitted [0-9a-f]{64}/);
          assert.equal((await count()).submits,4);
          stage='terminal';
          await page.evaluate(()=>window.fresh('maker'));
          await recipient();
          await click(generate);
          await click('Download private copy');
          await copy();
          await wait(/Private copy verified/);
          assert(await button(start).isEnabled());
          await account(1);
          await button(generate).waitFor();
          assert(await button(start).isDisabled());
          assert.equal((await count()).exposed,0);
          assert.equal((await count()).external,0);
          assert.equal(errors+external,0);
          console.log(name,width,'private copy, approval, refusal, cancellation, claim and two accounts passed');
        } catch {
          console.error(name,width,stage,errors,external,await count().catch(()=>null));
          throw new Error('Review flow failed. Local fixture data omitted.');
        } finally {await page.close();}
      }
    } finally {await browser.close();}
  }
} finally {await server.close();}
