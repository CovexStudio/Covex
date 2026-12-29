// Isolated local files and synthetic Treasury fixtures only. No nodes or wallets.
import { createServer } from 'vite';
import { chromium, firefox, webkit } from 'playwright';
import { mkdtemp, writeFile, readFile, unlink, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { buildPage } from '../tools/partial-recovery/build.mjs';

const server = await createServer({
  configFile:false, envDir:false, server:{ middlewareMode:true, hmr:false }, optimizeDeps:{ noDiscovery:true },
});
let sample;
try {
  const fixtures = await server.ssrLoadModule('/src/lib/partialRecovery.fixture.js');
  sample = fixtures.samplePartial();
} finally { await server.close(); }

const html = await buildPage();
if(process.env.COVEX_PARTIAL_TOOL) {
  assert.deepEqual(await readFile(join(process.env.COVEX_PARTIAL_TOOL,'partial-recovery.html')),Buffer.from(html));
}
const dir = await mkdtemp(join(tmpdir(), 'covex-partial-'));
const path = join(dir, 'partial-recovery.html');
await writeFile(path, html, { mode:0o600, flag:'wx' });

async function run(name) {
  const browser = await ({ chromium, firefox, webkit })[name].launch({
    executablePath:name === 'webkit' ? process.env.WEBKIT_EXECUTABLE_PATH : undefined,
  });
  const errors = [];
  try {
    // Keep this entirely local. A document served outside a top-level
    // file URL must expose instructions only, even when the script can run.
    const hosted = await browser.newPage({ serviceWorkers:'block' });
    await hosted.route('**/*', route => route.abort());
    await hosted.setContent(html);
    assert.ok(await hosted.isHidden('#load'));
    assert.match(await hosted.textContent('#status'), /verified HTML file directly/);
    await hosted.close();
    const page = await browser.newPage({ serviceWorkers:'block', offline:name !== 'webkit', viewport:{ width:390, height:844 } });
    page.setDefaultTimeout(5000);
    page.on('pageerror', () => errors.push('script error'));
    page.on('console', item => { if (item.type() === 'error') errors.push(item.text().slice(0,100).replace(/[a-zA-Z0-9]{16,}/g, '…')); });
    await page.route(/^(https?|wss?):/, route => { errors.push('network request'); return route.abort(); });
    page.on('request', r => { if (!/^(file|blob):/.test(r.url())) errors.push('non-file access'); });
    const load = (id, text) => page.setInputFiles('#' + id, {
      name:id + '.json', mimeType:'application/json', buffer:Buffer.from(text),
    });
    const disabled = id => page.isDisabled('#' + id);
    const click = id => page.click('#' + id);
    const matches = (id, text) => page.waitForFunction(([selector, label]) =>
      document.getElementById(selector).textContent.includes(label), [id, text]);
    const download = async id => {
      const [job] = await Promise.all([page.waitForEvent('download'), click(id)]);
      try { return JSON.parse(await readFile(await job.path(), 'utf8')); }
      finally { await job.delete(); }
    };
    const merge = async text => { await load('reply', text); await click('merge'); };
    await page.goto(pathToFileURL(path).href);
    assert.ok(await disabled('check'));
    if (process.env.COVEX_REPORTS && name !== 'webkit') await page.screenshot({ caret:'initial', path:join(process.env.COVEX_REPORTS, name + '-offline-empty.png') });
    const { spendText, evidenceText, signatureFile, signedCopy } = sample;
    const bad = JSON.parse(evidenceText);
    bad.coins[1].amountSompi = '20';
    await load('spend', spendText);
    const current=JSON.parse(evidenceText);
    const spent=structuredClone(current);
    spent.coins.at(-1).unspent=false;
    const stale=structuredClone(current);
    stale.observation.observedAtMs=Date.now()-900001;
    const legacy=structuredClone(current);
    delete legacy.observation;
    for (const [body,error] of [[legacy,'current independent'],[stale,'expired'],[spent,'spent or']]) {
      await load('evidence', JSON.stringify(body));
      await click('check');
      await matches('status',error);
      assert.ok(await page.isHidden('#review') && await disabled('request') && await disabled('final'));
    }
    await load('evidence', JSON.stringify(bad));
    await click('check');
    await matches('status', 'differs');
    assert.ok(await page.isHidden('#review'));
    await load('evidence', evidenceText);
    await click('check');
    await matches('progress', '5 more signatures');
    await matches('summary', '3000000 sompi');
    await matches('freshness','Check again by');
    await matches('summary',current.observation.tipHash);
    await matches('inputs','block DAA score');
    await matches('outputs', '297000000 sompi');
    assert.equal(await page.locator('#inputs article').count(), 3);
    for (const [width,height] of [[320,568],[375,667],[390,844],[430,932],[768,1024],[844,390],[1024,768],[1440,900]]) {
      await page.setViewportSize({ width, height });
      // Match the existing empty-screen probe. Playwright's WebKit
      // screenshot helper injects inline styles blocked by this file's CSP.
      // All three engines still run every layout assertion and CSP check.
      if (process.env.COVEX_REPORTS && name !== 'webkit' && [320,390,768,1440].includes(width)) {
        await page.screenshot({caret:'initial',path:join(process.env.COVEX_REPORTS, name+'-snapshot-'+width+'.png')});
      }
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1 &&
        [...document.querySelectorAll('button')].every(b => b.clientHeight >= 42 && b.getBoundingClientRect().right <= innerWidth + 1)),
      'Controls or text overflow at width ' + width);
    }
    assert.ok(await disabled('request') && await disabled('partial') && await disabled('final'));
    await click('confirm');
    assert.ok(await disabled('final'));
    const request = await download('request');
    assert.ok(request.id === JSON.parse(spendText).id);
    assert.equal(request.options.signInputs.length, 2);
    assert.equal(JSON.parse(request.txJsonString).inputs.length, 3);
    await merge(signatureFile('alice'));
    await matches('progress', '3 more signatures');
    assert.ok(await disabled('request') && await disabled('partial'));
    const invalid = JSON.parse(signatureFile('carol'));
    invalid.signatures[1].signatureHex = '00'.repeat(64);
    await merge(JSON.stringify(invalid));
    await matches('feedback', 'does not verify');
    await matches('progress', '3 more signatures');
    await merge(signedCopy('carol'));
    await matches('progress', '1 more signature needed');
    await click('confirm');
    assert.ok(await disabled('final'));
    const copy = await download('partial');
    assert.equal(Object.keys(copy.sigs).length, 4);
    await click('reset');
    assert.ok(await page.isHidden('#review') && await disabled('check'));
    await load('spend', JSON.stringify(copy));
    await load('evidence', evidenceText);
    await click('check');
    await matches('progress', '1 more signature needed');
    await merge(signatureFile('payer'));
    await matches('progress', 'requirements met');
    assert.ok(await disabled('final') && await page.isHidden('#pending'));
    await click('confirm');
    const body = await download('final');
    assert.equal(body.check_only, true);
    assert.equal(body.transaction.inputs.length, 3);
    assert.equal(body.transaction.outputs[0].amount, '297000000');
    await page.evaluate(()=>{
      const now = Date.now;
      Date.now=()=>now()+900001;
      window.dispatchEvent(new Event('focus'));
      Date.now=now;
    });
    await matches('freshness','expired');
    assert.ok(await disabled('final') && !(await disabled('partial')));
    const archived=await download('partial');
    assert.equal(archived.id,copy.id);
    assert.equal(Object.keys(archived.sigs).length,5);
    await load('evidence', '{}');
    assert.ok(await page.isHidden('#review') && await disabled('final'));
    await load('evidence', evidenceText);
    // Reset must win against a read that resolves after the user cleared the form.
    await page.evaluate(() => {
      const original = File.prototype.text;
      const gate = new Promise(resolve => { window.resumeRead = resolve; });
      File.prototype.text = async function () {
        const contents = original.call(this);
        await gate;
        return contents;
      };
    });
    await click('check');
    await matches('status', 'Checking files');
    await click('reset');
    await page.evaluate(() => { window.resumeRead(); });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    assert.ok(await page.isHidden('#review') && await disabled('check'));
    assert.deepEqual(errors, []);
    console.log(name + ' · 8 widths, stale, spent, missing and mismatched records, offline exchange, retry, re-import, check-only export, expiry and reset passed');
  } finally { await browser.close(); }
}

try {
  for (const name of (process.env.ENGINES || 'chromium').split(' ')) await run(name);
} finally {
  await unlink(path);
  await rmdir(dir);
}
