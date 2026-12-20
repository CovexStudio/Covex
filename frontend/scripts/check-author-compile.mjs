// Use scripts/capacity-benchmark.py --authoring. No remote API, wallet,
// simulated compiler result or externally supplied contract participates.
import assert from 'node:assert/strict';
import {resolve,sep} from 'node:path';
import {statSync} from 'node:fs';
import {chromium,firefox,webkit} from 'playwright';
import {schnorr} from '@noble/curves/secp256k1';
import {instructionNames} from './author-matrix.mjs';

const api=process.env.COVEX_API;
assert.equal(api,'http://127.0.0.1:58491');
assert.equal(process.env.LAB_AUTHOR,'1');
const origin='https://covex.studio';
const root=resolve(process.env.FRONTEND_DIST||'dist');
const pub=()=>Buffer.from(schnorr.getPublicKey(schnorr.utils.randomPrivateKey())).toString('hex');
const owner=pub();
const providers=[pub(),pub(),pub()];
const draft='pragma silverscript ^0.1.0;\ncontract Notes() {\n    // Keep this text\n    entry spend(int limit) { require(limit > 3); }\n}';
for(const engine of (process.env.ENGINES||'chromium firefox webkit').split(' ')){
 const browser=await ({chromium,firefox,webkit})[engine].launch({executablePath:engine==='webkit'?process.env.WEBKIT_EXECUTABLE_PATH:undefined});
 try{
  for(const width of [390,1366]){
   const page=await browser.newPage({viewport:{width,height:844},serviceWorkers:'block',reducedMotion:'reduce',hasTouch:width<900});
   page.setDefaultTimeout(12000);
   const failures=[];
   page.on('pageerror',e=>failures.push(e.name));
   await page.routeWebSocket('**/*',ws=>ws.close());
   let expected=null;
   await page.route('**/*',async r=>{
     const req=r.request(),u=new URL(req.url());
     if(u.origin!==origin)return r.abort();
     if(req.method()==='POST'&&u.pathname==='/api/compile'){
       assert(expected && req.postDataJSON().source===expected);
       const response=await fetch(api+'/compile',{method:'POST',headers:{'Content-Type':'application/json'},body:req.postData(),redirect:'error'});
       return r.fulfill({status:response.status,json:await response.json()});
     }
     if(req.method()!=='GET'){failures.push('unexpected write');return r.abort();}
     if(u.pathname==='/api/status')return r.fulfill({json:{network:'mainnet',node_connected:false}});
     const file=resolve(root,'.'+(req.isNavigationRequest()?'/build/index.html':u.pathname));
     if(file.startsWith(root+sep)&&statSync(file,{throwIfNoEntry:false})?.isFile())return r.fulfill({path:file});
     return r.fulfill({status:404,json:{}});
   });
   const screen=async label=>{if(process.env.COVEX_REPORTS) await page.screenshot({path:resolve(process.env.COVEX_REPORTS,engine+'-'+width+'-'+label+'.png')});};
   const button=name=>page.getByRole('button',{name,exact:true});
   const editor=page.getByTestId('build-editor-input');
   const pane=page.locator('.op-author');
   const field=name=>pane.getByLabel(name,{exact:true});
   const pick=async hex=>{
     if(width<900)await button('Opcodes').tap();
     await page.locator('.opcode-search input').fill('0x'+hex);
     const row=page.locator('[data-opcode-entry="'+hex+'"] .desk-opcode button').first();
     if(width<900)await row.tap();else await row.click();
     await pane.waitFor();
   };
   await page.goto(origin+'/build');
   await editor.waitFor();
   await page.getByRole('group',{name:'Source languages'}).getByRole('button',{name:'SilverScript'}).click();
   await page.evaluate(()=>document.fonts.ready);
   for(const [hex,op,configure] of [
     ['ac','OpCheckSig',async()=>{
       await field('Public key').fill('ff'.repeat(32));
       assert(await button('Insert into editor').isDisabled());
       await field('Public key').fill(owner);
       await field('Signature parameter').fill('approval');
     }],
     ['93','OpAdd',async()=>{await field('Operand').fill('3');await field('Required result').fill('11');}],
     ['a0','OpGreaterThan',async()=>field('Compare with').fill('7')],
     ['a8','OpSHA256',async()=>field('Hash image').fill('ab'.repeat(32))],
     ['c2','OpTxOutputAmount',async()=>{await field('Condition').selectOption('exact-at');await pane.locator('input').nth(0).fill('1');await pane.locator('input').nth(1).fill('1.00000001');}],
     ['b0','OpCheckLockTimeVerify',async()=>field('DAA score').fill('654321000')],
     ['b1','OpCheckSequenceVerify',async()=>field('Age in DAA').fill('36000')],
     ['d7','OpCheckSigFromStack',async()=>{
       await field('Event ID').fill('fixture.23');await field('Expected outcome').fill('received');
       await pane.locator('textarea').fill(providers.join('\n'));
       await pane.getByRole('combobox',{name:'Signatures required',exact:true}).selectOption('2');
     }],
   ]){
     const before=hex==='ac'?'':draft;
     if(before)await editor.fill(before);
     assert.equal(await editor.inputValue(),before);
     await pick(hex);
     await configure();
     const preview=pane.locator('pre[aria-label="Resulting source"]');
     await preview.waitFor();
     expected=await preview.textContent();
     assert(expected.includes(before?'// Keep this text':owner));
     if(hex==='ac')assert(expected.includes('checkSig(approval,'));
     await screen(op+'-config');
     await preview.focus();
     await preview.evaluate(el=>el.scrollIntoView({block:'center'}));
     await screen(op+'-preview');
     await button('Insert into editor').click();
     assert.equal(await editor.inputValue(),expected);
     await screen(op+'-insert');
     const received=page.waitForResponse(r=>r.url()===origin+'/api/compile');
     await page.getByTestId('build-compile').click();
     const result=await (await received).json();
     assert(result.success,op+' '+String(result.error).slice(0,120));
     assert.equal(result.language,'silverscript');
     assert(instructionNames(Buffer.from(result.script_hex,'hex')).includes(op),op);
     await page.locator('.bd-footer button:enabled').nth(1).waitFor();
     await screen(op+'-compiled');
     await page.locator('.bd-footer button').first().click();
     await editor.press('Control+z');
     assert.equal(await editor.inputValue(),before,'Undo after '+op);
     assert(await page.locator('.bd-footer button').nth(1).isDisabled());
     console.log(engine,width,op,'compiled, instruction verified, exact undo');
   }
   assert.deepEqual(failures,[]);
   await page.close();
  }
 }finally{await browser.close();}
}
