// A real page and wallet review against an isolated, memory-only account.
// The only server is Vite on loopback. Browser requests off-origin are denied.
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { chromium, firefox, webkit } from 'playwright';

const fixture = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { schnorr } from '@noble/curves/secp256k1';
import { bytesToHex } from '@noble/hashes/utils';
import { expectedP2shScriptHex, hexToBytes } from '/src/lib/redeemer/covenantRedeemer.js';
import { encodeKaspaAddress, spendPlan } from '/src/lib/redeemer/__tests__/walletSignerFixtures.js';
import { spendPlanSighashHex } from '/src/lib/redeemer/spendSighash.js';
import { reviewWalletSpend } from '/src/lib/p2shSubmit.js';
import { HostedSiteChromeProvider } from '/src/lib/hostedSiteChrome.js';
import { WalletContext } from '/src/components/WalletContext.jsx';
import CovenantInteractive from '/src/pages/CovenantInteractive.jsx';

const root = createRoot(document.querySelector('main'));
const ephemeral = schnorr.utils.randomPrivateKey();
const pub = schnorr.getPublicKey(ephemeral);
const signerXonly = bytesToHex(pub);
const address = encodeKaspaAddress('kaspa', 0, pub);
const redeemHex = '20' + signerXonly + 'ac';
const script = expectedP2shScriptHex(hexToBytes(redeemHex));
const lock = encodeKaspaAddress('kaspa', 8, hexToBytes(script.slice(4, -2)));
let origin;
let alt;
const covenant = {
  outpoint_index: 3, address: lock, p2sh_address: lock, network: 'mainnet',
  redeem_script_hex: redeemHex, redeem_kind: 'singlesig', spendable: true, is_active: true,
  name: 'Isolated lock', amount_kaspa: 1, current_balance_kas: 3, verified_tier: 'FREE',
};
const log = window.calls = { prepare: 0, wallet: 0, sign: 0, submit: 0, mismatch: 0 };
let prepared, txid;
const wallet = { address, buildUri: () => '', activeWalletId: 'fixture', appNetwork: 'mainnet', canSignCovenant: true,
  prepareWalletWindow: () => { log.wallet++; return true; },
  signCovenantSpend: async (plan, opts) => {
    log.sign++;
    if (opts.signerXonly !== signerXonly || !opts.signal || plan.input.index !== window.index) log.mismatch++;
    if (window.hold) await new Promise(resolve => { window.finish = resolve; });
    if (opts.signal.aborted) window.cancelled = true;
    if (window.rejectSign) throw new Error('Rejected by test wallet.');
    if (window.spendDuringSign) window.gone = true;
    return { signatures: [{ index: 0, signature_hex: bytesToHex(schnorr.sign(prepared.sighash, ephemeral)) }] };
  },
};
const render = () => root.render(<WalletContext.Provider value={{...wallet}}>
  <HostedSiteChromeProvider><MemoryRouter key={origin} initialEntries={['/covenant/' + origin]}>
    <Routes><Route path="/covenant/:id" element={<CovenantInteractive/>}/></Routes>
  </MemoryRouter></HostedSiteChromeProvider></WalletContext.Provider>);
window.switchAccount = () => { wallet.address = lock; render(); };
window.changeNetwork = () => { wallet.appNetwork = 'testnet-10'; render(); };
function row(transactionId, index, amount) {
  return { outpoint: { transactionId, index }, utxoEntry: {
    amount, scriptPublicKey: { scriptPublicKey: script, version: 0 }, blockDaaScore: 100,
  } };
}
window.fetch = async (target, options) => {
  const url = String(target);
  if (url.endsWith('/status')) return Response.json({ network: 'mainnet', node_connected: true,
    node_sync: { mainnet: { connected: true, stalled: false, tip_daa: 300, lag: 0 } } });
  if (url.includes('/actions')) return Response.json({ actions: [] });
  if (url.includes('/covenants/')) return Response.json({ covenant });
  if (url.includes('/balance')) return Response.json({ balance: 300000000, balance_sompi: '300000000' });
  if (url.includes('/utxos')) {
    if (window.offline) throw new Error('Kaspa unavailable.');
    return Response.json(window.gone ? [] : [
      row(alt, 1, '200000000'),
      ...(window.noOrigin ? [] : [row(origin, 3, '100000000')]),
    ]);
  }
  if (url.endsWith('/prepare-spend')) {
    log.prepare++;
    const body = JSON.parse(options.body);
    const index = window.index;
    const transactionId = index === 1 ? alt : origin;
    if (body.deploy_tx_id !== transactionId || body.outpoint_index !== index ||
        body.destination_addr !== address || body.redeem_script_hex !== redeemHex || body.preimage_hex) log.mismatch++;
    const amount = (index === 1 ? 200000000 : 100000000) + (window.wrongAmount ? 1 : 0);
    const plan = spendPlan({ redeem_hex: redeemHex, destination_addr: address, branch: body.branch || '',
      input: { transaction_id: transactionId, index, amount_sompi: amount }, output_amount_sompi: amount - 10000 });
    const intent = { networkId: 'mainnet', kind: 'singlesig', signerXonly, transactionId, index,
      intendedDest: address, redeemHex, branch: plan.branch };
    prepared = { success: true, session_id: 'isolated', spend_plan: plan,
      signer_xonly: signerXonly, p2sh_address: lock, needs_preimage: false,
      sighash: spendPlanSighashHex(plan, { ...intent, payloadHex: plan.payload_hex }) };
    txid = reviewWalletSpend(prepared, intent).txid;
    return Response.json(prepared);
  }
  if (url.endsWith('/submit-signed')) {
    log.submit++;
    return Response.json({ success: true, spend_tx_id: window.wrongReply ? alt : txid });
  }
  if (options?.method === 'POST' && url.includes('/p2sh/')) log.mismatch++;
  return Response.json({});
};
window.resetScenario = values => {
  for (const name of ['noOrigin', 'wrongAmount', 'rejectSign', 'hold', 'spendDuringSign', 'gone', 'offline', 'wrongReply', 'cancelled']) {
    window[name] = false;
  }
  for (const name of Object.keys(log)) log[name] = 0;
  Object.assign(window, values);
  wallet.address = address;
  wallet.appNetwork = 'mainnet';
  origin = bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
  covenant.tx_id = origin;
  alt = bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
  flushSync(render);
};
`;

const server = await createServer({
  configFile: false, resolve: { alias: { '@': process.cwd() + '/src' } }, publicDir: false, logLevel: 'silent',
  server: { host: '127.0.0.1', port: 0, hmr: false },
  optimizeDeps: { noDiscovery: true, include: [
    'react', 'react-dom/client', 'react-dom', 'react/jsx-runtime', 'react/jsx-dev-runtime',
    'react-router-dom', 'framer-motion', 'lucide-react', 'sonner', '@noble/curves/secp256k1', '@noble/hashes/blake2b',
  ] },
  plugins: [{
    name: 'page-outpoint-fixture', enforce: 'pre',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url !== '/fixture') return next();
        res.setHeader('content-type', 'text/html');
        res.end('<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><main></main><script type="module" src="/fixture.jsx"></script>');
      });
    },
    resolveId(id) { if (id === '/fixture.jsx') return id; },
    load(id) { if (id === '/fixture.jsx') return fixture; },
  }],
});
try {
  await server.listen();
  const origin = new URL(server.resolvedUrls.local[0]).origin;
  for (const name of (process.argv.length > 2 ? process.argv.slice(2) : ['chromium', 'firefox', 'webkit'])) {
    const engine = { chromium, firefox, webkit }[name];
    const browser = await engine.launch({ executablePath: name === 'webkit' ? process.env.WEBKIT_EXECUTABLE_PATH : undefined });
    let stage = 'start';
    try {
      const page = await browser.newPage({ viewport: { width: 375, height: 720 } });
      page.setDefaultTimeout(7500);
      let errors = 0;
      page.on('pageerror', () => { errors++; });
      await page.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.origin !== origin) return route.abort();
        if (route.request().resourceType() === 'image') return route.fulfill({ status: 204 });
        return route.continue();
      });
      const open = page.locator('[data-opcode-action]').first();
      const dialog = page.getByRole('dialog');
      const counts = () => page.evaluate(() => Object.values(window.calls));
      await page.goto(origin + '/fixture');
      await page.waitForFunction(() => !!window.resetScenario);
      const start = async options => {
        await page.evaluate(values => window.resetScenario(values), { index: 3, ...options });
        await open.waitFor();
        await open.click();
      };
      const choose = async (another = false) => {
        await dialog.getByText('Choose a payment').waitFor();
        assert.deepEqual(await counts(), [0, 0, 0, 0, 0]);
        await dialog.getByText(another ? 'Other payment to this lock' : 'Recorded output').click();
      };
      const review = async () => {
        await dialog.getByText('Review this spend').waitFor();
        assert.deepEqual(await counts(), [1, 0, 0, 0, 0]);
      };
      const approve = () => dialog.getByText('Continue to wallet').click();
      const error = pattern => page.locator('#on-page-spend').getByText(pattern).first().waitFor();
      stage = 'cancel coin selection';
      await start();
      await dialog.getByText('Cancel').click();
      await error(/Review cancelled/);
      assert.deepEqual(await counts(), [0, 0, 0, 0, 0]);

      stage = 'other payment, second approval and escape';
      await start({ index: 1, noOrigin: true });
      await choose(true);
      await review();
      await dialog.getByText(/This is another payment/).waitFor();
      await dialog.getByText(/Input: 2.00000000 KAS/).waitFor();
      await page.keyboard.press('Escape');
      await error(/Review cancelled/);
      assert.deepEqual(await counts(), [1, 0, 0, 0, 0]);


      stage = 'unavailable node';
      await start({ offline: true });
      await error(/unavailable|Kaspa|read/i);
      assert.deepEqual(await counts(), [0, 0, 0, 0, 0]);

      stage = 'wrong amount';
      await start({ wrongAmount: true });
      await choose();
      await error(/does not match the selected output/);
      assert.deepEqual(await counts(), [1, 0, 0, 0, 0]);

      stage = 'wallet rejection';
      await start({ rejectSign: true });
      await choose();
      await approve();
      await error(/Rejected by test wallet/);
      assert.deepEqual(await counts(), [1, 1, 1, 0, 0]);

      stage = 'output spent during user approval';
      await start({ spendDuringSign: true });
      await choose();
      await approve();
      await error(/no longer available/);
      assert.deepEqual(await counts(), [1, 1, 1, 0, 0]);

      for (const change of ['switchAccount', 'changeNetwork']) {
        stage = 'cancel on ' + change;
        await start({ hold: true });
        await choose();
        await approve();
        await page.waitForFunction(() => window.calls.sign === 1);
        await page.evaluate(action => window[action](), change);
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
        await page.evaluate(() => window.finish());
        await page.waitForFunction(() => window.cancelled === true);
        assert.deepEqual(await counts(), [1, 1, 1, 0, 0]);
      }

      stage = 'unknown acknowledgement';
      await start({ wrongReply: true });
      await choose();
      await approve();
      await error(/Submission status is unknown/);
      assert.deepEqual(await counts(), [1, 1, 1, 1, 0]);

      stage = 'approved other payment';
      await start({ index: 1, noOrigin: true });
      await choose(true);
      await review();
      await approve();
      await page.waitForFunction(() => window.calls.submit === 1);
      await page.locator('#on-page-spend').waitFor({ state: 'hidden' });
      assert.deepEqual(await counts(), [1, 1, 1, 1, 0]);

      stage = 'two payments';
      await start();
      await choose();
      await review();
      await dialog.getByText(/Input: 1.00000000 KAS/).waitFor();
      await approve();
      await page.waitForFunction(() => window.calls.submit === 1);
      await page.locator('#on-page-spend').waitFor({ state: 'hidden' });
      assert.deepEqual(await counts(), [1, 1, 1, 1, 0]);
      assert.equal(errors, 0);
      console.log(name, 'passed isolated page payment review');
    } catch (error) {
      throw new Error(name + ' failed during ' + stage + ' (' + error.name + ')');
    } finally { await browser.close(); }
  }
} finally { await server.close(); }
