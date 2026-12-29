// Run from Covex/frontend. Build two throwaway checkout fixtures, never the active dist.
// These local commit IDs demonstrate the release gate only. They are not candidates.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const fixture = mkdtempSync(join(tmpdir(), 'wallet-gate-'));
const site = join(fixture, 'Covex');
const wallet = join(fixture, 'Covex-Wallet');
const git = (cwd, ...args) => execFileSync('git', args, {
  cwd, encoding:'utf8', env:{PATH:process.env.PATH,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'},
}).trim();
const sha = path => createHash('sha256').update(readFileSync(path)).digest('hex');
const env = {PATH:process.env.PATH, SOURCE_DATE_EPOCH:'1700000000', RAYON_NUM_THREADS:'2'};
function run(root, pins, preview = false) {
  return spawnSync(process.execPath, ['../wallet/web/build.mjs', ...(preview ? ['--preview'] : [])], {
    cwd:join(root,'frontend'), encoding:'utf8', env:{...env,...pins},
  });
}

async function exerciseController(dist) {
  const {createServer} = await import('node:http');
  const {chromium} = await import('playwright');
  const fixture = path => readFileSync(join(dist,path));
  const app = fixture('app.js').toString();
  const boot = app.indexOf('//#region ../wallet/web/app.js');
  assert(boot > 0);
  const info = JSON.parse(fixture('build-info.json'));
  let stale = false;
  let metadata = info;
  const server = createServer((request, response) => {
    const path = new URL(request.url,'http://127.0.0.1').pathname.slice(1) || 'index.html';
    if (request.method !== 'GET' || !/^(?:index\.html|build-info\.json|style\.css|manifest\.webmanifest|sw\.js|app\.js|(?:fonts|icons)\/[\w.-]+)$/.test(path)) {
      response.writeHead(404).end();
      return;
    }
    const mime = {'js':'application/javascript','json':'application/json','css':'text/css','html':'text/html'};
    response.setHeader('content-type',mime[path.split('.').pop()] || 'application/octet-stream');
    response.setHeader('cache-control','no-store');
    if (path === 'app.js') {
      // Retain every production module. Replace only standalone UI startup.
      response.end(app.slice(0,boot) + '\nwindow.guard = verifyWalletBuild;');
    } else if (path === 'build-info.json') {
      response.end(JSON.stringify(metadata));
    } else if (path === 'sw.js' && stale) {
      response.end(fixture(path).toString().replaceAll(info.shell_hash,'aabbccddeeff'));
    } else response.end(fixture(path));
  });
  const browser = await chromium.launch();
  try {
    await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
    const page = await browser.newPage();
    page.setDefaultTimeout(8000);
    await page.goto('http://127.0.0.1:' + server.address().port + '/');
    const activate = () => page.evaluate(async hash => {
      const current = navigator.serviceWorker.controller;
      const changed = new Promise((resolve,reject) => {
        const timeout = setTimeout(() => reject(new Error('Controller did not activate')),6000);
        navigator.serviceWorker.addEventListener('controllerchange',() => {
          clearTimeout(timeout);
          resolve();
        }, {once:true});
      });
      const registration = await navigator.serviceWorker.register('sw.js?v=' + hash, {updateViaCache:'none'});
      if (current) await registration.update();
      await changed;
      // Chromium can signal controllerchange before activate.waitUntil has
      // finished purging old caches. Wait for the worker lifecycle event.
      const controller = navigator.serviceWorker.controller;
      if (controller.state !== 'activated') await new Promise((resolve,reject) => {
        const timer = setTimeout(() => reject(new Error('Controller activation timed out')),6000);
        controller.addEventListener('statechange',() => {
          if (controller.state === 'activated') {
            clearTimeout(timer);
            resolve();
          }
        });
      });
    }, info.shell_hash);
    const allowed = () => page.evaluate(async () => {
      try { (await window.guard())(); return true; } catch { return false; }
    });
    await activate();
    assert.equal(await allowed(),true,'Fresh controller refused');
    metadata = {...info,wallet_commit:'d'.repeat(40)};
    assert.equal(await allowed(),false,'Mismatched wallet pin allowed');
    metadata = info;
    await page.context().setOffline(true);
    assert.equal(await allowed(),false,'Cached build-info trusted while offline');
    await page.context().setOffline(false);
    assert.equal(await allowed(),true);
    stale = true;
    await activate();
    assert.equal(await allowed(),false,'Stale controller accepted under the current URL');
    stale = false;
    await activate();
    assert.equal(await allowed(),true,'Recovered controller refused');
    const cached = await page.evaluate(async () => {
      const all = await caches.keys();
      return Promise.all(all.map(async key => (await (await caches.open(key)).keys()).map(request => request.url)));
    });
    assert.equal(cached.length,1,JSON.stringify(await page.evaluate(() => caches.keys())));
    assert(!cached.flat().some(url => url.includes('build-info.json')));
    console.log('Chromium passed active controller, stale bytes under the current URL, update, wrong wallet pin, offline and cache checks.');
  } finally {
    await browser.close();
    server.close();
  }
}

try {
  const files = git('../../Covex-Wallet','ls-files','--','frontend/src','wallet').split('\n')
    .filter(path => !path.includes('/__tests__/') && !path.endsWith('.md'));
  const commits = [];
  for (const root of [site, wallet]) {
    const extra = root === site ? ['frontend/package.json', ...['check-wallet-parity','verify-wallet-builds','generate-release']
      .map(file => 'frontend/scripts/' + file + '.mjs')] : [];
    for (const file of [...files,...extra]) cpSync(resolve('..',file), join(root,file));
    writeFileSync(join(root,'.gitignore'),'frontend/node_modules\nwallet/web/dist/\n');
    symlinkSync(resolve('node_modules'), join(root,'frontend/node_modules'), 'dir');
    git(root,'init','--quiet','-b','main');
    git(root,'add','.');
    git(root,'-c','user.name=Wallet fixture','-c','user.email=fixture@example.invalid','commit','--quiet','-m','synthetic fixture');
    commits.push(git(root,'rev-parse','HEAD'));
  }
  const [commit,wallet_commit] = commits;
  const pins = {COVEX_COMMIT_SHA:commit,COVEX_WALLET_COMMIT_SHA:wallet_commit};
  const infoPath = join(site,'wallet/web/dist/build-info.json');
  const preview = run(site,{},true);
  assert.equal(preview.status,0,preview.stderr);
  const marker = sha(infoPath);
  for (const key of Object.keys(pins)) {
    for (const value of [undefined, 'dev', '0000000', 'F'.repeat(40), '1'.repeat(40)]) {
      const bad = run(site,{...pins,[key]:value});
      assert.notEqual(bad.status,0,'Accepted invalid '+key);
      assert(bad.stderr.includes(key),bad.stderr);
      assert.equal(sha(infoPath),marker,'Rejected identity overwrote the prior build');
    }
  }
  const info = JSON.parse(readFileSync(infoPath));
  assert.equal(info.release,false);
  for (const root of [site,wallet]) {
    const result = run(root,pins);
    assert.equal(result.status,0,result.stderr);
    const dist = join(root,'wallet/web/dist');
    const build = JSON.parse(readFileSync(join(dist,'build-info.json')));
    assert.equal(build.release,true);
    assert.equal(build.dirty,false);
    assert.equal(build.commit,commit);
    assert.equal(build.wallet_commit,wallet_commit);
    assert.equal(build.protocol_version,1);
    assert.equal(build.builtAt,new Date(Number(env.SOURCE_DATE_EPOCH)*1000).toISOString());
    assert.match(build.shell_hash,/^[0-9a-f]{12}$/);
    assert.match(build.shell_sha256,/^[0-9a-f]{64}$/);
    assert.equal(build.worker_sha256,sha(join(dist,'sw.js')));
    assert.equal(sha(join(dist,'build-info.json')),sha(infoPath));
    const app = readFileSync(join(dist,'app.js'),'utf8');
    assert(app.includes(commit) && app.includes(wallet_commit) && app.includes('sw.js?v='+build.shell_hash));
  }
  if (process.argv.includes('--browser')) await exerciseController(join(site,'wallet/web/dist'));
  const releaseHash = sha(infoPath);
  writeFileSync(join(wallet,'untracked'),'pending');
  const dirtyWallet = run(site,pins);
  assert.notEqual(dirtyWallet.status,0);
  assert.match(dirtyWallet.stderr,/COVEX_WALLET_COMMIT_SHA.*uncommitted/);
  assert.equal(sha(infoPath),releaseHash);
  rmSync(join(wallet,'untracked'));
  writeFileSync(join(site,'untracked'),'pending');
  const dirtySite = run(site,pins);
  assert.notEqual(dirtySite.status,0);
  assert.match(dirtySite.stderr,/COVEX_COMMIT_SHA.*uncommitted/);
  assert.equal(sha(infoPath),releaseHash);
  assert.equal(run(site,{},true).status,0);
  const marked = JSON.parse(readFileSync(infoPath));
  assert.equal(marked.release,false);
  assert.equal(marked.dirty,true);
  console.log('Wallet release checks passed. Both pins, ten invalid or missing values, two dirty roots, explicit preview, release from each checkout and worker bytes verified.');
} finally {
  rmSync(fixture,{recursive:true,force:true});
}
