// Serve only the already built applications in a clean browser context.
// Browser origin and paths match hosting. External services are unavailable, by design.
// For real-data smoke tests, pass --public instead. Only read-only requests can leave.
import { chromium, firefox, webkit } from 'playwright';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve, extname, sep } from 'node:path';
import assert from 'node:assert/strict';
const live = process.argv.includes('--public');
const root = resolve('dist');
const wallet = resolve('../wallet/web/dist');
const siteUrl = 'https://covex.studio';
const walletUrl = 'https://wallet.covex.studio';
const out = resolve(process.env.COVEX_REPORTS || '../../.phase1/browser-' + (live ? 'public' : 'local'));
await fs.mkdir(out, { recursive: true, mode: 0o700 });
const sizes = (process.env.WIDTHS || '320 360 375 390 393 412 414 430 768 820 1024 1280 1440 1920 2560').split(' ').map(Number);
const pages = (process.env.PATHS || '/ /wallet /explore /build /sandbox /design /studio /studio/manage /cosign /opcodes /pricing /about /developers /recover').split(' ');
const engines = (process.env.ENGINES || 'chromium firefox webkit').split(' ');
const report = [];
const types = {'.html':'text/html', '.js':'text/javascript', '.css':'text/css', '.svg':'image/svg+xml', '.png':'image/png', '.jpg':'image/jpeg', '.json':'application/json', '.webp':'image/webp', '.wasm':'application/wasm', '.woff2':'font/woff2'};
async function intercept(route) {
  const request = route.request();
  const url = new URL(request.url());
  if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method())) return route.abort();
  if (live) return route.continue();
  if (![siteUrl,walletUrl].includes(url.origin) || /^\/(api|ws)(\/|$)/.test(url.pathname))
    return route.fulfill({ status:503, json:{error:'Offline test'} });
  // The DAG viewer has its own document. It must never boot a nested copy of the app.
  if (url.origin === siteUrl && /^\/dag(?:\/|$)/.test(url.pathname)) {
    return route.fulfill({status:404, contentType:'text/html', body:'<!doctype html><title>DAG unavailable offline</title>'});
  }
  const dir = url.origin === siteUrl ? root : wallet;
  const file = resolve(dir,'.'+(request.isNavigationRequest()?'/index.html':url.pathname));
  if (!file.startsWith(dir+sep) || !existsSync(file) || !(await fs.stat(file)).isFile()) return route.fulfill({ status:404 });
  return route.fulfill({path:file,contentType:types[extname(file)] || 'application/octet-stream'});
}
for (const name of engines) {
  const browser = await ({chromium,firefox,webkit}[name]).launch({
    executablePath:name==='webkit'?process.env.WEBKIT_EXECUTABLE_PATH:undefined
  });
  const context = await browser.newContext({serviceWorkers:'block',reducedMotion:'reduce',hasTouch:true});
  await context.route('**/*',intercept);
  if (!live) await context.routeWebSocket('**/*', ws => ws.close());
  try {
    for (const path of pages) {
      const page = await context.newPage();
      const errors = [], failed = [], warnings = [];
      page.on('pageerror', e => errors.push(e.name+' '+e.message.slice(0,100)));
      page.on('console', m=> { if (m.type()==='error') warnings.push(m.text().split('?')[0].slice(0,110)); });
      page.on('response', r=>{if(r.status()>=400)failed.push(new URL(r.url()).pathname.slice(0,80)+' '+r.status());});
      await page.setViewportSize({width:390,height:844});
      try {
        const response = await page.goto(path==='/wallet'?walletUrl:siteUrl+path,{waitUntil:'domcontentloaded',timeout:45000});
        assert.equal(response.status(),200);
        const selector = ({'/wallet':'#create-form', '/':'h1.covex-hook-title','/studio':'[data-testid=studio-ide]', '/explore':'.ev-directory input[type=search]','/build':'[data-testid=build-editor-input]','/sandbox':'[data-testid=build-editor-input]'})[path];
        if(selector) await page.locator(selector).first().waitFor({state:'visible', timeout:18000});
        else await page.waitForFunction(()=>document.querySelector('main h1,main h2,main input,main button,main a,section h1,section h2,.studio-workspace,h1,[data-studio-canvas]') || document.body.innerText.trim().length>650,null,{timeout:10000});
        if(live && path==='/explore') await page.locator('.ev-directory [data-listed-count]').waitFor({timeout:30000});
        await page.evaluate(()=>document.fonts.ready);
        await page.waitForTimeout(live ? 1250 : 250);
        for(const [width,height] of [...sizes.map(w=>[w,w<600?844:960]),[844,390],[667,320]]) {
          await page.setViewportSize({width,height});
          await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true)))));
          if (path === '/sandbox' || path === '/build') {
            const fit=await page.locator('.bd-bar [role=group]').evaluate(el=>{
              const parent=el.getBoundingClientRect();
              const items=[...el.querySelectorAll('button,a')].filter(n=>n.getClientRects().length);
              const views=[...document.querySelectorAll('.bd-footer button')];
              return items.map(n=>n.textContent.trim()).join('|')==='SilverScript|Argent|Raw script'
                && views.map(n=>n.textContent.trim()).join('|')==='Code|Output|Logic|Simulate|Review & Fund'
                && views.every(n=>n.clientWidth>0 && n.scrollWidth<=n.clientWidth+1 &&
                  n.getBoundingClientRect().right<=innerWidth+1 && n.getBoundingClientRect().left>=0)
                && items.every(n=>{
                const box=n.getBoundingClientRect();
                const text=document.createRange();
                text.selectNodeContents(n);
                const label=text.getBoundingClientRect();
                return box.left>=parent.left-1 && box.right<=parent.right+1 &&
                  label.left>=box.left+3 && label.right<=box.right-3;
              });
            });
            assert.equal(new URL(page.url()).pathname.replace(/\/$/,''),'/build');
            assert(fit,'Build control or text outside its bounds at '+width+'px');
          }
          // Local empty profiles have no published creator text or user code.
          // Route metadata and CSS-generated separators must be checked rendered.
          if (!live) assert.deepEqual(await page.evaluate(() => {
            const bad = [];
            const marks = /[•·●○◦⋅∙◉◎⬤]|^(?:…|\.{3})$/u;
            for (const el of document.querySelectorAll('body *')) {
              if (el.closest('code,pre,textarea,script,style,svg,canvas,[contenteditable=true]') ||
                  !el.getClientRects().length || getComputedStyle(el).visibility === 'hidden') continue;
              const direct = [...el.childNodes].filter(n => n.nodeType===3).map(n => n.textContent.trim());
              const style=getComputedStyle(el);
              const dot=el.getAttribute('aria-hidden')==='true' && !el.childElementCount && !el.textContent.trim() &&
                el.offsetWidth===el.offsetHeight && el.offsetHeight>1 && el.offsetHeight<13 &&
                /dot|pulse|indicator/i.test(el.className) && /50%|9999px/.test(style.borderRadius);
              if (dot || marks.test(el.getAttribute('placeholder')||'') || direct.some(text => marks.test(text) || /^(Loading|Checking|Sending|Reading).*…$/.test(text)) ||
                  ['::before','::after'].some(p => marks.test(getComputedStyle(el,p).content.replace(/"/g,''))) ||
                  (el.matches('li') && ['disc','circle'].includes(getComputedStyle(el).listStyleType)))
                bad.push(el.tagName+'.'+el.className.toString().slice(0,40));
            }
            return bad.slice(0,5);
          }), [], 'Decorative marks or loading dots');
          const info=await page.evaluate(()=>({
            overflow:document.documentElement.scrollWidth-innerWidth,
            title:document.querySelector('h1')?.innerText?.slice(0,65),
            content:document.body.innerText.length,
            actual:location.pathname
          }));
          report.push({name,path,width,height,...info,errors:errors.slice(0,3),failed:failed.slice(0,3),warnings:warnings.slice(0,2)});
          if([320,390,1440].includes(width) || info.overflow>2) {
            const file=name+'-'+width+'-'+(path.slice(1).replace(/[^a-z0-9]/gi,'-')||'home');
            await page.screenshot({path:out+'/'+file+'.png',timeout:10000});
          }
        }
        console.log(name,path,'exceptions',errors.length,'failed responses',failed.length);
      } catch(e) { report.push({name,path,failure:e.message.slice(0,140)}); console.log('FAIL',name,path,e.message.slice(0,115)); }
      finally {await page.close(); await fs.writeFile(out+'/report.json',JSON.stringify(report,null,2));}
    }
  } finally {await browser.close();}
}
const bad=report.filter(r=>r.failure || r.errors?.length || r.overflow>2 || r.content<30);
console.log(report.length,'checks',bad.length,'exceptions or layout failures');
if(bad.length) process.exitCode=1;
