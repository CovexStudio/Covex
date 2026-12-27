// Test a detached, locally built project tool. No site or provider access.
// COVEX_PROJECT_TOOL=/path/to/private/output ENGINES="chromium firefox webkit" node scripts/check-project-group-recovery.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createServer } from 'vite';
import { chromium, firefox, webkit } from 'playwright';
import { schnorr } from '@noble/curves/secp256k1';
import { bytesToHex } from '@noble/hashes/utils';

const dir = process.env.COVEX_PROJECT_TOOL;
assert.ok(dir, 'Set COVEX_PROJECT_TOOL to the locally built project recovery directory.');
const path = resolve(dir, 'project-recovery.html');
const html = await readFile(path, 'utf8');
const digest = createHash('sha256').update(html).digest('hex');
// Consistency only. An independent release hash must still be verified.
assert.equal((await readFile(resolve(dir, 'project-recovery.sha256'), 'utf8')).trim(), digest + '  project-recovery.html');
assert.match(html, /connect-src 'none'/);

const loader = await createServer({ configFile:false, envDir:false, server:{middlewareMode:true,hmr:false,watch:null},
  optimizeDeps:{noDiscovery:true} });
const [logic, group, wallet] = await (async () => {
  try {
    return await Promise.all(['/src/lib/logicProject.js', '/tools/project-recovery/group.js', '/src/wallet/ext/signPskt.js']
      .map(id => loader.ssrLoadModule(id)));
  } finally { await loader.close(); }
})();
const secret = Object.fromEntries(['a', 'b', 'c', 'd'].map(name => [name, schnorr.utils.randomPrivateKey()]));
const pub = role => bytesToHex(schnorr.getPublicKey(secret[role]));
const address = (await import('../src/lib/multiparty/kaspaAddress.js')).encodeKaspaAddress(schnorr.getPublicKey(secret.b));
const answer = bytesToHex(new TextEncoder().encode('Covex public simulation example'));
const answerKey = 'sha256:' + logic.rule('sha256').value;
const rows = ['vault', 'savings'].map((name, index) => {
  const p = logic.example(name, 'mainnet');
  for (const actor of p.actors) actor.publicKey = pub(actor.id);
  if (index) p.paths[0].rules.push(logic.rule('sha256'));
  return { source:logic.exportProject(p), branch:0, txid:'34'.repeat(32), index, amountSompi:'100000000' };
});
const coins = rows.map(({ txid,index,amountSompi,source }) => ({ txid,index,amountSompi,version:0,
  scriptHex:group.readGroupProject(source).program.lock, isCoinbase:false, covenantId:null }));
const evidence = JSON.stringify({ network:'mainnet',
  coins:coins.map(c => ({...c,unspent:true,blockDaaScore:'100'})),
  observation:{schema:'covex.unspent.v1',tipHash:'ab'.repeat(32),tipDaaScore:'110',synced:true,observedAtMs:Date.now()},
});
const answers = { [answerKey]:answer };
const plan = group.groupSpend(rows, evidence, address, answers);
const json = text => ({ name:'fixture.json', mimeType:'application/json', buffer:Buffer.from(text) });

async function run(name) {
  const browser = await ({ chromium, firefox, webkit })[name].launch({ headless:true,
    executablePath:name === 'webkit' ? process.env.WEBKIT_EXECUTABLE_PATH : undefined });
  try {
    const hosted = await browser.newPage({serviceWorkers:'block'});
    await hosted.route('**/*', route => route.abort());
    await hosted.setContent(html);
    assert.ok(await hosted.isHidden('#load') && await hosted.isHidden('#group-section'));
    assert.match(await hosted.textContent('#status'), /Save this HTML/);
    await hosted.close();
    const page = await browser.newPage({offline:name !== 'webkit',serviceWorkers:'block',viewport:{width:390,height:844}});
    page.setDefaultTimeout(6500);
    const errors = [];
    await page.route(/^(https?|wss?):/, r => r.abort());
    page.on('pageerror', () => errors.push('script error'));
    page.on('console', message => { if (message.type() === 'error') errors.push('console error'); });
    page.on('request', req => { if (!/^(blob|file):/.test(req.url())) errors.push('unexpected request'); });
    const load = (id,text) => page.setInputFiles('#group-' + id,json(text));
    const download = async id => {
      const [file] = await Promise.all([page.waitForEvent('download'),page.click('#group-' + id)]);
      return JSON.parse(await readFile(await file.path(),'utf8'));
    };
    const merge = async value => {
      await load('reply',JSON.stringify(value));
      await page.click('#group-merge');
    };
    const sign = async role => {
      await page.selectOption('#group-signer', pub(role));
      const request = await download('request');
      assert.equal(request.id, plan.id);
      assert.equal(request.txJsonString, JSON.stringify(plan.review.tx));
      assert.ok(!JSON.stringify(request).includes(answer));
      const { signatures } = wallet.signPsktWithKey({ ...request, privateKey:secret[role] });
      return { id:request.id, signatures };
    };
    const open = async () => {
      await page.click('#group-open');
      for (const row of rows) {
        await load('file', row.source);
        const box = page.locator('#group-rows fieldset').nth(row.index);
        for (const key of ['txid','index','amount']) {
          await box.locator('[data-field='+key+']').fill(String(key === 'amount' ? row.amountSompi : row[key]));
        }
      }
      await page.fill('#group-answers input',answer);
      await page.fill('#group-recipient',address);
      await load('coins',evidence);
    };
    await page.goto(pathToFileURL(path).href);
    await open();
    await load('coins',evidence.replace('100000000','100000001'));
    await page.click('#group-prepare');
    await page.getByText('differs from the independent record',{exact:false}).waitFor();
    assert.ok(await page.isHidden('#group-review'));
    await load('coins',evidence);
    await page.click('#group-prepare');
    await page.waitForSelector('#group-review');
    assert.ok((await page.textContent('#group-terms')).includes(plan.id));
    assert.ok(!JSON.stringify(await page.textContent('#group-details')).includes(answer));
    assert.ok(await page.isDisabled('#group-request'));
    await page.check('#group-consent');
    const first = await sign('a');
    assert.deepEqual(first.signatures.map(s => s.index), [0,1]);
    const bad = structuredClone(first);
    bad.signatures[1].signatureHex = '00'.repeat(64);
    await merge(bad);
    await page.getByText('Invalid signature for this transaction',{exact:false}).waitFor();
    assert.ok(await page.isDisabled('#group-save'));
    await merge(first);
    await page.getByText(/^2 verified approvals/).first().waitFor();
    const partial = await download('save');
    assert.ok(!JSON.stringify(partial).includes(answer));
    await page.fill('#group-recipient','');
    assert.ok(await page.isHidden('#group-review'));
    await page.click('#group-reset');
    assert.equal(await page.locator('#group-rows fieldset').count(),0);
    assert.equal(await page.locator('#group-answers input').count(),0);
    await open();
    await page.click('#group-prepare');
    await page.check('#group-consent');
    await merge(partial);
    await page.getByText(/^2 verified approvals/).first().waitFor();
    const last = await sign('c');
    assert.deepEqual(last.signatures.map(s => s.index), [0]);
    await merge(last);
    await page.waitForSelector('#group-completed');
    assert.ok(await page.isDisabled('#group-finish'));
    for (const width of [320,375,390,430,768,1024,1440,1920]) {
      await page.setViewportSize({width,height:844});
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),name+' overflow at '+width);
    }
    await page.check('#group-release');
    const result = await download('finish');
    const merged = plan.merge(JSON.stringify(partial)).merge(JSON.stringify(last));
    assert.ok(result.check_only === true && JSON.stringify(result) === JSON.stringify(merged.assemble(answers,plan.id)));
    await page.click('#group-reset');
    assert.equal(await page.textContent('#group-details'),'');
    assert.equal(await page.inputValue('#group-reply'),'');
    // The historical single-project path remains available after switching.
    await page.setInputFiles('#file',json(rows[0].source));
    await page.waitForSelector('#context');
    assert.ok(await page.isHidden('#group-open'));
    await page.click('#reset');
    assert.deepEqual(errors,[]);
    console.log(name, 'detached recovery, two synthetic inputs, mixed thresholds, approval restoration, tamper rejection and eight widths passed');
  } finally { await browser.close(); }
}
for (const name of (process.env.ENGINES || 'chromium').split(/\s+/).filter(Boolean)) await run(name);
