import { test, site, expect } from './isolated.js';
import { p2shAddressOf, scriptHashOf } from '../src/lib/claim/claimModel.js';

const tx = '7'.repeat(64);

async function eventFixture(page, config = {}) {
  await page.route(/\/api\/(?:covenants|terminal-config)\/7{64}(?:\?.*)?$/, route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== site || req.method() !== 'GET') return route.fallback();
    return route.fulfill({ json: url.pathname.includes('/terminal-config/')
      ? {success:true, config, revision:0}
      : {covenant:{tx_id:tx, name:'Field trip', covenant_type:'P2SH', creator_addr:'fixture',
          current_balance_kas:1.12345678, funding_state:'funded', balance_checked_at:1900000000, timestamp:1900000000}} });
  });
  await page.setViewportSize({width:320,height:844});
  await page.goto(site + '/covenant/' + tx);
  return page.locator('#covex-explore-return');
}

async function inspectTerminal(page,keyboard=false){
  const sheet=page.getByRole('dialog',{name:'Details',exact:true});
  await expect(sheet).toContainText('Covenant record');
  await expect(sheet).toContainText(tx);
  const action=sheet.getByRole('button',{name:'Spending rules and activity'});
  await expect(action).toHaveAttribute('aria-controls',/^(covenant-terminal|site-terminal-sheet)$/);
  if(keyboard)await action.press('Enter');
  else await action.click();
  await expect(page.locator('#covex-details-sheet')).not.toHaveAttribute('role','dialog');
}

test('Event navigation keeps both labels whole and the motion control reachable', async ({page}) => {
  const bar = await eventFixture(page);

  await expect(bar.getByRole('button',{name:'Details',exact:true})).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  for (const width of [320,360,375,390,639,640,768]) {
    await page.setViewportSize({width,height:844});
    const boxes = await bar.evaluate(el => [...el.querySelectorAll('a,button')].filter(e => e.clientWidth).map(e => {
      const rect = e.getBoundingClientRect();
      const range = document.createRange();
      const walker = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
      let lines = 0;
      while (walker.nextNode()) {
        if (!walker.currentNode.textContent.trim()) continue;
        range.selectNodeContents(walker.currentNode);
        lines = Math.max(lines, range.getClientRects().length);
      }
      return {x:rect.left, end:rect.right, h:rect.height, w:rect.width, lines};
    }));
    expect(boxes.length).toBeGreaterThanOrEqual(3);
    boxes.forEach(({x,end,w,h,lines}, i) => {
      expect(lines, 'wrapped control at ' + width).toBeLessThanOrEqual(1);
      expect(Math.min(w,h)).toBeGreaterThanOrEqual(44);
      expect(end).toBeLessThanOrEqual(width);
      expect(x).toBeGreaterThanOrEqual(i ? boxes[i-1].end : 0);
    });
  }

  await page.setViewportSize({width:320,height:844});
  const open = bar.getByRole('button',{name:'Details',exact:true});
  const region = page.getByRole('region',{name:'Details'});
  await open.click();
  await inspectTerminal(page);
  await expect(region).toBeFocused();
  await expect(region).toBeInViewport();
  await expect(open).toHaveAttribute('aria-controls','covex-details-sheet');
  await expect(open).toHaveAttribute('aria-expanded','false');
  await expect(bar.getByRole('link',{name:'Back to Explore'})).toHaveAttribute('href','/');
  await page.getByRole('button',{name:'Open details terminal'}).click();
  await expect(region).toBeFocused();
  await expect(region).toBeInViewport();
});

test('A creator page opens and closes a Details sheet from the same bar', async ({page}) => {
  const bar = await eventFixture(page, {
    surface:'puck',
    puck_data:{root:{props:{}},content:[{type:'Text',props:{id:'field-trip',text:'Field trip'}}]},
  });
  const open = bar.getByRole('button',{name:'Details',exact:true});
  await open.click();
  await inspectTerminal(page);
  const dialog = page.getByRole('dialog',{name:'Details'});
  await expect(dialog).toBeVisible();
  const title = dialog.locator('h2').first();
  await expect(title).toBeInViewport();
  expect(await title.evaluate(el => {
    const rect = el.getBoundingClientRect();
    const seen = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    return el.contains(seen);
  })).toBe(true);
  await expect(dialog).toBeFocused();
  const close = bar.getByRole('button',{name:'Close details'});
  await expect(close).toHaveAttribute('aria-controls','site-terminal-sheet');
  await close.click();
  await expect(dialog).not.toBeVisible();
  await expect(page.getByRole('region',{name:'Terms notice'})).toBeVisible();
  await open.click();
  await inspectTerminal(page);
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).not.toBeVisible();
});

test('Docs jump puts an opaque header above the text and keeps mobile navigation usable', async ({page}) => {
  await page.setViewportSize({width:320,height:568});
  await page.goto(site + '/whitepaper#product');
  const nav = page.locator('nav.site-header');
  await expect(page.locator('#product')).toBeFocused();
  await expect.poll(() => nav.evaluate(el=>getComputedStyle(el,'::before').backgroundColor)).toBe('rgb(0, 0, 0)');
  await nav.getByRole('button',{name:'Open menu'}).click();
  await nav.getByRole('button',{name:'Docs',exact:true}).click();
  const links = nav.locator('.cx-drawer-learn a');
  await expect(links.last()).toBeVisible();
  expect(await links.evaluateAll(els=>Math.min(...els.map(e=>e.getBoundingClientRect().height)))).toBeGreaterThanOrEqual(44);
  await links.last().focus();
  await expect(links.last()).toBeInViewport();
  await page.keyboard.press('Escape');
  await expect(page.locator('#mobile-nav-drawer')).toHaveCount(0);
  await expect(nav.getByRole('button',{name:'Open menu'})).toBeFocused();
  await page.evaluate(()=>window.scrollTo(0,0));
  await expect.poll(() => nav.evaluate(el=>getComputedStyle(el,'::before').backgroundImage)).toContain('gradient');
});

for (const motion of ['reduce','no-preference']) test('A late scroll cannot leave Details invisible with motion '+motion, async ({page}) => {
  if (motion === 'no-preference') await page.emulateMedia({reducedMotion:motion});
  const bar = await eventFixture(page);
  const open = bar.getByRole('button',{name:'Details',exact:true});
  const region = page.getByRole('region',{name:'Details'});
  await expect(open).toBeVisible();
  await page.evaluate(() => {
    // Reproduce a pending scroll from revealing the activating control.
    document.addEventListener('focusin', e => {
      if (e.target.id !== 'covenant-terminal') return;
      requestAnimationFrame(() => requestAnimationFrame(() => {
        window.scrollTo({top:0, behavior:'instant'});
        document.body.dataset.revealed = 'yes';
      }));
    });
  });
  expect(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(motion === 'reduce');
  await open.press('Enter');
  await inspectTerminal(page,true);
  await expect(page.locator('body')).toHaveAttribute('data-revealed','yes');
  await expect(region).toBeFocused();
  await expect(region).toBeInViewport();
  // Firefox caps one wheel gesture to less than a viewport. Scroll a fixed
  // distance in half-screen steps and require actual progress on each one.
  const {start, step} = await page.evaluate(() => ({start:scrollY, step:Math.floor(innerHeight / 2)}));
  expect(start).toBeGreaterThan(0);
  await page.mouse.move(160, 400);
  for (let distance = 0; distance < start; distance += step) {
    const before = await page.evaluate(() => window.scrollY);
    await page.mouse.wheel(0, -step);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeLessThan(before);
  }
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  await expect(region).not.toBeInViewport();
  await expect(region).toBeFocused();
});

for (const motion of ['reduce','no-preference']) test('Wheel input cancels a pending Details jump with motion '+motion, async ({page}) => {
  await page.emulateMedia({reducedMotion:motion});
  await page.clock.install({time:new Date('2026-12-27T06:00:00Z')});
  const bar = await eventFixture(page);
  const open = bar.getByRole('button',{name:'Details',exact:true});
  const region = page.getByRole('region',{name:'Details'});
  await expect(open).toBeVisible();
  // Hold the frame and timeout callbacks until the user's wheel input lands.
  await page.clock.pauseAt(new Date('2026-12-27T06:01:00Z'));
  await open.press('Enter');
  await inspectTerminal(page,true);
  await expect(region).toBeFocused();
  await page.evaluate(() => {
    window.scrollTo({top:200, behavior:'instant'});
    window.addEventListener('wheel', e => {
      if (e.isTrusted && e.deltaY < 0) document.body.dataset.wheel = 'yes';
    }, {once:true, passive:true});
  });
  await page.mouse.move(160, 400);
  await page.mouse.wheel(0, -400);
  await expect(page.locator('body')).toHaveAttribute('data-wheel','yes');
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  await page.clock.runFor(1000);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await expect(region).not.toBeInViewport();
  await expect(region).toBeFocused();
});

test('Claim Details distinguishes loading, failed reads, a missing claim and an older claim', async ({page}) => {
  await page.setViewportSize({width:390,height:844});
  const key = scriptHashOf('51');
  const address = p2shAddressOf(key);
  let mode = 'blocked';
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  await page.route(site+'/api/claims/'+key, async route => {
    if(route.request().method()!=='GET')return route.fallback();
    if(mode==='blocked')await wait;
    if(mode==='proxy')return route.fulfill({ status:404, contentType:'text/html', body:'<p>Path not found</p>' });
    if(mode==='missing')return route.fulfill({ status:404, json:{ok:false, code:'not_claimed', error:'nobody has claimed this covenant on Covex'} });
    if(mode==='partial')return route.fulfill({json:{ok:true,key,claim:{script_hash:key,address,proof:'key'}}});
    if(mode==='legacy')return route.fulfill({json:{
      ok:true, key, covenant_id:null, latest_script_hash:key, latest_script_hex:'51',
      claim:{script_hash:key, address, redeem_hex:'51', proof:'key', named_keys:[]},
      latest_address:address, node_error:null, coins:[], balance_sompi:0, live_status:'address',
    }});
    return route.fulfill({ status:503, json:{error:'Unavailable'} });
  });
  const url=site+'/studio/s/'+key+'?details';
  await page.goto(url);
  const dialog=page.getByRole('dialog',{name:'Details'});
  const retry=dialog.getByRole('button',{name:'Try again'});
  try {
    await expect(dialog).toContainText('Reading the claim');
    await expect(dialog).not.toContainText('no covenant on chain');
  } finally { release(); }
  await expect(retry).toBeVisible({timeout:10000});
  await expect(dialog).toContainText('could not be loaded');
  await expect(dialog).not.toContainText('Not claimed');
  mode='proxy';
  await Promise.all([page.waitForResponse(r=>r.url().endsWith('/claims/'+key)&&r.status()===404), retry.click()]);
  await expect(dialog).toContainText('could not be loaded');
  await expect(retry).toBeVisible();
  mode='partial';
  await retry.click();
  await expect(dialog).toContainText('could not match');
  await expect(retry).toBeVisible();
  mode='legacy';
  await retry.click();
  await expect(dialog).toContainText('Signed by a key the script names');
  await expect(dialog).not.toContainText('could not be loaded');
  await expect(retry).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  mode='missing';
  await page.goto(url);
  await expect(dialog).toContainText('Not claimed');
  await expect(dialog.getByRole('link',{name:'Claim a covenant'})).toHaveAttribute('href','/claim');
  await expect(dialog).not.toContainText('no covenant on chain');
  await expect(retry).toHaveCount(0);
});

test('P5 · decorative graph does not intercept keyboard travel between Skip and Home', async ({page})=>{
  await page.setViewportSize({width:320,height:780});
  await page.route(site+'/dag/**', route=>{
    if(route.request().method()!=='GET')return route.fallback();
    return route.fulfill({contentType:'text/html',body:'<!doctype html><title>Test graph</title><button>Graph control</button>'});
  });
  for (const route of ['/','/activity']) {
    await page.goto(site+route);
    await page.locator('iframe.dag-frame').first().waitFor({state:'attached'});
    const skip=page.getByRole('link',{name:'Skip to content'});
    const home=page.locator('nav.site-header .site-logo');
    await skip.focus();
    await expect(skip).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(home).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(skip).toBeFocused();
  }
});
