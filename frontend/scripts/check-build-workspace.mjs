// Run from frontend after npm run build. Only local dist files are served.
// The failed compilation is deliberate. No signer, API or RPC is contacted.
import assert from 'node:assert/strict';
import { existsSync, statSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { chromium, firefox, webkit } from 'playwright';

const dist = resolve('dist');
const origin = 'http://127.0.0.1:51363';
const widths = [320, 360, 375, 390, 393, 412, 430, 768, 1024, 1280, 1440, 1920];
const engines = { chromium, firefox, webkit };
const requested = process.argv.slice(2);
assert(existsSync(resolve(dist, 'index.html')), 'Run npm run build first.');
for (const name of requested.length ? requested : Object.keys(engines)) {
  const browser = await engines[name].launch({
    executablePath: name === 'webkit' ? process.env.WEBKIT_EXECUTABLE_PATH : undefined,
  });
  try {
    const page = await browser.newPage({ serviceWorkers: 'block', reducedMotion: 'reduce' });
    page.setDefaultTimeout(10000);
    const errors = [];
    let posts = 0;
    let testCompile = false;
    page.on('pageerror', e => errors.push(e.name));
    await page.routeWebSocket('**/*', ws => ws.close());
    await page.route('**/*', route => {
      const { pathname, origin: host } = new URL(route.request().url());
      if (route.request().method() !== 'GET') {
        if (pathname.endsWith('/compile') && route.request().method() === 'POST') {
          posts++;
          // Synthetic reply for UI invalidation only. Never used to sign or spend.
          if (testCompile) return route.fulfill({ json: {
            success:true, language:'silverscript', contract:'Owned', script_hex:'51',
          } });
        }
        else errors.push('unexpected write attempt');
        return route.fulfill({ status: 503, json: { error: 'Compiler offline for this test' } });
      }
      const file = resolve(dist, '.' + pathname);
      if (host === origin && file.startsWith(dist + sep) && existsSync(file) && statSync(file).isFile()) return route.fulfill({ path: file });
      if (host === origin && route.request().isNavigationRequest()) return route.fulfill({ path: resolve(dist, 'index.html') });
      return route.fulfill({ status: 503, json: { error: 'isolated' } });
    });
    const input = page.getByTestId('build-editor-input');
    const compile = page.getByTestId('build-compile');
    const capture = async (label) => {
      if (process.env.BUILD_CAPTURES) await page.screenshot({path:resolve(process.env.BUILD_CAPTURES, name+'-'+label+'.png')});
    };
    async function checkLayout(stage) {
      const failures = await page.evaluate(() => {
        const bad = [];
        if (document.documentElement.scrollWidth > innerWidth + 1) bad.push('page overflow');
        for (const el of document.querySelectorAll('.build-head-tools :is(a,button), .silver-title button,.build-progress-step,.desk-shortcuts button,.rule-library button')) {
          const r = el.getBoundingClientRect();
          if (!r.width || !r.height) continue;
          if (r.x < -1 || r.right > innerWidth+1 || el.scrollWidth > el.clientWidth+2 || el.scrollHeight > el.clientHeight+2) bad.push(el.textContent.slice(0,32));
        }
        return bad;
      });
      assert.deepEqual(failures, [], name + ' ' + stage + ' ' + page.viewportSize().width + ' ' + failures);
    }
    for (const width of widths) {
      await page.setViewportSize({width,height:width < 700 ? 844 : 950});
      await page.goto(origin+'/build');
      await input.waitFor();
      await page.evaluate(() => document.fonts.ready);
      assert.equal(await input.inputValue(), '');
      assert.equal(await compile.isDisabled(), true);
      assert.equal(await page.getByTestId('build-step-fund').isDisabled(), true);
      assert.equal(await page.locator('#add-a-rule').count(), 1);
      await checkLayout('initial');
      const top = await page.locator('.silver-title [role=tab]').evaluateAll(tabs => tabs.map(t => t.getBoundingClientRect().top));
      assert.ok(Math.abs(top[0]-top[1]) < 2, 'Editor tabs must stay aligned at '+width);
      await capture('empty-'+width);
    }
    for (const width of [390, 1440]) {
      await page.setViewportSize({width,height:width < 700 ? 844 : 950});
      await page.goto(origin+'/sandbox');
      await page.locator('[data-first-rule="owner"]').click();
      assert.match(await input.inputValue(), /pubkey owner/);
      assert.equal(await compile.isDisabled(), true);
      await checkLayout('owner');
      await capture('owner-'+width);
      testCompile = true;
      const owner = page.getByTestId('ctor-owner');
      await owner.fill('11'.repeat(32));
      await compile.click();
      await page.locator('[data-testid=build-progress][data-active=fund]').waitFor();
      await page.waitForFunction(() => sessionStorage.getItem('covex:build:last-compile:v1'));
      await owner.fill('22'.repeat(32));
      await page.locator('[data-testid=build-progress][data-active=compile]').waitFor();
      await page.waitForFunction(() => !sessionStorage.getItem('covex:build:last-compile:v1'));
      assert.equal(await page.getByTestId('build-step-fund').isDisabled(),true);
      testCompile = false;
      const custom = 'pragma silverscript ^0.1.0;\ncontract MyRule() {\n    entry spend(int limit) { require(limit > 5); }\n}';
      await input.fill(custom);
      assert.equal(await page.locator('[data-added-rule]').count(),0);
      const search = page.getByPlaceholder('Find a rule');
      if (!await search.isVisible()) await page.locator('#add-a-rule > summary').click();
      await search.fill('wait to age');
      await page.locator('[data-build-rule="age"]').click();
      const value = page.locator('[data-added-rule=age] input').first();
      await value.fill('123');
      assert.match(await input.inputValue(), /MyRule/);
      assert.match(await input.inputValue(), /123/);
      await value.fill('0');
      assert.equal(await compile.isDisabled(),true);
      await value.fill('987');
      assert.match(await input.inputValue(), /987/);
      await page.locator('[data-added-rule=age] button').filter({ hasText: 'Remove' }).click();
      assert.equal(await input.inputValue(), custom);
      await search.fill('SHA-256 image');
      await page.locator('[data-build-rule="sha256"]').click();
      assert.equal(await input.inputValue(), custom);
      const field = page.locator('.rule-required input');
      await field.fill('12'.repeat(32));
      await page.locator('.rule-required button').filter({ hasText: 'Add to the script' }).click();
      const edited = await input.inputValue();
      assert.ok(edited.includes('MyRule') && edited.includes('12'.repeat(32)));
      await page.getByRole('tab',{name:'Opcodes',exact:true}).click();
      assert.equal(await input.inputValue(),'');
      await input.fill('OP_1');
      await compile.click();
      await page.locator('[data-script-opcode]').first().waitFor({state:'attached'});
      await page.getByRole('tab',{name:'Source',exact:true}).click();
      assert.equal(await input.inputValue(),edited);
      await page.locator('[data-compiler=argent]').click();
      await page.getByTestId('argent-editor').fill('app Draft {}');
      await page.locator('[data-compiler=silverscript]').click();
      assert.equal(await input.inputValue(),edited);
      await compile.click();
      await page.getByTestId('compile-error').waitFor();
      assert.equal(await input.inputValue(),edited);
      await page.getByTestId('build-clear').click();
      await page.getByTestId('build-undo-clear').click();
      assert.equal(await input.inputValue(), edited);
      await page.reload();
      await input.waitFor();
      assert.equal(await input.inputValue(),edited);
      await page.getByTestId('build-clear').click();
      await checkLayout('cleared');
      assert.deepEqual(errors,[]);
    }
    assert.ok(posts >= 2);
    console.log(name, widths.length, 'widths and two rule editing, draft recovery and failure journeys passed');
  } finally { await browser.close(); }
}
