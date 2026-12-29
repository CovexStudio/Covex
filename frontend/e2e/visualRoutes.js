import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { SITE_KIND_KEYS } from '../src/sites/siteKinds.js';
import { encodeKaspaAddress } from '../src/lib/multiparty/kaspaAddress.js';

// Route declarations remain the inventory. Any new parameter needs a real
// representative input before the release matrix can start.
export function visualRoutes() {
  const app=readFileSync(new URL('../src/App.jsx',import.meta.url),'utf8');
  const id='7'.repeat(64), hash='8'.repeat(64);
  const values={id,hash,covenantId:id,gtx:id,cid:id,key:hash,kind:'price_event',
    addr:encodeKaspaAddress(Buffer.from('79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798','hex'))};
  const items=[];
  for(const [line,pattern] of app.matchAll(/^.*?<Route\s+path="([^"]+)".*$/gm)){
    if(line.includes('import.meta.env.DEV'))continue;
    const url=pattern==='*'?'/missing-visual-destination':pattern.replace(/:(\w+)/g,(_,key)=>{
      if(!Object.hasOwn(values,key))throw Error('Missing fixture for '+pattern);
      return values[key];
    });
    items.push({pattern,url});
  }
  if(!items.length||items.length+1!==[...app.matchAll(/<Route\s+path=/g)].length)
    throw Error('Reconcile router declarations, including development-only exceptions');
  const paths=new Set(items.map(item=>item.url));
  for(const url of [
    ...SITE_KIND_KEYS.flatMap(kind=>['/studio/c/'+kind,'/studio/c/'+kind+'/'+id]),
    '/studio/c/'+id,'/studio/c/'+id+'/'+hash,'/studio/games/chess',
    '/build?mode=spend','/build?phase=logic','/studio?pick=1','/tools/daa/','/tools/cold-recovery/',
  ]){
    if(!paths.has(url))items.push({pattern:url,url});
  }
  return items;
}

function listedEvents(){
  return {success:true,network:'mainnet',virtual_daa_score:1400,templates:SITE_KIND_KEYS.map(kind=>({
    kind,listed:true,title:kind.replaceAll('_',' '),instances:{waiting:[],active:[],finished:[]},
  }))};
}

export function registerVisualRoutes({test,expect,site,fixture,controlIssues,selector}) {
  for(const width of [390,1440])test('VI Studio binds the editor and balance refresh to the requested output '+width,async({page},info)=>{
    await page.setViewportSize({width,height:width===390?844:900});
    await fixture(page);
    await page.clock.install();
    const tx='7a'.repeat(32);
    const record={tx_id:tx,network:'mainnet',name:'Field trip',covenant_type:'P2SH',
      creator_addr:'fixture',funding_state:'funded',current_balance_kas:1.12345678,spendable:true,
      balance_checked_at:1800000000,timestamp:1800000000,outpoint_index:7};
    let reply={...record,tx_id:'8b'.repeat(32),current_balance_kas:9.12};
    const endpoint=site+'/api/covenants/'+tx;
    await page.route(endpoint,route=>reply?route.fulfill({json:{success:true,covenant:reply}}):route.fulfill({status:503,json:{}}));
    await page.route(site+'/api/terminal-config/'+tx,route=>route.fulfill({json:{success:true,config:{},revision:0}}));
    await page.goto(site+'/covenant/'+tx+'/fix');
    await expect(page).toHaveURL(site+'/covenant/'+tx+'/studio');
    const gate=page.getByRole('region',{name:'Open the Studio'});
    const unavailable=page.getByRole('heading',{name:'Covenant could not be loaded'});
    await gate.or(unavailable).waitFor();
    await page.screenshot({path:info.outputPath('studio-mismatch.png')});
    await expect(unavailable).toBeVisible();
    await expect(gate).toHaveCount(0);
    await expect(page.locator(selector)).toHaveCount(1);
    // Let the spinner paint before the reply. A reused container can carry
    // its 128px loading padding into the first frame of the access panel.
    let resume;
    const waiting=new Promise(resolve=>{resume=resolve;});
    await page.route(endpoint,async route=>{await waiting;await route.fallback();},{times:1});
    reply=record;
    await page.getByRole('button',{name:'Try again'}).click();
    const loading=page.locator('[aria-busy="true"][aria-label="Loading studio"]');
    await loading.waitFor();
    await loading.evaluate(el=>el.getBoundingClientRect());
    await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    await page.evaluate(()=>{
      const observer=new MutationObserver(()=>{
        const panel=document.querySelector('[aria-label="Open the Studio"]');
        if(!panel)return;
        observer.disconnect();
        const css=getComputedStyle(panel.parentElement);
        window.firstStudioPadding=[css.paddingTop,css.paddingLeft];
      });
      observer.observe(document.body,{childList:true,subtree:true});
    });
    resume();
    await expect(gate).toContainText('1.12345678 KAS');
    expect(await page.evaluate(()=>window.firstStudioPadding)).toEqual(width===390?['12px','12px']:['64px','24px']);
    await expect(gate).toContainText(':7');
    const refresh=async next=>{
      reply=next;
      const read=page.waitForResponse(endpoint);
      await page.clock.fastForward(20100);
      await (await read).finished();
      await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    };
    await refresh({...record,outpoint_index:8,current_balance_kas:4.56});
    await expect(gate).toContainText('Last confirmed balance was 1.12345678 KAS');
    await expect(gate).not.toContainText('locked on chain');
    await page.screenshot({path:info.outputPath('studio-stale.png')});
    await refresh({...record,current_balance_kas:1.23456789});
    await expect(gate).toContainText('1.23456789 KAS locked on chain');
    await page.screenshot({path:info.outputPath('studio-recovered.png')});
    await refresh(null);
    await expect(gate).toContainText('Last confirmed balance was 1.23456789 KAS');
    await refresh({...record,spendable:false});
    await expect(gate).toContainText('This covenant is already spent.');
    await refresh(null);
    await expect(gate).toContainText('The last check showed this covenant was spent.');
    await expect(gate).not.toContainText('right now');
    await expect(gate).not.toContainText('1.12345678');
    await page.screenshot({path:info.outputPath('studio-stale-spent.png')});
  });
  for(const width of [390,1440])test('VI Studio rejects partial covenant IDs without a lookup '+width,async({page},info)=>{
    await page.setViewportSize({width,height:width===390?844:900});
    await fixture(page);
    const id='7a'.repeat(32), previous='8b'.repeat(32);
    await page.addInitScript(last=>sessionStorage.setItem('covex.lastCovenant',last),previous);
    const calls=[];
    page.on('request',req=>{
      if(new URL(req.url()).pathname.includes('/api/') && [id,previous].some(value=>req.url().includes(value)))calls.push(req.method());
    });
    const url=site+'/studio/'+id+'0';
    await page.goto(url);
    await expect(page.getByRole('heading',{name:'Invalid covenant link'})).toBeVisible();
    expect(page.url()).toBe(url);
    await page.screenshot({path:info.outputPath('invalid-studio.png')});
    const action=page.locator(selector);
    await expect(action).toHaveCount(1);
    await action.click();
    const panel=page.getByRole('dialog',{name:'Details',exact:true});
    await expect(panel).toContainText('Studio link');
    await expect(panel).not.toContainText(id);
    await expect(panel).not.toContainText(previous);
    await page.keyboard.press('Escape');
    await expect(action).toBeFocused();
    expect(calls).toEqual([]);
    await page.getByRole('link',{name:'Open Studio',exact:true}).click();
    await expect(page).toHaveURL(site+'/studio');
    await action.click();
    await expect(panel).toBeVisible();
    await expect(panel).not.toContainText('Studio link');
  });
  for(const result of ['ready','failed']){
    test('VI legacy listing transitions to '+result+' with Details open',async({page},info)=>{
      await fixture(page);
      let retry=false,release;
      const reading=new Promise(resolve=>{release=resolve;});
      await page.route(site+'/api/events/templates',async route=>{
        await reading;
        return result==='ready'||retry?route.fulfill({json:listedEvents()}):route.fulfill({status:503,json:{success:false}});
      });
      await page.goto(site+'/studio/c/connect4');
      const target=page.locator(selector);
      await page.getByText('Reading the listed events',{exact:true}).waitFor();
      await target.click();
      const panel=page.getByRole('dialog',{name:'Details',exact:true});
      const body=panel.locator('.cxd-body');
      try{
        await page.screenshot({path:info.outputPath('pending.png')});
        await expect(body).toContainText('Reading the event listing',{timeout:1500});
      }finally{release();}
      if(result==='ready')await expect(body.locator('[data-covenant-details="connect4"]')).toBeVisible();
      else await expect(body).toContainText('could not be read');
      await page.screenshot({path:info.outputPath(result+'.png')});
      if(result==='failed'){
        retry=true;
        const again=panel.getByRole('button',{name:'Check again'});
        expect((await again.boundingBox()).height).toBeGreaterThanOrEqual(44);
        await again.click();
        await expect(body.locator('[data-covenant-details="connect4"]')).toBeVisible();
      }
      await page.keyboard.press('Escape');
      await expect(target).toBeFocused();
    });
  }
  for(const width of [390,1440])for(const {pattern,url} of visualRoutes()){
    test('VI route '+width+' '+pattern,async({page},info)=>{
      test.setTimeout(18000);
      await page.setViewportSize({width,height:width<600?844:900});
      await fixture(page);
      await page.route(site+'/**',route=>{
        const req=route.request(),path=new URL(req.url()).pathname;
        if(req.method()!=='GET')return route.fallback();
        if(/^\/tools\/(daa|cold-recovery)\/$/.test(path))
          return route.fulfill({path:resolve(process.env.COVEX_TEST_SITE_DIST || 'dist','.'+path,'index.html')});
        if(path==='/api/events/templates')return route.fulfill({json:listedEvents()});
        const tx='7'.repeat(64);
        if(path==='/api/covenants/'+tx)return route.fulfill({json:{covenant:{
          tx_id:tx,name:'Field trip',covenant_type:'P2SH',creator_addr:'fixture',
          current_balance_kas:1.12345678,funding_state:'funded',balance_checked_at:1900000000,timestamp:1900000000,
        }}});
        if(path==='/api/terminal-config/'+tx)return route.fulfill({json:{success:true,config:{},revision:0}});
        return route.fallback();
      });
      await page.goto(site+url);
      // Wait out redirect and lazy chunks. The editor portals sit next to
      // the app root, which can legitimately contain an empty main element.
      const expected={'/studio/games':'/studio','/studio/games/:kind':'/studio/c/price_event'}[pattern];
      if(expected)await page.waitForURL(u=>u.pathname===expected,{timeout:5000});
      await page.waitForFunction(()=>{
        if(document.querySelector('[data-route-loading]'))return false;
        if(location.pathname.startsWith('/embed/covenant/'))
          return !!document.querySelector('[data-covenant-preview="ok"]');
        return !!document.querySelector(
          '#workspace-main, #main-content > :not(script), #covex-explore-return, h1, [data-site-back]'
        );
      },undefined,{timeout:5500});
      const destination=new URL(page.url()).pathname;
      const kind=destination.split('/')[3];
      const listing=destination.startsWith('/studio/c/') && SITE_KIND_KEYS.includes(kind);
      if(listing)await page.locator('[data-site-kind] #cs-title').waitFor({timeout:5000});
      await page.evaluate(async()=>{
        await document.fonts.ready;
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      });
      const target=page.locator(selector);
      const path=new URL(page.url()).pathname;
      const settled=await page.evaluate(()=>({
        title:document.title,
        heading:document.querySelector('h1')?.textContent?.trim().slice(0,120),
        controls:[...document.querySelectorAll('[data-covex-details-control]')].map(el=>el.getBoundingClientRect().toJSON()),
      }));
      await info.attach('route',{body:JSON.stringify({pattern,path,width,...settled}),contentType:'application/json'});
      await page.screenshot({path:info.outputPath('destination.png')});
      expect(await controlIssues(page),pattern+' → '+path).toEqual([]);
      await expect(target).toHaveAccessibleName('Details');
      const before=await target.boundingBox();
      // Compare the usable edge, including legacy links after redirects.
      if(/^\/(?:c|studio\/(?:games|c)|covenant|markets|pools|raffle(?:-king)?|gift|switch|agree|predict|vault|sealed|chess|tictactoe|kaspa-chess-event|checkers)(?:\/|$)/.test(url)){
        const end=await target.evaluate(el=>document.documentElement.clientWidth-el.getBoundingClientRect().right);
        expect(before.y,pattern+' top').toBeCloseTo(12,0);
        expect(end,pattern+' trailing clearance').toBeCloseTo(width===390?12:16,0);
        expect([before.width,before.height],pattern+' target').toEqual([44,44]);
      }
      if(pattern==='/covenant/:id'){
        const notice=await page.locator('[data-welcome-notice]').boundingBox();
        const audit=await page.locator('[data-covenant-audit="banner"]').boundingBox();
        expect(audit.y-notice.y-notice.height,'single header reservation').toBeLessThan(56);
      }
      await target.click({timeout:3000});
      const dialog=page.getByRole('dialog',{name:'Details',exact:true});
      await expect(dialog).toBeVisible({timeout:3000});
      const body=dialog.locator('.cxd-body');
      await expect(body).toBeVisible();
      expect((await body.innerText()).trim().length).toBeGreaterThan(20);
      await page.screenshot({path:info.outputPath('dialog.png')});
      if(listing)await expect(body.locator('[data-covenant-details="'+kind+'"]')).toBeVisible();
      for(const retry of await body.locator('.cd-btn:visible,.cd-ver:visible').all()){
        expect((await retry.boundingBox()).height).toBeGreaterThanOrEqual(44);
      }
      if(path.startsWith('/tools/')){
        const after=await target.boundingBox();
        expect(Math.abs(after.x-before.x),'opening the tool should not shift the page').toBeLessThan(1);
      }
      if(path.startsWith('/address/')){
        await expect(body).toContainText('unknown');
        await expect(page.locator('.cv-address')).toContainText('Shortened');
      }
      if(path.startsWith('/embed/covenant/'))
        await expect(page.locator('[data-covenant-preview]')).toContainText('1.12345678',{timeout:1500});
      const close=dialog.getByRole('button',{name:'Close details',exact:true});
      const obscured=await close.evaluate(button=>{
        const bar=document.getElementById('covex-explore-return');
        const owner=button.getRootNode().host;
        if(!bar || !owner)return false;
        // An inert layer can cover the entire button while pointer hit
        // testing passes through it. Compare the two body-level layers.
        const area=bar.getBoundingClientRect(),box=button.getBoundingClientRect();
        return area.bottom>box.top && area.top<box.bottom && area.left<box.right &&
          area.right>box.left && Number(getComputedStyle(bar).zIndex)>=Number(getComputedStyle(owner).zIndex);
      });
      expect(obscured,'inert Explore bar painted over the Close button').toBe(false);
      await close.click({timeout:3000});
      await expect(target).toBeFocused();
      await target.click({timeout:3000});
      await expect(dialog).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(target).toBeFocused();
      await expect(page.locator('html.cxd-lock')).toHaveCount(0);
      if(path==='/developers'){
        const section=page.locator('section').filter({has:page.getByRole('heading',{name:'Wallet actions'})}).last();
        const code=section.locator('pre code');
        await expect(code).toContainText('window.covex');
        await expect(code).not.toContainText('sdk.js');
        const methods=section.locator('dt');
        await expect(methods).toHaveText(['requestAccounts','getBalance','signMessage','sendKaspa','signPskt','getReceiveAddress']);
        const firstPaint=await section.evaluate(el=>{
          window.scrollTo({top:window.scrollY+el.getBoundingClientRect().top-165,behavior:'instant'});
          // Read before the passive scroll event. On mobile a single uncovered
          // frame lets the previous paragraph show through the navigation.
          const header=document.querySelector('nav.site-header');
          return {y:window.scrollY,fill:getComputedStyle(header,'::before').backgroundColor};
        });
        await page.screenshot({path:info.outputPath('extension.png')});
        await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
        await page.screenshot({path:info.outputPath('extension-settled.png')});
        expect(firstPaint.y).toBeGreaterThan(0);
        expect.soft(firstPaint.fill,'header before scroll event').toBe('rgb(0, 0, 0)');
        expect(await page.locator('nav.site-header').evaluate(el=>getComputedStyle(el,'::before').backgroundColor)).toBe('rgb(0, 0, 0)');
        await methods.last().scrollIntoViewIfNeeded();
        await page.screenshot({path:info.outputPath('methods.png')});
        expect(await code.evaluate(el=>el.parentElement.scrollWidth-el.parentElement.clientWidth)).toBeLessThanOrEqual(1);
        expect(await section.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
      }
    });
  }
}
