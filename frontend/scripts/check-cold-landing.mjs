// Local production build, synthetic public kits, no keys, provider or submission.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { preview } from 'vite';
import { enforcedCsp } from '../../deploy/security-headers.mjs';
import { chromium, firefox, webkit } from 'playwright';

const dist = resolve(process.env.FRONTEND_DIST || 'dist');
const reports = process.env.COVEX_REPORTS;

const base = '/tools/cold-recovery/';
const release = base + '20261220-r2/';
const signer = 'covex-cold-recovery.html';
const companion = 'family-project.js';
const archive = 'covex-signer-20261220-r2.zip';
const sizes = [320, 360, 375, 390, 393, 412, 430, 568, 768, 820, 844, 1024, 1280, 1440, 1920];
const names = ['Open the tool', 'Save the file', 'In-app recovery'];

for (const engine of (process.env.ENGINES || 'chromium firefox webkit').split(' ')) {
  const browser = await { chromium, firefox, webkit }[engine].launch({
    executablePath: engine === 'webkit' ? process.env.WEBKIT_EXECUTABLE_PATH : undefined,
  });
  const dir = await mkdtemp(join(tmpdir(), 'covex-cold-'));
  const issues = [];
  const manifest = await readFile('tools/cold-recovery/20261220-r2.sha256', 'utf8');
  assert.equal(await readFile(join(dist, release, 'SHA256SUMS'), 'utf8'), manifest);
  const server = await preview({
    configFile: false, envDir: false, preview: { host: '127.0.0.1', port: 0 },
    build: { outDir: dist }, logLevel: 'error',
    plugins: [{
      name: 'cold-tool-headers',
      configurePreviewServer(server) {
        server.middlewares.use((req, res, next) => {
          if (req.url.startsWith('/tools/')) res.setHeader('Content-Security-Policy', enforcedCsp('tools'));
          next();
        });
      }
    }],
  });
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  try {
    const context = await browser.newContext({ hasTouch: true, serviceWorkers: 'block' });
    context.setDefaultTimeout(9000);
    await context.routeWebSocket('**/*', ws => ws.close());
    await context.route(url => url.origin !== origin, route => route.abort());
    await context.route(origin + '/api/**', route => route.fulfill({ json: {} }));
    await context.route(origin + '/dag/', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
    const page = await context.newPage();
    page.on('pageerror', e => issues.push(e.name));
    await page.goto(origin + base);
    const actions = page.locator('nav a');
    assert.deepEqual(await actions.allTextContents(), names);
    for (const width of sizes) {
      await page.setViewportSize({ width, height: width === 568 ? 320 : width === 844 ? 390 : 844 });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      const boxes = await actions.evaluateAll(links => links.map(el => {
        const { x, y, width, height } = el.getBoundingClientRect();
        const css = getComputedStyle(el);
        return { x, y, width, height, radius: css.borderRadius, fill: css.backgroundColor,
          center: css.alignItems === 'center' && css.justifyContent === 'center',
          full: el.clientWidth + 2 >= el.parentElement.clientWidth };
      }));
      assert.equal(boxes[0].fill, 'rgb(73, 234, 203)');
      assert.equal(boxes[1].fill, boxes[2].fill);
      assert.notEqual(boxes[1].fill, boxes[0].fill);
      for (const [i, box] of boxes.entries()) {
        assert(box.height >= 48 && box.center && box.radius === boxes[0].radius);
        assert(Math.abs(box.width - boxes[0].width) < 1 && box.height === boxes[0].height);
        if (width < 672) assert(box.full);
        if (!i) continue;
        const prev = boxes[i - 1];
        if (width < 672) assert(box.x === prev.x && Math.abs(box.y - prev.y - prev.height - 12) < 1);
        else assert(box.y === prev.y && Math.abs(box.x - prev.x - prev.width - 12) < 1);
      }
      if (reports) await page.screenshot({ path: join(reports, engine + '-cold-' + width + '.png'), fullPage: true });
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.keyboard.press('Tab');
    assert(await actions.first().evaluate(el => el === document.activeElement));
    for (const [name, filename] of [[names[1], signer], ['Project reader', companion], ['Download both files (ZIP)', archive]]) {
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        page.getByRole('link', { name, exact:true }).tap(),
      ]);
      assert.equal(download.suggestedFilename(), filename);
      const path = join(dir, filename);
      await download.saveAs(path);
      const hash = async file => createHash('sha256').update(await readFile(file)).digest('hex');
      const digest = await hash(path);
      assert.equal(digest, await hash(join(dist, release, filename)));
      const pin = filename === archive
        ? await readFile('tools/cold-recovery/' + archive + '.sha256', 'utf8') : manifest;
      assert(pin.split('\n').includes(digest + '  ' + filename));
      console.log(engine, filename, digest);
    }
    await actions.first().tap();
    await page.waitForURL(origin + release + signer);
    await page.locator('#readyBanner.offline').waitFor();
    assert(await page.locator('.kicker').isVisible());
    assert.equal((await page.innerText('.kicker')).trim().replace(/\s+/g, ' ').toUpperCase(), 'COLD RECOVERY');
    assert.match(await page.textContent('#readyBanner'), /Public inspection only/);
    assert(await page.isHidden('#buildSign'));
    assert(await page.isDisabled('#priv'));
    assert(await page.isHidden('#priv'));
    if (reports) await page.screenshot({ path: join(reports, engine + '-current-public.png') });
    await page.locator('#kit').waitFor();
    await page.goto(origin + base);
    await actions.last().tap();
    await page.waitForURL(origin + '/recover');
    await page.getByRole('heading', { name: /Recover funds from a covenant/ }).waitFor();

    const local = await browser.newPage({ serviceWorkers: 'block' });
    local.setDefaultTimeout(9000);
    local.on('pageerror', e => issues.push(e.name));
    await local.route(/^(https?|wss?):/, route => { issues.push('remote request'); return route.abort(); });
    await local.goto(pathToFileURL(join(dir, signer)).href);
    await local.locator('#readyBanner.offline').waitFor();
    assert(await local.locator('.kicker').isVisible());
    assert.equal((await local.innerText('.kicker')).trim().replace(/\s+/g, ' ').toUpperCase(), 'COLD RECOVERY');
    assert(await local.isVisible('#priv'));
    assert(await local.isDisabled('#buildSign'));
    assert(await local.isDisabled('#broadcast'));
    if (reports) await local.screenshot({ path: join(reports, engine + '-current-local.png') });
    for (const [kind, label] of [['timelock:500', 'offline-claimable'], ['oracle_enforced:2', 'NOT offline-claimable']]) {
      // Only check the saved kit metadata and branch notices. The one-byte
      // dummy script deliberately carries no real spend or signer data.
      await local.fill('#kit', JSON.stringify({ covenant: { redeem_kind: kind, redeem_script_hex: '51' } }));
      await local.click('#parseKit');
      assert((await local.textContent('#claimability .pill')).startsWith(label));
      assert(await local.isDisabled('#broadcast'));
      assert.equal(await local.isEnabled('#buildSign'), kind.startsWith('timelock'));
      assert.equal(await local.textContent('#claimability .mono'), kind);
      await local.fill('#kit', ' ');
      assert(await local.isDisabled('#buildSign'));
      assert(await local.isDisabled('#exportTx'));
      assert.equal(await local.locator('#claimability .mono').count(), 0);
    }
    await local.setInputFiles('#fileInput', {
      name: 'sample.json', mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ kind: 'timelock:500', network: 'mainnet-1', redeemHex: '51' })),
    });
    await local.locator('#claimability .pill').waitFor();
    assert(await local.isEnabled('#buildSign'));
    await local.fill('#kit', '{}');
    await local.click('#parseKit');
    assert.match(await local.textContent('#kitOut'), /missing the covenant kind/);
    assert(await local.isDisabled('#buildSign'));
    assert(await local.isDisabled('#lookupUtxo'));
    assert.equal(await local.inputValue('#signedJson'), '');
    assert(await local.isDisabled('#broadcast'));
    assert.deepEqual(issues, []);
    console.log(engine, sizes.length, 'widths, open, both downloads, in-app navigation, offline notices and invalid kit passed');
  } finally {
    await browser.close();
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
}
