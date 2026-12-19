// Do not accept the disclaimer, open a real wallet or make an external request.
import {chromium,firefox,webkit} from 'playwright';
import fs from 'node:fs/promises';
import {resolve,sep,extname} from 'node:path';
import assert from 'node:assert/strict';
const root=resolve(process.env.FRONTEND_DIST || 'dist');
const report=process.env.COVEX_REPORTS;
if(report) await fs.mkdir(report,{recursive:true});
const types={'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json','.wasm':'application/wasm','.woff2':'font/woff2','.svg':'image/svg+xml','.png':'image/png'};
for(const engine of (process.env.ENGINES||'chromium firefox webkit').split(' ')){
  const browser=await ({chromium,firefox,webkit}[engine]).launch({
    executablePath:engine==='webkit'?process.env.WEBKIT_EXECUTABLE_PATH:undefined
  });
  const errors=[];
  try {
    const page=await browser.newPage({serviceWorkers:'block',reducedMotion:'reduce'});
    page.setDefaultTimeout(7500);
    page.on('pageerror',e=>errors.push(e.message));
    await page.routeWebSocket('**/*',ws=>ws.close());
    await page.route('**/*',async r=>{
      const req=r.request(),u=new URL(req.url());
      if(req.method()!=='GET'||u.origin!=='https://covex.studio'||u.pathname.startsWith('/api/'))return r.fulfill({status:503,json:{error:'offline'}});
      const file=resolve(root,'.'+(req.isNavigationRequest()?'/index.html':u.pathname));
      if(!file.startsWith(root+sep)||!types[extname(file)]||!(await fs.stat(file).catch(()=>null))?.isFile())return r.fulfill({status:404});
      return r.fulfill({path:file,contentType:types[extname(file)]});
    });
    // Check an untouched first visit before clicking the DAG or dismissing
    // a notice. A settled screenshot misses the initial double header offset.
    if(engine==='chromium'){
      await page.addInitScript(()=>{
        window.firstPaintShifts=0;
        new PerformanceObserver(entries=>{
          for(const row of entries.getEntries())if(!row.hadRecentInput)window.firstPaintShifts+=row.value;
        }).observe({type:'layout-shift',buffered:true});
      });
      await page.setViewportSize({width:1440,height:950});
      await page.goto('https://covex.studio/',{waitUntil:'domcontentloaded'});
      await page.locator('[data-community-hook]').first().waitFor();
      await page.evaluate(()=>document.fonts.ready);
      await page.waitForTimeout(500);
      const shift=await page.evaluate(()=>window.firstPaintShifts);
      console.log('Fresh desktop home layout shift',shift);
      assert(shift<0.1,'The welcome notice and first screen must settle before paint');
    }
    for(const [width,height] of [[390,844],[320,568],[568,320],[768,1024],[1440,930]]) {
      await page.setViewportSize({width,height});
      await page.goto('https://covex.studio/',{waitUntil:'domcontentloaded'});
      const toggle=page.locator('[data-testid=dag-pause-toggle]:visible').first();
      await page.locator('[data-community-hook]').first().waitFor();
      if(await toggle.getAttribute('aria-pressed')!=='true')await toggle.click();
      assert.equal(await toggle.getAttribute('aria-pressed'),'true');
      assert.equal(await page.locator('.cx-diagram').count(),0);
      assert.match(await page.locator('[data-community-hook]').first().getAttribute('aria-label'),/what the Kaspa community has built/i);
      const snap=async label=>{ if(report)await page.screenshot({path:report+'/'+engine+'-'+width+'-'+label+'.png'}); };
      await page.evaluate(()=>document.fonts.ready);
      await snap('paused');
      await page.getByRole('button',{name:'Connect wallet',exact:true}).first().click();
      const modal=page.locator('.cv-gate');
      await modal.waitFor();
      await page.waitForTimeout(330);
      assert(await modal.evaluate(e=>e.scrollWidth<=e.clientWidth+1&&e.clientHeight<=innerHeight));
      await snap('terms');
      const dismiss=modal.getByRole('button',{name:'Not now',exact:true});
      await dismiss.scrollIntoViewIfNeeded();
      const rect=await dismiss.boundingBox();
      assert(rect.height>=43&&rect.y>=0&&rect.y+rect.height<=height+1,'unreachable dismissal');
      await dismiss.click();
      await modal.waitFor({state:'hidden'});
      await page.waitForTimeout(300);
      assert.equal(await page.locator('[role="dialog"]:visible').count(),0,'dismissal must not open another dialog');
      const connect=page.getByRole('button',{name:'Connect wallet',exact:true}).first();
      assert(await connect.isEnabled());
      await connect.click();
      await modal.waitFor();
      await page.keyboard.press('Escape');
      await modal.waitFor({state:'hidden'});
      await page.waitForTimeout(300);
      assert.equal(await page.locator('[role="dialog"]:visible').count(),0);
      assert.equal(page.context().pages().length,1);
      console.log(engine,width,'pause, connect, terms, dismiss passed');
    }
    assert.deepEqual(errors,[]);
  } finally {await browser.close();}
}
