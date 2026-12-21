// Isolated Spend rehearsal. The parent harness blocks every non-local request.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { blake2b } from '@noble/hashes/blake2b';
import { encodeKaspaAddress,ADDRESS_VERSION } from '../src/lib/multiparty/kaspaAddress.js';
export async function verifySpend({page,engine,shot,settle,widths,address}) {
  const txid='42'.repeat(32), cid='a3'.repeat(32), key='2a'.repeat(32);
  let rows, checks=0,stale=false;
  await page.route('**/api/address/*/utxos',r=>r.fulfill({json:stale?[]:rows}));
  await page.route('**/api/covenant/broadcast',r=>{
    const body=r.request().postDataJSON();
    assert.equal(body.check_only,true);
    assert.equal(body.transaction.inputs[0].previousOutpoint.transactionId,txid);
    checks++;
    return r.fulfill({json:{checked:true,may_submit:true,submitted:false,accepted:false}});
  });
  const button=name=>page.getByRole('button',{name,exact:true});
  await page.locator('#build-desk .build-spend-link').click();
  const work=page.locator('.sp-work');
  await work.getByText('Transaction',{exact:true}).waitFor();
  async function inspect(label){
    for(const width of widths) {
      await page.setViewportSize({width,height:width===568?320:width<600?844:960});
      await settle();
      const clipped=await work.evaluate(w=>[w,...w.querySelectorAll('h1,h2,code,button,label')].filter(e=>e.clientWidth && e.scrollWidth>e.clientWidth+2 && !e.classList.contains('sp-file')).map(e=>e.tagName));
      assert.deepEqual(clipped,[],engine+' '+label+' '+width+' '+clipped);
      const cutHints=await work.locator('input[placeholder]').evaluateAll(inputs=>inputs.filter(input=>{
        const style=getComputedStyle(input);
        const context=document.createElement('canvas').getContext('2d');
        context.font=style.fontSize+' '+style.fontFamily;
        return context.measureText(input.placeholder).width>input.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight);
      }).map(input=>input.placeholder));
      assert.deepEqual(cutHints,[],engine+' '+label+' '+width+' clipped hint');
      if(label==='empty' && width<=780) {
        const choices=await work.locator('.sp-choices > *').evaluateAll(nodes=>nodes.map(el=>{
          const {x,y,width,height}=el.getBoundingClientRect();
          return {x,y,width,height};
        }));
        assert.equal(choices.length,3);
        assert(choices.every(b=>b.height>=44 && b.height===choices[0].height && b.y===choices[0].y
          && Math.abs(b.width-choices[0].width)<1),engine+' balanced Spend actions at '+width);
        const resume=work.getByRole('link',{name:'Resume a signed or partial spend'});
        await resume.evaluate(el=>el.scrollIntoView({block:'center'}));
        await resume.click({trial:true});
        assert((await resume.boundingBox()).height>=44);
        await work.evaluate(el=>el.closest('.ide-picker-stage').scrollTo(0,0));
      }
      if([320,390,1440].includes(width))await shot('spend-'+label+'-'+width);
    }
  }
  async function choose(hex) {
    const digest=blake2b(Buffer.from(hex,'hex'),{dkLen:32});
    const addr=encodeKaspaAddress(digest,{version:ADDRESS_VERSION.SCRIPT_HASH});
    rows=[{address:addr,outpoint:{transactionId:txid,index:2},utxoEntry:{amount:'100000000',blockDaaScore:'100',covenantId:cid,scriptPublicKey:{version:0,scriptPublicKey:'aa20'+Buffer.from(digest).toString('hex')+'87'},isCoinbase:false}}];
    await work.getByLabel('Public reference').fill(txid+':2');
    await work.getByLabel('Redeem script in hex').fill(hex);
    await button('Find unspent outputs').click();
    await work.getByLabel('Mainnet address').fill(address);
    await work.getByLabel('Output in sompi').fill('97200000');
  }
  await inspect('empty');
  await choose('51');
  await button('Review transaction').click();
  await button('Check with engine').click();
  await button('Review submission').waitFor();
  await button('Review submission').click();
  await page.getByRole('dialog').getByText('Cancel').click();
  assert.equal(checks,1);
  await button('Back to inputs').click();
  await choose('20'+key+'ac');
  await inspect('guided');
  await button('Edit as plan').click();
  const raw=work.getByRole('textbox');
  const bytes=await raw.inputValue();
  const plan=JSON.parse(bytes);
  const external='{"global":{"version":2,"txVersion":1},"inputs":[{"sequence":18446744073709551615}],"outputs":[{"amount":43}],"proprietaries":{"test":"opaque"}}';
  for (const [name,text] of [['file.pskt',external+'\n'],['file.pskb','PSKB'+Buffer.from('['+external+','+external+']').toString('hex')]]) {
    const buffer=Buffer.from(text);
    await work.locator('input[type=file]').setInputFiles({name,buffer,mimeType:'application/octet-stream'});
    const summary=work.getByLabel('Reported transaction fields');
    await summary.waitFor();
    assert.equal(JSON.parse(await summary.innerText()).length,name.endsWith('pskb')?2:1);
    assert((await summary.innerText()).includes('18446744073709551615'));
    assert(!(await summary.innerText()).includes('opaque'));
    assert.equal(await button('Review transaction').count(),0);
    assert.equal(await button('Continue to Co-sign').count(),0);
    await work.getByText(createHash('sha256').update(buffer).digest('hex')).waitFor();
    const [download]=await Promise.all([page.waitForEvent('download'),button('Save original file').click()]);
    assert.deepEqual(await readFile(await download.path()),buffer);
    await shot('inspect-'+name.slice(-4));
    await button('Return to Spend').click();
    assert.equal(await raw.inputValue(),bytes);
  }
  const native=JSON.stringify({
    global:{version:2,txVersion:1,fallbackLockTime:110,inputsModifiable:false,outputsModifiable:false,
      inputCount:1,outputCount:1,xpubs:{},proprietaries:{},payload:'0001ff'},
    inputs:[{previousOutpoint:{transactionId:txid,index:2},sequence:1,computeBudget:60,sighashType:1,
      utxoEntry:{amount:50,scriptPublicKey:'000051',covenantId:cid,isCoinbase:false,blockDaaScore:0},
      partialSigs:{},proprietaries:{},bip32Derivations:{},redeemScript:null,finalScriptSig:null}],
    outputs:[{amount:45,scriptPublicKey:'000051',covenant:{authorizingInput:0,covenantId:cid},proprietaries:{},bip32Derivations:{},redeemScript:null}],
  }).replace('"sequence":1','"sequence":18446744073709551615');
  for(const hex of [true,false]){
    const data=hex?'PSKT'+Buffer.from(native).toString('hex'):native;
    await work.locator('input[type=file]').setInputFiles({name:'input.pskt',buffer:Buffer.from(data),mimeType:'application/octet-stream'});
    const [item]=JSON.parse(await work.getByLabel('Reported transaction fields').innerText());
    assert.deepEqual(item.inputs[0].previousOutpoint,{transactionId:txid,index:'2'});
    assert.equal(item.inputs[0].sequence,'18446744073709551615');
    assert.equal(item.outputs[0].covenantId,cid);
    assert.equal(item.totals.differenceSompi,'5');
    assert.equal(await button('Review transaction').count(),0);
    await work.getByText('Change file wrapper',{exact:true}).click();
    const [download]=await Promise.all([page.waitForEvent('download'),button(hex?'Extract PSKT JSON':'Save PSKT hex').click()]);
    assert.equal(await readFile(await download.path(),'utf8'),hex?native:'PSKT'+Buffer.from(native).toString('hex'));
    if(hex)await inspect('pskt-hex');
    await button('Return to Spend').click();
    assert.equal(await raw.inputValue(),bytes);
  }
  for(const [text,reason] of [
    [native.replace(',"finalScriptSig":null',''),/finalScriptSig/],
    [native.replace('"partialSigs":{}','"partialSigs":{"unverified":"opaque"}'),/partial signature map/],
  ]){
    await work.locator('input[type=file]').setInputFiles({name:'incomplete.pskt',buffer:Buffer.from(text),mimeType:'application/octet-stream'});
    await work.getByRole('status').filter({hasText:reason}).waitFor();
    assert.equal(await work.getByText('Change file wrapper',{exact:true}).count(),0);
    assert.equal(await button('Review transaction').count(),0);
    const [download]=await Promise.all([page.waitForEvent('download'),button('Save original file').click()]);
    assert.equal(await readFile(await download.path(),'utf8'),text);
    await button('Return to Spend').click();
    assert.equal(await raw.inputValue(),bytes);
  }
  const ambiguous=native.replace('"computeBudget":60','"computeBudget":60,"compute_budget":9');
  await work.locator('input[type=file]').setInputFiles({name:'ambiguous.pskt',buffer:Buffer.from(ambiguous),mimeType:'application/octet-stream'});
  await work.getByRole('alert').filter({hasText:/ambiguous PSKT/}).waitFor();
  assert.equal(await work.getByLabel('Reported transaction fields').count(),0);
  assert.equal(await raw.inputValue(),bytes);
  assert.deepEqual(plan.inputs[0].unlocking_args,[{signer:key,param:'signature'}]);
  await button('Review transaction').click();
  await button('Continue to Co-sign').waitFor();
  await inspect('review');
  stale=true;
  await button('Continue to Co-sign').click();
  await work.getByText(/Could not match input/).waitFor();
  stale=false;
  await button('Continue to Co-sign').click();
  await page.getByRole('region',{name:'What this spend does'}).waitFor();
  await page.getByRole('heading',{name:'Review this spend'}).waitFor();
  assert(await page.getByRole('region',{name:'What this spend does'}).getByText(/Spend ID/).isVisible());
  assert.equal(await page.locator('.cosign-page a[download]').count(),1);
  await shot('cosign-review');
  assert.equal(new URL(page.url()).pathname,'/cosign');
  assert.equal(new URL(page.url()).hash,'');
  assert.equal(await page.evaluate(tx=>JSON.stringify([history.state,sessionStorage,localStorage]).includes(tx),txid),false);
  assert.equal(checks,1);
  assert.equal(await page.evaluate(()=>window.faults),0);
  console.log(engine,'Spend and Co-sign,',widths.length,'widths, no submission, plan',createHash('sha256').update(bytes).digest('hex').slice(0,12));
}
