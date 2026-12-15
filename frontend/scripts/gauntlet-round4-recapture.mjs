#!/usr/bin/env node
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ORIGIN = 'https://covex.studio';
const OUT = '/tmp/covex-gauntlet/round4';
mkdirSync(OUT, { recursive: true });

const WELCOME = { terms: '1.3', risk: '1.3', privacyAck: '1.3', acceptedAt: Date.now() };

const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const notes = [];

async function shot(viewport, name, extra, { accept = true } = {}) {
  const context = await browser.newContext({ serviceWorkers: 'block', viewport });
  if (accept) {
    await context.addInitScript((record) => {
      localStorage.setItem('covex.welcome.v1', JSON.stringify(record));
      localStorage.setItem('covex_terms_accepted', '1');
    }, WELCOME);
  }
  const page = await context.newPage();
  await page.goto(`${ORIGIN}/?v=${Date.now()}`, { waitUntil: 'domcontentloaded', timeout: 55000 });
  await extra(page);
  await page.waitForTimeout(1200);
  const facts = await page.evaluate(() => {
    const hook = document.querySelector('[data-community-hook]');
    const box = hook ? hook.getAttribute('class') : '';
    return {
      h1: document.querySelector('h1')?.textContent?.replace(/\s+/g, ' ').trim(),
      h2: document.querySelector('[data-community-hook] h2')?.innerText?.replace(/\n/g, ' | ') || '',
      kicker: document.querySelector('.covex-community-cta-kicker')?.textContent?.trim() || '',
      lede: document.querySelector('.covex-community-cta-lede')?.textContent?.trim() || '',
      boxed: /border/.test(box) && /rounded/.test(box),
      hookTop: hook ? Math.round(hook.getBoundingClientRect().top) : null,
      entry: [...document.scripts].map((s) => s.src).find((s) => s.includes('/assets/index-')) || '',
    };
  });
  await page.screenshot({ path: join(OUT, name), fullPage: false });
  notes.push({ name, ...facts });
  console.log(JSON.stringify({ name, h2: facts.h2, kicker: facts.kicker, lede: facts.lede, boxed: facts.boxed, hookTop: facts.hookTop, entry: facts.entry.split('/').pop() }));
  await context.close();
}

await shot({ width: 390, height: 844 }, 'home-390.png', async () => {}, { accept: false });
await shot({ width: 390, height: 844 }, 'home-390-hook.png', async (page) => {
  await page.locator('[data-community-hook]').scrollIntoViewIfNeeded();
});
await shot({ width: 1440, height: 900 }, 'home-1440.png', async () => {});
await shot({ width: 1440, height: 900 }, 'home-1440-hook.png', async (page) => {
  await page.locator('[data-community-hook]').scrollIntoViewIfNeeded();
});
await shot({ width: 1440, height: 900 }, 'home-1440-grid.png', async (page) => {
  await page.locator('#explorer-results').scrollIntoViewIfNeeded();
});
await shot({ width: 360, height: 800 }, 'home-360-hook.png', async (page) => {
  await page.locator('[data-community-hook]').scrollIntoViewIfNeeded();
});

await browser.close();
writeFileSync(join(OUT, 'report.json'), JSON.stringify({ overlay: 'round4', notes }, null, 2));
console.log('ROUND4_RECAPTURE_DONE', OUT);
