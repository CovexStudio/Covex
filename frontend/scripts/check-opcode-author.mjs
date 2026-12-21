// Isolated UI fixtures. All compiler and native VM checks run separately.
import assert from 'node:assert/strict';
import {resolve,sep} from 'node:path';
import {statSync} from 'node:fs';
import {chromium,firefox,webkit} from 'playwright';
import {authorCondition} from '../src/lib/opcodeAuthoring.js';

const root=resolve(process.env.FRONTEND_DIST||'dist');
const origin='https://covex.studio';
const source=`pragma silverscript ^0.1.0;
// Keep history
contract Notes(pubkey owner) {
    entry save(sig s) { require(checkSig(s, owner)); }
    entry refund(int s) { require(s > 3); }
}`;
for (const engine of (process.env.ENGINES||'chromium firefox webkit').split(' ')) {
 const browser=await ({chromium,firefox,webkit})[engine].launch({executablePath:engine==='webkit'?process.env.WEBKIT_EXECUTABLE_PATH:undefined});
 try {
  for (const [width,height] of [[1366,865],[390,844],[320,568],[568,320],[768,1024],[1920,1080]]) {
   const page=await browser.newPage({viewport:{width,height},reducedMotion:'reduce',hasTouch:width<900,serviceWorkers:'block'});
   const errors=[];
   page.setDefaultTimeout(10000);
   page.on('pageerror',e=>errors.push(e.name));
   await page.routeWebSocket('**/*',ws=>ws.close());
   let stale=false;
   await page.route('**/*',route=>{
     const req=route.request(),u=new URL(req.url());
     if(req.method()!=='GET') { errors.push('Unexpected request '+req.method()); return route.abort(); }
     if(u.origin!==origin) return route.abort();
     if(u.pathname==='/api/status') return route.fulfill({json:{network:'mainnet',node_connected:true,node_sync:{mainnet:{connected:true,stalled:false,tip_daa:631000000,last_ok_age_secs:stale?300:0}}}});
     const file=resolve(root,'.'+(req.isNavigationRequest()?'/build/index.html':u.pathname));
     if(file.startsWith(root+sep)&&statSync(file,{throwIfNoEntry:false})?.isFile())return route.fulfill({path:file});
     return route.fulfill({status:404,json:{}});
   });
   const shot=async label=>{if(process.env.BUILD_CAPTURES) await page.screenshot({path:resolve(process.env.BUILD_CAPTURES,engine+'-'+width+'-'+label+'.png')});};
   const button=name=>page.getByRole('button',{name,exact:true});
   const editor=page.getByTestId('build-editor-input');
   const author=page.locator('.op-author');
   const search=page.locator('.opcode-search input');
   const insert=button('Insert into terminal');
   const open=async(name,hex)=>{
     if(width<900 && !await page.locator('.bd-drawer').isVisible())await button('Opcodes').tap();
     await search.fill(hex);
     await button('Inspect '+name+' ('+hex+')').press('Enter');
     await author.getByRole('heading',{name:new RegExp(name)}).waitFor();
   };
   const fits=async locator=>{
     await locator.scrollIntoViewIfNeeded();
     assert(await locator.evaluate(async e=>{
       await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
       const r=e.getBoundingClientRect();
       if (r.height<43 || r.left<0 || r.right>innerWidth+1 || r.y<0 || r.bottom>innerHeight+1) return false;
       for(const x of [r.x+6,r.x+r.width/2,r.right-6]) {
         for(const y of [r.y+6,r.bottom-6]) if(!e.contains(document.elementFromPoint(x,y)))return false;
       }
       return document.documentElement.scrollWidth<=innerWidth && e.closest('.op-author').scrollWidth<=e.closest('.op-author').clientWidth+1;
     }),engine+' '+width+' '+String(locator));
   };
   await page.goto(origin+'/build');
   await editor.waitFor();
   await page.evaluate(()=>document.fonts.ready);
   if(width>=900){
     // A subsequent focus decision takes priority over Code navigation,
     // even if the browser has not painted the stage transition yet.
     const retained=await search.evaluate(async el=>{
       document.querySelector('.bd-footer button').click();
       el.focus();
       await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
       return document.activeElement===el;
     });
     assert(retained,'Code must not take focus back from opcode search');
   }
   await open('OpCheckLockTimeVerify','0xb0');
   await author.getByLabel('Set by').selectOption('duration');
   await author.getByLabel('Duration',{exact:true}).fill('2');
   await author.getByLabel('Unit').selectOption('hours');
   await author.getByText('Node 631000000 DAA').waitFor();
   const preview=author.locator('pre[aria-label="Resulting source"]');
   const projected=await preview.textContent();
   assert.match(projected,/tx.daa >= 631071982/);
   if(width===390 || width===1366){
     const duration=author.getByLabel('Duration',{exact:true});
     await duration.focus();
     const rotated=width<900 ? {width:915,height:412} : {width:412,height:915};
     for(const viewport of [rotated,{width,height}]){
       await page.setViewportSize(viewport);
       const host=viewport.width<900 ? '.bd-drawer[open]' : '.bd-reference';
       await page.locator(host+' .op-author').waitFor();
       assert.equal(await author.count(),1);
       assert.equal(await duration.inputValue(),'2');
       assert(await duration.evaluate(el=>document.activeElement===el));
       assert.equal(await preview.textContent(),projected,'Keep the reviewed deadline across rotation');
     }
   }
   await shot('deadline');
   await preview.scrollIntoViewIfNeeded();
   await shot('preview');
   for(const action of [insert,button('Cancel'),button('Close configuration')])await fits(action);
   assert.equal(await editor.inputValue(),'');
   await insert.click();
   assert.equal(await editor.inputValue(),projected);
   await editor.press('Control+z');
   assert.equal(await editor.inputValue(),'');
   await editor.press('Control+Shift+z');
   assert.equal(await editor.inputValue(),projected);
   await open('OpCheckLockTimeVerify','0xb0');
   await button('Edit last insertion').click();
   await author.getByLabel('DAA score',{exact:true}).fill('500000000000');
   assert(await button('Update in editor').isDisabled());
   await author.getByLabel('DAA score',{exact:true}).fill('655000000');
   // Simulate selecting all immediately after the edit, before the next
   // animation frame. A stale selection write here can turn paste into append.
   await editor.evaluate(field=>{
     window.addEventListener('click',()=>field.select(),{once:true});
   });
   await button('Update in editor').click();
   const extent=await editor.evaluate(async e=>{
     await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
     return [e.selectionStart,e.selectionEnd,e.value.length];
   });
   assert.deepEqual(extent,[0,extent[2],extent[2]],'Preserve the newer selection');
   assert.equal(await editor.inputValue(),projected.replace('631071982','655000000'));
   await editor.fill(source);
   assert.equal(await editor.inputValue(),source);
   await editor.evaluate(e=>e.setSelectionRange(0,0));
   await open('OpCheckSig','0xac');
   await author.getByLabel('Entry',{exact:true}).selectOption('save');
   await author.getByLabel('Key source').selectOption('constructor');
   const signed=authorCondition({source,id:'owner',entry:'save'}).source;
   assert.equal(await preview.textContent(),signed);
   await shot('owner');
   await insert.click();
   assert.equal(await editor.inputValue(),signed);
   await editor.press('Control+z');
   assert.equal(await editor.inputValue(),source);
   await open('OpCheckSequenceVerify','0xb1');
   await author.getByLabel('Age in DAA').fill('432000');
   if(width>=900) {
     await editor.fill(source+'\n// Do not overwrite');
     assert(await insert.isDisabled());
     await button('Cancel').click();
     assert.equal(await editor.inputValue(),source+'\n// Do not overwrite');
   } else {
     await page.setViewportSize({width,height:Math.min(height,345)});
     await fits(insert);
     await shot('keyboard');
     await button('Cancel').tap();
     await page.setViewportSize({width,height});
   }
   assert.equal(await search.inputValue(),'0xb1');
   await page.waitForFunction(()=>document.activeElement?.getAttribute('aria-label')?.includes('OpCheckSequenceVerify'));
   await open('OpCheckLockTimeVerify','0xb0');
   await author.getByLabel('Condition',{exact:true}).selectOption('timestamp');
   await author.getByLabel('Timestamp (ms)').fill('1846432282789');
   await author.getByLabel('Entry',{exact:true}).selectOption('refund');
   assert.match(await preview.textContent(),/tx.time >= temporal\(1846432282789\)/);
   await button('Cancel').press('Escape');
   stale=true;
   await open('OpCheckLockTimeVerify','0xb0');
   await author.getByLabel('Set by').selectOption('duration');
   await author.getByLabel('Duration',{exact:true}).fill('1');
   await author.getByText('Tip unavailable').waitFor();
   assert(await insert.isDisabled());
   await button('Cancel').click();
   await page.waitForFunction(()=>document.activeElement?.getAttribute('aria-label')?.includes('OpCheckLockTimeVerify'));
   await search.fill('oracle');
   assert.equal(await search.inputValue(),'oracle');
   await button('Add Oracle').click();
   await author.getByLabel('Event ID').fill('sample.42');
   await author.getByLabel('Expected outcome').fill('won');
   await author.getByLabel('Provider 1 public key').fill('invalid');
   assert(await insert.isDisabled());
   await author.getByLabel('Provider 1 public key').fill('79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798');
   await author.getByLabel('Entry',{exact:true}).selectOption('save');
   assert.match(await preview.textContent(),/checkMsgSig\(observationSignature_save_1/);
   await shot('observation');
   await insert.click();
   assert.match(await editor.inputValue(),/covex-observation\/v1\|mainnet\|sample.42\|won/);
   assert.deepEqual(errors,[]);
   console.log(engine,width,'preview, guards, exact edit, undo, redo, time, observer passed');
   await page.close();
  }
 } finally {await browser.close();}
}
