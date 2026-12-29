#!/usr/bin/env node
import { capturePath } from './operator-paths.mjs';
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync, copyFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const ORIGIN = 'https://covex.studio';
const OUT = '/tmp/covex-gauntlet/audit-build';
const DESK = capturePath('Covex_Gauntlet_20261023/audit-build');
mkdirSync(OUT, { recursive: true });
mkdirSync(DESK, { recursive: true });
const WELCOME = { terms: '1.3', risk: '1.3', privacyAck: '1.3', acceptedAt: Date.now() };
const bust = Date.now();
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const notes = [];

async function visit(viewport, name, path = '/sandbox') {
  const context = await browser.newContext({ serviceWorkers: 'block', viewport });
  await context.addInitScript((record) => {
    localStorage.setItem('covex.welcome.v1', JSON.stringify(record));
    localStorage.setItem('covex_terms_accepted', '1');
  }, WELCOME);
  const page = await context.newPage();
  await page.goto(`${ORIGIN}${path}?v=${bust}`, { waitUntil: 'domcontentloaded', timeout: 55000 });
  await page.waitForTimeout(1800);
  const facts = await page.evaluate(() => {
    const btns = [...document.querySelectorAll('button, a.inline-flex, [data-compile], [data-opcode], [data-build-rule]')]
      .slice(0, 40)
      .map((el) => {
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return {
          t: (el.innerText || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().slice(0, 48),
          tag: el.tagName,
          h: Math.round(r.height),
          w: Math.round(r.width),
          r: cs.borderRadius,
          bg: cs.backgroundColor,
          vis: r.width > 0 && r.height > 0 && cs.display !== 'none',
        };
      })
      .filter((row) => row.vis && row.h >= 24);
    return {
      entry: ([...document.scripts].map((s) => s.src).find((s) => s.includes('/assets/index-')) || '').split('/').pop(),
      title: document.querySelector('h1')?.textContent?.trim(),
      n: btns.length,
      btns,
    };
  });
  const shot = join(OUT, name);
  await page.screenshot({ path: shot, fullPage: false });
  try { copyFileSync(shot, join(DESK, name)); } catch {}
  notes.push({ name, ...facts });
  console.log(JSON.stringify({ name, title: facts.title, n: facts.n, sample: facts.btns.slice(0, 12) }));
  await context.close();
}

await visit({ width: 1440, height: 900 }, 'build-1440.png');
await visit({ width: 1440, height: 900 }, 'build-1440-rules.png');
await visit({ width: 390, height: 844 }, 'build-390.png');
await visit({ width: 1440, height: 900 }, 'home-cta-1440.png', '/');

await browser.close();
writeFileSync(join(OUT, 'report.json'), JSON.stringify({ overlay: 'audit-build', notes }, null, 2));
console.log('AUDIT_BUILD_DONE', OUT);
