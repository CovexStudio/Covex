import assert from 'node:assert/strict';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'vite';
import tailwind from '@tailwindcss/vite';
import { chromium, firefox, webkit } from 'playwright';

const dir = await mkdtemp(join(tmpdir(), 'placement-'));
const endpoint = 'http://localhost:3338';
const mime = {js:'text/javascript', css:'text/css', woff2:'font/woff2'};
const capture = process.env.COVEX_CAPTURE_DIR;
async function run(engine) {
  const browser = await engine.launch(engine === webkit && process.env.WEBKIT_EXECUTABLE_PATH
    ? { executablePath:process.env.WEBKIT_EXECUTABLE_PATH } : {});
  try {
    const page = await browser.newPage({serviceWorkers:'block', viewport:{width:390,height:844}});
    page.setDefaultTimeout(5000);
    const errors = [], writes = [];
    let expires, sale = false, foreign = false, stale = false, amount = '12.00000001';
    let received = false, mismatch = false, handle, onDelay;
    page.on('pageerror', e => { errors.push(String(e)); console.error(e.message); });
    await page.route('**/*', async route => {
      const request = route.request();
      const {pathname, origin, searchParams} = new URL(request.url());
      if (origin !== endpoint) return route.abort();
      const json = body => route.fulfill({ json:body });
      if (pathname === '/') return route.fulfill({ contentType:'text/html', body:
        '<!doctype html><html lang="en"><head><link rel="stylesheet" href="/fixture.css"></head><body><main></main><script type="module" src="/fixture.js"></script></body></html>' });
      if (/^\/[\w.-]+\.(js|css|woff2)$/.test(pathname)) return route.fulfill({
        contentType:mime[pathname.split('.').pop()], body:await readFile(join(dir,pathname)) });
      if (pathname === '/api/tiers') {
        const currency = expires ? 'EUR' : 'KAS';
        return json({currency,on_sale:sale, quote_valid_until:expires,
          rate:expires ? {status:'fresh',stale:false,eur_per_kas:1,fetched_at:expires-30} : undefined,
          tiers:[{name:'PRO',currency,price_eur:expires ? 12 : null,
          price_kas_exact:amount,price_sompi_exact:amount.replace('.','')}]});
      }
      if (pathname === '/api/paid-status') {
        const address = searchParams.get('address');
        return json({status:'free',network:'mainnet',validity_secs:1468800,address:foreign ? '' : address});
      }
      if (pathname === '/api/tier-intents' || pathname === '/api/tier-intents/test123') {
        if (request.method() === 'POST') writes.push(request.postDataJSON());
        const [payer,other,treasury] = await page.evaluate(() => [...window.payers, window.treasury]);
        const now = Math.floor(Date.now()/1000);
        const intent = {ok:true,intent_id:'test123',tier:'PRO',network:'mainnet',
          beneficiary:mismatch ? other : payer, treasury_address:treasury,permanent:true,
          as_of:now, required_confirmations:6,price_kas:'12.00000001',price_sompi_exact:'1200000001',
          amount_kas:'12.00000002',amount_sompi_exact:'1200000002',status:'waiting',confirmations:0};
        if (received) Object.assign(intent,{status:'seen',seen_at:now,tx_id:'ab'.repeat(32),payer});
        if (stale) await new Promise(resolveDelay => { handle = resolveDelay; onDelay(); });
        return json(intent);
      }
      if (!['GET','HEAD'].includes(request.method())) errors.push('Unexpected request '+pathname);
      return json({});
    });
    const pro = page.getByRole('button',{name:/^PRO\b/i});
    const copy = page.getByRole('button',{name:/copy payment/i});
    await page.goto(endpoint);
    await page.getByText('Plan terms',{exact:true}).first().waitFor({state:'attached'});
    await page.locator('[data-tier-state="free"]').first().waitFor({state:'attached'});
    assert.equal(await pro.count(),0,'off-sale response must never produce an order button');
    console.log(engine.name(),'off-sale safe');
    const panel = page.getByRole('region',{name:'Optional placement'});
    const reload = page.getByRole('button',{name:'Refresh plan'});
    const approve = async (value=true) => {
      await page.waitForFunction(() => !!window.answer);
      await page.evaluate(value => {
        const answer = window.answer;
        delete window.answer;
        answer(value);
      }, value);
    };
    const payer = await page.evaluate(() => window.payers[0]);
    assert.deepEqual(writes,[]);
    sale = true;
    foreign = true;
    await reload.click();
    await panel.getByRole('alert').waitFor();
    assert.equal(await pro.count(),0,'do not use another account’s status');
    foreign = false;
    await reload.click();
    await pro.click();
    await approve(false);
    await pro.click();
    amount = '13.00000001';
    await approve();
    await panel.getByText(/price changed/).waitFor();
    assert.deepEqual(writes,[]);
    amount = '12.00000001';
    await reload.click();
    await pro.click();
    await page.waitForFunction(() => !!window.answer);
    await page.evaluate(() => window.selectWallet(1));
    await pro.waitFor();
    await approve();
    await page.evaluate(() => window.selectWallet(0,'fixture',true));
    await panel.getByText(/switch your wallet/i).waitFor();
    assert.equal(await pro.count(),0);
    assert.deepEqual(writes,[]);
    await page.evaluate(() => window.selectWallet(0));
    mismatch = true;
    await pro.click();
    await approve();
    await panel.getByText(/could not be verified/).waitFor();
    assert.equal(await copy.count(),0);
    mismatch = false;
    stale = true;
    await reload.click();
    await pro.click();
    const pending = new Promise(resolve => { onDelay = resolve; });
    await approve();
    await Promise.race([pending, page.waitForTimeout(5000).then(() => { throw new Error('No intent request'); })]);
    await page.evaluate(() => window.selectWallet(0,'second-provider'));
    await pro.waitFor();
    assert.equal(typeof handle,'function');
    handle();
    stale = false;
    await pro.click();
    await approve();
    await copy.waitFor();
    const target = await page.evaluate(() => window.treasury);
    const uri = target + '?amount=12.00000002&message=covex-upgrade%3APRO';
    assert.equal(await panel.locator('code').textContent(),uri);
    await page.evaluate(() => {
      Object.defineProperty(navigator,'clipboard',{value:{writeText: async value => { window.copied = value; }}});
    });
    await copy.click();
    assert.equal(await page.evaluate(() => window.copied),uri);
    for (const width of [320,390,768,1440]) {
      await page.setViewportSize({width,height:900});
      await panel.evaluate(el => el.scrollIntoView({block:'center',behavior:'instant'}));
      const geometry = await panel.evaluate(el => [el.scrollWidth-el.clientWidth,
        el.getBoundingClientRect().right - innerWidth]);
      assert.ok(Math.max(...geometry) <= 1, JSON.stringify({width,geometry}));
      assert.equal(await panel.evaluate(el => [...el.querySelectorAll('button,a')].every(control => {
        const {x,y,width,height} = control.getBoundingClientRect();
        return control.contains(document.elementFromPoint(x+width/2,y+height/2));
      })),true,'placement actions are obscured at '+width);
      if (capture) await panel.screenshot({path:join(capture,engine.name()+'-'+width+'.png')});
    }
    await page.evaluate(() => window.selectWallet(1));
    await pro.waitFor();
    assert.equal(await copy.count(),0,'previous payer link after account switch');
    await page.evaluate(() => window.selectWallet(0));
    await pro.click();
    await approve();
    await copy.waitFor();
    received = true;
    await panel.getByRole('button',{name:'Check payment'}).click();
    await panel.getByText(/Payment seen/).waitFor();
    assert.equal(await copy.count(),0);
    assert.equal(writes.length,4);
    for (const body of writes) assert.deepEqual(body,{beneficiary:payer,tier:'PRO',network:'mainnet'});
    await panel.getByRole('button',{name:'Close'}).click();
    await pro.waitFor();
    received = false;
    expires = Math.floor(Date.now()/1000)+20;
    await page.evaluate(() => window.selectWallet(0,'fx'));
    await page.getByText(/Paid tiers are priced in EUR/).waitFor({state:'attached'});
    await pro.click();
    await approve();
    await copy.waitFor();
    await page.evaluate(end => {
      window.copied = '';
      Date.now = () => end * 1000;
    },expires);
    await copy.click();
    await panel.getByText(/Paid plans are unavailable/).waitFor();
    assert.equal(await page.evaluate(() => window.copied),'');
    assert.equal(await copy.count(),0,'expired order');
    assert.equal(writes.length,5);
    await page.evaluate(() => window.selectWallet(-1));
    await panel.waitFor({state:'detached'});
    assert.equal(await pro.count(),0);
    console.log(engine.name(),'wallet, delayed responses, sale, exact amount, receipt, responsive layout and disconnect passed');

    assert.deepEqual(errors,[]);
  } finally { await browser.close(); }
}

try {
  await build({configFile:false,publicDir:false,plugins:[tailwind()],logLevel:'error',
    resolve:{alias:{'@':resolve('src')}},oxc:{jsx:{runtime:'automatic'}},
    build:{outDir:dir,cssCodeSplit:false,minify:false,rolldownOptions:{
      input:resolve('scripts/terminal-placement.fixture.jsx'),
      output:{entryFileNames:'fixture.js',chunkFileNames:'[hash].js',assetFileNames:a=>a.name?.endsWith('.css')?'fixture.css':'[hash][extname]'}}}});
  for (const engine of [chromium,firefox,webkit]) await run(engine);
} finally {
  await rm(dir,{recursive:true,force:true});
}
