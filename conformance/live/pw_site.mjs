import { connect } from './pw_connect.mjs';
import fs from 'node:fs';
const F = { tx: '25692d01583eea8f28701a34f6d193381c2966e452c30743106988afb6bc160f', redeem: JSON.parse(fs.readFileSync('out/t5_first_compile.json')).body.script_hex };
const Sx = { tx: 'a01dd6f503884f955ba60a3464d60868341964c6a70c14d12680cc627a15351b', redeem: JSON.parse(fs.readFileSync('out/t5_second_compile.json')).body.script_hex };
const src = fs.readFileSync('covenants/t5_first.sil', 'utf8').trim();
const sess = await connect(1440); const { p, w, log } = sess;
await w.getByRole('button', { name: /^Connect$/ }).click(); await p.waitForTimeout(1500);
const txt = async () => (await p.evaluate(() => document.body.innerText)).replace(/\s+/g, ' ');
// claim second lock, save on device
await p.goto('https://covex.studio/claim', { waitUntil: 'load' }); await p.waitForTimeout(2000);
await p.getByLabel('Redeem script hex').fill(Sx.redeem); await p.getByLabel('Funding tx id').fill(Sx.tx);
await p.getByLabel('Page name').fill('Second lock');
await p.getByRole('button', { name: 'Save on this device' }).click(); await p.waitForTimeout(1500);
log('SAVE NOTE: ' + (await p.locator('[data-testid=claim-site]').innerText()).replace(/\s+/g, ' ').slice(-200));
// claim first lock, open studio
await p.reload({ waitUntil: 'load' }); await p.waitForTimeout(2000);
await p.getByLabel('Redeem script hex').fill(F.redeem); await p.getByLabel('Funding tx id').fill(F.tx);
await p.getByLabel('Page name').fill('Paired lock');
await p.getByLabel('What a visitor should know').fill('Two locks that release together to their owner.');
await p.getByRole('button', { name: 'Open in Studio' }).click();
await p.waitForURL(/studio/, { timeout: 20000 }); await p.waitForTimeout(4000);
console.log('URL', p.url());
await p.locator('button:has-text("Locks")').first().click(); await p.waitForTimeout(1200);
log('LOCKS: ' + (await txt()).match(/LOCKS ON THIS PAGE.{0,600}/)?.[0]);
const addBtn = p.getByRole('button', { name: /Add beside this lock/ }).first();
if (await addBtn.count()) { await addBtn.click().catch(() => {}); await p.waitForTimeout(1000); log('LOCKS AFTER ADD: ' + (await txt()).match(/LOCKS ON THIS PAGE.{0,500}/)?.[0]); }
await p.screenshot({ path: 'shots/t5_locks_panel.png' });
await p.keyboard.press('Escape');
await p.locator('button:has-text("Close")').first().click().catch(() => {});
for (const t of ['Heading', 'Text', 'Coin value', 'Entry button', 'Combined request', 'Wallet request'])
  { await p.getByRole('button', { name: t, exact: true }).first().click(); await p.waitForTimeout(600); }
const fr = p.frames().find((f) => f.url() === 'about:srcdoc');
await fr.getByText('Heading', { exact: true }).first().click(); await p.waitForTimeout(800);
await p.locator('input[id$="_text_text"]').first().fill('Paired lock'); await p.waitForTimeout(500);
await fr.getByText('Text', { exact: true }).first().click(); await p.waitForTimeout(800);
const tIn = p.locator('textarea:visible, input[id*="Text-"][id$="_text"]:visible').first();
await tIn.fill('Two locks on Kaspa that release together, in one transaction, to their owner.').catch((e) => console.log('text fill', e.message.slice(0, 120)));
await p.waitForTimeout(800);
log('CANVAS: ' + (await fr.evaluate(() => document.body.innerText)).replace(/\s+/g, ' ').slice(0, 1200));
await p.screenshot({ path: 'shots/t5_studio_editor_1440.png' });
// preview
await p.locator('button:has-text("Preview")').first().click(); await p.waitForTimeout(2500);
console.log('PREVIEW URL', p.url(), 'pages', sess.ctx.pages().length);
const pv = p;
await pv.screenshot({ path: 'shots/t5_site_preview_1440.png', fullPage: true });
log('PREVIEW TEXT: ' + (await pv.evaluate(() => document.body.innerText)).replace(/\s+/g, ' ').slice(0, 1500));
await pv.setViewportSize({ width: 390, height: 844 }); await pv.waitForTimeout(2500);
log('PREVIEW 390 TEXT: ' + (await pv.evaluate(() => document.body.innerText)).replace(/\s+/g, ' ').slice(0, 600));
await pv.screenshot({ path: 'shots/t5_site_preview_390.png', fullPage: true });
const ov = await pv.evaluate(() => document.documentElement.scrollWidth); console.log('390 scrollWidth', ov);
fs.writeFileSync('out/t5_site_storage.json', JSON.stringify(await sess.ctx.storageState()));
console.log('ERRORS', sess.errors.slice(0, 8));
await sess.b.close();
