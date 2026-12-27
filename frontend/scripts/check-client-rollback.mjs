// Two real static builds served in sequence, sharing only a disposable browser
// profile. Run in an isolated network namespace with loopback only.
import assert from 'node:assert/strict';
import { networkInterfaces } from 'node:os';
import { createServer } from 'node:http';
import { resolve, extname, sep } from 'node:path';
import { readFileSync, statSync, realpathSync, existsSync, mkdirSync } from 'node:fs';
import { chromium } from 'playwright';

assert(Object.values(networkInterfaces()).flat().every(x => x.internal), 'Use a loopback-only network namespace.');
assert(process.env.COVEX_PREVIOUS_DIST,'Provide the preserved previous frontend dist.');
const reports = process.env.COVEX_REPORTS;
if (reports) mkdirSync(reports,{recursive:true});
function build(path) {
  const root=realpathSync(path);
  const release=JSON.parse(readFileSync(resolve(root,'release.json')));
  const html=readFileSync(resolve(root,'index.html'),'utf8');
  const entry=html.match(/<script[^>]+type="module"[^>]+src="([^"]+\.js)"/)?.[1];
  assert.match(release.frontend_git,/^[0-9a-f]{40}$/);
  assert(entry?.startsWith('/assets/') && existsSync(resolve(root,'.'+entry)));
  assert(existsSync(resolve(root,'sw.js')));
  return {root,entry,revision:release.frontend_git};
}
const previous=build(process.env.COVEX_PREVIOUS_DIST);
const candidate=build(process.env.FRONTEND_DIST || 'dist');
assert.notEqual(previous.entry,candidate.entry,'Supply two distinct static builds');
const draft='covex:studio-drafts';
const v1='covex.mainnet.outpoints.v1', v2='covex.mainnet.outpoints.v2';
const txid='de'.repeat(32);
const spent=['ab'.repeat(32)+':0'];
const receipt={id:txid,spent,until:null,createdAt:Date.now()};
const original={
  [draft]: JSON.stringify([{id:'cd'.repeat(32),name:'Synthetic local event',source:'contract Rollback()',modified:Date.now()}]),
  [v1]: JSON.stringify([{id:txid,spent,until:Date.now()+295000}]),
  [v2]: JSON.stringify([receipt]),
};
const mime={'.js':'text/javascript','.css':'text/css','.html':'text/html','.json':'application/json','.wasm':'application/wasm',
  '.ico':'image/x-icon','.woff2':'font/woff2','.woff':'font/woff','.png':'image/png','.jpg':'image/jpeg','.svg':'image/svg+xml','.webp':'image/webp'};
let active=previous, wrongMime=false, reads=0, writes=0, navigations=0, missing=0, lookupState='offline';
let holdReplacement=false;
const server=createServer((req,res)=>{
  const reply=(status,type,body='')=>{
    res.writeHead(status,{'Content-Type':type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
    res.end(body);
  };
  if (!['GET','HEAD'].includes(req.method)) { writes++; return reply(405,'text/plain'); }
  const path=new URL(req.url,'http://127.0.0.1').pathname;
  if (holdReplacement && path==='/sw.js') {
    // A changed script without skipWaiting stays installed behind the
    // current controller. This fixture is served only by the loopback test.
    return reply(200,'application/javascript',"self.addEventListener('install',()=>{});");
  }
  if (path==='/api/covenants/'+txid) reads++;
  if (path.startsWith('/api/covenants/'+txid)) {
    if (lookupState==='missing' || (lookupState==='mixed' && path.includes('%3A0'))) return reply(404,'application/json','{"error":"Missing fixture"}');
    if (lookupState==='malformed') return reply(200,'application/json','{}');
    if (lookupState==='delayed') return setTimeout(()=>reply(404,'application/json','{}'),500);
  }
  if (/^\/(?:api|wallet|dag|ws)(?:\/|$)/.test(path)) return reply(503,'application/json','{"error":"Isolated read"}');
  const nav=req.headers['sec-fetch-mode']==='navigate';
  if(wrongMime && /^\/assets\/LogicStudio-[^/]+\.js$/.test(path)) {
    missing++;
    return reply(200,'text/html','<!doctype html><title>Missing module</title>');
  }
  let file=resolve(active.root,'.'+path);
  if(nav && (!existsSync(file)||statSync(file).isDirectory())) file=resolve(active.root,'index.html');
  if(!file.startsWith(active.root+sep)||!existsSync(file)||!statSync(file).isFile()||
      !realpathSync(file).startsWith(active.root+sep))return reply(404,'text/plain');
  return reply(200,mime[extname(file)]||'application/octet-stream',readFileSync(file));
});
server.on('upgrade',(_,socket)=>socket.destroy());
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin='http://127.0.0.1:'+server.address().port;
const browser=await chromium.launch();
const context=await browser.newContext({serviceWorkers:'allow',reducedMotion:'reduce',viewport:{width:390,height:844}});
const page=await context.newPage();
const errors=[];
// A service worker's own fetch can omit Sec-Fetch-Dest. Count actual
// main-frame requests, including documents delivered from CacheStorage.
page.on('request',req=>{
  if(req.isNavigationRequest() && !req.serviceWorker() && req.frame()===page.mainFrame()) navigations++;
});
page.on('pageerror',err=>errors.push(err.name));
page.setDefaultTimeout(15000);
const shot=async label=>{if(reports)await page.screenshot({path:resolve(reports,label+'.png')});};
const navigate=path=>page.goto(origin+path,{waitUntil:'domcontentloaded'});
const button=name=>page.getByRole('button',{name,exact:true});
const state=()=>page.evaluate(keys=>Object.fromEntries(keys.map(k=>[k,localStorage.getItem(k)])),Object.keys(original));
const preserved=async()=>assert.deepEqual(await state(),original,'Draft and both receipt records must survive unchanged');
const manifest=async()=>{
  const shell=await page.evaluate(async()=>({
    entry:document.querySelector('script[type="module"][src]')?.getAttribute('src'),
    revision:(await (await fetch('/release.json',{cache:'no-store'})).json()).frontend_git,
  }));
  assert.deepEqual(shell,{entry:active.entry,revision:active.revision});
};
const lookup=async()=>{
  const before=reads;
  await navigate('/recover?id='+txid);
  await page.waitForFunction(value=>document.querySelector('input[placeholder="Transaction ID"]')?.value===value,txid);
  const expected=active===candidate ? /Lookup unavailable/ : /Covenant not found, or it has no recovery data/;
  await page.getByText(expected).waitFor();
  assert(reads>before,'Recovery must issue a read for the original transaction.');
  await manifest();
};
const currentWorker=()=>page.waitForFunction(()=>navigator.serviceWorker.controller?.scriptURL.endsWith('/sw.js?site=10'));
try {
  await lookup();
  await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
  await page.evaluate(async originals=>{
    for(const [k,v] of Object.entries(originals)) localStorage.setItem(k,v);
    await caches.open('unrelated-app-cache');
  },original);
  await lookup();
  await page.waitForFunction(async()=>!!await caches.match('/index.html'));
  await preserved();
  console.log('Baseline',previous.revision,'controlled and cached. Recovery lookup observed.');

  active=candidate;
  const before=navigations;
  await lookup();
  await currentWorker();
  await button('Reload Covex').waitFor();
  await shot('stale-worker');
  assert.equal(navigations,before+1,'A worker change must wait for an explicit reload.');
  assert(await page.evaluate(()=>caches.has('unrelated-app-cache')));
  await preserved();
  await Promise.all([page.waitForEvent('domcontentloaded'),button('Reload Covex').click()]);
  await page.getByPlaceholder('Transaction ID').waitFor();
  assert.equal(await button('Reload Covex').count(),0);
  await manifest();
  await preserved();
  console.log('Candidate',candidate.revision,'stale controller detected. One explicit reload.');
  for(const mode of ['missing','mixed','malformed']) {
    lookupState=mode;
    await button('Look up').click();
    await page.getByText(mode==='missing'?/Covenant not found, or it has no recovery data/:/Lookup unavailable/).waitFor();
    assert.equal(await page.getByText(/Covenant not found/).count(),Number(mode==='missing'));
  }
  lookupState='delayed';
  await button('Look up').click();
  await page.getByPlaceholder('Transaction ID').fill('ba'.repeat(32));
  await page.waitForTimeout(1100);
  assert.equal(await page.getByText(/Covenant not found|Lookup unavailable/).count(),0);
  lookupState='offline';
  console.log('Only a confirmed miss is absent. Failed, mixed, malformed and stale lookups were not treated as missing.');

  await navigate('/studio?new=1');
  await button('Create project').click();
  await page.getByTestId('ide-canvas').waitFor();
  const link=new URL(page.url()).pathname;
  assert.match(link,/^\/studio\/w\/local-[a-f0-9]{32}$/);
  const code=page.getByLabel('Code of index.html',{exact:true});
  await page.locator('.local-tabs').getByRole('button',{name:'Code',exact:true}).click();
  await code.click();
  await page.keyboard.press('Control+a');
  await page.keyboard.insertText('<h1>Rollback proof</h1>');
  await page.getByText('Saved in this browser',{exact:true}).waitFor();
  const stored=()=>page.evaluate(id=>new Promise((resolve,reject)=>{
    const db=indexedDB.open('covex.studio.local',1);
    db.onerror=()=>reject(db.error);
    db.onsuccess=()=>{
      const tx=db.result.transaction('current');
      const read=tx.objectStore('current').get(id);
      db.result.close();
      read.onerror=()=>reject(read.error);
      read.onsuccess=()=>resolve(JSON.stringify(read.result));
    };
  }),link.split('/').pop());
  const design=await stored();
  assert(design.includes('Rollback proof'));
  await preserved();
  console.log('Saved a local Studio draft through the editor.');

  wrongMime=true;
  const initial=navigations;
  await navigate('/design');
  await page.getByText('Page files unavailable',{exact:true}).waitFor();
  await page.waitForTimeout(500);
  assert(missing>0);
  assert.equal(navigations,initial+1,'No automatic chunk reload');
  await preserved();
  assert.equal(await stored(),design);
  await shot('missing-chunk');
  wrongMime=false;
  await button('Reload Page').click();
  await page.getByTestId('logic-studio').waitFor();
  assert.equal(navigations,initial+2,'Only the requested reload');
  await preserved();
  console.log('Missing module served as HTML. User retry recovered without clearing the profile.');

  active=previous;
  await lookup();
  await page.waitForFunction(()=>navigator.serviceWorker.controller?.scriptURL.endsWith('/sw.js'));
  await page.getByPlaceholder('Transaction ID').waitFor();
  await preserved();
  assert.equal(await stored(),design);
  await shot('previous-lookup');
  console.log('Earlier client retained the lookup route, unresolved receipt and draft.');
  active=candidate;
  await lookup();
  await currentWorker();
  await preserved();
  await navigate(link);
  await page.getByTestId('ide-canvas').waitFor();
  await page.locator('.local-tabs').getByRole('button',{name:'Code',exact:true}).click();
  assert((await code.innerText()).includes('Rollback proof'));
  await preserved();
  await shot('draft-restored');
  assert.equal(writes,0,'No signing or submit request is part of this test.');
  assert.deepEqual(errors,[]);
  console.log('Restored the original draft with its exact text. No write request or page error.');

  // Same URL, different bytes. The browser has not fired controllerchange.
  const alert=page.getByRole('complementary',{name:'Site update'});
  assert.equal(await alert.count(),0);
  const documents=navigations;
  holdReplacement=true;
  await page.evaluate(async()=>{
    const reg=await navigator.serviceWorker.ready;
    await reg.update();
  });
  await page.waitForFunction(async()=>{
    const reg=await navigator.serviceWorker.getRegistration();
    return reg.waiting?.state==='installed' && reg.waiting.scriptURL===reg.active?.scriptURL
      && navigator.serviceWorker.controller===reg.active;
  });
  await alert.getByText(/New wallet requests are paused/).waitFor();
  await alert.getByText(/close all Covex tabs/).waitFor();
  await button('Covex update · Minimize').click();
  await button('Update required · Show steps').click();
  await alert.getByText(/check any pending transfer/).waitFor();
  await preserved();
  assert.equal(await stored(),design);
  assert.equal(navigations,documents,'No automatic reload while an update waits');
  assert.equal(writes,0);
  assert.deepEqual(errors,[]);
  await shot('waiting-worker');
  console.log('Same URL replacement still waiting. Visible update and recovery steps, receipts and draft intact.');

} catch(error) {
  await shot('failure');
  console.error('Stage:',new URL(page.url()).pathname,'navigations',navigations,'reads',reads,'writes',writes,'missing',missing,'errors',errors);
  throw error;
} finally {
  await browser.close();
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
}
