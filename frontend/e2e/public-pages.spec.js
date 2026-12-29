import { test, site, expect } from './isolated.js';

const plans = ['BUILDER','PRO','MAX'];
const api = (page, days = 30) => Promise.all([
  page.route('**/api/tiers', r => r.fulfill({ json: {
    currency:'KAS', on_sale:true, tiers:[
      {name:'EXPLORER',currency:'KAS',price_kas:0},
      ...plans.map((name,i) => ({
        name,currency:'KAS',price_kas_exact:String(100*(i+1))+'.00000001',
        price_sompi_exact:String(10000000000*(i+1)+1),
      })),
    ],
  } })),
  page.route('**/api/paid-status?*',r=>r.fulfill({json:{status:'free',highest_tier:null,validity_secs:days*86400}})),
]);

for (const width of [320, 1440]) {
  test('OP3a public article, disclosure, hashes and the reading-only grant explanation at ' + width, async ({page}) => {
    await page.setViewportSize({width,height:844});
    await page.goto(site+'/roadmap');
    const article = page.getByTestId('covex-roadmap');
    await expect(article).toBeVisible();
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href',site+'/roadmap');
    await expect(page.locator('meta[property="og:title"]')).toHaveAttribute('content',/Roadmap/);
    await expect(page.locator('footer a[href="/roadmap"]')).toHaveCount(1);
    await expect(article.locator('ul,li,ol')).toHaveCount(0);
    await expect(article).not.toContainText(/[•●·]/u);
    await expect(article.locator('h2#bigger-picture')).toHaveText('Bigger picture');
    await expect(article.locator('input, button, form, a[href*="vprog="]')).toHaveCount(0);
    await page.goto(site+'/roadmap#treasury');
    await expect(page.locator('#treasury')).toBeInViewport();
    await page.reload();
    await expect(page.locator('#treasury')).toBeFocused();
    await expect(article).toContainText('a separate review before Covex enables it');
    const research = article.locator('[aria-labelledby="opcodes"]');
    for(let i=0;i<9;i++){
      await research.locator('select').selectOption({index:i});
      await expect(research.locator('[data-research-only]')).toHaveAttribute('data-research-only',['0xDB','0xDC','0xDD','0xE0','0xE1','0xE2','0xE3','0xE4','0xE5'][i]);
    }
    await research.getByText('Inspect the released byte').click();
    await expect(page.locator('#op-OpUnknown229')).toBeInViewport();
    await expect(page.locator('#op-OpUnknown229 [data-research-only]')).toBeVisible();
    await page.goBack();
    await expect(article).toBeVisible();
  });

  test('Pricing exact amount, manual renewal and file measurements at '+width, async ({page}) => {
    await page.setViewportSize({width,height:844});
    await api(page,17);
    await page.goto(site+'/pricing');
    const max = page.locator('[data-cx-tier="MAX"]');
    await expect(max).toContainText('Above PRO on Explore');
    await expect(max).toContainText('one payment, 17 days');
    await expect(max).toContainText('Manual renewal only');
    await expect(max).not.toContainText('30 days');
    await expect(max.getByRole('button')).toBeEnabled();
    const amount = max.locator('[data-plan-amount]');
    await expect(amount).toHaveText('300.00000001');
    expect(await amount.evaluate(el=>{const r=document.createRange();r.selectNodeContents(el);return r.getClientRects().length;})).toBe(1);
    if(width<640){
      await page.getByRole('navigation',{name:'Jump to a plan'}).getByText('MAX').click();
      await expect(max).toBeFocused();
      await expect(max).toBeInViewport();
    }
    await page.getByText('Calculate storage').click();
    const result = page.locator('.cxu-finder-result');
    const newSize = page.getByLabel('New event size in MB');
    await newSize.fill('5');
    await expect(result).toContainText('Free');
    await page.getByLabel('Already stored in wallet in MB').fill('0.000001');
    await expect(result).toContainText('Builder');
    await newSize.fill('5MB');
    await expect(result).toContainText('Enter both sizes');
    await page.getByLabel('Already stored in wallet in MB').fill('500');
    await page.locator('.cxu-finder input[type=file]').setInputFiles({name:'one.bin',mimeType:'application/octet-stream',buffer:Buffer.from([1])});
    await expect(result).toContainText('Exceeds');
    await expect(newSize).toHaveValue('0.000001');
  });
}

test('Quoted amount never opens payment without a known duration',async({page})=>{
  await api(page,0);
  await page.goto(site+'/pricing');
  await expect(page.locator('[data-cx-tier="PRO"] button')).toBeDisabled();
  await expect(page.locator('[data-cx-tier="PRO"] button')).toHaveText('Duration unavailable');
  await page.getByLabel('New event size in MB').fill('90');
  await expect(page.locator('.cxu-finder-result button')).toHaveCount(0);
});

for(const width of [390,1360]){
  test('OP3a research areas, shared selection and native entry points at '+width,async({page})=>{
    await page.setViewportSize({width,height:width===390?844:860});
    await page.goto(site+'/readme');
    if(width<768)await page.getByLabel('Open menu',{exact:true}).click();
    await page.getByRole('button',{name:'Docs',exact:true}).click();
    await page.locator('nav a[href="/roadmap"]:visible').first().click();
    const article=page.getByTestId('covex-roadmap');
    await expect(article.locator('h1')).toHaveText('What’s next for Covex');
    await expect(article.locator('header')).not.toContainText(/vProg|research/i);
    await expect(article.locator('header a,header button')).toHaveCount(0);
    const details=article.locator('details');
    await expect(details).toHaveJSProperty('open',false);
    await details.locator('summary').press('Enter');
    const areas=['foundation','scripting','architecture','studio','execution','adoption'];
    const copy=new Set();
    for(const id of areas){
      await details.locator('select').selectOption(id);
      const review=details.locator('[data-work-area="'+id+'"]');
      await expect(review).toBeVisible();
      await expect(review).toContainText('Next check for');
      await expect(review.getByText('Link to this area')).toHaveAttribute('href','/roadmap?area='+id+'#review');
      await expect(review.getByText(/Source reviewed/)).toHaveAttribute('href',/^https:\/\/github.com\/kaspanet\//);
      copy.add(await review.innerText());
    }
    expect(copy.size).toBe(6);
    await details.getByText('Link to this area').click();
    await page.reload();
    await expect(details.locator('select')).toHaveValue('adoption');
    await expect(details.locator('summary')).toBeFocused();
    await details.locator('summary').press('Space');
    await expect(details).toHaveJSProperty('open',false);
    for(const [path,link,target] of [['developers','/roadmap','h1'],['opcodes','/roadmap#opcodes','#opcodes'],['studio','/roadmap','h1']]){
      await page.goto(site+'/'+path);
      if (path==='studio') {
        const picker=page.getByTestId('ide-picker');
        await expect(picker).toBeVisible();
        await expect(picker.locator('a[href="/roadmap"]')).toHaveCount(0);
        if(width<768)await page.getByLabel('Open menu',{exact:true}).click();
        await page.getByRole('button',{name:'Docs',exact:true}).click();
        await expect(page.locator('nav a[href="/roadmap"]:visible')).toHaveCount(1);
      }
      await page.locator('a[href="'+link+'"]:visible').first().click();
      await expect(article.locator(target)).toBeInViewport();
      await page.goBack();
      await expect(page).toHaveURL(site+'/'+path);
    }
    await page.goto(site+'/readme');
    await page.locator('footer a[href="/roadmap"]').click();
    await expect(article).toBeVisible();
    for(const id of ['history','independence','proofs','treasury','mainnet','bigger-picture']){
      await page.goto(site+'/roadmap#'+id);
      await expect(article.locator('#'+id)).toBeInViewport();
      await expect(article.locator('#'+id)).toBeFocused();
    }
  });
}

test('OP3b forged availability and stale settings have no local authority',async({page})=>{
  await page.addInitScript(()=>{
    localStorage.setItem('covex.roadmap',JSON.stringify({enabled:true,policy_input:true}));
    localStorage.setItem('covex.vprog.settlement','enabled');
    localStorage.setItem('covex.opcodes','["OpSphincs"]');
  });
  await page.goto(site+'/roadmap?area=enabled&settlement=true#treasury');
  const article=page.getByTestId('covex-roadmap');
  await expect(article.getByRole('checkbox')).toHaveCount(0);
  await expect(article).toContainText('unavailable for spending');
  await expect(article).toContainText('Verifying the result, settling on mainnet and recovering funds independently remain open questions.');
  await expect(article.locator('button, form, [contenteditable=true]')).toHaveCount(0);
  await expect(article.locator('a[href*="vprog="]')).toHaveCount(0);
  await page.goto(site+'/studio?vprog=treasury');
  await expect(page).toHaveURL(site+'/roadmap#bigger-picture');
  await expect(page.getByRole('button',{name:/^(Deposit|Sign|Broadcast|Settle|Withdraw)$/})).toHaveCount(0);
});

for (const [url,selector] of [['/developers','.api-code'],['/opcodes','.lx-code-body']]) {
  test('Keyboard readers can scroll wide examples on '+url, async ({page})=>{
    await page.setViewportSize({width:320,height:780});
    await page.goto(site+url);
    const blocks = page.locator(selector);
    await blocks.first().waitFor();
    await page.evaluate(()=>document.fonts.ready);
    const index = await blocks.evaluateAll(items=>items.findIndex(el=>el.clientWidth && el.scrollWidth>el.clientWidth+4));
    expect(index).toBeGreaterThanOrEqual(0);
    const code = blocks.nth(index);
    await expect(code).toHaveAttribute('tabindex','0');
    await expect(code).toHaveAccessibleName(/.+/);
    await code.focus();
    await page.keyboard.press('ArrowRight');
    await expect.poll(()=>code.evaluate(el=>el.scrollLeft)).toBeGreaterThan(0);
    await page.keyboard.press('Tab');
    await expect(code).not.toBeFocused();
    await page.setViewportSize({width:1440,height:960});
    await expect.poll(()=>code.evaluate(el=>el.tabIndex===(el.scrollWidth>el.clientWidth||el.scrollHeight>el.clientHeight?0:-1))).toBe(true);
  });
}

test('legacy claim links open the working lookup before the editor', async ({page}) => {
  await page.setViewportSize({width: 360, height: 740});
  for (const path of ['/claim','/markets/retired','/raffle/retired','/raffle-king','/sandbox#claim','/build#claim']) {
    await page.goto('about:blank');
    await page.goto(site + path);
    await expect(page).toHaveURL(site + '/build#claim');
    const lookup = page.locator('[data-claim-first]').getByTestId('build-claim-input');
    await expect(lookup).toBeVisible();
    await expect(lookup).toBeInViewport();
    await expect(lookup).toHaveValue('');
    await lookup.fill('example');
    await expect(lookup).toHaveValue('example');
  }
  await page.goto(site + '/build');
  await expect(page.locator('[data-claim-first]')).toHaveCount(0);
});

for (const width of [390,1360]) {
  test('OP3a return to the same instruction without exposing offline choices at '+width, async ({page}) => {
    await page.setViewportSize({width, height:width===390?844:860});
    await page.goto(site+'/roadmap?area=execution&opcode=OpFieldSub#opcodes');
    const article=page.getByTestId('covex-roadmap');
    const research=article.locator('[aria-labelledby="opcodes"]');
    const instruction=research.locator('select');
    const review=article.locator('details');
    const votes=article.getByRole('checkbox');
    await expect(instruction).toHaveValue('OpFieldSub');
    await expect(article.locator('#opcodes')).toBeFocused();
    await expect(review.locator('select')).toHaveValue('execution');
    await review.locator('select').selectOption('architecture');
    await instruction.selectOption('OpFieldDefine');
    await expect(instruction).toBeInViewport();
    await expect(page).toHaveURL(site+'/roadmap?area=execution&opcode=OpFieldDefine#opcodes');
    await expect(review.locator('select')).toHaveValue('architecture');
    await expect(votes).toHaveCount(0);
    await research.getByText('Inspect the released byte').click();
    const row=page.locator('#op-OpUnknown229');
    const backlink=row.getByRole('link',{name:'Read the roadmap'});
    await expect(row.locator('[data-research-only="0xE5"]')).toBeVisible();
    await expect(backlink).toHaveAttribute('href','/roadmap?opcode=OpFieldDefine#opcodes');
    await page.goBack();
    await expect(instruction).toHaveValue('OpFieldDefine');
    await expect(votes).toHaveCount(0);
    await expect(article.locator('a[href*="vprog="]')).toHaveCount(0);
    await research.getByText('Inspect the released byte').click();
    await backlink.click();
    await expect(instruction).toHaveValue('OpFieldDefine');
    await expect(article).not.toContainText(/Approved locally|Replay blocked/);
    await expect(article.locator('#opcodes')).toBeFocused();
    await page.reload();
    await expect(instruction).toHaveValue('OpFieldDefine');
    await page.goto(site+'/roadmap?opcode=OpFieldDefine&opcode=OpSphincs&enabled=1&roadmapGrant=15#opcodes');
    await expect(instruction).toHaveValue('OpSphincs');
    await expect(research).toContainText('unavailable for spending');
    await expect(article).not.toContainText(/Approved locally|Replay blocked/);
    await expect(article.locator('button, form')).toHaveCount(0);
  });
}

test('Pricing keeps the public duration while suppressing conflicting account evidence',async({page})=>{
  await api(page);
  let status={status:'unavailable',error:'missing address parameter',validity_secs:1468800};
  await page.route('**/api/paid-status?*',r=>r.fulfill({json:status}));
  await page.goto(site+'/pricing');
  const pro=page.locator('[data-cx-tier="PRO"] button');
  await expect(pro).toBeEnabled();
  await expect(page.locator('[data-cx-tier="PRO"]')).toContainText('one payment, 17 days');
  for(const body of [
    {status:'unavailable',error:'paid status is temporarily unavailable'},
    {status:'free',highest_tier:'PRO'},
    {status:'free',success:false},
    {status:'free',validity_secs:true},
  ]){
    status={validity_secs:1468800,...body};
    await page.reload();
    await expect(page.getByRole('button',{name:'Refresh prices'})).toBeVisible();
    await expect(pro).toBeDisabled();
    await expect(page.locator('[data-cx-tier="FREE"] button')).toBeEnabled();
    await page.getByLabel('New event size in MB').fill('90');
    await expect(page.locator('.cxu-finder-result button')).toHaveCount(0);
  }
});

test('Pricing rechecks the exact plan and benefit window after legal acceptance',async({page})=>{
  const offer={currency:'KAS',on_sale:true,tiers:[
    {name:'EXPLORER',currency:'KAS',price_kas:0},
    ...plans.map((name,i)=>({name,currency:'KAS',price_kas:100*(i+1)})),
  ]};
  const status={status:'unavailable',error:'missing address parameter',validity_secs:1468800};
  await page.route('**/api/tiers',r=>r.fulfill({json:offer}));
  await page.route('**/api/paid-status?*',r=>r.fulfill({json:status}));
  await page.goto(site+'/pricing');
  const pro=page.locator('[data-cx-tier="PRO"] button');
  await expect(pro).toHaveText('Pay 200 KAS');
  await pro.click();
  const accept=page.getByRole('button',{name:'Continue to Covex'});
  await expect(accept).toBeVisible();
  offer.tiers[2].price_kas=201;
  await accept.click();
  await expect(pro).toHaveText('Pay 201 KAS');
  await expect(page.locator('.tps-title')).toHaveCount(0);
  status.validity_secs=1555200;
  await pro.click();
  await expect(page.locator('[data-cx-tier="PRO"]')).toContainText('one payment, 18 days');
  await expect(page.locator('.tps-title')).toHaveCount(0);
  await pro.click();
  await expect(page.locator('.tps-title')).toBeVisible();
  await expect(page.locator('.tps-summary-wrap')).toContainText('201 KAS');
});

test('Pricing describes an estimate and shared storage without an unlimited hosting promise',async({page})=>{
  await api(page);
  await page.goto(site+'/pricing');
  const pricing=page.locator('.cx-plans');
  await expect(pricing).not.toContainText('unlimited live events');
  await expect(pricing.locator('.lede')).toContainText('Studio');
  await expect(pricing.locator('.lede')).toContainText('Explore');
  await expect(pricing.locator('.cxu-finder')).toContainText(/estimate/i);
  await expect(pricing.locator('.cxu-finder')).toContainText(/identical.*once/i);
});

test('Pricing retires a stale exchange rate during delayed acceptance without changing the verifier window',async({page})=>{
  const now=1800000000;
  await page.clock.install({time:new Date(now*1000)});
  const offer={currency:'EUR',on_sale:true,quote_valid_until:now+1800,
    rate:{status:'fresh',stale:false,fetched_at:now-1700,eur_per_kas:0.05,source:'local'},
    tiers:[
      {name:'EXPLORER',currency:'EUR',price_kas:0},
      ...plans.map((name,i)=>({name,currency:'EUR',price_kas:100*(i+1),price_eur:5*(i+1)})),
    ],
  };
  await page.route('**/api/tiers',r=>r.fulfill({json:offer}));
  await page.route('**/api/paid-status?*',r=>r.fulfill({json:{status:'free',validity_secs:1468800}}));
  await page.goto(site+'/pricing');
  const pro=page.locator('[data-cx-tier="PRO"] button');
  await expect(pro).toHaveText('Pay 200 KAS');
  await pro.click();
  const accept=page.getByRole('button',{name:'Continue to Covex'});
  await expect(accept).toBeVisible();
  offer.rate.fetched_at=now+110;
  offer.rate.eur_per_kas=0.1;
  offer.tiers[2].price_kas=100;
  await page.clock.fastForward(120000);
  await expect(pro).toHaveText('Pay 100 KAS');
  await accept.click();
  await expect(page.getByText(/Review the current details before continuing/).first()).toBeVisible();
  await expect(page.locator('.tps-title')).toHaveCount(0);
  await pro.click();
  await expect(page.locator('.tps-summary-wrap')).toContainText('100 KAS');
  const until=new Date(offer.quote_valid_until*1000).toISOString().slice(11,16);
  await expect(page.locator('.tps-summary-wrap')).toContainText(until+' UTC');
});

test('OP3a same-page Back and Forward restore each comparison without a grant interface', async ({page}) => {
  await page.setViewportSize({width:320, height:800});
  await page.goto(site+'/roadmap?area=execution&opcode=OpFieldSub#opcodes');
  const article = page.getByTestId('covex-roadmap');
  const instruction = article.getByLabel('Explore a proposed instruction');
  const area = article.getByLabel('Area of work');
  const link = article.getByRole('link', {name:'Link to this area'});
  await expect(article.locator('input,button,form')).toHaveCount(0);
  await area.selectOption('architecture');
  const shared = await link.getAttribute('href');
  await link.click();
  await expect(area).toHaveValue('architecture');
  await instruction.selectOption('OpFieldDefine');
  await expect(article.locator('input,button,form')).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(site+'/roadmap?area=execution&opcode=OpFieldSub#opcodes');
  await expect(instruction).toHaveValue('OpFieldSub');
  await expect(article.locator('input,button,form')).toHaveCount(0);
  await page.goForward();
  await expect(instruction).toHaveValue('OpFieldDefine');
  await expect(area).toHaveValue('architecture');
  await expect(article.locator('input,button,form')).toHaveCount(0);
  expect(shared).toBe('/roadmap?area=architecture&opcode=OpFieldSub#review');
  await page.goto(site + shared);
  await expect(area).toHaveValue('architecture');
  await expect(instruction).toHaveValue('OpFieldSub');
  await expect(article.locator('input,button,form')).toHaveCount(0);
});

test('Atlas restores repeated chip targets, keeps compact rows reachable and labels the rendered count', async ({page}) => {
  await page.setViewportSize({width:320,height:720});
  await page.goto(site + '/opcodes#op-OpCheckSig');
  const row = page.locator('#op-OpCheckSig');
  const button = row.locator('.lx-op-hit');
  const chip = page.locator('.lx-op-chip[href="#op-OpCheckSig"]').first();
  const search = page.locator('.lx-search input');
  const count = page.locator('.lx-rail-count');
  await expect(button).toHaveAttribute('aria-expanded','true');
  await button.click();
  await expect(button).toHaveAttribute('aria-expanded','false');
  await chip.click();
  await expect(button).toHaveAttribute('aria-expanded','true');
  await expect(button).toBeFocused();
  await expect(button).toBeInViewport();
  await search.fill('0xa6');
  await expect(row).toHaveCount(0);
  await expect(count).toHaveText('1 of 256 shown');
  await chip.click();
  await expect(search).toHaveValue('');
  await expect(button).toBeFocused();
  await expect(button).toHaveAttribute('aria-expanded','true');
  await expect(count).toHaveText((await page.locator('.lx-op-hit').count())+' of 256 shown');

  const deep = page.locator('#op-OpData70 .lx-op-hit');
  await search.fill('OpData70');
  await deep.click();
  await search.press('Escape');
  await expect(deep).toHaveAttribute('aria-expanded','true');
  await deep.focus();
  await page.keyboard.press('Enter');
  await expect(deep).toHaveAttribute('aria-expanded','false');
  await expect(deep).toBeFocused();

  // A fresh navigation must restore the deep link without help from the search.
  await page.goto(site + '/opcodes#op-OpData70');
  await page.reload();
  await expect(deep).toHaveAttribute('aria-expanded','true');
  await expect(deep).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(deep).toHaveAttribute('aria-expanded','false');
  await expect(deep).toBeFocused();
  await expect(deep).toBeInViewport();
  await page.locator('.lx-group-more button').click();
  await expect(count).toHaveText('256 of 256 shown');
  await expect(page.locator('.lx-op-hit')).toHaveCount(256);
  const clipped = () => page.locator('.lx-op-name').evaluateAll(names =>
    names.filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.textContent));
  await page.evaluate(() => document.fonts.ready);
  expect(await clipped()).toEqual([]);
  await page.setViewportSize({width:1360,height:940});
  expect(await clipped()).toEqual([]);
});

test('Build links expose missing rule values without accepting placeholders or replacing a draft', async ({page}) => {
  await page.setViewportSize({width:390,height:844});
  const editor = page.locator('textarea').first();
  const required = page.locator('#add-a-rule .rule-required');
  const field = required.locator('input');
  const add = required.getByRole('button',{name:'Add to the script'});
  const data = 'ab'.repeat(32);
  for (const id of ['blake2b','sha256','blake3','known-bytes']) {
    await page.goto(site + '/build?rule=' + id + '&image=' + data);
    await expect(field).toBeVisible();
    await expect(field).toBeInViewport();
    await expect(field).toHaveValue('');
    await expect(required).toContainText(id === 'known-bytes' ? 'Public bytes' : 'Hash image');
    await expect(editor).toHaveValue('');
  }
  // The desk's light text on a mint background fell to 1.34:1.
  await expect(add).toBeEnabled();
  await expect(add).toHaveCSS('background-color','rgb(73, 234, 203)');
  await expect(add).toHaveCSS('color','rgb(4, 18, 14)');
  await field.fill('1'.repeat(64));
  await field.press('Tab');
  await expect(add).toBeFocused();
  await expect(add).toHaveCSS('outline-style','solid');
  await expect(add).toHaveCSS('color','rgb(4, 18, 14)');
  await add.click();
  await expect(required.getByRole('alert')).toBeVisible();
  await expect(editor).toHaveValue('');
  await field.fill(data);
  await add.click();
  await expect(editor).toHaveValue(/shown == byte\[32\]/);
  const own = '// local work\n' + await editor.inputValue();
  await editor.fill(own);
  await expect.poll(() => page.evaluate(() => JSON.parse(sessionStorage.getItem('covex.sandbox.draft.v1'))?.source)).toBe(own);
  for (const id of ['signature','sha256']) {
    await page.goto(site + '/build?rule=' + id);
    await expect(editor).toHaveValue(own);
    await expect(required).toHaveCount(0);
  }
});

test('Build navigation seeds once and leaves the keyboard editor under creator control', async ({page}) => {
  await page.setViewportSize({width:320,height:720});
  const source = page.getByTestId('build-editor-input');
  await page.goto(site + '/build?phase=logic&rule=age');
  await expect(source).toHaveValue(/this\.ageDaa/);
  await source.focus();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('Backspace');
  await expect(source).toHaveValue('');
  await expect(source).toBeFocused();
  await page.keyboard.type('// first keystrokes');
  await expect(source).toHaveValue('// first keystrokes');
  await expect.poll(() => page.evaluate(() => JSON.parse(sessionStorage.getItem('covex.sandbox.draft.v1'))?.source)).toBe('// first keystrokes');
  await page.goto(site + '/build?phase=logic&rule=signature');
  await expect(source).toHaveValue('// first keystrokes');
  await expect(page.locator('[data-added-rule]')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

async function measureAtWidth(page,width){
  await page.setViewportSize({width,height:844});
  // WebKit can report the new viewport one frame before applying its media queries.
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
}

test('Pricing aligns currency and duration across different exact KAS amounts',async({page})=>{
  const amounts=['100.00000001','250','184467440737.09551615'];
  const sompi=['10000000001','25000000000','18446744073709551615'];
  await api(page);
  await page.route('**/api/tiers',r=>r.fulfill({json:{
    currency:'KAS',on_sale:true,tiers:[
      {name:'EXPLORER',currency:'KAS',price_kas:0},
      ...plans.map((name,i)=>({name,currency:'KAS',price_kas_exact:amounts[i],price_sompi_exact:sompi[i]})),
    ],
  }}));
  await page.goto(site+'/pricing');
  const prices=page.locator('.pricing-tier-card [data-price-state]');
  await expect(prices.locator('[data-plan-amount]')).toHaveText(['0',...amounts]);
  await expect(prices.last()).toContainText('one payment, 30 days');
  await page.evaluate(()=>document.fonts.ready);
  for(const width of [1360,1056,640,320]){
    await measureAtWidth(page,width);
    const rows=await prices.evaluateAll(items=>items.map(el=>{
      const amount=el.querySelector('[data-plan-amount]');
      const unit=amount.nextElementSibling;
      const duration=el.lastElementChild;
      return {
        top:el.closest('.pricing-tier-card').getBoundingClientRect().top,
        unit:unit.getBoundingClientRect().top, duration:duration.getBoundingClientRect().top,
        text:unit.textContent,
        clipped:[amount,unit,duration].some(x=>x.scrollWidth>x.clientWidth+1),
      };
    }));
    for(const row of rows){
      expect(row.text).toBe('KAS');
      expect(row.clipped).toBe(false);
      for(const peer of rows.filter(other=>Math.abs(other.top-row.top)<1)){
        expect(Math.abs(peer.unit-row.unit),width+' KAS').toBeLessThan(1.5);
        expect(Math.abs(peer.duration-row.duration),width+' period').toBeLessThan(1.5);
      }
    }
  }
});

test('Developers keeps endpoint names and method annotations readable at narrow widths',async({page})=>{
  await page.goto(site+'/developers');
  const methods=page.locator('.dev-page .api-section > ul > li');
  await expect(methods.first()).toContainText('Review');
  const endpoints=page.locator('.api-path .api-route').filter({hasText:/^\/address\/\{addr\}\/(balance|utxos)$/});
  await expect(endpoints).toHaveCount(2);
  await page.evaluate(()=>document.fonts.ready);
  for(const width of [320,375,640,1360]){
    await measureAtWidth(page,width);
    const layouts=await methods.evaluateAll(rows=>rows.map(row=>{
      const method=document.createRange();
      method.selectNodeContents(row.firstChild);
      const bounds=method.getBoundingClientRect();
      const label=row.querySelector('span').getBoundingClientRect();
      return {stacked:label.top>=bounds.bottom, x:Math.round(label.left),fits:row.scrollWidth<=row.clientWidth+1};
    }));
    expect(layouts.length).toBeGreaterThan(1);
    expect(new Set(layouts.map(x=>x.stacked)).size,width+' method alignment').toBe(1);
    expect(new Set(layouts.map(x=>x.x)).size).toBe(1);
    expect(layouts.every(x=>x.fits)).toBe(true);
    for(const endpoint of await endpoints.all()){
      const lines=await endpoint.evaluate(el=>{
        const text=document.createRange();
        text.selectNodeContents(el);
        return el.scrollWidth<=el.clientWidth+1 ? text.getClientRects().length : 0;
      });
      expect(lines,width+' '+await endpoint.textContent()).toBe(1);
    }
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
  }
});

test('Developers opens an explicitly chosen path and returns to its button from the heading',async({page})=>{
  await page.setViewportSize({width:320,height:780});
  await page.goto(site+'/developers');
  const title=page.locator('.api-detail h2');
  const balance=page.locator('[data-api-path="GET /address/{addr}/balance"]');
  await expect(title).toHaveText('/status');
  await expect(title).not.toBeFocused();
  await balance.hover();
  await expect(title).toHaveText('/status');
  await expect(title).not.toBeFocused();
  await balance.focus();
  await page.keyboard.press('Enter');
  await expect(title).toHaveText('/address/{addr}/balance');
  await expect(title).toBeFocused();
  await expect(title).toBeInViewport({ratio:1});
  expect((await title.boundingBox()).y).toBeGreaterThan(56);
  await expect(page.locator('html')).toHaveAttribute('data-header-scrolled','1');
  await page.keyboard.press('Escape');
  await expect(balance).toBeFocused();
  await expect(balance).toBeInViewport();
  await page.keyboard.press('Space');
  await expect(title).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(balance).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(title).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.locator('.api-detail .api-field').first()).toBeFocused();
  await page.locator('[data-api-path="GET /address/{addr}/utxos"]').click();
  await expect(title).toHaveText('/address/{addr}/utxos');
  await expect(title).toBeFocused();
  await expect(title).toBeInViewport({ratio:1});

  await measureAtWidth(page,1360);
  const filter=page.getByRole('searchbox',{name:'Filter paths'});
  await filter.fill('balance');
  await expect(filter).toBeFocused();
  await filter.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
  await expect(title).toBeInViewport({ratio:1});
  await balance.focus();
  const before=await page.evaluate(()=>scrollY);
  await page.keyboard.press('Enter');
  await expect(title).toBeFocused();
  await expect(title).toHaveText('/address/{addr}/balance');
  expect(await page.evaluate(()=>scrollY)).toBe(before);
  await page.keyboard.press('Escape');
  await expect(balance).toBeFocused();
  await expect(filter).toHaveValue('balance');
});

test('Pricing calculator keeps exact sizes through plan boundaries, measurement and reset', async ({page})=>{
  await api(page,17);
  await page.setViewportSize({width:320,height:568});
  await page.goto(site+'/pricing');
  await page.getByText('Calculate storage').press('Enter');
  await expect(page.locator('#find-plan-title')).toBeFocused();
  const field=page.getByLabel('New event size in MB');
  const stored=page.getByLabel('Already stored in wallet in MB');
  const finder=page.locator('.cxu-finder');
  const result=finder.locator('.cxu-finder-result');
  const files=finder.locator('input[type=file]');
  await files.setInputFiles({name:'event.bin',mimeType:'application/octet-stream',buffer:Buffer.alloc(5000001)});
  await expect(finder.getByText('Measured 1 file (5.000001 MB)',{exact:true})).toBeVisible();
  await expect(result).toContainText('19.999999 MB left');
  await expect(result).toContainText('100.00000001 KAS for 17 days');
  await expect(result.getByRole('button',{name:'Choose Builder'})).toBeEnabled();
  await expect(result.getByRole('button',{name:'Choose Builder'})).toHaveAccessibleDescription('100.00000001 KAS for 17 days');
  await finder.getByRole('button',{name:'Reset'}).press('Enter');
  await expect(finder.getByRole('button',{name:'Measure event files'})).toBeFocused();
  await expect(field).toHaveValue('4');
  for(const [size,plan] of [['5','Free'],['25','Builder'],['125','PRO'],['500','MAX']]){
    await field.fill(size);
    await stored.fill('0');
    await expect(result.locator('strong')).toHaveText(plan);
    await expect(result).toContainText('0 bytes left');
    await stored.fill('0,000001');
    if(plan==='MAX'){
      await expect(result).toContainText('Exceeds the 500 MB MAX wallet limit by 1 byte');
      await expect(result).not.toContainText('1 bytes');
      await expect(result.getByRole('button')).toHaveCount(0);
    }else{
      await expect(result.locator('strong')).toHaveText(({Free:'Builder',Builder:'PRO',PRO:'MAX'})[plan]);
      await expect(result).toContainText(size+'.000001 MB estimated');
    }
  }
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test('Pricing calculator describes invalid fields and recovers without moving focus', async ({page})=>{
  await api(page,17);
  await page.setViewportSize({width:320,height:208});
  await page.goto(site+'/pricing');
  const field=page.getByLabel('New event size in MB');
  const stored=page.getByLabel('Already stored in wallet in MB');
  const result=page.locator('.cxu-finder-result');
  for(const [input,bad] of [[field,'5MB'],[stored,'-2'],[stored,'0.0000001'],[field,'']]){
    await input.fill(bad);
    await expect(input).toHaveAttribute('aria-invalid','true');
    await expect(input).toHaveAccessibleDescription(/six decimal places/);
    await expect(input).toBeFocused();
    await expect(result.getByRole('button')).toHaveCount(0);
    await expect(result).toContainText(input===field?'New event size':'Already stored');
    await input.fill('4');
    await expect(input).toHaveAttribute('aria-invalid','false');
    await expect(input).toBeFocused();
    await expect(result.getByRole('button')).toBeEnabled();
  }
  await field.fill('9007199254.740991');
  await stored.fill('0.000001');
  await expect(result).toContainText('too large');
  await expect(result.getByRole('button')).toHaveCount(0);
  await field.fill('5');
  await expect(result.locator('strong')).toHaveText('Builder');
  await expect(result.getByRole('button')).toBeEnabled();
});

test('Pricing retry retains focus, limits requests and preserves calculator inputs', async ({page})=>{
  await api(page,17);
  let recover=false,release,attempts=0;
  const gate=new Promise(resolve=>{release=resolve;});
  await page.route('**/api/tiers',async route=>{
    attempts++;
    if(recover){await gate;return route.fallback();}
    return route.fulfill({status:503,json:{error:'No price'}});
  });
  const retry=page.getByRole('button',{name:'Refresh prices',exact:true});
  const result=page.locator('.cxu-finder-result');
  const newSize=page.getByLabel('New event size in MB');
  try{
    await page.goto(site+'/pricing');
    await expect(retry).toBeVisible();
    await expect(result.getByRole('button',{name:'Start free'})).toBeEnabled();
    await newSize.fill('90');
    await expect(result.getByRole('button')).toHaveCount(0);
    await expect(result).toContainText('Pricing unavailable for PRO.');
    await retry.press('Enter');
    await expect(page.locator('.plan-notice')).toContainText('Live prices are unavailable');
    await expect(retry).toBeFocused();
    recover=true;
    const before=attempts;
    await retry.press('Enter');
    await expect(retry).toBeFocused();
    await expect(retry).toBeDisabled();
    await expect(page.locator('.plan-notice')).toContainText('Checking prices');
    await page.keyboard.press('Enter');
    await expect.poll(()=>attempts).toBe(before+1);
    release();
    await expect(page.locator('.plan-notice')).toContainText('Prices refreshed');
    await expect(retry).toBeEnabled();
    await expect(retry).toBeFocused();
    await expect(newSize).toHaveValue('90');
    await expect(result.getByRole('button',{name:'Choose PRO'})).toBeEnabled();
    await expect(result).toContainText('200.00000001 KAS for 17 days');
    expect(attempts).toBe(before+1);
  }finally{release();}
});

test('Pricing calculator keeps its exact estimate and focus when a visitor cancels a plan review', async ({page})=>{
  await api(page,17);
  await page.setViewportSize({width:390,height:720});
  await page.goto(site+'/pricing');
  const stored=page.getByLabel('Already stored in wallet in MB');
  const field=page.getByLabel('New event size in MB');
  const choose=page.getByRole('button',{name:'Choose Builder'});
  await stored.fill('5');
  await page.locator('.cxu-finder input[type=file]').setInputFiles({name:'one.bin',mimeType:'application/octet-stream',buffer:Buffer.from([1])});
  await choose.press('Enter');
  await page.getByRole('button',{name:'Continue to Covex'}).press('Enter');
  await expect(page.locator('.tps-summary-wrap')).toContainText('100.00000001 KAS');
  const cancel=page.locator('.tps-back');
  await expect(page.getByRole('status').filter({hasText:'Review Builder.'})).toHaveText('Review Builder. One payment of 100.00000001 KAS for 17 days.');
  await expect(cancel).toBeFocused();
  await expect(page.locator('.cx-plans')).toBeHidden();
  await cancel.press('Enter');
  await expect(stored).toHaveValue('5');
  await expect(field).toHaveValue('0.000001');
  await expect(page.locator('.cxu-dropzone')).toContainText('Measured 1 file (1 byte)');
  await expect(choose).toBeFocused();
  await expect(choose).toBeInViewport();
  await expect(page.locator('.tps-title')).toHaveCount(0);
});
