// Exercise complete host navigation in a fresh profile for each URL and state.
// The Python policy owns the expected destinations and observations.
import assert from 'node:assert/strict';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { networkInterfaces } from 'node:os';
import { resolve, sep } from 'node:path';
import { hash, game, tip, row } from '../../frontend/e2e/chessFixture.js';

assert.deepEqual(Object.keys(networkInterfaces()), ['lo'], 'Require loopback-only network namespace');
const { chromium, expect } = createRequire(new URL('../../frontend/package.json',import.meta.url))('@playwright/test');
const root=realpathSync(process.argv[2]);
const site='https://covex.invalid';
const event='7'.repeat(64), instance='b'.repeat(64);
const frame='<!doctype html><meta name="covex:layout" content="integrated">'+
  '<meta name="covex:details" content="own"><style>body{min-height:1800px}</style>'+
  '<button data-covex="details">Creator rules</button><script src="/site-sdk/v1.js"></script>';
const jobs={
  '/c/:kind':'/c/'+event,
  '/c/:kind/:covenantId':'/c/'+event+'/'+instance,
  '/studio/c/:kind':'/studio/c/'+event,
  '/studio/c/:kind/:covenantId':'/studio/c/'+event+'/'+instance,
  '/covenant/e/:id':'/covenant/e/'+event,
  '/covenant/e/:id/:covenantId':'/covenant/e/'+event+'/'+instance.toUpperCase(),
};
for(const prefix of ['/c','/studio/c','/studio/games']){
  jobs[prefix+'/chess/:hash/:gtx']=prefix+'/chess/'+hash+'/'+game;
}

async function probe(browser,url,missing){
  const context=await browser.newContext({reducedMotion:'reduce',viewport:{width:390,height:844}});
  const page=await context.newPage();
  const failures=[];
  const observed={writes:0,walletRequests:0,dialogs:0};
  const board=url.includes('/chess/');
  const chess={success:true,virtual_daa_score:tip,templates:[
    {kind:'chess',title:'Chess',listed:true,template_hash:hash,clock_initial_daa:6000,
      instances:{waiting:[],active:missing?[]:[row],finished:[]}},
  ]};
  const reads={
    '/api/paid-status':{status:'free',highest_tier:null},
    '/api/events/templates':chess,
    '/api/events/templates/chess':chess,
    ['/api/chess/table/'+hash+'/games']:{games:missing?[]:[{...row,status:'live'}]},
    ['/api/platform/projects/'+event+'/instances']:{instances:[],children:[],total:0},
  };
  page.setDefaultTimeout(7500);
  page.on('pageerror',err=>failures.push(err.message));
  page.on('dialog',async dialog=>{observed.dialogs++;await dialog.dismiss();});
  try {
    await context.routeWebSocket('**/*',socket=>socket.close());
    await context.addInitScript(()=>{
      if(self===top && 'serviceWorker' in navigator)navigator.serviceWorker.register=async()=>{throw new DOMException('Offline','SecurityError');};
    });
    await context.route('**/*',route=>{
      const req=route.request();
      const {pathname,origin}=new URL(req.url());
      if(req.method()!=='GET'){observed.writes++;return route.abort();}
      if(origin.startsWith('https://wallet.') || pathname.startsWith('/wallet/'))observed.walletRequests++;
      if(origin!==site || req.resourceType()==='serviceworker' || /^\/(sw|service-worker)\.js$/.test(pathname))return route.abort();
      if(pathname==='/api/platform/projects/'+event)return missing ? route.fulfill({status:404,json:{error:'No record'}}) :
        route.fulfill({json:{project:{id:event,record:{name:'North Ridge',roots:[],contracts:[],steps:[]},
          ui:{review:'passed',version:1,entry:'index.html'}}}});
      if(pathname==='/api/site-bundle/'+event+'/1/index.html')return route.fulfill({contentType:'text/html',body:frame});
      if(Object.hasOwn(reads,pathname))return route.fulfill({json:reads[pathname]});
      if(/^\/(api|wallet|dag|ws)(\/|$)/.test(pathname))return route.fulfill({status:503,json:{}});
      let file=resolve(root,'.'+pathname);
      if(req.isNavigationRequest()){
        const shell=resolve(file,'index.html');
        file=existsSync(shell)?shell:resolve(root,'index.html');
      }
      if(!existsSync(file)||!realpathSync(file).startsWith(root+sep)||!statSync(file).isFile())return route.fulfill({status:404});
      return route.fulfill({path:file});
    });
    await page.goto(site+url);
    if(board){
      if(missing)await page.getByText('This game is not in the table index yet.',{exact:true}).waitFor();
      else await page.locator('[data-clock="white"]').waitFor();
      observed.clocks=await page.locator('[data-clock]:visible').count();
      observed.absent=await page.getByText('This game is not in the table index yet.',{exact:true}).isVisible();
    }else{
      if(missing)await page.getByRole('heading',{name:'Event not found',exact:true}).waitFor();
      else{
        await page.locator('.ps-page[data-layout="integrated"]').waitFor();
        await page.frameLocator('.ps-frame').getByRole('button',{name:'Creator rules'}).waitFor();
      }
      observed.frames=await page.locator('.ps-frame').count();
      observed.absent=await page.getByRole('heading',{name:'Event not found',exact:true}).isVisible();
    }
    await page.evaluate(()=>document.fonts.ready);
    observed.destination=page.url().slice(site.length);
    const action=page.locator('[data-covex-details-control]:visible');
    await expect(action).toHaveCount(1);
    await expect(action).toHaveAccessibleName('Details');
    const measure=()=>action.evaluate(el=>{
      const {top,right,width,height}=el.getBoundingClientRect();
      return [top,document.documentElement.clientWidth-right,width,height].map(Math.round);
    });
    observed.anchor=await measure();
    await page.evaluate(()=>window.scrollTo({top:document.documentElement.scrollHeight,behavior:'instant'}));
    await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
    observed.stable=JSON.stringify(observed.anchor)===JSON.stringify(await measure());
    await action.click();
    const sheet=page.getByRole('dialog',{name:'Details',exact:true});
    await expect(sheet).toBeVisible();
    if(board)await sheet.locator('[data-covenant-details="chess"]').waitFor();
    else if(missing)await sheet.getByRole('heading',{name:'Event record unavailable'}).waitFor();
    else await sheet.locator('[data-covex-details="event"]').waitFor();
    observed.inspection=await sheet.locator('[data-covenant-details="chess"]').count()?'chess':
      await sheet.locator('[data-covex-details="event"]').count()?'event':'unavailable';
    await page.keyboard.press('Escape');
    await expect(action).toBeFocused();
    observed.focus=await action.evaluate(el=>el.matches(':focus'));
    observed.dialogs+=await page.locator('dialog[open],[role=dialog]:visible').count();
    assert.equal(context.pages().length,1);
    assert.deepEqual(failures,[]);
    return observed;
  }finally{await context.close();}
}

const browser=await chromium.launch();
const result={};
try{
  for(const [key,url] of Object.entries(jobs)){
    const cases=result['route:'+key]={};
    for(const mode of ['positive','negative']){
      try{cases[mode]=await probe(browser,url,mode==='negative');}
      catch(e){console.error(key,mode,e);throw e;}
    }
  }
}finally{await browser.close();}
process.stdout.write(JSON.stringify(result));
