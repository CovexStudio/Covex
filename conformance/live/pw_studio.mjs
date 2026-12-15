import { connect } from './pw_connect.mjs';
import fs from 'node:fs';
export const TX1 = '7b1285f0d8c21d9955beda63c8222088e5ea00a5736e30ff02b129e142558998';
export async function openStudio(width, tx, redeem, name) {
  const s = await connect(width); const { p, w } = s;
  await w.getByRole('button', { name: /^Connect$/ }).click();
  await p.waitForTimeout(2500);
  await p.getByLabel('Redeem script hex').fill(redeem);
  await p.getByLabel('Funding tx id').fill(tx);
  await p.getByLabel('Page name').fill(name);
  await p.getByRole('button', { name: 'Open in Studio' }).click();
  await p.waitForURL(/studio/, { timeout: 20000 });
  await p.waitForTimeout(4000);
  return s;
}
if (process.argv[1].endsWith('pw_studio.mjs')) {
  const REDEEM = JSON.parse(fs.readFileSync('out/t1_compile.json')).body.script_hex;
  const s = await openStudio(1440, TX1, REDEEM, 'Live probe one'); const { p, log } = s;
  const frames = p.frames().map((f) => f.url()); console.log('FRAMES', frames);
  await p.getByRole('button', { name: 'Heading', exact: true }).first().click();
  await p.waitForTimeout(1500);
  log('AFTER CLICK outline: ' + (await p.evaluate(() => document.body.innerText)).match(/Outline.{0,200}/s)?.[0].replace(/\s+/g, ' '));
  // try drag
  const target = p.locator('iframe').first();
  const tb = await target.boundingBox().catch(() => null); console.log('iframe box', tb);
  const src = p.getByRole('button', { name: 'Text', exact: true }).first();
  const sb = await src.boundingBox();
  if (tb && sb) {
    await p.mouse.move(sb.x + sb.width / 2, sb.y + sb.height / 2); await p.mouse.down();
    for (let i = 1; i <= 20; i++) await p.mouse.move(sb.x + (tb.x + tb.width / 2 - sb.x) * i / 20, sb.y + (tb.y + 80 - sb.y) * i / 20);
    await p.waitForTimeout(400); await p.mouse.up(); await p.waitForTimeout(1500);
  }
  log('AFTER DRAG outline: ' + (await p.evaluate(() => document.body.innerText)).match(/Outline.{0,300}/s)?.[0].replace(/\s+/g, ' '));
  await p.screenshot({ path: 'shots/t1_studio_try.png' });
  await s.b.close();
}
