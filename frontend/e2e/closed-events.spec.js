import { test, site, expect } from './isolated.js';
import { bytesToHex, encodeState } from '../src/lib/platform/codec.js';

const id = 'ab'.repeat(32);
const tx = 'cd'.repeat(32);
const receipt = {
  covenant_id: id, tx_id: 'cc'.repeat(32), index: 1, value_sompi: 50000000,
  redeem_hex: '6b08' + '00'.repeat(8) + '0864' + '00'.repeat(7) + '20' + '55'.repeat(32) + '6c',
};
const event = {
  kind: 'price_event', covenant_id: id, redeem_hex: '00', genesis_tx_id: tx, receipts: [receipt],
  current_coin: { tx_id: tx, index: 0, unspent: true, value_sompi: '100000003' },
  state: { phase: 4, total_h: 100, total_b: 0, n_h: 1, n_b: 0, claimed: 0, prop_side: -1 },
  ctor_values: { threshold_e8: 5000000, close_daa: 100, refund_daa: 150 },
};
const match = {
  ...event, kind: 'tic_match', receipts: [], current_coin: { ...event.current_coin, value_sompi: '100000000' },
  state: { phase: 0, amount: 100, join_deadline: 900, play_deadline: 6000, x_pk: '55'.repeat(32),
    moves: 0, winner: 0, turn: 1, o_pk: '00'.repeat(32), c0: 0, c1: 0, c2: 0, c3: 0, c4: 0, c5: 0, c6: 0, c7: 0, c8: 0 },
};

async function templates(page, kind, current) {
  await page.route(site + '/api/events/templates', route => {
    if (route.request().method() !== 'GET') return route.fallback();
    const row = current();
    const instances = { waiting: [], active: [], finished: [] };
    if (row) instances[kind === 'tic_match' ? 'waiting' : 'finished'].push(row);
    return route.fulfill({ json: { success: true, virtual_daa_score: 1400,
      templates: [{ kind, listed: false, title: 'Synthetic event', instances }] } });
  });
}

for (const width of [320, 390, 844, 1440]) {
  test('Review a remaining receipt refund without calling it a completed payout at ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 320 ? 680 : width === 390 ? 844 : width === 844 ? 390 : 900 });
    let row = event;
    await templates(page, event.kind, () => row);
    await page.goto(site + '/studio/c/price_event');
    const listing = page.locator('.cs-lob-row');
    await expect(listing).toContainText('Review refunds');
    await listing.click();
    await expect(page.locator('.cs-hero-facts')).toContainText('1.00000003 KAS');
    await expect(page.locator('[data-settlement="refund"]')).toContainText('1 outstanding receipt');
    const refund = page.getByRole('button', { name: /Review refund: / });
    await expect(refund).toContainText('Net payout 1.47500003 KAS');
    await expect(refund).toContainText('0.025 KAS network fee');
    await expect(refund).toContainText('0.5 KAS receipt');
    await expect(page.getByRole('button', { name: /^Deposit/ })).toHaveCount(0);
    row = { ...event, current_coin: { ...event.current_coin, value_sompi: null } };
    await page.reload();
    await expect(page.locator('[data-settlement="unavailable"]')).toContainText('Balance unavailable');
    await expect(page.locator('.cs-hero-facts')).not.toContainText('0 KAS');
    await expect(refund).toHaveCount(0);
    row = event;
    await page.getByRole('button', { name: 'Refresh balance' }).click();
    await expect(refund).toBeVisible();
    await refund.focus();
    await expect(refund).toBeFocused();
    expect(await refund.evaluate(button => button.scrollWidth <= button.clientWidth + 1)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}

test('A closed match distinguishes the exact return, unknown balance and spent output', async ({ page }) => {
  let row = match;
  await templates(page, match.kind, () => row);
  await page.goto(site + '/studio/c/tic_match/' + id);
  const control = page.getByRole('button', { name: /Return the amount to the creator/ });
  await expect(control).toBeVisible();
  await expect(page.locator('[data-settlement="return"]')).toContainText('0.975 KAS');
  await expect(page.getByRole('button', { name: /Join this game|Join for/ })).toHaveCount(0);
  row = { ...match, current_coin: { ...match.current_coin, unspent: null } };
  await page.reload();
  await expect(page.locator('[data-settlement="unavailable"]')).toBeVisible();
  await expect(control).toHaveCount(0);
  row = { ...match, current_coin: { ...match.current_coin, unspent: false } };
  await page.reload();
  await expect(page.locator('[data-settlement="spent"]')).toContainText('Output spent');
  await expect(control).toHaveCount(0);
  await expect(page.locator('.cs-hero-facts')).not.toContainText('1 KAS');
  await expect(page.getByRole('tab', { name: 'Transactions' })).toBeVisible();
});

test('Neither a locally recorded send nor an incomplete removal list proves settlement', async ({ page }) => {
  const local = { [id]: { txId: tx, action: 'cancel', kind: match.kind, ends: true, paidSompi: 97500000 } };
  await page.addInitScript(record => localStorage.setItem('covex.coinActions.v1', JSON.stringify(record)), local);
  await templates(page, match.kind, () => null);
  let complete = false;
  await page.route(site + '/api/explore/removed-pages', route => route.fulfill({ json: {
    success: true, complete, failed_reads: complete ? 0 : 1, kept_from_last_complete: complete ? 0 : 1,
    removed: [{ id, ids: [id, tx], source: 'event_template' }],
  } }));
  await page.goto(site + '/studio/c/tic_match/' + id);
  await expect(page.locator('[data-gone="unknown"]')).toContainText('Balance unavailable');
  await expect(page.locator('.cs-gone')).not.toContainText(/went back|is spent/);
  complete = true;
  await page.reload();
  await expect(page.locator('[data-gone="spent"]')).toContainText('Last indexed output spent');
  await expect(page.locator('.cs-gone')).not.toContainText('went back');
  await expect(page.getByRole('button', { name: /Return the amount|Send payout/ })).toHaveCount(0);
});

function bundle() {
  const fields = ['receipt_template', 'phase', 'total_h', 'total_b', 'n_h', 'n_b', 'claimed', 'prop_side', 'prop_ts']
    .map((name, i) => ({ name, type: i ? { kind: 'int' } : { kind: 'bytes', len: 32 } }));
  const state_hex = bytesToHex(encodeState(fields, { ...event.state, receipt_template: '00'.repeat(32) }));
  const projects = ['Remaining refund', 'Fully spent', 'Unknown balance'].map((name, i) => {
    const key = String(i + 1).repeat(64);
    return { id: key, created_at: 1700000000 + i, owner_address: 'synthetic-' + i,
      record: { name, kind: { action: 'Join' }, roots: [{ contract: 'PriceEvent', covenant_id: key }] },
      compiled: { PriceEvent: { source_sha256: '95417563d93413f88903bd0720282be4161e4d3735e89847513d301fde346225',
        state_len: 105, state_fields: fields } } };
  });
  const instances = Object.fromEntries(projects.map(({ id: key }, i) => [key, {
    ok: true, project: key, instances: [{ project_id: key, contract: 'PriceEvent', covenant_id: key, state_hex,
      txid: key, index: 0, value: i === 2 ? null : '100000003', unspent: i !== 1 }],
    children: { complete: true, checked_at: Math.floor(Date.now() / 1000), coins: [], count: 0, sompi: '0' },
  }]));
  return { ok: true, projects, instances, removed: { success: true, complete: true,
    removed: [{ source: 'studio', id: projects[1].id, ids: [projects[1].id] }] } };
}

test('Explore keeps unknown holdings discoverable and a refund distinct from spent history', async ({ page }) => {
  await page.route(site + '/api/paid-status?*', route => route.fulfill({ json: { status: 'free', highest_tier: null } }));
  await page.route(site + '/api/explore/events*', route => route.fulfill({ json: { events: [] } }));
  await page.route(site + '/api/explore/bundle*', route => route.fulfill({ json: bundle() }));
  await page.route(site + '/api/covenants?*', route => route.fulfill({ json: { network: 'mainnet', covenants: [], offset: 0, total: 0 } }));
  await page.goto(site + '/explore');
  const cards = page.locator('.ev-dir-card');
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText('Unknown balance');
  await expect(cards).toContainText('Balance unavailable');
  await expect(cards.locator('.cx-pact-main')).toHaveText('Review event');
  await expect(cards).not.toContainText('0 KAS');
  await page.getByRole('group', { name: 'Event status' }).getByRole('button', { name: 'Ended', exact: true }).click();
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText('Remaining refund');
  await expect(cards).toContainText('Refund phase');
  await expect(cards.locator('.cx-pact-main')).toHaveText('Review event');
  await expect(cards).toContainText('Check your receipt');
  await cards.getByText('Balance details').click();
  await expect(cards).toContainText('100000003 sompi');
  await expect(page.getByText('Fully spent')).toHaveCount(0);
});

test('A stale, degraded or disconnected reading withdraws review and recovers in place', async ({page}) => {
  await page.clock.install({time:new Date('2026-12-27T06:00:00Z')});
  let daa = 1400;
  let degraded = false;
  await page.route(site + '/api/events/templates', route => degraded
    ? route.fulfill({status:503,json:{error:'No reading'}})
    : route.fulfill({json:{success:true,virtual_daa_score:daa,templates:[{
      kind:event.kind,listed:false,instances:{finished:[event],waiting:[],active:[]},
    }]}}));
  await page.goto(site + '/studio/c/price_event/' + id);
  const review = page.getByRole('button',{name:/Review refund: /});
  const refresh = page.getByRole('button',{name:'Refresh balance'});
  await expect(review).toBeVisible();
  await page.clock.fastForward(125000);
  await expect(refresh).toBeVisible();
  await expect(review).toHaveCount(0);
  daa += 100;
  await refresh.click();
  await expect(review).toBeVisible();
  degraded = true;
  await page.clock.fastForward(31000);
  await expect(refresh).toBeVisible();
  await expect(review).toHaveCount(0);
  degraded = false;
  await refresh.click();
  await expect(review).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  await expect(review).toHaveCount(0);
  await expect(refresh).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(review).toBeVisible();
});

test('A removal retained through an outage never grants access or certifies a payment', async ({page}) => {
  await page.setViewportSize({width:320,height:680});
  let online = true;
  let reads = 0;
  await templates(page, match.kind, () => match);
  await page.route(site + '/api/explore/removed-pages', route => {
    reads++;
    return online ? route.fulfill({json:{
      success:true,complete:true,failed_reads:0,kept_from_last_complete:0,
      removed:[{id,ids:[id,tx],source:'event_template'}],
    }}) : route.fulfill({status:503,json:{error:'No reading'}});
  });
  await page.goto(site + '/studio/c/tic_match/' + id);
  await expect(page.locator('[data-gone="spent"]')).toBeVisible();
  expect(reads).toBe(1);
  online = false;
  await page.reload();
  await expect(page.locator('[data-gone="unknown"]')).toBeVisible();
  await expect(page.locator('.cs-site .cs-hero, .cg-board')).toHaveCount(0);
  await expect(page.getByRole('link',{name:'Offline recovery tool'})).toHaveAttribute('href','/tool');
  await expect(page.getByRole('button',{name:/Return the amount|Send payout/})).toHaveCount(0);
  online = true;
  await page.getByRole('button',{name:'Refresh balance'}).click();
  await expect(page.locator('[data-gone="spent"]')).toBeVisible();
  await expect(page.locator('.cs-gone')).not.toContainText('went back');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.goto(site + '/studio/c/' + id);
  await expect(page.getByRole('heading',{name:'Page not found'})).toBeVisible();
  await expect(page.locator('.cs-gone')).toHaveCount(0);
});

test('A partial refund, a malformed receipt and a remaining reserve have different reviews', async ({page}) => {
  let row = {...event, state:{...event.state,n_h:3,claimed:1,total_h:300},
    current_coin:{...event.current_coin,value_sompi:'200000003'}};
  await templates(page, event.kind, () => row);
  await page.goto(site + '/studio/c/price_event/' + id);
  const review = page.getByRole('button',{name:/Review refund: /});
  await expect(page.locator('[data-settlement="refund"]')).toContainText('2 outstanding receipts');
  await expect(review).toHaveCount(1);
  await expect(review).toContainText('Net payout 1.475 KAS');
  await expect(page.locator('.cs-hero-facts')).toContainText('2.00000003 KAS');
  row = {...row,receipts:[{...receipt,tx_id:'invalid'}]};
  await page.reload();
  await expect(page.locator('.cg-play-actions')).toContainText('Cannot verify receipt');
  await expect(review).toHaveCount(0);
  row = {...row,state:{...row.state,claimed:3},current_coin:{...row.current_coin,value_sompi:'20000003'}};
  await page.reload();
  await expect(page.locator('.cs-actions-panel')).toContainText('No outstanding receipts');
  await expect(page.locator('.cs-hero-facts')).toContainText('0.20000003 KAS');
  await expect(review).toHaveCount(0);
  await expect(page.locator('[data-settlement="spent"]')).toHaveCount(0);
});

test('A match return waits for an observed score while the display clock advances', async ({page}) => {
  await page.clock.install({time:new Date('2026-12-27T06:00:00Z')});
  let row = {...match,state:{...match.state,join_deadline:1401}};
  await templates(page, match.kind, () => row);
  await page.goto(site + '/studio/c/tic_match/' + id);
  const control = page.getByRole('button',{name:'Return the amount to the creator'});
  await expect(page.locator('.cg-board')).toBeVisible();
  await page.clock.fastForward(10000);
  await expect(control).toHaveCount(0);
  row = {...match,state:{...match.state,join_deadline:1400}};
  await page.clock.fastForward(31000);
  await expect(control).toBeVisible();
  await expect(page.locator('[data-settlement="return"]')).toContainText('0.975 KAS');
});

test('Back and Details scroll clear of the refund and wallet controls on compact screens', async ({page}) => {
  await templates(page, event.kind, () => event);
  await page.goto(site + '/studio/c/price_event/' + id);
  const review = page.getByRole('button',{name:/Review refund: /});
  await expect(review).toBeVisible();
  for (const [width,height] of [[844,390],[320,680],[390,844]]) {
    await page.setViewportSize({width,height});
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await review.evaluate(el => el.scrollIntoView({block:'center',behavior:'instant'}));
    await expect.poll(() => review.evaluate(button => {
      const header = document.querySelector('.site-header').getBoundingClientRect();
      const back = document.querySelector('.cs-backbar').getBoundingClientRect();
      const tabs = document.querySelector('.cs-tabs').getBoundingClientRect();
      const rect = button.getBoundingClientRect();
      return {
        backClear:back.bottom <= header.bottom,
        tabsAligned:Math.abs(tabs.top - header.bottom) < 2,
        unobstructed:rect.top >= tabs.bottom && rect.bottom <= innerHeight &&
          button.contains(document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2)),
      };
    }),{message:width+'×'+height}).toEqual({backClear:true,tabsAligned:true,unobstructed:true});
  }
});

test('A disconnected visitor can inspect a match without querying creator fee listings', async ({page}) => {
  const reads = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/api/events/listings') reads.push(request.method());
  });
  await templates(page, match.kind, () => match);
  await page.goto(site + '/studio/c/tic_match/' + id);
  await expect(page.locator('[data-settlement="return"]')).toBeVisible();
  await page.getByRole('tab',{name:'How it works'}).click();
  await page.getByRole('tab',{name:'Play'}).click();
  await expect(page.locator('[data-settlement="return"]')).toBeVisible();
  expect(reads).toEqual([]);
});

for (const kind of ['connect4', 'checkers']) {
  test('A2b · historical ' + kind + ' keeps its exit and a fresh table keeps its join', async ({page}) => {
    await page.setViewportSize({width:390,height:844});
    const board = {
      kind, covenant_id:id, genesis_tx_id:tx, legacy:true,
      current_coin:{ tx_id:tx, index:0, unspent:true, value_sompi:1_010_000_000 },
      state:{ phase:0, fee_bps:125, stake:1_000_000_000, turn:1, moves:0, plies:0,
        p1_pk:'55'.repeat(32),p2_pk:'00'.repeat(32),board:'00'.repeat(kind === 'checkers' ? 64 : 42) },
    };
    let bucket = 'waiting';
    let degraded = false;
    await page.route(site + '/api/events/templates', route => {
      if (route.request().method() !== 'GET') return route.fallback();
      const instances = { waiting:[], active:[], finished:[], [bucket]:[board] };
      return route.fulfill({ json:{success:true, virtual_daa_score:1400, degraded,
        templates:[{ kind, listed:false, title:'Synthetic game', instances }] } });
    });
    await page.goto(site + '/studio/c/' + kind);
    const link = page.locator('.cs-lob-row');
    await expect(link).toContainText('Creator cancellation only');
    await expect(link).toContainText('View match');
    await expect(page.locator('.cs-hero')).not.toContainText('Start a game');
    await link.click();
    const actions = page.getByRole('region',{name:'Your actions'});
    await expect(actions).toContainText('Pre-v5');
    await expect(actions).not.toContainText('To join');
    await expect(actions.getByRole('button',{name:/join/i})).toHaveCount(0);
    board.state.phase = 2;
    board.state.winner = 1;
    bucket = 'finished';
    await page.reload();
    await expect(actions.getByRole('button',{name:'Send the payout'})).toBeVisible();
    board.legacy = false;
    board.state.phase = 0;
    board.state.winner = 0;
    bucket = 'waiting';
    degraded = true;
    await page.reload();
    await expect(actions).toContainText('Balance unavailable');
    await expect(actions.getByRole('button',{name:/join/i})).toHaveCount(0);
    degraded = false;
    await actions.getByRole('button',{name:'Refresh balance'}).click();
    await expect(actions).toContainText('10.1 KAS');
    await expect(actions).toContainText('The network fee is separate');
    await actions.getByRole('button',{name:'Open wallet to join'}).click();
    // The first step for this clean profile is the legal decision. Stop
    // there, refuse it and confirm the join is still an explicit choice.
    const gate = page.getByRole('dialog',{name:'Before you continue'});
    await expect(gate).toBeVisible();
    await expect(gate).toContainText('You control your keys.');
    await page.keyboard.press('Escape');
    await expect(gate).toHaveCount(0);
    await expect(actions.getByRole('button',{name:'Open wallet to join'})).toBeEnabled();
    await page.getByRole('tab',{name:'How it works'}).click();
    await expect(page.getByRole('region',{name:'Payout'})).toContainText('1.25%');
    await expect(page.locator('.cs-how')).not.toContainText('sent automatically');
    const steps = page.locator('.cs-how-step');
    await expect(steps).toHaveCount(4);
    if (await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)) {
      expect(await steps.evaluateAll(nodes => nodes.map(n => getComputedStyle(n).animationDelay))).toEqual(Array(4).fill('0s'));
      await expect(steps.first()).toBeInViewport({ratio:0.99});
      const gap = await page.evaluate(() => document.getElementById('cs-tabs').getBoundingClientRect().top -
        document.querySelector('.site-header').getBoundingClientRect().bottom);
      expect(Math.abs(gap)).toBeLessThan(12);
      expect(await steps.first().evaluate(n => n.getBoundingClientRect().top >= document.getElementById('cs-tabs').getBoundingClientRect().bottom - 1)).toBe(true);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}

test('Q5 · a short desktop guide leaves the entire hero action clear of the sticky controls', async ({page}) => {
  await page.setViewportSize({width:1440,height:900});
  await templates(page, event.kind, () => event);
  await page.goto(site + '/studio/c/price_event');
  await page.getByRole('tab',{name:'How it works'}).click();
  const first = page.locator('.cs-how-step').first();
  await expect(first).toBeInViewport({ratio:0.99});
  await expect.poll(() => page.evaluate(() => {
    const back = document.querySelector('.cs-backbar').getBoundingClientRect();
    const tabs = document.getElementById('cs-tabs').getBoundingClientRect();
    const action = document.querySelector('.cs-hero-cta button').getBoundingClientRect();
    return {heroClear:action.bottom <= back.bottom, tabsAligned:Math.abs(tabs.top - back.bottom) < 12};
  })).toEqual({heroClear:true,tabsAligned:true});
});

test('Q5 · a narrow match guide uses a solid reading surface and legible step numbers', async ({page}) => {
  await page.setViewportSize({width:390,height:844});
  await templates(page, match.kind, () => match);
  await page.goto(site + '/studio/c/tic_match?tab=how');
  const guide = page.locator('.cs-how');
  await expect(guide).toBeVisible();
  const contrast = await guide.evaluate(el => {
    const luminance = color => {
      const rgb = color.match(/^rgb\((\d+), (\d+), (\d+)\)$/);
      if (!rgb) return null;
      const [r,g,b] = rgb.slice(1).map(n => Number(n)/255).map(t => t <= 0.04045 ? t/12.92 : ((t+0.055)/1.055)**2.4);
      return 0.2126*r + 0.7152*g + 0.0722*b;
    };
    const bg = luminance(getComputedStyle(el).backgroundColor);
    const colors = [...el.querySelectorAll('.cs-how-n, h3, [data-mint-word], p')].map(n => luminance(getComputedStyle(n).color));
    return bg === null || colors.includes(null) ? 0 : Math.min(...colors.map(fg => (Math.max(fg,bg)+0.05)/(Math.min(fg,bg)+0.05)));
  });
  expect(contrast).toBeGreaterThanOrEqual(4.5);
  await expect(guide.locator('.cs-payout')).toContainText('network fee');
});
