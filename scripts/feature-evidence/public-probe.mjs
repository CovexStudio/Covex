// One throwaway profile per case. Emit measurements, never an approval.
import assert from 'node:assert/strict';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { networkInterfaces } from 'node:os';
import { resolve, sep } from 'node:path';

assert.deepEqual(Object.keys(networkInterfaces()), ['lo'], 'Require loopback-only network namespace');
const { chromium, expect } = createRequire(new URL('../../frontend/package.json', import.meta.url))('@playwright/test');
const root = realpathSync(process.argv[2]);
const site = 'https://covex.invalid';
const path = page => page.url().slice(site.length);
const savedKey = 'covex.saved-events.v1.mainnet';

// PriceEvent directory reads only. One residual refund, one spent listing,
// one unreadable balance. Record amounts as decimal strings throughout.
function listings() {
  const fields = ['receipt_template', 'phase', 'total_h', 'total_b', 'n_h', 'n_b', 'claimed', 'prop_side', 'prop_ts']
    .map((name, i) => ({ name, type: i ? { kind:'int' } : { kind:'bytes', len:32 } }));
  // One 32-byte receipt template followed by eight fixed script-number pushes.
  const state = '20' + '00'.repeat(32) + [4,100,0,1,0,0,-1,0].map(value=>{
    const magnitude = Buffer.alloc(8);
    magnitude.writeBigUInt64LE(BigInt(Math.abs(value)));
    if (value<0) magnitude[7] |= 0x80;
    return '08'+magnitude.toString('hex');
  }).join('');
  const projects = ['Remaining refund', 'Fully spent', 'Unknown balance'].map((name, i) => {
    const id = String(i+1).repeat(64);
    return { id, created_at:1700000000+i, owner_address:'synthetic-'+i,
      record:{ name, kind:{action:'Join'}, roots:[{contract:'PriceEvent', covenant_id:id}] },
      compiled:{ PriceEvent:{ source_sha256:'95417563d93413f88903bd0720282be4161e4d3735e89847513d301fde346225',
        state_len:105, state_fields:fields } } };
  });
  const instances = Object.fromEntries(projects.map(({id},i) => [id, {
    ok:true, project:id, instances:[{ project_id:id, contract:'PriceEvent', covenant_id:id, state_hex:state,
      txid:id, index:0, value:i===2 ? null : '100000003', unspent:i!==1 }],
    children:{ complete:true, checked_at:Math.floor(Date.now()/1000), coins:[], count:0, sompi:'0' },
  }]));
  const id = projects[1].id;
  return { ok:true, projects, instances, removed:{success:true, complete:true, removed:[{source:'studio', id, ids:[id]}]} };
}

async function home(page, negative) {
  await page.goto(site+'/');
  const nav = page.getByRole('navigation', {name:'Project shortcuts'});
  const target = nav.locator(negative ? 'a[href="/studio?import=1"]' : 'a[href="/explore"]');
  await target.waitFor();
  const result = {};
  if (negative) {
    await target.press('Enter');
    const dialog = page.getByRole('dialog',{name:'Import project'});
    await dialog.locator('input[type=file]').setInputFiles({
      name:'broken.json', mimeType:'application/json', buffer:Buffer.from('{')
    });
    await dialog.getByRole('button',{name:'Import copy'}).click();
    result.alert = await dialog.getByRole('alert').innerText();
    await page.keyboard.press('Escape');
  } else {
    result.links = await nav.locator('a').evaluateAll(nodes=>nodes.map(node=>node.getAttribute('href')));
    await nav.locator('a[href="#explorer-results"]').press('Enter');
    await expect(page.locator('#explorer-results')).toBeFocused();
    result.focus = await page.evaluate(()=>document.activeElement.id);
    await expect(page.getByRole('searchbox').first()).toBeInViewport();
    await target.click();
    await page.locator('.ev-directory[aria-label="Public listings"]').waitFor();
    result.directory = path(page);
    await page.goBack();
  }
  await expect(target).toBeFocused();
  await expect(target).toBeInViewport();
  return {...result, back:path(page), focusAfter:await page.evaluate(()=>document.activeElement.getAttribute('href'))};
}

const recordId='7b'.repeat(32);

async function shortHome(page,negative) {
  const suffix=negative?'?next=https%3A%2F%2Foutside.invalid#unknown':'?view=recent#explorer-results';
  await page.goto(site+'/c'+suffix);
  if(!negative){
    await page.locator('.ev-directory[aria-label="Public listings"]').waitFor();
    return {destination:path(page),search:await page.getByRole('searchbox').first().isVisible(),
      controls:await page.locator('[data-covex-details-control]:visible').count()};
  }
  const shortcuts=page.getByRole('navigation',{name:'Project shortcuts'});
  const link=shortcuts.locator('a[href="#explorer-results"]');
  await link.waitFor();
  const destination=path(page);
  await link.press('Enter');
  await expect(page.locator('#explorer-results')).toBeFocused();
  return {destination,focus:await page.evaluate(()=>document.activeElement.id),
    controls:await page.locator('[data-covex-details-control]:visible').count()};
}

async function buildLink(page,negative,legacy=false) {
  const field=page.getByTestId('build-claim-input');
  const lookups=[];
  page.on('request',req=>{
    const url=new URL(req.url());
    if(url.pathname==='/api/claim/lookup'||url.pathname==='/api/covenants/'+recordId)lookups.push(url.pathname);
  });
  if(legacy){
    await page.goto(site+'/deploy?claim='+recordId.toUpperCase()+(negative?'0':''));
  }else{
    await page.goto(site+'/build#claim');
    await field.fill(negative?'kaspatest:invalid':recordId);
    await field.press('Enter');
  }
  const desk=page.locator('#build-desk');
  await desk.waitFor();
  await page.waitForURL(url=>url.pathname==='/build');
  const result={destination:path(page)};
  if(!legacy||!negative){
    const alert=page.locator('.cl-find').getByRole('alert');
    await alert.waitFor();
    result.input=await field.inputValue();
    result.message=await alert.innerText();
    await field.fill('');
    await expect(alert).toHaveCount(0);
    result.reset=await page.getByRole('button',{name:'Find it',exact:true}).isDisabled();
  }
  const fund=page.locator('nav[aria-label="Build workspace"]').getByRole('button',{name:'Review & Fund'});
  return {...result,lookups,claim:await field.count(),sign:await page.getByTestId('build-claim-sign').count(),
    disabled:await fund.isDisabled(),controls:await page.locator('[data-covex-details-control]:visible').count()};
}

async function covenantLink(page,negative,mode){
  const record={tx_id:recordId,name:'Field trip',network:'mainnet',covenant_type:'P2SH',creator_addr:'fixture',
    current_balance_kas:1.12345678,funding_state:'funded',balance_checked_at:1800000000,timestamp:1800000000};
  const endpoint=site+'/api/covenants/'+recordId;
  const destination='/covenant/'+recordId;
  let state=negative?'mismatch':mode==='fix'?'missing':'ready';
  const reads=[];
  await page.route(endpoint,route=>{
    if(route.request().method()!=='GET')return route.fallback();
    reads.push(state);
    if(state==='missing')return route.fulfill({status:404,json:{}});
    const covenant=state==='ready'?record:{...record,tx_id:'8b'.repeat(32),current_balance_kas:9.12};
    return route.fulfill({json:{success:true,covenant}});
  });
  await page.route(site+'/api/terminal-config/'+recordId,route=>route.request().method()==='GET'?
    route.fulfill({json:{success:true,config:{},revision:0}}):route.fallback());
  await page.goto(site+destination+(mode?'/'+mode:''));
  const view=mode?page.getByRole('region',{name:'Open the Studio'}):page.locator('[data-covenant-audit="banner"]');
  let failure=null;
  if(state!=='ready'){
    const heading=page.getByRole('heading',{name:negative?'Covenant could not be loaded':'Covenant not found'});
    await heading.waitFor();
    failure=await heading.innerText();
    await expect(view).toHaveCount(0);
    await expect(page.getByText(/9\.12 KAS/)).toHaveCount(0);
    state='ready';
    await page.getByRole('button',{name:'Try again'}).click();
  }
  await view.waitFor();
  if(mode)await expect(view).toContainText('1.12345678 KAS');
  const target=page.locator('[data-covex-details-control]:visible');
  await target.click();
  const dialog=page.getByRole('dialog',{name:'Details',exact:true});
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(target).toBeFocused();
  return {destination:path(page),failure,reads:[...new Set(reads)],controls:await target.count(),restored:await view.isVisible()};
}

async function studioLink(page, negative) {
  const id='7a'.repeat(32);
  const address='/studio/'+(negative?id+'0':'0X'+id.toUpperCase());
  const reads=[];
  page.on('request',req=>{
    if(new URL(req.url()).pathname.includes('/api/')&&req.url().toLowerCase().includes(id))reads.push(req.method());
  });
  await page.goto(site+address);
  const title=page.getByRole('heading',{name:negative?'Invalid covenant link':'Covenant could not be loaded'});
  await title.waitFor();
  const target=page.locator('[data-covex-details-control]:visible');
  await target.click();
  const dialog=page.getByRole('dialog',{name:'Details',exact:true});
  await expect(dialog).toBeVisible();
  const invalid=await dialog.getByRole('heading',{name:'Studio link'}).count();
  await page.keyboard.press('Escape');
  await expect(target).toBeFocused();
  const location=path(page);
  const retry=await page.getByRole('button',{name:'Try again'}).count();
  if(negative){
    await page.getByRole('link',{name:'Open Studio',exact:true}).click();
    await page.locator('#ide-picker-title').waitFor();
  }
  return {location,invalid,retry,lookedUp:reads.length>0,after:path(page),controls:await target.count()};
}

async function studio(page, negative) {
  await page.goto(site+'/studio');
  const add = page.getByRole('button',{name:'Add covenant'});
  await add.click();
  const dialog = page.getByRole('dialog',{name:'Add covenant'});
  if (negative) {
    const field = dialog.getByLabel('Covenant ID');
    await field.fill('a'.repeat(63));
    await field.press('Enter');
    const alert = await dialog.getByRole('alert').innerText();
    const invalid = await field.getAttribute('aria-invalid');
    await dialog.getByRole('button',{name:'Close'}).click();
    await expect(add).toBeFocused();
    return {alert, invalid, address:path(page), picker:await page.locator('#ide-picker-title').isVisible()};
  }
  await dialog.getByRole('link',{name:'Claim a covenant built elsewhere'}).click();
  const claim = page.locator('[data-claim-first] [data-testid=build-claim-input]');
  await claim.waitFor();
  const fund = page.locator('nav[aria-label="Build workspace"]').getByRole('button',{name:'Review & Fund'});
  const lookup = {address:path(page), empty:await claim.inputValue(), editable:await claim.isEditable(),
    fundingDisabled:await fund.isDisabled(), workspace:await page.locator('#build-desk').getAttribute('data-work-view')};
  await page.goBack();
  await page.locator('#ide-picker-title').waitFor();
  return {...lookup, back:path(page)};
}

async function roadmap(page, negative) {
  if (negative) await page.addInitScript(()=>{
    localStorage.setItem('covex.vprog.settlement','enabled');
    localStorage.setItem('covex.opcodes','["OpFieldDefine"]');
  });
  await page.goto(site+'/roadmap'+(negative?'?opcode=OpFieldDefine&opcode=OpSphincs&enabled=1&roadmapGrant=15#opcodes':''));
  const article = page.getByTestId('covex-roadmap');
  const research = article.locator('[aria-labelledby="opcodes"]');
  const select = research.locator('select');
  const result = {};
  if (!negative) {
    await select.selectOption('OpFieldDefine');
    await expect(select).toHaveValue('OpFieldDefine');
    result.selected = path(page);
    await research.getByText('Inspect the released byte').click();
    const row = page.locator('#op-OpUnknown229');
    result.released = await row.locator('[data-research-only]').getAttribute('data-research-only');
    await row.getByRole('link',{name:'Read the roadmap'}).click();
    await expect(article.locator('#opcodes')).toBeFocused();
    await page.reload();
    await expect(select).toHaveValue('OpFieldDefine');
    result.restored = path(page);
    await select.selectOption('OpSphincs');
    await expect(select).toHaveValue('OpSphincs');
    await select.selectOption('OpFieldDefine');
    await expect(select).toHaveValue('OpFieldDefine');
    result.reselected = path(page);
  }
  result.selection = await select.inputValue();
  result.byte = await research.locator('[data-research-only]').getAttribute('data-research-only');
  result.unavailable = (await research.innerText()).includes('unavailable for spending');
  result.controls = await article.locator('button, form, [contenteditable=true], a[href*="vprog="]').count();
  if (negative) {
    await page.goto(site+'/studio?vprog=treasury');
    await page.locator('#bigger-picture').waitFor();
    result.retired = path(page);
    result.workspace = await page.getByTestId('vprog-workspace').count();
  }
  return result;
}

async function ranking(page) {
  const details = page.locator('details.ev-dir-order');
  await details.getByText('Listing status and ranking').click();
  const text = await details.innerText();
  return {open:await details.evaluate(node=>node.open), warning:text.includes('A paid position does not verify an event.')};
}

async function explore(page, negative) {
  if (negative) await page.addInitScript(key=>{
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function(name, value) {
      if (name===key) throw new DOMException('Quota','QuotaExceededError');
      return original.call(this,name,value);
    };
  }, savedKey);
  await page.goto(site+'/explore');
  const cards = page.locator('.ev-dir-card');
  const mark = cards.locator('button.ev-bookmark');
  await mark.waitFor();
  const result = {ranking:await ranking(page)};
  const active = await cards.innerText();
  result.unknown = active.includes('Unknown balance') && active.includes('Balance unavailable');
  result.claimsZero = active.includes('0 KAS');
  result.action = await cards.locator('.cx-pact-main').innerText();
  await mark.click();
  if (negative) result.error = await page.locator('.ev-directory').getByRole('alert').innerText();
  else await expect(mark).toHaveAttribute('aria-pressed','true');
  result.saved = await mark.getAttribute('aria-pressed');
  await page.reload();
  await mark.waitFor();
  result.reopened = await mark.getAttribute('aria-pressed');
  result.records = await page.evaluate(key=>JSON.parse(localStorage.getItem(key)), savedKey);
  if (!negative) {
    await page.getByRole('group',{name:'Event status'}).getByRole('button',{name:'Ended',exact:true}).click();
    await cards.getByText('Balance details').click();
    const ended = await cards.innerText();
    result.refund = ended.includes('Remaining refund') && ended.includes('Refund phase') && ended.includes('Check your receipt');
    result.sompi = ended.match(/(\d+) sompi/)?.[1] ?? null;
    result.kas = await cards.locator('.ev-balance-detail bdi').innerText();
    result.spent = await page.getByText('Fully spent').count();
    result.endedAction = await cards.locator('.cx-pact-main').innerText();
  }
  return result;
}

async function pricing(page, negative) {
  await page.goto(site+'/pricing');
  const max = page.locator('[data-cx-tier="MAX"]');
  const paid = max.getByRole('button');
  if (negative) await page.getByRole('button',{name:'Refresh prices'}).waitFor();
  else await expect(paid).toBeEnabled();
  await page.getByRole('navigation',{name:'Jump to a plan'}).getByText('MAX').click();
  await expect(max).toBeFocused();
  await page.getByText('Calculate storage').click();
  const result = page.locator('.cxu-finder-result');
  const size = page.getByLabel('New event size in MB');
  const used = page.getByLabel('Already stored in wallet in MB');
  await size.fill('5');
  await used.fill('0');
  const exact = await result.locator('strong').innerText();
  await used.fill('0.000001');
  const next = await result.locator('strong').innerText();
  const observed = {exact,next, finderActions:await result.locator('button').count(),
    disabled:await paid.isDisabled(), freeEnabled:await page.locator('[data-cx-tier="FREE"] button').isEnabled()};
  if (negative) {
    await size.fill('5MB');
    observed.invalid = await result.innerText();
    observed.sizeInvalid = await size.getAttribute('aria-invalid');
    observed.usedInvalid = await used.getAttribute('aria-invalid');
    observed.help = await size.getAttribute('aria-describedby');
    await expect(page.locator('#storage-guidance')).toBeVisible();
    observed.invalidActions = await result.locator('button').count();
  } else {
    observed.amount = await max.locator('[data-plan-amount]').textContent();
    observed.manual = (await max.innerText()).includes('Manual renewal only');
    observed.window = (await max.innerText()).includes('one payment, 17 days');
    await used.fill('500');
    await page.locator('.cxu-finder input[type=file]').setInputFiles({
      name:'one.bin',mimeType:'application/octet-stream',buffer:Buffer.from([1])
    });
    await expect(size).toHaveValue('0.000001');
    observed.over = await result.locator('strong').innerText();
    observed.overActions = await result.locator('button').count();
  }
  return observed;
}

async function opcodes(page, negative) {
  await page.goto(site+'/opcodes');
  const directory = page.getByTestId('cookbook-opcodes');
  const search = directory.getByRole('searchbox');
  await search.fill('0xE5');
  const row = directory.locator('[data-opcode]');
  await expect(row).toHaveCount(1);
  const name = await row.getAttribute('data-opcode');
  if (negative) {
    const source = directory.getByLabel('Emitted in');
    await source.selectOption('build');
    const empty = directory.locator('.lx-empty');
    const message = await empty.locator('p').innerText();
    const matches = await row.count();
    await empty.getByRole('button',{name:'Clear the search'}).click();
    const reset = {search:await search.inputValue(), source:await source.inputValue()};
    await search.fill('0xE5');
    await expect(row).toHaveCount(1);
    return {name,message,matches,reset,restored:await row.getAttribute('data-opcode')};
  }
  await row.locator('.lx-op-hit').press('Enter');
  const reading = await row.locator('[data-research-only]').innerText();
  return {name, compiles:await row.getAttribute('data-compiles'), executes:await row.getAttribute('data-executes'),
    activeLinks:await row.locator('a[href^="/sandbox"], a[href^="/build"]').count(),
    unavailable:reading.includes('Invalid when executed.') && reading.includes('Research branch only'),
    back:await row.getByRole('link',{name:'Read the roadmap'}).getAttribute('href')};
}

async function probe(browser, run, negative) {
  const context = await browser.newContext({serviceWorkers:'block', reducedMotion:'reduce', viewport:{width:390,height:844}});
  const page = await context.newPage();
  const errors = [];
  const reads = {
    '/api/paid-status':{status:'free', highest_tier:null},
    '/api/explore/events':{events:[]},
    '/api/explore/bundle':listings(),
    '/api/covenants':{network:'mainnet', covenants:[], offset:0, total:0},
  };
  if (run===pricing) {
    reads['/api/tiers'] = {currency:'KAS', on_sale:true, tiers:[
      {name:'EXPLORER',currency:'KAS',price_kas:0},
      ...['BUILDER','PRO','MAX'].map((name,i)=>({name,currency:'KAS',
        price_kas_exact:String(100*(i+1))+'.00000001', price_sompi_exact:String(10000000000n*BigInt(i+1)+1n)})),
    ]};
    reads['/api/paid-status'] = {status:'free', highest_tier:negative?'PRO':null, validity_secs:1468800};
  }
  const safety = {writes:0, walletRequests:0, dialogs:0};
  page.setDefaultTimeout(7500);
  page.on('pageerror',err=>errors.push(err.message));
  page.on('dialog',async dialog=>{ safety.dialogs++; await dialog.dismiss(); });
  try {
    await context.routeWebSocket('**/*',socket=>socket.close());
    await context.route('**/*',route=>{
      const req = route.request();
      const {pathname,origin} = new URL(req.url());
      if (pathname.startsWith('/api/') && req.url().includes('a'.repeat(63))) errors.push('malformed ID lookup');
      if (req.method()!=='GET') { safety.writes++; return route.abort(); }
      if (origin.startsWith('https://wallet.') || pathname.startsWith('/wallet/')) safety.walletRequests++;
      if (origin!==site) return route.abort();
      if (Object.hasOwn(reads,pathname)) return route.fulfill({json:reads[pathname]});
      if (/^\/(?:api|wallet|dag|ws)(?:\/|$)/.test(pathname)) return route.fulfill({status:503,json:{}});
      let file = resolve(root,'.'+pathname);
      if (req.isNavigationRequest()) {
        const shell = resolve(file,'index.html');
        file = existsSync(shell) ? shell : resolve(root,'index.html');
      }
      if (!existsSync(file)||!realpathSync(file).startsWith(root+sep)||!statSync(file).isFile()) {
        return route.fulfill({status:404});
      }
      return route.fulfill({path:file});
    });
    const data = await run(page,negative);
    safety.dialogs += await page.locator('dialog[open], [role=dialog]:visible').count();
    assert.equal(context.pages().length,1);
    assert.deepEqual(errors,[]);
    return {...data,...safety};
  } finally { await context.close(); }
}

const browser = await chromium.launch();
const result = {};
try {
  for (const [url,run] of Object.entries({'/':home,'/studio':studio,'/explore':explore,'/roadmap':roadmap,
    '/pricing':pricing,'/opcodes':opcodes,'/studio/:id':studioLink,'/c':shortHome,
    '/build':buildLink,'/deploy':(page,negative)=>buildLink(page,negative,true),
    '/covenant/:id':(page,negative)=>covenantLink(page,negative,''),
    '/covenant/:id/studio':(page,negative)=>covenantLink(page,negative,'studio'),
    '/covenant/:id/fix':(page,negative)=>covenantLink(page,negative,'fix')})) {
    const cases = result['route:'+url] = {};
    for (const name of ['positive','negative']) {
      try { cases[name] = await probe(browser,run,name==='negative'); }
      catch (error) {
        console.error(url, name, error);
        cases[name] = {failed:true};
      }
    }
  }
} finally { await browser.close(); }
process.stdout.write(JSON.stringify(result));
