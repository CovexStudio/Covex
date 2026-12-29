#!/usr/bin/env node
import { capturePath } from './operator-paths.mjs';
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync, copyFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const ORIGIN = 'https://covex.studio';
const OUT = '/tmp/covex-gauntlet/audit-p1';
const DESK = capturePath('Covex_Gauntlet_20261023/audit-p1');
mkdirSync(OUT, { recursive: true });
mkdirSync(DESK, { recursive: true });
const WELCOME = { terms: '1.3', risk: '1.3', privacyAck: '1.3', acceptedAt: Date.now() };
const bust = Date.now();

const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const notes = [];

async function visit(viewport, name, path, extra) {
  const context = await browser.newContext({ serviceWorkers: 'block', viewport });
  await context.addInitScript((record) => {
    localStorage.setItem('covex.welcome.v1', JSON.stringify(record));
    localStorage.setItem('covex_terms_accepted', '1');
  }, WELCOME);
  const page = await context.newPage();
  const url = `${ORIGIN}${path}${path.includes('?') ? '&' : '?'}v=${bust}`;
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 55000 });
  if (extra) await extra(page);
  await page.waitForTimeout(1800);
  const facts = await page.evaluate(() => {
    const text = (document.body?.innerText || '').replace(/\s+/g, ' ');
    const h1 = [...document.querySelectorAll('h1')].map((n) => n.innerText.replace(/\n/g, ' | '));
    const footer = !!document.querySelector('footer');
    const nav = !!document.querySelector('header, [data-site-header], nav');
    const siteMode = document.querySelector('[data-site-mode]')?.getAttribute('data-site-mode') || '';
    const stats = [...document.querySelectorAll('[data-hero-stat], .hero-stat, [data-stat]')].map((n) => n.innerText.trim()).slice(0, 8);
    const na = (document.body?.innerText || '').includes('N/A');
    const maxChip = [...document.querySelectorAll('[data-event-chrome="creator"], [data-tier]')].map((n) => n.textContent.trim());
    const pow = !!document.querySelector('[data-testid="dag-pow-cue"], .dag-pow-hand');
    const compile = document.getElementById('compile-reason');
    const compileBtn = document.querySelector('[aria-describedby="compile-reason"]');
    const listitem = document.querySelectorAll('[role="listitem"]').length;
    const exploreReturn = !!document.getElementById('covex-explore-return');
    const entry = [...document.scripts].map((s) => s.src).find((s) => s.includes('/assets/index-')) || '';
    const href = location.href;
    const hash = location.hash;
    const faces = [...document.querySelectorAll('[data-event-face] h3')].map((n) => n.textContent.trim()).slice(0, 10);
    return {
      href,
      hash,
      h1,
      footer,
      nav,
      siteMode,
      stats,
      na,
      maxChip,
      pow,
      compileReason: compile ? compile.textContent.trim().slice(0, 80) : null,
      compileDescribed: !!compileBtn,
      listitem,
      exploreReturn,
      entry: entry.split('/').pop() || '',
      faces,
      hasConditional: /Conditional locks/i.test(text),
      hasPrediction: /Open a prediction/i.test(text),
      hasFastest: /Fastest proof of work/i.test(text),
      hasOnCovex: /\bOn Covex\b/.test(text),
    };
  });
  const shot = join(OUT, name);
  await page.screenshot({ path: shot, fullPage: false });
  try { copyFileSync(shot, join(DESK, name)); } catch {}
  notes.push({ name, ...facts });
  console.log(JSON.stringify({ name, ...facts, shot }));
  await context.close();
  return facts;
}

await visit({ width: 1440, height: 900 }, 'home-1440.png', '/', async (page) => {
  await page.waitForSelector('h1', { timeout: 20000 }).catch(() => {});
});
await visit({ width: 390, height: 844 }, 'home-390.png', '/', async (page) => {
  await page.waitForSelector('h1', { timeout: 20000 }).catch(() => {});
});
await visit({ width: 1440, height: 900 }, 'explore-1440.png', '/explore');
await visit({ width: 1440, height: 900 }, 'markets-1440.png', '/markets');
await visit({ width: 390, height: 844 }, 'markets-390.png', '/markets');
await visit({ width: 1440, height: 900 }, 'sandbox-1440.png', '/sandbox', async (page) => {
  await page.waitForSelector('#compile-reason, [aria-describedby="compile-reason"]', { timeout: 15000 }).catch(() => {});
});
await visit({ width: 1440, height: 900 }, 'atlas-1440.png', '/atlas', async (page) => {
  await page.waitForTimeout(1200);
});

const embedId = 'd294126399a145e3d21281f85e8af1d42457fb735ed889320077fe7c27c4fcf1';
await visit({ width: 1440, height: 900 }, 'embed-1440.png', `/embed/covenant/${embedId}`, async (page) => {
  await page.waitForTimeout(2000);
});
await visit({ width: 390, height: 844 }, 'embed-390.png', `/embed/covenant/${embedId}`, async (page) => {
  await page.waitForTimeout(2000);
});

await visit({ width: 1440, height: 900 }, 'grid-1440.png', '/', async (page) => {
  await page.locator('#explorer-results').evaluate((el) => el.scrollIntoView({ block: 'start' })).catch(() => {});
  await page.waitForSelector('[data-event-face]', { timeout: 20000 }).catch(() => {});
  await page.waitForTimeout(2500);
});
await visit({ width: 390, height: 844 }, 'grid-390.png', '/', async (page) => {
  await page.locator('#explorer-results').evaluate((el) => el.scrollIntoView({ block: 'start' })).catch(() => {});
  await page.waitForSelector('[data-event-face]', { timeout: 20000 }).catch(() => {});
  await page.waitForTimeout(2500);
});

await browser.close();
const report = { overlay: 'audit-p1', entry: 'index-4i27GB2N.js', stamp: '20261023T122017Z', notes };
writeFileSync(join(OUT, 'report.json'), JSON.stringify(report, null, 2));
if (existsSync(DESK)) writeFileSync(join(DESK, 'report.json'), JSON.stringify(report, null, 2));
console.log('AUDIT_P1_RECAPTURE_DONE', OUT);
