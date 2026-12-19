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
        const hint = document.getElementById('silver-tab-hint');
        if (hint && hint.getBoundingClientRect().width > 1) bad.push('keyboard help visible');
        if (document.documentElement.scrollWidth > innerWidth + 1) bad.push('page overflow');
        for (const el of document.querySelectorAll('.build-head-tools :is(a,button), .silver-title button,.desk-edit-keys button,.desk-opcode-views button,.desk-opcode button,.desk-shortcuts button,.rule-library button')) {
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
      assert.equal(await page.locator('#build-desk .build-progress-track,[data-testid=build-step-fund]').count(), 0);
      assert.equal(await page.getByTestId('build-review-continue').count(), 0);
      assert.equal(await page.locator('[data-compiled="1"]').count(), 0);
      assert.equal(await page.locator('#add-a-rule').count(), 1);
      await checkLayout('initial');
      const checkStack=async()=>{
        const offset=await page.evaluate(()=>{
          const box=id=>document.querySelector('[data-testid="'+id+'"]').getBoundingClientRect();
          const c=box('compile-detail-fold'),t=box('test-bench-fold');
          return [t.top-c.bottom,t.left-c.left,t.right-c.right];
        });
        assert.ok(offset[0]>=8&&offset[0]<=16&&offset.slice(1).every(d=>Math.abs(d)<1),
          name+' '+width+' review and test spacing '+offset);
      };
      await checkStack();
      const drawer=page.locator('#add-a-rule');
      const wasOpen=await drawer.evaluate(node=>node.open);
      await drawer.evaluate(node=>{node.open=!node.open;});
      await checkStack();
      await drawer.evaluate((node,value)=>{node.open=value;},wasOpen);
      const top = await page.locator('.silver-title [role=tab]').evaluateAll(tabs => tabs.map(t => t.getBoundingClientRect().top));
      assert.ok(Math.abs(top[0]-top[1]) < 2, 'Editor tabs must stay aligned at '+width);
      await capture('empty-'+width);
      await page.getByRole('tab', {name:'Opcodes', exact:true}).click();
      await page.locator('.opcode-catalog').waitFor();
      const bounds = await page.evaluate(() => {
        const rect = selector => document.querySelector(selector).getBoundingClientRect();
        return {
          tab: rect('.silver-title [role=tab]').top,
          input: rect('[data-testid=build-editor-input]').top,
          editor: rect('.silver-shell').bottom,
          library: rect('.opcode-catalog').top,
          hint: document.body.innerText.includes('Tab indents'),
        };
      });
      assert.equal(bounds.hint, false, 'Shortcut instructions must stay out of the editor');
      if (width < 760) {
        assert.ok(bounds.library >= bounds.editor - 1, 'Keep the library below the mobile editor at '+width);
        assert.ok(Math.abs(bounds.tab - top[0]) < 3, 'Switching lanes moved the tab at '+width);
        assert.ok(bounds.input < page.viewportSize().height - 72, 'Opcode input out of view at '+width);
      }
      await capture('opcode-entry-'+width);
      await page.getByRole('tab', {name:'Source', exact:true}).click();
      assert.equal(await input.inputValue(), '');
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
      // Hold a valid reply until after a new revision succeeds. The test
      // transport deliberately still delivers the old reply after abort.
      await page.evaluate(() => {
        const original = window.fetch;
        window.fetch = (url, init) => {
          if (init?.method !== 'POST' || !String(url).endsWith('/compile')) return original(url, init);
          window.fetch = original;
          return new Promise(resolve => {
            window.releaseOldCompile = () => {
              resolve(new Response(JSON.stringify({
                success: true, language: 'silverscript', contract: 'Superseded', script_hex: '52',
              })));
              return init.signal?.aborted;
            };
          });
        };
      });
      const sourceHeight = () => page.locator('#build-editor .silver-scroll').evaluate(async el => {
        await Promise.allSettled(el.getAnimations().map(anim => anim.finished));
        return el.getBoundingClientRect().height;
      });
      const initialHeight = await sourceHeight();
      await owner.fill('33'.repeat(32));
      await compile.click();
      await page.waitForFunction(() => typeof window.releaseOldCompile === 'function');
      await owner.fill('11'.repeat(32));
      await compile.click();
      await page.locator('[data-testid=build-progress][data-active=fund]').waitFor();
      await page.waitForFunction(() => sessionStorage.getItem('covex:build:last-compile:v1'));
      const oldAborted = await page.evaluate(async () => {
        const aborted = window.releaseOldCompile();
        delete window.releaseOldCompile;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return aborted;
      });
      assert.ok(Math.abs(initialHeight - await sourceHeight()) <= 1, 'Opening the review enlarged the source editor');
      assert.equal(oldAborted, true, 'An edited constructor must abort the earlier compile');
      assert.equal(await page.evaluate(() =>
        JSON.parse(sessionStorage.getItem('covex:build:last-compile:v1'))?.result?.script_hex), '51');
      assert.equal(await page.getByTestId('compile-error').count(), 0);
      assert.equal(await page.locator('[data-testid=build-progress][data-active=fund]').count(), 1);
      const nav = view => page.getByRole('navigation',{name:'Project views'}).getByRole('button',{name:view,exact:true}).click();
      await nav('Logic');
      await page.getByRole('region',{name:'Script logic'}).waitFor();
      await nav('Design');
      await page.getByTestId('uis-name').waitFor();
      await nav('Test');
      await page.locator('[data-testid=test-bench-fold][open]').waitFor();
      await nav('Code');
      assert.equal(await owner.inputValue(),'11'.repeat(32));
      await owner.fill('22'.repeat(32));
      await page.locator('[data-testid=build-progress][data-active=compile]').waitFor();
      await page.waitForFunction(() => !sessionStorage.getItem('covex:build:last-compile:v1'));
      assert.equal(await page.getByTestId('build-review-continue').count(), 0);
      assert.equal(await page.locator('[data-verification],[data-compiled="1"]').count(), 0);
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
      assert.equal(await page.locator('[data-opcode-count-header]').first().textContent(), '1 byte, 1 opcode, 0 pushes');
      assert.match(await page.getByTestId('build-compile-review').innerText(), /1 byte,/);
      const spacing = await page.evaluate(() => {
        const rect = s => document.querySelector(s).getBoundingClientRect();
        const editor = rect('.silver-shell'), library = rect('.opcode-catalog');
        const result = rect('.silver-result'), stage = rect('.silver-stage');
        return [library.top - (innerWidth < 760 ? editor.bottom : rect('.editor-notes').bottom),
          result.top - stage.bottom, Math.abs(result.width - stage.width)];
      });
      assert.ok(spacing[0]>=0 && spacing[0]<=16 && spacing[1]>=0 && spacing[1]<=16 && spacing[2]<1,
        'Assembly pushed the opcode library away from its editor at '+width+' '+spacing);
      const opcodeSearch = page.locator('.opcode-catalog input');
      await opcodeSearch.fill('OP_DUP');
      const favorite = page.getByRole('button',{name:'Favorite OpDup', exact:true});
      if (await favorite.getAttribute('aria-pressed') === 'true') await favorite.click();
      await favorite.click();
      assert.equal(await input.inputValue(),'OP_1', 'A favorite is not an edit');
      await page.locator('.desk-opcode-views').getByText('Favorites').click();
      await opcodeSearch.fill('0x76');
      const dup = page.locator('.opcode-catalog [data-script-opcode="OpDup"]');
      await dup.waitFor();
      await checkLayout('opcode');
      await capture('opcodes-'+width);
      await dup.click();
      await page.locator('.desk-opcode-views').getByText('Recent').click();
      assert.equal(await dup.count(),1);
      assert.match(await input.inputValue(), /OpDup/);
      await input.press('Control+z');
      assert.equal(await input.inputValue(), 'OP_1', 'Appending an instruction must be undoable');
      for (const source of ['contract Vault() {}', '514c01']) {
        await input.fill(source);
        await dup.click();
        assert.equal(await input.inputValue(), source, 'Refuse edits to SilverScript and partial pushes');
        assert.equal(await page.locator('.silver-result').count(), 0);
        await page.locator('.silver-shell .rule-warning[role=alert]').waitFor();
      }
      await page.getByTestId('build-clear').click();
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
      if (width === 390) {
        await input.fill('owner');
        await input.selectText();
        await page.getByRole('button', { name: 'Insert parentheses' }).click();
        assert.equal(await input.inputValue(), '(owner)');
        await page.getByTestId('build-clear').click();
      }
      await checkLayout('cleared');
      assert.deepEqual(errors,[]);
    }
    assert.ok(posts >= 2);
    console.log(name, widths.length, 'widths and two rule editing, draft recovery and failure journeys passed');
  } finally { await browser.close(); }
}
