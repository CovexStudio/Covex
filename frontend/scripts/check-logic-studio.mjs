// Run via python3 scripts/capacity-benchmark.py --studio with a built site and backend.
// The test has no external route. Each scenario is replayed by the isolated Rust API.
import {chromium,firefox,webkit} from 'playwright';
import fs from 'node:fs/promises';
import {resolve,sep,extname} from 'node:path';
import assert from 'node:assert/strict';
const root=resolve('dist');
const report=process.env.COVEX_REPORTS;
if(report) await fs.mkdir(report,{recursive:true});
const local='http://127.0.0.1:58491/script/scenario';
const types={'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json','.wasm':'application/wasm','.woff2':'font/woff2','.svg':'image/svg+xml','.png':'image/png'};
for(const engine of (process.env.ENGINES||'chromium').split(' ')){
  const browser=await ({chromium,firefox,webkit}[engine]).launch({
    executablePath:engine==='webkit'?process.env.WEBKIT_EXECUTABLE_PATH:undefined
  });
  const errors=[];
  try {
    const page=await browser.newPage({viewport:{width:390,height:844},serviceWorkers:'block',reducedMotion:'reduce'});
    page.setDefaultTimeout(15000);
    page.on('pageerror',e=>errors.push(e.message));
    await page.routeWebSocket('**/*',ws=>ws.close());
    let queries=0;
    await page.route('**/*',async r=>{
      const req=r.request(),u=new URL(req.url());
      if(u.pathname.endsWith('/script/scenario')&&req.method()==='POST'){
        const res=await fetch(local,{method:'POST',headers:{'Content-Type':'application/json'},body:req.postData(),redirect:'error',signal:AbortSignal.timeout(6000)});
        const data=await res.json();
        if(!res.ok)console.warn('Scenario request',res.status,data.error);
        queries++;
        return r.fulfill({status:res.status,json:data,headers:{'access-control-allow-origin':'*'}});
      }
      if(req.method()!=='GET'||u.origin!=='https://covex.studio'||u.pathname.startsWith('/api/'))return r.fulfill({status:503,json:{error:'offline'}});
      const file=resolve(root,'.'+(req.isNavigationRequest()?'/index.html':u.pathname));
      if(!file.startsWith(root+sep)||!types[extname(file)]||!(await fs.stat(file).catch(()=>null))?.isFile())return r.fulfill({status:404});
      return r.fulfill({path:file,contentType:types[extname(file)]});
    });
    await page.goto('https://covex.studio/design',{waitUntil:'domcontentloaded'});
    const studio=page.getByTestId('logic-studio');
    const btn=name=>studio.getByRole('button',{name,exact:true});
    const pick=name=>btn(name).click();
    // Projects now open through their documented start links. Keep the
    // browser context so Restore must still read the user's tab snapshot.
    const openProject=async (id,title)=>{
      await page.goto('https://covex.studio/design?start='+id,{waitUntil:'domcontentloaded'});
      await studio.getByLabel('Project name').waitFor();
      assert.equal(await studio.getByLabel('Project name').inputValue(),title);
    };
    const snap=async name=>{
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'width overflow '+name);
      if(report)await page.screenshot({path:report+'/'+engine+'-'+name+'.png',fullPage:true});
    };
    const run=async negative=>{
      await pick('Run scenarios');
      await btn('Run scenarios').waitFor();
      const results=await studio.locator('[aria-live]').innerText();
      assert.match(results,/Selected path, accepted/);
      if(negative)assert.ok(results.includes(negative+', rejected'),results);
      assert.doesNotMatch(results,/unexpected result|Stopped/);
    };
    await run('Too early');
    await snap('savings-390');
    await openProject('vault','Family vault');
    await studio.getByLabel('Project name').waitFor();
    assert.equal(await studio.getByLabel('Project name').inputValue(),'Family vault');
    assert.equal(await studio.locator('[data-mint-word]').count(),0);
    await run('Missing witness');
    await pick('Recover');
    await run('Too early');
    await page.setViewportSize({width:320,height:680});
    await pick('Visual');
    await snap('vault-320');
    await btn('Move down').first().click();
    if(await btn('File').isVisible())await pick('File');
    await pick('Undo');
    await pick('Redo');
    await pick('Save draft');
    await pick('Guided');
    await openProject('escrow','Conditional escrow');
    await run('Incorrect secret');
    if(await btn('File').isVisible() && !await btn('Restore').isVisible())await pick('File');
    await pick('Restore');
    assert.equal(await studio.getByLabel('Project name').inputValue(),'Family vault');
    await page.setViewportSize({width:1440,height:940});
    await openProject('restricted','Restricted payment');
    await run('Different destination');
    await snap('output-1440');
    await openProject('successor','Next contract');
    await run('Different destination');
    await openProject('custom','Blank project');
    await pick('Multiple signatures');
    await pick('Relative delay');
    await pick('Pay only this participant');
    await run('Too early');
    await pick('Advanced');
    if(await btn('Raw script').isVisible())await pick('Raw script');
    await studio.getByLabel('Redeem hex or assembly').fill('5253935587');
    await run();
    await snap('advanced-1440');
    const download=page.waitForEvent('download');
    await pick('Export');
    const data=await fs.readFile(await (await download).path());
    assert.equal(JSON.parse(data).artifact.bytes,'5253935587');
    await pick('Undo');
    await studio.getByLabel('Import project').setInputFiles({name:'project.json',mimeType:'application/json',buffer:data});
    await page.waitForFunction(()=>document.querySelector('[aria-label="Redeem hex or assembly"]')?.value==='5253935587');
    assert.deepEqual(errors,[]);
    console.log(engine,queries,'native scenarios, three modes, portable export/import and undo passed');
  }finally{await browser.close();}
}
