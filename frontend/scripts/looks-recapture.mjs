#!/usr/bin/env node
import { capturePath, homePath } from './operator-paths.mjs';
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync, copyFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const ORIGIN = 'https://covex.studio';
const STAMP = '20261020T153344Z';
const OUTS = [...new Set([
  capturePath('Covex_Looks_20261020'),
  homePath('Desktop/Covex_Looks_20261020'),
])];
for (const out of OUTS) mkdirSync(out, { recursive: true });
const OUT = OUTS.find((p) => existsSync(p)) || OUTS[0];
const WELCOME = JSON.stringify({ terms: '1.3', risk: '1.3', privacyAck: '1.3', acceptedAt: Date.now() });

const PAGES = [
  { id: 'explore', path: '/' },
  { id: 'lucky', path: '/covenant/d294126399a145e3d21281f85e8af1d42457fb735ed889320077fe7c27c4fcf1' },
  { id: 'king', path: '/covenant/2a351f689231b3d4895ec7af8cce5eaa52b9fdd250f5f1f65b96438a1743d026' },
  { id: 'deadman', path: '/covenant/f010c76cf04ac928cfcaa3d359c52047fd53b42c203a1a521a1698586166cd2c' },
  { id: 'night', path: '/covenant/41e94b872c9bab17aadc4f2c9abba248f123709144902c5c1da05014ab811737' },
  { id: 'public', path: '/covenant/db9dfe76b4270411f47bb03d7da2107f5890b6cb4c9fa92a4b2ec9970fe75ba6' },
  { id: 'paths', path: '/covenant/100b20f93b35900a1acd37c331f78d1fd015b404c4d67671b046bf98922794be' },
  { id: 'courier', path: '/covenant/c758dc803c3689c08603aa6dcf72a71ae80b9576e35f9dfdf4842596dbdc935d' },
  { id: 'year', path: '/covenant/f0e1daba64cd7101eb68beb12d685db164bd4f5b897b50fda71e56433631553f' },
  { id: 'chess', path: '/covenant/84918a3a51eb190604859316de39e2f88bdcee751d7a08dbdb4730adafba6a35' },
  { id: 'ttt', path: '/covenant/9e0adfc4b674d88bc990266303d13402eb2c79dd3466be00f11878589fc3d92b' },
  { id: 'table', path: '/covenant/7a5541c6d9a2dab78d0ac834ceb677a97d2dcea089456749a7d6ab6d7956c53f' },
  { id: 'illustration', path: '/covenant/6fedfc58cd64d7147af887cd481958bd3f97c4be5d4f0d965ac944936e2f3779' },
  { id: 'hall-chess', path: '/chess' },
  { id: 'hall-ttt', path: '/tictactoe' },
];

const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: 1,
  serviceWorkers: 'block',
});
await context.addInitScript((welcome) => {
  localStorage.setItem('covex_terms_accepted', '1');
  localStorage.setItem('covex.welcome.v1', welcome);
}, WELCOME);

function save(name, from) {
  for (const dest of OUTS) {
    try {
      copyFileSync(from, join(dest, name));
    } catch { /* missing windows mount */ }
  }
}

const notes = [];
for (const row of PAGES) {
  const page = await context.newPage();
  const url = `${ORIGIN}${row.path}?v=${Date.now()}`;
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 55000 });
    if (row.id === 'explore') {
      await page.waitForSelector('[data-event-face]', { timeout: 35000 });
      await page.locator('#explorer-results').scrollIntoViewIfNeeded().catch(() => {});
    } else {
      await page.waitForSelector('[data-studio-block="cover-stage"], [data-chess-board], [data-live-board], h1', { timeout: 35000 });
    }
    await page.waitForTimeout(1800);
    const facts = await page.evaluate(() => {
      const cover = document.querySelector('[data-studio-block="cover-stage"] img');
      const kicker = document.querySelector('.cvx-cover-stage-kicker')?.textContent?.trim() || '';
      const title = document.querySelector('.cvx-cover-stage-title, h1')?.textContent?.trim() || '';
      const banner = document.querySelector('[data-covenant-audit="banner"]');
      const entry = [...document.scripts].map((s) => s.src).find((s) => s.includes('/assets/index-')) || '';
      const faces = [...document.querySelectorAll('[data-event-face]')].slice(0, 12).map((el) => ({
        face: el.getAttribute('data-event-face'),
        name: el.querySelector('h2, h3, p')?.textContent?.trim()?.slice(0, 48) || '',
        img: el.querySelector('img')?.getAttribute('src') || '',
      }));
      return {
        entry,
        kicker,
        title,
        cover: cover?.getAttribute('src') || '',
        banner: banner ? banner.innerText.slice(0, 280) : '',
        flagsList: !!document.querySelector('[data-covenant-audit="list"]'),
        flagsClean: !!document.querySelector('[data-covenant-audit="clean"]'),
        bento: !!document.querySelector('.cvx-bento'),
        flow: !!document.querySelector('.cvx-lock-bar ol'),
        ticket: !!document.querySelector('[data-live-board], .cvx-ticket-seat, [data-switch-board]'),
        chess: document.querySelectorAll('[data-chess-mini] img, [data-chess-board] img').length,
        faces,
      };
    });
    const shotPath = `/tmp/${row.id}-look.png`;
    await page.screenshot({ path: shotPath, fullPage: false });
    save(`${String(notes.length + 1).padStart(2, '0')}-${row.id}.png`, shotPath);
    if (row.id === 'explore') {
      const grid = page.locator('#explorer-results');
      if (await grid.count()) {
        await grid.scrollIntoViewIfNeeded();
        await page.waitForTimeout(800);
        const gridPath = '/tmp/explore-grid.png';
        await page.screenshot({ path: gridPath, fullPage: false });
        save('01b-explore-grid.png', gridPath);
        const cards = page.locator('[data-event-face]');
        const n = Math.min(await cards.count(), 9);
        for (let i = 0; i < n; i += 1) {
          const cardPath = `/tmp/explore-card-${i}.png`;
          await cards.nth(i).screenshot({ path: cardPath });
          save(`01c-card-${i}.png`, cardPath);
        }
      }
    }

    let terminal = null;
    if (row.id !== 'explore') {
      const details = page.locator('[data-site-terminal="open"]').first();
      if (await details.count()) {
        await details.click();
        await page.waitForSelector('[data-site-terminal="sheet"], [data-site-terminal="inline"]', { timeout: 12000 });
        await page.waitForTimeout(800);
        terminal = await page.evaluate(() => {
          const sheet = document.querySelector('[data-site-terminal="sheet"], [data-site-terminal="inline"]');
          const log = document.querySelector('[data-site-terminal="log"]');
          const flags = document.querySelector('[data-covenant-audit="list"], [data-covenant-audit="clean"]');
          return {
            open: !!sheet,
            flags: flags?.innerText?.slice(0, 400) || '',
            motd: document.querySelector('[data-site-terminal="motd"]')?.innerText?.slice(0, 400) || '',
            dump: log?.innerText?.slice(0, 900) || '',
          };
        });
        const termPath = `/tmp/${row.id}-terminal.png`;
        const sheet = page.locator('[data-site-terminal="sheet"]');
        if (await sheet.count()) await sheet.screenshot({ path: termPath });
        else await page.screenshot({ path: termPath, fullPage: false });
        save(`${String(notes.length + 1).padStart(2, '0')}-${row.id}-terminal.png`, termPath);
      }
    }
    notes.push({ id: row.id, url, ...facts, terminal });
    console.log(JSON.stringify({ id: row.id, cover: facts.cover, kicker: facts.kicker, banner: !!facts.banner, terminal: !!terminal?.open, entry: facts.entry.split('/').pop() }));
  } catch (error) {
    notes.push({ id: row.id, url, error: String(error?.message || error).slice(0, 240) });
    console.error('FAIL', row.id, error.message);
  } finally {
    await page.close();
  }
}

await browser.close();
const report = { stamp: STAMP, overlay: 'index-B-tXXHJG.js', notes };
writeFileSync('/tmp/covex-looks-report.json', JSON.stringify(report, null, 2));
for (const dest of OUTS) {
  try { writeFileSync(join(dest, 'report.json'), JSON.stringify(report, null, 2)); } catch { /* */ }
}
console.log('LOOKS_RECAPTURE_DONE', OUT, notes.length);
