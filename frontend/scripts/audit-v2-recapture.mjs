#!/usr/bin/env node
import { capturePath } from './operator-paths.mjs';
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync, copyFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const ORIGIN = 'https://covex.studio';
const OUT = '/tmp/covex-gauntlet/audit-v2';
const DESK = capturePath('Covex_Gauntlet_20261023/audit-v2');
mkdirSync(OUT, { recursive: true });
mkdirSync(DESK, { recursive: true });
const WELCOME = { terms: '1.3', risk: '1.3', privacyAck: '1.3', acceptedAt: Date.now() };
const bust = Date.now();

const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const notes = [];

async function visit(viewport, name, path, waitMs = 900) {
  const context = await browser.newContext({ serviceWorkers: 'block', viewport });
  await context.addInitScript((record) => {
    localStorage.setItem('covex.welcome.v1', JSON.stringify(record));
    localStorage.setItem('covex_terms_accepted', '1');
  }, WELCOME);
  const page = await context.newPage();
  await page.goto(`${ORIGIN}${path}${path.includes('?') ? '&' : '?'}v=${bust}`, { waitUntil: 'domcontentloaded', timeout: 55000 });
  await page.waitForTimeout(waitMs);
  const facts = await page.evaluate(() => {
    const text = (document.body?.innerText || '').replace(/\s+/g, ' ');
    const h1 = [...document.querySelectorAll('h1')].map((n) => n.innerText.replace(/\n/g, ' | '));
    const faces = [...document.querySelectorAll('[data-event-face] h3, [data-event-face] h2')].map((n) => n.textContent.trim()).slice(0, 8);
    const entry = ([...document.scripts].map((s) => s.src).find((s) => s.includes('/assets/index-')) || '').split('/').pop();
    return {
      href: location.href,
      hash: location.hash,
      h1,
      faces,
      entry,
      seat: /\bseats?\b/i.test(text),
      percent98: /98 percent/i.test(text),
      prediction: /prediction/i.test(text),
      lucky: /\bLucky\b/.test(text),
      claimTx: !!document.querySelector('[aria-label="Funding tx id"]'),
      pow: /Fastest proof of work/i.test(text),
    };
  });
  const shot = join(OUT, name);
  await page.screenshot({ path: shot, fullPage: false });
  try { copyFileSync(shot, join(DESK, name)); } catch {}
  notes.push({ name, ...facts });
  console.log(JSON.stringify({ name, ...facts }));
  await context.close();
}

await visit({ width: 1440, height: 900 }, 'home-700-1440.png', '/', 700);
await visit({ width: 1440, height: 900 }, 'home-1440.png', '/', 2500);
await visit({ width: 390, height: 844 }, 'home-390.png', '/', 2500);
await visit({ width: 1440, height: 900 }, 'chess-1440.png', '/chess', 1800);
await visit({ width: 1440, height: 900 }, 'markets-1440.png', '/markets', 1800);
await visit({ width: 1440, height: 900 }, 'claim-1440.png', '/claim', 1800);
await visit({ width: 1440, height: 900 }, 'explore-1440.png', '/explore', 1200);

await browser.close();
writeFileSync(join(OUT, 'report.json'), JSON.stringify({ overlay: 'audit-v2', entry: 'index-Ba-0j-ot.js', notes }, null, 2));
if (existsSync(DESK)) writeFileSync(join(DESK, 'report.json'), JSON.stringify({ overlay: 'audit-v2', notes }, null, 2));
console.log('AUDIT_V2_RECAPTURE_DONE', OUT);
