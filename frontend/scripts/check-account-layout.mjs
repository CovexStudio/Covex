// From frontend, run node scripts/check-account-layout.mjs after building dist.
// Every request stays inside this fixture. No wallet session or service is required.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {resolve} from 'node:path';
import {chromium,firefox,webkit} from 'playwright';
import {createCovexProvider} from '../src/wallet/ext/providerShape.js';
import {PAGE_MESSAGES,PROVIDER_EVENTS} from '../src/wallet/ext/messages.js';
import {encodeKaspaAddress} from '../src/lib/multiparty/kaspaAddress.js';

const root=resolve(process.env.FRONTEND_DIST || 'dist');
const origin='https://covex.studio';
const id='a'.repeat(64);
const addr=encodeKaspaAddress(Buffer.alloc(32,42));
const script=encodeKaspaAddress(Buffer.alloc(32,3),{version:8});
const records=[{contract:'SixRotate',address:script,covenant_id:id,txid:'f'.repeat(64),
  sompi:'20000000',owner:addr,saved_at:1797770000000}];
const report=process.env.COVEX_REPORTS;
if(report)fs.mkdirSync(report,{recursive:true});
const other=encodeKaspaAddress(Buffer.alloc(32,45));
const second=encodeKaspaAddress(Buffer.alloc(32,5),{version:8});
const maximum='18446744073709551615';
async function check(browser,engine,width) {
 const ctx=await browser.newContext({viewport:{width,height:width===568?320:800},locale:'en-US',reducedMotion:'reduce',hasTouch:width<600,serviceWorkers:'block'});
 const errors=[], reads=[], checks=[];
 let mode='ready', project='ready', release, pending;
 const hold=()=>new Promise(done=>{release=done;});
 const headers={'Cache-Control':'no-store'};
 await ctx.routeWebSocket('**/*',ws=>ws.close());
 await ctx.route('**/*',async r=>{
  const req=r.request(),url=new URL(req.url()),p=decodeURIComponent(url.pathname);
  if(url.origin!==origin)return r.abort();
  if(req.method()!=='GET'){errors.push(req.method()+' '+p);return r.abort();}
  if(p.startsWith('/api/')){
    reads.push(decodeURIComponent(req.url()));
    if(p==='/api/address/balances'){
      checks.push({network:url.searchParams.get('network'),addresses:url.searchParams.get('addresses')?.split(',')});
      const balances=[{address:script,balance:maximum},{address:second,balance:'1'}];
      if(mode==='malformed')return r.fulfill({headers,json:{network:'mainnet',balances:[balances[0],balances[0]]}});
      if(mode==='partial')balances.pop();
      if(mode==='hold')await pending;
      return r.fulfill({headers,json:{network:'mainnet',balances}}).catch(()=>{});
    }
    if(p==='/api/platform/studio/projects'&&project!=='ready'){
      if(project==='error')return r.fulfill({status:400,json:{error:'Unavailable'}});
      if(project==='malformed')return r.fulfill({json:{projects:'invalid'}});
      await pending;
      return r.fulfill({json:{projects:[{cid:'9'.repeat(64),name:'Previous account only'}]}}).catch(()=>{});
    }
    if(p==='/api/platform/studio/projects')return r.fulfill({json:{projects:[{cid:id,rev:83,name:'SixRotate',updated:1786666666}]}});
    return r.fulfill({json:{projects:[]}});
  }
  const src=resolve(root,'.'+(req.isNavigationRequest()?'/index.html':p));
  if(!src.startsWith(root+'/')||!fs.statSync(src,{throwIfNoEntry:false})?.isFile())return r.fulfill({status:404});
  return r.fulfill({path:src});
 });
 const page=await ctx.newPage();
 page.setDefaultTimeout(15000);
 await page.addInitScript({content:`if (window===window.top && location.origin==='https://covex.studio'){
 localStorage.setItem('covex_terms_accepted','1')
 localStorage.setItem('covex:my-covenants',${JSON.stringify(JSON.stringify(records))})
 {
 localStorage.setItem('covex:studio-session',JSON.stringify({'${addr}':{token:'isolated-fixture',expires:Date.now()/1000+3600}}))
 localStorage.setItem('covex_connected_wallet','Covex')
 localStorage.setItem('covex_connected_wallet_at',String(Date.now()))
 const PAGE_MESSAGES=${JSON.stringify(PAGE_MESSAGES)},PROVIDER_EVENTS=${JSON.stringify(PROVIDER_EVENTS)}
 window.covex=(${createCovexProvider.toString()})(async type=>{
   switch(type){case PAGE_MESSAGES.REQUEST_ACCOUNTS:case PAGE_MESSAGES.GET_ACCOUNTS:return [window.next||'${addr}']
    case PAGE_MESSAGES.GET_NETWORK:return 'mainnet'
    case PAGE_MESSAGES.GET_PUBLIC_KEY:return (window.next?'2d':'2a').repeat(32)
    case PAGE_MESSAGES.GET_BALANCE:return {available:'879000000'}
    default:throw Error('Read-only test wallet')
   }
 })
 }
 }`})

 page.on('pageerror',err=>errors.push(err.message));
 const home=page.getByTestId('my-covenants');
 const screen=async label=>{
   await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
   assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Unexpected horizontal scroll in '+label);
   if(report)await page.screenshot({path:resolve(report,engine+'-covenants-'+width+'-'+label+'.png')});
 };
 const save=async rows=>page.evaluate(value=>{
   localStorage.setItem('covex:my-covenants',JSON.stringify(value));
   window.dispatchEvent(new StorageEvent('storage',{key:'covex:my-covenants'}));
 },rows);
 const refresh=async()=>page.evaluate(()=>window.dispatchEvent(new StorageEvent('storage',{key:'covex:studio-session'})));
 await page.goto(origin+'/studio/my-covenants');
 await page.locator('.cv-record').first().waitFor();
 await page.locator('.cv-record details').filter({hasText:/revision 83/i}).waitFor();
 await page.evaluate(()=>document.fonts.ready);
 assert.equal(await page.locator('.cv-record').count(),1);
 assert.equal(await page.getByRole('searchbox',{name:'Find a covenant'}).count(),0);
 const primary=page.locator('.cv-record > a');
 assert.equal(await primary.getAttribute('href'),'/studio/w/'+id);
 await screen('one');
 const row=await page.locator('.cv-record').first().boundingBox();
 const position=await primary.boundingBox();
 console.log(engine,width,JSON.stringify({rowTop:row.y,rowBottom:row.y+row.height,actionBottom:position.y+position.height}));
 if(width===568){
   // A first visit includes the full risk notice. Keep the primary action
   // reachable by ordinary scrolling even with 320 CSS pixels of height.
   await primary.scrollIntoViewIfNeeded();
   await screen('landscape-scroll');
 }
 assert(position.height>=44 && position.y+position.height<=500,'Studio action must fit near the top');
 assert(await primary.evaluate(e=>{const r=e.getBoundingClientRect();return e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));}));
 const notice=page.locator('.welcome-notice-dismiss');
 await page.evaluate(()=>window.scrollTo(0,0));
 await notice.click();
 await notice.waitFor({state:'hidden'});
 await screen('returning');
 const compact=await primary.boundingBox();
 const first=await home.locator('.cv-record').first().boundingBox();
 console.log(engine,width,'returning',JSON.stringify({rowTop:first.y,rowBottom:first.y+first.height,actionBottom:compact.y+compact.height}));
 assert(compact.height>=44 && compact.y+compact.height<=Math.min(500,page.viewportSize().height));
 assert(await primary.evaluate(e=>{const r=e.getBoundingClientRect();return e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));}));
 for (const selector of ['.cv-record summary','.cv-script-check>summary','.pd-settings>summary']){
   const trigger=page.locator(selector).first();
   await trigger.click();
   assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Unexpected horizontal scroll');
   await trigger.click();
 }
 assert(!reads.some(p=>p.includes(script)),'Script balance requests require explicit approval');
 const long={...records[0],contract:'Shared treasury '.repeat(9),covenant_id:'b'.repeat(64),sompi:maximum};
 await save([...records,long]);
 const search=page.getByRole('searchbox',{name:'Find a covenant'});
 await search.waitFor();
 assert.equal(await page.locator('.cv-record').count(),2);
 assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 const longRow=home.locator('.cv-record').filter({hasText:'Shared treasury'});
 const exact=async (locator,value)=>assert.equal((await locator.innerText()).replace(/[,\s]/g,''),value+'KAS');
 await exact(longRow.locator('.pd-money'),'184467440737.09551615');
 await longRow.scrollIntoViewIfNeeded();
 await screen('many');
 await search.fill('no match');
 await page.getByRole('heading',{name:'No matches'}).waitFor();
 await page.getByRole('button',{name:'Clear search'}).click();
 assert.equal(await page.locator('.cv-record').count(),2);
 if(width===390){
   const unlinked={...records[0],contract:'Unlinked draft',address:second,covenant_id:'c'.repeat(64),owner:'',sompi:null};
   await save([...records,long,unlinked]);
   const orphan=home.locator('.cv-record').filter({hasText:'Unlinked draft'});
   await orphan.getByText('Browser record without a linked account').waitFor();
   await orphan.getByText('Recorded amount unavailable').waitFor();
   assert.equal(await orphan.getByRole('link',{name:'Verify in Studio'}).getAttribute('href'),'/studio/w/'+unlinked.covenant_id);
   await orphan.locator('summary').click();
   await screen('unlinked');
   const original=await page.evaluate(()=>localStorage.getItem('covex:my-covenants'));
   let warning='';
   page.once('dialog',async dialog=>{warning=dialog.message();await dialog.dismiss();});
   await orphan.getByRole('button',{name:'Remove from list'}).click();
   assert.match(warning,/cannot spend funds/i);
   assert.equal(await page.evaluate(()=>localStorage.getItem('covex:my-covenants')),original);
   assert.equal(await home.locator('.cv-record').count(),3);
   await orphan.locator('summary').click();
   await search.fill('Shared treasury');
   await longRow.waitFor();
   assert.equal(await home.locator('.cv-record').count(),1);
   const retry=home.getByRole('button',{name:'Retry'});
   project='malformed';await refresh();
   await retry.waitFor();await screen('malformed');
   project='error';
   const failed=page.waitForResponse(r=>r.url().includes('/api/platform/studio/projects')&&r.status()===400);
   await retry.click();await failed;
   await retry.waitFor();
   project='ready';await retry.click();
   await retry.waitFor({state:'hidden'});
   await home.getByText('Checking saved projects').waitFor({state:'hidden'});
   assert.equal(await search.inputValue(),'Shared treasury');
   assert.equal(await home.locator('.cv-record').count(),1);
   await home.getByRole('button',{name:'Clear search'}).click();
   await home.locator('.cv-record details').filter({hasText:/revision 83/i}).waitFor();
   const panel=home.locator('.cv-script-check');
   await panel.locator(':scope > summary').click();
   await panel.getByText('Review addresses (2)').click();
   assert.deepEqual((await panel.locator('code').allTextContents()).sort(),[script,second].sort());
   await panel.getByText(/Server logs may link them/).waitFor();
   await screen('consent');
   assert(!reads.some(p=>p.includes(script)||p.includes(second)),'Disclosure must not send script addresses');
   assert.equal(checks.length,0);
   const submit=panel.getByRole('button',{name:'Check balances'});
   mode='malformed';await submit.click();
   await panel.getByRole('alert').waitFor();await panel.getByRole('alert').scrollIntoViewIfNeeded();await screen('balance-error');
   assert.equal(checks.length,1);
   assert.equal(checks[0].network,'mainnet');
   assert.deepEqual(checks[0].addresses.sort(),[script,second].sort());
   mode='partial';await submit.click();
   await panel.getByText(/No total available/).waitFor();
   await panel.getByText('Unavailable',{exact:true}).waitFor();
   assert.equal(await panel.locator('strong').count(),0);
   await panel.locator('.cv-script-reading').scrollIntoViewIfNeeded();
   await screen('unavailable');
   mode='ready';await submit.click();
   await panel.getByText(/across checked addresses/).waitFor();
   await exact(panel.locator('strong'),'184467440737.09551616');
   await panel.locator('.cv-script-reading').scrollIntoViewIfNeeded();
   await screen('balances');
   await page.evaluate(()=>{
     const now=Date.now.bind(Date);
     Date.now=()=>now()+61000;
     window.dispatchEvent(new Event('focus'));
   });
   await panel.getByText(/Reading expired/).waitFor();
   assert.equal(await panel.locator('.cv-script-reading').count(),0);
   await panel.getByText(/Reading expired/).scrollIntoViewIfNeeded();
   await screen('expired');
   mode='hold';pending=hold();
   const started=page.waitForRequest(req=>req.url().includes('/api/address/balances?'));
   await submit.click();await started;
   await panel.getByRole('button',{name:'Cancel check'}).click();
   release();await submit.waitFor();
   assert.equal(await panel.locator('.cv-script-reading').count(),0);
   await save({malformed:true});
   await home.getByText(/Browser records unavailable/).waitFor();await screen('storage-error');
   await save([...records,long,unlinked]);
   await longRow.waitFor();
   project='hold';pending=hold();
   const loading=page.waitForRequest(req=>req.url().includes('/api/platform/studio/projects'));
   await refresh();await loading;
   await home.getByText('Checking saved projects').waitFor();
   await page.evaluate(a=>{window.next=a;window.covex._emit('accountsChanged',[a]);},other);
   await home.getByText('Sign in to Studio to see saved projects.').waitFor();
   release();
   await page.waitForTimeout(250);
   assert.equal(await home.locator('.cv-record').count(),1);
   assert.equal(await orphan.count(),1);
   assert.equal(checks.length,4);
   assert.doesNotMatch(await home.textContent(),/Previous account only|SixRotate|Shared treasury/);
   await screen('switched');
 }
 assert.deepEqual(errors,[]);
 console.log(engine,width,'passed');
 await ctx.close();
}
for(const engine of (process.env.ENGINES||'chromium firefox webkit').split(' ')){
 const executablePath=engine==='webkit'?process.env.WEBKIT_EXECUTABLE_PATH:engine==='chromium'?process.env.COVEX_CHROME:undefined;
 const browser=await {chromium,firefox,webkit}[engine].launch({executablePath});
 try {
   for(const width of [568,390,320,640,768,1366])await check(browser,engine,width);
 } finally {await browser.close();}
}
