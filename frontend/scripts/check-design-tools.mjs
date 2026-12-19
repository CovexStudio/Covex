// Run with the isolated frontend build and local Playwright engines only.
import {chromium,firefox,webkit} from 'playwright';
import fs from 'node:fs/promises';
import {resolve,extname} from 'node:path';
import assert from 'node:assert/strict';

const dir=resolve(process.env.FRONTEND_DIST || 'dist');
const reports=process.env.REPORT_DIR;
if(reports)await fs.mkdir(reports,{recursive:true});
for(const engine of (process.env.BROWSERS||'chromium').split(' ')){
  const browser=await ({chromium,firefox,webkit}[engine]).launch({executablePath:engine==='webkit'?process.env.WEBKIT_EXECUTABLE_PATH:undefined});
  try{
    for(const width of (process.env.WIDTHS||'320 768 1440').split(' ').map(Number)){
      const touch=width<600;
      const context=await browser.newContext({viewport:{width,height:touch?850:950},hasTouch:touch,serviceWorkers:'block',reducedMotion:'reduce'});
      await context.route('**/*',async r=>{
        const url=new URL(r.request().url()), path=url.pathname;
        if(url.origin!=='http://localhost')return r.abort();
        if(path.startsWith('/api/'))return r.fulfill({json:{}});
        const file=resolve(dir,'.'+(extname(path)?path:'/index.html'));
        if(!file.startsWith(dir+'/'))return r.abort();
        return r.fulfill({path:file}).catch(()=>r.fulfill({status:404}));
      });
      const page=await context.newPage(),errors=[];
      page.setDefaultTimeout(7500);
      page.on('pageerror',e=>errors.push(e.message));
      page.on('dialog',d=>d.accept());
      const get=id=>page.getByTestId(id);
      const button=name=>page.getByRole('button',{name,exact:true});
      const press=locator=>touch?locator.tap():locator.click();
      const shot=async label=>{
        await page.evaluate(()=>document.fonts.ready);
        assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
        if(reports)await page.screenshot({path:resolve(reports,[engine,width,label].join('-')+'.png')});
      };
      await page.goto('http://localhost/studio?pick=1',{waitUntil:'domcontentloaded'});
      await page.getByLabel('Code of paths.json').waitFor();
      await press(page.getByRole('navigation',{name:'Project views'}).getByRole('button',{name:'Design',exact:true}));
      await get('uis-name').waitFor();
      await page.locator('#cv-state').selectOption('active');
      await get('uis-name').waitFor();
      await shot('fit');
      const frame=page.locator('.uis-frame');
      const input=page.getByLabel('Custom preview width');
      const artboard=()=>frame.evaluate(el=>el.offsetWidth);
      const initial=await artboard();
      for(const [preset,expected] of [['desktop',1280],['tablet',768],['mobile',390]]){
        await press(get('uis-viewport-'+preset));
        assert.equal(await artboard(),expected);
        assert.equal(await input.inputValue(),String(expected));
        await shot(preset);
        if(expected>initial+1){
          await press(button('Overview'));
          assert(Math.abs(await artboard()-initial)<=1);
          assert.equal(await page.locator('.uis-artboard').evaluate(el=>el.offsetWidth),expected);
          await shot(preset+'-overview');
          await press(button('Actual size'));
          assert.equal(await artboard(),expected);
        }
      }
      await input.fill('1921');
      assert.equal(await input.getAttribute('aria-invalid'),'true');
      await input.press('Enter');
      assert.equal(await artboard(),390);
      await input.fill('901');
      await input.press('Enter');
      assert.equal(await artboard(),901);
      await press(get('uis-viewport-fit'));
      assert.equal(await artboard(),initial);
      const panel=page.getByRole('group',{name:'Page layers'});
      if(!await panel.isVisible())await press(button('Layers'));
      await press(panel.getByText('Info',{exact:true}).last());
      const layer=page.locator('.uis-card[data-selected=true]');
      await layer.locator('input.uis-in').first().fill('Withdrawal notes');
      await layer.locator('textarea').fill('Review the selected path.');
      await press(layer.getByText('Duplicate',{exact:true}));
      assert.equal(await get('ds-info').count(),2);
      await press(button('Undo design'));
      assert.equal(await get('ds-info').count(),1);
      await press(button('Redo design'));
      assert.equal(await get('ds-info').count(),2);
      await press(get('ds-info').nth(1).getByText('Review the selected path.'));
      await layer.locator('input.uis-in').first().fill('Next step');
      if(!touch&&width>=1100){
        await panel.getByText('Next step',{exact:true}).locator('..').press('Alt+ArrowUp');
      }else await press(layer.getByRole('button',{name:'Move section up'}));
      assert.match(await get('ds-info').first().textContent(),/Next step/);
      await shot('layers');
      await press(get('uis-tab-style'));
      await get('uis-accent').fill('#A1B2C3');
      await get('uis-tab-style').press('ArrowRight');
      await get('path-binding-0').waitFor();
      assert.match(await get('path-binding-0').textContent(),/2 of Alice, Bob, Casey/);
      assert.match(await get('path-binding-1').textContent(),/700000000/);
      const label=page.locator('[data-testid^="uis-action-label-"]').first();
      await label.fill('Authorise transfer');
      assert.match(await get('path-binding-0').textContent(),/Path 1 · Approve/);
      await press(button('Move Recover up'));
      assert.match(await page.locator('.ds-act-name').first().textContent(),/Recover/);
      await page.locator('[data-testid^="uis-action-primary-"]').first().check();
      assert(await button('Move Recover down').isDisabled());
      await shot('bindings');
      await page.reload({waitUntil:'domcontentloaded'});
      await get('uis-name').waitFor();
      assert.equal(await get('ds-info').count(),0);
      await press(get('uis-tab-style'));
      assert.equal(await page.getByLabel('Reuse style from').inputValue(),'active');
      await press(button('Copy style'));
      assert.equal(await get('uis-accent').inputValue(),'#A1B2C3');
      assert.equal(await get('ds-info').count(),0);
      await press(button('Undo design'));
      assert.equal(await get('uis-accent').inputValue(),'');
      await page.locator('#cv-state').selectOption('active');
      await get('ds-info').nth(1).waitFor();
      assert.match(await get('ds-info').first().textContent(),/Next step/);
      await press(get('uis-tab-actions'));
      await press(button('Test path 2'));
      await page.locator('.sb-row[aria-pressed=true]').waitFor();
      assert.match(await page.locator('.sb-row[aria-pressed=true]').textContent(),/Path 2/);
      assert.deepEqual(errors,[]);
      console.log(engine,width,'viewports, duplication, history, reorder, binding, reload, style reuse, exact test path passed');
      await context.close();
    }
  }finally{await browser.close();}
}
