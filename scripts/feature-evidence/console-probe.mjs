// Developer documentation controls only. All synthetic requests end in the browser.
import assert from 'node:assert/strict';
import { networkInterfaces } from 'node:os';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { existsSync, realpathSync, statSync } from 'node:fs';

assert.deepEqual(Object.keys(networkInterfaces()), ['lo']);
const { chromium, expect } = createRequire(new URL('../../frontend/package.json',import.meta.url))('@playwright/test');
const site = 'https://covex.invalid';
const root = realpathSync(process.argv[2]);
const browser = await chromium.launch();
const result = {};
const hidden = ['GET /csp-reports/summary', 'POST /csp-report'];

async function start() {
  const page = await browser.newPage({serviceWorkers:'block', reducedMotion:'reduce'});
  page.setDefaultTimeout(4500);
  const calls = [];
  const violations = [];
  let phase = 'ready';
  page.on('pageerror', e => violations.push(e.message));
  page.on('dialog', async d => {violations.push('dialog');await d.dismiss();});
  await page.context().routeWebSocket('**/*',socket => {violations.push('socket');socket.close();});
  await page.context().route('**/*',route => {
    const req = route.request();
    const u = new URL(req.url());
    const path = u.pathname;
    const method = req.method();
    if (u.origin !== site || path.startsWith('/wallet/') ||
        (method !== 'GET' && !(path === '/api/compile' && method === 'POST'))) {
      violations.push(method+' '+path);
      return route.abort();
    }
    if (path.startsWith('/api/')) {
      const body = method === 'POST' ? req.postDataJSON() : null;
      calls.push({method,path:path.slice(4)+u.search,body});
      if (phase==='negative') return route.fulfill({status:503,json:{error:'fixture offline'}});
      return route.fulfill({contentType:'application/json',body:'{"balance":9007199254740993,"tag":"'+phase+'"}'});
    }
    const file = resolve(root,req.isNavigationRequest()?'index.html':'.'+path);
    if (!existsSync(file)||!realpathSync(file).startsWith(root+'/')||!statSync(file).isFile())
      return route.fulfill({status:404});
    return route.fulfill({path:file});
  });
  await page.goto(site+'/developers');
  const response = page.locator('[data-api-response]');
  await expect(response).toContainText('ready');
  calls.length=0;
  return {page,calls,response,violations,setPhase:value=>{phase=value;}};
}

async function action(id) {
  const {page,calls,response,violations,setPhase} = await start();
  try {
    const filter = page.getByRole('searchbox',{name:'Filter paths'});
    const button = page.locator('[data-api-path="'+id+'"]');
    const run = page.locator('[data-api-run]');
    if (hidden.includes(id)) {
      const count = await button.count();
      await filter.fill(id);
      const empty = await page.getByText('No paths match.',{exact:true}).isVisible();
      return {positive:{count}, negative:{empty,requests:calls.length}};
    }
    const endpoint = id.split(' ')[1];
    const fields = page.locator('.api-detail .api-field');
    const example = page.locator('#api-detail pre.api-code:not([data-api-response])');
    const denied = id.startsWith('POST') && endpoint !== '/compile';
    setPhase('positive');
    await filter.fill(id);
    await button.click();
    await expect(page.getByRole('heading',{name:id,exact:true})).toBeFocused();
    if (denied) {
      const positive = {disabled:await run.isDisabled(),requests:calls.length,example:(await example.textContent()).includes(endpoint)};
      await page.keyboard.press('Control+Enter');
      await expect(response).toContainText(/signature|broadcast/);
      return {positive,negative:{denied:(await response.innerText()).trim(),requests:calls.length}};
    }
    const challenge = endpoint.includes('-challenge/');
    const needsInput = endpoint.includes('{') || endpoint==='/address/balances';
    if (needsInput || endpoint==='/compile') {
      assert.equal(calls.length,0);
      if (needsInput) await expect(run).toBeDisabled();
      await fields.first().fill(endpoint==='/compile'?'contract Fixture() {}':'fixture');
      if (challenge) {
        const name = endpoint.includes('/name-challenge/');
        await page.getByLabel(name ? 'New display name' : 'New .kas domain', {exact:true})
          .fill(name ? 'June Lake' : 'june-lake.kas');
        await expect(page.locator('#api-detail')).toContainText(/blank.*clear/i);
        assert.equal(calls.length,0,'editing the form created a challenge');
      }
      await run.click();
    }
    await expect(response).toContainText('positive');
    assert.equal(calls.length,1);
    const positive = {...calls[0], exact:(await response.innerText()).includes('9007199254740993'),
      curl:(await example.innerText()).includes('/api'+calls[0].path)};
    await page.getByRole('button',{name:'fetch',exact:true}).click();
    positive.fetch=(await example.innerText()).includes('/api'+calls[0].path);
    if (await fields.count()) {
      if (challenge) await fields.nth(1).fill('');
      else await fields.first().fill('changed');
      await expect(response).not.toContainText('positive');
      if (challenge) {
        await button.click();
        await expect(run).toBeEnabled();
        assert.equal(calls.length,1,'merely selecting an entry created another challenge');
      }
    }
    setPhase('negative');
    await page.keyboard.press('Control+Enter');
    await expect(response).toContainText('fixture offline');
    await expect(run).toBeEnabled();
    const negative = {calls:calls.length, stale:(await response.innerText()).includes('positive'),
      failure:await page.locator('#api-detail').getByText(/^503, /).count()};
    if (challenge) negative.clear = calls[1];
    return {positive,negative};
  } finally {
    await page.context().close();
    assert.deepEqual(violations,[]);
  }
}

try {
  const initial = await start();
  const ids = await initial.page.locator('[data-api-path]').evaluateAll(rows=>rows.map(r=>r.dataset.apiPath));
  await initial.page.context().close();
  assert.deepEqual(initial.violations,[]);
  assert.equal(new Set(ids).size,ids.length);
  for (const id of [...ids,...hidden]) {
    try { result['docs:'+id] = await action(id); }
    catch (error) { console.error(id,error);result['docs:'+id]={failed:true}; }
  }
} finally { await browser.close(); }
process.stdout.write(JSON.stringify(result));
