import { test as base, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { readFileSync, existsSync, realpathSync, statSync } from 'node:fs';
import { resolve, sep, extname } from 'node:path';

export const site = 'https://covex.studio';
export const wallet = 'https://wallet.covex.studio';

// Never pass a request through to the real origin. Empty test profiles and
// blocked service workers keep requests visible to the offline fixture.
export const test = base.extend({
  offlineResearch: [false, { option:true }],
  nativeTabs: [false, { option:true }],
  // A modifier click in WebKit can load a new tab's first document outside
  // Playwright routing. Keep its actual href and speculative preloads on
  // loopback and serve only the installed Studio shell and static assets.
  testOrigin: async ({ nativeTabs }, provide) => {
    if (!nativeTabs) return provide(site);
    const root=realpathSync(process.env.COVEX_TEST_SITE_DIST || 'dist');
    const types={'.js':'text/javascript','.css':'text/css','.woff2':'font/woff2','.png':'image/png',
      '.svg':'image/svg+xml','.json':'application/json','.html':'text/html','.ico':'image/x-icon','.wasm':'application/wasm'};
    const unexpected=[];
    const server=createServer((req,res)=>{
      const path=req.url.split('?')[0];
      if (!['GET','HEAD'].includes(req.method)) {
        unexpected.push(req.method+' '+path);
        res.writeHead(403).end();
        return;
      }
      if (/^\/(?:api|ws|dag-api)(?:\/|$)/.test(path)) {
        res.writeHead(503,{'Content-Type':'application/json'}).end('{"error":"Isolated read unavailable"}');
        return;
      }
      if (/^\/dag(?:\/|$)/.test(path)) return res.writeHead(404).end();
      const page=['/','/studio','/about','/design'].includes(path);
      const shell=page && existsSync(resolve(root,'.'+path+'/index.html'))?path+'/index.html':'/index.html';
      const asset=page?shell:path;
      if (page || /^\/(?:assets\/|fonts\/)?[\w.-]+\.(?:js|css|woff2|png|svg|json|ico|wasm)$/.test(asset)) {
        const file=resolve(root,'.'+asset);
        if (existsSync(file) && realpathSync(file).startsWith(root+sep) && statSync(file).isFile()) {
          res.writeHead(200,{'Content-Type':types[extname(file)],'Cache-Control':'no-store'}).end(readFileSync(file));
          return;
        }
      }
      unexpected.push(req.method+' '+path);
      res.writeHead(404).end();
    });
    await new Promise((ok,fail)=>server.once('error',fail).listen(0,'127.0.0.1',ok));
    try { await provide('http://127.0.0.1:'+server.address().port); }
    finally { server.closeAllConnections();server.close(); }
    expect(unexpected).toEqual([]);
  },
  page: async ({ context, page, offlineResearch, testOrigin }, provide) => {
    const errors = [], writes = [];
    page.on('pageerror', e => errors.push(e.message));
    if (testOrigin!==site) context.on('page',p=>p.on('pageerror',e=>errors.push(e.message)));
    await context.routeWebSocket('**/*', socket => socket.close());
    await context.route('**/*', route => {
      const req = route.request();
      const {origin, pathname} = new URL(req.url());
      if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method())) {
        writes.push(req.method() + ' ' + pathname);
        return route.abort();
      }
      if (origin===testOrigin && testOrigin!==site) return route.continue();
      if (![testOrigin, wallet].includes(origin) || /^\/(api|ws)(\/|$)/.test(pathname)) {
        return route.fulfill({status:503, json:{error:'No external services in this test'}});
      }
      // The DAG viewer has its own document. It must never boot a nested copy of the app.
      if (origin === testOrigin && /^\/dag(?:\/|$)/.test(pathname)) {
        return route.fulfill({status:404, contentType:'text/html', body:'<!doctype html><title>DAG unavailable offline</title>'});
      }
      if (offlineResearch && origin === wallet) {
        writes.push('Wallet access from offline research');
        return route.abort();
      }
      const root = realpathSync(offlineResearch ? (process.env.COVEX_RESEARCH_DIST || 'offline-dist') : origin === wallet ? '../wallet/web/dist' : process.env.COVEX_TEST_SITE_DIST || 'dist');
      const fixedShell = /^\/[a-z-]+$/.test(pathname) && existsSync(resolve(root, '.' + pathname + '/index.html'));
      const path = req.isNavigationRequest() ? (fixedShell ? pathname + '/index.html' : '/index.html') : decodeURIComponent(pathname);
      let file;
      try { file = realpathSync(resolve(root, '.' + path)); }
      catch { return route.fulfill({status:404}); }
      if (!file.startsWith(root + sep) || !statSync(file).isFile()) return route.abort();
      return route.fulfill({path:file});
    });
    await provide(page);
    expect(errors).toEqual([]);
    expect(writes).toEqual([]);
  },
});
export { expect };
