#!/usr/bin/env node
import { capturePath } from './operator-paths.mjs';
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';

const ORIGIN = 'https://covex.studio';
const OUT = capturePath('Covex_Studio_Tour/shots');
mkdirSync(OUT, { recursive: true });
const WELCOME = JSON.stringify({ terms: '1.3', risk: '1.3', privacyAck: '1.3', acceptedAt: Date.now() });
const CREATOR = 'kaspa:qzy92k0zrazjjlahckaqlkt00xavrlr6kmms4fxtwm95adrsphmjv2wd2eszv';
const TX = '57851b646cde55b8ee6ce9790a030139cf6a4d21f9f1ebb99c52033f35b5a3db';
const notes = [];

const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const context = await browser.newContext({
  viewport: { width: 1600, height: 1000 },
  deviceScaleFactor: 1,
  serviceWorkers: 'block',
});
await context.addInitScript(({ welcome, creator }) => {
  localStorage.setItem('covex_terms_accepted', '1');
  localStorage.setItem('covex.welcome.v1', welcome);
  localStorage.setItem('covex_connected_wallet', 'CovexWeb');
  localStorage.setItem('covex_connected_wallet_at', String(Date.now()));
  localStorage.setItem('covex_hosted_wallet_address', creator);
}, { welcome: WELCOME, creator: CREATOR });

async function shot(page, name) {
  await page.screenshot({ path: `${OUT}/${name}`, fullPage: false });
  console.log('shot', name);
}

{
  const page = await context.newPage();
  await page.goto(`${ORIGIN}/?v=${Date.now()}`, { waitUntil: 'domcontentloaded', timeout: 50000 });
  await page.waitForSelector('[data-event-face]', { timeout: 35000 });
  await page.waitForTimeout(2500);
  const faces = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('[data-event-face^="chess"]')].map((el) => ({
      face: el.getAttribute('data-event-face'),
      mini: el.querySelector('[data-chess-mini]')?.getAttribute('data-chess-mini') || '',
      pieces: el.querySelectorAll('[data-chess-mini] img').length,
      squares: el.querySelectorAll('[data-chess-mini] > div').length,
    }));
    const pow = document.querySelector('[data-testid="dag-pow-cue"]');
    return {
      rows,
      pow: pow ? {
        covered: pow.getAttribute('data-pow-covered'),
        hidden: getComputedStyle(pow).visibility === 'hidden' || getComputedStyle(pow).opacity === '0' || pow.classList.contains('invisible'),
        text: pow.innerText.slice(0, 80),
      } : null,
      entry: [...document.scripts].map((s) => s.src).find((s) => s.includes('/assets/index-')) || '',
    };
  });
  notes.push({ explore: faces });
  console.log(JSON.stringify(faces, null, 2));
  const cards = page.locator('[data-event-face^="chess"]');
  const n = await cards.count();
  for (let i = 0; i < n; i += 1) {
    await cards.nth(i).screenshot({ path: `${OUT}/chess-card-${i}.png` });
    console.log('shot', `chess-card-${i}.png`);
  }
  const sit = page.locator('[data-event-face="chess"]').first();
  if (await sit.count()) await sit.screenshot({ path: `${OUT}/03-explore-chess-card.png` });
  await shot(page, '02-explore-grid.png');
  await page.close();
}

{
  const page = await context.newPage();
  await page.goto(`${ORIGIN}/covenant/${TX}/studio?v=${Date.now()}`, { waitUntil: 'domcontentloaded', timeout: 50000 });
  await page.waitForSelector('text=Forge the website people use', { timeout: 30000 });
  await page.waitForTimeout(1500);
  const studio = await page.evaluate(() => {
    const pow = document.querySelector('[data-testid="dag-pow-cue"]');
    const dag = document.querySelector('.dag-background');
    return {
      studioWork: document.documentElement.dataset.studioWork || '',
      powPresent: !!pow,
      powCovered: pow?.getAttribute('data-pow-covered') || '',
      powVisible: pow ? getComputedStyle(pow).visibility : 'absent',
      powOpacity: pow ? getComputedStyle(pow).opacity : 'absent',
      dagPresent: !!dag,
      title: document.querySelector('h2')?.textContent || '',
    };
  });
  notes.push({ studioFirst: studio });
  console.log(JSON.stringify(studio, null, 2));
  await shot(page, '30-studio-first.png');

  await page.getByRole('button', { name: 'Full catalog' }).first().click({ force: true });
  await page.waitForTimeout(800);
  const catalog = await page.evaluate(() => {
    const pow = document.querySelector('[data-testid="dag-pow-cue"]');
    const drawer = document.querySelector('aside[aria-label="Studio catalog"]');
    const cueBox = pow?.getBoundingClientRect();
    const drawerBox = drawer?.getBoundingClientRect();
    const overlap = cueBox && drawerBox
      && cueBox.width > 0 && drawerBox.width > 0
      && cueBox.left < drawerBox.right && cueBox.right > drawerBox.left
      && cueBox.top < drawerBox.bottom && cueBox.bottom > drawerBox.top;
    return {
      studioWork: document.documentElement.dataset.studioWork || '',
      powPresent: !!pow,
      powCovered: pow?.getAttribute('data-pow-covered') || '',
      powVisible: pow ? getComputedStyle(pow).visibility : 'absent',
      overlap: !!overlap,
      drawerOpen: !!drawer,
    };
  });
  notes.push({ catalog });
  console.log(JSON.stringify(catalog, null, 2));
  await shot(page, '34-studio-catalog.png');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);

  await page.getByRole('radio', { name: /Your key/i }).first().click({ force: true });
  await page.getByLabel('Page name').fill('Studio tour lock');
  await page.getByLabel('One sentence').fill('Only the compiling wallet can open this 0.25 KAS lock.');
  await page.getByRole('button', { name: 'Forge this website' }).click({ force: true });
  await page.waitForTimeout(2400);
  const canvas = await page.evaluate(() => {
    const pow = document.querySelector('[data-testid="dag-pow-cue"]');
    const cover = document.querySelector('[data-studio-block="cover-stage"]');
    const chips = [...document.querySelectorAll('.cvx-cover-stage-chips span')].map((el) => el.textContent);
    return {
      studioWork: document.documentElement.dataset.studioWork || '',
      powPresent: !!pow,
      powVisible: pow ? getComputedStyle(pow).visibility : 'absent',
      coverInView: cover ? cover.getBoundingClientRect().top < 700 : false,
      chips,
      rawTokens: document.body.innerText.includes('{{tip_daa}}') || document.body.innerText.includes('{{blocks_remaining}}'),
    };
  });
  notes.push({ canvas });
  console.log(JSON.stringify(canvas, null, 2));
  await shot(page, '36-studio-canvas.png');
  await shot(page, '48-studio-canvas-wide.png');

  const quality = page.getByRole('button', { name: 'Page quality' });
  if (await quality.count()) {
    await quality.first().click({ force: true });
    await page.waitForTimeout(700);
    await shot(page, '45-studio-quality.png');
  }
  await page.close();
}

writeFileSync('/tmp/studio-gauntlet-notes.json', JSON.stringify(notes, null, 2));
await browser.close();
console.log('done');
