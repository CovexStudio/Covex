// Raw observations from an unpacked build. No wallet, write or external network access.
import assert from 'node:assert/strict';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { networkInterfaces } from 'node:os';
import { resolve, sep } from 'node:path';

assert.deepEqual(Object.keys(networkInterfaces()), ['lo'], 'Require loopback-only network namespace');
const { chromium, expect } = createRequire(new URL('../../frontend/package.json',import.meta.url))('@playwright/test');
const root = realpathSync(process.argv[2]);
const site = 'https://covex.invalid';
const path = page => page.url().slice(site.length);
const text = async node => (await node.innerText()).replace(/\s+/g,' ').trim();
const journal = 'covex.mainnet.outpoints.v2';
const transaction = 'bc'.repeat(32);
const recordedAt = 1700000000000;
const documents = {
  '/about':      {module:'About',       section:'#wallet',  link:'a.cx-flow-step[href="/studio"]', target:'#ide-picker-title'},
  '/readme':     {module:'Readme',      section:'#outlive', link:'a[href="/recover"]', target:'#recovery-transaction'},
  '/whitepaper': {module:'Whitepaper',  section:'#limits',  link:'a[href="/risk"]', target:'[data-covex-document=risk] h1'},
  '/kaspa':      {module:'WhatIsKaspa', section:'', link:'a[href="/whitepaper"]', target:'#paper-title'},
  '/terms':      {module:'Terms',       section:'', link:'a[href="/pricing"]', target:'[data-cx-tier="FREE"]'},
  '/privacy':    {module:'Privacy',     section:'', link:'a[href="/risk"]', target:'[data-covex-document=risk] h1'},
  '/risk':       {module:'Risk',        section:'', link:'a[href="/terms"]', target:'[data-covex-document=terms] h1'},
};

async function article(page, url, negative, state) {
  const {module,section,link,target} = documents[url];
  const doc = page.locator('[data-covex-document="'+module.toLowerCase()+'"]');
  const title = doc.locator('h1');
  if (negative) state.unavailable = module;
  await page.goto(site+url+section);
  const outcome = {};
  if (negative) {
    // Serve a genuine 503 for this document's lazy module. Reinstate only
    // after the application has offered its own recovery controls.
    const reload = page.getByRole('button',{name:'Reload Page'});
    await reload.waitFor();
    outcome.error = await text(page.locator('h1:visible').first());
    outcome.unavailable = state.failures>0;
    outcome.fallback = await page.getByRole('link',{name:'open recovery',exact:true}).getAttribute('href');
    outcome.leak = (await page.locator('body').innerText()).includes('/assets/');
    state.unavailable = null;
    await reload.click();
  }
  outcome.title = await text(title);
  if (section) {
    await expect(doc.locator(section)).toBeFocused();
    outcome.section = await page.evaluate(()=>document.activeElement.id);
  }
  if (!negative) {
    let source = doc;
    if (url==='/kaspa') {
      outcome.model = (await text(doc.locator('figcaption').first())).includes('not a live feed');
      const guide = doc.locator('header a[href="https://docs.kaspa.org/toccata"]');
      outcome.privacy = await guide.getAttribute('rel');
      await page.getByRole('button',{name:'Docs',exact:true}).click();
      source = page.locator('nav');
    }
    await source.locator(link+':visible').first().press('Enter');
    await page.locator(target).waitFor();
    outcome.destination = path(page);
    if (url==='/readme') outcome.lookup = await page.locator(target).inputValue();
    await page.goBack();
    await title.waitFor();
  }
  outcome.address = path(page);
  return outcome;
}

async function developers(page, negative, state) {
  await page.goto(site+'/developers');
  const search = page.getByRole('searchbox',{name:'Filter paths'});
  await search.fill(negative?'broadcast':'GET /stats');
  await page.locator(negative?'[data-api-path="POST /broadcast"]':'[data-api-path="GET /stats"]').click();
  const run = page.locator('[data-api-run]');
  const response = page.locator('[data-api-response]');
  if (negative) {
    const disabled = await run.isDisabled();
    const reason = await text(page.getByText('This page will not broadcast a signed transaction.',{exact:true}));
    await page.keyboard.press('Control+Enter');
    await expect(response).toHaveText(reason);
    await expect(page.getByText(reason,{exact:true})).toHaveCount(1);
    await expect(page.getByRole('button',{name:'Copy response'})).toHaveCount(0);
    const before = state.stats;
    await search.fill('GET /stats');
    await page.locator('[data-api-path="GET /stats"]').click();
    await expect(response).toContainText('treasury_inflow_kas');
    return {disabled,reason,before,restored:await run.isEnabled(),reads:state.stats};
  }
  // Selecting a GET sends it once. Run must replace its body with a fresh reading.
  await expect(response).toContainText('treasury_inflow_kas');
  const first = JSON.parse(await response.textContent());
  await run.click();
  await expect(response).toContainText('300.00000002');
  await expect(response).toContainText('treasury_inflow_kas');
  const data = JSON.parse(await response.textContent());
  await page.getByRole('button',{name:'fetch',exact:true}).click();
  const request = await page.locator('#api-detail pre.api-code:not([data-api-response])').textContent();
  return {reads:state.stats, first:first.summary.treasury_inflow_kas, inflow:data.summary.treasury_inflow_kas,
    example:request.includes('fetch(') && request.includes('/api/stats')};
}

async function activity(page, negative) {
  const raw = negative ? '[' : JSON.stringify([{id:transaction, spent:['ef'.repeat(32)+':0'], createdAt:recordedAt, until:null}]);
  await page.addInitScript(({key,value})=>localStorage.setItem(key,value),{key:journal,value:raw});
  await page.goto(site+'/activity');
  const show = page.getByRole('button',{name:'Show device receipts'});
  await show.waitFor();
  const concealed = !(await page.locator('body').innerText()).includes(transaction);
  await show.click();
  const data = {};
  if (negative) {
    await page.getByText(/Cannot verify the payment journal/).waitFor();
    data.warning = true;
    data.empty = await page.getByText(/No unresolved receipts/).count();
    data.exports = await page.getByRole('link',{name:'Save ID'}).count();
  } else {
    await page.getByText(transaction,{exact:true}).waitFor();
    const receipt = await page.getByRole('link',{name:'Save ID'}).getAttribute('href');
    data.exported = JSON.parse(decodeURIComponent(receipt.split(',')[1]));
    await page.reload();
    await show.waitFor();
    data.hiddenAgain = !(await page.locator('body').innerText()).includes(transaction);
  }
  const saved = await page.evaluate(key=>localStorage.getItem(key),journal);
  return {...data, concealed, preserved:saved===raw};
}

async function recover(page, negative) {
  await page.goto(site+'/recover');
  const input = page.getByLabel('Paste your recovery kit');
  await input.fill(negative?'{"network":':JSON.stringify({network:'mainnet',redeem_kind:'singlesig',redeem_script_hex:'51'}));
  await page.getByRole('button',{name:'Load recovery kit'}).click();
  const outputs = page.getByRole('heading',{name:'Locked outputs'});
  if (negative) {
    const error = await text(page.locator('.recover-page [role=alert]').first());
    return {error, retained:await input.inputValue(), outputs:await outputs.count()};
  }
  await outputs.waitFor();
  const warning = await text(page.locator('.recover-page p').filter({hasText:/^This kit has no P2SH address\./}));
  return {warning, disabled:await page.getByRole('button',{name:'Sign & export'}).isDisabled()};
}

async function treasury(page, negative) {
  await page.goto(site+'/treasury#payments');
  const payments = page.locator('#payments');
  const balance = page.locator('#balance .cx-stat');
  await expect(balance).toHaveCount(2);
  await expect(balance.locator('.skeleton')).toHaveCount(0);
  const data = {balance:await text(balance.first().locator('p').last()), inflow:await text(balance.last().locator('p').last())};
  if (negative) {
    data.error = await text(payments.getByRole('alert'));
    data.falseEmpty = await payments.getByText('No recent tier payments.').count();
  } else {
    const entry = payments.locator('.payment-history li');
    data.amount = await text(entry.locator('.payment-amount'));
    data.receipt = await text(entry.locator('code'));
    data.when = await entry.locator('time').getAttribute('datetime');
    data.link = (await entry.getByRole('link').getAttribute('href')).endsWith('/'+data.receipt);
  }
  return data;
}

async function saved(page, negative) {
  const storage = 'covex:my-covenants';
  const records = negative ? '[{"covenant_id":"truncated"}]' : JSON.stringify([
    {contract:'North', covenant_id:'a'.repeat(64), sompi:'9007199254740993', claimed:true},
    {contract:'South', covenant_id:'b'.repeat(64), sompi:'100000003'},
    {contract:'Private', covenant_id:'c'.repeat(64), owner:'another-account', sompi:'150000000'},
  ]);
  await page.addInitScript(({key,records})=>localStorage.setItem(key,records),{key:storage,records});
  await page.goto(site+'/studio/my-covenants');
  const main = page.getByTestId('my-covenants');
  const rows = main.locator('.mine-list .cv-record');
  const result = {};
  if (negative) {
    result.warning = await text(main.getByRole('alert'));
    result.entries = await rows.count();
    result.empty = await main.getByText('No saved covenants here yet').count();
  } else {
    const search = main.getByRole('searchbox',{name:'Find a covenant'});
    await search.fill('North');
    await expect(rows).toHaveCount(1);
    result.amount = await text(rows.locator('.cv-exact'));
    await rows.locator('summary').click();
    result.historical = (await text(rows.locator('details'))).includes('Imported. Recorded amounts are historical.');
    await search.fill('no record');
    await main.getByText('No matches',{exact:true}).waitFor();
    await main.getByRole('button',{name:'Clear search'}).click();
    await expect(rows).toHaveCount(2);
    result.names = (await rows.locator('h2').allInnerTexts()).sort();
  }
  result.preserved = await page.evaluate(key=>localStorage.getItem(key),storage)===records;
  return result;
}

async function manage(page, negative) {
  const id = 'a'.repeat(64);
  await page.goto(site+'/studio/manage'+(negative?'?owner='+id+'&project='+id+'&action=withdraw':''));
  const panel = page.getByTestId('studio-manage');
  const account = panel.getByTestId('connected-account');
  await account.waitFor();
  const result = {state:await account.getAttribute('data-state'), events:await panel.getByTestId('manage-events').count()};
  if (negative) {
    result.identifier = (await panel.innerText()).includes(id);
    result.spends = await panel.getByRole('button',{name:/sign|withdraw|unlist|close event/i}).count();
  } else {
    const disclosure = panel.getByTestId('manage-how');
    await disclosure.locator('summary').press('Enter');
    result.open = await disclosure.evaluate(node=>node.open);
    result.explained = (await text(disclosure)).includes('Each covenant determines who may spend');
    await disclosure.locator('summary').press('Enter');
    result.closed = !(await disclosure.evaluate(node=>node.open));
  }
  return result;
}

async function claim(page, negative) {
  await page.goto(site+'/claim'+(negative?'?q=kaspatest%3Ainvalid&step=fund':''));
  const form = page.locator('[data-claim-first]');
  const input = form.getByTestId('build-claim-input');
  await input.waitFor();
  const result = {address:path(page), initial:await input.inputValue()};
  if (negative) {
    result.error = await text(form.getByRole('alert'));
    await input.fill('');
    result.cleared = (await form.getByRole('alert').count())===0;
  } else {
    await input.fill(transaction);
    result.hint = await text(form.locator('#cl-find-help'));
    await input.fill('');
  }
  result.disabled = await form.getByRole('button',{name:'Find it'}).isDisabled();
  return result;
}

async function legacy(page, negative, state, url) {
  // Exercise history replacement starting from a distinct public screen.
  await page.goto(site+'/readme');
  await page.locator('[data-covex-document=readme] h1').waitFor();
  const suffix = negative?'?new=1&import=1&update=invalid&mode=withdraw':'';
  await page.goto(site+url+suffix);
  const title = page.locator(url==='/studio/games'?'#ide-picker-title':'[data-testid=my-covenants] h1');
  const heading = await text(title);
  const result = {heading,address:path(page)};
  if (negative) {
    result.modal = await page.locator('dialog[open],[role=dialog]:visible').count();
    result.workflow = await page.getByRole('button',{name:/^(Withdraw|Publish|Import copy|Create project)$/}).count();
    await page.reload();
    await title.waitFor();
    result.reload = path(page);
  } else {
    const link = page.getByRole('link',{name:'Studio projects',exact:true});
    result.action = url==='/studio/games' ? await page.getByRole('button',{name:'Add covenant'}).isEnabled()
      : await link.getAttribute('href');
  }
  await page.goBack();
  await page.locator('[data-covex-document=readme] h1').waitFor();
  result.back = path(page);
  return result;
}

async function sandbox(page, negative) {
  await page.goto(site+'/sandbox'+(negative?'?claim=not-hex#claim':'?phase=logic'));
  const nav = page.locator('#build-desk nav[aria-label="Build workspace"]');
  await nav.first().waitFor();
  const result = {address:path(page), view:await page.locator('#build-desk').getAttribute('data-work-view'),
    disabled:await nav.getByRole('button',{name:'Review & Fund'}).isDisabled()};
  if (negative) result.error = await text(page.locator('[data-claim-first]').getByRole('alert'));
  else {
    const editor = page.getByTestId('build-editor-input').first();
    await editor.waitFor();
    result.editable = await editor.isEditable();
    result.claims = await page.locator('[data-claim-first]').count();
  }
  return result;
}

// Synthetic script addresses with repeated-byte payloads 10, 11 and 12.
// Use literal fixtures so the address decoder cannot define its own input.
const owner = 'kaspa:pq9q5zs2pg9q5zs2pg9q5zs2pg9q5zs2pg9q5zs2pg9q5zs2pg9q5envr6366';
const scripts = ['kaspa:pq9skzctpv9skzctpv9skzctpv9skzctpv9skzctpv9skzctpv9sknjp25zz5',
  'kaspa:pqxqcrqvpsxqcrqvpsxqcrqvpsxqcrqvpsxqcrqvpsxqcrqvpsxqcumqfzsva'];

async function portfolio(page, negative, state) {
  await page.goto(site+'/address/'+encodeURIComponent(owner));
  const card = page.locator('.cv-public .pd-estimate');
  const refresh = card.getByRole('button',{name:'Refresh portfolio'});
  await refresh.waitFor();
  const result = {};
  if (negative) {
    const stamp = await card.locator('time').getAttribute('datetime');
    state.offline = true;
    await refresh.click();
    result.stale = (await text(card.getByRole('alert'))).includes('Stale balances. Refresh failed.');
    result.preserved = await card.locator('time').getAttribute('datetime')===stamp;
    result.old = await text(card.locator('strong'));
    result.empty = await page.getByTestId('address-empty').count();
    state.offline = false;
    state.updated = true;
    await card.getByRole('button',{name:'Retry'}).click();
    await expect(refresh).toBeEnabled();
    result.alerts = await card.getByRole('alert').count();
  } else {
    result.rows = await page.getByTestId('portfolio-list').locator('li').count();
    const search = page.getByRole('searchbox',{name:'Search covenants on this page'});
    await search.fill(transaction);
    await expect(page.getByTestId('portfolio-list').locator('li')).toHaveCount(1);
    result.filtered = await text(card.locator('strong'));
    await search.fill('');
  }
  await card.locator('summary').click();
  result.total = await text(card.locator('strong'));
  result.sompi = await text(card.locator('details bdi'));
  return result;
}

async function embed(page, negative) {
  await page.goto(site+'/embed-fixture');
  const frame = page.frameLocator('iframe[title="Covenant reader"]');
  const link = frame.getByRole('link',{name:'Open on Covex'});
  await link.waitFor();
  const widget = frame.locator('div.fixed.inset-0').filter({hasText:'Open on Covex'});
  const result = {target:await link.getAttribute('target'), rel:await link.getAttribute('rel'),
    address:await link.getAttribute('href'), controls:await widget.locator('button,input,form').count()};
  if (negative) {
    result.message = await text(widget.getByText('Could not load the covenant',{exact:true}));
    result.missing = await widget.getByText('Covenant not found',{exact:true}).count();
  } else {
    result.title = await text(widget.getByRole('heading',{level:1}));
    result.state = await text(widget.getByText('Unverified',{exact:true}));
    result.amount = await text(widget.getByText('Unknown',{exact:true}));
  }
  return result;
}

const actions = {'/treasury':treasury, '/activity':activity, '/developers':developers, '/recover':recover,
  '/address/:addr':portfolio, '/embed/covenant/:id':embed,
  '/studio/my-covenants':saved, '/studio/manage':manage, '/claim':claim, '/sandbox':sandbox,
  '/studio/games':legacy, '/studio/publish':legacy};

async function measure(browser, url, negative, challenge) {
  const context = await browser.newContext({serviceWorkers:'block',reducedMotion:'reduce',
    viewport:{width:1360,height:840}, locale:'en-US'});
  const page = await context.newPage();
  const state = {failures:0, stats:0};
  const safety = {writes:0, walletRequests:0, dialogs:0, foreignReads:0};
  const errors = [];
  page.setDefaultTimeout(7500);
  page.on('pageerror',error=>errors.push(error.message));
  page.on('dialog',async dialog=>{ safety.dialogs++; await dialog.dismiss(); });
  try {
    await context.routeWebSocket('**/*',socket=>socket.close());
    await context.route('**/*',route=>{
      const req = route.request();
      const {pathname,origin} = new URL(req.url());
      if (req.method()!=='GET') { safety.writes++; return route.abort(); }
      if (origin.startsWith('https://wallet.') || pathname.startsWith('/wallet/')) safety.walletRequests++;
      if (origin!==site) { safety.foreignReads++; return route.abort(); }
      if (state.unavailable && pathname.startsWith('/assets/'+state.unavailable+'-') && pathname.endsWith('.js')) {
        state.failures++;
        return route.fulfill({status:503,body:'Unavailable'});
      }
      const unavailable = () => route.fulfill({status:503,json:{}});
      const json = body => route.fulfill({json:body});
      if (url==='/address/:addr') {
        if (decodeURIComponent(pathname)==='/api/address/'+owner) {
          if (state.offline) return unavailable();
          const covenants = scripts.map((address,i)=>({address,network:'mainnet',creator_addr:owner,
            tx_id:i===0 ? transaction : 'ad'.repeat(32), funding_state:'funded',balance_checked_at:1780000000,
            current_balance_kas:i===0?'1.00000003':state.updated?'0.00000002':'0.00000001'}));
          return json({address:owner, offset:0, total_covenants:2, covenants});
        }
        if (pathname==='/api/events') return json({address:owner,events:[]});
      }
      if (url==='/embed/covenant/:id') {
        if (pathname==='/embed-fixture') return route.fulfill({contentType:'text/html',
          body:'<iframe title="Covenant reader" width="420" height="640" src="/embed/covenant/'+transaction+'?theme=light"></iframe>'});
        if (pathname==='/api/covenants/'+transaction) return negative ? unavailable() : json({
          covenant:{name:'North Pier',tx_id:transaction,network:'mainnet',funding_state:'unverified'}});
      }
      if (url==='/treasury' && /^\/api\/(balance\/|events$|stats$)/.test(pathname)) {
        if (new URL(req.url()).searchParams.get('network')!=='mainnet') return unavailable();
        if (negative) return unavailable();
        if (pathname.startsWith('/api/balance/')) {
          // Mirror read_balance's u64 token before any browser-side number conversion.
          const address = challenge==='wrongAddress' ? 'different-address' : decodeURIComponent(pathname.slice(13));
          const network = challenge==='wrongNetwork' ? 'other' : 'mainnet';
          const token = challenge==='large' ? '9007199254740993' : challenge==='fractional' ? '12345678901.5' : '12345678901';
          const body = '{"address":'+JSON.stringify(address)+',"network":'+JSON.stringify(network)+',"balance":'+token+'}';
          return route.fulfill({contentType:'application/json',body});
        }
        if (pathname==='/api/stats' && challenge==='failedStats') {
          return route.fulfill({status:500,json:{summary:{treasury_inflow_kas:300.00000001}}});
        }
        if (pathname==='/api/stats' && challenge==='foreignStats') {
          return json({network:'other',summary:{treasury_inflow_sompi:'12345678901'}});
        }
        if (pathname==='/api/stats' && challenge==='exact') {
          return json({network:'mainnet',summary:{treasury_inflow_sompi:'9007199254740993',treasury_inflow_kas:90071992.55}});
        }
        if (pathname==='/api/events' && challenge==='exact') return json({events:[
          {id:1,covenant_id:transaction,network:'mainnet',event_type:'tier_upgraded',amount_sompi:'9007199254740993',
            amount_kaspa:90071992.54740992,detail:'PRO',timestamp:1700000000},
        ]});
        if (pathname==='/api/events') return json({events:[
          {id:1,covenant_id:transaction,event_type:'tier_upgraded',amount_kaspa:200.00000001,detail:'PRO',timestamp:1700000000},
          {id:2,covenant_id:'00'.repeat(32),event_type:'unrelated',amount_kaspa:100,detail:'other',timestamp:1700000001},
        ]});
      }
      if (pathname==='/api/stats' && (url==='/developers' || (url==='/treasury' && !negative))) {
        state.stats++;
        return json({summary:{treasury_inflow_kas:state.stats===1 ? 300.00000001 : 300.00000002}});
      }
      if (/^\/(?:api|wallet|dag|ws)(?:\/|$)/.test(pathname)) return unavailable();
      let file = resolve(root,'.'+pathname);
      if (req.isNavigationRequest()) {
        const shell = resolve(file,'index.html');
        file = existsSync(shell) ? shell : resolve(root,'index.html');
      }
      if (!existsSync(file)||!realpathSync(file).startsWith(root+sep)||!statSync(file).isFile()) return route.fulfill({status:404});
      return route.fulfill({path:file});
    });
    const run = actions[url];
    const data = run ? await run(page,negative,state,url) : await article(page,url,negative,state);
    safety.accepted = await page.evaluate(()=>localStorage.getItem('covex_terms_accepted'));
    safety.dialogs += await page.locator('dialog[open], [role=dialog]:visible').count();
    assert.equal(context.pages().length,1);
    assert.deepEqual(errors,[]);
    return {...data,...safety};
  } finally { await context.close(); }
}

const challenges = process.argv[3]==='--treasury-boundaries';
assert.ok(challenges || process.argv[3]===undefined, 'unknown observation mode');
const browser = await chromium.launch();
const result = {};
try {
  if (challenges) {
    for (const key of ['large','wrongAddress','wrongNetwork','fractional','failedStats','exact','foreignStats']) {
      result[key] = await measure(browser,'/treasury',false,key);
    }
  } else for (const url of Object.keys({...documents,...actions})) {
    const cases = result['route:'+url] = {};
    for (const name of ['positive','negative']) {
      try { cases[name] = await measure(browser,url,name==='negative'); }
      catch (error) {
        console.error(url, name, error);
        cases[name] = {failed:true};
      }
    }
  }
} finally { await browser.close(); }
process.stdout.write(JSON.stringify(result));
