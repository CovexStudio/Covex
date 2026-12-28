// No browser globals, wallet, signing keys or RPC. Observe the arguments
// handed to an in-process double and how the application handles its reply.
import assert from 'node:assert/strict';
import { networkInterfaces } from 'node:os';
import { sendWithProvider } from '../../frontend/src/lib/walletSendAdapters.js';

assert.deepEqual(Object.keys(networkInterfaces()), ['lo']);
assert.equal(typeof window, 'undefined');
globalThis.fetch=()=>{throw new Error('No requests allowed');};
const id='a1'.repeat(32);
const to='kaspa:qpesnkr4hedyj4qedmkpjf8k9pamfywfa249a7ehz05ekhhvw8vfjazlu3q6m';
const amounts=[123456789n, 9007199254740991n];
const replies={
  KasWare:JSON.stringify({id}),Kastle:id,Kasperia:id,OKX:{txId:id},InApp:{transaction_id:id},
};

async function inspect(name){
  const calls=[];
  const provider={sendKaspa:async(recipient,amount)=>{
    calls.push({destination:recipient,amount:String(amount),type:typeof amount});
    return replies[name];
  }};
  const results=[];
  for(const amount of amounts)results.push(await sendWithProvider(provider,name,to,amount));
  const blocked=[];
  for(const amount of [0n,-1n,9007199254740992n,...(name==='Kastle'?[19999999n]:[])]){
    try{await sendWithProvider(provider,name,to,amount);blocked.push(false);}
    catch{blocked.push(true);}
  }
  const afterInvalid=calls.length;
  let uncertain=false,attempts=0;
  try {
    await sendWithProvider({sendKaspa:async()=>{
      ++attempts;
      return {id,amount_sompi:'123456790'};
    }},name,to,amounts[0]);
  }catch(error){uncertain=error.outcomeUnknown===true;}
  const cancelled=[];
  for(const method of ['sendKaspa','sendTransaction','request']){
    const controller=new AbortController();
    const reason=new Error('Review withdrawn');
    controller.abort(reason);
    let contacted=false,stopped=false;
    try{
      await sendWithProvider({[method]:()=>{contacted=true;return id;}},name,to,amounts[0],{signal:controller.signal});
    }catch(error){stopped=error===reason;}
    cancelled.push({method,contacted,stopped});
  }
  return {positive:{calls,results},negative:{blocked,afterInvalid,uncertain,attempts,cancelled}};
}
const observed={};
for(const name of Object.keys(replies))observed['adapter:'+name]=await inspect(name);
process.stdout.write(JSON.stringify(observed));
