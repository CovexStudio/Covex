import { chromium, firefox, webkit } from 'playwright';
import fs from 'node:fs/promises';
import {resolve,extname} from 'node:path';
import assert from 'node:assert/strict';

const out=process.env.REPORT_DIR;
const dir=resolve(process.env.FRONTEND_DIST || 'dist');
const base='http://localhost';
for (const engine of (process.env.BROWSERS||'chromium').split(' ')) {
 const browser=await ({chromium,firefox,webkit}[engine]).launch({executablePath:engine==='webkit'?process.env.WEBKIT_EXECUTABLE_PATH:undefined});
 try {
 for(const width of (process.env.WIDTHS||'320 390 1440').split(' ').map(Number)){
  const context=await browser.newContext({viewport:{width,height:width<600?850:950},hasTouch:width<600,serviceWorkers:'block',reducedMotion:'reduce'});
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
    if(url.hostname!=='localhost')return r.abort();
    if(interrupt && /^\/assets\/index-.*\.js$/.test(path))return r.abort();
    const file=resolve(dir,'.'+(extname(path)?path:'/index.html'));
    if(!file.startsWith(dir+'/'))return r.abort();
    return r.fulfill({path:file}).catch(()=>r.fulfill({status:404}));
  });
  const page=await context.newPage();
  page.setDefaultTimeout(13000);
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
  await page.goto(base+'/studio?pick=1',{waitUntil:'domcontentloaded'});
  const reviewTop=()=>page.locator('.ls-work > aside').evaluate(el=>el.getBoundingClientRect().top);
  let before;
  if(editorGate){
    try{
      await page.getByText('Opening paths.json…',{exact:true}).waitFor();
      await page.evaluate(()=>document.fonts.ready);
      before=await reviewTop();
    }finally{ releaseEditor(); }
  }
  await page.getByLabel('Code of paths.json').waitFor();
  assert.equal(await page.locator('.ide-studio').evaluate(el=>getComputedStyle(el).borderLeftWidth),'0px');
  const buffer=page.locator('.path-buffer');
  assert(await buffer.evaluate(el=>{const frame=el.getBoundingClientRect(),editor=el.querySelector('.cm-editor').getBoundingClientRect();return editor.top>=frame.top&&editor.bottom<=frame.bottom+1&&editor.top<innerHeight;}));
  await snapshot('studio');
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
  const projects=page.getByRole('button',{name:'Projects',exact:true}).first();
  if(await projects.getAttribute('aria-pressed')==='false')await projects.click();
  await page.locator('.start-actions').waitFor();
  await nav('Logic');
  await page.locator('.ls-graph .ls-block button').first().waitFor();
  const example=page.locator('.start-templates').getByText('Family vault',{exact:true});
  await example.click();
  await page.waitForURL('**/design?view=logic&start=vault');

  await page.getByTestId('logic-studio').waitFor();
  await snapshot('logic');
  const condition=page.locator('.ls-graph button[data-rule=time]');
  if(width<=740) await page.locator('.ls-paths').getByText('Recover').click();
  await condition.click();
  const compiled=page.locator('.ls-selection code');
  assert.match(await compiled.textContent(),/^[a-f0-9]+$/);
  assert.match(await page.locator('.ls-selection').innerText(),/DAA/);
  await nav('Design');
  const field=page.getByTestId('uis-name');
  await field.fill('Family fund');
  await page.locator('#cv-state').selectOption('active');
  assert.equal(await field.inputValue(),'Family fund');
  await field.fill('Active payments');
  await page.getByRole('button',{name:'Undo design'}).click();
  assert.equal(await field.inputValue(),'Family fund');
  await page.getByRole('button',{name:'Redo design'}).click();
  await page.getByTestId('uis-tab-style').click();
  await page.getByTestId('uis-accent').fill('#cd8dfa');
  await page.evaluate(()=>window.scrollTo(0,0));
  await snapshot('design');
  if(width===1440||width===320){
    const layers=page.getByRole('group',{name:'Page layers'});
    if(!await layers.isVisible())await page.getByRole('button',{name:'Layers',exact:true}).click();
    await layers.getByRole('button',{name:'Info',exact:true}).last().click();
    const card=page.locator('.uis-card[data-selected=true]');
    await card.locator('input.uis-in').first().fill('Terms of the vault');
    await card.locator('textarea').first().fill('Active state only.');
    await page.getByTestId('ds-info').getByText('Active state only.').click();
    assert.equal(await card.locator('input.uis-in').first().inputValue(),'Terms of the vault');
    await page.getByTestId('uis-tab-style').click();
    await page.getByLabel('Page background',{exact:true}).fill('#eff0f3');
    await page.getByLabel('Section gap',{exact:true}).press('ArrowRight');
    if(width===1440){
      const size=page.getByRole('separator',{name:'Properties width'});
      await size.press('ArrowLeft');
      assert.equal(await size.getAttribute('aria-valuenow'),'354');
    }
    await page.getByTestId('uis-viewport-mobile').click();
    await page.getByRole('button',{name:'Preview',exact:true}).click();
    assert(!await field.isVisible());
    await page.getByRole('button',{name:'Edit design',exact:true}).click();
    await page.locator('.ds-hero .ds-title').click();
    await field.waitFor();
    await page.locator('.uis-head').scrollIntoViewIfNeeded();
    await snapshot('custom');
    await page.locator('#cv-state').selectOption('base');
    assert.equal(await page.getByTestId('ds-info').count(),0);
    await page.locator('#cv-state').selectOption('active');
  }
  await page.getByTestId('uis-tab-content').click();
  await nav('Code');
  await page.locator('.logic-studio[data-mode=Advanced]').waitFor();
  await snapshot('code');
  await nav('Logic');await nav('Test');
  await page.getByText('Test spending conditions',{exact:true}).first().waitFor();
  await snapshot('test');
  await nav('Design');
  assert.equal(await field.inputValue(),'Active payments');
  await page.locator('.cv-file-menu summary').click();
  const [download]=await Promise.all([page.waitForEvent('download'),page.getByText('Export application',{exact:true}).click()]);
  const json=await fs.readFile(await download.path(),'utf8');
  const file=JSON.parse(json);
  assert.equal(file.pages.active.name,'Active payments');
  if(width===1440||width===320){
    assert.equal(file.pages.active.design.style.background,'#EFF0F3');
    assert.equal(file.pages.active.design.style.gap,23);
    assert.equal(file.pages.base.design.style.gap,undefined);
  }
  await page.reload();
  await field.waitFor();
  assert.equal(await field.inputValue(),'Family fund');
  await page.locator('#cv-state').selectOption('active');
  assert.equal(await field.inputValue(),'Active payments');
  await page.goto(base+'/studio?pick=1');
  if(await projects.getAttribute('aria-pressed')==='false')await projects.click();
  const upload=file=>page.locator('.start-actions input').setInputFiles({name:'fixture.json',mimeType:'application/json',buffer:Buffer.from(file)});
  await upload(json.replace('Active payments','Invalid'));
  await page.locator('.start-title [role=alert]').waitFor();
  await upload(json);
  await field.waitFor();
  assert.equal(await field.inputValue(),'Family fund');
  await page.locator('.ds-act summary').last().click();
  await page.getByRole('button',{name:'Test this path'}).last().click();
  await page.getByText('Test spending conditions',{exact:true}).first().waitFor();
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
