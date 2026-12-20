// Playwright uses a fresh context. Local fixtures are the default. --live
// permits only public reads, with no wallet and no transaction methods.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { preview } from 'vite';
import { chromium, firefox, webkit } from 'playwright';

const live = process.argv.includes('--live');
const folder = process.env.COVEX_REPORTS;
if (folder) await mkdir(folder, {recursive:true});
const server = live ? null : await preview({build:{outDir:resolve(process.env.FRONTEND_DIST || 'dist')},
  preview:{host:'127.0.0.1',port:0,open:false}});
const origin = live ? 'https://covex.studio' : 'http://127.0.0.1:'+server.httpServer.address().port;
const projects = ['Zebra','Coral','Amber'].map((name, i) => ({
  id: String(i+1).repeat(64), created_at: 1700000000 + i, record:{name,summary:name+' tournament',kind:{title:'Game'}},
}));
const sample = {projects,removed:{ids:[]},instances:Object.fromEntries(projects.map(p=>[p.id,{instances:[]}]))};

try {
  for (const engine of (process.env.ENGINES || 'chromium firefox webkit').split(' ')) {
    const browser = await {chromium,firefox,webkit}[engine].launch({executablePath:engine==='webkit'?process.env.WEBKIT_EXECUTABLE_PATH:undefined});
    try {
      for (const width of (process.env.WIDTHS || '320 390 768 1440').split(' ').map(Number)) {
        const page = await browser.newPage({viewport:{width,height:900},serviceWorkers:'block',
          reducedMotion:width===1440?'no-preference':'reduce'});
        page.setDefaultTimeout(25000);
        const errors = [];
        page.on('pageerror',e=>errors.push(e.name));
        if (!live) await page.routeWebSocket('**/*',ws=>ws.close());
        await page.route('**/*',r=>{
          const u = new URL(r.request().url());
          if (!['GET','HEAD','OPTIONS'].includes(r.request().method())) return r.abort();
          if (live) return r.continue();
          if (u.pathname==='/api/explore/bundle') return r.fulfill({json:sample});
          if (u.pathname.startsWith('/api/')) return r.fulfill({json:{ok:true,covenants:[],ids:[],events:[],projects:[]}});
          if (u.origin!==origin || u.pathname.startsWith('/dag/')) return r.abort();
          return r.continue();
        });
        const save = name=>folder && page.screenshot({path:resolve(folder,engine+'-'+width+'-'+name+'.png')});
        const explore = async()=>{
          const menu=page.getByRole('button',{name:'Open menu',exact:true});
          if (await menu.isVisible()) await menu.click();
          const link=page.getByRole('link',{name:'Explore',exact:true}).filter({visible:true}).first();
          assert.equal(await link.getAttribute('href'),'/');
          await link.click();
          await page.waitForURL(origin+'/');
          await page.locator('h1.covex-hook-title').waitFor();
          await page.waitForFunction(()=>window.scrollY===0);
          await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
        };
        await page.goto(origin+'/explore',{waitUntil:'domcontentloaded'});
        const input = page.locator('#explorer-search');
        const cards = page.locator('.ev-dir-card');
        const sort = page.getByLabel('Sort events');
        await cards.first().waitFor();
        assert.equal(await page.locator('.ev-directory input').count(),1);
        assert.equal(await page.locator('.ev-saved').count(),0);
        assert.equal(await page.getByText(/Card estimate|Search all listings|How are listings ordered|Copy filter link/).count(),0);
        await input.focus();
        await page.evaluate(()=>document.fonts.ready);
        await page.waitForTimeout(300);
        assert(await input.evaluate(field=>{
          const css=getComputedStyle(field), shell=getComputedStyle(field.closest('.ev-search-shell'));
          return css.outlineStyle==='none' && css.boxShadow==='none' && css.borderTopWidth==='0px' &&
            parseFloat(shell.borderTopWidth)>=2 && document.documentElement.scrollWidth<=innerWidth;
        }));
        await save('search');
        const first=cards.first();
        const id=await first.locator('[data-event-id]').getAttribute('data-event-id');
        await input.fill(id);
        await input.press('Enter');
        assert.equal(await cards.count(),1);
        await first.locator('.ev-bookmark').click();
        await page.getByLabel('Clear search').click();
        await page.locator('.ev-saved').click();
        assert.equal(await cards.count(),1);
        assert.equal(await first.locator('[data-event-id]').getAttribute('data-event-id'),id);
        await page.locator('.ev-saved').click();
        await sort.selectOption('name');
        assert.equal(await sort.inputValue(),'name');
        if(!live) assert.equal(await first.locator('h3').innerText(),'Amber');
        await sort.selectOption('recent');
        if(!live) assert.equal(await first.locator('h3').innerText(),'Amber');
        assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
        const title=await first.locator('a[aria-label]').first().getAttribute('aria-label');
        const text=title.split(':')[0].trim();
        await input.fill(text);
        await save('sorted');
        const details=first.locator('.cx-pact-details');
        const destination=new URL(await details.getAttribute('href'),origin);
        assert.equal(destination.origin,origin);
        await details.click();
        await page.waitForURL(destination.href);
        await page.goBack();
        await cards.first().waitFor();
        assert.equal(await input.inputValue(),text);
        assert.equal(await sort.inputValue(),'recent');
        await explore();
        await page.locator('[data-community-hook]').click();
        await page.waitForFunction(()=>scrollY>100);
        await explore();
        if (width===1440 && await page.evaluate(()=>matchMedia('(hover:hover) and (pointer:fine)').matches)) {
          await page.getByTestId('kaspa-eater').waitFor();
          await page.waitForFunction(()=>+document.querySelector('[data-eaten-count]')?.dataset.eatenCount>0);
        }
        await save('top');
        if (!live && width === 390) {
          // Simulate the gap between a rejected navigation fetch and pagehide.
          // A real outage still needs the old-server fallback on a live page.
          await page.evaluate(() => {
            const read = window.fetch;
            window.probe = {starts:0, fallback:0};
            window.fetch = (url, opts) => {
              const path = new URL(url.url || url, location.href).pathname;
              if (path === '/api/explore/bundle') {
                window.probe.starts++;
                if (window.probe.starts === 1) {
                  window.probe.signal = opts.signal;
                  return new Promise((_,reject) => { window.probe.fail = () => reject(new TypeError('interrupted')); });
                }
                return Promise.reject(new TypeError('bundle unavailable'));
              }
              if (path === '/api/platform/projects') window.probe.fallback++;
              return read(url, opts);
            };
            window.dispatchEvent(new PageTransitionEvent('pageshow', {persisted:true}));
          });
          await page.waitForFunction(()=>window.probe.fail);
          await page.evaluate(()=>{
            window.dispatchEvent(new Event('beforeunload'));
            window.probe.fail();
          });
          await page.waitForTimeout(250);
          assert.deepEqual(await page.evaluate(()=>[window.probe.signal.aborted,window.probe.fallback]),[true,0]);
          await page.evaluate(()=>{
            window.dispatchEvent(new PageTransitionEvent('pagehide', {persisted:true}));
            window.dispatchEvent(new PageTransitionEvent('pageshow', {persisted:true}));
          });
          await page.waitForFunction(()=>window.probe.fallback===1);
        }
        assert.deepEqual(errors,[]);
        console.log(engine,width,live?'read-only live':'isolated','passed');
        await page.close();
      }
    } finally { await browser.close(); }
  }
} finally { if(server) await server.close(); }
