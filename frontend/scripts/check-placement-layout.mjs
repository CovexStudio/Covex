// Isolated responsive regression. Only local assets and synthetic pricing responses are served.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { chromium, firefox, webkit } from 'playwright';

const dist = resolve(process.env.FRONTEND_DIST || 'dist');
const reports = process.env.COVEX_REPORTS;
if (reports) await mkdir(reports, { recursive: true });
const tiers = ['EXPLORER', 'BUILDER', 'PRO', 'MAX'].map((name, i) => ({
  name, currency: 'EUR', price_eur: i ? 100.25 * i : 0,
  price_kas: 1234.125 * i, price_sompi: 123412500000 * i,
}));
const events = tiers.slice(1).map(({ name }, i) => ({
  id: i + 1, detail: name, event_type: 'tier_upgraded', network: 'mainnet',
  timestamp: 1760000000 - i * 86400, covenant_id: String(i + 1).repeat(64),
  amount_kaspa: [1000.00000001, 0.00000001, 87654.12345678][i],
}));
const origin = 'http://localhost';
const widths = [320, 360, 375, 390, 393, 412, 430, 568, 768, 820, 1024, 1280, 1440, 1920, 2560];
for (const engine of (process.env.ENGINES || 'chromium firefox webkit').split(' ')) {
  const browser = await {chromium, firefox, webkit}[engine].launch({
    executablePath: engine === 'webkit' ? process.env.WEBKIT_EXECUTABLE_PATH : undefined,
  });
  try {
    const context = await browser.newContext({ reducedMotion: 'reduce', serviceWorkers: 'block', locale: 'en-US' });
    await context.routeWebSocket('**/*', ws => ws.close());
    await context.route('**/*', async route => {
      const request = route.request();
      const {pathname, origin: host} = new URL(request.url());
      if (host !== origin || request.method() !== 'GET') return route.abort();
      if (pathname.startsWith('/api/')) {
        const json = pathname === '/api/tiers' ? {tiers, currency: 'EUR'} :
          pathname === '/api/events' ? {events} :
          pathname === '/api/stats' ? {summary:{treasury_inflow_kas:123456.12345678}} :
          pathname.startsWith('/api/balance/') ? {balance:123456789100001} : {};
        return route.fulfill({ json });
      }
      if (pathname.startsWith('/dag')) return route.fulfill({body:'<!DOCTYPE html>'});
      const file = resolve(dist, '.' + (request.isNavigationRequest() ? '/index.html' : pathname));
      if (!file.startsWith(dist + sep)) return route.abort();
      return route.fulfill({path:file}).catch(() => route.fulfill({status:404}));
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.setDefaultTimeout(7500);
    for (const [path, anchor, selector] of [
      ['treasury', '#payments', '#payments li a'],
      ['pricing', '.pricing-board', '.pricing-tier-card'],
    ]) {
      await page.goto(origin + '/' + path);
      await page.locator(path === 'pricing' ? '[data-price-state="eur"]' : selector).first().waitFor();
      await page.evaluate(() => document.fonts.ready);
      assert.equal(await page.locator(selector).count(), path === 'pricing' ? 4 : 3);
      for (const width of widths) {
        await page.setViewportSize({width,height:width===568 ? 320 : 900});
        await page.locator(anchor).evaluate(el=>el.scrollIntoView({block:'start',behavior:'instant'}));
        await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r()))));
        if (reports && [320,390,768,1440].includes(width)) {
          await page.screenshot({path:resolve(reports, engine+'-'+path+'-'+width+'.png')});
        }
        const issues = await page.evaluate(selector => {
          const problems = [];
          if (document.documentElement.scrollWidth > innerWidth) problems.push('page overflow');
          const boxes = Array.from(document.querySelectorAll(selector));
          const overlaps = (a,b) => Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>1 &&
            Math.min(a.right,b.right)-Math.max(a.left,b.left)>1;
          for (const [i,box] of boxes.entries()) {
            const row = box.getBoundingClientRect();
            if (row.height < 44 || row.left < -1 || row.right > innerWidth+1) problems.push('row bounds '+i);
            if (boxes.slice(i+1).some(next=>overlaps(row,next.getBoundingClientRect()))) problems.push('rows overlap '+i);
            const fields = Array.from(box.children,el=>el.getBoundingClientRect());
            if (fields.some((a,n)=>fields.slice(n+1).some(b=>overlaps(a,b)))) problems.push('fields overlap '+i);
            if ([box, ...box.querySelectorAll('button,span,p,strong,code,time,[data-price-state]')].some(el=>
              el.clientWidth && !el.classList.contains('sr-only') && el.scrollWidth > el.clientWidth + 1)) problems.push('clipped field '+i);
          }
          return problems;
        }, selector);
        assert.deepEqual(issues, [], engine+' '+path+' '+width+' '+issues.join(', '));
        if (path === 'pricing') {
          const errors = await page.evaluate(() => {
            const failures = [];
            const top = node => node.getBoundingClientRect().top;
            const rows = new Map();
            for (const card of document.querySelectorAll('.pricing-tier-card')) {
              const icons = card.querySelectorAll('h3 svg');
              if (icons.length !== 1 || icons[0].getBoundingClientRect().width < 22) failures.push('tier glyph');
              if (card.querySelector('.cxu-tier-pill')) failures.push('duplicate plan label');
              const values = [...card.querySelectorAll('h3,.pricing-feature p,button')].map(top);
              const line = Math.round(top(card));
              if (rows.has(line)) {
                if (values.some((y, i) => Math.abs(y - rows.get(line)[i]) > 1)) failures.push('uneven pricing row');
              } else rows.set(line, values);
            }
            const fields = [...document.querySelectorAll('.cxu-finder-field input')];
            if (fields.length !== 2) failures.push('calculator inputs');
            else if (fields[0].offsetLeft !== fields[1].offsetLeft && Math.abs(top(fields[0])-top(fields[1])) > 1) failures.push('uneven inputs');
            return failures;
          });
          assert.deepEqual(errors, [], engine + ' ' + width + ' ' + errors.join(', '));
        }
      }
      if (path === 'treasury') {
        for (const [i, row] of events.entries()) {
          const link = page.locator(selector).nth(i);
          assert.equal(await link.locator('code').textContent(), row.covenant_id);
          assert.ok((await link.getAttribute('href')).includes(row.covenant_id));
          assert.ok((await link.textContent()).includes(row.amount_kaspa.toLocaleString('en-US',{maximumFractionDigits:8})+' KAS'));
          assert.equal(await link.locator('time').getAttribute('datetime'), new Date(row.timestamp*1000).toISOString());
        }
      } else {
        assert.equal(await page.locator('.pricing-tier-card button:enabled').count(), 4);
      }
    }
    assert.deepEqual(errors, []);
    console.log(engine, 'pricing and placement history passed at', widths.length, 'widths');
  } finally { await browser.close(); }
}
