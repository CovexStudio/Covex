// Run offline with a production frontend build and the pinned SilverScript compiler.
// The direct Add Oracle paths, HTTP compilation and actual execution are separate gates.
import assert from 'node:assert/strict';
import {resolve,sep,join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {statSync,mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {chromium,firefox,webkit} from 'playwright';
import {schnorr} from '@noble/curves/secp256k1';
import {RULE_OPS,conditionFor} from '../src/lib/opcodeAuthoring.js';
import {paletteRuleInput} from '../src/lib/buildFunctions.js';
import {instructionNames} from './author-matrix.mjs';
import {registerHooks} from 'node:module';

// Read the application reference table with JSON import attributes in Node.
const hooks=registerHooks({resolve(id,context,next) {
  const resolved=next(id,context);
  return resolved.url.endsWith('.json') ? {...resolved,importAttributes:{type:'json'}} : resolved;
}});
const {opcodeLibrary}=await import('../src/lib/opcodeChoices.js');
const {resolveKaspaScript}=await import('../src/lib/opcodeScript.js');
hooks.deregister();
const root=resolve(process.env.FRONTEND_DIST||'dist');
const origin='https://covex.studio';
const work=mkdtempSync(join(tmpdir(),'covex-catalog-'));
const compiler=process.env.SILVERC_PATH;
const keys=Array.from({length:3},()=>Buffer.from(schnorr.getPublicKey(schnorr.utils.randomPrivateKey())).toString('hex'));
try {
 for(const engine of (process.env.ENGINES||'chromium firefox webkit').split(' ')) {
  const browser=await ({chromium,firefox,webkit})[engine].launch({executablePath:engine==='webkit'?process.env.WEBKIT_EXECUTABLE_PATH:undefined});
  try {
   const width=Number(process.env.WIDTH||1366);
   const page=await browser.newPage({viewport:{width,height:844},hasTouch:width<900,reducedMotion:'reduce',serviceWorkers:'block'});
   const errors=[];
   page.setDefaultTimeout(10000);
   page.on('pageerror',e=>errors.push(e.name));
   await page.routeWebSocket('**/*',ws=>ws.close());
   await page.route('**/*',route=>{
     const req=route.request(),u=new URL(req.url());
     if(req.method()!=='GET') { errors.push('Unexpected request '+req.method()); return route.abort(); }
     if(u.origin!==origin) return route.abort();
     if(u.pathname==='/api/status') return route.fulfill({json:{network:'mainnet',node_connected:false}});
     const file=resolve(root,'.'+(req.isNavigationRequest()?'/build/index.html':u.pathname));
     if(file.startsWith(root+sep)&&statSync(file,{throwIfNoEntry:false})?.isFile())return route.fulfill({path:file});
     return route.fulfill({status:404,json:{}});
   });
   const button=name=>page.getByRole('button',{name,exact:true});
   const argent=process.env.LANE==='argent';
   const editor=page.getByTestId(argent?'argent-editor':'build-editor-input');
   const author=page.locator('.op-author');
   const search=page.locator('.opcode-search input');
   await page.goto(origin+'/build');
   if(argent)await button('Argent').click();
   await editor.waitFor();
   async function select(row) {
     if(width<900 && !await page.locator('.bd-drawer').isVisible())await button('Opcodes').tap();
     await search.fill('0x'+row.hex);
     await button('Inspect '+row.name+' (0x'+row.hex+')').press('Enter');
   }
   async function insert() {
     await button('Insert into terminal').click();
     const text=await editor.inputValue();
     assert(text);
     await editor.press('Control+z');
     assert.equal(await editor.inputValue(),'');
     return text;
   }
   if (process.env.LANE!=='raw') for(const [id,names] of Object.entries(RULE_OPS)){
     console.log(engine,width,id);
     const rule=conditionFor(id);
     await select(opcodeLibrary.find(r=>r.name===names[0]));
     const condition=author.getByLabel('Condition',{exact:true});
     if(await condition.count()) await condition.selectOption(id);
     const values={...paletteRuleInput(rule),score:'550000000',ms:'1800000000000',age:'864000'};
     for(const [i,f] of (rule.fields||[]).entries()){
       if(values[f.id]!==undefined)await author.locator('input').nth(i).fill(values[f.id]);
     }
     for(const [i] of (rule.ctor||[]).entries())await author.locator('textarea').nth(i).fill(keys[i]);
     const preview=await author.locator('pre[aria-label="Resulting source"]').textContent();
     const source=await insert();
     assert.equal(source,preview,id);
     const path=argent?'Guard.ag':'source.sil';
     writeFileSync(join(work,path),source);
     if(argent)execFileSync(process.env.ARGENTC_PATH,['build',path,'--out','generated'],{cwd:work,timeout:5000});
     const json=JSON.parse(execFileSync(compiler,[argent?'generated/sil/Guard.sil':path,'--stdout'],{cwd:work,timeout:5000}));
     const emitted=instructionNames(Object.values(json.contracts)[0].compiled.bytecode);
     for(const name of names)assert(emitted.includes(name),id+' missing '+name);
   }
   if(argent){
     if(width<900)await button('Opcodes').tap();
     await search.clear();
     await button('Add Oracle').click();
     await author.getByLabel('Spending public key').fill(keys[0]);
     await author.getByLabel('Event ID').fill('shipment');
     await author.getByLabel('Expected outcome').fill('delivered');
     await author.getByLabel('Provider 1 public key').fill(keys[1]);
     const source=await insert();
     assert(source.includes('emits none')&&source.includes('require(checkMsgSig('));
     writeFileSync(join(work,'Guard.ag'),source);
     execFileSync(process.env.ARGENTC_PATH,['build','Guard.ag','--out','generated'],{cwd:work,timeout:5000});
     const json=JSON.parse(execFileSync(compiler,['generated/sil/Guard.sil','--stdout'],{cwd:work,timeout:5000}));
     const emitted=instructionNames(Object.values(json.contracts)[0].compiled.bytecode);
     for(const op of ['OpCheckSig','OpCheckSigFromStack','OpAuthOutputCount'])assert(emitted.includes(op));
   }
   if(!argent && process.env.LANE!=='silver'){
    await button('Raw script').click();
    for(const row of opcodeLibrary){
     console.log(engine,width,'0x'+row.hex);
     await select(row);
     if(row.name==='OpCheckSigFromStack'){
       await author.getByLabel('Spending public key').fill(keys[0]);
       await author.getByLabel('Event ID').fill('shipment');
       await author.getByLabel('Expected outcome').fill('delivered');
       await author.getByLabel('Provider 1 public key').fill(keys[1]);
       const source=await insert();
       assert(source.includes('OpCheckSigFromStack OpVerify'));
       assert(resolveKaspaScript(source).ok);
       continue;
     }
     if(!row.fragment || row.gate==='Trap'){
       assert.equal(await page.locator('.oa-raw').count(),0);
       await page.locator('.desk-opcode-notes code').first().waitFor();
       assert.equal(await editor.inputValue(),'');
       continue;
     }
     const n=row.byte;
     const payload=n>0&&n<=78?'ab'.repeat(n<=75?n:n===76?76:256):'';
     if(payload){
       assert(await button('Insert into terminal').isDisabled());
       await page.getByLabel('Data in hex',{exact:true}).fill(payload);
     }
     const hex=row.hex+({76:'4c',77:'0001',78:'00010000'}[n]||'')+payload;
     assert.equal(await page.locator('pre[aria-label="Instruction bytes"]').textContent(),hex);
     assert.equal(resolveKaspaScript(await insert()).hex,hex,row.name);
    }
   }
   assert.deepEqual(errors,[]);
   console.log(engine,width,'catalogue passed',process.env.LANE||'both');
  } finally {await browser.close();}
 }
} finally {rmSync(work,{recursive:true,force:true});}
