#!/usr/bin/env node
import { capturePath } from './operator-paths.mjs';
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync, copyFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const ORIGIN = 'https://covex.studio';
const OUT = '/tmp/covex-gauntlet/audit-hero';
const DESK = capturePath('Covex_Gauntlet_20261023/audit-hero');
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
  await page.waitForTimeout(1600);
  const facts = await page.evaluate(() => {
    const cue = document.querySelector('[data-testid="dag-pow-cue"]');
    const hook = document.querySelector('[data-community-hook]');
    const h1 = document.querySelector('h1');
    const cr = cue?.getBoundingClientRect();
    const hr = hook?.getBoundingClientRect();
    const h1r = h1?.getBoundingClientRect();
    return {
      entry: ([...document.scripts].map((s) => s.src).find((s) => s.includes('/assets/index-')) || '').split('/').pop(),
      cue: cue ? {
        text: cue.innerText.replace(/\s+/g, ' ').trim(),
        left: Math.round(cr.left),
        right: Math.round(cr.right),
        top: Math.round(cr.top),
        visible: cr.width > 0 && getComputedStyle(cue).opacity !== '0' && getComputedStyle(cue).display !== 'none',
      } : null,
      hook: hook ? {
        text: hook.innerText.replace(/\s+/g, ' | ').trim().slice(0, 80),
        left: Math.round(hr.left),
        right: Math.round(hr.right),
        mid: Math.round((hr.left + hr.right) / 2),
        top: Math.round(hr.top),
        align: getComputedStyle(hook).textAlign,
      } : null,
      h1Right: h1r ? Math.round(h1r.right) : null,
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
writeFileSync(join(OUT, 'report.json'), JSON.stringify({ overlay: 'audit-hero', entry: 'index-Cb_PPwpE.js', notes }, null, 2));
if (existsSync(DESK)) writeFileSync(join(DESK, 'report.json'), JSON.stringify({ overlay: 'audit-hero', notes }, null, 2));
console.log('AUDIT_HERO_RECAPTURE_DONE', OUT);
