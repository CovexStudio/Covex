import { test, expect, site } from './isolated.js';
import { encodeKaspaAddress, ADDRESS_VERSION } from '../src/lib/multiparty/kaspaAddress.js';

for (const path of ['/', '/build', '/studio','/explore']) {
  test('navigation, text and controls fit on '+path, async ({page}) => {
    await page.goto(site+path);
    const target = { '/':'.covex-hook-title', '/studio':'[data-testid=studio-ide]',
      '/build':'[data-testid=build-editor-input]', '/explore':'input[type=search]' }[path];
    await expect(page.locator(target).first()).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    for (const width of [320,375,390,600,601,768,1024,1440,1920,844]) {
      await page.setViewportSize({width,height:width===844?390:900});
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      const overflow = await page.evaluate(() => {
        const bad = [...document.querySelectorAll('nav.site-header a,nav.site-header button,.covex-hero-actions a,[aria-label="Project shortcuts"] a')]
          .filter(el => el.getClientRects().length && el.checkVisibility())
          .filter(el => {
            const rect=el.getBoundingClientRect();
            return rect.left < -1 || rect.right > innerWidth+1 || el.scrollWidth > el.clientWidth+1;
          }).map(el => el.getAttribute('aria-label') || el.textContent.trim());
        return {excess:Math.max(0,document.documentElement.scrollWidth-innerWidth-1),bad};
      });
      expect(overflow, String(width)+'px').toEqual({excess:0,bad:[]});
    }
  });
}

test('P2a · Back restores the filtered page, link focus and scroll after the list changes order', async ({page}) => {
  const id = n => n.toString(16).padStart(64,'0');
  test.setTimeout(60_000);
  const projects = Array.from({length:207},(_,i)=>({id:id(i+1),created_at:i+1,
    record:{name:i ? 'Rainfall' : 'Different event',contracts:[],roots:[]}}));
  const muted = projects.at(-1).id;
  await page.addInitScript(muted=>localStorage.setItem('covex:explore-muted:mainnet:v1',JSON.stringify([muted])),muted);
  let visits=0;
  let firstSent, finishFirst, delivered;
  const returned=new Promise(resolve=>{ delivered=resolve; });
  const sent=new Promise(resolve=>{ firstSent=resolve; });
  const held=new Promise(resolve=>{ finishFirst=resolve; });
  await page.route(site+'/api/**', async route=>{
    const req=route.request(), url=new URL(req.url());
    if(req.method()!=='GET')return route.fallback();
    if(url.pathname==='/api/explore/bundle'){
      ++visits;
      const instances=Object.fromEntries(projects.map((p,i)=>[p.id,{ok:true,project:p.id,instances:[
        {txid:id(300+i),index:0,unspent:true,project_id:p.id,value:visits>1&&i===3?'2':'1'}
      ]}]));
      return route.fulfill({json:{ok:true,projects:[...projects,projects[1]],instances,removed:{removed:[],complete:true}}});
    }
    if(url.pathname==='/api/covenants'){
      const query=url.searchParams.get('q');
      if(query==='olderfixture'){ firstSent(); await held; }
      await route.fulfill({json:{covenants:[],total:0,offset:0}});
      if(query==='olderfixture')delivered();
      return;
    }
    if(url.pathname==='/api/explore/events')return route.fulfill({json:{events:[]}});
    return route.fallback();
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(site+'/explore');
  const search=page.locator('#explorer-search');
  await expect(page.locator('.ev-dir-card')).toHaveCount(200,{timeout:12_000});
  await search.fill('olderfixture');
  await search.press('Enter');
  await sent;
  await search.fill('newerfixture');
  await search.press('Enter');
  await expect(page.locator('#explorer-results')).toContainText('newerfixture');
  finishFirst();
  await returned;
  await expect(page.locator('#explorer-results')).not.toContainText('olderfixture');
  await search.fill('Rainfall');
  await page.getByRole('button',{name:'Show more listings'}).click();
  await expect(page.locator('.ev-dir-card')).toHaveCount(205);
  await expect(page.locator('[data-event-id="'+muted+'"]')).toHaveCount(0);
  const target=page.locator('[data-event-id="'+id(5)+'"]').getByRole('link',{name:'Details',exact:true});
  await target.evaluate(link=>{
    link.scrollIntoView({block:'center',behavior:'instant'});
    // The browser may scroll again before dispatching a click. Compare
    // against the link position at navigation, after that adjustment.
    link.addEventListener('click',()=>{ window.testCardTop=link.getBoundingClientRect().top; },{once:true});
  });
  await target.click();
  const top=await page.evaluate(()=>window.testCardTop);
  expect(Number.isFinite(top)).toBe(true);
  await expect(page).toHaveURL(new RegExp('/studio/c/'+id(5)));
  await page.goBack();
  await expect(search).toHaveValue('Rainfall');
  await expect(page.locator('.ev-dir-card')).toHaveCount(205,{timeout:12_000});
  await expect(target).toBeFocused();
  await expect.poll(async()=>Math.abs(await target.evaluate(link=>link.getBoundingClientRect().top)-top)).toBeLessThan(8);
  expect(visits).toBeGreaterThan(1);
  expect(page.url()).toBe(site+'/explore');
  await expect(page.locator('[data-event-id="'+muted+'"]')).toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
});

test('A3a/b · Portfolio totals stay page-local through a failed refresh and retry', async ({page})=>{
  const script=n=>encodeKaspaAddress(new Uint8Array(32).fill(n), {version:ADDRESS_VERSION.SCRIPT_HASH});
  const address=script(200);
  const rows=Array.from({length:101},(_,i)=>({
    tx_id:(i+1).toString(16).padStart(64,'0'),network:'mainnet',creator_addr:address,address:script(i),
    funding_state:'funded',balance_checked_at:1780000000,current_balance_kas:'0.00000001'
  }));
  rows[99]=rows[0];
  let fail=false;
  await page.route(site+'/api/**',route=>{
    const req=route.request(), url=new URL(req.url());
    if(req.method()!=='GET')return route.fallback();
    if(decodeURIComponent(url.pathname)==='/api/address/'+address){
      if(fail)return route.fulfill({status:503,json:{error:'offline'}});
      const offset=Number(url.searchParams.get('offset'));
      return route.fulfill({json:{address,offset,total_covenants:rows.length,covenants:rows.slice(offset,offset+100)}});
    }
    if(url.pathname==='/api/events')return route.fulfill({json:{address,events:[]}});
    return route.fallback();
  });
  await page.setViewportSize({width:320,height:844});
  await page.goto(site+'/address/'+encodeURIComponent(address));
  const card=page.locator('.cv-public .pd-estimate');
  await expect(page.getByTestId('portfolio-list').locator('li')).toHaveCount(99);
  await expect(card).toContainText('0.00000099');
  await card.locator('summary').click();
  await expect(card.locator('details')).toContainText('99 sompi');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  await page.getByRole('button',{name:'Next',exact:true}).click();
  await expect(page.getByTestId('portfolio-list').locator('li')).toHaveCount(1);
  await expect(card).toContainText('0.00000001');
  const stamp=await card.locator('time').getAttribute('datetime');
  fail=true;
  await card.getByRole('button',{name:'Refresh portfolio'}).click();
  await expect(card.getByRole('alert')).toContainText('Stale balances');
  await expect(card.locator('time')).toHaveAttribute('datetime',stamp);
  await expect(card).toContainText('0.00000001');
  await expect(page.getByTestId('address-empty')).toHaveCount(0);
  fail=false;
  await card.getByRole('button',{name:'Retry'}).click();
  await expect(card.getByRole('button',{name:'Refresh portfolio'})).toBeEnabled();
  await expect(card).not.toContainText('Stale');
});
