// Dev-server fixture only. Browser connections stay on loopback. The wallet
// and node are isolated, the planners, reviews and signature checks are real.
// Do not trace, log page bodies, save downloads or capture private controls.
import { createServer } from 'vite';
import { chromium, firefox, webkit } from 'playwright';
import assert from 'node:assert/strict';

const fixture = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { schnorr } from '@noble/curves/secp256k1';
import { encodeKaspaAddress } from '/src/lib/multiparty/kaspaAddress.js';
import { signPsktWithKey } from '/src/wallet/ext/signPskt.js';
import { transactionIdFor } from '/src/wallet/core/broadcast.js';
import * as lucky from '/src/lib/luckyKaspian.js';
import * as fifty from '/src/lib/luckyPlan.js';
import * as ten from '/src/lib/ticket10.js';
import * as raffle from '/src/lib/ticket10Plan.js';
import RaffleHall from '/src/components/RaffleHall.jsx';
import LuckyHall from '/src/components/LuckyHall.jsx';
const root = createRoot(document.querySelector('main'));
const key=schnorr.utils.randomPrivateKey();
const pub=schnorr.getPublicKey(key);
const payer=encodeKaspaAddress(pub);
const other=encodeKaspaAddress(schnorr.getPublicKey(schnorr.utils.randomPrivateKey()));
const originalStorage=window.localStorage;
const coins = new Map();
let denied=false;
let wallet;
window.audit = { approvals:0, broadcasts:0, pages:0, requests:0, privateCopies:0 };
Object.defineProperty(window,'localStorage',{configurable:true,get(){
  if(denied) throw new DOMException('Storage blocked','SecurityError');
  return originalStorage;
}});
Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{
  const publicKit=JSON.parse(text);
  window.safeCopy=!text.includes('reveal') && !text.includes('private') && !!publicKit.commitment;
}}});
const download=HTMLAnchorElement.prototype.click;
HTMLAnchorElement.prototype.click=function() {
  if(this.download) { window.audit.privateCopies++; return; }
  return download.call(this);
};
let props,Hall;
const render=()=>root.render(<MemoryRouter><Hall {...props} /></MemoryRouter>);
window.disconnect=()=>{ wallet={...wallet,address:other}; window.fixtureWallet=wallet; render(); };
window.swap=(mode, token, blocked, delay=false)=>{
  const [script,planner]=mode==='lucky' ? [lucky,fifty] : [ten,raffle];
  Hall=mode==='lucky'?LuckyHall:RaffleHall;
  const terms=script.termsFrom(pub,pub,script.blake2b256('offline draw '+token),token==='6'?555000000n:600000000n);
  const kit=planner.publicKit(terms,script.emptyBoard());
  const live=planner.kitAddress(kit);
  const id=token.repeat(64);
  props={visitor:true,compact:true,initialKit:kit,pageId:id,creatorAddr:payer};
  const coin={txid:id,index:0,scriptHex:live.scriptHex,amountSompi:String(live.value),daaScore:12};
  if(token==='6' && window.refunded) coins.delete(live.address);
  else coins.set(live.address,coin);
  window.currentBoard=live.address;
  window.replaceCoin=()=>coins.set(live.address,{...coin,txid:'df'.repeat(32)});
  const walletCopy={address:payer,activeWalletId:'Covex',appNetwork:'mainnet',canSignCovenant:true,
    signMessage(){window.audit.pages++;throw new Error('No page authorization');},
    signTransactionInputs:async(wire,indexes)=>{
      window.audit.approvals++;
      const sign=()=>signPsktWithKey({ privateKey:key,txJsonString:wire,options:{signInputs:indexes.map(index=>({index,sighashType:1}))} }).signedJson;
      if(window.delayApproval)return new Promise(resolve=>{window.finishApproval=()=>resolve(sign());});
      return sign();
    }
  };
  wallet=walletCopy; window.fixtureWallet=walletCopy;
  denied=blocked;
  window.readRows=async address=>{
    if(address===payer) return [{txid:(window.audit.broadcasts+10).toString(16).repeat(64),index:1,amountSompi:'5000000000'}];
    const row=coins.get(address);
    if(delay && address===live.address) return new Promise(resolve=>{ window.finishStale=()=>resolve([row]); });
    return row ? [row] : [];
  };
  window.localSubmit=async body=>{
    const id=transactionIdFor(body);
    window.submitted=body.transaction;
    window.audit.broadcasts++;
    const board=JSON.parse(document.querySelector('[aria-label="Public draw kit"]').value);
    const input=planner.kitAddress(board);
    if (token==='6') {
      window.priorScript=live.scriptHex;
      window.refunded=true;
      coins.delete(input.address);
      window.lastSubmit={id,previous:body.transaction.inputs[0].previousOutpoint};
      return id;
    }
    const raw=body.transaction.inputs[0].signatureScript;
    const secretHash=Uint8Array.from(raw.slice(68,132).match(/../g),b=>parseInt(b,16));
    const updated=script.buyBoard(input.board,pub,secretHash);
    const next=planner.kitAddress(planner.publicKit(input.terms,updated));
    if(next.scriptHex!==body.transaction.outputs[0].scriptPublicKey.scriptPublicKey) throw new Error('Unexpected updated lock.');
    const nextCoin={ txid:id,index:0,scriptHex:next.scriptHex,amountSompi:String(next.value),pending:true };
    coins.delete(input.address);
    coins.set(next.address,nextCoin);
    window.lastSubmit={id,nextCoin,previous:body.transaction.inputs[0].previousOutpoint};
    if(window.loseResponse)throw Object.assign(new Error('Lost response'),{outcomeUnknown:true,txid:'ef'.repeat(32)});
    return id;
  };
  render();
};
window.fetch=async url=>{
  if(String(url).includes('/transactions/')) {
    const {id,previous}=window.lastSubmit;
    if (String(url).includes(previous.transactionId)) return Response.json({
      transaction_id:previous.transactionId, is_accepted:true,
      inputs:[{index:0,previous_outpoint_hash:'12'.repeat(32),previous_outpoint_index:0}],
      outputs:[{index:0,amount:'200000000',script_public_key:window.priorScript}],
    });
    return Response.json({transaction_id:window.wrongReceipt?'ff'.repeat(32):id,is_accepted:true,
      inputs:window.submitted.inputs.map(({previousOutpoint},index)=>({index,
        previous_outpoint_hash:previousOutpoint.transactionId,previous_outpoint_index:previousOutpoint.index})),
      outputs:window.submitted.outputs.map(({amount,scriptPublicKey},index)=>({index,
        amount,script_public_key:scriptPublicKey.scriptPublicKey})),
    });
  }
  if(String(url).endsWith('/covenant/p2sh/claim')) return Response.json(
    window.dropIndexReceipt ? {ok:true} : {ok:true,covenant_id:window.lastSubmit.id});
  window.audit.requests++;
  throw new Error('Unexpected fixture request.');
};
window.swap('ten','1',false,true);
`;

const virtual = {
  '../lib/kaspaPublicApi': 'export const fetchAddressTransactions=async()=>[];export const fetchAddressUtxos=(...args)=>window.readRows(...args);',
  '../wallet/core/broadcast':'export const broadcastTransaction=tx=>window.localSubmit(tx);',
  '../components/composer/useNowDaa.js':"export default function useNowDaa(){return {state:'live',nowDaa:565768305,fetchedAtMs:Date.now()};}",
  './EventChrome.jsx':'export default function Chrome(){return null;}',
  './LiveTrackersBar.jsx':'export default function Tracker(){return null;}',
};
const server=await createServer({configFile:false,publicDir:false,logLevel:'silent',server:{host:'127.0.0.1',port:0,hmr:false},
  optimizeDeps:{noDiscovery:true,include:['react','react-dom/client','react-dom','react/jsx-runtime','react/jsx-dev-runtime','react-router-dom','@noble/curves/secp256k1','@noble/hashes/blake2b']},
  plugins:[{
    name:'ticket-review-fixture',
    enforce:'pre',
    configureServer(server){server.middlewares.use((req,res,next)=>{
      if(req.url!=='/fixture')return next();
      res.setHeader('content-type','text/html');
      res.end('<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><main></main><script type="module" src="/fixture.jsx"></script>');
    });},
    resolveId(id,importer) {
      if(id==='/fixture.jsx')return id;
      if(!importer)return;
      if(/(?:Hall|PageLockUpdate)\.jsx$/.test(importer) && id==='./WalletContext')return '\0account';
      if(/(?:RaffleHall|LuckyHall)\.jsx$/.test(importer) && Object.hasOwn(virtual,id))return '\0fixture:'+id;
    },
    load(id){
      if(id==='/fixture.jsx')return fixture;
      if(id==='\0account')return 'export function useWallet(){return window.fixtureWallet;}';
      if(id.startsWith('\0fixture:'))return virtual[id.slice(9)];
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
      const buy=()=>click('Buy one ticket');
      const save=()=>click('Save on this device and continue');
      const sign=()=>click('Request signature');
      const status=text=>page.getByText(text).first().waitFor();
      const counts=()=>page.evaluate(()=>[audit.approvals,audit.broadcasts,audit.pages]);
      await page.goto(origin+'/fixture');
      await page.waitForFunction(()=>!!window.finishStale);
      stage='route change during coin lookup';
      await page.evaluate(()=>window.swap('ten','2',true));
      await page.getByRole('button',{name:'Buy one ticket',disabled:false}).waitFor();
      await page.evaluate(()=>window.finishStale());
      await buy();
      await save();
      await status(/Browser storage is unavailable/);
      assert.deepEqual(await counts(),[0,0,0]);
      stage='blocked storage and offline download';
      await click('Download private backup');
      await click('I have the file. Continue');
      await status('Review your ticket');
      assert.deepEqual(await counts(),[0,0,0]);
      await click('Cancel');
      await page.evaluate(()=>{window.loseResponse=true;});
      await buy();
      await click('Download private backup');
      await click('I have the file. Continue');
      await sign();
      stage='ambiguous response';
      await status(/Submission uncertain/);
      assert.deepEqual(await counts(),[1,1,0]);
      assert.equal(await page.getByRole('button',{name:'Buy one ticket',disabled:false}).count(),0);
      await page.evaluate(()=>{window.wrongReceipt=true;});
      await click('Check confirmation');
      await status(/Could not confirm/);
      await page.evaluate(()=>{window.wrongReceipt=false;window.loseResponse=false;window.dropIndexReceipt=true;});
      await click('Check confirmation');
      await status(/index confirms/);
      assert.deepEqual(await counts(),[1,1,0]);
      await page.getByText(/Public listing unconfirmed/).waitFor();
      await page.evaluate(()=>{window.dropIndexReceipt=false;});
      stage='multi-ticket approvals';
      await page.setViewportSize({width:1280,height:840});
      await page.evaluate(()=>window.swap('lucky','3',false));
      await page.getByLabel('Tickets',{exact:true}).fill('2');
      await click('Buy 2 tickets');
      await save();
      await status('Review ticket 1 of 2');
      assert.deepEqual(await counts(),[1,1,0]);
      await sign();
      await status(/Back up seat 2/);
      assert.deepEqual(await counts(),[2,2,0]);
      await save();
      await status('Review ticket 2 of 2');
      assert.deepEqual(await counts(),[2,2,0]);
      await sign();
      await status(/2 tickets submitted/);
      assert.deepEqual(await counts(),[3,3,0]);
      assert.equal(await page.getByText(/Public listing unconfirmed/).count(),0);
      assert.equal(await page.getByText('Pending',{exact:true}).count(),1);
      await click('Copy kit');
      assert.equal(await page.evaluate(()=>window.safeCopy),true);
      stage='changed coin during wallet approval';
      await page.evaluate(()=>{window.swap('ten','4',false);window.delayApproval=true;});
      await buy();
      await save();
      await sign();
      await page.waitForFunction(()=>!!window.finishApproval);
      await page.evaluate(()=>{window.replaceCoin();window.finishApproval();delete window.finishApproval;});
      await status(/board changed/);
      assert.deepEqual(await counts(),[4,3,0]);
      await click('Cancel');
      stage='account switch while waiting';
      await page.evaluate(()=>window.swap('ten','5',false));
      await buy();await save();await sign();
      await page.waitForFunction(()=>!!window.finishApproval);
      await page.evaluate(()=>window.disconnect());
      await status(/account changed/i);
      await page.evaluate(()=>window.finishApproval());
      assert.deepEqual(await counts(),[5,3,0]);
      stage='refund requires a separate seed approval';
      await page.evaluate(()=>{window.swap('ten','6',false);window.delayApproval=false;});
      await click('Return the draw');
      await status('Review ticket refunds');
      assert.deepEqual(await counts(),[5,3,0]);
      await click('Review in Covex Wallet');
      await status(/Submitted. Check confirmation/);
      assert.deepEqual(await counts(),[6,4,0]);
      await page.evaluate(()=>window.swap('ten','7',false));
      await page.getByRole('button',{name:'Buy one ticket',disabled:false}).waitFor();
      await page.evaluate(()=>window.swap('ten','6',false));
      await status(/Saved submission/);
      assert.equal(await page.getByRole('button',{name:'Send 2 KAS for the next round',disabled:false}).count(),0);
      await click('Check confirmation');
      await status(/index confirms/);
      await page.evaluate(()=>window.dispatchEvent(new Event('pageshow')));
      await page.getByRole('button',{name:'Send 2 KAS for the next round',disabled:false}).waitFor();
      assert.deepEqual(await counts(),[6,4,0]);
      await click('Send 2 KAS for the next round');
      await status('Back up the next round');
      await click('Cancel');
      assert.deepEqual(await counts(),[6,4,0]);
      await page.getByText('Private draw backups',{exact:true}).click();
      await click('Download all saved rounds');
      assert.deepEqual(await page.evaluate(()=>[audit.requests,audit.privateCopies]),[0,3]);
      assert.equal(errors,0);
      assert.equal(external,0);
      console.log(name,'passed both boards, blocked storage, offline backup, exact confirmation, sequential reviews, stale replies and separate refund/seed consent.');
    } catch (error) {
      throw new Error(name+' failed during '+stage+' ('+error.name+')',{cause:new Error('Private fixture details omitted.')});
    } finally {await browser.close();}
  }
} finally {await server.close();}
