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
    for(const width of (process.env.WIDTHS||'320 1440').split(' ').map(Number)){
      const touch=width<600;
      const context=await browser.newContext({viewport:{width,height:touch?850:950},hasTouch:touch,serviceWorkers:'block',reducedMotion:'reduce'});
      await context.route('**/*',async r=>{
        const url=new URL(r.request().url()), path=url.pathname;
        if(url.origin!=='http://localhost')return r.abort();
        if(path==='/dag/')return r.fulfill({contentType:'text/html',body:'<!doctype html><title>Offline graph</title>'});
        if(path.startsWith('/api/'))return r.fulfill({json:{}});
        const file=resolve(dir,'.'+(extname(path)?path:'/index.html'));
        if(!file.startsWith(dir+'/'))return r.abort();
        return r.fulfill({path:file}).catch(()=>r.fulfill({status:404}));
      });
      const page=await context.newPage(),errors=[];
      page.setDefaultTimeout(7500);
      page.on('pageerror',e=>errors.push(e.message));
      page.on('dialog',d=>d.accept());
      const paths=page.getByLabel('Code of paths.json');
      const button=name=>page.getByRole('button',{name,exact:true});
      const press=name=>touch?button(name).tap():button(name).click();
      const edit=async text=>{await paths.focus();await page.keyboard.press('Control+a');await page.keyboard.insertText(text);};
      const draft=()=>page.evaluate(()=>Object.entries(sessionStorage).filter(([k])=>k.startsWith('covex.paths.v1.')));
      const snapshot=async label=>{
        await page.evaluate(()=>document.fonts.ready);
        assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
        if(reports)await page.screenshot({path:resolve(reports,[engine,width,label].join('-')+'.png')});
      };
      const paused=async()=>{
        await button('Apply rules').waitFor();
        assert.equal(await page.locator('.cv-project-views').evaluate(el=>el.inert),true);
        assert.equal(await page.locator('.ls-test-dock').count(),0);
        assert.equal(await page.locator('[aria-label="Project review"] code').count(),0);
      };
      await page.goto('http://localhost/design?view=code',{waitUntil:'domcontentloaded'});
      await paths.waitFor();
      const original=await paths.innerText();
      const custom=[{label:'Custom path',rules:[{type:'time',value:'700000012'},{type:'approve',who:'a'}]}];
      await edit(JSON.stringify(custom));
      await paused();
      await snapshot('changed');
      const saved=await draft();
      assert.equal(saved.length,1);
      await press('Undo code edit');
      assert.equal((await draft()).length,0);
      await press('Redo code edit');
      await paused();
      assert.deepEqual(await draft(),saved);
      const exported=page.waitForEvent('download');
      await press('Export paths');
      const file=await exported;
      assert.equal(file.suggestedFilename(),'paths.json');
      assert.deepEqual(JSON.parse(await fs.readFile(await file.path(),'utf8')),custom);
      await edit('[{"deliberatelyUnsupported":"invalid editor fixture"}');
      await page.locator('.path-source [role=alert]').waitFor();
      assert.equal(await button('Export paths').count(),0);
      assert.deepEqual(await draft(),saved);
      await page.reload({waitUntil:'domcontentloaded'});
      await paths.waitFor();
      await paused();
      assert.match(await paths.innerText(),/700000012/);
      await page.getByText('Recovered public rules.',{exact:false}).waitFor();
      await snapshot('recovered');
      await press('Pause edits');
      await button('Resume edits').waitFor();
      assert.doesNotMatch(await page.locator('.ls-graph').innerText(),/700000012/);
      const views=page.getByRole('navigation',{name:'Project views'});
      assert.equal(await views.getByRole('button',{name:'Design',exact:true}).count(),0);
      // The first save gives the applied project an ID. The separate paused
      // checkpoint must follow it across views without changing the rules.
      if (!await button('Save draft').isVisible()) await page.locator('.ls-more').click();
      await press('Save draft');
      await page.waitForURL(/project=[a-f0-9]{32}/);
      await views.getByRole('button',{name:'Test',exact:true}).click();
      await page.getByText('Test spending conditions',{exact:true}).first().waitFor();
      assert.equal((await draft()).length,1);
      assert.equal(await page.getByTestId('ide-canvas').count(),0);
      await button('Resume edits').waitFor();
      await press('Resume edits');
      await paused();
      await page.reload({waitUntil:'domcontentloaded'});
      await paths.waitFor();
      await paused();
      assert.match(await paths.innerText(),/700000012/);
      await press('Discard edits');
      await button('View in Logic').waitFor();
      assert.equal(await paths.innerText(),original);
      assert.equal((await draft()).length,0);
      await edit(JSON.stringify(custom));
      await paths.focus();
      await page.keyboard.press('Control+Enter');
      await button('View in Logic').waitFor();
      assert.equal((await draft()).length,0);
      await press('View in Logic');
      assert.match(await page.locator('.ls-graph').innerText(),/700000012/);
      await page.getByRole('navigation',{name:'Project views'}).getByRole('button',{name:'Code',exact:true}).click();
      await paths.waitFor();
      await press('Raw script');
      const input=page.getByLabel('Redeem hex or assembly');
      const menu=page.getByRole('listbox',{name:'Opcode suggestions'});
      const info=page.locator('.raw-info');
      assert(await info.locator('.sr-only').evaluate(el=>el.offsetWidth<=1));
      await press('Suggest');
      await menu.waitFor();
      await snapshot('suggest');
      assert.equal(await button('Suggest').getAttribute('aria-expanded'), 'true');
      await press('Suggest');
      await menu.waitFor({state:'hidden'});
      await input.fill('OpDu');
      await menu.waitFor();
      await input.press('Enter');
      assert.match(await input.inputValue(), /^OpDup/);
      await input.fill('0x51');
      await info.getByText('1 byte',{exact:true}).waitFor();
      await input.fill('51 52');
      await info.getByText('2 bytes',{exact:true}).waitFor();
      await snapshot('bytes');
      assert.equal(await button('Suggest').isDisabled(),true);
      assert.deepEqual(errors,[]);
      console.log(engine,width,'edit, undo, redo, export, invalid, reload, pause, resume, discard, apply, raw suggestions and hex byte count passed');
      await context.close();
    }
  }finally{await browser.close();}
}
