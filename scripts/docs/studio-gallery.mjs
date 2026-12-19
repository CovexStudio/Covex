// Capture the public entry screen and a demonstration rule from a local build.
// No providers, account data or network requests leave the browser.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { extname, resolve, sep } from 'node:path';
import { stat, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const require = createRequire(new URL('../../frontend/package.json', import.meta.url));
const { chromium } = require('playwright');
const root = process.env.FRONTEND_DIST || fileURLToPath(new URL('../../frontend/dist', import.meta.url));
const types = {'.html':'text/html', '.js':'text/javascript', '.css':'text/css',
  '.svg':'image/svg+xml', '.png':'image/png', '.woff2':'font/woff2', '.webp':'image/webp'};
const browser = await chromium.launch();
try {
  for (const [name, path, width, height, selector] of [
    ['build', '/sandbox', 390, 844, '[data-testid="build-editor-input"]'],
    ['studio', '/studio', 390, 844, '.path-source .cm-editor'],
    ['paths', '/studio?pick=1', 1270, 820, '.path-source .cm-editor'],
    ['visual', '/studio?pick=1&view=logic', 1270, 820, '.ls-graph .ls-block'],
    ['designer', '/design?view=design&start=vault', 1270, 820, '.uis-frame .ds-hero'],
    ['cases', '/design?view=test&start=vault', 1270, 820, '.sb-bench']
  ]) {
    const page = await browser.newPage({viewport:{width,height}, serviceWorkers:'block', reducedMotion:'reduce'});
    await page.routeWebSocket('**/*', ws => ws.close());
    await page.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      if (request.method() !== 'GET' || url.origin !== 'https://covex.studio' || url.pathname.startsWith('/api/'))
        return route.fulfill({status:503, json:{error:'offline'}});
      const file = resolve(root, '.' + (request.isNavigationRequest()?'/index.html':url.pathname));
      const type = types[extname(file)];
      if (!file.startsWith(root+sep) || !type || !(await stat(file).catch(()=>null))?.isFile())
        return route.fulfill({status:404});
      return route.fulfill({path:file,contentType:type});
    });
    await page.goto('https://covex.studio'+path);
    await page.locator(selector).first().waitFor({timeout:8000});
    if (name==='designer') {
      await page.locator('#cv-state').selectOption('active');
      await page.getByTestId('uis-name').fill('Active payments');
      await page.getByTestId('uis-tab-style').click();
      await page.getByTestId('uis-accent').fill('#cd8dfa');
    }
    if (name==='cases') await page.getByRole('button',{name:'Add signer sets'}).click();
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(300);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    let bytes;
    for (const quality of [92, 88, 82, 77, 72, 67, 63]) {
      bytes = await page.screenshot({type:'jpeg', quality, animations:'disabled'});
      if (bytes.length < 99000) break;
    }
    assert(bytes.length < 100000);
    await writeFile(new URL('../../assets/guide/'+name+'.jpg', import.meta.url), bytes);
    console.log(name, width, height, bytes.length);
    await page.close();
  }
} finally {
  await browser.close();
}
