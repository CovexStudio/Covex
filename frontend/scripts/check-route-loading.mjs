// Exercise the real suspense boundary against the built app. Hold just the
// requested page bundle, so even a fast local machine must paint the fallback.
import assert from 'node:assert/strict';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { chromium, firefox, webkit } from 'playwright';

const root = realpathSync(process.env.FRONTEND_DIST || 'dist');
const origin = 'http://127.0.0.1:51363';
const sections = {pricing:'Pricing', roadmap:'Roadmap', readme:'Readme', developers:'Developers', activity:'ActivityCenter'};
const errors = [];
for (const [name, engine] of Object.entries({ chromium, firefox, webkit })) {
  const browser = await engine.launch(name === 'webkit' && process.env.WEBKIT_EXECUTABLE_PATH
    ? {executablePath:process.env.WEBKIT_EXECUTABLE_PATH} : {});
  try {
    let count = 0;
    for (const [path, bundle] of Object.entries(sections)) {
      const page = await browser.newPage({serviceWorkers:'block',reducedMotion:'reduce'});
      page.setDefaultTimeout(10000);
      page.on('pageerror',e => errors.push([name,path,e.message]));
      let release;
      const hold = new Promise(r=>{ release=r; });
      const chunk = new RegExp('^/assets/'+bundle+'-[^/]+\\.js$');
      await page.routeWebSocket('**/*',ws=>ws.close());
      await page.route('**/*',async route=>{
        const request=route.request();
        const url=new URL(request.url());
        if (!['GET','HEAD','OPTIONS'].includes(request.method())) {
          errors.push([name,path,request.method(),url.pathname]);
          return route.abort();
        }
        if (url.origin!==origin || url.pathname.startsWith('/api/')) {
          return route.fulfill({status:503,json:{error:'No external service'}});
        }
        const file=resolve(root,'.'+decodeURIComponent(url.pathname));
        if (chunk.test(url.pathname)) await hold;
        if (request.isNavigationRequest()) return route.fulfill({path:resolve(root,'index.html')});
        if (!existsSync(file)||!realpathSync(file).startsWith(root+sep)||!statSync(file).isFile()) return route.fulfill({status:404});
        return route.fulfill({path:file});
      });
      const loading=page.locator('#main-content [role=status]').filter({hasText:/Loading /}).first();
      const request=page.waitForRequest(r=>chunk.test(new URL(r.url()).pathname));
      try {
        await Promise.all([request,page.goto(origin+'/'+path,{waitUntil:'domcontentloaded'})]);
        await loading.waitFor({state:'attached'});
        for (const [width,height] of [[320,740],[390,844],[820,960],[1440,960],[1920,1080],[844,390]]) {
          await page.setViewportSize({width,height});
          const metrics=await page.locator('.site-footer').evaluate(async el=>{
            await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
            return {top:el.getBoundingClientRect().top,height:innerHeight,width:document.documentElement.scrollWidth};
          });
          if (metrics.top < metrics.height-1 || metrics.width > width+1) errors.push({name,path,width,...metrics});
          count++;
        }
      } finally { release(); }
      await loading.waitFor({state:'detached'});
      await page.locator('.site-footer').scrollIntoViewIfNeeded();
      assert.ok(await page.locator('.site-footer a').first().isVisible());
      await page.close();
    }
    assert.equal(count,30);
    console.log(name,count,'loading layouts measured');
  } finally { await browser.close(); }
}
console.log('Route loading failures',JSON.stringify(errors));
assert.equal(errors.length,0);
