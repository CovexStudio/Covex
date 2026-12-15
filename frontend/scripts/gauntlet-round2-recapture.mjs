#!/usr/bin/env node
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ORIGIN = 'https://covex.studio';
const OUT = '/tmp/covex-gauntlet/round2';
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const notes = [];

async function shot(contextOpts, path, name, extra = async () => {}) {
  const context = await browser.newContext({
    serviceWorkers: 'block',
    ...contextOpts,
  });
  const page = await context.newPage();
  const dagHits = [];
  page.on('request', (req) => {
    if (req.url().includes('/dag-api/')) dagHits.push(req.url());
  });
  await page.goto(`${ORIGIN}${path}?v=${Date.now()}`, { waitUntil: 'domcontentloaded', timeout: 55000 });
  await extra(page);
  await page.waitForTimeout(2000);
  const facts = await page.evaluate(() => ({
    notice: !!document.querySelector('[data-welcome-notice]'),
    h1: document.querySelector('h1')?.textContent?.trim()?.slice(0, 80) || '',
    dag: !!document.querySelector('.dag-background, [data-testid="dag-pow-cue"]'),
    names: [...document.querySelectorAll('[data-event-face] h3')].map((n) => n.textContent.trim()).slice(0, 18),
    closed: [...document.querySelectorAll('[data-live-status="closed"]')].length,
    generic: [...document.querySelectorAll('[data-event-face] h3')].map((n) => n.textContent.trim()).filter((t) => /^p2sh|your key|^covenant$/i.test(t)),
    entry: [...document.scripts].map((s) => s.src).find((s) => s.includes('/assets/index-')) || '',
  }));
  await page.screenshot({ path: join(OUT, name), fullPage: false });
  await context.close();
  notes.push({ path, name, dagHits: dagHits.length, ...facts });
  console.log(JSON.stringify({ path, name, dagHits: dagHits.length, notice: facts.notice, h1: facts.h1, dag: facts.dag, closed: facts.closed, generic: facts.generic, names: facts.names.slice(0, 8), entry: facts.entry.split('/').pop() }));
}

await shot({ viewport: { width: 390, height: 844 } }, '/', 'home-390.png');
await shot({ viewport: { width: 1440, height: 900 } }, '/', 'home-1440.png', async (page) => {
  await page.locator('#explorer-results').scrollIntoViewIfNeeded().catch(() => {});
});
await shot({ viewport: { width: 1440, height: 900 } }, '/terms', 'terms-1440.png');
await shot({ viewport: { width: 1440, height: 900 } }, '/sandbox', 'sandbox-1440.png');
await shot(
  { viewport: { width: 1440, height: 900 } },
  '/covenant/d294126399a145e3d21281f85e8af1d42457fb735ed889320077fe7c27c4fcf1',
  'lucky-1440.png',
);

await browser.close();
writeFileSync(join(OUT, 'report.json'), JSON.stringify({ overlay: 'round2', notes }, null, 2));
console.log('ROUND2_RECAPTURE_DONE', OUT);
