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
      instances:{active:[{...row,kind,placement:'active',redeem_hex:row.current_coin.redeem_hex,
        ctor_values:{close_daa:tip+6000,ticket:100000000,fee_bps:200},state:{phase:0,tickets:2}}],
        waiting:[],finished:[]},
    }]}});
  if(kind==='chess') {
    await page.route('**/api/chess/table/*/games?*',r=>r.fulfill({json:{games:[{...row,status:'live'}]}}));
    await page.route('**/api/events/templates/chess',reading);
  } else {
    await page.route('**/api/events/templates',reading);
  }
  return async (next,ms=kind==='chess'?6000:31000,step=false)=>{
    score=next;
    if(step) await page.clock.runFor(ms);
    else await page.clock.fastForward(ms);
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
    if(kind==='raffle') await expect(page.locator('.rf-phase')).toHaveText('New ticket sales closed');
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

test('An indexed refresh after opening a shared tab respects the reader’s scroll and selection',async({page})=>{
  const advance=await scores(page,'price_event');
  await page.goto(site+'/studio/c/price_event/'+id+'?tab=how');
  const how=page.getByRole('tab',{name:'How it works'});
  const play=page.getByRole('tab',{name:'Event details',exact:true});
  await expect(how).toHaveAttribute('aria-selected','true');
  await page.clock.runFor(250);
  await expect.poll(()=>page.evaluate(()=>scrollY)).toBeGreaterThan(0);
  await play.click();
  await expect(play).toHaveAttribute('aria-selected','true');
  await expect(page).toHaveURL(site+'/studio/c/price_event/'+id);
  await page.clock.runFor(750);
  await page.evaluate(()=>window.scrollTo({top:0,behavior:'instant'}));
  await expect.poll(()=>page.evaluate(()=>scrollY)).toBe(0);
  await advance(tip+2000);
  await expect(page.locator('.cs-hero-facts dd').first()).toHaveText(/^602,702,/);
  await page.clock.runFor(250);
  await expect(play).toHaveAttribute('aria-selected','true');
  expect(await page.evaluate(()=>scrollY)).toBe(0);
});

test('Raffle checks local receipts after an indexed outpoint changes at the same row count',async({page})=>{
  await page.addInitScript(()=>{
    // Leave storage empty. Reading the local list is sufficient to prove
    // reconciliation ran without supplying a receipt or issuing a write.
    const read=Storage.prototype.getItem;
    window.receiptReads=0;
    Storage.prototype.getItem=function(key) {
      if(key==='covex.event.receipts.v1') window.receiptReads++;
      return read.call(this,key);
    };
  });
  await page.clock.install({time:new Date('2026-12-27T06:00:00Z')});
  let tickets=2;
  const first={tx_id:'7'.repeat(64),index:1};
  const second={tx_id:'8'.repeat(64),index:1};
  let receipts=[first,second];
  await page.route('**/api/events/templates',route=>route.fulfill({json:{
    success:true,virtual_daa_score:tip+tickets,templates:[{
      kind:'raffle',listed:false,template_hash:hash,instances:{active:[{
        ...row,kind:'raffle',placement:'active',receipts,
        ctor_values:{close_daa:tip+6000,ticket:100000000,fee_bps:200},state:{phase:0,tickets},
      }],waiting:[],finished:[]},
    }],
  }}));
  await page.goto(site+'/studio/c/raffle/'+id);
  await expect(page.locator('.rf-cd')).toBeVisible();
  const reads=()=>page.evaluate(()=>window.receiptReads);
  async function poll(list) {
    const before=await reads();
    tickets++;
    receipts=list;
    await page.clock.fastForward(31000);
    await expect(page.locator('.rf-sub')).toContainText(tickets+' tickets sold');
    await page.clock.runFor(250);
    return await reads()-before;
  }
  const unchanged=await poll([first,second]);
  expect(await poll([second,first])).toBe(unchanged);
  const changed={...second,index:2};
  expect(await poll([first,changed])).toBe(unchanged+1);
  expect(await poll([first,changed])).toBe(unchanged);
});

test('A healthy chess poll does not announce a temporary loss of the clock',async({page})=>{
  const advance=await scores(page,'chess');
  await page.goto(site+'/studio/games/chess/'+hash+'/'+game);
  await expect(page.locator('.chg-clock-utc')).toBeVisible();
  await page.evaluate(()=>{
    window.clockNotices=[];
    new MutationObserver(list=>{
      for(const row of list) {
        for(const node of row.addedNodes) {
          if(node.textContent.includes('Clock unavailable')) window.clockNotices.push(node.textContent);
        }
      }
    }).observe(document.querySelector('.chg-wrap'),{childList:true,subtree:true});
  });
  // Run every timer so the new request starts between two display ticks.
  await advance(tip+700,6010,true);
  await expect(page.locator('[data-action="timeout"]')).toBeVisible();
  expect(await page.evaluate(()=>window.clockNotices)).toEqual([]);
});

test('Retired match links keep the exact coin visible without advertising another deposit',async({page})=>{
  const match=(coin,amount)=>({
    covenant_id:coin,redeem_hex:'00',
    current_coin:{tx_id:'cd'.repeat(32),index:0,value_sompi:amount*1000000},
    state:{amount,fee_bps:200,join_deadline:500000,play_deadline:600000,turn:1,moves:0,winner:0,
      c0:0,c1:0,c2:0,c3:0,c4:0,c5:0,c6:0,c7:0,c8:0,x_pk:'ab'.repeat(32),o_pk:'00'.repeat(32),phase:0},
  });
  const other='ef'.repeat(32);
  await page.route('**/api/events/templates',route=>route.fulfill({json:{
    success:true,virtual_daa_score:5100,templates:[{kind:'tic_match',listed:false,title:'Tic tac toe',create:{open:true},
      instances:{waiting:[match(id,99),match(other,100)],active:[],finished:[]}}],
  }}));
  await page.goto(site+'/c/tic-tac-toe/'+id);
  const warning=page.locator('.cs-alert').filter({hasText:'This match cannot be joined.'});
  await expect(warning).toBeVisible();
  await expect(warning).toContainText('0.99 KAS');
  await expect(warning).toContainText('join, cancel and refund are all refused');
  await expect(warning).not.toContainText(/Open a new match/);
  await expect(page.getByRole('button',{name:/Cancel and take|Return the amount|Join for/})).toHaveCount(0);
  await page.goto(site+'/studio/c/tic_match?tab=create');
  await expect(page.getByRole('tab',{name:/create/i})).toHaveCount(0);
  const list=page.locator('.cs-lobby');
  await expect(list).toBeVisible();
  await expect(list).not.toContainText(/Join any open table|Join,|Open tables/);
  const older=list.locator('a[href$="'+id+'"]');
  await expect(older).toContainText('Cannot be joined');
  const normal=list.locator('a[href$="'+other+'"]');
  await expect(normal).toContainText('New joins closed');
  await normal.click();
  await expect(page.getByRole('button',{name:'View match'})).toBeVisible();
  await expect(page.getByRole('button',{name:'Join this game'})).toHaveCount(0);
});

test('A legacy price event keeps its history accessible without accepting new deposits',async({page})=>{
  await scores(page,'price_event');
  await page.goto(site+'/studio/c/price_event?tab=games');
  const list=page.locator('.cs-lobby');
  await expect(list).toBeVisible();
  await expect(list).not.toContainText(/Enter any event|Open for entries|Open for deposits/);
  const link=list.locator('a[href$="'+id+'"]');
  await expect(link).toContainText('New deposits closed');
  await link.click();
  await expect(page.locator('.cs-kicker').first()).toContainText('New deposits closed');
  await expect(page.getByRole('button',{name:'View event'})).toBeVisible();
  await expect(page.getByRole('tab',{name:'Event details'})).toHaveAttribute('aria-selected','true');
  await expect(page.getByRole('button',{name:/^(Deposit|Enter|Join|Confirm payment)/})).toHaveCount(0);
});

test('Retired raffle bookmarks preserve receipt inspection without starting a purchase',async({page},info)=>{
  let state={phase:0,tickets:2,receipts:1};
  let coin={...row.current_coin,value_sompi:250000002};
  let create={retired:true,open:false};
  const go=async()=>{
    await page.goto(site+'/studio/c/raffle/'+id);
    await expect(page.locator('.rf-value')).toBeVisible();
    await expect(page.getByRole('region',{name:'Buy tickets'})).toHaveCount(0);
    await expect(page.getByRole('button',{name:/buy tickets|buy [0-9]|connect covex wallet/i})).toHaveCount(0);
    await expect(page.locator('.rf-site')).not.toContainText(/tickets on sale|get your tickets|buy tickets/i);
    await expect(page.locator('.rf-site a[href="/recover"]')).toBeVisible();
  };
  await page.route('**/api/events/templates',route=>route.fulfill({json:{
    success:true,virtual_daa_score:tip,templates:[{
      kind:'raffle',listed:false,template_hash:hash,create,instances:{active:[{
        ...row,kind:'raffle',network:'mainnet',redeem_hex:'00',current_coin:coin,
        ctor_values:{close_daa:tip+6000,ticket:100000001,fee_bps:101},state,
      }],waiting:[],finished:[]},
    }],
  }}));
  await go();
  await expect(page.locator('.rf-phase')).toHaveText('New ticket sales closed');
  await expect(page.locator('.rf-value')).toHaveText('1.97980002 KAS');
  const panel=page.getByRole('region',{name:'Ticket records'});
  await expect(panel).toContainText('0.0202 KAS');
  await expect(panel).toContainText('2.50000002 KAS');
  await expect(panel).toContainText('1 outstanding stub');
  for(const width of [1440,390,320]){
    await page.setViewportSize({width,height:width>400?900:844});
    const clipped=await panel.evaluate(el=>[el,...el.querySelectorAll('button,a,dd,dt')].filter(e=>{
      const r=e.getBoundingClientRect();
      return r.left<0 || r.right>innerWidth || e.scrollWidth>e.clientWidth+1;
    }).map(e=>[e.tagName,e.textContent]));
    expect(clipped).toEqual([]);
    await panel.screenshot({path:info.outputPath('records-'+width+'.png'),animations:'disabled'});
  }
  create={open:true};
  coin={...coin,unspent:null};
  await go();
  await expect(panel).toContainText('Balance unavailable');
  await expect(panel).not.toContainText('2.50000002 KAS');
  await expect(panel.getByRole('button',{name:'Refresh balance'})).toBeVisible();
  coin={...coin,unspent:false};
  await panel.getByRole('button',{name:'Refresh balance'}).click();
  await expect(panel).toContainText('Output spent');
  create=undefined;
  coin={...coin,unspent:true,value_sompi:150000001};
  state={phase:6,tickets:1,receipts:1};
  await go();
  await expect(page.locator('.rf-value')).toHaveText('1.00000001 KAS');
  await expect(panel).toContainText('1 outstanding stub');
  await expect(panel).not.toContainText('Event fee');
  state={phase:6,tickets:0,receipts:0};
  coin={...coin,value_sompi:50000000};
  await go();
  await expect(panel).toContainText('No outstanding stubs');
  await expect(panel).not.toContainText('refunded in full');
});
