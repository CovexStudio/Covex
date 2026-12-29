import { chromium, firefox, webkit } from '@playwright/test';
import { resolve, sep } from 'node:path';
import { mkdirSync, existsSync, writeFileSync, readFileSync, statSync } from 'node:fs';

const origin = 'https://covex.studio';
const root = resolve(process.env.FRONTEND_DIST || 'dist');
const reports = process.env.COVEX_REPORTS;
const keep = (file, value) => {
  if (!reports) return;
  writeFileSync(resolve(reports, file + '.json'), JSON.stringify(value, null, 2));
};
if (reports) mkdirSync(reports, {recursive: true});
const release = JSON.parse(readFileSync(resolve(root, 'release.json'))).frontend_git;
const widths = (process.env.WIDTHS || '320 390 768 1024 1440').split(' ').map(Number);

async function fixture(browser, width, engine, {studio = false, remembered = true, height, normal = false} = {}) {
  const events = {width, engine, version:browser.version(), release, urls:[], failed:[], writes:[], errors:[], ws:[], blocked:[], bytes:0};
  const ctx=await browser.newContext({
    viewport:{width, height:height || (width<640 ? 844 : 900)}, hasTouch:width<640,
    reducedMotion:normal ? 'no-preference' : 'reduce',
  });
  const page=await ctx.newPage();
  page.setDefaultTimeout(4500);
  page.on('pageerror', e => events.errors.push(e.stack || e.message));
  page.on('console', m=> {if(m.type()==='error') (events.console??=[]).push(m.text().slice(0,200));});
  await ctx.addInitScript(saved => {
    if (location.origin !== 'https://covex.studio' || window.top!==window) return;
    if(saved){
      localStorage.setItem('covex_connected_wallet','KasWare');
      localStorage.setItem('covex_connected_wallet_at',String(Date.now()));
    }
    const seen=[];
    window.walletProbes=seen;
    window.readingProbes=[];
    for(const id of ['kasware','okxwallet','covexWallet']) {
      Object.defineProperty(window,id,{configurable:true, get(){seen.push(id);if(location.pathname.toLowerCase().startsWith('/roadmap'))window.readingProbes.push(id);return undefined;}});
    }
    if(navigator.serviceWorker) navigator.serviceWorker.register = async () => { throw new Error('Offline test'); };
  },remembered && !studio);
  await ctx.routeWebSocket('**/*',ws=>{events.ws.push(new URL(ws.url()).pathname);ws.close();});
  await ctx.route('**/*', async route=>{
    const r=route.request(), url=new URL(r.url()), path=url.pathname;
    if(events.offline){ (events.offlineRequests??=[]).push(path);return route.abort(); }
    if(r.method()!=='GET')events.writes.push(r.method()+' '+path);
    if(url.origin!==origin||r.method()!=='GET') {events.blocked.push(path);return route.abort();}
    events.urls.push(path);
    if(path==='/sw.js')return route.abort();
    if(path.startsWith('/api/')) return route.fulfill({json:{}});
    if(path.startsWith('/dag'))return route.fulfill({contentType:'text/html',body:'<!doctype html>'});
    const nav=r.isNavigationRequest();
    const file=resolve(root,nav ? (/^\/roadmap\/?$/i.test(path)?'roadmap/index.html':'index.html') : '.'+path);
    if(!file.startsWith(root+sep)||!existsSync(file)||!statSync(file).isFile()){ events.failed.push(path); return route.fulfill({status:404}); }
    if(!studio && width===390 && /\/Roadmap-[\w-]+\.js$/.test(path))await new Promise(r=>setTimeout(r,370));
    events.bytes+=statSync(file).size;
    return route.fulfill({path:file});
  });
  const prefix=engine+'-'+width+(height?'-'+height:'');
  const capture=async (label,fullPage=false) => {
    if(reports) await page.screenshot({path:resolve(reports,prefix+'-'+label+'.png'),fullPage,animations:'disabled'});
  };
  return {ctx,page,events,prefix,capture};
}
async function settle(page) {
  await page.evaluate(async () => {await document.fonts.ready; await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));});
}

export { fixture, keep, origin, settle };

export async function inspect(label,check){
  for(const engine of (process.env.ENGINES||'chromium firefox webkit').split(' ')){
    const browser=await {chromium,firefox,webkit}[engine].launch({
      executablePath:engine==='webkit'?process.env.WEBKIT_EXECUTABLE_PATH:undefined,
      ignoreDefaultArgs:engine==='chromium'?['--hide-scrollbars']:undefined,
      args:engine==='chromium'?['--disable-features=OverlayScrollbar']:undefined,
    });
    try{for(const width of widths){await check(browser,width,engine);console.log(label,engine,width,'passed');}}
    finally{await browser.close();}
  }
}
