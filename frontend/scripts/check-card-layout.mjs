// Exercise the real listing grid. --live uses anonymous GETs and local bookmarks
// only. The optional connected profile is a read-only synthetic provider offline.
import assert from 'node:assert/strict';
import { placementFixture } from './placement-fixture.mjs';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { chromium, firefox, webkit } from 'playwright';
import { createCovexProvider } from '../src/wallet/ext/providerShape.js';
import { PAGE_MESSAGES, PROVIDER_EVENTS } from '../src/wallet/ext/messages.js';
import { encodeKaspaAddress } from '../src/lib/multiparty/kaspaAddress.js';
import { TERMS_ACCEPTED_KEY } from '../src/lib/legalGate.js';

const live = process.argv.includes('--live');
const folder = process.env.COVEX_REPORTS;
const dir = resolve(process.env.FRONTEND_DIST || 'dist');
const origin = 'https://covex.studio';
const widths = (process.env.WIDTHS || '320 360 375 390 393 402 412 430 440 540 555 600 632 639 768 820 844 892 1024 1279 1280 1366 1440 1536 1920 2560').split(' ').map(Number);
const id = i => (i+1).toString(16).padStart(64,'0');
const projects = ['Race', 'Open challenge', 'Chess', 'League', 'League', 'Awaiting settlement', 'Closed', 'Refund', 'Match', 'Standalone', 'One', 'Active'].map((name,i)=>({
  id:id(i), owner_address:'kaspa:fixture-'+i, created_at:1700000000+i,
  record:{name, kind:{title:'Game',action:i%2?'Participate':'Open'}, summary:i%3 ? 'Awaiting a participant.' : ''},
}));
projects[0].record.name='A very long challenge title with a continuous identifier ' + 'R'.repeat(65);
projects[1].record.summary='The deadline has passed. Each participant can check the original terms. '.repeat(5);
projects[2].record.card={label:'Claim winnings',hover:'lift',badge:'Open',show:['pot','coins'],button:'outline'};
projects[3].hidden=true;
projects[5].record.card={mode:'code',code:{size:64,sha256:id(9)}};
projects[5].card_code={review:'passed',sha256:id(9)};
projects[6].cover={review:'passed',type:'image/svg+xml',sha256:id(8)};
projects[7].cover={review:'passed',type:'image/png',sha256:id(7)};
projects[8].record.card={video:'match.webm'};
projects[8].ui={version:1,review:'passed'};
const sample = {ok:true,projects,removed:{success:true,removed:[]},instances:Object.fromEntries(projects.map((p,i)=>[p.id,{
  ok:true,project:p.id,instances:[{txid:p.id,index:0,value:i===0?'1':i===2?'8900000000000000':String(i*1e8),unspent:true}],
}]))};

// Delayed bundle and a missing node observation must never look like a verified zero.
sample.instances[id(11)].node_read=false;

async function fixtures(page,connected) {
  await page.routeWebSocket('**/*',ws=>ws.close());
  if(connected){
    const address=encodeKaspaAddress(Buffer.alloc(32,42));
    await page.addInitScript({content:`(()=>{
      if(window!==window.top)return;
      const PAGE_MESSAGES=${JSON.stringify(PAGE_MESSAGES)}, PROVIDER_EVENTS=${JSON.stringify(PROVIDER_EVENTS)};
      localStorage.setItem(${JSON.stringify(TERMS_ACCEPTED_KEY)},"1");
      localStorage.setItem('covex_connected_wallet','Covex');
      localStorage.setItem('covex_connected_wallet_at',String(Date.now()));
      window.covex=(${createCovexProvider.toString()})(async type=>{
        if([PAGE_MESSAGES.REQUEST_ACCOUNTS,PAGE_MESSAGES.GET_ACCOUNTS].includes(type))return ['${address}'];
        if(type===PAGE_MESSAGES.GET_NETWORK)return 'mainnet';
        if(type===PAGE_MESSAGES.GET_PUBLIC_KEY)return '2a'.repeat(32);
        if(type===PAGE_MESSAGES.GET_BALANCE)return {available:'0'};
        throw Error('Read only');
      });
    })()`});
  }
  await page.route('**/*',async r=>{
    const u=new URL(r.request().url()),path=u.pathname;
    if(r.request().method()!=='GET')return r.abort();
    if(path==='/sw.js')return r.fulfill({status:404,body:''});
    if (path.startsWith('/dag-api/')) return r.fulfill({json:{}});
    if (path.startsWith('/dag/')) return r.fulfill({contentType:'text/html',body:'<!doctype html><title>Offline graph</title>'});
    if(path==='/api/explore/bundle'){
      await new Promise(done=>setTimeout(done,150));
      return r.fulfill({json:sample});
    }
    if(path==='/api/paid-status'){
      const owner=Number(u.searchParams.get('address')?.split('-').at(-1));
      return r.fulfill({json:placementFixture(u,['MAX','PRO','BUILDER',null][owner%4])});
    }
    if(path.endsWith('/card'))return r.fulfill({contentType:'text/html',body:'<main>Custom project</main>'});
    if(path.endsWith('/cover-video') && process.env.CARD_TEST_VIDEO)return r.fulfill({path:process.env.CARD_TEST_VIDEO,contentType:'video/webm'});
    if(path.endsWith('/cover')){
      await new Promise(done=>setTimeout(done,650));
      if(path.includes(id(7)))return r.fulfill({path:resolve(dir,'apple-touch-icon.png')});
      return r.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 400"><rect width="640" height="400" fill="#206e67"/></svg>'});
    }
    if(u.pathname==='/api/covenants') return r.fulfill({json:{network:'mainnet',covenants:[],offset:0,total:0}});
    if(path.startsWith('/api/'))return r.fulfill({json:{ok:true,covenants:[],ids:[],events:[],projects:[]}});
    const file=resolve(dir,'.'+(r.request().isNavigationRequest()&&!path.endsWith('.html')?'/index.html':path));
    if(u.origin!==origin||!file.startsWith(dir+sep))return r.abort();
    return readFile(file).then(()=>r.fulfill({path:file}),()=>r.fulfill({status:404,body:''}));
  });
}

// Runs inside each engine. Measure the actual boxes, including ancestors with
// overflow constraints, then scroll each action into reach without clicking it.
function inspectCards(hit) {
  const box=e=>e.getBoundingClientRect();
  const fail=[];
  const covers=(a,b)=>a.top<=b.top+1&&a.left<=b.left+1&&a.bottom>=b.bottom-1&&a.right>=b.right-1;
  const overlap=(a,b)=>Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>1&&Math.min(a.right,b.right)-Math.max(a.left,b.left)>1;
  const tiles=[...document.querySelectorAll('.ev-dir-card')];
  const rows=new Map();
  let minBottom=Infinity,points=0;
  if(!tiles.length || document.documentElement.scrollWidth>innerWidth+1)fail.push('directory');
  for(const [i,tile] of tiles.entries()){
    const check=(ok,message)=>{if(!ok)fail.push(i+' '+message)};
    const card=tile.querySelector('article');
    const body=card.querySelector('.cs-xcard-body,.cxc-platform');
    const art=card.querySelector('.cs-xcard-cover,.cxc-hit');
    const meta=body.querySelector('.cx-card-head[data-platform-meta]');
    const foot=body.querySelector('.cx-card-foot');
    const bar=foot.querySelector('.cx-pactions');
    const tier=meta.querySelector('[data-event-tier]');
    const amount=foot.querySelector('.cx-pmeta-tvl');
    const bookmark=meta.querySelector('.cx-card-save button.ev-bookmark[aria-label][aria-pressed]');
    const details=bar.querySelector('a.cx-pact-details');
    const primary=bar.querySelector('a.cx-pact-main');
    const actions=[bookmark,details,primary];
    check(card.querySelectorAll('a,button').length===4&&bar.querySelectorAll('a,button').length===2&&
      actions.every(Boolean)&&new Set(actions).size===3,'per-card action count and placement');
    check(tier.textContent.trim()!==''&&amount.textContent.trim()!=='','tier and amount');
    const rect=box(card),buttons=box(bar);
    const style=getComputedStyle(card);
    check([style.marginTop,style.marginBottom,style.paddingTop,style.paddingRight].every(v=>parseFloat(v)===0),'prose spacing');
    const href='/studio/c/'+card.dataset.eventId;
    check(art.getAttribute('href')===href&&primary.getAttribute('href')===href&&details.getAttribute('href')===href+'?details','event links');
    const gap=rect.bottom-buttons.bottom;
    minBottom=Math.min(minBottom,gap);
    check(gap>=12,'padding '+gap);
    check(covers(box(tile),rect)&&rect.width>0,'wrapper');
    check(!overlap(box(art),box(body)),'art overlaps body');
    const row=Math.round(rect.top+scrollY);
    if(rows.has(row))check(Math.abs(rows.get(row)-(buttons.bottom+scrollY))<1.5,'uneven baseline '+[rows.get(row),buttons.bottom+scrollY,rect.bottom+scrollY,gap,scrollY].join(' '));
    rows.set(row,buttons.bottom+scrollY);
    for(const peer of tiles.slice(0,i))check(!overlap(box(tile),box(peer)),'neighbor');
    const title=meta.querySelector('h3');
    if(title)check(title.scrollHeight<=title.clientHeight+1&&title.scrollWidth<=title.clientWidth+1&&
      covers(box(meta),box(title))&&!overlap(box(title),box(foot)),'complete event name must clear the balance and actions');
    const pieces=[art,meta,foot];
    for(const group of [meta,foot]){
      const items=[...group.children];
      for(const [index,item] of items.entries()){
        check(covers(box(group),box(item))&&box(item).width>0&&box(item).height>0,'outside row '+item.className);
        for(const peer of items.slice(0,index))check(!overlap(box(peer),box(item)),'overlap in '+group.className);
      }
    }
    for(const [j,el] of pieces.entries()){
      const r=box(el);
      check(r.width>0&&r.height>0&&covers(rect,r)&&(!j||covers(box(body),r)),'outside '+el.className);
      if(j)check(!overlap(r,box(pieces[j-1])),'overlap '+el.className);
    }
    for(const el of [tile,card,body,...pieces.slice(1),bar,tier,amount,...actions]){
      check(el.scrollHeight<=el.clientHeight+1&&el.scrollWidth<=el.clientWidth+1,'scroll '+el.className+' '+[el.scrollHeight,el.clientHeight,el.scrollWidth,el.clientWidth,getComputedStyle(el).overflowWrap,getComputedStyle(el).whiteSpace].join(' '));
    }
    for(const [j,el] of actions.entries()){
      check(covers(el===bookmark?box(meta):buttons,box(el))&&box(el).height>=44&&box(el).width>=44,'button '+j);
      for(const peer of actions.slice(0,j))check(!overlap(box(peer),box(el)),'actions overlap');
      for(let up=el.parentElement;up&&up!==document.body;up=up.parentElement){
        const {overflowX,overflowY}=getComputedStyle(up);
        const outer=box(up),inner=box(el);
        // Keep room for the 2px focus outline and 2px offset on every side.
        if(overflowX!=='visible')check(inner.left>=outer.left+4&&inner.right<=outer.right-4,'clipped horizontally by '+up.className);
        if(overflowY!=='visible')check(inner.top>=outer.top+4&&inner.bottom<=outer.bottom-4,'clipped vertically by '+up.className);
      }
    }
    if(hit){
      for(const el of actions){
        el.scrollIntoView({block:'center',behavior:'instant'});
        const {left,right,top,bottom}=box(el);
        for(const [x,y] of [[(left+right)/2,(top+bottom)/2],[left+9,top+9],[right-9,bottom-9]]){
          const found=document.elementFromPoint(x,y);
          check(el.contains(found),'blocked '+el.className+' by '+found?.tagName+' '+found?.className);
          points++;
        }
      }
    }
  }
  return {cards:tiles.length,minBottom,points,fail};
}

if(folder)await mkdir(folder,{recursive:true});
for(const engine of (process.env.ENGINES||'chromium firefox webkit').split(' ')){
  const browser=await {chromium,firefox,webkit}[engine].launch({executablePath:engine==='webkit'?process.env.WEBKIT_EXECUTABLE_PATH:engine==='chromium'?process.env.COVEX_CHROME:undefined});
  try {
    for (const route of ['/explore','/']) for(const connected of (live?[false]:[false,true])){
      const page=await browser.newPage({reducedMotion:connected?'reduce':'no-preference',hasTouch:true,deviceScaleFactor:connected?2:1,viewport:{width:555,height:900}});
      const errors=[];
      page.on('pageerror',e=>errors.push(live ? e.name : e.message.slice(0,120)));
      if (!live) await page.addInitScript(() => { if (window === window.top && 'serviceWorker' in navigator) navigator.serviceWorker.register = async () => ({}); });
      if(live)await page.route('**/*',r=>new URL(r.request().url()).pathname!=='/sw.js'&&['GET','HEAD','OPTIONS'].includes(r.request().method())?r.continue():r.abort());
      else await fixtures(page,connected);
      const cards=page.locator('.ev-dir-card');
      const wait=async()=>{
        await cards.first().waitFor();
        const count=page.locator('.ev-count[data-listed-count]');
        await count.waitFor();
        if (!live) {
          assert.equal(await count.innerText(),projects.length+' listings');
          assert.equal(await cards.locator('[data-event-id]').evaluateAll(nodes=>new Set(nodes.map(n=>n.dataset.eventId)).size),projects.length);
          await page.getByText('Balance unavailable',{exact:true}).first().waitFor();
        }
        if(connected)await page.locator('nav.site-header .wallet-account-trigger:visible').first().waitFor();
      };
      const measure=async(label,hit=true)=>{
        const result=await page.evaluate(inspectCards,hit);
        assert.deepEqual(result.fail,[],engine+' '+label+' '+result.fail.slice(0,6).join(', '));
        console.log(engine,route,connected?'fixture wallet':'guest',label,result.cards,result.points,result.minBottom);
      };
      await page.goto(origin+route+'?sort=name',{waitUntil:'domcontentloaded'});
      await wait();
      await measure('initial',false);
      await page.evaluate(()=>document.fonts.ready);
      await page.waitForTimeout(800);
      if(!live){
        assert.equal(await cards.count(),projects.length);
        await page.locator('iframe[data-card-frame]').waitFor({state:'attached'});
        await page.locator('.ev-balance-detail summary').first().waitFor({state:'attached'});
        if (!connected && process.env.CARD_TEST_VIDEO && engine === "chromium") {
          await page.waitForFunction(()=>document.querySelector("video[data-cover-video]")?.videoWidth>0);
        }
      }
      for(const width of (connected?[320,390,555,820,1440]:widths)){
        await page.setViewportSize({width,height:width===844?390:width<600?844:960});
        await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r()))));
        await measure(String(width));
        if (!live&&!connected&&width===390) {
          const tile=cards.filter({has:page.locator('.ev-balance-detail summary')}).first();
          const save=tile.locator('.ev-bookmark');
          const primary=tile.locator('.cx-pact-main');
          await primary.hover();
          await primary.evaluate(el=>Promise.all(el.getAnimations().map(anim=>anim.finished.catch(()=>{}))));
          assert.equal(await primary.evaluate(el=>getComputedStyle(el).transform),'none','action lifted out of its row');
          await tile.locator('.cs-xcard-cover,.cxc-hit').focus();
          for(const next of [save,tile.locator('.cx-pact-details'),primary]){
            await page.keyboard.press('Tab');
            assert(await next.evaluate(el=>el===document.activeElement&&getComputedStyle(el).outlineStyle!=='none'));
          }
          const detail=tile.locator('.ev-balance-detail');
          await page.keyboard.press('Tab');
          assert(await detail.locator('summary').evaluate(el=>el===document.activeElement));
          await page.keyboard.press('Enter');
          assert(await detail.evaluate(el=>el.open&&/\d+ sompi/.test(el.innerText)));
          await page.keyboard.press('Enter');
          assert(await detail.evaluate(el=>!el.open));
          await save.tap();
          assert.equal(await save.getAttribute('aria-pressed'),'true');
          await save.tap();
          assert.equal(await save.getAttribute('aria-pressed'),'false');
        }
        if (folder&&!live&&!connected&&[390,1366].includes(width)) {
          const note=page.locator('.ev-balance-detail summary').first();
          await note.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
          await page.screenshot({path:resolve(folder,engine+(route==='/'?'-home':'-explore')+'-notice-'+width+'.png')});
        }
        if(folder&&live&&[390,540,555,632,820,1440].includes(width)){
          await page.evaluate(()=>scrollTo({top:0,behavior:'instant'}));
          await page.screenshot({path:resolve(folder,engine+(route==='/'?'-home':'')+'-grid-'+width+'.png'),fullPage:true});
          for(const [pattern,key] of [[/tic tac toe/i,'tic'],[/connect four/i,'connect']]){
            const card=cards.filter({hasText:pattern}).first();
            if(await card.count()){
              await card.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
              await page.waitForTimeout(150);
              await card.screenshot({path:resolve(folder,engine+(route==='/'?'-home':'')+'-'+key+width+'.png')});
            }
          }
        }
      }
      if(!live) {
        const input=page.locator('#explorer-search');
        await cards.first().locator('.ev-bookmark').click();
        await input.fill('League');
        await page.waitForFunction(()=>document.querySelectorAll('.ev-dir-card').length===2);
        assert.equal(await page.locator('.ev-count').innerText(),'2 of 12 listings');
        await measure('filtered');
        await input.fill('');
        await page.waitForFunction(n=>document.querySelectorAll('.ev-dir-card').length===n,projects.length);
        await page.reload({waitUntil:'domcontentloaded'});
        await wait();
        await page.setViewportSize({width:540,height:900});
        await page.evaluate(async()=>{
          await document.fonts.ready;
          document.documentElement.style.fontSize='20px';
          await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
        });
        await measure('increased text');
        await page.evaluate(async()=>{
          document.body.style.zoom='1.25';
          await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
        });
        await measure('zoom');
      }
      assert.deepEqual(errors,[]);
      await page.close();
    }
  }finally{await browser.close()}
}
