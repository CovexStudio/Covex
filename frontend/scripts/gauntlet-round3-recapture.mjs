#!/usr/bin/env node
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ORIGIN = 'https://covex.studio';
const OUT = '/tmp/covex-gauntlet/round3';
mkdirSync(OUT, { recursive: true });

const WELCOME = {
  terms: '1.3',
  risk: '1.3',
  privacyAck: '1.3',
  acceptedAt: Date.now(),
};

const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const notes = [];

async function shot(contextOpts, path, name, extra = async () => {}, { accept = false } = {}) {
  const context = await browser.newContext({
    serviceWorkers: 'block',
    ...contextOpts,
  });
  if (accept) {
    await context.addInitScript((record) => {
      localStorage.setItem('covex.welcome.v1', JSON.stringify(record));
      localStorage.setItem('covex_terms_accepted', '1');
    }, WELCOME);
  }
  const page = await context.newPage();
  const dagHits = [];
  const pageErrors = [];
  page.on('request', (req) => {
    if (req.url().includes('/dag-api/')) dagHits.push(req.url());
  });
  page.on('pageerror', (err) => pageErrors.push(String(err)));
  await page.goto(`${ORIGIN}${path}?v=${Date.now()}`, { waitUntil: 'domcontentloaded', timeout: 55000 });
  await extra(page);
  await page.waitForTimeout(2500);
  const facts = await page.evaluate(() => ({
    notice: !!document.querySelector('[data-welcome-notice]'),
    h1: document.querySelector('h1')?.textContent?.trim()?.slice(0, 100) || '',
    err: document.body?.innerText?.includes('Something went wrong') || false,
    errDetail: document.querySelector('.text-red-400, [class*="text-red"]')?.textContent?.trim()?.slice(0, 120) || '',
    dag: !!document.querySelector('.dag-background, [data-testid="dag-pow-cue"]'),
    powCovered: document.querySelector('[data-testid="dag-pow-cue"]')?.getAttribute('data-pow-covered') || '',
    names: [...document.querySelectorAll('[data-event-face] h3')].map((n) => n.textContent.trim()).slice(0, 20),
    closed: [...document.querySelectorAll('[data-live-status="closed"]')].length,
    generic: [...document.querySelectorAll('[data-event-face] h3')].map((n) => n.textContent.trim()).filter((t) => /^p2sh|your key|^covenant$/i.test(t)),
    qr: !!document.querySelector('[data-studio-block="proof-qr"]'),
    showQr: [...document.querySelectorAll('button')].some((b) => /show qr/i.test(b.textContent || '')),
    entry: [...document.scripts].map((s) => s.src).find((s) => s.includes('/assets/index-')) || '',
  }));
  await page.screenshot({ path: join(OUT, name), fullPage: false });
  await context.close();
  notes.push({ path, name, dagHits: dagHits.length, pageErrors, ...facts });
  console.log(JSON.stringify({
    path,
    name,
    dagHits: dagHits.length,
    notice: facts.notice,
    h1: facts.h1,
    err: facts.err,
    errDetail: facts.errDetail,
    dag: facts.dag,
    closed: facts.closed,
    generic: facts.generic,
    showQr: facts.showQr,
    names: facts.names.slice(0, 10),
    errors: pageErrors.slice(0, 3),
    entry: facts.entry.split('/').pop(),
  }));
}

await shot({ viewport: { width: 390, height: 844 } }, '/', 'home-390.png');
await shot({ viewport: { width: 1440, height: 900 } }, '/', 'home-1440.png', async (page) => {
  await page.locator('#explorer-results').scrollIntoViewIfNeeded().catch(() => {});
  await page.waitForSelector('[data-event-face]', { timeout: 20000 }).catch(() => {});
});
await shot({ viewport: { width: 360, height: 800 } }, '/', 'home-360.png', async (page) => {
  await page.locator('#explorer-results').scrollIntoViewIfNeeded().catch(() => {});
}, { accept: true });
await shot({ viewport: { width: 1280, height: 800 } }, '/', 'home-1280.png', async (page) => {
  await page.locator('#explorer-results').scrollIntoViewIfNeeded().catch(() => {});
  await page.waitForSelector('[data-event-face]', { timeout: 20000 }).catch(() => {});
}, { accept: true });
await shot({ viewport: { width: 1440, height: 900 } }, '/terms', 'terms-1440.png', async () => {}, { accept: true });
await shot({ viewport: { width: 1440, height: 900 } }, '/sandbox', 'sandbox-1440.png', async () => {}, { accept: true });
await shot(
  { viewport: { width: 1440, height: 900 } },
  '/covenant/d294126399a145e3d21281f85e8af1d42457fb735ed889320077fe7c27c4fcf1',
  'lucky-1440.png',
  async (page) => {
    await page.waitForSelector('h1, [data-studio-block], [data-live-board]', { timeout: 25000 }).catch(() => {});
  },
  { accept: true },
);
await shot(
  { viewport: { width: 1440, height: 900 } },
  '/covenant/f010c76cf04ac928cfcaa3d359c52047fd53b42c203a1a521a1698586166cd2c',
  'deadman-1440.png',
  async (page) => {
    await page.waitForSelector('h1, [data-studio-block], [data-live-board]', { timeout: 25000 }).catch(() => {});
  },
  { accept: true },
);
await shot(
  { viewport: { width: 1440, height: 900 } },
  '/covenant/84918a3a51eb190604859316de39e2f88bdcee751d7a08dbdb4730adafba6a35',
  'chess-1440.png',
  async (page) => {
    await page.waitForSelector('h1, [data-studio-block], [data-chess-board], [data-live-board]', { timeout: 25000 }).catch(() => {});
  },
  { accept: true },
);

await browser.close();
writeFileSync(join(OUT, 'report.json'), JSON.stringify({ overlay: 'round3', notes }, null, 2));
console.log('ROUND3_RECAPTURE_DONE', OUT);
