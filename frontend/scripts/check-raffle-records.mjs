// Historic raffle bookmarks. Browser records and public responses are synthetic.
// The in-memory session has only a public address and cannot sign or submit.
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import { chromium, firefox, webkit } from 'playwright';
import { readFileSync, mkdirSync } from 'node:fs';
import assert from 'node:assert/strict';

const owner='c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5';
const harness = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { WalletContext } from '/src/components/WalletContext.jsx';
import { encodeKaspaAddress } from '/src/lib/multiparty/kaspaAddress.js';
import RaffleSite from '/src/sites/raffle/RaffleSite.jsx';
import { hexToBytes } from '/src/lib/platform/codec.js';
const address = encodeKaspaAddress(hexToBytes('${owner}'));
const session = { address, activeWalletId:'Covex', appNetwork:'mainnet' };
createRoot(document.querySelector('main')).render(
  <MemoryRouter initialEntries={[location.pathname]}>
    <WalletContext.Provider value={session}>
      <Routes><Route path="/studio/c/raffle/:covenantId" element={<RaffleSite />} /></Routes>
    </WalletContext.Provider>
  </MemoryRouter>
);
`;
const result = await build({configFile:false,resolve:{alias:{'@':process.cwd()+'/src'}},publicDir:false,logLevel:'error',plugins:[
  react(),{name:'raffle-records',
    resolveId:id=>id==='records' ? '/records.jsx' : null,
    load:id=>id==='/records.jsx' ? harness : null,
  }],build:{write:false,rollupOptions:{input:'records'}}});
const assets=new Map(result.output.map(f=>['/'+f.fileName,f]));
const script=result.output.find(f=>f.isEntry);
const styles=result.output.filter(f=>f.fileName.endsWith('.css')).map(f=>`<link rel="stylesheet" href="/${f.fileName}">`).join('');
const html=`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">${styles}<main></main><script type="module" src="/${script.fileName}"></script>`;
const dir=process.env.COVEX_REVIEW_DIR;
if(dir) mkdirSync(dir,{recursive:true});
const id='a'.repeat(64), tx='b'.repeat(64);
const origin='https://records.test', path='/studio/c/raffle/'+id;
const receipt={tx_id:tx,index:1,value_sompi:50000000,redeem_hex:'6b08030000000000000008020000000000000020'+owner+'ab'};
const current={tx_id:'d'.repeat(64),index:0,unspent:true,value_sompi:250000002};
const template='5ca114c2bb48d74b0060452f3dd63b3646473a70f62378a42de35484657a1b20';
for(const [name,engine] of Object.entries({chromium,firefox,webkit})){
  const browser=await engine.launch({executablePath:name==='webkit'?process.env.WEBKIT_EXECUTABLE_PATH:undefined});
  try {
    const page=await browser.newPage({serviceWorkers:'block',viewport:{width:320,height:680}});
    page.setDefaultTimeout(6500);
    const faults=[], requests=[];
    let indexed=false, remaining=1;
    page.on('pageerror',e=>faults.push(e.message));
    page.on('popup',()=>faults.push('Unexpected handoff'));
    await page.context().routeWebSocket('**/*',ws=>{faults.push('Unexpected socket');return ws.close();});
    await page.addInitScript(({receipt,id})=>{
      localStorage.setItem('covex.event.receipts.v1', JSON.stringify([
        {...receipt,covenant_id:id,notes:'PRIVATE',tx_id:receipt.tx_id.toUpperCase()},
        {...receipt,covenant_id:id,index:2,network:'other'},
        {...receipt,covenant_id:id,index:3,redeem_hex:receipt.redeem_hex.replace('c604','ee04')},
      ]));
    },{receipt,id});
    await page.route('**/*',route=>{
      const req=route.request(), url=new URL(req.url());
      if(url.origin===origin && req.method()==='GET'){
        if(url.pathname===path) return route.fulfill({contentType:'text/html',body:html});
        const file=assets.get(url.pathname);
        if(file) return route.fulfill({contentType:file.type==='chunk'?'text/javascript':'text/css',body:file.code||file.source});
        if(url.pathname==='/api/events/listings') return route.fulfill({json:{listings:[]}});
        if(url.pathname==='/api/events/templates') return route.fulfill({json:{
          success:true,virtual_daa_score:650000000,templates:[{kind:'raffle',create:{retired:true},instances:{finished:[{
            kind:'raffle',covenant_id:id,current_coin:current,redeem_hex:'00',
            ctor_values:{ticket:100000001,fee_bps:101},receipts:indexed?[receipt]:[],
            state:{phase:6,receipts:remaining,tickets:2*remaining,receipt_template:template},
          }]}}],
        }});
      }
      if(url.origin===origin && req.method()==='POST' && url.pathname==='/api/events/templates/raffle/instances/'+id+'/receipts'){
        requests.push(req.postDataJSON());
        indexed=requests.length===3;
        return route.fulfill({json:{success:true,tx_id:tx,index:requests.length===2?9:1,covenant_id:requests.length===1?'f'.repeat(64):id}});
      }
      faults.push(req.method()+' '+url.pathname);
      return route.abort();
    });
    await page.goto(origin+path);
    const section=page.getByRole('region',{name:'My tickets'});
    const register=section.getByRole('button',{name:'Register saved receipt'});
    await register.waitFor().catch(async error=>{console.error(faults,(await page.locator('body').innerText()).slice(0,1200));throw error;});
    assert.equal(await section.locator('li').count(),1);
    assert.match(await section.innerText(),/#4 to #5/);
    assert.deepEqual(requests,[]);
    const exportLink=section.getByRole('link',{name:'Save both output records'});
    const [download]=await Promise.all([page.waitForEvent('download'),exportLink.click()]);
    const json=readFileSync(await download.path(),'utf8');
    assert.doesNotMatch(json,/PRIVATE|participant|address/);
    assert.deepEqual(JSON.parse(json),{version:1,network:'mainnet',kind:'raffle',covenant_id:id,
      event:{tx_id:current.tx_id,index:0,value_sompi:'250000002',redeem_hex:'00'},
      stub:{...receipt,value_sompi:'50000000'}});
    for(let n=1;n<=2;n++){
      await register.click();
      await section.getByText(/could not be confirmed/).waitFor();
      assert.equal(requests.length,n);
      assert.equal(await section.getByText('Indexed stub').count(),0);
    }
    await register.click();
    await section.getByText('Indexed stub').waitFor();
    assert.match(await section.innerText(),/2\.45000002 KAS to 2\.50000002 KAS/);
    assert.equal(await register.count(),0);
    assert.deepEqual(requests,[receipt,receipt,receipt]);
    if(dir) await section.screenshot({path:dir+'/'+name+'-indexed.png'});
    remaining=0;indexed=false;
    await page.reload();
    await section.getByText('Saved locally').waitFor();
    assert.equal(await register.count(),0);
    assert.equal(requests.length,3);
    assert.deepEqual(faults,[]);
    console.log(name,'matched old local owner, exact export, two conflicting replies, successful index refresh, refund limits, no re-registration after closure');
  } finally { await browser.close(); }
}
