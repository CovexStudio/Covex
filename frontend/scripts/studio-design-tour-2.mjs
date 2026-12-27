#!/usr/bin/env node
import { capturePath, homePath } from './operator-paths.mjs';
import { chromium } from 'playwright';
import { mkdirSync, readFileSync } from 'node:fs';

const ORIGIN = 'https://covex.studio';
const OUT = capturePath('Covex_Studio_Tour/shots');
mkdirSync(OUT, { recursive: true });
const WELCOME = JSON.stringify({ terms: '1.3', risk: '1.3', privacyAck: '1.3', acceptedAt: Date.now() });
const CREATOR = 'kaspa:qzy92k0zrazjjlahckaqlkt00xavrlr6kmms4fxtwm95adrsphmjv2wd2eszv';
const TX = JSON.parse(readFileSync(homePath('.kaspa-wallets/studio-compile-singlesig.meta.json'), 'utf8')).txid;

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

async function closeDrawers(page) {
  await page.keyboard.press('Escape');
  await page.waitForTimeout(250);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(250);
}

const page = await context.newPage();
await page.goto(`${ORIGIN}/covenant/${TX}/studio?v=${Date.now()}`, { waitUntil: 'domcontentloaded', timeout: 50000 });
await page.waitForSelector('text=Forge the website people use', { timeout: 25000 });
await page.waitForTimeout(1500);

await page.evaluate(() => {
  const spend = [...document.querySelectorAll('p, h2, h3')].find((el) => /Spend boards/i.test(el.textContent || ''));
  spend?.scrollIntoView({ block: 'start' });
});
await page.waitForTimeout(400);
await shot(page, '32b-studio-spend-boards.png');

await page.evaluate(() => {
  const el = [...document.querySelectorAll('p')].find((n) => /Clocked table|Lock pages|Explain/i.test(n.textContent || ''));
  el?.scrollIntoView({ block: 'start' });
});
await page.waitForTimeout(400);
await shot(page, '32c-studio-more-layouts.png');

await page.evaluate(() => window.scrollTo(0, 0));
await page.waitForTimeout(300);

await page.getByRole('button', { name: 'Full catalog' }).first().click({ force: true });
await page.waitForTimeout(700);
await shot(page, '34-studio-catalog.png');
await page.locator('aside[aria-label="Full catalog"], aside[aria-label*="catalog" i]').evaluate((el) => {
  el.scrollTop = el.scrollHeight / 3;
}).catch(() => {});
await page.waitForTimeout(400);
await shot(page, '34b-studio-catalog-mid.png');
await closeDrawers(page);

await page.getByRole('radio', { name: /Your key/i }).first().click({ force: true });
await page.getByLabel('Page name').fill('Studio tour lock');
await page.getByLabel('One sentence').fill('Only the compiling wallet can open this 0.25 KAS lock.');
await shot(page, '35-studio-named.png');
await page.getByRole('button', { name: 'Forge this website' }).click({ force: true });
await page.waitForTimeout(2200);
await shot(page, '36-studio-canvas.png');

const tools = [
  ['Spend boards', '38-studio-boards-after.png'],
  ['Full catalog', '39-studio-catalog-after.png'],
  ['Layouts', '40-studio-layouts-after.png'],
  ['Insert block', '41-studio-insert.png'],
  ['Live data tokens', '42-studio-tokens.png'],
  ['Opcodes', '43-studio-opcodes.png'],
  ['Preview page', '44-studio-preview.png'],
  ['Page quality', '45-studio-quality.png'],
  ['Layers', '46-studio-layers.png'],
];
for (const [name, file] of tools) {
  await closeDrawers(page);
  const btn = page.getByRole('button', { name });
  if (await btn.count()) {
    await btn.first().click({ force: true, timeout: 8000 });
    await page.waitForTimeout(800);
    await shot(page, file);
  } else {
    console.log('missing', name);
  }
}

await closeDrawers(page);
const more = page.getByRole('button', { name: /More/i }).or(page.locator('button[aria-label="More"], button[title="More"]'));
if (await more.count()) {
  await more.first().click({ force: true });
  await page.waitForTimeout(500);
  await shot(page, '47-studio-more.png');
}

await closeDrawers(page);
const showRight = page.getByRole('button', { name: /Show the page panel|Hide the page panel/i });
if (await showRight.count()) {
  await showRight.first().click({ force: true });
  await page.waitForTimeout(500);
  await shot(page, '37-studio-page-panel.png');
}

await closeDrawers(page);
await shot(page, '48-studio-canvas-wide.png');

await browser.close();
console.log('tour2_ok');
