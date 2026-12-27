// Unsigned, synthetic recovery only. Run against an extracted and independently
// verified reader. No signing functions, wallet sessions or transport.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { createServer } from 'vite';
import { chromium, firefox, webkit } from 'playwright';
import { currentKit } from '../src/lib/recoveryReleases.js';
import { encodeKaspaAddress } from '../src/lib/multiparty/kaspaAddress.js';

const dir = process.env.COVEX_PROJECT_TOOL;
assert.ok(dir, 'Set COVEX_PROJECT_TOOL to the extracted reader directory.');
const path = resolve(dir, 'project-recovery.html');
const digest = createHash('sha256').update(await readFile(path)).digest('hex');
const manifest = await readFile(resolve(dir, 'SHA256SUMS'), 'utf8');
const pinned = await readFile(resolve('tools/checksums',currentKit+'.sha256'), 'utf8');
assert.equal(manifest,pinned.split('\n').slice(1).join('\n'),'Use an independently verified current release.');
assert.ok(manifest.split('\n').includes(digest + '  project-recovery.html'));
console.log('Reader', digest);
const server = await createServer({ configFile:false, envDir:false, server:{middlewareMode:true,hmr:false,watch:null},
  optimizeDeps:{noDiscovery:true} });
const [logic, spends] = await (async () => {
  try {
    return await Promise.all(['/src/lib/logicProject.js', '/src/lib/logicSpend.js'].map(x => server.ssrLoadModule(x)));
  } finally { await server.close(); }
})();
const project = logic.example('vault', 'mainnet');
const publicKeys = logic.simulationKeys().pub;
for (const actor of project.actors) actor.publicKey = publicKeys[actor.id];
const source = logic.exportProject(project);
const {program} = spends.projectContext(project, project.network);
const recipient = encodeKaspaAddress(Buffer.from(publicKeys.d, 'hex'));
const sample = { txid:'ab'.repeat(32), index:1, amountSompi:'100000000', scriptHex:program.lock,
  version:0, isCoinbase:false, covenantId:null, unspent:true, blockDaaScore:'400000000' };
const fields = { txid:sample.txid, index:'1', amount:sample.amountSompi, recipient, lock:program.lock };

async function check(name) {
  const browser = await ({ chromium, firefox, webkit })[name].launch({
    executablePath:name === 'webkit' ? process.env.WEBKIT_EXECUTABLE_PATH : undefined,
  });
  const errors = [];
  try {
    const page = await browser.newPage({ serviceWorkers:'block', offline:name !== 'webkit', viewport:{width:320,height:760} });
    page.setDefaultTimeout(5000);
    page.on('pageerror',()=>errors.push('script error'));
    page.on('request',req=>{ if (req.url() !== pathToFileURL(path).href) errors.push('non-file access'); });
    page.on('download',()=>errors.push('unexpected export'));
    await page.route(/^(https?|wss?):/, r=>r.abort());
    await page.clock.install({time:new Date()});
    const load = (id, value) => page.setInputFiles('#'+id,{
      name:'synthetic.json',mimeType:'application/json',buffer:Buffer.from(typeof value==='string'?value:JSON.stringify(value)),
    });
    const text = (id,value)=>page.waitForFunction(([id,value])=>document.getElementById(id).textContent.includes(value),[id,value]);
    const now = ()=>page.evaluate(()=>Date.now());
    for (const group of [false,true]) {
      await page.goto(pathToFileURL(path).href);
      if (group) {
        await page.click('#group-open');
        for (let i=0;i<2;i++) {
          await load('group-file',source);
          const row = page.locator('#group-rows fieldset').nth(i);
          for (const k of ['txid','index','amount']) {
            await row.locator('[data-field='+k+']').fill(k==='index'?String(1+i):fields[k]);
          }
        }
        await page.fill('#group-recipient',recipient);
      } else {
        await load('file',source);
        for (const [k,v] of Object.entries(fields)) await page.fill('#'+k,v);
      }
      const prefix = group ? 'group-' : '';
      const upload = group ? 'group-coins' : 'evidence';
      const review = '#'+prefix+'review', prepare = '#'+prefix+'prepare';
      const prepareWith = async (data, error) => {
        if (data) await load(upload,data);
        await page.click(prepare);
        if (error) {
          await page.waitForFunction(([id, expected])=>!document.getElementById(id).hidden ||
            document.getElementById('status').textContent.includes(expected), [prefix+'review',error]);
          assert.ok(await page.isHidden(review), 'No preview without a fresh independent coin record');
          assert.ok((await page.textContent('#status')).includes(error));
        } else await page.locator(review).waitFor();
      };
      const proof = {network:'mainnet',observation:{schema:'covex.unspent.v1',observedAtMs:await now(),
        tipHash:'bc'.repeat(32),tipDaaScore:'500000000',synced:true},
        coins:group ? [sample,{...sample,index:2}] : [sample]};
      await prepareWith(null,'coin record');
      const stale = structuredClone(proof);
      stale.observation.observedAtMs -= 900000;
      await prepareWith(stale,'expired');
      for (let i=0;i<proof.coins.length;i++) {
        const spent = structuredClone(proof);
        spent.coins[i].unspent = false;
        await prepareWith(spent,'spent');
      }
      const different = structuredClone(proof);
      different.coins[0].amountSompi = '100000001';
      await prepareWith(different,'differs');
      // A late successful file read must not reopen an obsolete review
      // after the user has replaced the record with a spent output.
      await load(upload,proof);
      await page.evaluate(()=>{
        const read = Blob.prototype.text;
        Blob.prototype.text = function () {
          Blob.prototype.text = read;
          const bytes = read.call(this);
          return new Promise(resolve=>{window.finishRead=()=>resolve(bytes);});
        };
      });
      await page.click(prepare);
      await page.waitForFunction(()=>typeof window.finishRead==='function');
      const withdrawn=structuredClone(proof);
      withdrawn.coins[0].unspent=false;
      await prepareWith(withdrawn,'spent');
      await page.evaluate(async()=>{window.finishRead();delete window.finishRead;await Promise.resolve();});
      assert.ok(await page.isHidden(review));
      await prepareWith(proof);
      await text(prefix+'freshness',proof.observation.tipHash);
      for (const width of [320,390,768,1440]) {
        await page.setViewportSize({width,height:820});
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth));
      }
      if (process.env.COVEX_REPORTS && name!=='webkit') {
        await page.setViewportSize({width:390,height:844});
        await page.locator('#'+prefix+'freshness').scrollIntoViewIfNeeded();
        await page.screenshot({path:resolve(process.env.COVEX_REPORTS,name+'-'+prefix+'review.png'),caret:'initial'});
      }
      if (group) await page.check('#group-consent');
      const exportButton = group ? '#group-request' : '#unsigned';
      assert.ok(await page.isEnabled(exportButton));
      await page.clock.fastForward(900001);
      await text('status','expired');
      assert.ok(await page.isHidden(review));
      // Even if a queued click arrives after expiry it must not download.
      await page.locator(exportButton).evaluate(b=>b.click());
      proof.observation.observedAtMs = await now();
      await prepareWith(proof);
      if (group) assert.ok(!await page.isChecked('#group-consent'));
      // A backward adjustment can occur before the scheduled expiry callback.
      // Moving the clock forward again must not reactivate the old review.
      if (group) await page.check('#group-consent');
      const beforeRollback = await now();
      await page.clock.setSystemTime(new Date(beforeRollback-5000));
      await page.click(exportButton);
      await text('status','clock changed');
      const assertClosed = async () => {
        assert.ok(await page.isHidden(review),'Retire the old review on action-time expiry');
        for (const id of group ? ['request','save','merge','finish'] : ['unsigned','finish']) {
          assert.ok(await page.isDisabled('#'+prefix+id));
        }
        if (group) assert.ok(!await page.isChecked('#group-consent'));
        assert.equal(await page.inputValue('#'+upload),'');
        assert.equal(await page.textContent('#'+prefix+'freshness'),'');
      };
      await assertClosed();
      await page.clock.setSystemTime(new Date(beforeRollback+1000));
      await page.locator(exportButton).evaluate(b=>b.click());
      await assertClosed();
      // A suspended tab may reach the deadline before the timer callback.
      proof.observation.observedAtMs = await now();
      await prepareWith(proof);
      if (group) await page.check('#group-consent');
      await page.clock.setSystemTime(new Date(proof.observation.observedAtMs+900000));
      await page.click(exportButton);
      await text('status','expired');
      await assertClosed();
      await prepareWith(null,'coin record');
      proof.observation.observedAtMs = await now();
      await prepareWith(proof);
      if (group) assert.ok(!await page.isChecked('#group-consent'));
      await load(upload,stale);
      assert.ok(await page.isHidden(review));
      await prepareWith(null,'expired');
      assert.deepEqual(errors,[]);
      console.log(name,group?'grouped':'single','missing, stale, spent, changed amount, delayed read, current, expiry, retry, clock rollback, action-time deadline and replacement checked');
    }
  } finally { await browser.close(); }
}
for(const name of (process.env.ENGINES || 'chromium').split(' ')) await check(name);
