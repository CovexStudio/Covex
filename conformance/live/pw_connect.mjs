// Throwaway profile: import the TEST wallet into the hosted Covex Wallet and connect it to covex.studio.
import { chromium } from 'playwright'; import crypto from 'node:crypto';
import { MNEMONIC, redact } from './lib/redact.mjs';
export async function connect(width = 1440) {
  const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const ctx = await b.newContext({ viewport: { width, height: 900 } });
  const p = await ctx.newPage();
  const errors = [];
  p.on('console', (m) => { if (m.type() === 'error') errors.push(redact(m.text()).slice(0, 200)); });
  await p.goto('https://covex.studio/claim', { waitUntil: 'load', timeout: 45000 });
  await p.waitForTimeout(1500);
  await p.getByRole('button', { name: 'Dismiss' }).click().catch(() => {});
  await p.getByRole('button', { name: 'Connect wallet' }).first().click();
  await p.waitForTimeout(800);
  await p.click('[data-wallet-id=CovexWeb]');
  await p.waitForTimeout(1200);
  const popP = ctx.waitForEvent('page', { timeout: 20000 });
  await p.getByRole('button', { name: /Continue to Covex/ }).click();
  const w = await popP; await w.waitForLoadState('load'); await w.waitForTimeout(1500);
  const log = (t) => console.log(redact(t));
  log('WALLET1: ' + (await w.evaluate(() => document.body.innerText)).slice(0, 800).replace(/\s+/g, ' '));
  await w.click('#setup-tab-restore');
  await w.fill('#import-mnemonic', MNEMONIC);
  const pass = crypto.randomBytes(12).toString('hex');
  await w.fill('#import-pass', pass); await w.fill('#import-pass-confirm', pass);
  await w.locator('#import-form button[type=submit], #import-form button').last().click();
  await w.waitForTimeout(4000);
  log('WALLET2: ' + (await w.evaluate(() => document.body.innerText)).slice(0, 1500).replace(/\s+/g, ' '));
  return { b, ctx, p, w, errors, log };
}
if (process.argv[1].endsWith('pw_connect.mjs')) {
  const s = await connect();
  await s.w.screenshot({ path: 'shots/wallet_after_import.png' });
  await s.p.waitForTimeout(2000);
  s.log('SITE: ' + (await s.p.evaluate(() => document.body.innerText)).slice(0, 600).replace(/\s+/g, ' '));
  await s.b.close();
}
