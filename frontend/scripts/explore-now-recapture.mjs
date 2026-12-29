#!/usr/bin/env node
import { capturePath } from './operator-paths.mjs';
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync, copyFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const ORIGIN = 'https://covex.studio';
const OUT = '/tmp/covex-gauntlet/explore-now';
const DESK = capturePath('Covex_Gauntlet_20261023/explore-now');
mkdirSync(OUT, { recursive: true });
mkdirSync(DESK, { recursive: true });
const WELCOME = { terms: '1.3', risk: '1.3', privacyAck: '1.3', acceptedAt: Date.now() };
const bust = Date.now();

const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const notes = [];

async function visit(viewport, name, waitMs) {
  const context = await browser.newContext({ serviceWorkers: 'block', viewport });
  await context.addInitScript((record) => {
    localStorage.setItem('covex.welcome.v1', JSON.stringify(record));
    localStorage.setItem('covex_terms_accepted', '1');
  }, WELCOME);
  const page = await context.newPage();
  await page.goto(`${ORIGIN}/?v=${bust}#explorer-results`, { waitUntil: 'domcontentloaded', timeout: 55000 });
  await page.waitForTimeout(waitMs);
  const facts = await page.evaluate(() => {
    const names = [...document.querySelectorAll('[data-event-face] h3')].map((n) => n.textContent.trim());
    const count = document.body.innerText.match(/(\d+)\s+live websites/)?.[1] || '';
    const entry = ([...document.scripts].map((s) => s.src).find((s) => s.includes('/assets/index-')) || '').split('/').pop();
    const cards = [...document.querySelectorAll('[data-event-face]')].map((el) => ({
      name: (el.querySelector('h3')?.textContent || '').trim(),
      tvl: (el.querySelector('[data-event-chrome="tvl"]')?.textContent || '').trim(),
      status: (el.querySelector('[data-event-chrome="status"]')?.textContent || '').trim(),
    }));
    const empty = /Nothing here can be shown as a covenant/.test(document.body.innerText);
    return {
      entry,
      count,
      n: names.length,
      names,
      cards,
      empty,
      lucky: names.includes('Lucky Kaspian'),
      king: names.includes('Raffle King'),
      chess: names.includes('Kaspa Chess'),
      ttt: names.includes('Tic-tac-toe') || names.includes('Tic-Tac-Toe'),
    };
  });
  const shot = join(OUT, name);
  await page.screenshot({ path: shot, fullPage: false });
  try { copyFileSync(shot, join(DESK, name)); } catch {}
  notes.push({ name, waitMs, ...facts });
  console.log(JSON.stringify({ name, waitMs, ...facts }));
  await context.close();
}

await visit({ width: 1440, height: 900 }, 'grid-400.png', 400);
await visit({ width: 1440, height: 900 }, 'grid-1200.png', 1200);
await visit({ width: 1440, height: 900 }, 'grid-3000.png', 3000);
await visit({ width: 390, height: 844 }, 'grid-390.png', 2000);

await browser.close();
writeFileSync(join(OUT, 'report.json'), JSON.stringify({ overlay: 'explore-now', entry: 'index-CHZItDSF.js', notes }, null, 2));
if (existsSync(DESK)) writeFileSync(join(DESK, 'report.json'), JSON.stringify({ overlay: 'explore-now', notes }, null, 2));
console.log('EXPLORE_NOW_DONE', OUT);
