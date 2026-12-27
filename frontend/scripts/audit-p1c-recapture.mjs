#!/usr/bin/env node
import { capturePath } from './operator-paths.mjs';
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync, copyFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const ORIGIN = 'https://covex.studio';
const OUT = '/tmp/covex-gauntlet/audit-p1c';
const DESK = capturePath('Covex_Gauntlet_20261023/audit-p1c');
mkdirSync(OUT, { recursive: true });
mkdirSync(DESK, { recursive: true });
const WELCOME = { terms: '1.3', risk: '1.3', privacyAck: '1.3', acceptedAt: Date.now() };
const bust = Date.now();
const lucky = 'd294126399a145e3d21281f85e8af1d42457fb735ed889320077fe7c27c4fcf1';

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
  await page.waitForTimeout(2800);
  const facts = await page.evaluate(() => {
    const text = (document.body?.innerText || '').replace(/\s+/g, ' ');
    const h1 = [...document.querySelectorAll('h1')].map((n) => n.innerText.replace(/\n/g, ' | '));
    const chips = [...document.querySelectorAll('.cvx-cover-stage-chips span')].map((n) => ({
      label: n.querySelector('small')?.innerText || '',
      value: n.querySelector('strong')?.innerText || '',
      w: Math.round(n.getBoundingClientRect().width),
      wrap: (n.querySelector('small')?.innerText || '').includes('\n') || /\s/.test((n.querySelector('small')?.innerText || '').trim().replace(' ', '')),
    }));
    const entry = [...document.scripts].map((s) => s.src).find((s) => s.includes('/assets/index-')) || '';
    const valueLocked = [...document.querySelectorAll('div')].map((n) => n.innerText).find((t) => /Value locked|Value at deploy/i.test(t || '')) || '';
    return {
      href: location.href,
      h1,
      footer: !!document.querySelector('footer'),
      siteMode: document.querySelector('[data-site-mode]')?.getAttribute('data-site-mode') || '',
      chips,
      hasNoBalance: /No balance/i.test(text),
      hasSpent: /\bSpent\b/.test(text),
      hasActive: /\bActive\b/.test(text),
      hasStatUs: /STAT\s+US/i.test(text),
      textSlice: text.slice(0, 400),
      valueLocked: valueLocked.slice(0, 160),
      entry: entry.split('/').pop() || '',
    };
  });
  const shot = join(OUT, name);
  await page.screenshot({ path: shot, fullPage: false });
  try { copyFileSync(shot, join(DESK, name)); } catch {}
  notes.push({ name, ...facts });
  console.log(JSON.stringify({ name, h1: facts.h1, chips: facts.chips, hasNoBalance: facts.hasNoBalance, hasSpent: facts.hasSpent, hasActive: facts.hasActive, hasStatUs: facts.hasStatUs, valueLocked: facts.valueLocked, entry: facts.entry, footer: facts.footer }));
  await context.close();
}

await visit({ width: 1440, height: 900 }, 'embed-1440.png', `/embed/covenant/${lucky}`);
await visit({ width: 390, height: 844 }, 'embed-390.png', `/embed/covenant/${lucky}`);
await visit({ width: 390, height: 844 }, 'lucky-390.png', `/covenant/${lucky}`);
await visit({ width: 1440, height: 900 }, 'lucky-1440.png', `/covenant/${lucky}`);

await browser.close();
const report = { overlay: 'audit-p1c', entry: 'index-1fNtsfql.js', stamp: '20261023T130022Z', notes };
writeFileSync(join(OUT, 'report.json'), JSON.stringify(report, null, 2));
if (existsSync(DESK)) writeFileSync(join(DESK, 'report.json'), JSON.stringify(report, null, 2));
console.log('AUDIT_P1C_RECAPTURE_DONE', OUT);
