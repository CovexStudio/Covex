#!/usr/bin/env node
import { capturePath } from './operator-paths.mjs';
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync, copyFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const ORIGIN = 'https://covex.studio';
const OUT = '/tmp/covex-gauntlet/audit-pow';
const DESK = capturePath('Covex_Gauntlet_20261023/audit-pow');
mkdirSync(OUT, { recursive: true });
mkdirSync(DESK, { recursive: true });
const WELCOME = { terms: '1.3', risk: '1.3', privacyAck: '1.3', acceptedAt: Date.now() };
const bust = Date.now();

const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const notes = [];

async function visit(viewport, name) {
  const context = await browser.newContext({ serviceWorkers: 'block', viewport });
  await context.addInitScript((record) => {
    localStorage.setItem('covex.welcome.v1', JSON.stringify(record));
    localStorage.setItem('covex_terms_accepted', '1');
  }, WELCOME);
  const page = await context.newPage();
  await page.goto(`${ORIGIN}/?v=${bust}`, { waitUntil: 'domcontentloaded', timeout: 55000 });
  await page.waitForTimeout(1800);
  const facts = await page.evaluate(() => {
    const cue = document.querySelector('[data-testid="dag-pow-cue"]');
    const pause = document.querySelector('[data-testid="dag-pause-toggle"]');
    const r = cue?.getBoundingClientRect();
    const h1 = document.querySelector('h1')?.getBoundingClientRect();
    return {
      entry: ([...document.scripts].map((s) => s.src).find((s) => s.includes('/assets/index-')) || '').split('/').pop(),
      cue: cue ? {
        text: cue.innerText.replace(/\s+/g, ' ').trim(),
        covered: cue.getAttribute('data-pow-covered'),
        left: r ? Math.round(r.left) : null,
        top: r ? Math.round(r.top) : null,
        width: r ? Math.round(r.width) : null,
        visible: r ? r.width > 0 && getComputedStyle(cue).opacity !== '0' : false,
      } : null,
      pause: pause ? {
        label: pause.getAttribute('aria-label'),
        tone: pause.getAttribute('data-dag-pause-tone'),
      } : null,
      h1Right: h1 ? Math.round(h1.right) : null,
      vw: window.innerWidth,
    };
  });
  const shot = join(OUT, name);
  await page.screenshot({ path: shot, fullPage: false });
  try { copyFileSync(shot, join(DESK, name)); } catch {}
  notes.push({ name, ...facts });
  console.log(JSON.stringify({ name, ...facts }));
  await context.close();
}

await visit({ width: 1440, height: 900 }, 'home-1440.png');
await visit({ width: 1280, height: 800 }, 'home-1280.png');
await visit({ width: 390, height: 844 }, 'home-390.png');

await browser.close();
writeFileSync(join(OUT, 'report.json'), JSON.stringify({ overlay: 'audit-pow', entry: 'index-0xb-Zzn0.js', notes }, null, 2));
if (existsSync(DESK)) writeFileSync(join(DESK, 'report.json'), JSON.stringify({ overlay: 'audit-pow', notes }, null, 2));
console.log('AUDIT_POW_RECAPTURE_DONE', OUT);
