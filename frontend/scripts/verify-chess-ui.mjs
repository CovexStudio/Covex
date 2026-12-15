import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';

const ORIGIN = 'https://covex.studio';
const CHESS_TX = '84918a3a51eb190604859316de39e2f88bdcee751d7a08dbdb4730adafba6a35';
const OUT = '/tmp/chess-ui-verify';
mkdirSync(OUT, { recursive: true });

const WELCOME = JSON.stringify({ terms: '1.3', risk: '1.3', privacyAck: '1.3' });

async function open(context, path) {
  const page = await context.newPage();
  await page.goto(`${ORIGIN}${path}`, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(2500);
  return page;
}

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  serviceWorkers: 'block',
  userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
});
await context.addInitScript((welcome) => {
  localStorage.setItem('covex_terms_accepted', '1');
  localStorage.setItem('covex.welcome.v1', welcome);
}, WELCOME);

const report = {};

{
  const page = await open(context, `/?v=${Date.now()}#explorer-results`);
  await page.evaluate(() => {
    document.getElementById('explorer-results')?.scrollIntoView({ block: 'start' });
  }).catch(() => {});
  await page.waitForTimeout(4000);
  const community = page.getByRole('button', { name: /Explore interactive covenants/i });
  if (await community.count()) {
    await community.first().click().catch(() => {});
    await page.waitForTimeout(2500);
  }
  const chessCard = page.locator('[data-event-face="chess"]').first();
  report.exploreChessFace = await chessCard.count();
  report.exploreMiniBoard = await page.locator('[data-chess-card="board"]').count();
  report.exploreSit = await page.locator('[data-event-face="chess"]').filter({ hasText: 'Sit a seat' }).count();
  report.exploreBento = await page.locator('[data-event-face="chess"]').filter({ hasText: 'Bento' }).count();
  if (await chessCard.count()) {
    await chessCard.screenshot({ path: `${OUT}/explore-chess-card.png` });
  }
  await page.screenshot({ path: `${OUT}/explore.png`, fullPage: false });
  report.exploreHtml = (await page.content()).includes('data-chess-card="board"');
  await page.close();
}

{
  const page = await open(context, `/covenant/${CHESS_TX}?v=${Date.now()}`);
  const banner = page.getByText('A new version is available');
  if (await banner.count()) {
    const reload = page.getByRole('button', { name: /reload|refresh|load/i });
    if (await reload.count()) await reload.first().click();
    else await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2000);
  }
  await page.waitForSelector('[data-chess-board="live"], .cvx-chess-table', { timeout: 20000 }).catch(() => {});
  await page.waitForTimeout(3000);
  report.pageTitle = await page.locator('h1, .cvx-cover-stage-title, [data-chess-board]').first().innerText().catch(() => '');
  report.liveBoard = await page.locator('[data-chess-board="live"]').count();
  report.clocks = await page.locator('.cvx-chess-clock').count();
  report.sit = await page.locator('[data-chess-seat="open"]').count();
  report.clubPhoto = await page.locator('img[src*="chess-cover.jpg"], img[src*="chess-club.jpg"]').count();
  report.coverStage = await page.locator('[data-studio-block="cover-stage"]').count();
  report.qr = await page.locator('[data-studio-block="proof-qr"]').count();
  report.bento = await page.getByText('Legal ply', { exact: true }).count();
  report.process = await page.getByText('How this table pays', { exact: true }).count();
  report.statsBand = await page.getByText('HOUSE', { exact: true }).count();
  report.cannotBlock = (await page.content()).includes('cannot block');
  report.sitCopy = await page.locator('[data-chess-seat="open"]').first().innerText().catch(() => '');
  report.openTable = await page.getByText('Open a table').count();
  report.whiteClock = await page.locator('.cvx-chess-clock').last().innerText().catch(() => '');
  report.sideLobby = await page.locator('.cvx-chess-arena-side').count();
  await page.screenshot({ path: `${OUT}/covenant-chess.png`, fullPage: false });
  const board = page.locator('#chess-board, [data-chess-board="live"]').first();
  if (await board.count()) await board.screenshot({ path: `${OUT}/covenant-board.png` });
  await page.screenshot({ path: `${OUT}/covenant-chess-full.png`, fullPage: true });
  await page.close();
}

{
  const page = await open(context, `/chess?v=${Date.now()}`);
  await page.waitForTimeout(2500);
  report.hallBoard = await page.locator('[data-chess-board="live"]').count();
  report.hallClocks = await page.locator('.cvx-chess-clock').count();
  report.hallAtmosphere = await page.locator('.cvx-chess-atmosphere img').count();
  report.hallArena = await page.locator('.cvx-chess-arena').count();
  await page.screenshot({ path: `${OUT}/hall.png`, fullPage: false });
  await page.close();
}

writeFileSync(`${OUT}/report.json`, JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
await browser.close();
