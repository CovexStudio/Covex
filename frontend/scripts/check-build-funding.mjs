// Isolated Build UI with one ephemeral signer. On reload only the synthetic
// public address and index response survive. No network request can escape.
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import { chromium, firefox, webkit } from 'playwright';
import assert from 'node:assert/strict';

const harness = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Routes, Route, useParams } from 'react-router-dom';
import { schnorr } from '@noble/curves/secp256k1';
import { bytesToHex } from '@noble/hashes/utils';
import { signPsktWithKey } from '/src/wallet/ext/signPskt.js';
import { transactionIdFor } from '/src/wallet/core/broadcast.js';
import { encodeKaspaAddress } from '/src/lib/multiparty/kaspaAddress.js';
import { saveDraftCovenant } from '/src/lib/platform/studioDrafts.js';
import { writeDraft, readDraft } from '/src/pages/studio-ide/ideApi.js';
import { readMine } from '/src/lib/platform/myCovenants.js';
import StudioIDE from '/src/pages/studio-ide/StudioIDE.jsx';
import StudioLanding from '/src/pages/studio-ide/StudioLanding.jsx';
import BuildCustomFund from '/src/components/BuildCustomFund.jsx';
import { WalletContext } from '/src/components/WalletContext.jsx';
import compile from '/src/lib/claim/__tests__/fixtures/compile-vault.json';
const key = schnorr.utils.randomPrivateKey();
const pub = schnorr.getPublicKey(key);
const account = window.restored?.address || encodeKaspaAddress(pub);
const other = encodeKaspaAddress(schnorr.getPublicKey(schnorr.utils.randomPrivateKey()));
const root = createRoot(document.getElementById('root'));
const draftId='a'.repeat(64);
if (location.search.includes('draft=') && !localStorage.getItem('covex:studio-drafts')) {
  saveDraftCovenant({id:draftId,source:'contract Vault() {}',contract:'Vault',constructor_args:[],artifact:compile});
  writeDraft(draftId,{files:{'index.html':'<p>Original page</p>'},assets:{'assets/logo.png':'AQID'},meta:{name:'A local page',event_id:'b'.repeat(64)}});
}
window.savedDraft = id => readDraft(id);
window.calls = [];
window.signatures = 0;
window.messages = 0;
window.completed = 0;
window.evidence = window.restored || { address:account };
window.fetch = async (url, opts = {}) => {
  if (url.endsWith('/compile')) {
    if (JSON.parse(opts.body).source!=='contract Vault() {}') throw Error('Wrong source');
    return Response.json(window.changed ? {...compile,script_hex:'51'} : compile);
  }
  if (url.endsWith('/utxos') && window.evidence.txid) {
    const { txid, output } = window.evidence;
    return Response.json(window.confirmed ? [{outpoint:{transactionId:txid,index:0},utxoEntry:{
      amount:output.amount,blockDaaScore:'12',scriptPublicKey:{version:0,scriptPublicKey:output.script_public_key}
    }}] : []);
  }
  if (url.endsWith('/utxos')) return Response.json([{address:account,
    outpoint:{transactionId:'cc'.repeat(32),index:0},
    utxoEntry:{amount:'300000000',blockDaaScore:'3',scriptPublicKey:'20'+bytesToHex(pub)+'ac'}}]);
  if (url.includes('/transactions/')) {
    const {txid, output} = window.evidence;
    return Response.json({transaction_id:txid,is_accepted:window.confirmed===true,outputs:[output]});
  }
  if (!url.endsWith('/covenant/broadcast')) {
    if (opts.method && opts.method !== 'GET') throw new Error('Unexpected write');
    return Response.json({}, {status:404});
  }
  const body=JSON.parse(opts.body);
  window.calls.push(body.check_only?'check':'send');
  if (body.check_only) {
    if(window.pauseReplay) await new Promise(resolve=>window.finishReplay=resolve);
    return Response.json({checked:true,may_submit:true,submitted:false,accepted:false,transaction_id:null,transactionId:null});
  }
  const id=transactionIdFor(body);
  const out=body.transaction.outputs[0];
  window.evidence = { address:account,txid:id,
    output:{index:0,amount:out.amount,script_public_key:out.scriptPublicKey.scriptPublicKey} };
  if(window.lose) throw new Error('Lost reply');
  return Response.json({transaction_id:id,transactionId:id,submitted:true,accepted:true});
};
const wallet = { activeWalletId:'Covex', appNetwork:'mainnet', address:account,
  signMessage:async()=>{ window.messages++; throw new Error('No message expected'); },
  signTransactionInputs:async(txJsonString,indexes)=>{
    window.signatures++;
    return new Promise((resolve,reject)=>{
      window.finishSignature=()=>resolve(signPsktWithKey({ privateKey:key,txJsonString,
        options:{signInputs:indexes.map(index=>({index,sighashType:1}))} }).signedJson);
      window.decline=()=>reject(new Error('Signature rejected'));
    });
  },
};
function Studio(){
  const {cid:id}=useParams();
  const entry=readMine(id);
  if(!entry||entry.txid!==window.evidence.txid||entry.index!==0||entry.artifact.script_hex!==compile.script_hex||
      entry.owner!==account||entry.source!=='contract Vault() {}'||entry.sompi!=='100000000') throw Error('Incorrect workspace');
  return <WalletContext.Provider value={wallet}>
    <p data-testid="funded-studio">{entry.submission}</p><StudioIDE/>
  </WalletContext.Provider>;
}
window.render = (mode='current') => root.render(<BrowserRouter><Routes><Route path="/studio/w/:cid" element={<Studio/>}/><Route path="/studio" element={<WalletContext.Provider value={wallet}><StudioLanding/></WalletContext.Provider>}/><Route path="/build" element={location.search.includes('draft=') ?
  <WalletContext.Provider value={wallet}><StudioLanding build/></WalletContext.Provider> : <WalletContext.Provider value={{
  ...wallet,address:mode==='other'?other:account,appNetwork:mode==='testnet'?'testnet':'mainnet'
}}><BuildCustomFund compiled={{result:compile}} source="contract Vault() {}" onFunded={()=>window.completed++} />
</WalletContext.Provider>}/></Routes></BrowserRouter>);
window.render();
`;
const output = await build({resolve:{alias:{'@':process.cwd()+'/src'}},configFile:false,publicDir:false,envDir:false,logLevel:'error',plugins:[
  react(), {name:'fixture',resolveId:id=>id==='entry'?'/test.jsx':undefined,load:id=>id==='/test.jsx'?harness:undefined},
],build:{write:false,rollupOptions:{input:'entry'}}});
const assets = new Map(output.output.map(asset=>['/'+asset.fileName,asset]));
const entry = output.output.find(f=>f.isEntry);
const css = output.output.filter(a=>a.fileName.endsWith('.css')).map(a=>a.source).join('\n');
const html = '<!doctype html><style>'+css+'</style><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="/'+entry.fileName+'"></script>';
const engines = { chromium, firefox, webkit };
for(const engine of process.argv.length>2 ? process.argv.slice(2) : ['chromium']) {
  const browser = await engines[engine].launch({executablePath:engine==='webkit'?process.env.WEBKIT_EXECUTABLE_PATH:undefined});
  try {
    for(const mode of ['accepted','lost','draft']) {
      const lose=mode==='lost', draft=mode==='draft';
      const page = await browser.newPage({viewport:lose?{width:320,height:568}:{width:1440,height:900}});
      page.setDefaultTimeout(7500);
      const issues=[];
      page.on('pageerror',e=>issues.push(e.name + ' ' + e.message.slice(0,100)));
      await page.route('**/*',route=>{
        const url=new URL(route.request().url());
        if(url.origin==='https://funding.invalid' && route.request().method()==='GET') {
          if(url.pathname==='/build'||url.pathname==='/studio'||url.pathname.startsWith('/studio/w/')) return route.fulfill({contentType:'text/html',body:html});
          if(url.pathname==='/covex-wordmark.svg') return route.fulfill({path:'public/covex-wordmark.svg',contentType:'image/svg+xml'});
          // Studio reads its installed preview SDK on mount. Serve the
          // repository file only for a plain same-origin static request.
          if(url.pathname==='/site-sdk/v1.js' && !url.search && !route.request().postData()) {
            return route.fulfill({path:'public/site-sdk/v1.js',contentType:'text/javascript'});
          }
          const asset=assets.get(url.pathname);
          if(asset) return route.fulfill({contentType:asset.fileName.endsWith('.css')?'text/css':'text/javascript',body:asset.code||asset.source});
        }
        issues.push('Unexpected request ' + url.pathname);
        return route.abort();
      });
      const ui=id=>page.getByTestId(id);
      const start = async () => {
        await ui('build-fund-check').click();
        await ui('deploy-review').waitFor();
        await page.evaluate(()=>{window.finishSignature=null;});
        await ui('build-fund-sign').click();
        await page.waitForFunction(()=>!!window.finishSignature);
      };
      const draftId='a'.repeat(64);
      const oldDraft='https://funding.invalid/build?draft='+draftId;
      await page.goto(draft?oldDraft:'https://funding.invalid/build?view=deploy#fund');
      if(draft) {
        await page.getByRole('button',{name:'Compile for review'}).click();
        assert.equal(await ui('ide-canvas').count(),0);
      }
      if(!lose && !draft) {
        await page.evaluate(()=>window.changed=true);
        await ui('build-fund-check').click();
        await ui('build-custom-fund').getByRole('alert').waitFor();
        assert.equal(await page.evaluate(()=>window.signatures),0);
        await page.evaluate(()=>window.changed=false);
        await start();
        await page.evaluate(()=>window.decline());
        await page.getByText('Signature rejected').waitFor();
        await start();
        await page.getByRole('button',{name:'Cancel'}).click();
        await page.evaluate(()=>window.finishSignature());
        await ui('build-fund-check').waitFor();
        for(const mode of ['other','testnet']) {
          await start();
          await page.evaluate(mode=>window.render(mode),mode);
          await ui('build-fund-check').waitFor();
          await page.evaluate(()=>{window.finishSignature(); window.render();});
          await page.waitForFunction(()=>!document.querySelector('[data-testid="build-fund-sign"]'));
        }
        await start();
        await page.evaluate(()=>{history.replaceState(null,'','#left');window.finishSignature();});
        await page.getByText(/Page changed/).waitFor();
        assert.deepEqual(await page.evaluate(()=>window.calls),[]);
        await start();
        await page.evaluate(()=>{ window.pauseReplay=true; window.finishSignature(); });
        await page.waitForFunction(()=>!!window.finishReplay);
        await page.evaluate(()=>window.render('other'));
        await ui('build-fund-check').waitFor();
        await page.evaluate(()=>{ window.finishReplay(); window.pauseReplay=false; window.render(); });
        assert.deepEqual(await page.evaluate(()=>window.calls),['check']);
      }
      await start();
      await page.evaluate(lose=>{ window.lose=lose;window.finishSignature(); },lose);
      const submitted=await page.waitForFunction(()=>window.evidence.txid);
      const txid=await submitted.jsonValue();
      const studio='https://funding.invalid/studio/w/'+txid;
      if(lose) {
        await page.getByText(/Submission is uncertain/).waitFor();
        assert.equal(await page.evaluate(()=>window.completed+window.messages),0);
        await page.evaluate(()=>window.render('other'));
        await ui('build-fund-check').waitFor();
        await page.evaluate(()=>window.render());
        await ui('build-funding-status').waitFor();
      }else{
        await ui('funded-studio').waitFor();
        await ui('studio-ide').waitFor();
      if (draft) await page.getByText('index.html',{exact:true}).first().waitFor();
      else await ui('ide-canvas').waitFor();
        assert.equal(await ui('funded-studio').textContent(),'accepted');
        assert.equal(page.url(),studio);
        assert.equal(await page.evaluate(()=>window.completed),draft?0:1);
        assert.equal(await page.evaluate(()=>window.messages),0);
      }
      assert.equal(await page.evaluate(()=>window.calls.filter(v=>v==='send').length),1);
      await page.addInitScript(record=>{if(window===window.top)window.restored=record;},await page.evaluate(()=>window.evidence));
      if(draft) {
        const original=await page.evaluate(id=>window.savedDraft(id),draftId);
        assert.equal(original.files['index.html'],'<p>Original page</p>');
        const copied=await page.evaluate(id=>window.savedDraft(id),txid);
        assert.equal(copied.meta.event_id,'');
        assert.equal(copied.assets['assets/logo.png'],'AQID');
        assert.equal(copied.files['index.html'],'<p>Original page</p>');
        await page.goto(oldDraft);
      } else await page.reload();
      if(lose){
        await ui('build-funding-status').waitFor();
        assert.equal(await ui('build-fund-sign').count(),0);
        await page.getByRole('button',{name:'Check confirmation'}).click();
        await page.getByText(/Confirmation is still pending/).waitFor();
        assert.equal(await ui('funded-studio').count(),0);
        await page.evaluate(()=>{window.confirmed=true;});
        await page.getByRole('button',{name:'Check confirmation'}).click();
      }
      await ui('funded-studio').waitFor();
      await ui('studio-ide').waitFor();
      if (draft) await page.getByText('index.html',{exact:true}).first().waitFor();
      else await ui('ide-canvas').waitFor();
      if (process.env.REPORT) await page.screenshot({path:process.env.REPORT+'/'+engine+'-'+mode+'.png'});
      assert.equal(page.url(),studio);
      assert.equal(await ui('funded-studio').textContent(),lose?'confirmed':'accepted');
      assert.equal(await page.evaluate(()=>window.signatures+window.messages+window.calls.length),0);
      assert.equal(await page.evaluate(()=>window.completed),lose?1:0);
      assert.deepEqual(issues,[]);
      console.log(engine,mode,'verified handoff, reload and no automatic message signing passed');
      await page.close();
    }
  } finally { await browser.close(); }
}
