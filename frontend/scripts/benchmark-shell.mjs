// Local, cold browser contexts. Synthetic per-asset delay and no API or RPC.
import assert from 'node:assert/strict';
import { readFileSync, realpathSync } from 'node:fs';
import { resolve, extname, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';

const roots = process.argv.slice(2).map(p => realpathSync(p));
if (!roots.length) roots.push(realpathSync('dist'));
const origin = 'https://covex.invalid';
const types = { '.js':'text/javascript', '.css':'text/css', '.woff2':'font/woff2', '.svg':'image/svg+xml', '.png':'image/png', '.webp':'image/webp', '.ico':'image/x-icon' };
const browser = await chromium.launch();
const trials = [];
try {
  for (let i = 0; i < 6; i++) {
    // Alternate archive order to spread the cost of the first navigation.
    for (const root of i % 2 ? [...roots].reverse() : roots) {
      const arm = roots.indexOf(root);
      const context = await browser.newContext({ viewport:{width:390,height:844}, serviceWorkers:'block', reducedMotion:'reduce' });
      const errors = [];
      const scripts = new Set();
      const page = await context.newPage();
      page.on('pageerror', e => errors.push(e.name));
      await context.routeWebSocket('**/*', ws => ws.close());
      await context.route('**/*', async route => {
        const req = route.request();
        const url = new URL(req.url());
        if (url.origin !== origin || req.method() !== 'GET' || url.pathname.startsWith('/api/')) {
          return route.fulfill({ status:503, json:{error:'Offline test'} });
        }
        const doc = url.pathname === '/sandbox';
        const filename = resolve(root, doc ? 'index.html' : '.' + url.pathname);
        let body;
        try {
          assert(realpathSync(filename).startsWith(root + sep));
          body = readFileSync(filename);
        } catch {
          if (url.pathname.startsWith('/assets/')) errors.push('Missing ' + url.pathname);
          return route.fulfill({ status:404 });
        }
        if (/\.(css|js)$/.test(url.pathname)) scripts.add(url.pathname);
        await delay(50);
        return route.fulfill({body,contentType:doc?'text/html':types[extname(filename)] || 'application/octet-stream'});
      });
      try {
        await page.goto(origin+'/sandbox',{waitUntil:'commit'});
        const input = page.getByTestId('build-editor-input');
        await input.waitFor({state:'visible', timeout:15000});
        const ready = await page.evaluate(async () => {
          await document.fonts.ready;
          return Math.round(performance.now());
        });
        await input.fill('// local draft');
        assert.equal(await input.inputValue(),'// local draft');
        assert.deepEqual(errors,[]);
        trials.push({arm,iteration:i,ready,assets:scripts.size});
      } finally { await context.close(); }
    }
  }
  console.log(JSON.stringify({version:browser.version(),trials},null,2));
} finally { await browser.close(); }
