// An isolated wallet and in-memory public page. No keys or signing provider.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { createServer } from 'vite';
import tailwind from '@tailwindcss/vite';
import { chromium, firefox, webkit } from 'playwright';
import process from 'node:process';

const fixture = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { schnorr } from '@noble/curves/secp256k1';
import { blake2b } from '@noble/hashes/blake2b';
import { encodeKaspaAddress } from '/src/lib/multiparty/kaspaAddress.js';
import { liveLockRecord, pageLockChange, publishLiveLock } from '/src/lib/covenantReuse.js';
import PageLockUpdate from '/src/components/PageLockUpdate.jsx';
import '/src/index.css';

const root = createRoot(document.querySelector('main'));
const owner = encodeKaspaAddress(schnorr.getPublicKey(schnorr.utils.randomPrivateKey()));
const page = '31'.repeat(32);
const record = liveLockRecord({
  txId: '23'.repeat(32), redeemHex: '51', redeemKind: 'example',
  address: encodeKaspaAddress(blake2b(Uint8Array.of(81), {dkLen:32}),{version:8}),
});
const proposal = pageLockChange(page, owner, record);
const status = window.counts = { signs:0, writes:0 };
let version=3;
async function request(url, init) {
  const {pathname,searchParams} = new URL(url, location.origin);
  if (pathname.endsWith('/terminal-config-challenge/'+page)) {
    const message='covex-config-v2:'+page+':'+version+':'+searchParams.get('digest')+':once';
    return Response.json({nonce:'once',message});
  }
  if (!pathname.endsWith('/terminal-config/'+page)) throw Error('Unexpected request');
  if (init.method==='GET') return Response.json({success:true,revision:version,config:{theme:{title:'Fixture'}}});
  const body=JSON.parse(init.body);
  if (body.signer_address !== owner || body.expected_revision !== version || body.signature !== 'explicit' ||
      body.theme.live_lock.tx_id !== record.tx_id || body.theme.title !== 'Fixture') throw Error('Unexpected update');
  status.writes++;
  return Response.json({success:true,revision:++version,content_digest:window.badReceipt?'':body.content_digest});
}
window.wallet={
  address:owner, networkMismatch:false,
  prepareWalletWindow:()=>true,
  signMessage:async (message, _, signal)=>{
    if(!/^covex-config-v2:/.test(message)||signal.aborted) throw Error('Inactive approval');
    status.signs++;
    if(window.choice==='reject')throw Error('Request rejected.');
    if(window.choice==='hold')return new Promise(done=>{window.finish=()=>{const aborted=signal.aborted;done('explicit');return aborted;};});
    return 'explicit';
  },
};
window.render=(state='active')=>{
  window.wallet.address=state==='other'?'other':owner;
  window.wallet.networkMismatch=state==='network';
  root.render(<PageLockUpdate pageId={page} proposal={proposal}
    publish={options=>publishLiveLock({...options,fetchImpl:request})}/>);
};
window.render();
`;
const server=await createServer({
  configFile:false, publicDir:false, logLevel:'error', server:{host:'127.0.0.1',port:0,hmr:false},
  optimizeDeps:{noDiscovery:true,include:['react','react-dom/client','react-dom','react/jsx-runtime','react/jsx-dev-runtime','@noble/hashes/blake2b','@noble/curves/secp256k1']},
  plugins:[tailwind(),{
    name:'isolated-page-review',enforce:'pre',
    configureServer(s){s.middlewares.use((req,res,next)=>{
      if(req.url!=='/fixture')return next();
      res.setHeader('content-type','text/html');
      res.end('<!doctype html><html class="dark"><meta name="viewport" content="width=device-width, initial-scale=1"><main style="padding:12px"></main><script type="module" src="/isolated-review.jsx"></script></html>');
    });},
    resolveId(id,importer){
      if(id==='/isolated-review.jsx') return id;
      if(importer?.endsWith('/PageLockUpdate.jsx')&&id==='./WalletContext')return '\0review';
    },
    load(id){
      if(id==='/isolated-review.jsx')return fixture;
      if(id==='\0review')return 'export function useWallet(){return window.wallet}';
    },
  }],
});
const out=process.env.REPORT_DIR;
try {
  if(out)await mkdir(out,{recursive:true});
  await server.listen();
  const origin=new URL(server.resolvedUrls.local[0]).origin;
  for (const [name,engine] of Object.entries({ chromium,firefox,webkit })) {
    const browser=await engine.launch({executablePath:name==='webkit'?process.env.WEBKIT_EXECUTABLE_PATH:undefined});
    try {
      for (const width of [320,390,1440]) {
        const page=await browser.newPage({viewport:{width,height:800}});
        const problems=[];
        page.setDefaultTimeout(10000);
        page.on('pageerror',()=>problems.push('uncaught'));
        await page.route('**/*',route=>{
          if(new URL(route.request().url()).origin===origin)return route.continue();
          problems.push('external');
          return route.abort();
        });
        await page.goto(origin+'/fixture');
        const click=label=>page.getByRole('button',{name:label,exact:true}).click();
        const wait=text=>page.getByText(text).waitFor();
        const approve=()=>click('Review page update');
        const count=()=>page.evaluate(()=>window.counts);
        const choose=value=>page.evaluate(v=>{window.choice=v;delete window.finish;},value);
        const change=value=>page.evaluate(v=>window.render(v),value);
        const fits=async()=>assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
        await page.locator('summary').click();
        await fits();
        assert.deepEqual(await count(),{signs:0,writes:0});
        if(out)await page.screenshot({path:out+'/'+name+'-'+width+'.png',fullPage:true});
        await choose('reject');
        await approve();
        await wait(/Request rejected/);
        for(const transition of ['cancel','other','network']){
          await choose('hold');
          await approve();
          await page.waitForFunction(()=>typeof window.finish==='function');
          await fits();
          if(transition==='cancel'){
            await click('Cancel');
            await wait(/Stopped waiting/);
          }else{
            await change(transition);
            await wait(/Reconnect the funding account/);
          }
          assert.equal(await page.evaluate(()=>window.finish()),true,'Pending request must be cancelled before the late reply');
          await change('active');
          await wait('Review page update');
          assert.equal((await count()).writes,0);
        }
        await choose('approve');
        await page.evaluate(()=>{window.badReceipt=true;});
        await approve();
        await wait(/receipt did not match/);
        assert.deepEqual(await count(),{signs:5,writes:1});
        await page.evaluate(()=>{window.badReceipt=false;});
        await approve();
        await wait(/Published revision 5/);
        assert.deepEqual(await count(),{signs:6,writes:2});
        assert.equal(await page.getByText('Review page update').count(),0);
        assert.deepEqual(problems,[]);
        await fits();
        await page.close();
        console.log(name,width,'page update, cancellation, stale reply, account, network and receipt checks passed');
      }
    } finally {await browser.close();}
  }
} finally {await server.close();}
