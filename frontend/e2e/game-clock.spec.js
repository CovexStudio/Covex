import { test, site, expect } from './isolated.js';

const hash = '1'.repeat(64), game = '3'.repeat(64), id = 'e'.repeat(64), tip = 602700000;
const fields = {
  board:'0402030506000004010101010001010100000000000200000000000001000000000300000900000009000a000000000000090909000909090c000b0d0e0b0a0c',
  turn:0, castle_rights:'01010101', en_passant_idx:-1, ply:6, status:0,
  white_player:'a'.repeat(64), black_player:'b'.repeat(64), white_left:630, black_left:55800,
  last_move_daa:tip-80, fee_bps:200,
};
const row = {
  cursor:17, covenant_id:id, genesis_tx_id:game, deposit_sompi:500000000, status:'active',
  white_pk:fields.white_player, black_pk:fields.black_player, state:{member:'router',fields},
  current_coin:{unspent:true,tx_id:'f'.repeat(64),index:0,value_sompi:1000000000,redeem_hex:'00'},
};

async function scores(page,kind) {
  await page.clock.install({time:new Date('2026-12-27T06:00:00Z')});
  let score=tip;
  const reading=route=>score==='offline' ? route.fulfill({status:503,json:{error:'No reading'}})
    : route.fulfill({json:{success:true,virtual_daa_score:score,templates:[{
      kind,listed:false,template_hash:hash,clock_initial_daa:6000,title:'Synthetic table',
      instances:{active:[{...row,kind,placement:'active',
        ctor_values:{close_daa:tip+6000,ticket:100000000,fee_bps:200},state:{phase:0,tickets:2}}],
        waiting:[],finished:[]},
    }]}});
  if(kind==='chess') {
    await page.route('**/api/chess/table/*/games?*',r=>r.fulfill({json:{games:[{...row,status:'live'}]}}));
    await page.route('**/api/events/templates/chess',reading);
  } else {
    await page.route('**/api/events/templates',reading);
  }
  return async (next,ms=kind==='chess'?6000:31000)=>{
    score=next;
    await page.clock.fastForward(ms);
  };
}

test('Chess keeps the board but never infers a timeout from a failed or expired reading',async({page})=>{
  const advance=await scores(page,'chess');
  await page.goto(site+'/studio/games/chess/'+hash+'/'+game);
  const clock=page.locator('[data-clock="white"]');
  const timeout=page.locator('[data-action="timeout"]');
  const notice=page.locator('.chg-wrap [role="status"]').filter({hasText:'Clock unavailable'});
  await expect(clock.locator('.chg-clock-utc')).toBeVisible();
  await advance('offline');
  await expect(notice).toBeVisible();
  await expect(clock).not.toContainText('DAA');
  await expect(clock.locator('.chg-clock-utc')).toHaveCount(0);
  await advance('offline',125000);
  await expect(timeout).toHaveCount(0);
  await expect(page.locator('.chg-board-frame')).toBeVisible();
  await advance(tip+100);
  await expect(clock.locator('.chg-clock-utc')).toBeVisible();
  await expect(notice).toHaveCount(0);
  await advance(tip+100,60000);
  await expect(page.getByText('Estimated time is up.',{exact:false})).toBeVisible();
  await expect(timeout).toHaveCount(0);
  await advance(tip+100,125000);
  await expect(notice).toBeVisible();
  await expect(timeout).toHaveCount(0);
  await advance(tip+700);
  await expect(notice).toHaveCount(0);
  await expect(timeout).toBeVisible();
  await page.evaluate(()=>window.dispatchEvent(new Event('offline')));
  await expect(notice).toBeVisible();
  await expect(timeout).toHaveCount(0);
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await expect(timeout).toBeVisible();
});

for (const kind of ['raffle','price_event']) {
  test(kind+' keeps the indexed deadline without a stale countdown and recovers on a fresh tip',async({page})=>{
    const advance=await scores(page,kind);
    await page.goto(site+'/studio/c/'+kind+'/'+id);
    const deadline=page.locator(kind==='raffle'?'.rf-when':'.cs-deadline');
    const countdown=page.locator(kind==='raffle'?'.rf-cd':'.cs-deadline strong');
    const notice=page.getByRole('status').filter({hasText:'Clock unavailable'});
    await expect(countdown).toBeVisible();
    await expect(deadline).toContainText('UTC');
    await advance('offline');
    await expect(notice).toBeVisible();
    await expect(countdown).toHaveCount(0);
    await expect(deadline).toContainText('602,706,000');
    await expect(deadline).not.toContainText('UTC');
    if(kind==='raffle') await expect(page.locator('.rf-phase')).toContainText('Last indexed');
    else await expect(page.locator('.cs-hero-facts dd').first()).toHaveText('Unavailable');
    await advance(null);
    await expect(notice).toBeVisible();
    await expect(countdown).toHaveCount(0);
    await advance(tip+50);
    await expect(countdown).toBeVisible();
    await expect(notice).toHaveCount(0);
    await expect(deadline).toContainText('UTC');
    if(kind==='raffle') await expect(page.locator('.rf-phase')).toHaveText('Tickets on sale');
    else await expect(page.locator('.cs-hero-facts dd').first()).toHaveText(/^602,700,/);
    await advance(tip+50,125000);
    await expect(notice).toBeVisible();
    await expect(countdown).toHaveCount(0);
  });
}

test('A delayed template refresh cannot overwrite the newer indexed row after reconnect',async({page})=>{
  const advance=await scores(page,'raffle');
  await page.goto(site+'/studio/c/raffle/'+id);
  const countdown=page.locator('.rf-cd');
  const notice=page.getByRole('status').filter({hasText:'Clock unavailable'});
  await expect(countdown).toBeVisible();
  await expect(page.locator('.rf-sub')).toContainText('2 tickets sold');
  const pending=Promise.withResolvers();
  await page.route('**/api/events/templates',route=>pending.resolve(route),{times:1});
  await advance(tip+100);
  const delayed=await pending.promise;
  await page.evaluate(()=>window.dispatchEvent(new Event('offline')));
  await expect(notice).toBeVisible();
  await expect(countdown).toHaveCount(0);
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await expect(countdown).toBeVisible();
  const finished=page.waitForEvent('requestfinished',r=>r===delayed.request());
  await delayed.fulfill({json:{success:true,virtual_daa_score:null,templates:[]}});
  await finished;
  await page.clock.runFor(250);
  await expect(page.locator('.rf-sub')).toContainText('2 tickets sold');
  await expect(notice).toHaveCount(0);
  await expect(countdown).toBeVisible();
});

for(const [width,height] of [[1060,840],[390,844],[320,568],[844,390]]) {
  test('Chess headers clear the board and clocks at '+width+' by '+height,async({page})=>{
    await page.setViewportSize({width,height});
    const advance=await scores(page,'chess');
    await page.goto(site+'/studio/games/chess/'+hash+'/'+game);
    await expect(page.locator('.chg-clock-utc')).toBeVisible();
    await page.evaluate(()=>document.fonts.ready);
    await advance(tip+700);
    const timeout=page.locator('[data-action="timeout"]');
    await expect(timeout).toBeVisible();
    const layout=await timeout.evaluate(button=>{
      const rect=selector=>document.querySelector(selector).getBoundingClientRect();
      const top=Math.max(rect('.site-header').bottom,rect('.cs-backbar').bottom);
      const css=getComputedStyle(button);
      function luminance(rgb) {
        const [r,g,b]=rgb.match(/[0-9.]+/g).map(Number).map(n=>n/255)
          .map(c=>c<=0.04045?c/12.92:((c+0.055)/1.055)**2.4);
        return .2126*r+.7152*g+.0722*b;
      }
      const text=luminance(css.color);
      const stops=css.backgroundImage.match(/rgb\([^)]+\)/g)||[css.backgroundColor];
      return {
        gap:rect('.chg-title').top-top,
        clear:rect('.chg-board-col').top-top,
        bottom:rect('.chg-board-col').bottom,
        overflow:document.documentElement.scrollWidth-window.innerWidth,
        contrast:Math.min(...stops.map(color=>(luminance(color)+.05)/(text+.05))),
      };
    });
    // The short landscape layout scrolls the title above the board.
    if(height>520) expect(layout.gap).toBeGreaterThanOrEqual(-1);
    expect(layout.clear).toBeGreaterThanOrEqual(-1);
    expect(layout.bottom).toBeLessThanOrEqual(height+1);
    expect(layout.overflow).toBeLessThanOrEqual(1);
    expect(layout.contrast).toBeGreaterThanOrEqual(4.5);
  });
}
