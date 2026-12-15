import { chromium } from 'playwright';
const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const p = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
const apiHits = [];
p.on('response', (r) => { if (r.url().includes('/api/covenants')) apiHits.push(r.url().replace('https://covex.studio', '')); });
await p.goto('https://covex.studio/', { waitUntil: 'load', timeout: 45000 }); await p.waitForTimeout(5000);
await p.getByRole('button', { name: 'Dismiss' }).click().catch(() => {});
const ids = ['25692d01', 'a01dd6f5', '7b1285f0', '476c974e', '453afdf2'];
let html = await p.content();
console.log('home html contains:', ids.map((i) => i + ':' + html.includes(i)).join(' '));
const t = (await p.evaluate(() => document.body.innerText)).replace(/\s+/g, ' ');
console.log('home text snippet:', t.slice(0, 1200));
// try explorer search
const search = p.locator('input[type=search], input[placeholder*="earch"]').first();
if (await search.count()) { await search.fill('25692d01583eea8f28701a34f6d193381c2966e452c30743106988afb6bc160f'); await search.press('Enter'); await p.waitForTimeout(4000);
  console.log('after search URL', p.url(), '|', (await p.evaluate(() => document.body.innerText)).replace(/\s+/g, ' ').slice(0, 800)); }
await p.screenshot({ path: 'shots/explore_search_1440.png' });
console.log('API', apiHits.slice(0, 6));
await b.close();
