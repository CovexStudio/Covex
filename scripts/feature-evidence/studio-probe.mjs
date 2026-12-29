// Isolated Studio creation and import observations. Use a disposable browser
// profile per case. Read the object stores from a second, script-free page.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { networkInterfaces } from 'node:os';
import { resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const site = 'https://covex.invalid';
const name = 'Pine studio';
const archive = readFileSync(new URL('../../docs/showcase/nightwalk.studio.json', import.meta.url));

// The caller supplies a blank same-origin page in the disposable profile.
// This observer never launches a browser, navigates or calls product code.
export async function readStudioState(page, path, alert = null) {
  const storage = await page.evaluate(async path => {
    const db = await new Promise((ok, fail) => {
      const open = indexedDB.open('covex.studio.local');
      open.onupgradeneeded = () => open.transaction.abort();
      open.onsuccess = () => ok(open.result);
      open.onerror = () => fail(open.error);
    });
    try {
      const tx = db.transaction(['index','current','previous'], 'readonly');
      const [index, current, previous] = await Promise.all(['index','current','previous'].map(store =>
        new Promise((ok, fail) => {
          const read = tx.objectStore(store).getAll();
          read.onerror = () => fail(read.error);
          read.onsuccess = () => ok(read.result);
        })
      ));
      const row = current[0];
      const files = {};
      for (const [file, value] of Object.entries(row?.design.files ?? {})) {
        if (typeof value.text !== 'string') throw Error('Expected a UTF-8 project file');
        const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value.text));
        files[file] = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
      }
      return {
        saved: current.length, listed: index.length, backups: previous.length,
        paired: !!row && /^local-[a-f0-9]{32}$/.test(row.id) && row.id === index[0]?.id &&
          path === '/studio/w/'+row.id &&
          row.name === index[0].name && row.design.name === row.name && row.revision === index[0].revision,
        name: row?.name ?? null, revision: row?.revision ?? null,
        files, program: row?.design.program ?? null,
      };
    } finally { db.close(); }
  }, path);
  return {...storage, alert};
}

async function probe(browser, root, action) {
  const context = await browser.newContext({serviceWorkers:'block', reducedMotion:'reduce'});
  const errors = [];
  try {
    await context.routeWebSocket('**/*', socket => socket.close());
    await context.route('**/*', route => {
      const req = route.request();
      const {origin, pathname} = new URL(req.url());
      if (req.method() !== 'GET') {
        errors.push('Unexpected request method ' + req.method());
        return route.abort();
      }
      if (origin !== site || pathname.startsWith('/api/')) return route.fulfill({status:503, json:{}});
      if (pathname === '/observer' || pathname.startsWith('/dag/')) {
        return route.fulfill({contentType:'text/html', body:'<!doctype html><title>Offline</title>'});
      }
      const shell = pathname === '/studio' && existsSync(resolve(root,'studio/index.html'))
        ? 'studio/index.html' : 'index.html';
      const path = resolve(root, req.isNavigationRequest() ? shell : '.' + pathname);
      if (!existsSync(path) || !realpathSync(path).startsWith(root+sep) || !statSync(path).isFile()) {
        return route.fulfill({status:404});
      }
      return route.fulfill({path});
    });
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(e.message));
    const importing = action === 'import' || action === 'corrupt';
    await page.goto(site+'/studio?'+(importing ? 'import' : 'new')+'=1');
    const dialog = page.getByRole('dialog',{name:importing ? 'Import project' : 'New project'});
    if (importing) {
      // Corrupt a copy only, leaving both its original checksum and the published file alone.
      const copy = JSON.parse(archive);
      copy.files[0].data += 'changed';
      await dialog.getByLabel('Studio project (.json)').setInputFiles({
        name:'nightwalk.studio.json', mimeType:'application/json',
        buffer: action === 'import' ? archive : Buffer.from(JSON.stringify(copy)),
      });
    } else await dialog.getByLabel('Project name').fill(name);
    if (action === 'toast') {
      // Only this disposable document gets the replacement submit handler.
      await dialog.locator('form').evaluate(form => {
        form.addEventListener('submit', event => {
          event.preventDefault();
          event.stopImmediatePropagation();
          const toast = document.createElement('output');
          toast.textContent = 'Project created';
          form.append(toast);
        }, {capture:true, once:true});
      });
    }
    const button = action === 'cancel' ? 'Cancel' : importing ? 'Import copy' : 'Create project';
    await dialog.getByRole('button',{name:button, exact:true}).click();
    if (action === 'toast') await dialog.getByText('Project created',{exact:true}).waitFor();
    if (action === 'create' || action === 'import') {
      await page.getByTestId('ide-canvas').waitFor();
      await page.reload();
      await page.getByTestId('ide-canvas').waitFor();
    }
    if (action === 'cancel') {
      await dialog.waitFor({state:'detached'});
      await page.waitForURL(site+'/studio?pick=1');
    }
    let alert = null;
    if (action === 'corrupt') {
      const problem = dialog.getByRole('alert');
      await problem.waitFor();
      alert = await problem.innerText();
      assert(await dialog.getByRole('button',{name:button,exact:true}).isEnabled());
    }
    const path = new URL(page.url()).pathname;
    await page.close();
    const observer = await context.newPage();
    await observer.goto(site+'/observer');
    const result = await readStudioState(observer, path, alert);
    assert.deepEqual(errors, []);
    return result;
  } finally { await context.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  assert.deepEqual(Object.keys(networkInterfaces()), ['lo'], 'Run inside a loopback-only network namespace');
  const root = realpathSync(process.argv[2]);
  const { chromium } = createRequire(new URL('../../frontend/package.json', import.meta.url))('playwright');
  const browser = await chromium.launch();
  try {
    const report = {};
    for (const action of ['create','cancel','import','corrupt','toast']) {
      report[action] = await probe(browser, root, action);
    }
    console.log(JSON.stringify(report));
  } finally { await browser.close(); }
}
