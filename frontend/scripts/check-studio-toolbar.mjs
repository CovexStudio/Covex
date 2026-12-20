// Isolated fixture. Run from frontend after building. No signing method or live requests.
import { chromium, firefox, webkit } from 'playwright';
import assert from 'node:assert/strict';
import { createCovexProvider } from '../src/wallet/ext/providerShape.js';
import { PAGE_MESSAGES, PROVIDER_EVENTS } from '../src/wallet/ext/messages.js';
import { encodeKaspaAddress } from '../src/lib/multiparty/kaspaAddress.js';
import { TERMS_ACCEPTED_KEY } from '../src/lib/legalGate.js';
const origin = 'https://covex.studio',
  address = encodeKaspaAddress(Buffer.from('2a'.repeat(32), 'hex'));
import fs from 'node:fs/promises';
import path from 'node:path';
const id = 'c4'.repeat(32),
  tx = 'ae'.repeat(32);
const dist = path.resolve(process.env.FRONTEND_DIST || 'dist');
const report = process.env.COVEX_REPORTS;
if (report) await fs.mkdir(report, { recursive: true });
const alt = encodeKaspaAddress(Buffer.from('2d'.repeat(32), 'hex'));
const mime = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.wasm': 'application/wasm',
};
const browsers = process.argv.slice(2);
for (const name of browsers.length ? browsers : ['chromium', 'firefox', 'webkit']) {
  const engine = { chromium, webkit, firefox }[name];
  const b = await engine.launch({
    executablePath: engine === webkit ? process.env.WEBKIT_EXECUTABLE_PATH : undefined,
  });
  try {
    for (const [label, entry, creator] of [
      ['fix', '/covenant/' + id + '/fix', true],
      ['shortcut', '/studio/' + id, true],
      ['nonowner', '/covenant/' + id + '/studio', false],
    ]) {
      const c = await b.newContext({
        hasTouch: true,
        viewport: { width: 390, height: 844 },
        serviceWorkers: 'block',
        reducedMotion: 'reduce',
      });
      const p = await c.newPage(),
        errors = [],
        writes = [];
      p.setDefaultTimeout(13000);
      await c.routeWebSocket('**/*', (ws) => ws.close());
      await c.route('**/*', async (r) => {
        const u = new URL(r.request().url()),
          k = u.pathname;
        if (r.request().method() !== 'GET') {
          writes.push(k.split('/')[2]);
          return r.abort();
        }
        if (u.origin !== origin) return r.abort();
        if (k.startsWith('/api/')) {
          const cov = {
            creator_addr: creator ? address : alt,
            name: 'Training match',
            covenant_id: id,
            tx_id: tx,
            network: 'mainnet',
            amount_kaspa: 1.25,
            funding_state: 'funded',
            spendable: true,
            is_active: true,
            redeem_script_hex: '5387',
            description: 'Invitation to an isolated match',
          };
          const json =
            k === '/api/covenants/' + id
              ? { success: true, covenant: cov }
              : k === '/api/terminal-config/' + id
                ? { success: true, revision: 2, config: {}, ui_html: '' }
                : {
                    ok: true,
                    projects: [],
                    ids: [],
                    covenants: [],
                    removed: [],
                    events: [],
                    instances: [],
                    actions: [],
                  };
          return r.fulfill({ json });
        }
        const file = path.resolve(dist, '.' + (r.request().isNavigationRequest() ? '/index.html' : k));
        if (!file.startsWith(dist + '/')) return r.abort();
        try {
          return await r.fulfill({ body: await fs.readFile(file), contentType: mime[path.extname(file)] });
        } catch {
          return r.fulfill({ status: 404, body: '' });
        }
      });
      p.on('pageerror', (e) => errors.push(e.name));
      await p.addInitScript({
        content: `if (top===window&&location.origin==='https://covex.studio') {
 localStorage.setItem('${TERMS_ACCEPTED_KEY}','1');
 localStorage.setItem('covex_connected_wallet','Covex');
 localStorage.setItem('covex_connected_wallet_at',String(Date.now()));
 localStorage.setItem('covex_hosted_wallet_address','${address}');
 const PAGE_MESSAGES=${JSON.stringify(PAGE_MESSAGES)},PROVIDER_EVENTS=${JSON.stringify(PROVIDER_EVENTS)};
 window.covex=(${createCovexProvider.toString()})(async(type)=>{
 switch(type){
 case PAGE_MESSAGES.REQUEST_ACCOUNTS:
 case PAGE_MESSAGES.GET_ACCOUNTS:return ['${address}'];
 case PAGE_MESSAGES.GET_NETWORK:return 'mainnet';
 case PAGE_MESSAGES.GET_PUBLIC_KEY:return '2a'.repeat(32);
 case PAGE_MESSAGES.GET_BALANCE:return {available:'879000000'};
 default:throw Error('Unsupported request')
 }})}`,
      });

      await p.goto(origin + entry, { waitUntil: 'domcontentloaded' });
      const capture = async (type) => {
        await p.evaluate(() => document.fonts.ready);
        if (report)
          await p.screenshot({
            path: path.join(report, 'canvas-' + label + '-' + name + '-' + type + '.png'),
          });
      };
      try {
        const auth = p.getByTestId('studio-more').first(),
          gate = p.locator('section[aria-label="Open the Studio"]');
        await (creator ? auth : gate).waitFor();
        assert(new URL(p.url()).pathname === '/covenant/' + id + '/studio');
        if (!creator) {
          assert.equal(await p.getByTestId('studio-publish').count(), 0);
          assert((await gate.innerText()).includes('another wallet'));
        }
        for (const w of [390, 1366, 320, 768, 1024]) {
          await p.setViewportSize({ width: w, height: w < 550 ? 844 : 930 });
          await p.waitForTimeout(330);
          await capture(w);
          assert((await p.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 2);
          if (creator) {
            const result = await p.getByTestId('studio-publish').evaluate((el) => {
              const style = getComputedStyle(el);
              const l = (rgb) => {
                const [r, g, b] = rgb
                  .match(/[0-9.]+/g)
                  .slice(0, 3)
                  .map((n) => Number(n) / 255)
                  .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
                return 0.2126 * r + 0.7152 * g + 0.0722 * b;
              };
              const bg = l(style.backgroundColor),
                fg = l(getComputedStyle(el.querySelector('span')).color);
              const rects = [...el.closest('.cvx-studio-toolbar').querySelectorAll('button,a')]
                .filter((n) => n.getClientRects().length)
                .map((n) => n.getBoundingClientRect());
              const clash = rects.some((r, i) =>
                rects
                  .slice(i + 1)
                  .some(
                    (b) =>
                      Math.min(r.right, b.right) - Math.max(r.left, b.left) > 1 &&
                      Math.min(r.bottom, b.bottom) - Math.max(r.top, b.top) > 1,
                  ),
              );
              const undo = document.querySelector('[aria-label="Undo last block change"]');
              const range = document.createRange();
              if (undo) range.selectNodeContents(undo.lastChild);
              return {
                ratio: (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05),
                clash,
                wrap: undo && undo.offsetWidth && range.getClientRects().length > 1,
              };
            });
            assert(result.ratio >= 4.5, 'Insufficient contrast on Studio action');
            assert(!result.wrap, 'Undo label wraps');
            assert(!result.clash, 'Toolbar actions overlap');
            await p.getByTestId('studio-publish').click({ trial: true });
            await auth.click();
            await p.locator('#studio-more-tools:visible').waitFor();
            await capture(w + '-open');
            await p.keyboard.press('Escape');
            await p.locator('#studio-more-tools').waitFor({ state: 'hidden' });
          }
        }
        assert.deepEqual(errors, []);
        assert.deepEqual(writes, []);
        console.log(label, name, creator ? 'owner' : 'other', '320,390,768,1024,1366 passed');
      } catch (e) {
        await capture('issue');
        console.log(label, name, errors, writes.length);
        throw e;
      }
      await c.close();
    }
  } finally {
    await b.close();
  }
}
