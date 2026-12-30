// From frontend after building, e.g.
// FRONTEND_DIST=dist COVEX_REPORTS=/absolute/evidence ENGINES=chromium WIDTHS="320 390 768 1440" node scripts/check-build-actions.mjs
// A fresh browser profile, static build bytes and local GET replies only.
// No API calls leave Playwright. No real wallet, keys, fees or transactions.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { chromium, firefox, webkit, expect } from '@playwright/test';
import { encodeKaspaAddress } from '../src/lib/multiparty/kaspaAddress.js';

const root=realpathSync(process.env.FRONTEND_DIST || 'dist');
const folder=resolve(process.env.COVEX_REPORTS || 'test-results/build-actions');
mkdirSync(folder,{recursive:true});
const origin='http://localhost';
const indexDigest=createHash('sha256').update(readFileSync(resolve(root,'index.html'))).digest('hex');
const address=encodeKaspaAddress(Buffer.alloc(32,42));
const projects=['Orchard','Beacon','Harbor','Transit'].map((name,i)=>({
  id:String(i+1).repeat(64), owner_address:encodeKaspaAddress(Buffer.alloc(32,i%2 ? 42 : 45)),
  created_at:1700000000+i, listed_now:true, record:{name,summary:name+' sample event',kind:{title:'Game'}},
}));
const sample={
  ok:true,projects,removed:{success:true,complete:true,removed:[]},
  instances:Object.fromEntries(projects.map((p,i)=>[p.id,{
    ok:true,project:p.id,node_read:true,children:{complete:true,coins:[]},
    instances:[{txid:p.id,index:0,value:String((i+1)*100000000),unspent:true}],
  }])),
};
// Run GUIDES=only when reviewing just the supporting pages.
const guideScreens=['about','developers','readme','whitepaper','missing-page'].map(id=>({
  id,path:'/'+id,selector:'#main-content',
}));
const screens=process.env.GUIDES==='only'?guideScreens:[
  {id:'hero',path:'/',selector:'.covex-hero-actions'},
  {id:'listings',path:'/explore',selector:'.explore-build-band'},
  {id:'portfolio',path:'/address/'+address,selector:'[data-testid="address-empty"]'},
  ...guideScreens,
];

function fixture(path) {
  if(path==='/api/explore/bundle')return sample;
  if(path==='/api/explore/removed-pages')return sample.removed;
  if(path==='/api/platform/projects')return {ok:true,projects};
  if(path==='/api/status')return {network:'mainnet',node_connected:false};
  if(path==='/api/paid-status')return {status:'free'};
  if(path==='/api/address/'+address)return {address,network:'mainnet',offset:0,covenants:[],total_covenants:0};
  if(path==='/api/events')return {network:'mainnet',address,events:[]};
  if(path==='/api/profile/'+address+'/names')return {ok:true,names:[]};
  if(path==='/api/address/balances')return {network:'mainnet',balances:[]};
  const coin=path.match(/^\/api\/platform\/projects\/([a-f0-9]{64})\/instances$/)?.[1];
  if(coin && sample.instances[coin])return sample.instances[coin];
  return {ok:true,covenants:[],ids:[],events:[],projects:[],templates:[]};
}

async function isolate(context,report,ready) {
  await context.routeWebSocket('**/*',ws=>{
    const url=new URL(ws.url());
    if(url.hostname!=='localhost'||!['/api/ws','/ws'].includes(url.pathname))report.errors.push('Unexpected socket '+url.pathname);
    ws.close();
  });
  await context.route('**/*',async route=>{
    const req=route.request(), url=new URL(req.url());
    const path=decodeURIComponent(url.pathname);
    if(url.origin!==origin||req.method()!=='GET'||req.headers()['x-covex-studio']||
      /\/api\/(?:wallet|auth|sign|broadcast|relay|tier-intents|claim|platform\/studio)(?:\/|$)/.test(path)){
      report.errors.push('Blocked '+req.method()+' '+path);
      return route.abort();
    }
    if(path==='/sw.js'||req.headers()['service-worker']==='script')return route.abort();
    if(path.startsWith('/api/')){
      report.reads[path]=(report.reads[path]||0)+1;
      if(path==='/api/explore/bundle')await ready;
      return route.fulfill({headers:{'cache-control':'no-store'},json:fixture(path)});
    }
    if(path.startsWith('/dag-api/'))return route.fulfill({json:{}});
    if(path.startsWith('/dag/'))return route.fulfill({contentType:'text/html',body:'<!doctype html><title>DAG</title>'});
    const file=resolve(root,req.isNavigationRequest()?'index.html':'.'+path);
    if(!file.startsWith(root+sep)||!statSync(file,{throwIfNoEntry:false})?.isFile()||
      !realpathSync(file).startsWith(root+sep))return route.fulfill({status:404});
    return route.fulfill({path:file});
  });
  // No global worker shim in opaque frame origins.
  await context.addInitScript(()=>{
    if(self===top && 'serviceWorker' in navigator) {
      navigator.serviceWorker.register=async()=>{throw new DOMException('Offline fixture','SecurityError');};
    }
  });
  context.on('serviceworker',()=>report.errors.push('Worker started'));
}

async function settle(target) {
  await target.evaluate(async el=>{
    await document.fonts.ready;
    const paint=()=>new Promise(done=>requestAnimationFrame(done));
    await paint();
    for(const animation of el.getAnimations?.({subtree:true})||[]) {
      const timing=animation.effect?.getComputedTiming();
      if(timing && timing.endTime<1500 && animation.playState==='running')await animation.finished.catch(()=>{});
    }
    await paint();
  });
}

// Read the computed paint on all three layers. Convert CSS color syntax to
// sRGB with an unattached pixel, including browsers that emit color(srgb ...).
function inspect(el) {
  const box=el.getBoundingClientRect();
  const css=getComputedStyle(el),before=getComputedStyle(el,'::before'),after=getComputedStyle(el,'::after');
  const canvas=document.createElement('canvas');
  canvas.width=canvas.height=1;
  const pixel=canvas.getContext('2d',{willReadFrequently:true});
  const rgba=value=>{
    pixel.clearRect(0,0,1,1);
    pixel.fillStyle=value;
    pixel.fillRect(0,0,1,1);
    return [...pixel.getImageData(0,0,1,1).data];
  };
  const layer=style=>({
    color:style.color,background:style.backgroundColor,image:style.backgroundImage,shadow:style.boxShadow,
    textShadow:style.textShadow,filter:style.filter,opacity:Number(style.opacity),visibility:style.visibility,
    content:style.content,display:style.display,transform:style.transform,
  });
  const ink=css.getPropertyValue('-webkit-text-fill-color')||css.color;
  const text=rgba(ink==='currentcolor'?css.color:ink),fill=rgba(before.backgroundColor);
  const luminance=channels=>channels.slice(0,3).reduce((sum,c,i)=>{
    const u=c/255,linear=u<=.04045?u/12.92:((u+.055)/1.055)**2.4;
    return sum+linear*[.2126,.7152,.0722][i];
  },0);
  const contrast=(a,b)=>(Math.max(a,b)+.05)/(Math.min(a,b)+.05);
  const ratio=contrast(luminance(text),luminance(fill));
  const outline=rgba(css.outlineColor);
  const focus={
    current:document.activeElement===el,visible:el.matches(':focus-visible'),color:css.outlineColor,
    style:css.outlineStyle,width:parseFloat(css.outlineWidth),offset:parseFloat(css.outlineOffset),
    contrast:contrast(luminance(outline),luminance(fill)),alpha:outline[3],
  };
  const range=document.createRange();
  range.selectNodeContents(el);
  const textBounds=range.getBoundingClientRect();
  const px=n=>parseFloat(n)||0;
  const arrow=after.content==='none'?0:px(after.width)+px(after.marginLeft)+px(after.marginRight)+px(css.columnGap);
  const contentWidth=textBounds.width+arrow+px(css.paddingLeft)+px(css.paddingRight)+px(css.borderLeftWidth)+px(css.borderRightWidth);
  const {x,y,width,height}=box;
  const points=[[width/2,height/2],[4,height/2],[width-4,height/2],[width/2,4],[width/2,height-4],
    [10,9],[width-10,9],[10,height-9],[width-10,height-9]];
  const hits=points.map(([dx,dy])=>{
    const target=document.elementFromPoint(x+dx,y+dy);
    return {x:x+dx,y:y+dy,ok:target===el||!!target&&el.contains(target)};
  });
  const root=document.documentElement;
  const preceding=el.previousElementSibling;
  const paragraphGap=preceding?.matches('p') ? y-preceding.getBoundingClientRect().bottom : null;
  return {x,y,width,height,usable:root.clientWidth,innerHeight,overflow:root.scrollWidth-root.clientWidth,
    paragraphGap,
    hoverSupported:matchMedia('(hover:hover)').matches,hovered:el.matches(':hover'),
    contentWidth,textWidth:textBounds.width,lines:range.getClientRects().length,ratio,ink,text,fill,
    link:layer(css),before:layer(before),after:layer(after),focus,hits};
}

function verify(m,state,label) {
  const check=(ok,message)=>assert(ok,label+' '+state+' '+message);
  check(m.width>=44&&m.height>=44,'target smaller than 44px');
  check(m.x>=0&&m.x+m.width<=m.usable+.5&&m.y>=0&&m.y+m.height<=m.innerHeight+.5,'target outside usable viewport');
  check(m.overflow===0,'page overflow');
  check(m.hits.every(point=>point.ok),'target obscured');
  check(m.textWidth>0&&m.lines===1,'label wrapped or missing');
  if(label==='portfolio')check(m.paragraphGap>=14,'empty portfolio copy crowded against the button');
  if(m.usable<=480)check(m.width<=m.contentWidth+2,'phone action stretched beyond content and padding');
  check(m.before.display!=='none'&&m.before.content!=='none'&&m.before.content!=='normal','fill missing');
  check(m.fill[3]===255&&m.text[3]===255&&m.ratio>=4.5,'contrast '+m.ratio.toFixed(2)+' ('+m.ink+' on '+m.before.background+')');
  for(const name of ['link','before','after']){
    const style=m[name];
    check(style.image==='none',name+' has a gradient or image');
    check(style.shadow==='none'&&style.textShadow==='none'&&style.filter==='none',name+' has a shadow or filter');
    check(style.opacity===1&&style.visibility==='visible',name+' hidden or faded');
  }
  if(state==='focus'){
    check(m.focus.current&&m.focus.visible,'keyboard focus missing');
    check(!['none','hidden'].includes(m.focus.style)&&m.focus.width>=2&&m.focus.alpha===255,'outline missing');
    check(m.focus.offset<=-m.focus.width&&m.focus.contrast>=3,'inset focus outline is not clear against the fill');
  }
}

async function probe(page,screen,report,release) {
  const {id,path,selector}=screen;
  const actionName=id==='hero'||id==='listings'?'Build your own Covenant':'Build a covenant';
  const {width,height,prefix}=report;
  const response=await page.goto(origin+path,{waitUntil:'domcontentloaded'});
  assert.equal(response.status(),200);
  if(id==='hero'){
    const hero=page.locator(selector).getByRole('link',{name:actionName,exact:true});
    await expect(hero).toBeVisible();
    await expect.poll(()=>report.reads['/api/explore/bundle']).toBe(1);
    await expect(page.locator('.ev-dir-card')).toHaveCount(0);
    await settle(hero);
    report.firstPaint=await hero.evaluate(inspect);
    verify(report.firstPaint,'loading',id);
    await page.screenshot({path:resolve(folder,prefix+'-hero-loading.png')});
    release();
  }
  // The hero renders before the directory has an answer. Verify both
  // surfaces before scrolling so a skeleton cannot stand in for the page.
  if(id==='listings'||id==='hero'){
    const cards=page.locator('.ev-dir-card');
    await expect(cards).toHaveCount(projects.length);
    assert.deepEqual((await cards.locator('h3').allTextContents()).sort(),projects.map(p=>p.record.name).sort());
    await expect(page.locator('#explorer-results [role="status"][aria-busy="true"]')).toHaveCount(0);
    await expect(page.locator('#explorer-results .explore-build-band')).toBeAttached();
  }
  const link=page.locator(selector).getByRole('link',{name:actionName,exact:true});
  await expect(page.locator(selector).getByText(actionName,{exact:true})).toHaveCount(1);
  await expect(page.locator(selector).locator('.covex-build-link')).toHaveCount(1);
  await expect(link).toHaveCount(1);
  await expect(link).toHaveClass(/\bcovex-build-link\b/);
  await expect(link).toHaveAttribute('href','/build');
  await expect(link).toBeVisible();
  const item={id,path,selector,states:{}};
  report.actions.push(item);
  await expect(page.locator('a[title="Open the Studio workspace"]')).toHaveCount(0);
  const footer=page.locator('footer.site-footer');
  await expect(footer).toHaveCount(1);
  await expect(footer.getByRole('link')).toHaveCount(3);
  item.footer=await footer.locator('a').evaluateAll(nodes=>nodes.map(a=>a.getAttribute('href')));
  assert.deepEqual(item.footer,['/','https://x.com/covexstudio','https://github.com/CovexStudio']);
  await footer.evaluate(el=>el.scrollIntoView({block:'end',behavior:'instant'}));
  await settle(footer);
  await expect(footer).toBeInViewport();
  await page.screenshot({path:resolve(folder,prefix+'-'+id+'-footer.png')});
  await page.evaluate(()=>window.scrollTo({top:0,behavior:'instant'}));
  const position=async()=>{
    await link.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
    await settle(link);
  };
  const measure=async state=>{
    await settle(link);
    const m=await link.evaluate(inspect);
    item.states[state]=m;
    const file=prefix+'-'+id+'-'+state+'.png';
    if(state!=='redraw'){
      await page.screenshot({path:resolve(folder,file)});
      m.image=file;
    }
    verify(m,state,id);
    if(state!=='rest'){
      const initial=item.states.rest;
      assert(Math.abs(m.width-initial.width)<1&&Math.abs(m.height-initial.height)<1,id+' resized on '+state);
      assert(Math.abs(m.x-initial.x)<1,id+' shifted horizontally on '+state);
    }
    return m;
  };
  await page.mouse.move(1,1);
  await settle(link);
  if(id!=='hero')await position();
  const rest=await measure('rest');
  if(id==='hero') {
    for (const prop of ['x','y','width','height']) {
      assert(Math.abs(rest[prop]-report.firstPaint[prop])<1,'hero '+prop+' shifted after listings loaded');
    }
  }
  // Force a real reflow and return to the exact original viewport.
  await page.setViewportSize({width:width+1,height:height-16});
  await settle(link);
  await page.setViewportSize({width,height});
  if(id==='hero')await page.evaluate(()=>window.scrollTo({top:0,behavior:'instant'}));
  else await position();
  const redraw=await measure('redraw');
  assert.equal(redraw.before.background,rest.before.background,'unstable fill after resize');
  if(rest.hoverSupported){
    await link.hover();
    const hover=await measure('hover');
    assert(hover.hovered,'pointer failed to enter '+id);
    assert(hover.before.background!==rest.before.background||hover.after.transform!==rest.after.transform,
      id+' lacks a visible hover response');
    assert(Math.abs(hover.y-redraw.y)<1,id+' moved vertically under the pointer');
    await page.mouse.move(1,1);
    await settle(link);
  }
  // Focus the preceding stop by keyboard and Tab back to the exact control.
  await link.focus();
  await page.keyboard.press('Shift+Tab');
  await expect(link).not.toBeFocused();
  await page.keyboard.press('Tab');
  await expect(link).toBeFocused();
  if(id!=='hero')await position();
  await measure('focus');
  const action=id==='portfolio'?'keyboard':width<768?'touch':'pointer';
  if(action==='keyboard')await page.keyboard.press('Enter');
  else if(action==='touch')await link.tap();
  else await link.click();
  await expect(page).toHaveURL(origin+'/build');
  await expect(page.getByTestId('build-editor-input')).toBeVisible({timeout:12000});
  await expect(page.getByRole('group',{name:'Source languages'})).toBeVisible();
  item.opened={action,path:new URL(page.url()).pathname};
  assert.deepEqual(report.errors,[]);
}

const engines={chromium,firefox,webkit};
for(const name of (process.env.ENGINES||'chromium').trim().split(/\s+/)){
  assert(Object.hasOwn(engines,name),'Unknown browser');
  const browser=await engines[name].launch({
    executablePath:name==='webkit'?process.env.WEBKIT_EXECUTABLE_PATH:name==='chromium'?process.env.COVEX_CHROME:undefined,
    ...(name==='chromium'?{ignoreDefaultArgs:['--hide-scrollbars'],args:['--disable-features=OverlayScrollbar']}:{})});
  try {
    for(const width of (process.env.WIDTHS||'320 390 768 1440').trim().split(/\s+/).map(Number)){
      assert(Number.isInteger(width)&&width>=320&&width<=1920);
      const height=width===320?568:width===390?844:width===768?1024:900;
      const prefix=name+'-'+width+'-build';
      const report={prefix,engine:name,version:browser.version(),emulated:true,isolated:true,indexDigest,
        width,height,actions:[],errors:[],reads:{},passed:false};
      try {
        // A direct visit must not depend on a previous route's data cache.
        // Keep the entire interaction into Build in the same tab.
        for(const screen of screens){
          const context=await browser.newContext({viewport:{width,height},hasTouch:width<768,
            colorScheme:'dark',reducedMotion:width<=768?'reduce':'no-preference',locale:'en-US'});
          let release;
          const ready=new Promise(resolve=>{release=resolve;});
          if(screen.id!=='hero')release();
          try {
            await isolate(context,report,ready);
            const page=await context.newPage();
            page.setDefaultTimeout(7500);
            page.on('pageerror',error=>report.errors.push({id:screen.id,message:error.message,stack:error.stack}));
            page.on('popup',()=>report.errors.push('Unexpected popup'));
            await probe(page,screen,report,release);
          } catch(error) {
            const page=context.pages()[0];
            if(page)await page.screenshot({path:resolve(folder,prefix+'-failed.png')}).catch(()=>{});
            throw error;
          } finally {
            release();
            await context.close();
          }
          assert.deepEqual(report.errors,[]);
        }
        report.passed=true;
        console.log(prefix,report.actions.map(a=>[a.id,a.states.rest.ratio.toFixed(2),a.opened.action]));
      } catch(error) {
        report.error=error.message;
        throw error;
      } finally {
        writeFileSync(resolve(folder,prefix+'.json'),JSON.stringify(report,null,2)+'\n');
      }
    }
  } finally {await browser.close();}
}
