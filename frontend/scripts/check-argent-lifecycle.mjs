// Run from frontend with node scripts/check-argent-lifecycle.mjs chromium firefox webkit.
// Render only the real Argent panel. All compiler responses are in-memory,
// including intentionally delayed completions after AbortController.abort().
import assert from 'node:assert/strict';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import { chromium, firefox, webkit } from 'playwright';

const harness = `
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import ArgentPanel from '/src/components/ArgentPanel.jsx';
window.calls = [];
window.loads = [];
window.fetch = (url, opts) => new Promise(resolve => {
  if (!url.endsWith('/compile')) throw new Error('Unexpected request');
  window.calls.push({ signal: opts.signal, body: JSON.parse(opts.body), resolve });
});
window.answer = (index, actor = 'Counter') => {
  const data = actor ? { success:true, compiled:false, argent:{
    app:'TestApp', selected_actor:actor, actors:[
      { name:actor, silverscript_source:'contract ' + actor + '() {}', constructor_params:[] },
      { name:'Linked', silverscript_source:'contract Linked() {}', constructor_params:[{name:'gen__other'}] },
    ],
  }} : { success:false, error:'Correct the source.', compiler_message:'Line 2' };
  window.calls[index].resolve({ ok:true, status:200, json:async () => data });
};
function Harness() {
  const [source, edit] = useState('app Test {}');
  const [active, switchTo] = useState(true);
  const [present, mount] = useState(true);
  const [lowered, show] = useState('');
  window.switchTo = switchTo;
  window.replaceSource = edit;
  window.unmount = () => mount(false);
  return <>
    {present && <ArgentPanel active={active} source={source} onSource={edit}
      onReset={() => show('')}
      onLoaded={(ex, actor, options) => {
        show(ex.source);
        window.loads.push([actor.name, options.autoCompile]);
      }} />}
    <output>{lowered}</output>
  </>;
}
createRoot(document.getElementById('root')).render(<React.StrictMode><Harness /></React.StrictMode>);
`;
const bundle = await build({
  configFile:false, publicDir:false, logLevel:'error',
  resolve: { alias: { '@': process.cwd() + '/src' } },
  plugins:[react(), {
    name:'argent-fixture',
    resolveId: id => id === 'argent-fixture' ? '/argent-fixture.jsx' : null,
    load: id => id === '/argent-fixture.jsx' ? harness : null,
  }],
  build: { write:false, rollupOptions:{ input:'argent-fixture' } },
});
const assets = new Map(bundle.output.map(f => ['/' + f.fileName, f]));
const entry = bundle.output.find(f => f.isEntry);
const styles = bundle.output.filter(f=>f.fileName.endsWith('.css')).map(f=>'<link rel="stylesheet" href="/'+f.fileName+'">').join('');
const html = '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">'+styles+'<div id="root"></div><script type="module" src="/'+entry.fileName+'"></script>';

for (const name of (process.argv.length > 2 ? process.argv.slice(2) : ['chromium'])) {
  const browser = await ({ chromium, firefox, webkit })[name].launch({ executablePath:name === 'webkit' ? process.env.WEBKIT_EXECUTABLE_PATH : undefined });
  try {
    const page = await browser.newPage({ viewport:{ width:320, height:640 } });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin === 'https://argent.test') {
        if (url.pathname === '/') return route.fulfill({ contentType:'text/html', body:html });
        const asset = assets.get(url.pathname);
        if (asset) return route.fulfill({ contentType:asset.type === 'chunk' ? 'text/javascript':'text/css', body:asset.code || asset.source });
      }
      errors.push('Unexpected network request');
      return route.abort();
    });
    await page.clock.install();
    await page.goto('https://argent.test');
    const get = id => page.getByTestId('argent-' + id);
    const compile = () => get('compile').click();
    const editor = get('editor');
    const stale = async index => {
      assert.equal(await page.evaluate(i => window.calls[i].signal.aborted, index), true);
      await page.evaluate(i => window.answer(i, 'Stale'), index);
    };

    await compile();
    await editor.press('Control+Enter');
    assert.equal(await page.evaluate(() => window.calls.length), 1);
    await editor.fill('updated');
    await stale(0);
    await compile();
    await get('cancel').click();
    await stale(1);
    assert.equal(await editor.inputValue(), 'updated');
    assert.equal(await get('compile').textContent(), 'Retry');
    await compile();
    await page.clock.fastForward(31000);
    await get('error').waitFor();
    assert.match(await get('error').textContent(), /30 seconds/);
    await compile();
    await stale(2);
    await page.evaluate(() => window.answer(3));
    await get('actor-Linked').click();
    await get('needs-actor').waitFor();
    assert.deepEqual(await page.evaluate(() => window.loads), [['Counter',true],['Linked',false]]);
    await editor.press('Tab');
    assert.equal(await get('result').count(), 0);
    assert.equal(await page.locator('output').textContent(), '');
    await compile();
    await page.evaluate(() => window.switchTo(false));
    await editor.waitFor({ state:'detached' });
    await stale(4);
    await page.evaluate(() => window.switchTo(true));
    await compile();
    await page.evaluate(() => window.answer(5, null));
    await get('error-diagnostic').waitFor();
    await editor.fill('ready');
    assert.equal(await get('error').count(), 0);
    await compile();
    await page.evaluate(() => window.answer(6));
    await get('result').waitFor();
    await page.evaluate(() => window.replaceSource('different'));
    await get('result').waitFor({ state:'detached' });
    assert.equal(await page.locator('output').textContent(), '');
    await compile();
    await get('clear').click();
    await get('undo-clear').click();
    await stale(7);
    assert.equal(await editor.inputValue(), 'different');
    // Returning after a suspended deadline must reject even if the timer
    // itself has not fired. setSystemTime moves Date.now without firing timers.
    await compile();
    await page.clock.setSystemTime(new Date((await page.evaluate(() => Date.now())) + 35000));
    await page.evaluate(() => window.dispatchEvent(new Event('pageshow')));
    await get('error').waitFor();
    await stale(8);
    await compile();
    await page.evaluate(() => window.calls[9].resolve({
      ok:true, status:200, json:async () => ({ success:true, argent:{ actors:[{ name:'Empty' }] } }),
    }));
    await get('error').waitFor();
    assert.match(await get('error').textContent(), /incomplete/);
    await compile();
    await page.evaluate(() => window.unmount());
    await editor.waitFor({ state:'detached' });
    await stale(10);
    assert.deepEqual(await page.evaluate(() => window.loads), [['Counter',true],['Linked',false],['Counter',true]]);
    assert.deepEqual(errors, []);
    console.log(name, 'Argent lifecycle passed');
  } finally { await browser.close(); }
}
