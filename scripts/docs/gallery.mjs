// Repackage explicitly reviewed browser captures and capture the empty recovery
// app without network access. No key, recovery kit, signatures or wallets needed.
// Usage: node scripts/docs/gallery.mjs /path/to/reviewed-screens
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const workspace = fileURLToPath(new URL('../../../', import.meta.url));
const require = createRequire(new URL('../../frontend/package.json', import.meta.url));
const { chromium } = require('playwright');
const source = process.argv[2];
assert(source, 'Provide a folder containing reviewed screenshots from an isolated test session.');
const browser = await chromium.launch();
const context = await browser.newContext({ viewport:{width:390,height:844},serviceWorkers:'block' });
try {
  const page = await context.newPage();
  const home=resolve(workspace,'covex-recovery');
  const files = ['index.html','covex-cold-recovery.html','family-project.js'].map(name=>pathToFileURL(resolve(home,name)).href);
  await page.route('**/*',route=>files.includes(route.request().url()) ? route.continue() : route.abort());
  async function save(repo,name) {
    const dir=resolve(workspace,repo,'assets/guide');
    mkdirSync(dir,{recursive:true});
    const bytes=await page.screenshot({type:'jpeg',quality:92});
    assert(bytes.length<100000);
    writeFileSync(resolve(dir,name+'.jpg'),bytes);
    console.log(repo,name,bytes.length);
  }
  for(const [repo,name,file] of [
    ['Covex','build','readyafter/chromium-390-sandbox.png'],
    ['Covex','studio','readyafter/chromium-390-studio.png'],
    ['Covex','cosign','signing-screens/signing-390-review.png'],
    ['Covex-Wallet','setup','readyafter/chromium-390-wallet.png'],
    ['Covex-Wallet','review','wallet-review/wallet-390-summary.png'],
    ['Covex-Wallet','consent','wallet-review/wallet-390-consent.png'],
  ]) {
    const src = readFileSync(resolve(source,file)).toString('base64');
    await page.setContent('<style>body{margin:0}</style><img alt="" src="data:image/png;base64,'+src+'">');
    const size = await page.locator('img').evaluate(async img=>{
      await img.decode();
      return { width:img.naturalWidth, height:img.naturalHeight };
    });
    await page.setViewportSize(size);
    await save(repo,name);
  }
  await page.goto(files[0]);
  await save('covex-recovery','files');
  await page.goto(files[1]);
  await page.locator('#parseKit').waitFor();
  await save('covex-recovery','kit');
  await page.locator('h2').filter({ hasText:'Build, sign, broadcast' }).evaluate(el=>el.scrollIntoView({block:'start'}));
  await save('covex-recovery','export');
} finally { await browser.close(); }
