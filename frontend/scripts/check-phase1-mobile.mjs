// Run from frontend with node scripts/check-phase1-mobile.mjs. No wallet credentials,
// live API, real extension, or broadcast. The browser only sees a loopback test page.
import { chromium } from 'playwright';
import { createServer } from 'vite';
import assert from 'node:assert/strict';

const server = await createServer({ configFile: false,
  plugins: [{
    name: 'phase1-harness',
    resolveId(id) { return id === '/harness.js' ? id : null; },
    load(id) { if (id === '/harness.js') return "import React from 'react'; import { createRoot } from 'react-dom/client'; export { React, createRoot };"; },
  }],
  optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime'] }, server: { host: '127.0.0.1', port: 0, hmr: false } });
let browser;
try {
  await server.listen();
  const origin = new URL(server.resolvedUrls.local[0]).origin;
  browser = await chromium.launch();
  for (const mobile of [true, false]) {
    const page = await browser.newPage({ isMobile: mobile, hasTouch: mobile,
      userAgent: mobile ? 'Android Mobile' : 'Desktop Chromium',
      viewport: mobile ? { width: 390, height: 844 } : { width: 1366, height: 768 } });
    page.setDefaultTimeout(7000);
    const errors = [];
    page.on('pageerror', e => { console.error(e.message); errors.push(e.message); });
    page.on('popup', () => errors.push('Unexpected handoff'));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin || route.request().method() !== 'GET') {
        errors.push('Unexpected network request');
        return route.abort();
      }
      if (url.pathname === '/table') return route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' });
      return route.continue();
    });
    const exact = origin + '/table?turn=2#board';
    await page.goto(exact);
    await page.evaluate(async () => {
      const { React, createRoot } = await import('/harness.js');
      const { default: Sheet } = await import('/src/components/HostedConfirmSheet.jsx');
      const { useTicketApproval } = await import('/src/components/useTicketApproval.js');
      const { requestPlanSignature } = await import('/src/lib/signingRequest.js');
      const { payerFromClick } = await import('/src/lib/walletClick.js');
      window.calls = [];
      window.covex = {
        isCovex: true,
        requestAccounts: async () => ['mock'],
        getNetwork: async () => 'mock',
        signPskt: () => new Promise((resolve, reject) => {
          window.approve = resolve;
          window.decline = () => reject(new Error('Signature declined'));
        }),
      };
      function App() {
        const a = useTicketApproval();
        const [result, record] = React.useState('');
        async function confirm() {
          const run = a.start(1);
          try {
            await payerFromClick({ connect: async id => { window.calls.push(id); return { address: 'mock' }; } });
            const answer = await requestPlanSignature(window.covex, '{}', [{ index: 0 }], {}, window.covex.getNetwork, run.signal);
            record(answer);
            a.finish(run);
          } catch (e) { a.finish(run, { count: 1, error: e.message }); }
        }
        return React.createElement('main', {}, React.createElement('button', { onClick: () => a.show({ count: 1 }) }, 'Start'),
          React.createElement('output', {}, result), React.createElement(Sheet, { open: !!a.dialog, title: 'Review',
            waiting: a.dialog?.waiting, error: a.dialog?.error, onDecline: a.cancel, onConfirm: confirm }));
      }
      createRoot(document.querySelector('#root')).render(React.createElement(App));
    });
    const click = name => page.getByRole('button', { name, exact: true }).click();
    await click('Start');
    await click('Approve in Covex Wallet');
    await click('Cancel');
    await page.evaluate(() => window.approve('late'));
    assert.equal(await page.locator('output').textContent(), '');
    await click('Start');
    await click('Approve in Covex Wallet');
    await page.evaluate(() => window.decline());
    await page.getByRole('alert').waitFor();
    await click('Retry Sign');
    await page.evaluate(() => window.approve('accepted'));
    await page.getByText('accepted', { exact: true }).waitFor();
    assert.equal(page.url(), exact);
    assert.deepEqual(await page.evaluate(() => window.calls), Array(3).fill(mobile ? 'Covex' : 'CovexWeb'));
    assert.deepEqual(errors, []);
    console.log(mobile ? 'mobile passed' : 'desktop passed');
    await page.close();
  }
} finally {
  await browser?.close();
  await server.close();
}
