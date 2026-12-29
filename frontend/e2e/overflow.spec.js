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

test('A3a · 101 distinct Portfolio outputs keep exact 100 plus 1 page subtotals', async ({page})=>{
  const script=n=>encodeKaspaAddress(new Uint8Array(32).fill(n), {version:ADDRESS_VERSION.SCRIPT_HASH});
  const address=script(235);
  // Output 0 and output 1 of the last transaction span the page boundary.
  // The final balance differs from the entire first page by one sompi.
  const rows=Array.from({length:101},(_,i)=>({
    tx_id:Math.min(i+1,100).toString(16).padStart(64,'0')+(i===100?':1':''),
    network:'mainnet',creator_addr:address,address:script(i+1),
    funding_state:'funded',balance_checked_at:1780000000,
    current_balance_kas:i===100?123.45678902:i===99?1.23456790:1.23456789,
  }));
  const offsets=[];
  await page.route(site+'/api/**',route=>{
    const req=route.request(), url=new URL(req.url());
    if(req.method()!=='GET')return route.fallback();
    if(decodeURIComponent(url.pathname)==='/api/address/'+address){
      const offset=Number(url.searchParams.get('offset'));
      offsets.push([url.searchParams.get('network'),url.searchParams.get('offset')]);
      return route.fulfill({json:{address,offset,limit:100,summary_scope:'page',
        total_covenants:rows.length,covenants:rows.slice(offset,offset+100)}});
    }
    if(url.pathname==='/api/events')return route.fulfill({json:{address,events:[]}});
    return route.fallback();
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(site+'/address/'+encodeURIComponent(address));
  const card=page.locator('.cv-public .pd-estimate');
  const items=page.getByTestId('portfolio-list').locator('li');
  const pager=page.getByRole('navigation',{name:'Portfolio pages'});
  const previous=pager.getByRole('button',{name:'Previous'});
  const next=pager.getByRole('button',{name:'Next'});
  async function checkPage(number,expectedRows,amount,sompi){
    await expect(items).toHaveCount(expectedRows.length);
    await expect(page.getByText('101 indexed',{exact:true})).toBeVisible();
    await expect(pager.getByText('Page '+number,{exact:true})).toBeVisible();
    await expect(number===1?previous:next).toBeDisabled();
    await expect(number===1?next:previous).toBeEnabled();
    await expect(card).toContainText('Estimated subtotal on this page '+amount+' KAS across '+
      (number===1?'100 addresses':'1 address'));
    await expect(card.locator('strong')).toHaveText(amount+' KAS');
    await card.locator('summary').click();
    await expect(card.getByText(sompi+' sompi',{exact:true})).toBeVisible();
    const ids=await items.locator('code').allTextContents();
    expect(ids).toEqual(expectedRows.map(row=>row.tx_id));
    expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
    return ids;
  }
  const first=await checkPage(1,rows.slice(0,100),'123.45678901','12345678901');
  await expect(items.first()).toContainText('1.23456789 KAS');
  await expect(items.last()).toContainText('1.2345679 KAS');
  await next.click();
  const last=await checkPage(2,rows.slice(100),'123.45678902','12345678902');
  await expect(items.first()).toContainText('123.45678902 KAS');
  await expect(items.getByRole('link')).toHaveAttribute('href','/covenant/'+encodeURIComponent(rows[100].tx_id));
  expect(new Set([...first,...last]).size).toBe(101);
  await previous.click();
  expect(await checkPage(1,rows.slice(0,100),'123.45678901','12345678901')).toEqual(first);
  expect(offsets).toEqual([['mainnet','0'],['mainnet','100'],['mainnet','0']]);
});

test('A3a · Portfolio shows a stale page and requires a fresh start after a boundary or count change', async ({page})=>{
  const script=n=>encodeKaspaAddress(new Uint8Array(32).fill(n), {version:ADDRESS_VERSION.SCRIPT_HASH});
  const address=script(234);
  const rows=Array.from({length:101},(_,i)=>({
    tx_id:(i+1).toString(16).padStart(64,'0'),network:'mainnet',creator_addr:address,address:script(i+1),
    funding_state:'funded',balance_checked_at:1780000000,current_balance_kas:2.00000001,
  }));
  let mode='overlap';
  const offsets=[];
  await page.route(site+'/api/**',route=>{
    const req=route.request(), url=new URL(req.url());
    if(req.method()!=='GET')return route.fallback();
    if(decodeURIComponent(url.pathname)==='/api/address/'+address){
      const offset=Number(url.searchParams.get('offset'));
      offsets.push(offset);
      if(mode==='outage')return route.fulfill({status:503,json:{error:'offline'}});
      const source=rows.slice();
      if(mode==='overlap')source[100]={...rows[9],tx_id:rows[9].tx_id.toUpperCase()+':000'};
      if(mode==='changed')source.pop();
      if(mode==='replaced')source[100]={...rows[100],tx_id:'d'.repeat(64)};
      if(mode==='reordered')source.unshift(source.pop());
      if(mode==='updated')source[100]={...rows[100],current_balance_kas:1.99999999};
      return route.fulfill({json:{address,offset,limit:100,summary_scope:'page',
        total_covenants:source.length,covenants:source.slice(offset,offset+100)}});
    }
    if(url.pathname==='/api/events')return route.fulfill({json:{address,events:[]}});
    return route.fallback();
  });
  await page.setViewportSize({width:320,height:844});
  await page.goto(site+'/address/'+encodeURIComponent(address));
  const card=page.locator('.cv-public .pd-estimate');
  const alert=card.getByRole('alert');
  const list=page.getByTestId('portfolio-list').locator('li');
  const next=page.getByRole('button',{name:'Next',exact:true});
  const refresh=card.getByRole('button',{name:'Refresh portfolio'});
  const restart=card.getByRole('button',{name:'Restart from page 1'});
  await expect(list).toHaveCount(100);
  await expect(card).toContainText('200.000001 KAS');
  const stamp=await card.locator('time').getAttribute('datetime');
  await next.click();
  await expect(alert).toContainText('Stale balances');
  await expect(alert).toContainText('another page');
  await expect(alert).toContainText('page 1');
  await expect(alert).toBeInViewport();
  await expect(restart).toBeInViewport();
  await expect(card.locator('time')).toHaveAttribute('datetime',stamp);
  await expect(card).toContainText('200.000001 KAS');
  await expect(list).toHaveCount(100);
  await expect(next).toHaveCount(0);
  await expect(page.getByText('101 indexed',{exact:true})).toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
  mode='outage';
  await restart.click();
  await expect(alert).toContainText('Refresh failed');
  await expect(card.locator('time')).toHaveAttribute('datetime',stamp);
  mode='stable';
  await restart.click();
  await expect(next).toBeEnabled();
  await expect(alert).toHaveCount(0);
  await next.click();
  await expect(list).toHaveCount(1);
  await expect(list.first()).toContainText(rows[100].tx_id);
  mode='updated';
  await refresh.click();
  await expect(card).toContainText('1.99999999 KAS');
  await expect(alert).toHaveCount(0);
  mode='changed';
  await refresh.click();
  await expect(alert).toContainText('number of indexed covenants changed');
  await expect(alert).toContainText('page 2');
  await expect(page.getByTestId('address-empty')).toHaveCount(0);
  await expect(list.first()).toContainText(rows[100].tx_id);
  await expect(card).toContainText('1.99999999 KAS');
  mode='reordered';
  await restart.click();
  await expect(list).toHaveCount(100);
  await expect(list.first()).toContainText(rows[100].tx_id);
  await expect(alert).toHaveCount(0);
  await next.click();
  await expect(list).toHaveCount(1);
  await expect(list.first()).toContainText(rows[99].tx_id);
  await expect(alert).toHaveCount(0);
  mode='replaced';
  await refresh.click();
  await expect(alert).toContainText('outputs on a page you visited changed');
  await expect(list.first()).toContainText(rows[99].tx_id);
  await expect(page.getByText('d'.repeat(64),{exact:true})).toHaveCount(0);
  expect(offsets).toEqual([0,100,0,0,100,100,100,0,100,100]);
});

test('A3a · Portfolio binds subsequent reads to the ordering revision and rejects mixed servers', async ({page})=>{
  const script=n=>encodeKaspaAddress(new Uint8Array(32).fill(n), {version:ADDRESS_VERSION.SCRIPT_HASH});
  const address=script(230);
  const rows=Array.from({length:101},(_,i)=>({
    tx_id:(i+1).toString(16).padStart(64,'0'),network:'mainnet',creator_addr:address,address:script(i+1),
    funding_state:'funded',balance_checked_at:1780000000,current_balance_kas:1.00000001,
  }));
  const a='a'.repeat(64), b='b'.repeat(64);
  let mode='conflict';
  const reads=[];
  await page.route(site+'/api/**',route=>{
    const req=route.request(), url=new URL(req.url());
    if(req.method()!=='GET')return route.fallback();
    if(decodeURIComponent(url.pathname)==='/api/address/'+address){
      const offset=Number(url.searchParams.get('offset'));
      reads.push([offset,url.searchParams.get('portfolio_revision')]);
      if(offset===100 && mode==='conflict'){
        return route.fulfill({status:409,json:{code:'portfolio_changed',error:'Portfolio changed'}});
      }
      const body={address,offset,total_covenants:rows.length,covenants:rows.slice(offset,offset+100)};
      if(mode==='stable')body.portfolio_revision=b;
      else if(mode==='upgrade'){
        if(offset)body.portfolio_revision=b;
      }else if(!offset)body.portfolio_revision=a;
      else if(mode==='wrong')body.portfolio_revision=b;
      return route.fulfill({json:body});
    }
    if(url.pathname==='/api/events')return route.fulfill({json:{address,events:[]}});
    return route.fallback();
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(site+'/address/'+encodeURIComponent(address));
  const card=page.locator('.cv-public .pd-estimate');
  const list=page.getByTestId('portfolio-list').locator('li');
  const next=page.getByRole('button',{name:'Next',exact:true});
  for(const scenario of ['conflict','wrong','downgrade','upgrade']){
    await expect(list).toHaveCount(100);
    await expect(next).toBeEnabled();
    await next.click();
    await expect(card.getByRole('alert')).toContainText('Stale balances');
    await expect(card).toContainText('100.000001 KAS');
    await expect(list).toHaveCount(100);
    expect(reads.at(-1)).toEqual([100,scenario==='upgrade'?null:a]);
    mode=({conflict:'wrong',wrong:'downgrade',downgrade:'upgrade',upgrade:'stable'})[scenario];
    await card.getByRole('button',{name:'Restart from page 1'}).click();
    await expect(next).toBeEnabled();
    expect(reads.at(-1)).toEqual([0,null]);
  }
  await next.click();
  await expect(list).toHaveCount(1);
  await expect(card).toContainText('1.00000001 KAS');
  await card.getByRole('button',{name:'Refresh portfolio'}).click();
  await expect(card.getByRole('button',{name:'Refresh portfolio'})).toBeEnabled();
  await page.getByRole('button',{name:'Previous',exact:true}).click();
  await expect(list).toHaveCount(100);
  await expect(card.getByRole('alert')).toHaveCount(0);
  expect(reads.slice(-3)).toEqual([[100,b],[100,b],[0,b]]);
});

test('A3a · stable Portfolio aliases never block access to a later output or count twice', async ({page})=>{
  const script=n=>encodeKaspaAddress(new Uint8Array(32).fill(n), {version:ADDRESS_VERSION.SCRIPT_HASH});
  const address=script(230);
  const rows=Array.from({length:100},(_,i)=>({
    tx_id:(i+1).toString(16).padStart(64,'0'),network:'mainnet',creator_addr:address,address:script(i+1),
    funding_state:'funded',balance_checked_at:1780000000,current_balance_kas:'1.00000001',
  }));
  rows[99].outpoint_index=7;
  const aliases=rows.map(row=>({...row,tx_id:row.tx_id+':'+(row.outpoint_index??0)}));
  const last={...rows[0],tx_id:rows[99].tx_id+':0',address:script(198),current_balance_kas:'0.00000001'};
  const source=[...rows,...aliases,last];
  const revision='c'.repeat(64);
  const reads=[];
  let conflict=true;
  await page.route(site+'/api/**',route=>{
    const url=new URL(route.request().url());
    if(decodeURIComponent(url.pathname)==='/api/address/'+address){
      const offset=Number(url.searchParams.get('offset'));
      reads.push([offset,url.searchParams.get('portfolio_revision')]);
      if(offset===200 && conflict){
        conflict=false;
        return route.fulfill({status:409,json:{code:'portfolio_changed'}});
      }
      return route.fulfill({json:{address,offset,limit:100,summary_scope:'page',network:'mainnet',
        portfolio_revision:revision,total_covenants:source.length,covenants:source.slice(offset,offset+100)}});
    }
    if(url.pathname==='/api/events')return route.fulfill({json:{address,events:[]}});
    return route.fallback();
  });
  await page.setViewportSize({width:320,height:715});
  await page.goto(site+'/address/'+encodeURIComponent(address));
  const items=page.getByTestId('portfolio-list').locator('li');
  const next=page.getByRole('button',{name:'Next',exact:true});
  const previous=page.getByRole('button',{name:'Previous',exact:true});
  const notice=page.getByText(/already shown on earlier pages/);
  await expect(items).toHaveCount(100);
  await next.click();
  await expect(notice).toBeVisible();
  await expect(items).toHaveCount(0);
  await expect(page.getByTestId('address-empty')).toHaveCount(0);
  const reading=page.locator('.pd-estimate');
  await expect(reading).toContainText('Estimated subtotal on this page unavailable');
  await reading.getByRole('button',{name:'Refresh portfolio'}).click();
  await expect(reading.getByRole('button',{name:'Refresh portfolio'})).toBeEnabled();
  await expect(notice).toBeVisible();
  await next.click();
  await expect(reading.getByRole('alert')).toContainText('Stale balances');
  await expect(next).toHaveCount(0);
  await reading.getByRole('button',{name:'Restart from page 1'}).click();
  await expect(items).toHaveCount(100);
  await next.click();
  await expect(notice).toBeVisible();
  await next.click();
  await expect(items).toHaveCount(1);
  await expect(items.first()).toContainText('0.00000001 KAS');
  await expect(page.locator('.pd-estimate')).toContainText('0.00000001 KAS');
  await previous.click();
  await expect(notice).toBeVisible();
  await previous.click();
  await expect(items).toHaveCount(100);
  await expect(notice).toHaveCount(0);
  expect(reads).toEqual([[0,null],[100,revision],[100,revision],[200,revision],
    [0,null],[100,revision],[200,revision],[100,revision],[0,revision]]);
});
