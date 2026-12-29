// Isolated responsive regression. Only local assets and synthetic pricing responses are served.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { chromium, firefox, webkit } from 'playwright';

const dist = resolve(process.env.FRONTEND_DIST || 'dist');
const reports = process.env.COVEX_REPORTS;
if (reports) await mkdir(reports, { recursive: true });
const tiers = ['EXPLORER', 'BUILDER', 'PRO', 'MAX'].map((name, i) => ({
  name, currency: 'EUR', price_eur: 98.73 * i,
  price_kas: 1234.125 * i, price_sompi: 123412500000 * i,
}));
const events = tiers.slice(1).map(({ name }, i) => ({
  id: i + 1, detail: name, event_type: 'tier_upgraded', network: 'mainnet',
  timestamp: 1760000000 - i * 86400, covenant_id: String(i + 1).repeat(64),
  amount_kaspa: [1000.00000001, 0.00000001, 87654.12345678][i],
}));
const origin = 'http://localhost';
const widths = [320, 360, 375, 390, 393, 412, 430, 568, 639, 640, 641, 768, 820, 1024, 1280, 1440, 1920, 2560];

async function checkPlanReturn(page, engine) {
  const nav = page.locator('[data-testid="pricing-plan-switch"]');
  const buttons = nav.getByRole('button');
  const cards = page.locator('.pricing-tier-card');
  const errors = [];
  const settle = () => page.evaluate(() => new Promise(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))));
  const inset = await page.evaluate(() => {
    const header = document.querySelector('nav.site-header');
    const notice = document.querySelector('[data-welcome-notice]');
    return [header.getBoundingClientRect().bottom, parseFloat(getComputedStyle(notice).marginTop)];
  });
  if (inset[0] !== inset[1]) errors.push('notice margin vs header '+inset.join('/'));
  for (const [index,key] of [[3,'Enter'],[1,'Space']]) {
    await buttons.nth(index).focus();
    await page.keyboard.press(key);
    await settle();
    if (!await cards.nth(index).evaluate(el=>document.activeElement===el)) errors.push(key+' missed card');
    await page.keyboard.press('Tab');
    if (!await cards.nth(index).locator('.plan-action').evaluate(el=>document.activeElement===el)) errors.push(key+' missed action');
  }
  // Only local fixtures can enter this flow. Stop at Cancel, before any
  // wallet choice, address entry or payment intent.
  assert.equal(new URL(page.url()).origin, origin);
  await cards.nth(1).locator('.plan-action').click();
  await page.getByRole('button',{name:'Continue to Covex',exact:true}).click();
  await page.locator('.tps-back').click();
  await cards.nth(3).waitFor();
  await settle();
  for (const index of [0,2,3]) {
    await cards.nth(index).evaluate(el => {
      const chooser=document.querySelector('[data-testid="pricing-plan-switch"]');
      const start=parseFloat(getComputedStyle(chooser).top)+chooser.offsetHeight+12;
      window.scrollBy({top:el.getBoundingClientRect().top-start,behavior:'instant'});
    });
    await settle();
    if (await buttons.nth(index).getAttribute('aria-current') !== 'true') errors.push('scroll after cancel '+index);
  }
  assert.deepEqual(errors, [],engine+' '+errors.join(', '));
}

async function checkPlanJump(page, engine, width) {
  const chooser = page.locator('[data-testid="pricing-plan-switch"]');
  assert.equal(await chooser.isVisible(), width < 640, 'plan switcher breakpoint '+width);
  if (width >= 640) return;
  for (const index of [1, 3, 2, 0]) {
    const option = chooser.getByRole('button').nth(index);
    await option.click();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const hit = await chooser.evaluate((nav, i) => {
      const rect = nav.getBoundingClientRect();
      const header = document.querySelector('nav.site-header').getBoundingClientRect();
      const card = document.querySelectorAll('.pricing-tier-card')[i].getBoundingClientRect();
      const buttons = [...nav.querySelectorAll('button')];
      return {
        headerBottom: header.bottom, switchTop: rect.top, switchBottom: rect.bottom, cardTop: card.top,
        current: buttons.findIndex(b => b.getAttribute('aria-current') === 'true'),
        visible: buttons.every(b => {
          const r = b.getBoundingClientRect();
          return r.width >= 44 && r.height >= 44 && [r.top+2, r.top+r.height/2, r.bottom-2].every(y =>
            b.contains(document.elementFromPoint(r.left+r.width/2, y)));
        }),
      };
    }, index);
    if (reports && index === 1 && [320,390,568,639].includes(width)) {
      await page.screenshot({path:resolve(reports, engine+'-plan-jump-'+width+'.png')});
    }
    // The pinned row meets the header. A gap exposes a sliver of the
    // previous card's payment button behind this row during a jump.
    assert(hit.switchTop >= hit.headerBottom && hit.switchTop < hit.headerBottom + 1 && hit.visible &&
      hit.cardTop >= hit.switchBottom + 6 && hit.cardTop < hit.switchBottom + 25 && hit.current === index,
      engine+' plan '+index+' at '+width+' '+JSON.stringify(hit));
  }
}
for (const engine of (process.env.ENGINES || 'chromium firefox webkit').split(' ')) {
  const browser = await {chromium, firefox, webkit}[engine].launch({
    executablePath: engine === 'webkit' ? process.env.WEBKIT_EXECUTABLE_PATH : undefined,
  });
  try {
    let status = "free";
    // The preflight requests the same offer again. A new timestamp per
    // request would turn this cancellation case into a quote change.
    const issued = Math.floor(Date.now()/1000);
    const context = await browser.newContext({ reducedMotion: 'reduce', serviceWorkers: 'block', locale: 'en-US' });
    await context.routeWebSocket('**/*', ws => ws.close());
    await context.route('**/*', async route => {
      const request = route.request();
      const {pathname, origin: host} = new URL(request.url());
      if (host !== origin || request.method() !== 'GET') return route.abort();
      if (pathname.startsWith('/api/')) {
        const json = pathname === '/api/tiers' ? {
          tiers, currency: 'EUR', on_sale: true, quote_valid_until: issued + 300,
          rate: {status: 'fresh', eur_per_kas: 0.08, stale: false, fetched_at: issued},
        } :
          pathname === '/api/paid-status' ? {status, network:'mainnet', validity_secs:2592000} :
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
          if (selector === '.pricing-tier-card') {
            const inputs = Array.from(document.querySelectorAll('.cxu-finder-field input'), el => el.getBoundingClientRect());
            if (inputs.length !== 2) problems.push('storage fields missing');
            else {
              const [first, second] = inputs;
              if (first.right <= second.left && Math.abs(first.top - second.top) > 1)
                problems.push('storage inputs misaligned');
              if (overlaps(first, second) || inputs.some(rect => rect.height < 44 || rect.left < 0 || rect.right > innerWidth))
                problems.push('storage field bounds');
            }
            const byTop = new Map();
            for (const card of boxes) {
              const top = Math.round(card.getBoundingClientRect().top);
              const button = card.querySelector('button').getBoundingClientRect();
              if (byTop.has(top) && Math.abs(byTop.get(top) - button.top) > 1) problems.push('plan buttons misaligned');
              byTop.set(top, button.top);
            }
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
          await checkPlanJump(page, engine, width);
          if (width === 390) await checkPlanReturn(page, engine);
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
    // A one-digit price used to keep the struck-through amount on the first
    // line, leaving the adjacent two-digit plans on a different baseline.
    for (const [index, tier] of tiers.slice(1).entries()) {
      tier.price_eur = [4,10,20][index];
      tier.list_eur = [6,14,30][index];
      tier.price_kas = [100.00000001,250,500][index];
      tier.price_sompi = [10000000001,25000000000,50000000000][index];
      tier.price_kas_exact = String(tier.price_kas);
      tier.price_sompi_exact = String(tier.price_sompi);
    }
    await page.reload();
    await page.locator('[data-price-state="eur"] s').first().waitFor();
    await page.evaluate(() => document.fonts.ready);
    for (const width of [1440,1056,1280,768,390,320]) {
      await page.setViewportSize({width,height:900});
      const rows = await page.locator('[data-price-state="eur"]').evaluateAll(els => els.map(el => {
        const bounds = node => node.getBoundingClientRect();
        const list = bounds(el.querySelector('s'));
        const amount = bounds(el.querySelector('[data-plan-amount]'));
        const period = el.lastElementChild;
        return { list: list.top, period: bounds(period).top, cadence: period.textContent, bottom: amount.bottom, clipped: el.scrollWidth > el.clientWidth + 1 };
      }));
      assert.equal(rows.length, 3);
      for (const row of rows) {
        assert.ok(row.list >= row.bottom - 1, engine+' list price crowding at '+width);
        assert.equal(row.clipped, false);
        assert.equal(row.cadence, 'one payment, 30 days');
      }
      if (width >= 1056) {
        const positions = rows.map(row=>row.list);
        assert.ok(Math.max(...positions)-Math.min(...positions) <= 1, engine+' list price alignment at '+width);
        const periods = rows.map(row=>row.period);
        assert.ok(Math.max(...periods)-Math.min(...periods) <= 1, engine+' duration alignment at '+width+' '+periods.join(','));
      }
    }
    // A retired response shape is not proof of a free, eligible account.
    status = 'unpaid';
    await page.reload();
    await page.locator('.pricing-tier-card button:disabled').first().waitFor();
    await page.locator('[data-price-state="eur"]').first().waitFor();
    await page.getByText('Duration unavailable', {exact:true}).first().waitFor();
    assert.equal(await page.locator('.pricing-tier-card button:enabled').count(), 1);
    assert.deepEqual(errors, []);
    console.log(engine, 'pricing and placement history passed at', widths.length, 'widths');
  } finally { await browser.close(); }
}
