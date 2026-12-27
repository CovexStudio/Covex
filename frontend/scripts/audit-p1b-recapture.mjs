#!/usr/bin/env node
import { capturePath } from './operator-paths.mjs';
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync, copyFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const ORIGIN = 'https://covex.studio';
const OUT = '/tmp/covex-gauntlet/audit-p1b';
const DESK = capturePath('Covex_Gauntlet_20261023/audit-p1b');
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
    const h2 = [...document.querySelectorAll('h2')].map((n) => n.innerText.replace(/\n/g, ' | ')).slice(0, 6);
    const footer = !!document.querySelector('footer');
    const nav = !!document.querySelector('header, [data-site-header], nav');
    const siteMode = document.querySelector('[data-site-mode]')?.getAttribute('data-site-mode') || '';
    const compile = document.getElementById('compile-reason');
    const compileBtn = document.querySelector('[aria-describedby="compile-reason"]');
    const toc = !!document.querySelector('nav[aria-label="Terms contents"]');
    const squares = [...document.querySelectorAll('[aria-label^="Square "]')].length;
    const pieces = [...document.querySelectorAll('img[alt$=" pawn"], img[alt$=" king"], img[alt$=" queen"], img[alt$=" rook"], img[alt$=" bishop"], img[alt$=" knight"]')].length;
    const rail = document.querySelector('[aria-label="Covenant actions"]');
    const railH = rail ? Math.round(rail.getBoundingClientRect().height) : null;
    const tx = document.querySelector('[aria-label="Funding tx id"]');
    const entry = [...document.scripts].map((s) => s.src).find((s) => s.includes('/assets/index-')) || '';
    return {
      href: location.href,
      hash: location.hash,
      h1,
      h2,
      footer,
      nav,
      siteMode,
      compileReason: compile ? compile.textContent.trim().slice(0, 90) : null,
      compileDescribed: !!compileBtn,
      toc,
      squares,
      pieces,
      railH,
      txInvalid: tx ? tx.getAttribute('aria-invalid') : null,
      entry: entry.split('/').pop() || '',
      hasConditional: /Conditional locks/i.test(text),
      hasNAplain: /\bN\/A\b/.test(text),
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
  return { page: null, facts };
}

await visit({ width: 1440, height: 900 }, 'home-1440.png', '/');
await visit({ width: 390, height: 844 }, 'home-390.png', '/');
await visit({ width: 1440, height: 900 }, 'markets-1440.png', '/markets');
await visit({ width: 1440, height: 900 }, 'sandbox-1440.png', '/sandbox');
await visit({ width: 390, height: 844 }, 'sandbox-390.png', '/sandbox');
await visit({ width: 1440, height: 900 }, 'terms-1440.png', '/terms');
await visit({ width: 1440, height: 900 }, 'claim-1440.png', '/claim');
await visit({ width: 1440, height: 900 }, 'chess-1440.png', '/chess', async (page) => {
  await page.waitForTimeout(2500);
});
await visit({ width: 390, height: 844 }, 'chess-390.png', '/chess', async (page) => {
  await page.waitForTimeout(2500);
});

const embedId = 'd294126399a145e3d21281f85e8af1d42457fb735ed889320077fe7c27c4fcf1';
await visit({ width: 1440, height: 900 }, 'embed-1440.png', `/embed/covenant/${embedId}`, async (page) => {
  await page.waitForTimeout(2500);
});
await visit({ width: 390, height: 844 }, 'embed-390.png', `/embed/covenant/${embedId}`, async (page) => {
  await page.waitForTimeout(2500);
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

await visit({ width: 390, height: 844 }, 'lucky-390.png', `/covenant/${embedId}`, async (page) => {
  await page.waitForTimeout(2500);
});

await browser.close();
const report = { overlay: 'audit-p1b', entry: 'index-CkuvqAIa.js', stamp: '20261023T123215Z', notes };
writeFileSync(join(OUT, 'report.json'), JSON.stringify(report, null, 2));
if (existsSync(DESK)) writeFileSync(join(DESK, 'report.json'), JSON.stringify(report, null, 2));
console.log('AUDIT_P1B_RECAPTURE_DONE', OUT);
