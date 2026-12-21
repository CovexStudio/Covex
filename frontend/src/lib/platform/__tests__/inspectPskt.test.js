import { expect, it } from 'vitest';
import { inspectPskt } from '../inspectPskt.js';
import { readSpendPlan } from '../spendImport.js';

const plan='{"global":{"version":2,"txVersion":1,"inputCount":1},"inputs":[{"sequence":18446744073709551615,"partialSigs":{"A":"opaque"}}],"outputs":[{"amount":17,"covenant":{"authorizingInput":0}}],"proprietaries":{"custom":"retained"}}';
const pack=s=>'PSKB'+Buffer.from(s).toString('hex');
it.each([['pskt','  '+plan+'\n',1],['pskt','{"state":"Signer","payload":'+plan+'}',1],['pskb',pack('['+plan+','+plan+']'),2]])('preserves %s without importing a spend',async(ext,text,n)=>{
  const result=await inspectPskt(new File([text],'test.'+ext));
  expect(await result.original.text()).toBe(text);
  expect(result.summary).toHaveLength(n);
  expect(result.summary[0].inputs[0]).toMatchObject({sequence:'18446744073709551615',computeBudget:'absent',partialSignatureEntries:1});
  expect(result.summary[0].outputs[0]).toEqual({sompi:'17',authorizingInput:'0'});
  expect(JSON.stringify(result.summary)).not.toContain('opaque');
  expect(()=>readSpendPlan(text)).toThrow(ext==='pskb'?/PSKT/:/exact integer/);
  expect(()=>readSpendPlan(text.replace('18446744073709551615','1'))).toThrow(/PSKT/);
});
it.each([['pskb','PSKB0'],['pskb',pack('[]')],['pskt',plan.replace('15,','16,')],['pskt',plan.replace('17','17.1')],['pskt',plan.replace('17','17,"amount":3')],['pskt',plan.replace('Count":1','Count":2')]])('rejects invalid %s',async(ext,text)=>{
  await expect(inspectPskt(new File([text],'test.'+ext))).rejects.toThrow();
});
const inner=JSON.stringify({
  global:{version:2,txVersion:1,fallbackLockTime:110,inputsModifiable:false,outputsModifiable:false,inputCount:1,
    outputCount:1,xpubs:{},proprietaries:{},payload:'0001ff'},
  inputs:[{previousOutpoint:{transactionId:'cc'.repeat(32),index:1},sequence:12,computeBudget:60,partialSigs:{},
    utxoEntry:{amount:50,scriptPublicKey:'000051'},sighashType:1,proprietaries:{}}],
  outputs:[{amount:45,scriptPublicKey:'000051',proprietaries:{},covenant:{authorizingInput:0,covenantId:'ab'.repeat(32)}}],
  unknowns:{opaque:'[ } ]\\n',note:'行'}
},null,2).replace('"sequence": 12','"sequence": 18446744073709551615');
const read=(text,ext='pskt')=>inspectPskt(new File([text],'external.'+ext));
it('preserves every inner JSON token in the single PSKT v2 bundle envelope',async()=>{
  const source=await read(inner);
  const file=await source.envelope.file.text();
  expect(file).toBe(pack('['+inner+']'));
  const opened=await read(file,'pskb');
  expect(await opened.envelope.file.text()).toBe(inner);
  expect(opened.summary).toEqual(source.summary);
});
it('keeps roles, multiple transactions, missing budgets and oversized exports inspection only',async()=>{
  for(const result of [
    await read('{"state":"Signer","payload":'+inner+'}'),
    await read(pack('['+inner+','+inner+']'),'pskb'),
    await read(inner.replace('computeBudget','other')),
    await read(inner.replace('行','x'.repeat(270000))),
  ])expect(result.envelope).toBeNull();
});
