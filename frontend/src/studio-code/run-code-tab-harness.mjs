// Dev-only: serve src/studio-code/harness.html through Vite on 127.0.0.1:4180
// and drive it with Playwright. This page is not a production route.
import { createServer } from 'vite';
import { chromium } from 'playwright';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const PORT = Number(process.env.COVEX_HARNESS_PORT || 4180);
const SHOTS = process.env.COVEX_SHOTS || '/workspace/covex-shots';
const ORIGIN = `http://127.0.0.1:${PORT}`;
const HARNESS = `${ORIGIN}/src/studio-code/harness.html`;

const TEST_APP = {
  entry: 'index.html',
  files: {
    'index.html': `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
  </head>
  <body>
    <div id="app"></div>
    <script type="module" src="./main.tsx"></script>
  </body>
</html>
`,
    'main.tsx': `import { names } from './locks.ts';

async function start() {
  await covex.ready;
  const list = await covex.locks();
  const root = document.getElementById('app');
  const label: string = names(list);
  if (root) root.textContent = label;
  const first = list[0];
  const second = list[1];
  if (first && second) {
    await covex.request([
      { lockId: first.id, entry: 'claim', args: { amount: '1' } },
      { lockId: second.id, entry: 'refund', args: {} },
    ]);
  }
}

start().catch((error) => console.error(error));
`,
    'locks.ts': `export function names(list: { name?: string }[]): string {
  return list.map((row) => row.name || row.id || '').join(', ');
}
`,
  },
};

const server = await createServer({
  configFile: path.join(ROOT, 'vite.config.js'),
  root: ROOT,
  server: { host: '127.0.0.1', port: PORT, strictPort: true },
});
await server.listen();

const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});

const requestsSent = [];
let failed = false;

try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
  const page = await context.newPage();
  page.on('request', (req) => {
    const url = req.url();
    if (/sign|broadcast|submit|wallet\.covex|\/api\/.*spend/i.test(url) && !url.includes('4180') && !url.includes('studio-code')) {
      requestsSent.push(url);
    }
  });
  await page.goto(HARNESS, { waitUntil: 'networkidle', timeout: 60_000 });
  await page.waitForFunction(() => Boolean(window.__covexCodeHarness), null, { timeout: 30_000 });
  await page.evaluate((next) => window.__covexCodeHarness.setCode(next), TEST_APP);
  await page.waitForFunction(() => {
    const node = document.querySelector('[data-testid="received-requests"]');
    if (!node) return false;
    try {
      const data = JSON.parse(node.textContent || '{}');
      return Array.isArray(data.requests) && data.requests.length > 0;
    } catch {
      return false;
    }
  }, null, { timeout: 45_000 });
  const payload = await page.locator('[data-testid="received-requests"]').textContent();
  const parsed = JSON.parse(payload || '{}');
  if (!Array.isArray(parsed.requests) || parsed.requests.length < 1) throw new Error('The parent did not receive a request.');
  const first = parsed.requests[0];
  const items = Array.isArray(first) ? first : [first];
  if (items.length !== 2) throw new Error(`Expected a combined request of 2 items, got ${items.length}`);
  if (items[0].lockId !== 'lock-alpha' || items[1].lockId !== 'lock-beta') throw new Error('Unexpected lock ids in the request.');
  if (parsed.sent !== false || parsed.signed !== false) throw new Error('The harness reported a send or a signature.');
  if (requestsSent.length) throw new Error(`Unexpected network traffic: ${requestsSent.join(', ')}`);
  await page.screenshot({ path: `${SHOTS}/codetab-1440.png`, fullPage: false });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(250);
  await page.screenshot({ path: `${SHOTS}/codetab-390.png`, fullPage: false });
  console.log('HARNESS_OK', JSON.stringify({ items, sent: parsed.sent, signed: parsed.signed, shots: [`${SHOTS}/codetab-1440.png`, `${SHOTS}/codetab-390.png`] }));
} catch (error) {
  failed = true;
  console.error('HARNESS_FAILED', error);
} finally {
  await browser.close();
  await server.close();
}

process.exit(failed ? 1 : 0);
