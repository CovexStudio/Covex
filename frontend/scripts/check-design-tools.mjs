// Run with the isolated frontend build and local Playwright engines only.
import {chromium,firefox,webkit} from 'playwright';
import fs from 'node:fs/promises';
import {resolve,extname} from 'node:path';
import assert from 'node:assert/strict';
import {tmpdir} from 'node:os';
import {createServer} from 'vite';
import react from '@vitejs/plugin-react';

const dir=resolve(process.env.FRONTEND_DIST || 'dist');
const reports=process.env.REPORT_DIR;
if(reports)await fs.mkdir(reports,{recursive:true});
// Keep the full declarative layout regression off public routes, while
// exercising the current funded designer in the actual production build.
const cacheDir=await fs.mkdtemp(resolve(tmpdir(),'covex-design-test-'));
const server=await createServer({configFile:false,cacheDir,plugins:[react()],resolve:{alias:{'@':resolve('src')}},
  optimizeDeps:{entries:['scripts/legacy-design.fixture.jsx']},
  server:{host:'127.0.0.1',port:0,hmr:false}});
try {
await server.listen();
const fixtureOrigin=new URL(server.resolvedUrls.local[0]).origin;
const entry=await server.transformIndexHtml('/layout.html',`<!doctype html>
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <div id="root"></div><script type="module" src="/scripts/legacy-design.fixture.jsx"></script>`);
for(const engine of (process.env.BROWSERS||'chromium').split(' ')){
  const browser=await ({chromium,firefox,webkit}[engine]).launch({executablePath:engine==='webkit'?process.env.WEBKIT_EXECUTABLE_PATH:undefined});
  try{
    for(const width of (process.env.WIDTHS||'320 768 1440').split(' ').map(Number)){
      const touch=width<600;
      const context=await browser.newContext({viewport:{width,height:touch?850:950},hasTouch:touch,reducedMotion:'reduce'});
      await context.route('**/*',async r=>{
        const url=new URL(r.request().url()), path=url.pathname;
        if(url.origin===fixtureOrigin) {
          if(path==='/layout.html')return r.fulfill({contentType:'text/html',body:entry});
          return r.continue();
        }
        if(url.origin!=='http://localhost')return r.abort();
        if(path==='/sw.js')return r.abort('blockedbyclient');
        if(path==='/dag/')return r.fulfill({contentType:'text/html',body:'<!doctype html><title>Offline graph</title>'});
        if(path.startsWith('/api/'))return r.fulfill({json:{}});
        const file=resolve(dir,'.'+(extname(path)?path:'/index.html'));
        if(!file.startsWith(dir+'/'))return r.abort();
        return r.fulfill({path:file}).catch(()=>r.fulfill({status:404}));
      });
      const page=await context.newPage(),errors=[];
      page.setDefaultTimeout(15000);
      page.on('pageerror',e=>errors.push(e.message));
      page.on('dialog',d=>d.accept());
      const get=id=>page.getByTestId(id);
      const button=name=>page.getByRole('button',{name,exact:true});
      const press=async locator=>{
        if(!touch)return locator.click();
        await locator.tap();
        await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
      };
      const shot=async label=>{
        await page.evaluate(()=>document.fonts.ready);
        assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
        if(reports)await page.screenshot({path:resolve(reports,[engine,width,label].join('-')+'.png')});
      };
      await page.goto('http://localhost/studio?pick=1',{waitUntil:'domcontentloaded'});
      await get('ide-picker').waitFor();
      assert.equal(await get('ide-canvas').count(),0);
      await page.evaluate(()=>localStorage.setItem('covex:my-covenants',JSON.stringify([{
        txid:'e'.repeat(64),index:0,network:'mainnet',submission:'accepted',project_name:'Family fund',
        contract:'Family',source:'contract Family() {entry function release(){require(true);}}',
        artifact:{contract_name:'Family',script_hex:'51',abi:{},entries:[{name:'release'}]}
      }])));
      await page.goto('http://localhost/studio/w/'+'e'.repeat(64),{waitUntil:'domcontentloaded'});
      await get('ide-canvas').waitFor();
      await shot('funded');
      const board=get('cvs-board');
      const items=board.locator('.cvs-item');
      const count=await items.count();
      const waitLayers=async n=>{
        await page.waitForFunction(n=>document.querySelectorAll('.cvs-board .cvs-item').length===n,n);
        assert.equal(await items.count(),n);
      };
      await press(page.locator('.desk-library button').first());
      const text='Withdrawal notes';
      await page.locator('.desk-layer-text textarea').fill(text);
      await board.getByText(text).waitFor();
      // A single touch must commit the edited text and duplicate the layer.
      await press(button('Duplicate').first());
      await waitLayers(count+2);
      await press(button('Undo').first());
      await waitLayers(count+1);
      await press(button('Redo').first());
      await waitLayers(count+2);
      const stage=page.locator('.cvs-stage');
      const selected=items.and(page.locator('.is-sel')).first();
      const original=await selected.boundingBox();
      await button('Zoom to selection').scrollIntoViewIfNeeded();
      assert(await button('Zoom to selection').evaluate(el=>{
        const r=el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
      }), 'Selection control is obstructed');
      assert(await selected.evaluate(el => el.scrollHeight<=el.clientHeight+1 && el.offsetTop+el.offsetHeight<=el.parentElement.clientHeight),
        'New text or its duplicate extends outside the layer');
      await shot('selected');
      await press(button('Zoom to selection'));
      await page.waitForFunction(w=>document.querySelector('.cvs-item.is-sel').getBoundingClientRect().width>w,original.width);
      const framed=await selected.boundingBox(), view=await stage.boundingBox();
      for (const [pos,size] of [['x','width'],['y','height']]) {
        assert(framed[pos]>=view[pos]-1 && framed[pos]+framed[size]<=view[pos]+view[size]+1, 'Selection clipped '+pos);
      }
      await shot('framed');
      const layers=()=>items.evaluateAll(list=>list.map(it=>[it.offsetLeft,it.offsetTop,it.offsetWidth,it.offsetHeight]));
      const layerSnapshot=await layers();
      await stage.press('-');
      const adjusted=await selected.boundingBox();
      assert(adjusted.width<framed.width,'Keyboard zoom should change scale');
      await stage.press('=');
      await stage.focus();
      await page.keyboard.down('Space');
      assert(await stage.evaluate(el=>el.classList.contains('is-panning')));
      // Panning must never become a destructive nudge of a selected layer.
      const panStart=await stage.evaluate(el=>({left:el.scrollLeft,remaining:el.scrollWidth-el.clientWidth-el.scrollLeft}));
      const right=panStart.remaining>40;
      await page.keyboard.press(right?'ArrowRight':'ArrowLeft');
      if(right || panStart.left>40){
        const end=await stage.evaluate(el=>el.scrollLeft);
        assert(Math.abs(end-panStart.left-(right?40:-40))<=2,'Keyboard pan did not follow the arrow');
      }
      assert.deepEqual(await layers(),layerSnapshot);
      await page.keyboard.press(right?'ArrowLeft':'ArrowRight');
      if(!touch){
        await stage.evaluate(el=>el.scrollIntoView({block:'center'}));
        const start=await stage.evaluate(el=>{
          const rect=el.getBoundingClientRect();
          const x=rect.x+rect.width/2, y=rect.y+rect.height/2;
          const target=document.elementFromPoint(x,y);
          return {x,y,hit:el.contains(target),target:target?.className,scroll:el.scrollLeft,remaining:el.scrollWidth-el.clientWidth-el.scrollLeft};
        });
        assert(start.hit,JSON.stringify(start));
        const dx=start.remaining>=40?-35:35;
        await page.mouse.move(start.x,start.y);
        await page.mouse.down();
        await page.mouse.move(start.x+dx,start.y-25,{steps:5});
        await page.mouse.up();
        if(start.scroll>=40||start.remaining>=40){
          const end=await stage.evaluate(el=>el.scrollLeft);
          assert(Math.abs(end-start.scroll+dx)<=2,JSON.stringify({start,end,dx}));
        }
      }
      await page.keyboard.up('Space');
      assert(!await stage.evaluate(el=>el.classList.contains('is-panning')));
      assert.deepEqual(await layers(),layerSnapshot);
      await shot('navigation');
      await stage.press('Shift+1');
      await button('Zoom to selection').waitFor();
      await stage.press('Shift+2');
      await press(button('Fit board'));
      await waitLayers(count+2);
      if(!touch && width>=1200) {
        const first=items.nth(count);
        await first.click({modifiers:['Shift'],position:{x:1,y:1}});
        const gap=page.getByRole('spinbutton',{name:'Layer gap'});
        await gap.fill('24');
        await press(button('Apply spacing'));
        const moved=await layers();
        const [a,b]=moved.slice(-2).sort((a,b)=>a[1]-b[1]);
        assert.equal(b[1]-a[1]-a[3],24);
        await shot('spacing');
        await press(button('Undo').first());
        assert.deepEqual(await layers(),layerSnapshot);
        await stage.press('Escape');
        await page.locator('.cvs-layer-name').first().click();
      }
      await press(button('Fit height to text'));
      assert(await selected.evaluate(el=>el.offsetHeight>=el.querySelector('span').scrollHeight &&
        el.offsetTop+el.offsetHeight<=el.parentElement.clientHeight), 'Layer text does not fit');
      await press(button('To back').first());
      assert.match(await items.first().textContent(),/Withdrawal notes/);
      await press(button('Align right').first());
      assert.ok(await items.first().evaluate(el=>Math.abs(el.offsetLeft+el.offsetWidth-el.parentElement.clientWidth)<=1));
      await page.reload({waitUntil:'domcontentloaded'});
      await board.getByText(text).first().waitFor();
      await waitLayers(count+2);
      // Navigating the stack must never nudge the artwork, even when search
      // skips unrelated layers between the two matching rows.
      const list=page.locator('.cvs-layer-name');
      const search=page.getByRole('searchbox',{name:'Find a layer'});
      const originalStack=await layers();
      const layersTab=page.locator('.cvs-pane-tabs button').first();
      if(await layersTab.count() && !await list.count())await press(layersTab);
      // Tab navigation is independent of selection, with or without a search.
      await list.first().press('Enter');
      assert.equal(await list.first().getAttribute('aria-pressed'),'true');
      await list.nth(1).focus();
      assert(await list.nth(1).evaluate(el=>el===document.activeElement));
      await shot('focus-on-another-layer');
      await page.keyboard.press('Delete');
      await page.keyboard.press('Control+x');
      await page.keyboard.press('Control+d');
      assert.deepEqual(await layers(),originalStack,'A focused row cannot change another layer');
      await list.first().press('Control+f');
      assert(await search.evaluate(el=>el===document.activeElement));
      await search.fill('no matching layer');
      await page.getByText('No matching layers.',{exact:true}).waitFor();
      await search.fill('WITHDRAWAL notes');
      assert.equal(await list.count(),2);
      await search.press('Enter');
      await page.waitForFunction(()=>document.activeElement?.classList.contains('cvs-layer-name'));
      assert(await list.first().evaluate(el=>el===document.activeElement));
      // Focusing a second search match without selecting it must never cut
      // or delete the previously selected artwork.
      await list.last().focus();
      await page.keyboard.press('Delete');
      await page.keyboard.press('Control+x');
      assert.deepEqual(await layers(),originalStack);
      assert.equal(await list.count(),2);
      await search.press('ArrowDown');
      await page.keyboard.press('Shift+ArrowDown');
      assert(await list.last().evaluate(el=>el===document.activeElement));
      assert.equal(await page.locator('.cvs-layer-name[aria-pressed=true]').count(),2);
      assert.equal(await board.locator('.cvs-item.is-sel').count(),2);
      await page.keyboard.press('Home');
      assert(await list.first().evaluate(el=>el===document.activeElement));
      await page.keyboard.press('ArrowDown');
      assert(await list.last().evaluate(el=>el===document.activeElement));
      assert.deepEqual(await layers(),originalStack);
      await shot('filtered-layers');
      await press(button('Clear layer search'));
      assert.equal(await list.count(),count+2);
      const originalName=await list.first().innerText();
      if(touch)await press(page.locator('.cvs-edit-name').first());
      else await list.first().press('F2');
      const rename=get('cvs-layer-list').getByRole('textbox',{name:'Layer name',exact:true});
      await rename.fill('Do not keep');
      await rename.press('Escape');
      await page.waitForFunction(()=>document.activeElement?.classList.contains('cvs-layer-name'));
      assert.equal(await list.first().innerText(),originalName);
      await list.first().press('F2');
      await rename.fill('Instructions title');
      await rename.press('Enter');
      await page.waitForFunction(()=>document.activeElement?.textContent?.trim()==='Instructions title');
      assert.deepEqual(await layers(),originalStack);
      await stage.press('ArrowDown');
      assert.notDeepEqual(await layers(),originalStack);
      await stage.press('Control+z');
      assert.deepEqual(await layers(),originalStack);
      await page.reload({waitUntil:'domcontentloaded'});
      await page.locator('.cvs-layer-name').filter({hasText:'Instructions title'}).waitFor();
      assert.deepEqual(await layers(),originalStack);
      await press(button('Preview').first());
      for(const device of ['Phone','Tablet','Desktop']) {
        const preset=page.getByRole('radio',{name:device,exact:true});
        await press(preset);
        assert.equal(await preset.getAttribute('aria-checked'),'true');
        await shot('funded-'+device);
      }
      await page.goto(fixtureOrigin+'/layout.html',{waitUntil:'domcontentloaded'});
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
      assert.match(await get('path-binding-0').textContent(),/Path 1, Approve/);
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
      // Verify that presentation-only groups remain independent across
      // states, survive reload and never change which path is simulated.
      await press(get('ds-info').first().getByText('Next step',{exact:true}));
      await press(button('Group with next text layer'));
      await get('ds-columns').waitFor();
      assert.equal(await get('ds-info').count(),0);
      await page.getByLabel('Item 1 title').fill('Before payment');
      await page.getByLabel('Item 2 title').fill('After payment');
      await page.getByLabel('Item 1 text').fill('Read the spending paths.');
      await page.getByLabel('Item 2 text').fill('Save the transaction ID.');
      await press(button('Move item 2 up'));
      assert.equal(await page.getByLabel('Item 1 title').inputValue(),'After payment');
      await press(button('Move item 1 down'));
      await press(get('uis-viewport-desktop'));
      const tracks=()=>page.locator('.ds-columns').evaluate(el=>getComputedStyle(el).gridTemplateColumns.split(' ').length);
      assert.equal(await tracks(),2);
      await press(get('uis-viewport-mobile'));
      assert.equal(await tracks(),1);
      await page.getByLabel('Narrow layout').selectOption('2');
      assert.equal(await tracks(),2);
      await press(get('uis-viewport-fit'));
      await page.getByLabel('Narrow layout').selectOption('1');
      await press(button('Copy layer'));
      await page.locator('#cv-state').selectOption('pending');
      await press(get('uis-tab-sections'));
      await press(button('Paste layer'));
      await get('ds-columns').waitFor();
      await page.getByLabel('Show as',{exact:true}).selectOption('tabs');
      const tabs=get('ds-tabs');
      await tabs.waitFor();
      const before=tabs.getByRole('tab',{name:'Before payment'}),after=tabs.getByRole('tab',{name:'After payment'});
      await before.focus();
      await before.press('ArrowRight');
      assert.equal(await after.getAttribute('aria-selected'),'true');
      assert.equal(await tabs.getByRole('tabpanel').innerText(),'Save the transaction ID.');
      await after.press('Home');
      assert.equal(await before.getAttribute('aria-selected'),'true');
      await tabs.scrollIntoViewIfNeeded();
      await shot('group');
      await press(button('Split into text layers'));
      assert.equal(await get('ds-info').count(),2);
      await press(button('Undo design'));
      await tabs.waitFor();
      await press(get('uis-add-schedule'));
      const utc=page.getByLabel('Scheduled time in UTC');
      await utc.fill('2032-02-29T14:30');
      await utc.press('Tab');
      const schedule=get('ds-schedule');
      await schedule.locator('time').waitFor();
      assert.match(await schedule.textContent(),/2032-02-29 14:30 UTC/);
      assert.match(await schedule.textContent(),/Creator’s schedule only/);
      await schedule.scrollIntoViewIfNeeded();
      await shot('schedule');
      await page.reload({waitUntil:'domcontentloaded'});
      await get('uis-name').waitFor();
      await page.locator('#cv-state').selectOption('pending');
      await tabs.waitFor();
      assert.equal(await schedule.locator('time').getAttribute('datetime'),'2032-02-29T14:30Z');
      await page.locator('#cv-state').selectOption('active');
      await get('ds-columns').waitFor();
      assert.equal(await schedule.count(),0);
      assert.equal(await tabs.count(),0);
      await shot('columns');
      await press(get('uis-tab-actions'));
      await press(button('Test path 2'));
      await page.locator('.sb-row[aria-pressed=true]').waitFor();
      assert.match(await page.locator('.sb-row[aria-pressed=true]').textContent(),/Path 2/);
      assert.deepEqual(errors,[]);
      console.log(engine,width,'viewports, duplication, history, reorder, binding, reload, style reuse, responsive groups, tabs, countdown and exact test path passed');
      await context.close();
    }
  }finally{await browser.close();}
}

} finally {
  await server.close();
  await fs.rm(cacheDir,{recursive:true,force:true});
}
