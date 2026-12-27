// Run from frontend after npm run build. Only local dist files are served.
// The failed compilation is deliberate. No signer, API or RPC is contacted.
import assert from 'node:assert/strict';
import { existsSync, statSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { chromium, firefox, webkit } from 'playwright';

const dist = resolve(process.env.FRONTEND_DIST || 'dist');
const origin = 'http://127.0.0.1:51363';
const widths = [320, 360, 375, 390, 393, 402, 412, 430, 440, 768, 820, 1024, 1280, 1366, 1440, 1536, 1920, 2560];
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
    await page.addInitScript(() => {
      const firstEditorFrame = () => {
        const editor = document.querySelector('.ide-root');
        if (editor && editor.getClientRects().length && getComputedStyle(editor).visibility === 'visible') {
          window.initialEditorTop = editor.offsetTop;
          window.initialEditorClass = document.documentElement.className;
          window.initialBodyClass = document.body.className;
        }
        else requestAnimationFrame(firstEditorFrame);
      };
      if (location.pathname === '/build') requestAnimationFrame(firstEditorFrame);
    });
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
          if (testCompile === 'preview') return route.fulfill({ json: {
            success:true, language:'covex-dsl', contract_name:'MyCovenant', script_hex:'51', p2sh_script_hex:null,
          } });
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
    async function hit(target) {
      await target.scrollIntoViewIfNeeded();
      const obstruction=await target.evaluate(async el=>{
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        const r=el.getBoundingClientRect();
        const above=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
        return el.contains(above) ? '' : above ? above.tagName+' '+above.className : 'offscreen';
      });
      assert.equal(obstruction,'',name+' '+target+' at '+page.viewportSize().width+' is obscured by '+obstruction);
    }
    async function checkLayout(stage) {
      const failures = await page.evaluate(() => {
        const bad = [];
        const hint = document.getElementById('silver-tab-hint');
        if (hint && hint.getBoundingClientRect().width > 1) bad.push('keyboard help visible');
        if (document.documentElement.scrollWidth > innerWidth + 1) bad.push('page overflow');
        for (const el of document.querySelectorAll('.build-head-tools :is(a,button), .silver-title button,.source-edit-tools button,.desk-opcode-views button,.desk-opcode button,.desk-shortcuts button,.rule-library button')) {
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
      await page.waitForFunction(() => Number.isFinite(window.initialEditorTop));
      const frame = await page.evaluate(() => ({
        first:window.initialEditorTop, settled:document.querySelector('.ide-root').offsetTop,
        firstRoot:window.initialEditorClass, firstBody:window.initialBodyClass,
        root:document.documentElement.className, body:document.body.className,
      }));
      assert(frame.first > 0 && frame.first === frame.settled,
        name + ' reserves navigation space on the first visible frame at ' + width + ' ' + JSON.stringify(frame));
      assert.equal(await input.inputValue(), '');
      assert.equal(await compile.isDisabled(), true);
      assert.equal(await page.locator('#build-desk .build-progress-track,[data-testid=build-step-fund]').count(), 0);
      assert.equal(await page.getByTestId('build-review-continue').count(), 0);
      assert.equal(await page.locator('[data-compiled="1"]').count(), 0);
      assert.equal(await page.locator('#add-a-rule,[data-first-rule],[data-testid=uis-name]').count(),0);
      assert.equal(await page.locator('.ide-build h1').count(),1);
      assert.equal(await page.locator('.ide-build h1').textContent(),'Build a covenant');
      const icon = page.locator('.bd-heading svg');
      assert.deepEqual(await icon.evaluate(el=>[el.getAttribute('width'),el.getAttribute('height')]),['28','28']);
      // The production stylesheet scales px to rem on TV-sized displays.
      // Measure the rendered box so an additional SVG zoom cannot slip through.
      const [w,h,root] = await icon.evaluate(el=>{
        const box = el.getBoundingClientRect();
        return [box.width,box.height,parseFloat(getComputedStyle(document.documentElement).fontSize)];
      });
      const size = (width <= 600 ? 28 : 34) * root / 16;
      assert(Math.abs(w-size)<0.1 && Math.abs(h-size)<0.1, 'Heading icon must scale once at '+width+'px');
      assert.equal(await page.locator('.ide-top .workspace-switch').count(),0);
      assert.equal(await page.getByTestId('build-live-bytes').innerText(),'0 bytes');
      assert(await page.locator('nav.site-header').isVisible());
      // C1. The local designer is reachable before a wallet is connected.
      const studioEntry = page.locator('nav.site-header a[href="/studio"]');
      assert.equal(await studioEntry.count(),1);
      assert.equal(await studioEntry.innerText(),'Studio');
      assert.match(await studioEntry.getAttribute('title'),/local project/);
      assert.equal(await page.locator('nav.site-header a[href^="/studio/w/"]').count(),0);
      await checkLayout('initial');
      const margin=page.locator('.terminal-source:visible .cx-source-lines');
      assert.equal(await margin.evaluate(el=>getComputedStyle(el).borderRightWidth),'0px');
      const top = await page.locator('.bd-bar [role=group] button').evaluateAll(tabs => tabs.map(t => t.getBoundingClientRect().top));
      assert.equal(new Set(top).size,1,'Language controls must align');
      await capture('empty-'+width);
      const mobile = width < 900;
      if (mobile) {
        const bounds=await page.evaluate(()=>{
          const row=document.querySelector('.bd-tools > summary').getBoundingClientRect();
          const cursor=document.querySelector('.bd-position').getBoundingClientRect();
          const bar=document.querySelector('.bd-footer').getBoundingClientRect();
          return {gap:row.top-bar.bottom, height:row.height,
            offset:cursor.top+cursor.height/2-row.top-row.height/2,
            targets:[...document.querySelectorAll('.bd-footer button')].map(el=>el.offsetHeight)};
        });
        assert(bounds.gap>=12 && bounds.gap<=16, 'Developer tools gap at '+width+' '+JSON.stringify(bounds));
        assert(Math.abs(bounds.offset)<1 && bounds.height>=44 && bounds.targets.every(h=>h>=44),
          'Touch controls and cursor alignment at '+width+' '+JSON.stringify(bounds));
        await page.getByRole('button',{name:'Opcodes',exact:true}).click();
      }
      const catalog = page.locator('.opcode-catalog');
      await catalog.waitFor();
      assert.equal(await catalog.locator('[data-opcode-entry]').count(),256);
      assert.equal(await catalog.getByRole('button',{name:'Add Oracle',exact:true}).count(),1);
      await hit(catalog.getByRole('button',{name:'Add Oracle',exact:true}));
      if (mobile) {
        assert(await page.getByRole('dialog',{name:'Kaspa opcodes'}).isVisible());
        await page.keyboard.press('Escape');
        await catalog.waitFor({state:'hidden'});
      } else {
        const grip=page.getByRole('separator',{name:'Resize opcode reference'});
        const before=Number(await grip.getAttribute('aria-valuenow'));
        await grip.press('ArrowLeft');
        assert.equal(Number(await grip.getAttribute('aria-valuenow')),before+16);
      }
      assert.equal(await input.inputValue(), '');
    }
    const button=name=>page.getByRole('button',{name,exact:true});
    // Synthetic source only. The oracle helper must leave opcode counts alone,
    // modify only the requested metadata and create a single native undo step.
    for (const [width,height] of [[320,568],[568,320],[844,390],[1440,950]]) {
      await page.setViewportSize({width,height});
      await page.goto(origin+'/build');
      const draft='Covenant MyCovenant {\n \n  fee: 0\n  Outcome::Released => { VerifyPayout(treasury, recipient, locked) }\n}';
      await input.fill(draft);
      await input.evaluate(el=>el.setSelectionRange(el.value.indexOf('recipient'),el.value.indexOf('recipient')+9));
      if(width<900) await button('Opcodes').click();
      await button('Add Oracle').click();
      const oracle=page.locator('.opcode-oracle');
      await oracle.locator(':scope > summary').click();
      const keys=oracle.locator('textarea');
      const apply=button('Apply to source');
      await keys.fill('invalid');
      assert(await apply.isDisabled());
      const providers=['11'.repeat(32),'22'.repeat(32)];
      await keys.fill(providers.join(', '));
      await oracle.locator('input').fill('2');
      assert.equal(await input.inputValue(), draft);
      await hit(apply);
      if (width<900) {
        const drawer = page.getByRole('dialog',{name:'Kaspa opcodes'});
        assert(await drawer.evaluate(el=>el.scrollHeight<=el.clientHeight+1),'Only the opcode list should scroll');
        await hit(drawer.getByRole('button',{name:'Close configuration',exact:true}));
      }
      await capture('oracle-'+width);
      await apply.click();
      const expected=draft.replace('{\n','{\n  ;; ── Resolution: Oracle (metadata only)\n  ;; Key: '+providers.join(',')+'\n  ;; Threshold: 2\n');
      assert.equal(await input.inputValue(),expected);
      await page.waitForFunction(()=> {
        const el=document.querySelector('[data-testid=build-editor-input]');
        return el===document.activeElement && el.value.slice(el.selectionStart,el.selectionEnd)==='recipient';
      });
      await input.press('Control+z');
      assert.equal(await input.inputValue(),draft);
      await hit(compile);
      testCompile='preview';
      await compile.click();
      await button('Output').click();
      await page.getByText('Covex DSL preview only. These bytes', {exact:false}).waitFor();
      assert(await button('Review & Fund').isDisabled());
      assert.equal(await page.locator('#build-lock-result [aria-label="Preview bytecode"]').innerText(),'51');
      assert.equal(await page.getByTestId('covenant-site-rail').count(),0);
      assert.equal(await page.getByTestId('build-custom-fund').count(),0);
      assert.equal(await page.evaluate(()=>sessionStorage.getItem('covex.build.compile.v1')),null);
      testCompile=false;
      await page.locator('.bd-footer').getByRole('button',{name:'Code',exact:true}).click();
      await hit(button('Full screen'));
      await button('Full screen').click();
      await hit(compile);
      await hit(button('Exit full screen'));
      await input.focus();
      await input.press('Control+End');
      // A focused editor can restore its selection after a mobile keyboard
      // changes viewport height. Check both sticky line number and source.
      if(width===320) {
        const longDraft=Array.from({length:140},(_,i)=>'// '+(i+1)+' '.repeat(96)+'end').join('\n');
        await input.fill(longDraft);
        await page.setViewportSize({width,height:340});
        await input.evaluate(el=>el.setSelectionRange(el.value.length,el.value.length));
        await page.waitForFunction(()=>document.querySelector('.terminal-source:has([data-testid=build-editor-input]) .terminal-numbers').dataset.line==='140');
        assert(await input.evaluate(field=>{
          const scroller=field.closest('.silver-scroll');
          scroller.scrollLeft=34;
          scroller.scrollTop=scroller.scrollHeight;
          const root=field.closest('.terminal-source');
          const y=element=>element.getBoundingClientRect().top+parseFloat(getComputedStyle(element,'::before').top);
          return scroller.scrollTop>0 && scroller.scrollLeft>0 &&
            Math.abs(y(root.querySelector('.terminal-numbers'))-y(root.querySelector('.terminal-page pre')))<1;
        }), 'Line marker and gutter should remain aligned while scrolled');
        await hit(compile);
        await page.setViewportSize({width,height});
        await input.fill(draft);
      }
      await checkLayout('focus-short');
      await capture('short-'+width);
      await page.keyboard.press('Escape');
      await button('Full screen').waitFor();
      await page.locator('.bd-tools > summary').click();
      const utility=page.getByRole('link',{name:'DAA converter'});
      await hit(utility);
      assert.equal(await utility.getAttribute('href'),'/tools/daa/');
      assert.equal(await page.locator('#daa-current').count(),0);
      const reference=button('Language reference');
      assert.equal(await reference.getAttribute('aria-expanded'), 'false');
      await reference.click();
      // A click can resolve before React commits the disclosure in Firefox.
      // Observe the actual expanded state and keep the exact example count.
      await page.locator('.sil-reference button[aria-expanded=true]').waitFor();
      const lessons=page.locator('.sil-example');
      await lessons.first().waitFor({state:'visible'});
      assert.equal(await lessons.count(),7);
      const previousSource=await input.inputValue();
      await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{
        configurable:true, value:{writeText:async text=>{window.lessonCopy=text;}},
      }));
      for(const title of ['A named constant','Wait before spending','Not before a date']){
        const lesson=lessons.filter({has:page.getByRole('heading',{name:title,exact:true})});
        const copy=button('Copy: '+title);
        const code=lesson.locator('pre');
        await hit(copy);
        assert(await lesson.evaluate(el=>{
          const b=el.querySelector('button').getBoundingClientRect();
          const p=el.querySelector('p').getBoundingClientRect();
          const pre=el.querySelector('pre');
          return b.width>=44 && b.height>=44 && b.bottom<=p.top+1 &&
            pre.tabIndex===0 && getComputedStyle(pre).overflowX==='auto' &&
            el.scrollWidth<=el.clientWidth+1 && document.documentElement.scrollWidth<=innerWidth+1;
        }), 'Source, description and copy control must fit at '+width);
        await copy.click();
        assert.equal(await page.evaluate(()=>window.lessonCopy),await code.textContent());
      }
      assert.equal(await input.inputValue(),previousSource);
      await page.evaluate(()=>{delete navigator.clipboard; delete window.lessonCopy;});
      await reference.click();
      await page.locator('.bd-tools > summary').click();
      if(width<900) await button('Opcodes').click();
      const search=page.locator('.opcode-search input');
      await search.fill('0xb1');
      await button('Inspect OpCheckSequenceVerify (0xb1)').click();
      const author=page.locator('.op-author');
      await author.getByLabel('Age from funding').selectOption('duration');
      await author.getByLabel('Duration',{exact:true}).fill('2');
      await author.getByLabel('Unit').selectOption('seconds');
      await hit(author.getByLabel('Duration',{exact:true}));
      await hit(author.getByLabel('Unit'));
      const duration=await author.locator('.oa-duration').boundingBox();
      assert(duration.x>=0 && duration.x+duration.width<=width);
      assert(await author.locator('.oa-duration').evaluate(el=>el.scrollWidth===el.clientWidth));
      await checkLayout('converter');
      await capture('daa-'+width);
      await author.getByRole('button',{name:'Cancel'}).click();
      if(width<900) await button('Close').click();
      assert.equal(await input.inputValue(),draft);
      await page.getByTestId('build-clear').click();
    }
    for (const width of [390, 1440]) {
      await page.setViewportSize({width,height:width < 700 ? 844 : 950});
      await page.goto(origin+'/sandbox?step=fund#fixture');
      await input.waitFor();
      assert.equal(page.url(),origin+'/build?step=fund#fixture');
      await page.reload();
      await input.waitFor();
      assert.equal(page.url(),origin+'/build?step=fund#fixture');
      // C1. The local designer is reachable before a wallet is connected.
      const studioEntry = page.locator('.site-header a[href="/studio"]');
      assert.equal(await studioEntry.count(),1);
      assert.equal(await studioEntry.innerText(),'Studio');
      assert.match(await studioEntry.getAttribute('title'),/local project/);
      assert.equal(await page.locator('nav.site-header a[href^="/studio/w/"]').count(),0);
      assert.equal(await page.locator('.ide-build h1').textContent(),'Build a covenant');
      assert.equal(await page.locator('.ide-build h1').evaluate(el=>getComputedStyle(el).fontStyle),'normal');
      await page.locator('.site-header').getByRole('link',{name:'Covex home'}).click();
      await page.waitForURL(origin+'/');
      await page.goBack();
      await input.waitFor();
      assert.equal(page.url(),origin+'/build?step=fund#fixture');
      await input.fill('pragma silverscript ^0.1.0;\ncontract Owned(pubkey owner) { entry take(sig s) { require(checkSig(s, owner)); } }');
      assert.match(await input.inputValue(), /pubkey owner/);
      assert.equal(await compile.isDisabled(), true);
      await checkLayout('owner');
      await input.press('Home');
      await page.waitForFunction(()=>document.querySelector('.bd-position')?.textContent==='Ln 2, Col 1');
      await page.waitForFunction(()=>document.querySelector('.bd-footer').getBoundingClientRect().bottom<=innerHeight+1);
      // A sticky workspace bar used to cover constructor guidance even when all
      // controls and the page itself passed horizontal overflow checks.
      const beforeFocus = await page.locator('.ide-root').evaluate(el=>el.offsetTop);
      for (const expanded of [false, true]) {
        if (expanded) await button('Full screen').click();
        const actions = page.locator('.bd-footer');
        await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
        assert.equal(await actions.count(), 1);
        assert(await actions.evaluate(nav => {
          const box = nav.getBoundingClientRect();
          const source = document.querySelector('.silver-shell').getBoundingClientRect();
          const notes = document.querySelector('.editor-notes').getBoundingClientRect();
          return source.bottom <= box.top && box.bottom <= notes.top && box.bottom <= innerHeight+1;
        }), 'Workspace controls must fit between the source and constructor guidance at '+width);
        await capture((expanded?'focus-owner-':'owner-')+width);
        await hit(page.getByTestId('ctor-owner'));
        if (expanded) {
          await page.evaluate(()=>{
            window.restoredTop = null;
            window.addEventListener('keydown', () => requestAnimationFrame(()=>{
              const root = document.querySelector('.ide-root');
              if (root.querySelector('[data-expanded=false]#build-desk')) window.restoredTop = root.offsetTop;
            }), {once:true});
          });
          await page.keyboard.press('Escape');
          await page.waitForFunction(()=>window.restoredTop !== null);
          assert.equal(await page.evaluate(()=>window.restoredTop), beforeFocus, 'First frame must restore header space');
        }
      }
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
      await page.locator('.bd-footer button:enabled').filter({hasText:'Review & Fund'}).waitFor();
      await page.waitForFunction(() => sessionStorage.getItem('covex.build.compile.v1'));
      const oldAborted = await page.evaluate(async () => {
        const aborted = window.releaseOldCompile();
        delete window.releaseOldCompile;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return aborted;
      });
      assert.ok(Math.abs(initialHeight - await sourceHeight()) <= 1, 'Opening the review enlarged the source editor');
      assert.equal(oldAborted, true, 'An edited constructor must abort the earlier compile');
      assert.equal(await page.evaluate(() =>
        JSON.parse(sessionStorage.getItem('covex.build.compile.v1'))?.redeemHex), '51');
      assert.equal(await page.getByTestId('compile-error').count(), 0);
      assert.equal(await page.locator('.bd-footer button:enabled').filter({hasText:'Review & Fund'}).count(), 1);
      const nav = view => page.getByRole('navigation',{name:'Build workspace'}).getByRole('button',{name:view,exact:true}).click();
      await capture('compiled-'+width);
      await nav('Logic');
      await page.getByRole('region',{name:'Script logic'}).waitFor();
      assert.equal(await button('Design').count(),0);
      await capture('logic-'+width);
      await nav('Simulate');
      await page.locator('[data-testid=test-bench-fold][open]').waitFor();
      await capture('simulation-'+width);
      await nav('Code');
      assert.equal(await owner.inputValue(),'11'.repeat(32));
      await owner.fill('22'.repeat(32));
      await page.locator('.bd-footer button:disabled').filter({hasText:'Review & Fund'}).waitFor();
      await page.waitForFunction(() => !sessionStorage.getItem('covex:build:last-compile:v1'));
      assert.equal(await page.getByTestId('build-review-continue').count(), 0);
      assert.equal(await page.locator('[data-verification],[data-compiled="1"]').count(), 0);
      testCompile = false;
      const custom = 'pragma silverscript ^0.1.0;\ncontract MyRule() {\n    entry spend(int limit) { require(limit > 5); }\n}';
      await page.goto(origin+'/build?rule=age');
      await input.fill(custom);
      assert.equal(await input.inputValue(), custom, 'The first edit must take precedence over the deep-link seed');
      await page.locator('.bd-tools > summary').click();
      assert.equal(await page.locator('[data-added-rule]').count(),0);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal(await input.inputValue(), custom, 'A late seed must not replace the hand-written contract');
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
      await button('Raw script').click();
      assert.equal(await input.inputValue(),'');
      await input.fill('OP_1');
      await compile.click();
      await nav('Output');
      assert.match(await page.getByTestId('build-compile-review').innerText(), /1 byte,/);
      await nav('Code');
      const openLibrary = async () => {
        if(width<900 && !await page.locator('.bd-drawer').isVisible())await button('Opcodes').click();
      };
      await openLibrary();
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
      await openLibrary();
      await page.locator('.desk-opcode-views').getByText('Recent').click();
      assert.equal(await dup.count(),1);
      assert.match(await input.inputValue(), /OpDup/);
      if(width<900) await page.keyboard.press('Escape');
      await input.press('Control+z');
      assert.equal(await input.inputValue(), 'OP_1', 'Appending an instruction must be undoable');
      for (const source of ['contract Vault() {}', '514c01']) {
        await input.fill(source);
        await openLibrary();
        await opcodeSearch.fill('0x76');
        await dup.click();
        if(width<900)await page.keyboard.press('Escape');
        assert.equal(await input.inputValue(), source, 'Refuse edits to SilverScript and partial pushes');
        assert.equal(await page.locator('.silver-result').count(), 0);
        await page.locator('.silver-shell .rule-warning[role=alert]').waitFor();
      }
      await page.getByTestId('build-clear').click();
      await button('SilverScript').click();
      assert.equal(await input.inputValue(),edited);
      await button('Argent').click();
      await page.getByTestId('argent-editor').fill('app Draft {}');
      await button('SilverScript').click();
      assert.equal(await input.inputValue(),edited);
      await compile.click();
      await page.getByTestId('compile-error').waitFor();
      const diagnosis=await page.getByTestId('compile-error').textContent();
      const counts=posts;
      await input.evaluate(el=>el.setSelectionRange(1,6));
      const text=await input.inputValue();
      await button('Full screen').click();
      assert.equal(await page.locator('.site-header').isVisible(),false);
      await capture('focus-'+width);
      await page.keyboard.press('Escape');
      await button('Full screen').waitFor();
      assert(await page.locator('.site-header').isVisible());
      assert.deepEqual(await input.evaluate(el=>[el.value,el.selectionStart,el.selectionEnd]),[text,1,6]);
      assert.equal(await page.getByTestId('compile-error').textContent(),diagnosis);
      assert.equal(posts,counts);
      assert.equal(await input.inputValue(),edited);
      await page.getByTestId('build-clear').click();
      await page.getByTestId('build-undo-clear').click();
      assert.equal(await input.inputValue(), edited);
      await page.goto(origin+'/build');
      await input.fill(edited);
      await page.reload();
      await input.waitFor();
      assert.equal(await input.inputValue(),edited);
      await page.getByTestId('build-clear').click();
      if (width === 390) {
        await input.fill('owner');
        await input.selectText();
        assert.equal(await page.locator('.desk-edit-keys').count(), 0);
        await page.getByRole('button', { name: 'Editor tools' }).click();
        await page.getByRole('button', { name: 'Insert punctuation' }).click();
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
