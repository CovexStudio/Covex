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
  '/studio/p/:key':'/studio/p/'+event,
  '/studio/s/:hash':'/studio/s/'+instance.toUpperCase(),
};
for(const prefix of ['/c','/studio/c','/studio/games']){
  jobs[prefix+'/chess/:hash/:gtx']=prefix+'/chess/'+hash+'/'+game;
}

// Exercise the real sandbox and inspect the host independently of the SDK
// replies. Use the same public fixture for valid and refused requests.
async function observeBridge(page,negative,countReads){
  const output={};
  const child=page.frameLocator('.ps-frame').getByRole('button',{name:'Creator rules'});
  const control=page.locator('[data-covex-details-control]:visible');
  const sheet=page.getByRole('dialog',{name:'Details',exact:true});
  const layout=page.locator('.ps-page');
  await page.locator('.ps-page[data-layout="integrated"]').waitFor();
  await child.waitFor();
  const request=(name,params)=>child.evaluate(async(_,args)=>{
    try{return await window.Covex.call(args.name,args.params);}
    catch(e){
      if(String(e.message).includes('Bad params for '+args.name+':'))return {rejected:true};
      throw e;
    }
  },{name,params});
  const call=(name,params)=>request('page.'+name,params);
  const chrome=await call('chrome',{details:negative?'yes':true});
  await expect(control).toHaveAccessibleName('Details');
  output.chrome={reply:chrome,controls:await control.count(),reachable:await control.evaluate(el=>{
    const r=el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
  })};
  const details=await call('details',negative?{part:'wallet'}:{});
  if(!negative)await sheet.locator('[data-covex-details="event"]').waitFor();
  await call('info');
  output.details={reply:details,sheets:await sheet.count(),expanded:await control.getAttribute('aria-expanded')};
  if(!negative){await page.keyboard.press('Escape');await expect(sheet).toHaveCount(0);}
  // The shared address must keep the selected instance and legal route
  // values. No clipboard access is allowed until the copy action.
  const card=await child.evaluate(()=>window.Covex.page.shareCard());
  const reads=await page.evaluate(()=>window.copyAttempts.length);
  const copy=await child.evaluate(()=>window.Covex.page.share());
  output.share={card,reads,copied:copy.copied,attempts:await page.evaluate(()=>window.copyAttempts)};
  if(!negative){
    await call('params',{params:{round:'2',table:'blue'}});
    await page.waitForURL(u=>u.searchParams.get('p.table')==='blue');
  }
  output.route=await call('route');
  output.link=await call('link',{page:negative?9:'round.html',params:{turn:'White move'}});
  const params=await call('params',{params:negative?{'bad key':'x'}:{round:'3'}});
  if(!negative)await page.waitForURL(u=>u.searchParams.get('p.round')==='3');
  output.params={reply:params,route:await call('route'),round:new URL(page.url()).searchParams.get('p.round')};
  const theme=await call('theme',negative?{text:'#111',bg:'#111',radius:8}:{radius:8});
  const radius=()=>layout.evaluate(el=>getComputedStyle(el).getPropertyValue('--ev-radius').trim());
  if(!negative)await expect.poll(radius).toBe('8px');
  output.theme={fallback:theme.fell_back,radius:await radius()};
  const changed=await call('layout',{layout:negative?'plain':'integrated'});
  await expect(layout).toHaveAttribute('data-layout',negative?'plain':'integrated');
  output.layout={reply:changed.layout,actual:await layout.getAttribute('data-layout'),controls:await control.count()};
  const info=await child.evaluate(()=>window.Covex.page.info());
  output.info={id:info.id,name:info.name,url:info.url,layout:info.layout,fields:Object.keys(info).sort()};
  // The host accepts 20 calls per second, including kit startup messages.
  // Pace the next group rather than changing the runtime rate limit.
  await new Promise(resolve=>setTimeout(resolve,1050));
  output['pages.list']={items:await request('pages.list',{}),route:await call('route')};
  const text='North Ridge & round <2>';
  const code=await request('ui.qr',{text,size:negative?63:224});
  output['ui.qr']=code.rejected?code:await page.evaluate(svg=>{
    const root=new DOMParser().parseFromString(svg,'image/svg+xml').documentElement;
    return {element:root.localName,width:root.getAttribute('width'),height:root.getAttribute('height'),
      label:root.querySelector('title')?.textContent,
      paths:[...root.querySelectorAll('path')].filter(el=>el.getAttribute('d')?.length>0).length,
      executable:root.querySelectorAll('script,foreignObject,image,use,a').length};
  },code.svg);
  const prompt=page.getByRole('dialog',{name:'View round',exact:true});
  const response=request('ui.modal',{title:'View round',text,ok:'View',cancel:'Stay'});
  await expect(prompt).toBeVisible();
  await expect(prompt).toContainText(text);
  const attribution=await prompt.locator('.ps-context').textContent();
  const modal=await prompt.getAttribute('aria-modal');
  if(negative)await page.keyboard.press('Escape');
  else await prompt.getByRole('button',{name:'View',exact:true}).click();
  const decision=await response;
  await expect(prompt).toHaveCount(0);
  output['ui.modal']={decision,attribution,modal,controls:await control.count(),route:await call('route')};
  const {sources,chain,note}=await request('data.list',{});
  output['data.list']={sources,chain,note};
  output['data.get']=await request('data.get',{name:negative?'round.missing':'round.score'});
  const subscription={name:'round'};
  const before=countReads();
  output['data.watch']=await request('data.watch',subscription);
  const refreshed=page.waitForResponse(site+'/api/site-data/'+event+'/round',{timeout:5000});
  await page.clock.fastForward(121000);
  await (await refreshed).finished();
  await call('route');
  output['data.watch'].reads=countReads()-before;
  const stop=await request('data.unwatch',negative?{name:'bad key'}:subscription);
  output['data.unwatch']={stop,closed:negative?await request('data.unwatch',subscription):stop};
  const stopped=countReads();
  await page.clock.fastForward(121000);
  await call('route');
  output['data.unwatch'].extraReads=countReads()-stopped;
  return output;
}

async function probe(browser,url,missing,bridgeMode){
  const context=await browser.newContext({reducedMotion:'reduce',viewport:{width:390,height:844}});
  const page=await context.newPage();
  const failures=[];
  const observed={writes:0,walletRequests:0,dialogs:0};
  const board=url.includes('/chess/');
  const source={name:'round',ok:true,fields:{score:0},at:100,stale:bridgeMode==='negative',every:120};
  let feedReads=0;
  const chess={success:true,virtual_daa_score:tip,templates:[
    {kind:'chess',title:'Chess',listed:true,template_hash:hash,clock_initial_daa:6000,
      instances:{waiting:[],active:missing?[]:[row],finished:[]}},
  ]};
  const reads={
    '/api/paid-status':{status:'free',highest_tier:null},
    '/api/events/templates':chess,
    '/api/events/templates/chess':chess,
    ['/api/site-data/'+event]:{sources:bridgeMode==='negative'?{}:{round:source}},
    ['/api/site-data/'+event+'/round']:source,
    ['/api/chess/table/'+hash+'/games']:{games:missing?[]:[{...row,status:'live'}]},
    ['/api/platform/projects/'+event+'/instances']:{instances:[],children:[],total:0},
    ['/api/platform/by-claim/'+instance]:{project:event},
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
      if(pathname==='/api/site-bundle/'+event+'/1/pages.json')return route.fulfill({json:{pages:
        bridgeMode==='negative'?['../other.html','https://other.invalid/index.html']:[
          {path:'index.html',title:'Home'}, {path:'round.html',title:'Round'}, 'round.html', '../other.html'
        ]}});
      if(pathname==='/api/site-data/'+event+'/round')feedReads++;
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
    if(bridgeMode)await context.addInitScript(deny=>{
      if(self!==top)return;
      window.copyAttempts=[];
      Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{
        window.copyAttempts.push(text);
        if(deny)throw new DOMException('Denied','NotAllowedError');
      }}});
      document.execCommand=()=>false;
    },bridgeMode==='negative');
    if(bridgeMode)await page.clock.install();
    await page.goto(site+url);
    if(bridgeMode){
      const outcomes=await observeBridge(page,bridgeMode==='negative',()=>feedReads);
      assert.deepEqual(failures,[]);
      assert.equal(context.pages().length,1);
      assert.equal(await page.locator('dialog[open],[role=dialog]:visible').count(),0);
      for(const value of Object.values(outcomes))Object.assign(value,observed);
      return outcomes;
    }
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
    const controls=page.locator('[data-covex-details-control]');
    await expect(controls).toHaveCount(missing ? 0 : 1);
    observed.controls=await controls.count();
    if(missing){
      await page.evaluate(()=>window.scrollTo({top:document.documentElement.scrollHeight,behavior:'instant'}));
      await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
      await expect(controls).toHaveCount(0);
      observed.dialogs+=await page.locator('dialog[open],[role=dialog]:visible').count();
      assert.equal(context.pages().length,1);
      assert.deepEqual(failures,[]);
      return observed;
    }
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
    if(board)await sheet.locator('[data-covenant-details="chess"]').waitFor().catch(async error=>{
      console.error('Chess inspection',page.url(),await sheet.ariaSnapshot(),failures);
      throw error;
    });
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
  for(const mode of ['positive','negative']){
    const path='/studio/c/'+event+'/'+instance+'?p.round=2'+(mode==='negative'?'&p.bad%20key=value':'');
    const observations=await probe(browser,path,false,mode);
    for(const [name,value] of Object.entries(observations)){
      (result['bridge:'+(name.includes('.')?name:'page.'+name)]??={})[mode]=value;
    }
  }
  for(const [key,url] of Object.entries(jobs)){
    const cases=result['route:'+key]={};
    for(const mode of ['positive','negative']){
      try{cases[mode]=await probe(browser,url,mode==='negative');}
      catch(e){console.error(key,mode,e);throw e;}
    }
  }
}finally{await browser.close();}
process.stdout.write(JSON.stringify(result));
