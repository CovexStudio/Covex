import { openStudio, TX1 } from './pw_studio.mjs';
import fs from 'node:fs';
const REDEEM = JSON.parse(fs.readFileSync('out/t1_compile.json')).body.script_hex;
const s = await openStudio(1440, TX1, REDEEM, 'Live probe one'); const { p, log } = s;
for (const t of ['Heading', 'Text', 'Coin value', 'Entry button', 'Entry form', 'Wallet request'])
  { await p.getByRole('button', { name: t, exact: true }).first().click(); await p.waitForTimeout(700); }
const txt = await p.evaluate(() => document.body.innerText);
log('OUTLINE: ' + txt.match(/Outline.{0,400}/s)?.[0].replace(/\s+/g, ' '));
// right panel (last aside?)
const right = await p.evaluate(() => { const as = [...document.querySelectorAll('aside')]; return as.map((a) => String(a.className) + ' :: ' + (a.innerText||'').slice(0, 900).replace(/\s+/g, ' ')).join('\n##\n'); });
log('PANELS: ' + right.slice(0, 4000));
// what's inside the canvas iframe
const fr = p.frames().find((f) => f.url() === 'about:srcdoc');
if (fr) log('CANVAS: ' + (await fr.evaluate(() => document.body.innerText)).replace(/\s+/g, ' ').slice(0, 1500));
await p.screenshot({ path: 'shots/t1_studio_blocks.png' });
if (fr) { await fr.getByText('Entry button', {exact:false}).first().click().catch(e=>console.log('clk',e.message.slice(0,100))); await p.waitForTimeout(1200);
 log('AFTER SELECT ENTRY BUTTON: ' + (await p.evaluate(() => [...document.querySelectorAll('aside')].map(a=>(a.innerText||'').slice(0,1500)).join(' ## '))).replace(/\s+/g,' '));
 await p.screenshot({ path: 'shots/t1_studio_entrybtn.png' }); }
await s.b.close();
