// From frontend after building: FRONTEND_DIST=dist ENGINES=chromium WIDTHS="390 1440"
// COVEX_REPORTS=/absolute/evidence node scripts/check-studio-return.mjs
// Each request is answered from a local file or an inert synthetic GET fixture.
// No real provider, wallet, signing keys, account prompts or remote destinations.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { chromium, firefox, webkit, expect } from '@playwright/test';
import { createCovexProvider } from '../src/wallet/ext/providerShape.js';
import { PAGE_MESSAGES, PROVIDER_EVENTS } from '../src/wallet/ext/messages.js';
import { encodeKaspaAddress } from '../src/lib/multiparty/kaspaAddress.js';
import { detailsFixture } from '../src/lib/platform/__tests__/eventDetailsFixture.js';
import { saveSourceDraft } from '../src/lib/sourceProject.js';

const root=realpathSync(process.env.FRONTEND_DIST || 'dist');
const reports=process.env.COVEX_REPORTS;
if(reports) mkdirSync(reports,{recursive:true});
const origin='https://covex.studio';
const owner=encodeKaspaAddress(Buffer.alloc(32,42));
const other=encodeKaspaAddress(Buffer.alloc(32,45));
const cid='12'.repeat(32), unknown='97'.repeat(32), token='64'.repeat(32);
const hash=value=>createHash('sha256').update(value).digest('hex');
const ownerEvent=detailsFixture({owner_address:owner,owner_xonly:'2a'.repeat(32),network:'mainnet'});
const visitorEvent=detailsFixture({owner_address:other,owner_xonly:'2d'.repeat(32),network:'mainnet',
  id:'cd'.repeat(32),ui:{review:'pending',version:2}});
// studio_ws::summary omits owner. A current, scoped session binds this row.
const summary={cid,rev:3,files:2,name:'In progress',created:1796421354,updated:1796427547};
const workspace={...summary,owner,network:'mainnet'};
const funded={owner,covenant_id:cid,txid:'ec'.repeat(32),index:1,script_hash:'26'.repeat(32),
  network:'mainnet',submission:'confirmed',saved_at:1797770000007};
const source=new Map();
saveSourceDraft('mainnet','2'.repeat(32),{name:'Only source',active:'script',buffers:{script:'7 OpEqual'}},
  {setItem:(k,v)=>source.set(k,v),getItem:k=>source.get(k)});
const press=async target=>target.click();
const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
const settle=page=>page.evaluate(async()=>{
  await document.fonts.ready;
  await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
});

// Install the same known provider surface as check-account-layout. Count even
// property reads on the unprivileged Roadmap, including reads before React.
const bootstrap='if(self===top && location.origin==='+JSON.stringify(origin)+'){'+
  'const PAGE_MESSAGES='+JSON.stringify(PAGE_MESSAGES)+',PROVIDER_EVENTS='+JSON.stringify(PROVIDER_EVENTS)+';'+
  'const stub=('+createCovexProvider.toString()+');'+
  'const owner='+JSON.stringify(owner)+';'+
  '('+(function install(make,account,types) {
    localStorage.setItem('covex_terms_accepted','1');
    const audit=window.__returnAudit={provider:0,methods:[],files:[],storage:[],appeared:false};
    const active=localStorage.getItem('covex_connected_wallet')==='Covex';
    // accountsChanged([]) locks a Covex provider. A navigation must not
    // silently unlock the synthetic wallet and recreate the previous owner.
    let address=sessionStorage.getItem('fixture.activeAddress')??account;
    const provider=make(async method=>{
      audit.methods.push(method);
      switch(method) {
        case types.GET_ACCOUNTS: case types.REQUEST_ACCOUNTS:return address?[address]:[];
        case types.GET_NETWORK:return 'mainnet';
        case types.GET_PUBLIC_KEY:return (address===account?'2a':'2d').repeat(32);
        case types.GET_BALANCE:return {available:'879000000'};
        case types.DISCONNECT:return {revoked:true};
        default:window.__studioViolation('Unexpected provider operation');throw Error('Read-only test provider');
      }
    });
    window.__returnAccount=next=>{
      address=next;
      sessionStorage.setItem('fixture.activeAddress',address);
      provider._emit('accountsChanged',address?[address]:[]);
    };
    for(const key of ['covex','kaspa','kasware','kaspium','ethereum']) {
      Object.defineProperty(window,key,{configurable:true,get(){
        audit.provider++;
        return key==='covex'&&active?provider:undefined;
      }});
    }
    const original=Storage.prototype.getItem;
    Storage.prototype.getItem=function(key) {
      if(/^covex(?::studio-(?:session|draft:)|:my-covenants|_connected_wallet)/.test(key)) audit.storage.push(key.split(':').slice(0,2).join(':'));
      return original.call(this,key);
    };
    for(const name of ['get','getAll','openCursor','openKeyCursor','getAllKeys','put','add','delete','clear']) {
      const method=IDBObjectStore.prototype[name];
      if(!method) continue;
      IDBObjectStore.prototype[name]=function(...args) {
        if(this.transaction.db.name==='covex.studio.local') audit.files.push(this.name+'.'+name);
        return method.apply(this,args);
      };
    }
    new MutationObserver(()=>{
      if(document.querySelector('.site-header a[href="/studio"]')) audit.appeared=true;
    }).observe(document,{subtree:true,childList:true});
    if('serviceWorker' in navigator) {
      navigator.serviceWorker.register=async()=>{throw new DOMException('Offline fixture','SecurityError');};
    }
  }).toString()+')(stub,owner,PAGE_MESSAGES);}';

async function run(browser,engine,width) {
  const handheld=width<768, prefix=engine+'-'+width+'-studio-return';
  const context=await browser.newContext({viewport:{width,height:handheld?822:900},hasTouch:handheld,
    locale:'en-US',reducedMotion:'reduce'});
  const report={engine,width,isolated:true,states:[],errors:[],passed:false};
  const problems=report.errors;
  const fixture={events:[],saved:[],stage:'start',requests:[],wait:null};
  const trace=()=>fixture.requests.filter(r=>r.stage===fixture.stage);
  const scope=stage=>{fixture.stage=stage;};
  // Header visibility precedes the lazy pricing page. Require both reads to
  // finish on the current document before a cross-document navigation.
  const pricingReads=()=>Promise.all(['/api/tiers','/api/paid-status'].map(async path=>{
    const response=await page.waitForResponse(r=>new URL(r.url()).pathname===path);
    assert.equal(response.status(),200,path);
    assert.equal(await response.finished(),null,path+' did not finish');
    assert.equal(typeof await response.json(),'object',path);
  }));
  await context.exposeBinding('__studioViolation',(_,message)=>problems.push(message));
  await context.addInitScript({content:bootstrap});
  context.on('serviceworker',()=>problems.push('Unexpected service worker'));
  await context.routeWebSocket('**/*',ws=>{ws.close();});
  await context.route('**/*',async route=>{
    const req=route.request(), url=new URL(req.url()), path=url.pathname;
    const blocked=reason=>{problems.push(reason+' '+path);return route.abort();};
    if(req.method()!=='GET'||url.origin!==origin) return blocked('Unexpected '+req.method());
    if(path==='/sw.js'||req.headers()['service-worker']==='script')return blocked('Worker request');
    if(path==='/dag/')return route.fulfill({contentType:'text/html',body:'<!doctype html><title>DAG</title>'});
    if(path.startsWith('/dag-api/'))return route.fulfill({json:{}});
    if(path.startsWith('/api/')) {
      const ownerQuery=url.searchParams.get('owner');
      const session=req.headers()['x-covex-studio'];
      if(session && (session!==token||path!=='/api/platform/studio/projects'))return blocked('Unexpected session header');
      if(path.includes('/studio/')&&path!=='/api/platform/studio/projects')return blocked('Project file request');
      if(/\/(?:auth|sign|broadcast|relay|publish|wallet)(?:\/|$)/.test(path))return blocked('Unexpected capability');
      const item={stage:fixture.stage,path,owner:ownerQuery===owner?'A':ownerQuery===other?'B':ownerQuery?'invalid':null};
      fixture.requests.push(item);
      const send=(json,status=200)=>route.fulfill({status,headers:{'cache-control':'no-store'},json});
      if(path==='/api/platform/studio/projects'){
        if(session!==token)return blocked('Unauthenticated workspace request');
        return send({ok:true,projects:fixture.saved});
      }
      if(path==='/api/platform/projects') {
        if(ownerQuery && ![owner,other].includes(ownerQuery))return blocked('Unrelated owner');
        if(ownerQuery===owner && fixture.wait){
          const wait=fixture.wait;
          await wait.pending;
          // The client may have cancelled the old account request.
          return send({ok:true,projects:[ownerEvent]}).catch(()=>{});
        }
        if(ownerQuery && fixture.unavailable)return send({ok:false,error:'Unavailable'},503);
        return send({ok:true,projects:ownerQuery===owner?fixture.events:[]});
      }
      if(path==='/api/platform/projects/'+visitorEvent.id)return send({ok:true,project:visitorEvent});
      if(/^\/api\/platform\/projects\/[a-f0-9]{64}$/.test(path))return send({ok:false,error:'Not found'},404);
      if(path.endsWith('/instances'))return send({ok:true,instances:[],children:{complete:true,coins:[]}});
      if(path==='/api/status')return send({ok:true,network:'mainnet',node_connected:false});
      return send({ok:true,projects:[],items:[]});
    }
    if(/^\/assets\/(?:StudioIDE|IdePicker|LocalWorkspace|StudioExample|LocalGallery|library)-/i.test(path)) {
      fixture.requests.push({stage:fixture.stage,path:'library asset'});
    }
    const file=resolve(root,'.'+(req.isNavigationRequest()?'/index.html':decodeURIComponent(path)));
    if(!file.startsWith(root+sep)||!statSync(file,{throwIfNoEntry:false})?.isFile()||
      !realpathSync(file).startsWith(root+sep))return route.fulfill({status:404});
    return route.fulfill({path:file});
  });
  const page=await context.newPage();
  page.setDefaultTimeout(7500);
  page.on('pageerror',error=>problems.push(error.message));
  page.on('popup',()=>problems.push('Unexpected popup'));
  const header=page.locator('nav.site-header');
  const menu=header.locator('.site-header-menu');
  const nav=header.getByRole('link',{name:'Studio',exact:true});
  const account=header.locator('.wallet-account-trigger:visible');
  const audit=()=>page.evaluate(()=>window.__returnAudit);
  const go=async(stage,path)=>{
    scope(stage);
    const [res]=await Promise.all([
      page.goto(origin+path,{waitUntil:'domcontentloaded'}),
      path==='/pricing'?pricingReads():Promise.resolve()
    ]);
    assert.equal(res.status(),200);
  };
  const screen=async(label,expected,capture=false)=>{
    await expect(header).toBeVisible();
    if(handheld && await menu.getAttribute('aria-expanded')!=='true')await menu.tap();
    await expect(header.getByRole('link',{name:'Pricing',exact:true})).toBeVisible();
    await expect(nav,label).toHaveCount(expected?1:0);
    await settle(page);
    const visible=header.locator('a[href="/studio"]:visible');
    assert.equal(await visible.count(),expected?1:0,label);
    if(expected){
      await expect(nav).toHaveAttribute('href','/studio');
      await expect(nav.locator('img,svg,i')).toHaveCount(0);
      assert((await nav.boundingBox()).height>=44,label+' touch target');
      await nav.click({trial:true});
    }else{
      await expect(header.locator('a[href="/studio"]')).toHaveCount(0);
    }
    const geometry=await page.evaluate(()=>({
      overflow:document.documentElement.scrollWidth-document.documentElement.clientWidth,
      header:document.querySelector('.site-header').scrollWidth-document.querySelector('.site-header').clientWidth
    }));
    assert.equal(geometry.overflow,0,label+' overflow');
    assert.equal(geometry.header,0,label+' header overflow');
    const seen=await audit();
    assert(seen.files.every(file=>file==='index.getAllKeys'),label+' read project contents instead of keys');
    report.states.push({label,expected,files:[...new Set(seen.files)],seen:seen.appeared,
      requests:trace().filter(r=>r.owner||r.path.includes('/studio/')).map(({path,owner})=>[path,owner]),...geometry});
    if(reports&&capture)await page.screenshot({path:resolve(reports,prefix+'-'+label+'.png')});
    assert.deepEqual(problems,[]);
  };
  const anonymous=async label=>{
    await screen(label,false,true);
    const seen=await audit();
    assert.equal(seen.appeared,false,label+' flashed Studio');
    assert(!trace().some(r=>r.owner||r.path.includes('/studio/')||r.path==='library asset'),label+' requested a project list or editor');
  };
  const noExample=async()=>{
    await expect(page.getByTestId('ide-picker')).toBeVisible();
    const title=page.locator('#ide-picker-title');
    await expect(title).toHaveText('Studio');
    await expect(title.locator('svg,img,i')).toHaveCount(0);
    await expect(button(page,'Open by ID')).toBeVisible();
    await expect(button(page,'New draft')).toBeVisible();
    await expect(button(page,'Import project')).toBeVisible();
    await expect(page.locator('.studio-example, .studio-example-stage, iframe[title*="Nightwalk" i]')).toHaveCount(0);
    await expect(button(page,'Open example')).toHaveCount(0);
    await expect(page.getByTestId('ide-picker')).not.toContainText(/Nightwalk/i);
  };
  const seed=async(withSession=false)=>{
    await page.evaluate(({owner,other,token,cid,withSession,source})=>{
      sessionStorage.setItem('fixture.activeAddress',owner);
      localStorage.setItem('covex_connected_wallet','Covex');
      localStorage.setItem('covex_connected_wallet_at',String(Date.now()));
      if(withSession)localStorage.setItem('covex:studio-session',JSON.stringify({[owner]:{token,expires:Date.now()/1000+3600}}));
      else localStorage.removeItem('covex:studio-session');
      localStorage.setItem('covex:my-covenants',JSON.stringify([
        {owner:other,covenant_id:cid,txid:'ef'.repeat(32),index:0,claimed:true,saved_at:1797770000000},
        {owner,covenant_id:'67'.repeat(32),txid:'bc'.repeat(32),index:0,claimed:true,saved_at:1797770000001},
      ]));
      for(const [key,value] of source) sessionStorage.setItem(key,value);
      for(const network of ['mainnet',null]){
        const scope=JSON.stringify([owner,'mainnet',network,'Covex']);
        sessionStorage.setItem('covex.studio.exists.'+scope,String(Date.now()));
      }
    },{owner,other,token,cid,withSession,source:[...source]});
  };
  const roster=async(stage,show,session=false)=>{
    await seed(session);
    await go(stage,'/pricing');
    await expect(account).toHaveAttribute('title',new RegExp('^'+owner));
    await expect.poll(()=>trace().some(r=>r.owner==='A')).toBe(true);
    if(session)await expect.poll(()=>trace().some(r=>r.path==='/api/platform/studio/projects')).toBe(true);
    await screen(stage,show,show);
    if(!show)assert.equal((await audit()).appeared,false,stage+' used a stale Studio hint');
  };
  const saveMine=rows=>page.evaluate(rows=>{
    localStorage.setItem('covex:my-covenants',JSON.stringify(rows));
    window.dispatchEvent(new StorageEvent('storage',{key:'covex:my-covenants'}));
  },rows);
  try {
    await go('fresh','/pricing');
    await anonymous('fresh');
    assert.equal(await page.evaluate(async()=>!!indexedDB.databases &&
      (await indexedDB.databases()).some(db=>db.name==='covex.studio.local')),false,'Created an empty Studio database');
    await go('blank-library','/studio?pick=1');
    await noExample();
    await expect(page.locator('.local-item')).toHaveCount(0);
    const intro=page.locator('.library-intro');
    await expect(intro).toContainText('Open a funded covenant by ID');
    const build=intro.getByRole('link',{name:'Build a covenant'});
    await expect(build).toHaveAttribute('href','/build');
    await expect(page.getByRole('heading',{name:'Local drafts'})).toBeVisible();
    await expect(page.locator('.site-header a[href="/studio"]')).toHaveCount(0);
    await settle(page);
    const actions=await page.locator('.studio-access,.library-intro a,.draft-entry button').evaluateAll(nodes=>nodes.map(node=>{
      const {x,y,width,height}=node.getBoundingClientRect();
      return {x,y,width,height,edge:document.documentElement.clientWidth};
    }));
    assert.equal(actions.length,4);
    for(const action of actions)assert(action.height>=44 && action.width>=44 && action.x>=0 && action.x+action.width<=action.edge+.01,'Clipped Studio chooser action');
    assert(actions[0].y<actions[1].y && actions[1].y<actions[2].y,'Open the funded event before offering a local draft');
    if(reports)await page.screenshot({path:resolve(reports,prefix+'-studio-landing.png')});
    await button(page,'New draft').focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog').getByRole('heading',{name:'New draft'})).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(button(page,'New draft')).toBeFocused();
    await go('cancelled-new-draft','/pricing');
    await anonymous('cancelled-new-draft');
    const picker=page.getByRole('dialog',{name:'Import project'});
    await go('import','/studio?import=1');
    await expect(picker.locator('input[type=file]')).toBeVisible();
    await picker.press('Escape');
    await expect(picker).toHaveCount(0);
    await noExample();
    await go('new','/studio?new=1');
    await expect(page.getByRole('dialog',{name:'New project'})).toBeVisible();
    await press(button(page,'Create project'));
    await expect(page).toHaveURL(/\/studio\/w\/local-[0-9a-f]{32}$/);
    const id=new URL(page.url()).pathname.split('/').pop();
    const name=page.getByLabel('Project name',{exact:true});
    await expect(name).toHaveValue('Untitled design');
    const blank=await page.evaluate(id=>new Promise((done,fail)=>{
      const req=indexedDB.open('covex.studio.local',1);
      req.onerror=()=>fail(req.error);
      req.onsuccess=()=>{
        const db=req.result;
        const read=db.transaction('current').objectStore('current').get(id);
        read.onerror=()=>fail(read.error);
        read.onsuccess=()=>{db.close();done(read.result.design);};
      };
    }),id);
    assert.deepEqual(Object.keys(blank.files).sort(),['app.js','index.html','style.css']);
    assert.equal(blank.files['app.js'].text,'');
    assert.match(blank.files['index.html'].text,/<body>\s*<script src="app\.js"><\/script>\s*<\/body>/i);
    assert.equal(blank.program.source,'');
    await name.fill('Returning design');
    await expect(page.getByText('Saved in this browser',{exact:true})).toBeVisible();
    await go('saved','/pricing');
    await screen('saved',true,true);
    await Promise.all([pricingReads(),page.reload({waitUntil:'domcontentloaded'})]);
    await screen('reloaded',true);
    const key='covex.draft.visibility.v1.'+hash('design/'+id);
    const restricted=hash(key+'/mainnet/'+owner);
    const setVisibility=value=>page.evaluate(({key,value})=>{
      const oldValue=localStorage.getItem(key);
      if(value===null)localStorage.removeItem(key);else localStorage.setItem(key,value);
      window.dispatchEvent(new StorageEvent('storage',{storageArea:localStorage,key,oldValue,newValue:value}));
    },{key,value});
    await setVisibility(restricted);
    await screen('private-logged-out',false);
    await Promise.all([pricingReads(),page.reload({waitUntil:'domcontentloaded'})]);
    await anonymous('private-after-reload');
    await setVisibility('invalid');
    await screen('damaged-private',false);
    await setVisibility(restricted);
    await roster('private-owner',true);
    await page.evaluate(next=>window.__returnAccount(next),other);
    await expect(account).toHaveAttribute('title',new RegExp('^'+other));
    await screen('private-foreign',false);
    await page.evaluate(()=>window.__returnAccount(''));
    await expect(account).toHaveCount(0);
    await setVisibility(null);
    await screen('shared-again',true);
    await nav.click();
    await noExample();
    const row=page.locator('.local-item').filter({hasText:'Returning design'});
    await expect(row).toHaveCount(1);
    await press(row.getByRole('button',{name:/^Remove /}));
    const remove=page.getByRole('dialog',{name:'Remove local project'});
    await remove.getByRole('checkbox').check();
    await press(button(remove,'Remove this copy'));
    await expect(row).toHaveCount(0);
    await go('removed','/pricing');
    await anonymous('removed');

    await go('unknown','/studio/c/'+unknown);
    await expect(page.getByRole('heading',{name:'Event not found',exact:true})).toBeVisible();
    await expect(page.getByRole('link',{name:'Back to Explore',exact:true})).toHaveAttribute('href','/');
    await expect(header.locator('a[href="/studio"]')).toHaveCount(0);
    await go('after-404','/pricing');
    await anonymous('after-404');
    await go('visitor','/studio/c/'+visitorEvent.id);
    await expect(page.locator('[data-event-id="'+visitorEvent.id+'"]')).toBeVisible();
    await go('after-visit','/pricing');
    await anonymous('after-visit');
    await go('unknown-editor','/studio/w/'+unknown);
    await expect(page.locator('.studio-restore')).toBeVisible();
    await go('after-editor','/pricing');
    await anonymous('after-editor');

    // The old timestamp, another account's claim, an unassociated public
    // source, and a valid-looking workspace for the wrong session are inert.
    fixture.events=[visitorEvent,{...ownerEvent,network:'testnet-10'},{...ownerEvent,id:'invalid'}];
    fixture.saved=[{...workspace,owner:other},{...workspace,owner:''},{...workspace,cid:'invalid'},
      {...workspace,network:'testnet-10'},{...summary,files:0},{...summary,rev:0},{...summary,files:'2'}];
    await roster('unrelated',false,true);
    fixture.events=[];
    fixture.saved=[workspace];
    await roster('workspace',true,true);
    fixture.saved=[summary];
    await roster('session-summary',true,true);
    await page.evaluate(()=>{
      localStorage.removeItem('covex:studio-session');
      window.dispatchEvent(new StorageEvent('storage',{key:'covex:studio-session'}));
    });
    await screen('session-ended',false);
    fixture.saved=[];
    await saveMine([{...funded,claimed:true},{...funded,owner:other},{...funded,submission:'refused'}]);
    await screen('claim-only',false);
    await saveMine([{...funded,submission:'accepted'}]);
    await screen('accepted-funding',true);
    await saveMine([]);
    await screen('forgotten-funding',false);
    await saveMine([funded]);
    await screen('confirmed-funding',true);
    await saveMine([]);
    await screen('empty-again',false);
    fixture.events=[{...ownerEvent,listed_now:false}];
    await roster('unlisted',true);
    await page.evaluate(next=>window.__returnAccount(next),other);
    await expect(account).toHaveAttribute('title',new RegExp('^'+other));
    await screen('other-account',false);

    fixture.events=[ownerEvent];
    await roster('published',true);
    await page.evaluate(()=>window.__returnAccount(''));
    await expect(account).toHaveCount(0);
    await screen('disconnected',false);

    // Hold A's response while changing to B, then deliver A after B's
    // empty roster. Neither the old row nor an old cache hint may appear.
    let release;
    fixture.wait={pending:new Promise(resolve=>{release=resolve;}),release:()=>release()};
    await roster('checking',false);
    await page.evaluate(next=>window.__returnAccount(next),other);
    await expect(account).toHaveAttribute('title',new RegExp('^'+other));
    await expect.poll(()=>trace().some(r=>r.owner==='B')).toBe(true);
    fixture.wait.release();
    fixture.wait=null;
    await screen('late-owner',false);
    assert.equal((await audit()).appeared,false,'late response exposed the old owner');
    fixture.unavailable=true;
    await roster('unavailable',false);
    fixture.unavailable=false;

    await seed(true);
    await go('roadmap','/roadmap');
    await expect(page.locator('h1').first()).toBeVisible();
    await anonymous('roadmap');
    const roadmap=await audit();
    assert.equal(roadmap.provider,0,'Roadmap inspected a provider');
    assert.deepEqual(roadmap.methods,[]);
    assert.deepEqual(roadmap.files,[]);
    assert.deepEqual(roadmap.storage,[]);
    assert.deepEqual(problems,[]);
    report.passed=true;
    console.log(prefix,report.states.length+' header checks passed');
  } catch(error) {
    if(reports)await page.screenshot({path:resolve(reports,prefix+'-failed.png')}).catch(()=>{});
    throw Error(prefix+' at '+fixture.stage+': '+error.message,{cause:error});
  } finally {
    fixture.wait?.release();
    if(reports)writeFileSync(resolve(reports,prefix+'.json'),JSON.stringify(report,null,2)+'\n');
    await context.close();
  }
}

const engines={chromium,firefox,webkit};
for(const name of (process.env.ENGINES||'chromium').trim().split(/\s+/)){
  assert(Object.hasOwn(engines,name),'Unknown browser');
  const browser=await engines[name].launch({executablePath:name==='webkit'?process.env.WEBKIT_EXECUTABLE_PATH:undefined});
  try {
    for(const width of (process.env.WIDTHS||'390 1440').trim().split(/\s+/).map(Number)) {
      assert(Number.isInteger(width)&&width>=320&&width<=1920);
      await run(browser,name,width);
    }
  } finally {await browser.close();}
}
