// Playwright uses a fresh context. Local fixtures are the default. --live
// permits only public reads, with no wallet and no transaction methods.
import assert from 'node:assert/strict';
import { placementFixture } from './placement-fixture.mjs';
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
const owners=Array.from({length:6},(_,i)=>'kaspa:owner-'+i);
const projects = ['Zebra','Coral','Amber','Silver','Dawn','Rain'].map((name, i) => ({
  owner_address:owners[i],
  id: String(i+1).repeat(64), created_at: 1700000000 + [0,1,2,4,4,3][i], record:{name,summary:name+' tournament',kind:{title:'Game'}},
}));
const sample = {ok:true,projects,removed:{success:true,removed:[]},instances:Object.fromEntries(projects.map((p,i)=>[p.id,{
  ok:true,project:p.id,instances:[{txid:p.id,index:0,value:String([1,4,3,3,3,3][i]*1e8),unspent:true}],
}]))};

// Paid beats free. Within Free, TVL beats age, then creation time, then source order.
const expected=['Zebra','Coral','Silver','Dawn','Rain','Amber'];
try {
  for (const engine of (process.env.ENGINES || 'chromium firefox webkit').split(' ')) {
    const browser = await {chromium,firefox,webkit}[engine].launch({executablePath:engine==='webkit'?process.env.WEBKIT_EXECUTABLE_PATH:engine==='chromium'?process.env.COVEX_CHROME:undefined});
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
          if (u.pathname==='/api/paid-status') {
            const active=owners.indexOf(u.searchParams.get('address'))===0;
            return r.fulfill({json:placementFixture(u,active?'PRO':null)});
          }
          if (u.pathname==='/api/explore/bundle') return r.fulfill({json:sample});
          if(u.pathname==='/api/covenants') return r.fulfill({json:{network:'mainnet',covenants:[],offset:0,total:0}});
          if (u.pathname.startsWith('/api/')) return r.fulfill({json:{ok:true,covenants:[],ids:[],events:[],projects:[]}});
          if (u.origin!==origin || u.pathname.startsWith('/dag/')) return r.abort();
          return r.continue();
        });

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
        if (!live) await page.addInitScript(()=>{ if(window===window.top) localStorage.setItem('covex.explore.sort','name'); });
        for (const route of ['/explore','/']) {
          await page.goto(origin+route+(live?'':'?sort=oldest#events?scope=catalog&sort=name'),{waitUntil:'domcontentloaded'});
          const save = name=>folder && page.screenshot({path:resolve(folder,engine+'-'+width+'-'+(route==='/'?'home-':'')+name+'.png')});
          const input = page.locator('#explorer-search');
          const cards = page.locator('.ev-dir-card');
          const counter=page.locator('.ev-count[data-listed-count]');
          const orderedNames=()=>cards.locator('h3').allTextContents();
          await counter.waitFor();
          const heading=page.locator('.ev-directory > '+(route==='/'?'h2':'h1'));
          assert.equal(await heading.innerText(),'Explore listings');
          assert(await heading.evaluate(el=>el.getBoundingClientRect().height<=1));
          await input.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
          assert.equal(await page.locator('.ev-directory select').count(),0);
          assert.equal(await input.getAttribute('placeholder'),'Search covenants');
          if(!live) {
            assert.equal(await counter.innerText(),'6 listings');
            assert.deepEqual(await orderedNames(),expected);
          }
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
          if(!live) assert.equal(await counter.innerText(),'1 of 6 listings');
          await first.locator('.ev-bookmark').click();
          await page.getByLabel('Clear search').click();
          await page.locator('.ev-saved').click();
          assert.equal(await cards.count(),1);
          assert.equal(await first.locator('[data-event-id]').getAttribute('data-event-id'),id);
          await page.locator('.ev-saved').click();
          if(!live) {
            await cards.last().locator('.ev-bookmark').click();
            await input.focus();
            await page.locator('.ev-saved').click();
            assert.deepEqual(await orderedNames(),['Zebra','Amber']);
            assert.equal(await counter.innerText(),'2 of 6 listings');
            await page.locator('.ev-saved').click();
            await input.fill('tournament');
            assert.deepEqual(await orderedNames(),expected);
            assert.equal(await counter.innerText(),'6 of 6 listings');
            await input.fill('This cannot match any name here');
            assert.equal(await counter.innerText(),'0 of 6 listings');
            assert.equal(await cards.count(),0);
            await page.getByLabel('Clear search').click();
            assert.deepEqual(await orderedNames(),expected);
          }
          assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
          const title=await first.locator('a[aria-label]').first().getAttribute('aria-label');
          const text=title.split(':')[0].trim();
          await input.fill(text);
          await save('filtered');
          const details=first.locator('.cx-pact-details');
          const destination=new URL(await details.getAttribute('href'),origin);
          assert.equal(destination.origin,origin);
          assert.equal(destination.pathname,'/studio/c/'+id);
          assert.equal(destination.search,'?details');
          await details.click();
          await page.waitForURL(destination.href);
          await page.goBack();
          await cards.first().waitFor();
          assert.equal(await input.inputValue(),text);
          if (!live) {
            await page.getByLabel('Clear search').click();
            assert.deepEqual(await orderedNames(),expected);
            await page.locator('.ev-saved').click();
            assert.deepEqual(await orderedNames(),['Zebra','Amber']);
            await page.locator('.ev-saved').click();
            for (const item of [cards.first(),cards.last()]) await item.locator('.ev-bookmark').click();
          } else {
            await first.locator('.ev-bookmark').click();
          }
          assert.equal(await page.locator('.ev-directory select').count(),0);
          await explore();
          await page.locator('[data-community-hook]').click();
          await page.waitForFunction(()=>scrollY>100);
          await page.waitForTimeout(360);
          assert(await page.evaluate(()=>scrollY>100));
          await explore();
          if (width===1440 && await page.evaluate(()=>matchMedia('(hover:hover) and (pointer:fine)').matches)) {
            await page.getByTestId('kaspa-eater').waitFor();
            await page.waitForFunction(()=>+document.querySelector('[data-eaten-count]')?.dataset.eatenCount>0);
          }
          await save('top');
          if (!live && route==='/explore' && width === 390) {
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
          console.log(engine,route,width,live?'read-only live':'isolated','passed');
        }
        await page.close();
      }
    } finally { await browser.close(); }
  }
} finally { if(server) await server.close(); }
