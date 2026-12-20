// Run from frontend after npm run build:extension. A fresh, empty profile
// only asks to connect. No vault, address, signer or network is required.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { chromium } from 'playwright';
import { APPROVAL_STORE_KEY, APPROVAL_CONNECT_REQUEST_TIMEOUT_MS } from '../src/wallet/ext/approvalContract.js';

const extension = fileURLToPath(new URL('../../wallet/extension/dist', import.meta.url));
const manifest = JSON.parse(readFileSync(new URL('../../wallet/extension/manifest.json', import.meta.url)));
const url = 'https://review.invalid/chess/fixture?mode=review#board';
const context = await chromium.launchPersistentContext('', {
  channel: 'chromium', headless: true,
  args: [
    '--disable-extensions-except=' + extension, '--load-extension=' + extension,
    '--disable-background-networking', '--disable-sync', '--disable-component-update',
    '--host-resolver-rules=MAP * ~NOTFOUND',
  ],
});
try {
  context.setDefaultTimeout(7500);
  await context.route('**/*', route => route.request().url() === url.split('#')[0]
    ? route.fulfill({ contentType: 'text/html', body: '<button>Connect</button>' })
    : route.abort());
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  assert.equal(await worker.evaluate(() => chrome.runtime.getManifest().version), manifest.version);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.name));
  const pending = async count => {
    for (let n = 0; n < 80; n++) {
      const queued = await worker.evaluate(async key => {
        const data = (await chrome.storage.local.get(key))[key];
        return data?.items?.length || 0;
      }, APPROVAL_STORE_KEY);
      if (queued === count) return;
      await wait(50);
    }
    assert.fail('Expected ' + count + ' pending reviews in the isolated extension');
  };
  const prepare = async () => {
    assert.equal(page.url(), url);
    assert.deepEqual(await page.evaluate(async () => [
      window.covex?.isCovex === true, Object.isFrozen(window.covex),
      await window.covex.getNetwork(), (await window.covex.getAccounts()).length,
    ]), [true, true, 'mainnet', 0]);
    await page.evaluate(() => {
      window.replies = [];
      document.querySelector('button').onclick = () => {
        window.review = window.covex.requestAccounts();
        window.review.then(() => replies.push('unexpected approval'), error => replies.push(error.message));
      };
    });
  };
  const open = async () => {
    await page.bringToFront();
    await page.click('button');
    await pending(1);
  };
  const refusal = async (count, reason) => {
    await page.waitForFunction(count => window.replies.length === count, count);
    assert.match(await page.evaluate(() => window.replies.at(-1)), reason);
    await pending(0);
  };

  await page.goto(url);
  await prepare();
  await open();
  await page.evaluate(() => {
    window.previous = window.review;
    window.review.cancelCovexReview();
  });
  await refusal(1, /cancel/i);
  await open();
  await page.evaluate(() => {
    window.previous.cancelCovexReview();
    window.dispatchEvent(new Event('pageshow'));
  });
  await pending(1);
  await page.evaluate(delta => {
    const now = Date.now;
    Date.now = () => now() + delta;
    window.dispatchEvent(new Event('focus'));
    Date.now = now;
  }, APPROVAL_CONNECT_REQUEST_TIMEOUT_MS);
  await refusal(2, /did not respond/i);
  await open();
  await page.evaluate(() => { location.hash = 'another'; });
  await refusal(3, /cancel/i);
  await page.evaluate(() => { location.hash = 'board'; });
  await open();
  await page.reload();
  await pending(0);
  await prepare();
  await open();
  await page.evaluate(() => window.covex.disconnect().then(() => undefined));
  await refusal(1, /disconnected|cancel|revoked/i);
  assert.equal(page.url(), url);
  assert.deepEqual(errors, []);
  console.log('Chromium MV3 ' + manifest.version + ' · empty profile · explicit cancel, retry isolation, suspended expiry, route change, exact reload, disconnect passed.');
} finally {
  await context.close();
}
