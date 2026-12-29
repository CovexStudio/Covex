// The browser receives URLs only. Compare outcomes in the independent Python policy.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { networkInterfaces } from 'node:os';
import { resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const site = 'https://covex.invalid';
const references = /(?:8e){32}|(?:b5){32}/i;

export async function readRoute(page) {
  const title = page.locator('h1:visible').first();
  await title.waitFor();
  // The Build header appears while the alias and lazy claim form are still settling.
  if ((await title.innerText()).trim() === 'Build a covenant') {
    await page.waitForURL(url=>url.pathname==='/build');
    await page.locator('#build-desk nav[aria-label="Build workspace"]').first().waitFor();
    if (new URL(page.url()).hash==='#claim') {
      await page.locator('[data-claim-first] [data-testid=build-claim-input]').waitFor();
    }
  }
  const heading = (await title.innerText()).replace(/\s+/g,' ').trim();
  return page.evaluate(heading => {
    const has = selector => document.querySelector(selector);
    const empty = selector => {
      const field = has(selector);
      return field?.getBoundingClientRect().width > 0 && !field.disabled && field.value === '';
    };
    let screen = 'unknown';
    if (has('.covex-first-screen a[href="/studio?new=1"]') && has('.covex-first-screen a[href="/studio?import=1"]')) screen='home';
    if (has('.ev-directory[aria-label="Public listings"]') && !has('.covex-first-screen')) screen='public listings';
    if (has('[data-covex-document=about] #product')) screen='guide';
    if (has('[data-testid=cookbook-opcodes] [data-group]')) screen='opcode directory';
    if (has('#ide-picker-title') && has('.local-start button.open-work')) screen='project picker';
    if (empty('#nf-search') && has('.cx-nf-code')) screen='empty missing page';
    if (empty('#recovery-transaction')) screen='empty recovery lookup';
    if (has('a[download][href$="covex-cold-recovery.html"]') && has('a[download][href$="family-project.js"]')) screen='reader downloads';
    if (has('#build-desk[data-work-view=script]')) {
      const controls = [...document.querySelectorAll('nav[aria-label="Build workspace"] button')];
      const blocked = controls.some(b=>b.disabled && b.textContent.trim()==='Review & Fund');
      if (blocked && !has('[data-claim-first]')) screen='code only';
      if (blocked && empty('[data-claim-first] [data-testid=build-claim-input]')) screen='empty claim lookup';
    }
    return {heading, screen, address:location.pathname+location.search+location.hash};
  }, heading);
}

async function probe(browser, root, job) {
  const context = await browser.newContext({serviceWorkers:'block',reducedMotion:'reduce'});
  const evidence = {writes:0, walletRequests:0, dialogs:0, staleReference:false};
  const page = await context.newPage();
  const errors = [];
  page.setDefaultTimeout(7500);
  page.on('pageerror', e=>errors.push(e.message));
  page.on('dialog', async d=>{ evidence.dialogs++; await d.dismiss(); });
  try {
    await context.routeWebSocket('**/*', socket=>socket.close());
    await context.route('**/*', route=>{
      const req = route.request();
      const {pathname, origin} = new URL(req.url());
      if (req.method()!=='GET') { evidence.writes++; return route.abort(); }
      if (references.test(req.url()) && !(req.isNavigationRequest() && req.url()===site+job.url.split('#')[0])) {
        evidence.staleReference=true;
      }
      if (origin.startsWith('https://wallet.') || pathname.startsWith('/wallet/')) evidence.walletRequests++;
      if (origin!==site || /^\/(?:api|wallet|dag|ws)(?:\/|$)/.test(pathname)) {
        return route.fulfill({status:503, json:{}});
      }
      let file=resolve(root,'.'+pathname);
      if (req.isNavigationRequest()) {
        const shell=resolve(file,'index.html');
        file=existsSync(shell) ? shell : resolve(root,'index.html');
      }
      if (!existsSync(file)||!realpathSync(file).startsWith(root+sep)||!statSync(file).isFile()) {
        return route.fulfill({status:404});
      }
      return route.fulfill({path:file,headers:{'referrer-policy':'no-referrer'}});
    });
    async function read() {
      const view=await readRoute(page);
      const state=await page.evaluate(()=>JSON.stringify([history.state, localStorage, sessionStorage,
        document.body.innerText, ...Array.from(document.querySelectorAll('input,textarea'),e=>e.value)]));
      evidence.staleReference ||= references.test(state);
      evidence.dialogs+=await page.locator('dialog[open], [role=dialog]:visible, [data-testid=vprog-workspace]').count();
      return view;
    }
    await page.goto(site+'/readme');
    await page.locator('[data-covex-document=readme] h1').waitFor();
    await page.goto(site+job.url);
    evidence.view=await read();
    evidence.afterReload=null;
    if (job.case==='negative') {
      await page.reload();
      evidence.afterReload=await read();
    }
    await page.goBack();
    await page.locator('[data-covex-document=readme] h1').waitFor();
    assert.equal(new URL(page.url()).origin,site);
    evidence.back=page.url().slice(site.length);
    assert.deepEqual(errors,[]);
    assert.equal(context.pages().length,1);
    return evidence;
  } finally { await context.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  assert.deepEqual(Object.keys(networkInterfaces()), ['lo'], 'Require loopback-only network namespace');
  const { chromium }=createRequire(new URL('../../frontend/package.json',import.meta.url))('playwright');
  const root=realpathSync(process.argv[2]);
  const jobs=JSON.parse(readFileSync(0,'utf8'));
  const browser=await chromium.launch();
  const results={};
  try {
    for (const job of jobs) {
      assert.match(job.url,/^\/(?!\/)/);
      const readings=results[job.key]??={};
      assert.equal(readings[job.case],undefined);
      try { readings[job.case]=await probe(browser,root,job); }
      catch (err) {
        console.error(job.key, job.case, err.message.split('\n')[0]);
        readings[job.case]={failed:true};
      }
    }
    console.log(JSON.stringify(results));
  } finally { await browser.close(); }
}
