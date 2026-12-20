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
