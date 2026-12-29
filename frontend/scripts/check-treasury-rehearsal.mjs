// Run from frontend with a built SPA. All resources are local to the build.
// No injected wallet, node, transaction or provider is needed for this test.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import {resolve,sep} from 'node:path';
import { chromium,firefox,webkit } from 'playwright';
import { RECORD } from '../src/lib/treasurySettlement.js';
const root = fs.realpathSync(process.env.COVEX_RESEARCH_DIST || 'offline-dist');
const output = process.env.COVEX_REVIEW_DIR;
if (output) fs.mkdirSync(output,{recursive:true});
const origin='https://covex.studio';
const views=[[320,568],[375,667],[390,844],[600,900],[601,900],[768,1024],[1024,768],[1440,960],[1920,1080],[844,390]];
for (const name of process.argv.length > 2 ? process.argv.slice(2) : ['chromium']) {
  const browser = await ({chromium,firefox,webkit})[name].launch({
    executablePath:name === 'webkit'?process.env.WEBKIT_EXECUTABLE_PATH:undefined,
  });
  const errors=[];
  try {
    async function clean() {
      const ctx = await browser.newContext({serviceWorkers:'block',reducedMotion:'reduce'});
      ctx.setDefaultTimeout(7500);
      await ctx.routeWebSocket('**/*',ws=>ws.close());
      await ctx.route('**/*',route=>{
        const req=route.request(), url=new URL(req.url());
        if (!['GET','OPTIONS','HEAD'].includes(req.method())) {
          errors.push('Unexpected request method '+req.method());
          return route.abort();
        }
        if (url.origin !== origin || /^\/(?:api|ws|dag-api)\//.test(url.pathname))
          return route.fulfill({status:503,json:{error:'No external reads in this profile.'}});
        if (url.pathname.startsWith('/dag/')) return route.fulfill({status:404,body:''});
        let file=resolve(root,'.'+decodeURIComponent(url.pathname));
        if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file=resolve(file,'index.html');
        if (!fs.existsSync(file) && req.isNavigationRequest()) file=resolve(root,'index.html');
        if(!fs.existsSync(file) || !fs.realpathSync(file).startsWith(root+sep) || !fs.statSync(file).isFile())
          return route.fulfill({status:404});
        return route.fulfill({path:file});
      });
      const page = await ctx.newPage();
      page.on('pageerror',error=>errors.push(error.name));
      return page;
    }
    const page = await clean();
    const app = page.locator('.treasury-rehearsal');
    const button = text=>app.getByRole('button',{name:text,exact:true});
    const balances = async (target, figures)=>{
      await target.locator('.tr-balances').waitFor();
      await target.waitForFunction(values=>JSON.stringify([...document.querySelectorAll('.tr-balances dd')].map(e=>e.textContent))===JSON.stringify(values),figures);
      assert.deepEqual(await target.locator('.tr-balances dd').allTextContents(),figures);
    };
    const check = async (target,label)=>{
      await target.evaluate(()=>document.fonts.ready);
      for(const [width,height] of views) {
        await target.setViewportSize({width,height});
        await target.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
        const defects = await target.locator('.treasury-rehearsal').evaluate(root=>{
          const issues=[];
          if (root.scrollWidth>root.clientWidth+1 || document.documentElement.scrollWidth>innerWidth+1)
            issues.push('horizontal overflow');
          if (root.querySelector('ul,ol,li') || /[•●]/.test(root.innerText)) issues.push('unexpected list');
          for(const node of root.querySelectorAll('button,a,summary,input')) {
            const box=node.getBoundingClientRect();
            if (box.height && (box.height < 43.9 || box.left < -1 || box.right>innerWidth+1))
              issues.push('target '+node.tagName+' '+Math.round(box.height));
          }
          return issues;
        });
        assert.deepEqual(defects,[],label+' '+width+' '+defects);
        if (output && (name==='chromium' || [320,390,1440].includes(width))) {
          await target.screenshot({path:output+'/'+name+'-'+label+'-'+width+'.png',animations:'disabled'});
          if (width===390) await target.screenshot({path:output+'/'+name+'-'+label+'-full.png',fullPage:true,animations:'disabled'});
        }
      }
      await target.setViewportSize({width:768,height:960});
      await target.evaluate(()=>{ document.documentElement.style.fontSize='200%'; });
      assert(await target.locator('.treasury-rehearsal').evaluate(node=>node.scrollWidth<=node.clientWidth+1));
      await target.evaluate(()=>{ document.documentElement.style.fontSize=''; });
    };
    const download=async label=>{
      const wait=page.waitForEvent('download');
      await button(label).click();
      const file=await wait;
      return fs.readFileSync(await file.path());
    };
    await page.goto(origin+'/activity?rehearsal=treasury');
    await balances(page,['1,000','0','0']);
    await check(page,'review');
    await button('Review reservation').press('Enter');
    await button('Cancel review').click();
    await button('Review reservation').click();
    await button('Simulate submission').evaluate(b=>{b.click(); b.click();});
    await app.getByText('Submission uncertain').waitFor();
    await button('Restore simulated receipt').click();
    await balances(page,['750','250','0']);
    const returnKit=await download('Save public kit');
    const checker=await download('Save offline checker');
    assert(checker.equals(fs.readFileSync('src/lib/treasuryExit.py')));
    await button('Review delivery').click();
    await button('Simulate submission').click();
    await button('Simulate a cost change').click();
    await app.getByText(/Replacement quote/).waitFor();
    await page.reload();
    await app.getByText('Submission uncertain').waitFor();
    await balances(page,['750','250','0']);
    assert.equal(await button('Simulate submission').count(),0);
    assert.equal(await button('Review delivery').count(),0);
    assert.match(await app.innerText(),/original maximum of 12/);
    await check(page,'pending');
    await app.getByText('Review the saved activity').press('Enter');
    await app.getByText('Public rehearsal history').waitFor();
    await check(page,'history');
    const heldKit=await download('Save public kit');
    assert.equal(JSON.parse(heldKit.toString()).events.filter(event=>event.action==='submit').length,2);
    // Execute only the reviewed local source after matching its complete
    // bytes to the downloaded program. No downloaded code is executed.
    const replay=(buffer,status,expected)=>{
      const pin=expected===undefined?[]:['--expect-history',expected];
      const result=spawnSync('python3',['-I','-S','src/lib/treasuryExit.py','-',...pin],{env:{},input:buffer,encoding:'utf8'});
      assert.equal(result.status,status,result.stderr);
      const output=JSON.parse(result.stdout);
      assert.equal(output.realSettlement,false);
      return output;
    };
    const expected=JSON.parse(heldKit.toString()).checksum;
    const held=replay(heldKit,0,expected);
    assert.deepEqual([held.exit,held.historyMatched,held.fees,held.proofCosts,held.pending.fee,held.pending.proofCost],
      ['wait',true,3,0,5,7]);
    assert.equal(replay(returnKit,0).exit,'return');
    assert.equal(replay(returnKit,1,expected).exit,null);
    // An individually valid earlier kit cannot erase the unresolved intent.
    const sibling=await page.context().newPage();
    sibling.on('pageerror',error=>errors.push(error.name));
    await sibling.goto(origin+'/recover?rehearsal=treasury');
    const saved=sibling.locator('.treasury-rehearsal');
    await saved.getByText('Submission uncertain').waitFor();
    const inspect = buffer=>saved.locator('input[type=file]').setInputFiles({name:'kit.json',mimeType:'application/json',buffer});
    await inspect(returnKit);
    await saved.getByText(/omits or changes saved history/).waitFor();
    assert.equal(await saved.locator('.tr-balances').count(),0);
    await inspect(heldKit);
    await saved.getByText(/Keep the reservation/).waitFor();
    await button('Restore simulated receipt').click();
    await balances(page,['750','0','250']);
    await saved.getByText(/changed in another tab/).waitFor();
    assert.equal(await saved.locator('.tr-balances').count(),0);
    await sibling.close();
    const completed=replay(await download('Save public kit'),0);
    assert.deepEqual([completed.exit,completed.available,completed.reserved,completed.recipient,
      completed.fees,completed.proofCosts,completed.pending],['received',750,0,250,8,7,null]);
    await app.getByText(/Both local steps/).waitFor();
    await app.getByText('Test a history change').click();
    await button('Remove latest receipt').click();
    await balances(page,['750','250','0']);
    const cleanPage=await clean();
    await cleanPage.goto(origin+'/recover?rehearsal=treasury');
    const pane = cleanPage.locator('.treasury-rehearsal');
    await pane.getByText(/No saved grant history/).waitFor();
    assert.equal(await pane.locator('.tr-balances').count(),0);
    assert.equal(await pane.getByRole('button',{name:'Save public kit'}).count(),0);
    const upload = buffer => pane.locator('input[type=file]').setInputFiles({name:'public.json',mimeType:'application/json',buffer});
    await upload(heldKit);
    await pane.getByText(/Keep the reservation/).waitFor();
    const damaged = JSON.parse(returnKit.toString());
    delete damaged.plan.inputs;
    assert.equal(replay(Buffer.from(JSON.stringify(damaged)),1).exit,null);
    await upload(Buffer.from(JSON.stringify(damaged)));
    await pane.getByText(/Missing treasury inputs/).waitFor();
    assert.equal(await pane.locator('.tr-balances').count(),0);
    await upload(returnKit);
    await pane.getByText(/treasury can reclaim/).waitFor();
    await balances(cleanPage,['750','250','0']);
    await check(cleanPage,'recovery');
    assert.equal(await cleanPage.evaluate(key=>localStorage.getItem(key),RECORD),null);
    const adjacent=await page.context().newPage();
    await adjacent.goto(origin+'/activity?rehearsal=treasury');
    const remote=adjacent.locator('.treasury-rehearsal');
    await remote.getByRole('button',{name:'Review delivery'}).click();
    await app.getByText(/changed in another tab/).waitFor();
    assert.equal(await app.locator('.tr-balances').count(),0);
    assert.equal(await button('Save public kit').count(),0);
    await button('Check saved history').click();
    await balances(page,['750','250','0']);
    await button('Simulate submission').waitFor();
    await adjacent.evaluate(key=>localStorage.setItem(key,'{'),RECORD);
    await app.getByText(/changed in another tab/).waitFor();
    await button('Check saved history').click();
    await app.getByText(/could not read/).waitFor();
    assert.equal(await app.locator('.tr-balances').count(),0);
    assert.equal(await button('Simulate submission').count(),0);
    assert.deepEqual(errors,[]);
    console.log(name,'independent profile, interruption, restored quote, reset, delivery, rollback, cross-tab stale and corrupt records, offline recovery with complete and missing inputs, 10 widths per view, text scale, no network writes passed');
  } finally {await browser.close();}
}
