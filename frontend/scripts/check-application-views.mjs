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
  let interrupt=false;
  await context.route('**/*',async r=>{
    const url=new URL(r.request().url()), path=url.pathname;
    if(path.startsWith('/api/'))return r.fulfill({json:{}});
    if(url.hostname!=='localhost')return r.abort();
    if(interrupt && /^\/assets\/index-.*\.js$/.test(path))return r.abort();
    const file=resolve(dir,'.'+(extname(path)?path:'/index.html'));
    if(!file.startsWith(dir+'/'))return r.abort();
    return r.fulfill({path:file}).catch(()=>r.fulfill({status:404}));
  });
  const page=await context.newPage();
  page.setDefaultTimeout(7500);
  page.on('pageerror',e=>errors.push(e.message));
  const snapshot=async name=>{
   await page.evaluate(()=>document.fonts.ready);
   await page.waitForTimeout(100);
   const fit=await page.evaluate(()=>({
    diff:document.documentElement.scrollWidth-innerWidth,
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
  await page.goto(base+'/studio?pick=1');
  await page.locator('.start-actions').waitFor();
  assert.equal(await page.locator('.ide-studio').evaluate(el=>getComputedStyle(el).borderLeftWidth),'0px');
  await snapshot('studio');
  await page.getByText('Family vault',{exact:true}).first().click();
  await page.getByTestId('logic-studio').waitFor();
  await snapshot('logic');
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
  await snapshot('design');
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
  assert.equal(JSON.parse(json).pages.active.name,'Active payments');
  await page.reload();
  await field.waitFor();
  assert.equal(await field.inputValue(),'Family fund');
  await page.locator('#cv-state').selectOption('active');
  assert.equal(await field.inputValue(),'Active payments');
  await page.goto(base+'/studio?pick=1');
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
