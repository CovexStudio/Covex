// Publish gate: load key routes of a built release in headless Chromium and fail if any page
// shows the error boundary ("Something went wrong") or throws an uncaught error.
// Usage: node scripts/check-render-routes.mjs <release-dir>
// Added 2026-12-08 after release 163022Z shipped a missing import (COVENANT_WALLET_IDS) that
// broke every page while the other gates stayed green.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const root = path.resolve(process.argv[2] || '');
if (!fs.existsSync(path.join(root, 'index.html'))) { console.error('check-render-routes: no index.html in ' + root); process.exit(2); }
const ROUTES = ['/', '/explore', '/pricing', '/build', '/sandbox', '/claim',
  '/studio/c/a2539c34e269e0e1ac5091f12976ce32474351957fd0a39554650509ea52bd5d'];
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2', '.wasm': 'application/wasm' };

const server = http.createServer((req, res) => {
  const url = decodeURIComponent(req.url.split('?')[0]);
  let f = path.join(root, url);
  if (!f.startsWith(root)) { res.writeHead(403); return res.end(); }
  if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, 'index.html');
  if (!fs.existsSync(f)) {
    if (url.startsWith('/api') || path.extname(url)) { res.writeHead(404); return res.end(); }
    f = path.join(root, 'index.html');
  }
  res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const launch = () => chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-gpu'], ...(process.env.COVEX_CHROME ? { executablePath: process.env.COVEX_CHROME } : {}) });
let bad = 0;
for (const route of ROUTES) {
  const browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  // A remembered extension wallet, so the wallet provider takes its connected paths on every page.
  await ctx.addInitScript(() => {
    try {
      localStorage.setItem('covex_connected_wallet', 'KasWare');
      localStorage.setItem('covex_connected_wallet_at', String(Date.now()));
    } catch {}
    const addr = 'kaspa:qz23cx0cls6mh05gj4e342pyvv0enq2gjm2qlu7q26yhgfp6u48lvydd0000';
    window.kasware = {
      requestAccounts: async () => [addr], getAccounts: async () => [addr], getNetwork: async () => 'kaspa_mainnet',
      getBalance: async () => ({ confirmed: '0', unconfirmed: '0', total: '0' }), getPublicKey: async () => '02' + '11'.repeat(32),
      on: () => {}, removeListener: () => {},
    };
  });
  let boundary = false;
  const errors = [];
  try {
    const page = await ctx.newPage();
    page.on('crash', () => errors.push('page crashed'));
    page.on('pageerror', (e) => errors.push(String(e.message || e).slice(0, 160)));
    try { await page.goto(`http://127.0.0.1:${port}${route}`, { waitUntil: 'domcontentloaded', timeout: 30000 }); } catch (e) { errors.push('load: ' + e.message.slice(0, 100)); }
    await page.waitForTimeout(4000);
    boundary = await page.evaluate(() => /Something went wrong/i.test(document.body ? document.body.innerText : '')).catch(() => null);
    if (boundary === null) { boundary = true; errors.push('page gone'); }
  } catch (e) { boundary = true; errors.push('browser: ' + String(e.message || e).split('\n')[0].slice(0, 120)); }
  const fail = boundary || errors.length > 0;
  if (fail) bad += 1;
  console.log(`check-render-routes ${fail ? 'FAIL' : 'ok'} ${route}${boundary ? ' error-boundary' : ''}${errors.length ? ' ' + JSON.stringify(errors) : ''}`);
  await browser.close().catch(() => {});
}
server.close();
console.log(bad ? `check-render-routes: ${bad} route(s) failed` : 'check-render-routes: ok');
process.exit(bad ? 1 : 0);
