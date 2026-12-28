// Exercise shipped editors against local files only. No signing or relay adapter.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { networkInterfaces, tmpdir } from 'node:os';
import { resolve } from 'node:path';

assert.deepEqual(Object.keys(networkInterfaces()), ['lo']);
const require = createRequire(new URL('../../frontend/package.json', import.meta.url));
const { chromium, expect } = require('@playwright/test');
const { blake2b } = require('@noble/hashes/blake2b');
const root = realpathSync(process.argv[2]);
const engine = realpathSync(process.env.COVEX_TOCCATA_EXEC);
const compiler = realpathSync(process.env.COVEX_SILVERC);
const fileId = path => createHash('sha256').update(readFileSync(path)).digest('hex');
const enginePin = '4830bb811788d228350db8b74dea79ad4732f6019377f0d54520491c0269e390';
const compilerPin = '1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f';
function verifyTools() {
  assert.equal(fileId(engine), enginePin, 'unreviewed execution engine');
  assert.equal(fileId(compiler), compilerPin, 'unreviewed compiler');
}
verifyTools();
const site = 'https://covex.invalid';
const txid = '42'.repeat(32);
const address = 'kaspa:pr89wgtzs5f9qphvrqvhhkqcggsua7j4nwc8npqsmxd9hwjmqlx36fyjy44yv';
const recipient = 'kaspa:qpumuen7l8wthtz45p3ftn58pvrs9xlumvkuu2xet8egzkcklqtes4ypce9sf';
const coin = { address, outpoint: { transactionId: txid, index: 2 },
  utxoEntry: { amount: '100000000', blockDaaScore: '100', isCoinbase: false,
    scriptPublicKey: { version: 0, scriptPublicKey: 'aa20ce57216285125006ec18197bd8184221cefa559bb0798410d99a5bba5b07cd1d87' } } };
const sample = 'Op1 OpDup OpAdd Op2 OpEqual';
const button = (where, name) => where.getByRole('button', { name, exact: true });

// Wire format from execute_replay in the native engine. Every previous outpoint
// is null, every witness is a short public program and no key is involved.
function replay(body) {
  assert.match(body.redeem, /^5176935[23]87$/);
  const bytes = Buffer.from(body.redeem, 'hex');
  const lock = 'aa20'+Buffer.from(blake2b(bytes, {dkLen:32})).toString('hex')+'87';
  assert.deepEqual(body, { redeem:body.redeem, items:[], sigops:1, output:lock,
    lock:'0', sequence:'0', value:'99000000' });
  const le = (n, size) => Buffer.from(BigInt(n).toString(16).padStart(size * 2, '0'), 'hex').reverse();
  const field = b => Buffer.concat([le(b.length,4), b]);
  const witness = Buffer.concat([le(bytes.length,1), bytes]);
  const wire = Buffer.concat([
    le(0,2), le(body.lock,8), le(0,4), le(1,2), Buffer.alloc(36), le(body.sequence,8),
    le(body.sigops,1), field(witness), le(100000000,8), le(0,2), field(Buffer.from(lock,'hex')),
    le(1,8), le(0,1), le(1,2), le(body.value,8), le(0,2), field(Buffer.from(body.output,'hex')), le(0,2),
  ]);
  const run = spawnSync(engine, ['replay',wire.toString('hex')], { timeout:5000, encoding:'utf8' });
  if (run.error) throw run.error;
  if (run.status === 0) return 'accepted';
  assert.equal(run.status, 1);
  assert.match(run.stderr, /false/i);
  return 'rejected';
}

async function observe(browser, path, probe) {
  const page = await browser.newPage({ serviceWorkers:'block', reducedMotion:'reduce',
    viewport:{width:1440, height:900} });
  page.setDefaultTimeout(7500);
  const failures = [], runs = [], confirmations = [];
  let reads = 0;
  page.on('pageerror', e => failures.push(e.message));
  page.on('dialog', async d => { confirmations.push(d.message()); await d.dismiss(); });
  await page.context().routeWebSocket('**/*', socket => { failures.push('socket'); socket.close(); });
  await page.context().route('**/*', route => {
    const req = route.request(), u = new URL(req.url());
    const method = req.method();
    const deny = () => { failures.push(method+' '+u.pathname); return route.abort(); };
    if (u.origin !== site || u.pathname.startsWith('/wallet/')) return deny();
    if (method === 'POST' && path.startsWith('/design') && u.pathname === '/api/script/scenario') {
      try {
        const body = req.postDataJSON();
        const result = replay(body);
        runs.push({ result, redeem:body.redeem, output:body.output, value:body.value });
        return route.fulfill({ json:{ context:'p2sh-v0-synthetic', result, broadcast:false } });
      } catch (e) {
        failures.push(e.message);
        return route.abort();
      }
    }
    if (method !== 'GET') return deny();
    if (path === '/build?mode=spend' && decodeURIComponent(u.pathname) === '/api/address/'+address+'/utxos') {
      reads++;
      return route.fulfill({ json:[coin] });
    }
    if (u.pathname.startsWith('/api/')) return route.fulfill({status:503, json:{error:'offline'}});
    const file = resolve(root, req.isNavigationRequest() ? 'index.html' : '.'+u.pathname);
    if (!existsSync(file) || !realpathSync(file).startsWith(root+'/') || !statSync(file).isFile())
      return route.fulfill({ status:404 });
    return route.fulfill({ path:file });
  });
  try {
    await page.goto(site+path);
    const result = await probe(page, runs, confirmations);
    assert.deepEqual(confirmations, []);
    assert.equal(reads, path === '/build?mode=spend' ? 1 : 0);
    assert.equal(runs.length, probe === simulate ? 2 : 0);
    return result;
  } finally {
    await page.context().close();
    assert.deepEqual(failures, []);
  }
}

async function opcode(page) {
  await button(page, 'Raw script').click();
  const input = page.getByTestId('build-editor-input');
  const insert = async text => {
    await input.fill(text);
    await page.locator('.opcode-catalog input').fill('0x76');
    await page.locator('.opcode-catalog [data-script-opcode="OpDup"]').click();
  };
  await insert('51');
  await expect(input).toHaveValue('5176');
  const key = 'covex.source.workspace.v1.mainnet.'+'0'.repeat(32);
  const saved = () => page.evaluate(k => JSON.parse(sessionStorage.getItem(k))?.buffers.script, key);
  await expect.poll(saved).toBe('5176');
  const stored = await saved();
  await page.reload();
  await expect(input).toHaveValue(stored);
  const positive = { stored, reopened:await input.inputValue() };
  await insert('514c01');
  await expect(page.locator('.silver-shell .rule-warning[role=alert]')).toBeVisible();
  await expect.poll(saved).toBe('514c01');
  return { positive, negative:{ stored:await saved(), preserved:await input.inputValue() } };
}

// Compile the actual editor value independently of the page's success state.
function compileSilver(source) {
  const dir = mkdtempSync(resolve(tmpdir(), 'covex-author-'));
  try {
    writeFileSync(resolve(dir,'Pine.sil'), source);
    const run = spawnSync(compiler, ['Pine.sil'], {cwd:dir, timeout:5000, encoding:'utf8'});
    if (run.error) throw run.error;
    assert.equal(run.status, 0, run.stderr);
    const {compiled} = JSON.parse(readFileSync(resolve(dir,'Pine.json'),'utf8')).contracts.Pine;
    assert.ok(compiled.bytecode.every(v => Number.isInteger(v) && v >= 0 && v < 256));
    return Buffer.from(compiled.bytecode).toString('hex');
  } finally {
    rmSync(dir, {recursive:true, force:true});
  }
}

async function template(page) {
  const input = page.getByTestId('build-editor-input');
  const source = 'pragma silverscript ^0.1.0;\ncontract Pine() {\n    entry spend(int limit) {\n        require(limit > 5);\n    }\n}';
  await input.fill(source);
  await page.locator('.bd-tools > summary').click();
  const search = page.getByPlaceholder('Find a rule');
  if (!await search.isVisible()) await page.locator('#add-a-rule > summary').click();
  await search.fill('wait to age');
  await page.locator('[data-build-rule="age"]').click();
  const rule = page.locator('[data-added-rule=age]');
  const age = rule.locator('input').first();
  const compile = page.getByTestId('build-compile');
  await age.fill('123');
  const positive = { source:await input.inputValue(), compile:await compile.isEnabled() };
  positive.bytecode = compileSilver(positive.source);
  positive.compiler = compilerPin;
  await age.fill('0');
  await expect(compile).toBeDisabled();
  const negative = { compile:await compile.isEnabled() };
  await rule.locator('button').filter({ hasText:'Remove' }).click();
  negative.restored = await input.inputValue();
  return { positive, negative };
}

async function compile(page) {
  await button(page, 'Raw script').click();
  const input = page.getByTestId('build-editor-input');
  const workspace = page.getByRole('navigation', {name:'Build workspace'});
  const press = () => page.getByTestId('build-compile').click();
  await input.fill(sample);
  await press();
  await button(workspace, 'Output').click();
  await page.getByTestId('build-compile-review').waitFor();
  const positive = await page.evaluate(() => {
    const {source, redeemHex} = JSON.parse(sessionStorage.getItem('covex.build.compile.v1'));
    return {source, redeemHex};
  });
  await button(workspace, 'Code').click();
  await input.fill('514c01');
  await press();
  await page.getByTestId('compile-error').waitFor();
  return { positive, negative:{ source:await input.inputValue(),
    review:await button(workspace, 'Review & Fund').isEnabled(),
    output:await button(workspace, 'Output').isEnabled(),
    last:await page.evaluate(() => sessionStorage.getItem('covex:build:last-compile:v1') !== null) } };
}

async function simulate(page, runs) {
  const once = async (text, expected) => {
    await page.getByLabel('Redeem hex or assembly').fill(text);
    const review = page.getByLabel('Project review');
    const status = review.locator('[aria-live=polite]');
    await expect(status).toBeEmpty();
    await button(review, 'Run scenarios').click();
    await expect(status).toHaveText('Selected path, '+expected);
    return { ...runs.at(-1), rendered:await status.innerText(), engine:enginePin };
  };
  return { positive:await once(sample,'accepted'), negative:await once(sample.replace('Op2','Op3'),'rejected') };
}

async function copy(page) {
  await page.getByLabel('Redeem hex or assembly').fill(sample);
  // A page-local sink avoids both reading and overwriting the host's clipboard.
  await page.evaluate(() => {
    window.writes = [];
    Object.defineProperty(navigator,'clipboard',{value:{ async writeText(text) {
      if (window.refuse) throw new DOMException('Denied','NotAllowedError');
      window.writes.push(text);
    }}});
  });
  const action = button(page.getByLabel('Project review'), 'Copy script');
  await action.click();
  await page.getByText('Redeem script copied.',{exact:true}).waitFor();
  const positive = { writes:await page.evaluate(() => window.writes) };
  await page.evaluate(() => { window.refuse = true; });
  await action.click();
  await page.getByText('Clipboard unavailable. Select the redeem script above.',{exact:true}).waitFor();
  const review = page.getByLabel('Project review');
  return { positive, negative:{ writes:await page.evaluate(() => window.writes),
    selectable:await review.locator('small:text-is("Complete redeem script") + code').innerText(),
    staleSuccess:await page.getByText('Redeem script copied.',{exact:true}).count() } };
}

async function recover(page, _, confirmations) {
  const link = page.getByLabel('Project review').getByRole('link', {name:'Recovery', exact:true});
  await link.click();
  const kit = page.getByLabel('Paste your recovery kit');
  await kit.waitFor();
  await page.reload();
  await kit.waitFor();
  const positive = { path:new URL(page.url()).pathname, editable:await kit.isEditable(),
    empty:await kit.inputValue(), load:await button(page, 'Load recovery kit').isEnabled() };
  await kit.fill('{"broken":');
  await button(page, 'Load recovery kit').click();
  const alert = page.getByRole('alert').filter({ hasText:'Could not read that as JSON' });
  await expect(alert).toBeVisible();
  const rejection = (await alert.innerText()).trim();
  assert.equal(await kit.inputValue(),'{"broken":');
  await page.goBack();
  const raw = page.getByLabel('Redeem hex or assembly');
  await raw.fill(sample);
  await link.click();
  assert.deepEqual(confirmations, ['Leave without saving your changes? Stay here to save a draft first.']);
  return { positive, negative:{ rejection, message:confirmations.pop(), path:new URL(page.url()).pathname,
    draft:await raw.inputValue() } };
}

async function spend(page) {
  const work = page.locator('.sp-work');
  await work.getByLabel('Public reference').fill(txid+':2');
  await work.getByLabel('Redeem script in hex').fill('51');
  await button(work, 'Find unspent outputs').click();
  await work.getByLabel('Mainnet address').fill(recipient);
  const amount = work.getByLabel('Output in sompi');
  await amount.fill('100000000');
  await button(work, 'Review transaction').click();
  const negative = { error:await work.getByRole('alert').innerText(),
    reviews:await work.getByRole('heading', { name:'Review spend' }).count() };
  // One sompi on either side of the final witness fee floor.
  await amount.fill('99343801');
  await button(work, 'Review transaction').click();
  negative.lowFee = await work.getByRole('alert').innerText();
  negative.lowReviews = await work.getByRole('heading', { name:'Review spend' }).count();
  await amount.fill('99343799');
  const estimate = await work.getByText('Fee including all remaining value').locator('strong').innerText();
  await button(work, 'Review transaction').click();
  assert.deepEqual(await work.getByRole('alert').allTextContents(), []);
  await work.getByRole('heading', {name:'Review spend'}).waitFor();
  const [file] = await Promise.all([
    page.waitForEvent('download'), button(work,'Save check-only body').click(),
  ]);
  assert.equal(file.suggestedFilename(), 'covex-check-only.json');
  const body = JSON.parse(readFileSync(await file.path(),'utf8'));
  const summary = work.locator('.sp-review');
  const fee = await summary.locator('p').filter({hasText:'No automatic change'}).locator('strong').innerText();
  const payee = await summary.getByText(recipient,{exact:true}).count();
  const mass = await summary.locator('p').filter({hasText:'Estimated relay mass'}).innerText();
  return {positive:{ body, estimate, fee, payee, mass }, negative};
}

const browser = await chromium.launch();
try {
  const results = {};
  for (const [action, path, probe] of [
    ['insert opcode','/build',opcode],
    ['insert template','/build?rule=age',template],
    ['compile','/build',compile],
    ['simulate','/design?mode=Advanced',simulate],
    ['copy redeem hex','/design?mode=Advanced',copy],
    ['open Recover link','/design?mode=Advanced',recover],
    ['construct spend','/build?mode=spend',spend],
  ]) {
    results['author:'+action] = await observe(browser, path, probe);
  }
  verifyTools();
  console.log(JSON.stringify(results));
} finally {
  await browser.close();
}
