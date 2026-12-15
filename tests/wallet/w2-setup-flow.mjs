// Full throwaway flow: create (fresh generated phrase in a throwaway context), verify 3 words,
// home, settings, log out, locked; then restore a second freshly generated phrase. Words are
// never printed or saved.
import { chromium } from 'playwright';
import fs from 'node:fs';
const base = process.argv[2] || 'http://127.0.0.1:4300/';
const out = process.argv[3] || 'shots/flow';
fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch();
const errs = [];
const shot = async (page, name) => { await page.waitForTimeout(400); await page.screenshot({ path: `${out}/${name}.png`, fullPage: true }); };
const HIST = fs.readFileSync('hist.json', 'utf8');
const SAMPLE = 'kaspa:qq3kvju22l9zhna67eqpm9r4f322a7qk50udvchf4smrpdnet9fuy535sr97j';
async function greyScan(page, tag) {
  const hits = await page.evaluate(() => {
    const out = [];
    for (const el of document.querySelectorAll('body *')) {
      const r = el.getBoundingClientRect(); if (!r.width || !r.height) continue;
      const cs = getComputedStyle(el); if (cs.visibility === 'hidden' || cs.display === 'none') continue;
      const m = cs.backgroundColor.match(/rgba?\(([\d.]+), ([\d.]+), ([\d.]+)(?:, ([\d.]+))?\)/); if (!m) continue;
      const [R, G, B] = [+m[1], +m[2], +m[3]]; const A = m[4] === undefined ? 1 : +m[4];
      if (A < 0.2) continue;
      const lum = (R + G + B) / 3; const spread = Math.max(R, G, B) - Math.min(R, G, B);
      if (spread <= 14 && lum >= 14 && lum <= 120) {
        if (el.closest('dialog:not([open])')) continue;
        out.push(`${el.tagName.toLowerCase()}#${el.id}.${[...el.classList].join('.')} ${cs.backgroundColor}`);
      }
    }
    return out;
  });
  if (hits.length) errs.push(`${tag} GREY: ${[...new Set(hits)].slice(0, 8).join(' | ')}`);
}
async function overflow(page, tag) { await greyScan(page, tag); const o = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth); if (o > 0) errs.push(`${tag} overflowX ${o}`); }
for (const w of [390, 1440]) {
  const ctx = await browser.newContext({ viewport: { width: w, height: w === 390 ? 844 : 900 }, deviceScaleFactor: w === 390 ? 2 : 1 });
  const page = await ctx.newPage();
  page.on('pageerror', e => errs.push(`${w} PAGEERR ${e.message}`));
  await page.goto(base); await page.waitForSelector('#create-pass', { state: 'visible' });
  await shot(page, `${w}-01-create`); await overflow(page, `${w} create`);
  await page.click('#setup-tab-restore'); await shot(page, `${w}-02-restore-empty`);
  await page.click('#setup-tab-create');
  await page.fill('#create-pass', 'throwaway-pass-123'); await page.fill('#create-pass-confirm', 'throwaway-pass-123');
  await page.click('#create-submit');
  await page.waitForSelector('#reveal-toggle', { state: 'visible' });
  await shot(page, `${w}-03-reveal-masked`);
  await page.click('#reveal-toggle');
  const words = await page.$$eval('#reveal-words .phrase-word', els => els.map(e => e.textContent.trim()));
  await page.evaluate(() => { document.querySelectorAll('#reveal-words .phrase-word').forEach(e => { e.dataset.real = e.textContent; e.textContent = 'xxxxxx'; }); });
  await shot(page, `${w}-04-reveal-shown-redacted`);
  await page.check('#reveal-ack'); await page.click('#reveal-start-verify');
  await shot(page, `${w}-05-confirm`); await overflow(page, `${w} confirm`);
  const idx = await page.$$eval('#reveal-challenges [data-recovery-word]', els => els.map(e => Number(e.dataset.recoveryWord)));
  if (idx.length !== 3) errs.push(`${w} confirm asks ${idx.length} words`);
  // wrong first
  const inputs = await page.$$('#reveal-challenges [data-recovery-word]');
  for (const inp of inputs) await inp.fill('wrong');
  await page.click('#reveal-check'); await shot(page, `${w}-06-confirm-wrong`);
  for (let i = 0; i < inputs.length; i++) await inputs[i].fill(words[idx[i]]);
  await page.click('#reveal-check');
  await page.click('#reveal-done');
  await page.waitForFunction(() => document.querySelector('#app').dataset.screen === 'wallet', null, { timeout: 15000 });
  await page.waitForTimeout(2500);
  await shot(page, `${w}-07-home`); await overflow(page, `${w} home`);
  await page.evaluate(() => scrollTo(0, 1e6)); await page.waitForTimeout(300);
  await page.screenshot({ path: `${out}/${w}-07b-home-bottom-viewport.png` });
  for (const t of ['receive', 'send', 'tools']) { await page.click(`#wallet-tab-${t}`); await shot(page, `${w}-08-${t}`); await overflow(page, `${w} ${t}`); }
  await page.click('#wallet-tab-portfolio');
  await page.click('#lock-now'); await shot(page, `${w}-09-logout-dialog`);
  await page.click('#lock-confirm-yes');
  await page.waitForFunction(() => document.querySelector('#app').dataset.screen === 'locked', null, { timeout: 10000 });
  await shot(page, `${w}-10-locked`); await overflow(page, `${w} locked`);
  await ctx.close();
  // restore: generate a fresh phrase in a second throwaway context, then restore it in a third
  const gen = await browser.newContext(); const gp = await gen.newPage(); await gp.goto(base);
  await gp.waitForSelector('#create-pass', { state: 'visible' });
  await gp.fill('#create-pass', 'throwaway-pass-456'); await gp.fill('#create-pass-confirm', 'throwaway-pass-456'); await gp.click('#create-submit');
  await gp.waitForSelector('#reveal-toggle', { state: 'visible' }); await gp.click('#reveal-toggle');
  const w2 = await gp.$$eval('#reveal-words .phrase-word', els => els.map(e => e.textContent.trim())); await gen.close();
  const rc = await browser.newContext({ viewport: { width: w, height: w === 390 ? 844 : 900 }, deviceScaleFactor: w === 390 ? 2 : 1, permissions: ['clipboard-read', 'clipboard-write'] });
  const rp = await rc.newPage(); rp.on('pageerror', e => errs.push(`${w} PAGEERR ${e.message}`));
  // Activity fixture: real mainnet history of a public address, re-addressed to the throwaway one.
  await rc.route(/api\.kaspa\.org\/addresses\/[^/]+\/full-transactions/, (route) => {
    const addr = decodeURIComponent(new URL(route.request().url()).pathname.split('/')[2]);
    route.fulfill({ status: 200, contentType: 'application/json', body: HIST.split(SAMPLE).join(addr) });
  });
  await rp.goto(base); await rp.waitForSelector('#setup-tab-restore', { state: 'visible' }); await rp.click('#setup-tab-restore');
  // paste the full phrase, numbered, into cell 1
  const pasted = w2.map((x, i) => `${i + 1}. ${x}`).join(' ');
  await rp.evaluate((text) => { const inp = document.querySelector('#import-grid input'); const dt = new DataTransfer(); dt.setData('text', text); inp.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); }, pasted);
  const cellCount = await rp.$$eval('#import-grid input', els => els.length);
  const filled = await rp.$$eval('#import-grid input', els => els.filter(e => e.value).length);
  if (cellCount !== w2.length || filled !== w2.length) errs.push(`${w} paste split ${filled}/${cellCount} of ${w2.length}`);
  await shot(rp, `${w}-11-restore-pasted-masked`);
  // typo in one cell
  const c3 = (await rp.$$('#import-grid input'))[2]; const orig = await c3.inputValue();
  await c3.fill('zzzq'); await c3.evaluate(e => e.blur()); await shot(rp, `${w}-12-restore-invalid-masked`);
  await c3.fill(orig); await c3.evaluate(e => e.blur());
  await rp.fill('#import-pass', 'throwaway-pass-789'); await rp.fill('#import-pass-confirm', 'throwaway-pass-789');
  await shot(rp, `${w}-13-restore-ready-masked`); await overflow(rp, `${w} restore`);
  await rp.click('#import-submit');
  await rp.waitForFunction(() => document.querySelector('#app').dataset.screen === 'wallet', null, { timeout: 15000 }).catch(() => errs.push(`${w} restore did not reach wallet`));
  await rp.waitForTimeout(2500); await shot(rp, `${w}-14-restored-home-activity`);
  const rows = await rp.$$eval('#history-list .activity-row', els => els.length);
  if (rows < 1) errs.push(`${w} activity rows ${rows} for an address with history`);
  else console.log(w, 'activity rows', rows);
  await rp.click('#wallet-tab-tools'); await rp.click('#settings-lock'); await rp.click('#lock-confirm-yes');
  await rp.waitForFunction(() => document.querySelector('#app').dataset.screen === 'locked', null, { timeout: 10000 }).catch(() => errs.push(`${w} settings log out failed`));
  await rc.close();
}
await browser.close();
console.log(errs.length ? errs.join('\n') : 'FLOW OK');
