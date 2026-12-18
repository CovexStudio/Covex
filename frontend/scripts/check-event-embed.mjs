// Run from frontend with node scripts/check-event-embed.mjs. No network,
// wallet or server is used. Even the host document is intercepted locally.
import { readFile } from 'node:fs/promises';
import { strict as assert } from 'node:assert';
import { chromium, firefox, webkit } from 'playwright';

const script = await readFile(new URL('../public/covex-event.js', import.meta.url), 'utf8');
const origin = 'https://covex.studio';
const host = 'https://host.example/';
const id = 'a'.repeat(64), slow = 'b'.repeat(64), second = 'c'.repeat(64);
const api = origin + '/api/platform/projects/';
const title = '<img src=x onerror=alert(1)> Event';
const html = '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">' +
  '<script defer src="' + origin + '/covex-event.js"></script>' +
  '<covex-event theme="dark" event-id="' + id + '"></covex-event>';
const modes = (process.env.ENGINES || 'chromium').split(' ');
for (const name of modes) {
  const browser = await ({ chromium, firefox, webkit })[name].launch({
    executablePath: name === 'webkit' ? process.env.WEBKIT_EXECUTABLE_PATH : undefined,
  });
  const errors = [], reads = [], unexpected = [], delays = [];
  let mode = 'ok';
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 640 }, serviceWorkers:'block' });
    page.setDefaultTimeout(4500);
    page.on('pageerror', () => errors.push('exception'));
    page.on('dialog', d => { errors.push('dialog'); d.dismiss(); });
    page.on('popup', () => errors.push('popup'));
    await page.routeWebSocket('**/*', ws => { unexpected.push('socket'); ws.close(); });
    await page.route('**/*', async route => {
      const request = route.request(), url = request.url();
      if (request.method() !== 'GET') {
        unexpected.push('write');
        return route.abort();
      }
      if (url === host) return route.fulfill({ contentType: 'text/html', body: html });
      if (url === origin + '/covex-event.js') return route.fulfill({ contentType: 'text/javascript', body: script });
      const key = [id, second, slow].find(key => url === api + key + '/embed');
      if (!key) { unexpected.push('off route'); return route.abort(); }
      reads.push(key);
      if (mode === 'blocked') return route.abort('failed');
      if (request.headers().referer || request.headers().cookie || request.headers().authorization) unexpected.push('credentials');
      const p = {
        id: mode === 'wrong' ? second : key, listed_now: mode !== 'hidden',
        record: { name: key === second ? 'Second' : title, summary: 'x'.repeat(500), contracts:[{name:'T'}], roots:[] },
        ui: { version: 5, review: mode === 'pending' ? 'pending' : 'passed' },
      };
      if (key === slow) await new Promise(resolve => delays.push(resolve));
      return route.fulfill({
        status: mode === 'missing' ? 404 : 200,
        headers: { 'access-control-allow-origin': '*' },
        contentType: mode === 'html' ? 'text/html' : 'application/json',
        body: JSON.stringify({ ok: true, project: p }),
      }).catch(() => {});
    });
    // Inspect request options separately from browser headers (cookies are
    // absent in a new browser context even if the widget forgot to omit them).
    await page.addInitScript(() => {
      const send = window.fetch;
      window.embedReads = [];
      window.fetch = (url, opts) => {
        window.embedReads.push(opts);
        return send(url, opts);
      };
      Object.defineProperty(window, 'covexWallet', { get() { throw new Error('No wallet in a read-only card'); } });
    });
    await page.clock.install();
    await page.goto(host);
    const card = page.locator('covex-event');
    const link = card.getByRole('link');
    const label = card.locator('strong');
    const set = value => card.evaluate((el, v) => el.setAttribute('event-id', v), value);
    await label.waitFor();
    assert.equal(await label.textContent(), title);
    assert.equal(await card.locator('p').textContent(), 'x'.repeat(319) + '…');
    assert.equal(await card.locator('img,iframe,script,form').count(), 0);
    assert.equal(await link.getAttribute('href'), origin + '/studio/c/' + id);
    assert.equal(await link.getAttribute('target'), '_blank');
    assert.equal(await link.getAttribute('rel'), 'noopener noreferrer');
    await card.getByText('1 contract · 0 roots · Website v5').waitFor();
    const background = () => card.locator('article').evaluate(el => getComputedStyle(el).backgroundColor);
    const dark = await background();
    await card.evaluate(el => el.setAttribute('theme','light'));
    assert.notEqual(await background(),dark);
    for (const width of [320, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: 700 });
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      assert((await link.boundingBox()).height >= 44);
    }
    await page.addScriptTag({ url: origin + '/covex-event.js' });
    assert.equal(reads.length, 1);
    await set(id + '/details');
    assert.equal(await link.count(), 0);
    assert.equal(reads.length, 1);
    for (mode of ['wrong', 'hidden', 'pending', 'missing', 'blocked', 'html']) {
      await set(id);
      await card.getByRole('button', { name:'Retry' }).waitFor();
      assert.equal(await label.count(), 0);
      assert.equal(await link.getAttribute('href'), origin + '/studio/c/' + id);
      if (mode !== 'html') await set('bad');
    }
    mode = 'ok';
    await card.getByRole('button', { name:'Retry' }).click();
    await label.waitFor();
    await set(slow);
    await page.waitForFunction(() => window.embedReads.at(-1)?.signal && !window.embedReads.at(-1).signal.aborted);
    await set(second);
    await card.getByText('Second').waitFor();
    assert(await page.evaluate(() => window.embedReads.at(-2).signal.aborted));
    for (const resolve of delays.splice(0)) resolve();
    await set(slow);
    await page.clock.fastForward(8500);
    await card.getByRole('button', { name:'Retry' }).waitFor();
    assert(await page.evaluate(() => window.embedReads.at(-1).signal.aborted));
    await set(second);
    await card.getByText('Second').waitFor();
    await set(slow);
    await card.evaluate(el => el.remove());
    assert(await page.evaluate(() => window.embedReads.at(-1).signal.aborted));
    assert(await page.evaluate(() => window.embedReads.every(o =>
      o.method === 'GET' && o.mode === 'cors' && o.credentials === 'omit' &&
      o.redirect === 'error' && o.referrerPolicy === 'no-referrer' && o.cache === 'no-store')));
    assert.deepEqual(errors, []);
    assert.deepEqual(unexpected, []);
    console.log(name, 'passed event card rendering, isolation, fallback, cancellation, timeout, and four widths');
  } finally {
    for (const release of delays) release();
    await browser.close();
  }
}
