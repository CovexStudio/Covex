#!/usr/bin/env node
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ORIGIN = 'https://covex.studio';
const OUT = '/tmp/covex-gauntlet/round5';
mkdirSync(OUT, { recursive: true });
const WELCOME = { terms: '1.3', risk: '1.3', privacyAck: '1.3', acceptedAt: Date.now() };

const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const notes = [];

async function shot(viewport, name, extra) {
  const context = await browser.newContext({ serviceWorkers: 'block', viewport });
  await context.addInitScript((record) => {
    localStorage.setItem('covex.welcome.v1', JSON.stringify(record));
    localStorage.setItem('covex_terms_accepted', '1');
  }, WELCOME);
  const page = await context.newPage();
  await page.goto(`${ORIGIN}/?v=${Date.now()}`, { waitUntil: 'domcontentloaded', timeout: 55000 });
  await extra(page);
  await page.waitForTimeout(1500);
  const facts = await page.evaluate(() => {
    const hook = document.querySelector('[data-community-hook]');
    const results = document.querySelector('#explorer-results');
    const leftover = [...document.querySelectorAll('h2, p, span')]
      .filter((n) => /has built/i.test(n.textContent || '') && n.getBoundingClientRect().top < 80)
      .map((n) => n.textContent.trim().slice(0, 40));
    const photos = [...document.querySelectorAll('[data-event-face] img')].length;
    const names = [...document.querySelectorAll('[data-event-face] h3')].map((n) => n.textContent.trim()).slice(0, 12);
    return {
      h2: hook?.querySelector('h2')?.innerText?.replace(/\n/g, ' | ') || '',
      hookTag: hook?.tagName || '',
      hookTop: hook ? Math.round(hook.getBoundingClientRect().top) : null,
      resultsTop: results ? Math.round(results.getBoundingClientRect().top) : null,
      leftover,
      photos,
      names,
      generic: names.filter((t) => /^p2sh|your key|^covenant$/i.test(t)),
      entry: [...document.scripts].map((s) => s.src).find((s) => s.includes('/assets/index-')) || '',
    };
  });
  await page.screenshot({ path: join(OUT, name), fullPage: false });
  notes.push({ name, ...facts });
  console.log(JSON.stringify({
    name,
    h2: facts.h2,
    hookTag: facts.hookTag,
    hookTop: facts.hookTop,
    leftover: facts.leftover,
    photos: facts.photos,
    generic: facts.generic,
    names: facts.names.slice(0, 8),
    entry: facts.entry.split('/').pop(),
  }));
  await context.close();
}

await shot({ width: 390, height: 844 }, 'home-390.png', async () => {});
await shot({ width: 390, height: 844 }, 'home-390-hook.png', async (page) => {
  await page.locator('[data-community-hook]').scrollIntoViewIfNeeded();
});
await shot({ width: 1440, height: 900 }, 'home-1440.png', async () => {});
await shot({ width: 1440, height: 900 }, 'home-1440-hook.png', async (page) => {
  await page.locator('[data-community-hook]').scrollIntoViewIfNeeded();
});
await shot({ width: 1440, height: 900 }, 'home-1440-grid.png', async (page) => {
  await page.locator('#explorer-results').evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await page.waitForSelector('[data-event-face]', { timeout: 20000 }).catch(() => {});
});
await shot({ width: 1440, height: 900 }, 'chess-hall.png', async (page) => {
  await page.goto(`https://covex.studio/chess?v=${Date.now()}`, { waitUntil: 'domcontentloaded', timeout: 55000 });
  await page.waitForTimeout(1500);
});

await browser.close();
writeFileSync(join(OUT, 'report.json'), JSON.stringify({ overlay: 'round5', notes }, null, 2));
console.log('ROUND5_RECAPTURE_DONE', OUT);
