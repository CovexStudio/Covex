// Run against a local route-shell build. All requests are intercepted.
// Public synthetic addresses only. No signing or transaction method is available.
import assert from 'node:assert/strict';
import { stat } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { chromium, firefox, webkit } from 'playwright';
import { createCovexProvider } from '../src/wallet/ext/providerShape.js';
import { PAGE_MESSAGES, PROVIDER_EVENTS } from '../src/wallet/ext/messages.js';
import { encodeKaspaAddress } from '../src/lib/multiparty/kaspaAddress.js';
import { TERMS_ACCEPTED_KEY } from '../src/lib/legalGate.js';

const root = resolve(process.env.FRONTEND_DIST || 'dist');
const origin = 'https://covex.studio';
const report = process.env.COVEX_REPORTS;
const xonly = '2a'.repeat(32);
const address = encodeKaspaAddress(Buffer.from(xonly, 'hex'));
const other = encodeKaspaAddress(Buffer.from('2d'.repeat(32), 'hex'));
const types = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
};
const widths = [320, 360, 375, 390, 393, 412, 430, 568, 768, 820, 1024, 1280, 1440, 1920, 2560];
for (const engine of (process.env.ENGINES || 'chromium firefox webkit').split(' ')) {
  const browser = await { chromium, firefox, webkit }[engine].launch({
    executablePath: engine === 'webkit' ? process.env.WEBKIT_EXECUTABLE_PATH : undefined,
  });
  try {
    for (const hosted of process.argv.includes('--library') || process.argv.includes('--spend') ? [false] : [false, true]) {
      const kind = hosted ? 'hosted' : 'injected';
      console.log(engine, kind, 'beginning');
      const context = await browser.newContext({
        viewport: { width: 320, height: 844 },
        reducedMotion: 'reduce',
        hasTouch: true,
      });
      const issues = [];
      let backend = '879000000',
        backendAddress = address;
      await context.routeWebSocket('**/*', (ws) => ws.close());
      await context.route('**/*', async (r) => {
        const req = r.request(),
          url = new URL(req.url()),
          path = decodeURIComponent(url.pathname);
        if (url.origin !== origin) return r.abort('blockedbyclient');
        if (req.method() !== 'GET') {
          if (!['/api/address/balances', '/api/compile'].includes(path)) issues.push('Unexpected write route');
          return r.fulfill({ status: 404, json: {} });
        }
        if (path === '/api/balance/' + address && hosted) {
          return r.fulfill({
            contentType: 'application/json',
            body: JSON.stringify({ network: 'mainnet', address: backendAddress, balance: 'RAW' }).replace(
              '"RAW"',
              backend,
            ),
          });
        }
        if (path.startsWith('/api/')) return r.fulfill({ json: {} });
        if (path === '/sw.js') return r.abort('blockedbyclient');
        if (path === '/dag/')
          return r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Offline graph</title>' });
        if (path.startsWith('/dag-api/')) return r.fulfill({ json: {} });
        const file = resolve(root, '.' + (req.isNavigationRequest() ? '/build/index.html' : path));
        if (
          !file.startsWith(root + sep) ||
          !types[extname(file)] ||
          !(await stat(file).catch(() => null))?.isFile()
        )
          return r.fulfill({ status: 404 });
        return r.fulfill({ path: file, contentType: types[extname(file)] });
      });
      const page = await context.newPage();
      page.setDefaultTimeout(9000);
      page.on('pageerror', (e) => issues.push(e.name + ' ' + e.message.slice(0, 100)));
      page.on('popup', () => issues.push('unexpected popup'));
      await page.addInitScript({
        content: `(() => {
    if(window!==window.top || location.origin!=='https://covex.studio')return;
    if('serviceWorker' in navigator)navigator.serviceWorker.register=async()=>({});
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{if(window.deny)throw Error('disabled');window.copied=text;}}});
    localStorage.setItem(${JSON.stringify(TERMS_ACCEPTED_KEY)},'1');
    localStorage.setItem('covex_connected_wallet','${hosted ? 'CovexWeb' : 'Covex'}');
    localStorage.setItem('covex_connected_wallet_at',String(Date.now()));
    localStorage.setItem('covex_hosted_wallet_address','${address}');
    window.faults=0;window.revokes=0;window.connections=0;
    if(${hosted})return;
    window.reading={available:'879000000'};
    const PAGE_MESSAGES=${JSON.stringify(PAGE_MESSAGES)},PROVIDER_EVENTS=${JSON.stringify(PROVIDER_EVENTS)};
    window.covex=(${createCovexProvider.toString()})(async(type)=>{
      switch(type){
        case PAGE_MESSAGES.REQUEST_ACCOUNTS:window.connections++;return [window.next||'${address}'];
        case PAGE_MESSAGES.DISCONNECT:window.revokes++;return true;
        case PAGE_MESSAGES.GET_ACCOUNTS:return [window.next||'${address}'];
        case PAGE_MESSAGES.GET_NETWORK:return 'mainnet';
        case PAGE_MESSAGES.GET_PUBLIC_KEY:return window.next ? '2d'.repeat(32) : '${xonly}';
        case PAGE_MESSAGES.GET_BALANCE:if(window.hold)await window.hold;return window.reading;
        default:window.faults++;throw new Error('Unsupported request');
      }
    });
 })();`,
      });
      await page.goto(origin + '/build', { waitUntil: 'domcontentloaded' });
      const button = page.locator('nav.site-header .wallet-account-trigger:visible').first();
      const menu = page.locator('#wallet-account-popover');
      const refresh = async () => {
        await menu.getByRole('button', { name: 'Refresh balance' }).click();
      };
      const shot = async (label) => {
        if (report) await page.screenshot({ path: report + '/' + engine + '-' + kind + '-' + label + '.png' });
      };
      const settle = () =>
        page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const status = async (expected) =>
        page.waitForFunction(
          (t) =>
            Array.from(document.querySelectorAll('.wallet-account-trigger')).some(
              (b) => b.getClientRects().length && b.title.includes(t),
            ),
          expected,
        );
      const rect = async () =>
        button.evaluate((a) => {
          const b = a.getBoundingClientRect();
          const v = a.querySelector('.wallet-account-value');
          return {
            width: b.width,
            height: b.height,
            left: b.left,
            right: b.right,
            viewport: innerWidth,
            overflow: a.scrollWidth - a.clientWidth,
            text: v.scrollWidth - v.clientWidth,
          };
        });
      const fits = async () => {
        const r = await rect();
        assert(
          r.height >= 40 && r.left >= 0 && r.right <= r.viewport + 1 && r.overflow <= 1 && r.text <= 1,
          engine + ' ' + kind + ' ' + JSON.stringify(r),
        );
      };
      await button.waitFor();
      await status('8.79 KAS');
      await page.getByText('SilverScript', { exact: true }).first().waitFor();
      await page.evaluate(() => document.fonts.ready);

      if(process.argv.includes('--spend')){
        const {verifySpend}=await import('./spend-workspace.mjs');
        await verifySpend({page,engine,shot,settle,widths,address});
        assert.deepEqual(issues,[]);
        await context.close();
        continue;
      }
      if(process.argv.includes('--library')){
        const {verifyLibrary}=await import('./studio-library.mjs');
        await verifyLibrary({page,origin,engine,button,menu,other,address,shot,settle,status,widths});
        assert.deepEqual(issues,[]);
        await context.close();
        continue;
      }

      await page.evaluate((a) => {
        localStorage.setItem(
          'covex:my-covenants',
          JSON.stringify([
            {
              txid: 'f'.repeat(64),
              index: 1,
              owner: a,
              sompi: '320000000',
              network: 'mainnet',
              contract: 'Safe',
              submission: 'confirmed',
              saved_at: Date.now(),
            },
          ]),
        );
        dispatchEvent(new Event('covex:studio-projects'));
      }, address);
      const sizes = [...widths, 393, 820, 844];
      for (const width of sizes) {
        await page.setViewportSize({ width, height: width === 568 ? 320 : width === 844 ? 390 : width < 600 ? 844 : 960 });
        await settle();
        await shot(width + '-connected');
        await fits();
        const txt = await button.innerText();
        assert.match(txt, /8\.79 KAS/);
        if (width <= 1099) {
          assert.equal(txt.trim(), '8.79 KAS');
          assert(await button.evaluate(el => {
            const logo = el.querySelector('img');
            const a = logo.getBoundingClientRect();
            const b = el.querySelector('.wallet-account-value').getBoundingClientRect();
            return logo.complete && logo.naturalWidth > 0 && a.width >= 12 && a.right < b.left &&
              Math.abs(a.top + a.height / 2 - b.top - b.height / 2) <= 1;
          }));
        } else {
          assert.deepEqual(await button.locator('.wallet-account-id span').allTextContents(),[address.slice(0,11),address.slice(-8)]);
          assert(txt.includes(address.slice(-8)));
        }
        assert.doesNotMatch(txt, /≈|Account|Address ending/i);
        assert((await button.getAttribute('aria-description')).includes(address));
        assert.equal(
          await button.locator('.wallet-account-id').evaluate((e) => getComputedStyle(e).borderRightWidth),
          '0px',
        );
        await button.tap();
        await menu.waitFor();
        await menu.locator('.wallet-menu-amount').waitFor();
        await shot(width + '-panel');
        const receive = menu.getByRole('button', { name: 'Receive KAS', exact: true });
        assert.equal(await receive.getAttribute('aria-expanded'), 'false');
        if ([320, 390, 568, 1440].includes(width)) {
          const code = menu.getByRole('img', { name: 'Receive KAS on mainnet' });
          await receive.tap();
          await code.waitFor();
          assert.equal(await receive.getAttribute('aria-expanded'), 'true');
          assert.equal(await menu.locator('textarea.wallet-full-address').inputValue(), address);
          await code.scrollIntoViewIfNeeded();
          await settle();
          const qr = await code.boundingBox();
          assert(await code.evaluate(el => el.clientWidth === 168 && el.clientHeight === 168));
          assert(qr && qr.width >= 144 && Math.abs(qr.width - qr.height) < 0.001 && qr.x >= 0 && qr.x + qr.width <= width);
          assert(await code.evaluate(el => el.contains(document.elementFromPoint(
            el.getBoundingClientRect().left + el.clientWidth / 2, el.getBoundingClientRect().top + el.clientHeight / 2))));
          await shot(width + '-receive');
          await receive.focus();
          await page.keyboard.press('Enter');
          await code.waitFor({state:'detached'});
          assert.equal(await receive.getAttribute('aria-expanded'), 'false');
        }
        assert(await menu.evaluate((el) => el.clientWidth >= el.scrollWidth - 1));
        const full=menu.getByLabel('Full wallet address');
        assert.equal(await full.inputValue(),address);
        assert(await full.isVisible());
        await page.evaluate(()=>document.fonts.ready);
        assert(await full.evaluate(e=>e.readOnly && e.scrollWidth<=e.clientWidth+1 && e.scrollHeight<=e.clientHeight+1));
        await full.tap();
        assert(await full.evaluate(e=>e.selectionStart===0 && e.selectionEnd===e.value.length));
        const close = menu.getByRole('button', { name: 'Close account menu' });
        assert(await close.isVisible());
        assert.equal(await button.getAttribute('aria-expanded'), 'true');
        const anchor = await button.boundingBox();
        const card = await menu.boundingBox();
        assert(card.x >= 10 && card.x + card.width <= width - 10);
        assert(Math.abs(card.y - anchor.y - anchor.height - 6) <= 1);
        assert(card.y + card.height <= page.viewportSize().height - 10);
        assert(Math.abs(card.x + card.width - Math.max(card.width + 12, anchor.x + anchor.width)) <= 2);
        assert.equal(await full.inputValue(),address);
        assert.equal(await full.evaluate(e=>e.getBoundingClientRect().right<=e.nextElementSibling.getBoundingClientRect().left+1),true);
        assert.equal(await menu.locator('.wallet-report-label').count(), 0);
        const disconnect = menu.locator('.wallet-menu-disconnect');
        await disconnect.scrollIntoViewIfNeeded();
        await settle();
        assert(await disconnect.evaluate(el => {
          const r = el.getBoundingClientRect();
          return r.bottom <= innerHeight && el.contains(document.elementFromPoint(r.left + 20, r.top + r.height / 2));
        }));
        assert(await close.evaluate(el => {
          const r = el.getBoundingClientRect();
          return el.contains(document.elementFromPoint(r.left + 10, r.top + 10));
        }));
        assert.equal(await menu.locator('.wallet-switch-instructions').count(), 0);
        assert.equal(
          await menu.locator('.wallet-menu-disconnect').evaluate((e) => getComputedStyle(e).borderWidth),
          '0px',
        );
        assert.equal(
          await menu.getByRole('link', { name: 'Portfolio & covenants' }).getAttribute('href'),
          '/address/' + encodeURIComponent(address),
        );
        assert.equal(
          await menu.getByRole('link', { name: 'Placement payments' }).getAttribute('href'),
          '/treasury',
        );
        assert(
          await menu.getByRole('link', { name: 'View on explorer' }).getAttribute('href') ===
            'https://kaspa.stream/addresses/' + address,
        );
        await close.tap();
        await menu.waitFor({ state: 'detached' });
        assert.equal(await button.getAttribute('aria-expanded'), 'false');
        assert(await button.evaluate((el) => el === document.activeElement));
        await button.tap();
        await menu.waitFor();
        await menu.getByRole('button', { name: 'Copy address' }).tap();
        await menu.getByText('Address copied', { exact: true }).waitFor({ state: 'attached' });
        assert.equal(await page.evaluate(() => window.copied), address);
        await page.keyboard.press('Escape');
        await menu.waitFor({ state: 'detached' });
        await page.waitForFunction(() => document.activeElement?.classList.contains('wallet-account-trigger'));
        assert(await button.evaluate((el) => el === document.activeElement));
      }
      await page.setViewportSize({ width: 320, height: 720 });
      await settle();
      await button.tap();
      await menu.waitFor();
      await page.setViewportSize({ width: 568, height: 320 });
      await page.waitForFunction(() => {
        const panel = document.querySelector('#wallet-account-popover');
        return panel && panel.getBoundingClientRect().bottom <= innerHeight && panel.scrollHeight > panel.clientHeight;
      });
      await page.setViewportSize({ width: 320, height: 720 });
      await page.waitForFunction(() => {
        const panel = document.querySelector('#wallet-account-popover');
        return panel && panel.getBoundingClientRect().right <= innerWidth && panel.scrollHeight === panel.clientHeight;
      });
      await button.tap();
      await menu.waitFor({ state: 'detached' });
      await button.focus();
      await page.keyboard.press('Enter');
      await menu.waitFor();
      await page.waitForFunction(() => document.activeElement?.classList.contains('wallet-menu-refresh'));
      await page.keyboard.press('Shift+Tab');
      await menu.waitFor({ state: 'detached' });
      await button.tap();
      await menu.waitFor();
      await page.mouse.click(5, 150);
      await menu.waitFor({ state: 'detached' });
      await button.tap();
      await menu.waitFor();
      if (hosted) backend = '447100000';
      else
        await page.evaluate(() => {
          window.reading = {
            available: '447100000',
            confirmed: '500000000',
            reserved: '10000000',
            unconfirmed: 14,
            pending: 1,
          };
        });
      await refresh();
      await status('4.471 KAS');
      if (!hosted) {
        for (const name of ['Confirmed', 'Reserved', 'Unconfirmed', 'Pending'])
          await menu.getByText(name, { exact: true }).waitFor();
      }
      assert.match(await button.innerText(), /4\.47 KAS/);
      assert.equal(await menu.locator('.wallet-menu-amount').innerText(), '4.471');
      await shot('fraction');
      if (!hosted) {
        await page.evaluate(() => {
          window.reading = { available: '447100000', estimated: true };
        });
        await refresh();
        await status('Estimated available');
        assert.match(await button.innerText(), /Est\./);
        await fits();
        await menu.getByText('Estimated available', { exact: true }).waitFor();
        await shot('estimate');
        await page.evaluate(() => { window.reading = { available: '18446744073709551615', estimated: true }; });
        await refresh();
        await status('184467440737.09551615 KAS');
        await fits();
        assert.equal((await button.innerText()).trim(), 'Estimated');
        await menu.getByText('Estimated available', { exact: true }).waitFor();
      }
      for (const [sompi, exact] of [
        ['0', '0'],
        ['1', '0.00000001'],
        ['999999000000', '9999.99'],
        ['18446744073709551615', '184467440737.09551615'],
      ]) {
        if (hosted) backend = sompi;
        else
          await page.evaluate((value) => {
            window.reading = { available: value };
          }, sompi);
        await refresh();
        await status(exact + ' KAS');
        await fits();
        assert.equal(await menu.locator('.wallet-menu-amount').innerText(), exact);
        const shown = { '0': '0', '0.00000001': '<0.01', '9999.99': '9999.99', '184467440737.09551615': '184.46B' };
        assert.equal((await button.innerText()).trim(), shown[exact] + ' KAS');
        await shot('value-' + exact);
      }
      if (hosted) backendAddress = 'other';
      else
        await page.evaluate(() => {
          window.reading = { available: '5', stale: true };
        });
      await refresh();
      await status('Unavailable');
      await fits();
      assert.equal(await menu.locator('.wallet-menu-amount').count(), 0);
      if (!hosted) {
        await page.evaluate(() => { window.hold = new Promise((resolve) => { window.release = resolve; }); });
        await refresh();
        await status('Checking');
        await fits();
        await shot('loading');
        await page.evaluate(() => window.release());
        await status('Unavailable');
      }
      await page.evaluate(() => {
        window.deny = true;
      });
      await menu.getByRole('button', { name: 'Copy address' }).tap();
      await menu.getByText(/manually/).waitFor();
      assert.equal(await menu.getByRole('textbox').inputValue(), address);
      await shot('unavailable');
      await page.keyboard.press('Escape');
      await menu.waitFor({ state: 'detached' });
      await button.tap();
      await menu.getByRole('button', { name: 'Switch account' }).tap();
      await menu.locator('.wallet-switch-instructions').waitFor();
      await shot('switch');
      await menu.getByRole('button', { name: 'Cancel switch' }).tap();
      assert.equal(await page.evaluate(() => window.revokes), 0);
      if (!hosted) {
        await menu.getByRole('button', { name: 'Switch account' }).tap();
        await menu.getByRole('button', { name: 'Disconnect to switch' }).tap();
        const reconnect = page.getByRole('dialog', { name: 'Connect Wallet' });
        await reconnect.waitFor();
        assert.equal(await page.evaluate(() => window.revokes), 1);
        assert.equal(await page.evaluate(() => window.connections), 0);
        await page.evaluate((next) => {
          window.next = next;
          window.reading = { available: '1100000000' };
        }, other);
        await reconnect.locator('[data-wallet-id="Covex"]').tap();
        await status('11 KAS');
        assert((await button.getAttribute('title')).includes(other));
        await button.tap();
      }
      // The hosted provider may request a revoke window only after Disconnect.
      // A blocked popup must not prevent local disconnection.
      if (hosted) {
        assert.deepEqual(issues, []);
        await page.evaluate(() => {
          window.open = () => null;
        });
      }
      await menu.getByRole('button', { name: 'Disconnect', exact: true }).tap();
      await menu.waitFor({ state: 'detached' });
      await page.locator('nav.site-header [aria-label="Connect wallet"]:visible').first().waitFor();
      assert.equal(await page.evaluate(() => window.faults), 0);
      assert.deepEqual(issues, []);
      console.log(
        engine,
        kind,
        sizes.length,
        'Build widths, exact amounts, compact floor, zero, u64, pending breakdown where reported, stale refusal, copy, clipboard denied, focus return, switch, disconnect passed',
      );
      await context.close();
    }
  } finally {
    await browser.close();
  }
}
