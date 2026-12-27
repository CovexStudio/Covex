import { chromium, firefox, webkit } from 'playwright';
import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import {resolve,extname} from 'node:path';
import assert from 'node:assert/strict';
import { detailsFixture } from '../src/lib/platform/__tests__/eventDetailsFixture.js';

const out=process.env.REPORT_DIR;
const dir=resolve(process.env.FRONTEND_DIST || 'dist');
const base='http://localhost';
for (const engine of (process.env.BROWSERS||'chromium').split(' ')) {
 const browser=await ({chromium,firefox,webkit}[engine]).launch({executablePath:engine==='webkit'?process.env.WEBKIT_EXECUTABLE_PATH:undefined});
 try {
 for(const width of (process.env.WIDTHS||'320 390 1440').split(' ').map(Number)){
  const context=await browser.newContext({viewport:{width,height:width<600?850:950},hasTouch:width<600,reducedMotion:'reduce'});
  const errors=[];
  // Hold just the editor chunk through first paint on a phone. A tiny loading
  // label used to put the review controls where the editor would appear.
  let releaseEditor;
  const editorGate=[320,390,430].includes(width)?new Promise(resolve=>{ releaseEditor=resolve; }):null;
  let interrupt=false;
  await context.route('**/*',async r=>{
    const url=new URL(r.request().url()), path=url.pathname;
    if(editorGate&&/^\/assets\/PathSource-[^/]+\.js$/.test(path))await editorGate;
    if(path.startsWith('/api/'))return r.fulfill({json:{}});
    if(url.origin!==base)return r.abort();
    // Block the offline worker at its route. Playwright's global worker block
    // touches navigator.serviceWorker in opaque previews and throws there.
    if(path==='/sw.js')return r.abort('blockedbyclient');
    if(path==='/dag/')return r.fulfill({contentType:'text/html',body:'<!doctype html><title>Offline graph</title>'});
    if(path.startsWith('/dag-api/'))return r.fulfill({json:{}});
    if(interrupt && /^\/assets\/index-.*\.js$/.test(path))return r.abort();
    const file=resolve(dir,'.'+(extname(path)?path:'/index.html'));
    if(!file.startsWith(dir+'/'))return r.abort();
    return r.fulfill({path:file}).catch(()=>r.fulfill({status:404}));
  });
  const page=await context.newPage();
  const viewTimeout=13000;
  page.setDefaultTimeout(viewTimeout);
  page.on('pageerror',e=>errors.push(e.message));
  const snapshot=async name=>{
   await page.evaluate(()=>document.fonts.ready);
   await page.waitForTimeout(100);
   const fit=await page.evaluate(()=>({
    diff:Math.max(document.documentElement.scrollWidth-innerWidth,...[...document.querySelectorAll('.ide-picker-stage,.uis-head,.uis-tabs,.ls-modetools')].map(e=>e.scrollWidth-e.clientWidth)),
    cropped:[...document.querySelectorAll('.cv-views button,.cv-state select,.uis-head-go button')].filter(e=>e.clientWidth>0&&(e.getBoundingClientRect().right>innerWidth+1||e.scrollWidth>e.clientWidth+2)).map(e=>e.textContent.slice(0,30))
   }));
   console.log(engine,width,name,fit);
   if(out && [320,390,1440].includes(width)){
    await fs.mkdir(out,{recursive:true});
    await page.screenshot({path:out+'/'+engine+'-'+width+'-'+name+'.png'});
   }
   assert.ok(fit.diff<=1);assert.deepEqual(fit.cropped,[]);
  };
  const nav = x=>page.getByRole('navigation',{name:'Project views'}).getByRole('button',{name:x,exact:true}).click();
  await page.goto(base+'/build',{waitUntil:'domcontentloaded'});
  await page.getByTestId('build-editor-input').waitFor();
  await page.getByRole('group',{name:'Source languages'}).waitFor();
  assert.equal(await page.locator('.start-templates, .uis-head, [data-testid="ide-canvas"]').count(),0);
  await snapshot('build');
  await page.goto(base+'/studio?pick=1',{waitUntil:'domcontentloaded'});
  await page.getByTestId('ide-picker').waitFor();
  assert.equal(await page.getByTestId('ide-canvas').count(),0);
  assert.equal(await page.locator('#ide-picker-title').evaluate(el=>getComputedStyle(el).borderLeftWidth),'0px');
  await snapshot('studio');
  await page.goto(base+'/studio/w/'+'d'.repeat(64),{waitUntil:'domcontentloaded'});
  await page.locator('.studio-restore .restore-actions').waitFor();
  const connect=page.getByRole('button',{name:'Connect wallet',exact:true});
  assert.equal(await connect.count(),1);
  await connect.click({trial:true});
  await page.getByRole('link',{name:'Open Build',exact:true}).click({trial:true});
  assert.equal(await page.getByTestId('ide-canvas').count(),0);
  await snapshot('studio-recovery');
  await page.goto(base+'/design?view=code',{waitUntil:'domcontentloaded'});
  const reviewTop=()=>page.locator('.ls-work > aside').evaluate(el=>el.getBoundingClientRect().top);
  let before;
  if(editorGate){
    try{
      await page.getByText('Opening paths.json',{exact:true}).waitFor();
      // WebKit waits for all resources, including the deliberately held
      // editor, before resolving document.fonts.ready. Wait two paints here.
      await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
      before=await reviewTop();
    }finally{ releaseEditor(); }
  }
  await page.getByLabel('Code of paths.json').waitFor();
  const buffer=page.locator('.path-buffer');
  assert(await buffer.evaluate(el=>{const frame=el.getBoundingClientRect(),editor=el.querySelector('.cm-editor').getBoundingClientRect();return editor.top>=frame.top&&editor.bottom<=frame.bottom+1&&editor.top<innerHeight;}));
  await snapshot('paths');
  if(editorGate){
    const shift=Math.abs(await reviewTop()-before);
    console.log(engine,width,'review moved',shift,'px while loading paths.json');
    assert(shift<=12,'Opening Code must keep the review panel in place');
  }
  if(width===390||width===1440){
    const paths=page.getByLabel('Code of paths.json');
    await paths.focus();
    await page.keyboard.press('Control+a');
    await page.keyboard.insertText('[');
    await page.locator('.path-source [role=alert]').waitFor();
    assert.equal(await page.locator('[aria-label="Project review"]').getByText('Run scenarios').count(),0);
    assert(await page.locator('.cv-project-views').evaluate(el=>el.inert));
    await page.getByText('Discard edits',{exact:true}).click();
    await paths.focus();
    await page.keyboard.press('Control+a');
    await page.keyboard.insertText('[{"label":"Custom path","rules":[{"type":"time","value":"700000012"},{"type":"approve","who":"a"}]}]');
    await page.getByText('Apply rules',{exact:true}).click();
    await page.getByText('View in Logic',{exact:true}).click();
    await page.locator('.ls-graph button[data-rule=time]').waitFor();
    assert.match(await page.locator('.ls-graph').innerText(),/700000012/);
    await nav('Code');
    await paths.waitFor();
    assert.match(await paths.innerText(),/700000012/);
    await page.getByText('Raw script',{exact:true}).first().click();
    await page.getByLabel('Redeem hex or assembly',{exact:true}).waitFor();
    await page.getByText('paths.json',{exact:true}).click();
  }
  await page.goto(base+'/design?view=logic&start=vault');
  assert.equal(await page.getByRole('button',{name:'Design',exact:true}).count(),0);
  await page.getByTestId('logic-studio').waitFor();
  await snapshot('logic');
  const condition=page.locator('.ls-graph button[data-rule=time]');
  if(width<=740) await page.locator('.ls-paths').getByText('Recover').click();
  await condition.click();
  const compiled=page.locator('.ls-selection code');
  assert.match(await compiled.textContent(),/^[a-f0-9]+$/);
  assert.match(await page.locator('.ls-selection').innerText(),/DAA/);
  await nav('Code');
  await page.locator('.logic-studio[data-mode=Advanced]').waitFor();
  await snapshot('code');
  await nav('Logic');await nav('Test');
  await page.getByText('Test spending conditions',{exact:true}).first().waitFor();
  await snapshot('test');
  const saveBundle=async()=>{
    await page.locator('.cv-file-menu summary').click();
    const [download]=await Promise.all([page.waitForEvent('download'),page.getByText('Export application',{exact:true}).click()]);
    return JSON.parse(await fs.readFile(await download.path(),'utf8'));
  };
  // Exercise an authentic legacy bundle with independent base and active designs.
  // Importing, saving or exporting it must not activate an unfunded designer.
  const legacy=await saveBundle();
  legacy.pages.base.name='Family fund';
  legacy.pages.active=structuredClone(legacy.pages.base);
  legacy.pages.active.name='Active payments';
  Object.assign(legacy.pages.active.design.style,{accent:'#CD8DFA',background:'#EFF0F3',gap:23});
  Object.assign(legacy.pages.active.design.sections.find(s=>s.type==='info'),
    {on:true,title:'Terms of the vault',body:'Active state only.'});
  delete legacy.sha256;
  const canonical=JSON.stringify(legacy,(_,v)=>v && typeof v==='object' && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])) : v);
  legacy.sha256=createHash('sha256').update(canonical).digest('hex');
  const json=JSON.stringify(legacy);
  const upload=file=>page.getByLabel('Open application file',{exact:true}).setInputFiles({
    name:'fixture.json',mimeType:'application/json',buffer:Buffer.from(file)
  });
  await upload(json.replace('Active payments','Invalid'));
  await page.locator('.cv-project-problem').getByText(/digest or fields changed/).waitFor();
  page.once('dialog',dialog=>dialog.accept());
  await upload(json);
  await page.getByText(/Any saved layout is preserved for export/).waitFor();
  assert.deepEqual(await saveBundle(),legacy);
  const save=page.getByRole('button',{name:'Save draft',exact:true});
  if(!await save.isVisible())await page.locator('.ls-more').click();
  await save.click();
  await page.waitForURL(/project=[a-f0-9]{32}/);
  const saved=new URL(page.url()).searchParams.get('project');
  await page.reload();
  await page.getByTestId('logic-studio').waitFor();
  assert.deepEqual(await saveBundle(),legacy);
  await page.goto(base+'/studio?pick=1');
  await page.getByTestId('ide-picker').waitFor();
  assert.equal(await page.locator(`a[href$="${saved}"]`).count(),0);
  await page.getByRole('link',{name:'Open Build',exact:true}).click();
  await page.locator('.bd-file summary').click();
  await page.locator(`.bd-menu a[href$="${saved}"]`).click();
  await page.getByTestId('logic-studio').waitFor();
  assert.equal(await page.getByTestId('ide-canvas').count(),0);
  assert.deepEqual(await saveBundle(),legacy);
  await page.evaluate(()=>localStorage.setItem('covex:my-covenants',JSON.stringify([{
    txid:'a'.repeat(64),index:0,network:'mainnet',submission:'accepted',project_name:'Community treasury',contract:'Treasury',
    source:'contract Treasury() {entry function release(){require(true);}}',
    artifact:{contract_name:'Treasury',script_hex:'51',abi:{},entries:[{name:'release'}]}
  }])));
  await page.goto(base+'/studio/w/'+'a'.repeat(64),{waitUntil:'domcontentloaded'});
  await page.getByTestId('ide-canvas').waitFor();
  await snapshot('design');
  const button = name => page.getByRole('button',{name,exact:true}).first();
  if(width<900) await page.locator('.cvs-view').click();
  await button('Full screen').click();
  await button('Exit full screen').click();
  if(width>=900){
    const sep=page.getByRole('separator',{name:'Resize library'});
    await sep.press('ArrowRight');
    assert.equal(await sep.getAttribute('aria-valuenow'),'230');
    await button('Library').click();
    await button('Library').click();
  }
  await page.locator('.desk-library button').first().click();
  const text='Terms of the vault';
  const inserted=page.getByTestId('cvs-board').getByText(text);
  await page.locator('.desk-layer-text textarea').fill(text);
  await inserted.waitFor();
  await button('Undo').click();
  assert.equal(await inserted.count(),0);
  await button('Redo').click();
  await inserted.waitFor();
  await page.reload({waitUntil:'domcontentloaded'});
  await inserted.waitFor();
  await snapshot('custom');
  await button('Preview').click();
  const checkPicker=async ()=>{
    // Native selects can clip the chosen label even when scrollWidth fits.
    // Ask the browser for the intrinsic width of these options and its arrow.
    const sceneFit=await page.locator('#ide-scene').evaluate(async select=>{
      await document.fonts.ready;
      const natural=select.cloneNode(true);
      natural.removeAttribute('id');
      Object.assign(natural.style,{position:'absolute',visibility:'hidden',width:'max-content',minWidth:'0',maxWidth:'none'});
      const bar=select.parentElement;
      bar.append(natural);
      const needed=natural.getBoundingClientRect().width;
      natural.remove();
      return {needed,actual:select.getBoundingClientRect().width,overflow:bar.scrollWidth-bar.clientWidth};
    });
    console.log(engine,page.viewportSize().width,'Screen selector',sceneFit);
    assert.ok(sceneFit.needed>0 && sceneFit.actual+1>=sceneFit.needed && sceneFit.overflow<=1);
  };
  const checkScreen=async (sceneFrame,editShot)=>{
    await page.locator('#ide-scene').selectOption('pending');
    await checkPicker();
    await button('Edit screen').click();
    await page.locator('.ide-screen-form input').fill('Waiting on indexing');
    const dialogFit=await page.locator('.ide-screen-dialog').evaluate(dialog=>{
      const form=dialog.querySelector('form');
      const fields=[...form.querySelectorAll('input,textarea,select')];
      return {overflow:dialog.scrollWidth-dialog.clientWidth,form:form.getBoundingClientRect().width,
        fields:fields.map(el=>el.getBoundingClientRect().width)};
    });
    console.log(engine,width,'Screen editor',dialogFit);
    await snapshot(editShot);
    assert.ok(dialogFit.overflow<=1 && dialogFit.form>0 && dialogFit.fields.length===3 &&
      dialogFit.fields.every(size=>Math.abs(dialogFit.form-size)<=1),'All fields must fit the screen editor at full width');
    // A saved screen must replace the old sandbox. Firefox can retain the
    // discarded document context when navigating an opaque iframe in place.
    // Check the fresh load and the visible heading within the same deadline.
    const navigation=await page.evaluateHandle(({selector,heading})=>{
      const previous=document.querySelector(selector);
      if(!previous || previous.srcdoc.includes(heading))throw Error('Missing initial screen or stale test fixture');
      const state={previous,loaded:null};
      function observe(event){
        const frame=event.target;
        if(frame!==document.querySelector(selector)||!frame.srcdoc.includes(heading))return;
        document.removeEventListener('load',observe,true);
        state.loaded=frame;
      }
      document.addEventListener('load',observe,true);
      return state;
    },{selector:sceneFrame,heading:'Waiting on indexing'});
    await button('Save screen').click();
    const sceneDeadline=performance.now()+viewTimeout;
    await page.waitForFunction(state=>state.loaded?.isConnected,navigation);
    assert.ok(await navigation.evaluate(state=>!state.previous.isConnected && state.previous!==state.loaded),
      'Saving the screen must retire the previous preview frame');
    await navigation.dispose();
    await page.frameLocator(sceneFrame).getByText('Waiting on indexing').waitFor({timeout:Math.max(1,Math.floor(sceneDeadline-performance.now()))});
    assert.equal(await page.locator(sceneFrame).getAttribute('sandbox'),'');
  };
  await checkScreen('iframe[title="Pending confirmation design preview"]','edit-screen');
  await snapshot('preview');
  await button('Publish event').click();
  const publish=page.locator('.ide-side .ide-btn-lg');
  await publish.waitFor();
  assert.ok(await publish.isDisabled());
  assert.ok(await page.locator('.ide-top .is-primary').evaluate(el=>el.getBoundingClientRect().right<=innerWidth));
  await snapshot('publish');
  // The trusted sheet uses a shadow root. A source link must reveal the entry,
  // even when the visitor closed the code and follows the same link again.
  const project=detailsFixture();
  project.ui.review='pending';
  await page.route(base+'/api/platform/projects/'+project.id,r=>r.fulfill({json:{ok:true,project}}));
  await page.goto(base+'/studio/c/'+project.id,{waitUntil:'domcontentloaded'});
  await page.locator('[data-covex-details-control]').press('Enter');
  const jump=page.locator('.ed-entry').getByRole('button',{name:'Read it at line 11',exact:true});
  const line=page.locator('.ed-line-on');
  for(const repeat of [false,true]){
    if(repeat)await page.locator('[data-source-box="Lock"] > summary').press('Enter');
    await jump.press('Enter');
    await line.waitFor();
    assert.match(await line.textContent(),/entry push\(\)/);
    assert.ok(await line.evaluate(el=>{
      const rect=el.getBoundingClientRect();
      return el.getRootNode().activeElement===el && ['.ed-code','.cxd-body'].every(selector=>{
        const bounds=el.closest(selector).getBoundingClientRect();
        return rect.top>=bounds.top && rect.bottom<=bounds.bottom;
      });
    }),'The linked line must have focus and be visible in the Details sheet');
  }
  // Activate a source link at the first opportunity after opening. A
  // delayed dialog focus used to steal it back after the correct line lit up.
  await page.keyboard.press('Escape');
  await page.locator('[data-covex-details-sheet]').waitFor({state:'detached'});
  await page.locator('[data-covex-details-host]').evaluate(host=>{
    const root=host.shadowRoot;
    const observer=new MutationObserver(()=>{
      const button=[...root.querySelectorAll('.ed-entry button')].find(b=>b.textContent.trim()==='Read it at line 11');
      if(!button)return;
      observer.disconnect();
      button.focus();
      button.click();
    });
    observer.observe(root,{childList:true,subtree:true});
  });
  await page.locator('[data-covex-details-control]').press('Enter');
  await line.waitFor();
  assert.match(await line.textContent(),/entry push\(\)/);
  assert.ok(await line.evaluate(async el=>{
    const visible=()=>{
      const rect=el.getBoundingClientRect();
      return el.getRootNode().activeElement===el && ['.ed-code','.cxd-body'].every(selector=>{
        const bounds=el.closest(selector).getBoundingClientRect();
        return rect.top>=bounds.top && rect.bottom<=bounds.bottom;
      });
    };
    if(!visible())return false;
    // Cover the former 30ms timer as well as the first frame.
    await new Promise(resolve=>setTimeout(resolve,80));
    return visible();
  }),'A rapid source jump must keep focus after the Details sheet opens');
  await snapshot('event-source');
  assert.deepEqual(errors,[]);
  // The local-project toolbar also hosts the editor. Its inline forms must
  // never squeeze the dialog fields or Save button into a single row.
  await page.goto(base+'/studio?new=1',{waitUntil:'domcontentloaded'});
  await button('Create project').click();
  await page.getByTestId('ide-canvas').waitFor();
  await page.locator('.local-tabs').getByRole('button',{name:'Preview',exact:true}).click();
  await checkScreen('iframe[title="Local design preview"]','local-edit-screen');
  await snapshot('local-screen');
  const checkToolbar=async ()=>{
    const fit=await page.locator('#workspace-main').evaluate(async main=>{
      await document.fonts.ready;
      const bar=main.querySelector('.local-bar');
      const name=bar.querySelector('.local-name');
      const stage=main.querySelector('.local-stage');
      const rect=stage.getBoundingClientRect();
      const belowFold=rect.bottom>main.getBoundingClientRect().bottom+1;
      const scrollable=['auto','scroll'].includes(getComputedStyle(main).overflowY);
      return {titleOverflow:name.scrollWidth-name.clientWidth,barOverflow:bar.scrollWidth-bar.clientWidth,
        reachable:rect.height>0 && (!belowFold || scrollable)};
    });
    console.log(engine,page.viewportSize(),'Project toolbar',fit);
    assert.ok(fit.titleOverflow<=1 && fit.barOverflow<=1 && fit.reachable,
      'The default project name must fit and the local preview must be reachable');
  };
  await checkToolbar();
  const viewport=page.viewportSize();
  if(width===320){
    await page.setViewportSize({width:320,height:568});
    await checkToolbar();
    const stage=page.locator('.local-stage');
    await stage.scrollIntoViewIfNeeded();
    assert.ok(await stage.evaluate(el=>{
      const rect=el.getBoundingClientRect();
      return rect.top>=0 && rect.bottom<=innerHeight+1;
    }),'Short screens must be able to scroll the local preview into view');
    await snapshot('local-short');
    await page.setViewportSize(viewport);
  }
  if(width===1440){
    // At this width every toolbar group fits on one line but used to
    // leave the select with only half the width needed for its options.
    await page.setViewportSize({...viewport,width:1000});
    await checkPicker();
    await page.setViewportSize({width:900,height:600});
    await checkToolbar();
    await page.setViewportSize(viewport);
  }
  assert.deepEqual(errors,[]);
  if(width===390 && engine==='chromium' && process.env.CHECK_RETRY){
    interrupt=true;await page.goto(base+'/sandbox');
    await page.getByText('Retry loading').waitFor({timeout:24000});
    interrupt=false;await page.getByText('Retry loading').click();
    await page.getByTestId('build-editor-input').waitFor();
    console.log('Manually recovered original route after interrupted module request.');
  }
  await context.close();
 }
 }finally{ await browser.close(); }
}
