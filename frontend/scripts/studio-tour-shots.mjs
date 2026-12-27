import { capturePath } from './operator-paths.mjs';
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const ORIGIN = 'https://covex.studio';
const OUT = capturePath('Covex_Studio_Tour/shots');
mkdirSync(OUT, { recursive: true });
const WELCOME = JSON.stringify({ terms: '1.3', risk: '1.3', privacyAck: '1.3' });
const LUCKY = 'd294126399a145e3d21281f85e8af1d42457fb735ed889320077fe7c27c4fcf1';
const CHESS = '84918a3a51eb190604859316de39e2f88bdcee751d7a08dbdb4730adafba6a35';
const YEAR = 'The Year Gate';

const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: 1,
  serviceWorkers: 'block',
  userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
});
await context.addInitScript((welcome) => {
  localStorage.setItem('covex_terms_accepted', '1');
  localStorage.setItem('covex.welcome.v1', welcome);
}, WELCOME);

async function shot(page, name) {
  await page.screenshot({ path: `${OUT}/${name}`, fullPage: false });
  console.log('shot', name);
}

async function open(path) {
  const page = await context.newPage();
  await page.goto(`${ORIGIN}${path}`, { waitUntil: 'domcontentloaded', timeout: 45000 });
  const banner = page.getByText('A new version is available');
  if (await banner.count()) {
    const reload = page.getByRole('button', { name: /reload|refresh|load/i });
    if (await reload.count()) await reload.first().click();
    else await page.reload({ waitUntil: 'domcontentloaded' });
  }
  await page.waitForTimeout(2500);
  return page;
}

{
  const page = await open(`/?v=${Date.now()}`);
  await shot(page, '01-home.png');
  const community = page.getByRole('button', { name: /Explore interactive covenants/i });
  if (await community.count()) {
    await community.first().click().catch(() => {});
    await page.waitForTimeout(2500);
  }
  await shot(page, '02-explore-grid.png');
  const chess = page.locator('[data-event-face="chess"]').first();
  if (await chess.count()) {
    await chess.screenshot({ path: `${OUT}/03-explore-chess-card.png` });
    console.log('shot', '03-explore-chess-card.png');
  }
  await page.close();
}

{
  const page = await open(`/chess?v=${Date.now()}`);
  await page.waitForTimeout(2000);
  await shot(page, '04-chess-hall.png');
  await page.close();
}

{
  const page = await open(`/covenant/${CHESS}?v=${Date.now()}`);
  await page.waitForSelector('.cvx-chess-table, [data-chess-board="live"]', { timeout: 20000 }).catch(() => {});
  await page.waitForTimeout(2500);
  await shot(page, '05-chess-covenant.png');
  await page.close();
}

{
  const page = await open(`/covenant/${LUCKY}?v=${Date.now()}`);
  await page.waitForTimeout(4000);
  await shot(page, '06-lucky-published-site.png');
  await page.close();
}

{
  const page = await open(`/covenant/${LUCKY}/studio?v=${Date.now()}`);
  await page.waitForTimeout(4000);
  await shot(page, '07-studio-editor.png');
  const palette = page.locator('[data-puck-palette], aside, [class*="Puck"]').first();
  if (await palette.count()) {
    await page.screenshot({ path: `${OUT}/08-studio-palette.png` });
    console.log('shot', '08-studio-palette.png');
  }
  await page.close();
}

{
  const page = await open(`/sandbox?v=${Date.now()}`);
  await page.waitForTimeout(2500);
  await shot(page, '09-build-sandbox.png');
  await page.close();
}

{
  const page = await open(`/?v=${Date.now()}`);
  const connect = page.getByRole('button', { name: /connect wallet/i }).first();
  if (await connect.count()) {
    await connect.click();
    await page.waitForTimeout(800);
    await shot(page, '10-connect-wallet.png');
  }
  await page.close();
}

{
  const page = await open(`/tictactoe?v=${Date.now()}`);
  await page.waitForTimeout(2000);
  await shot(page, '11-tictactoe-hall.png');
  await page.close();
}

await browser.close();
console.log('tour_ok', OUT);
