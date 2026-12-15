import { connect } from './pw_connect.mjs';
import fs from 'node:fs';
const TX = '7b1285f0d8c21d9955beda63c8222088e5ea00a5736e30ff02b129e142558998';
const comp = JSON.parse(fs.readFileSync('out/t1_compile.json')).body;
const ctor = JSON.parse(fs.readFileSync('covenants/t1_probe.ctor.json'));
const src = fs.readFileSync('covenants/t1_probe.sil', 'utf8').trim();
const S = Buffer.from(src).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const sess = await connect(1440); const { p, w, log } = sess;
await w.getByRole('button', { name: /^Connect$/ }).click(); await p.waitForTimeout(1500);
// 1. Build: compile the same source + constructor values
await p.goto('https://covex.studio/sandbox?s=' + S, { waitUntil: 'load' }); await p.waitForTimeout(2500);
await p.locator('input[placeholder="hex characters"]').fill(Buffer.from(ctor[0].data).toString('hex'));
const ints = p.locator('input[placeholder="int"]'); await ints.nth(0).fill(String(ctor[1].data)); await ints.nth(1).fill(String(ctor[2].data));
await p.getByRole('button', { name: 'Compile', exact: true }).first().click();
await p.waitForTimeout(5000);
const bt = await p.evaluate(() => document.body.innerText);
console.log('BUILD has our lock address:', bt.includes('prwux55t8dfskl9v6jzdkxmzmnyudqedt3w78qletw4kh64dn7fjjnmaycqry'));
log('BUILD after compile: ' + bt.replace(/\s+/g, ' ').match(/Website tools from this compile.{0,700}/)?.[0]);
const fundTxt = bt.replace(/\s+/g, ' ').match(/(Fund|Deploy).{0,400}/g)?.slice(-3).join(' || '); log('FUND AREA: ' + fundTxt);
await p.screenshot({ path: 'shots/t1_build_compiled_1440.png', fullPage: true });
const ss = await p.evaluate(() => sessionStorage.getItem('covex.build.compile.v1'));
console.log('session compile saved:', !!ss, ss ? JSON.parse(ss).redeemHex === undefined ? 'n/a' : (JSON.parse(ss).redeemHex === undefined) : '');
// 2. Claim
await p.goto('https://covex.studio/claim', { waitUntil: 'load' }); await p.waitForTimeout(2000);
await p.getByLabel('Redeem script hex').fill(comp.script_hex);
await p.getByLabel('Funding tx id').fill(TX);
await p.getByLabel('Page name').fill('Live probe one');
await p.getByRole('button', { name: 'Open in Studio' }).click();
await p.waitForURL(/studio/, { timeout: 20000 }); await p.waitForTimeout(4000);
for (const t of ['Heading', 'Text', 'Coin value', 'Entry button', 'Entry button', 'Entry form'])
  { await p.getByRole('button', { name: t, exact: true }).first().click(); await p.waitForTimeout(600); }
const fr = p.frames().find((f) => f.url() === 'about:srcdoc');
log('CANVAS: ' + (await fr.evaluate(() => document.body.innerText)).replace(/\s+/g, ' ').slice(0, 1500));
await fr.getByText('Heading', { exact: true }).first().click(); await p.waitForTimeout(1000);
const right = await p.evaluate(() => [...document.querySelectorAll('input,textarea,select')].filter((e) => e.offsetParent).map((e) => `${e.tagName} ${e.type} id=${e.id} label=${e.getAttribute('aria-label')} name=${e.name} val=${String(e.value).slice(0, 40)}`).join('\n'));
console.log('VISIBLE INPUTS after selecting heading\n' + right);
await p.screenshot({ path: 'shots/t1_studio_sel.png' });
fs.writeFileSync('out/t1_state.json', JSON.stringify(await sess.ctx.storageState()));
await sess.b.close();
