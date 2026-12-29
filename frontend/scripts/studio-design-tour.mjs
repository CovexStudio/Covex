#!/usr/bin/env node
import { capturePath, homePath } from './operator-paths.mjs';
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';

const ORIGIN = 'https://covex.studio';
const OUT = capturePath('Covex_Studio_Tour/shots');
mkdirSync(OUT, { recursive: true });
const WELCOME = JSON.stringify({ terms: '1.3', risk: '1.3', privacyAck: '1.3', acceptedAt: Date.now() });
const CREATOR = 'kaspa:qzy92k0zrazjjlahckaqlkt00xavrlr6kmms4fxtwm95adrsphmjv2wd2eszv';
const META = JSON.parse(readFileSync(homePath('.kaspa-wallets/studio-compile-singlesig.meta.json'), 'utf8'));
const TX = META.txid;
const notes = [];

const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const context = await browser.newContext({
  viewport: { width: 1600, height: 1000 },
  deviceScaleFactor: 1,
  serviceWorkers: 'block',
  userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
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
  notes.push(name);
}

async function open(path) {
  const page = await context.newPage();
  await page.goto(`${ORIGIN}${path}`, { waitUntil: 'domcontentloaded', timeout: 50000 });
  const banner = page.getByText('A new version is available');
  if (await banner.count()) {
    const reload = page.getByRole('button', { name: /reload|refresh|load/i });
    if (await reload.count()) await reload.first().click();
    else await page.reload({ waitUntil: 'domcontentloaded' });
  }
  await page.waitForTimeout(1800);
  return page;
}

{
  const page = await open(`/sandbox?v=${Date.now()}`);
  await shot(page, '20-build-empty.png');
  const op = page.locator('[data-opcode="OpCheckSig"]').first();
  if (await op.count()) {
    await op.click();
    await page.waitForTimeout(800);
    await shot(page, '21-build-your-key.png');
  }
  const compile = page.getByRole('button', { name: /^Compile$/i }).or(page.getByRole('button', { name: /Compile script/i }));
  if (await compile.count()) {
    await compile.first().click();
    await page.waitForTimeout(1500);
    await shot(page, '22-build-compiled.png');
  } else {
    const fund = page.getByRole('button', { name: /Fund|Deploy/i }).first();
    if (await fund.count()) {
      await fund.click().catch(() => {});
      await page.waitForTimeout(800);
    }
    await shot(page, '22-build-compiled.png');
  }
  await page.close();
}

{
  const page = await open(`/covenant/${TX}/studio?v=${Date.now()}`);
  await page.waitForTimeout(3500);
  const body = (await page.locator('body').innerText()).slice(0, 900);
  console.log('studio_snip', body.replace(/\n+/g, ' | ').slice(0, 500));
  await shot(page, '30-studio-first.png');
  const forge = page.getByRole('heading', { name: /Forge the website people use/i });
  const gate = page.getByText('Connect your wallet to open the Studio');
  console.log('forge', await forge.count(), 'gate', await gate.count());
  if (await forge.count()) {
    await shot(page, '31-studio-start.png');
    await page.evaluate(() => {
      const el = document.querySelector('[aria-label="Page layouts"], [aria-label="Suggested layout"]');
      el?.scrollIntoView({ block: 'start' });
    });
    await page.waitForTimeout(400);
    await shot(page, '32-studio-layouts.png');
    const boardsBtn = page.getByRole('button', { name: /Boards/i }).first();
    if (await boardsBtn.count()) {
      await boardsBtn.click();
      await page.waitForTimeout(700);
      await shot(page, '33-studio-boards.png');
    }
    const catalogBtn = page.getByRole('button', { name: /Full catalog|Catalog/i }).first();
    if (await catalogBtn.count()) {
      await catalogBtn.click();
      await page.waitForTimeout(700);
      await shot(page, '34-studio-catalog.png');
    }
    const keyCard = page.getByRole('radio', { name: /Your key/i }).first();
    if (await keyCard.count()) await keyCard.click();
    const name = page.getByLabel('Page name');
    if (await name.count()) await name.fill('Studio tour lock');
    const sentence = page.getByLabel('One sentence');
    if (await sentence.count()) await sentence.fill('Only the compiling wallet can open this 0.25 KAS lock.');
    await shot(page, '35-studio-named.png');
    const forgeBtn = page.getByRole('button', { name: /Forge this website/i });
    if (await forgeBtn.count()) {
      await forgeBtn.click();
      await page.waitForTimeout(1800);
      await shot(page, '36-studio-canvas.png');
    }
    const settings = page.getByRole('button', { name: /settings|page panel|Hide the page panel|Show the page panel/i }).first();
    const settingsExact = page.locator('button[title*="page panel"], button[aria-label*="page panel"], button[aria-label="Settings"]').first();
    if (await page.getByRole('button', { name: 'Settings' }).count()) {
      await page.getByRole('button', { name: 'Settings' }).click();
      await page.waitForTimeout(600);
      await shot(page, '37-studio-settings.png');
    } else if (await settingsExact.count()) {
      await settingsExact.click();
      await page.waitForTimeout(600);
      await shot(page, '37-studio-settings.png');
    }
    for (const [label, file] of [
      ['Spend boards', '38-studio-boards-after.png'],
      ['Full catalog', '39-studio-catalog-after.png'],
      ['Layouts', '40-studio-layouts-after.png'],
      ['Insert block', '41-studio-insert.png'],
      ['Live data tokens', '42-studio-tokens.png'],
      ['Opcodes', '43-studio-opcodes.png'],
      ['Preview page', '44-studio-preview.png'],
      ['Page quality', '45-studio-quality.png'],
      ['Layers', '46-studio-layers.png'],
    ]) {
      const btn = page.getByRole('button', { name: label }).first();
      if (await btn.count()) {
        await btn.click();
        await page.waitForTimeout(700);
        await shot(page, file);
      } else {
        console.log('missing', label);
      }
    }
    const more = page.getByRole('button', { name: /More|Tools/i }).first();
    if (await more.count()) {
      await more.click();
      await page.waitForTimeout(500);
      await shot(page, '47-studio-more.png');
    }
    await shot(page, '48-studio-canvas-wide.png');
  }
  await page.close();
}

writeFileSync('/tmp/studio-tour-notes.json', JSON.stringify({ tx: TX, shots: notes, studio: META.studio }, null, 2));
await browser.close();
console.log('tour_ok', notes.length, TX);
