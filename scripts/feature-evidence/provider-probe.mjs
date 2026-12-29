// The real page provider, with only a local recording function behind it.
// No browser account, key material, signature, request or network access.
import assert from 'node:assert/strict';
import { networkInterfaces } from 'node:os';
import { createCovexProvider } from '../../frontend/src/wallet/ext/providerShape.js';

assert.deepEqual(Object.keys(networkInterfaces()), ['lo']);
assert.equal(typeof window, 'undefined');
globalThis.fetch=()=>{throw new Error('No requests allowed');};
const account='synthetic connected account';
const receive='synthetic receiving address';
const samples={
  kaspa_requestAccounts:['requestAccounts',[],[account]],
  kaspa_getBalance:['getBalance',[],{available:'123456789'}],
  getReceiveAddress:['getReceiveAddress',[],receive],
  kaspa_signMessage:['signMessage',['Review this example'],{reviewOnly:true}],
  kaspa_sendTransaction:['sendKaspa',[receive,123456789],{reviewOnly:true}],
  kaspa_signPskt:['signPskt',[{txJsonString:'{"inputs":[]}',options:{signInputs:[]}}],{reviewOnly:true}],
};
const output={};
for(const [id,[name,args,answer]] of Object.entries(samples)){
  const samplesForMethod=output['wallet:'+id]={};
  for(const mode of ['positive','negative']){
    const calls=[];
    const rejected=Error('Declined by fixture');
    const api=createCovexProvider(async(type,payload)=>{
      calls.push({type,payload});
      if(mode==='negative')throw rejected;
      return answer;
    });
    let outcome;
    try{outcome=await api[name](...args);}
    catch(error){if(error!==rejected)throw error;outcome='declined';}
    samplesForMethod[mode]={calls,outcome};
  }
}
process.stdout.write(JSON.stringify(output));
