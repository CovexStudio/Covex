// Test-only transaction factory. Reads one synthetic simnet outpoint on stdin.
// No provider, wallet storage, network submission or mainnet address handling.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import * as sdk from '@onekeyfe/kaspa-wasm/kaspa.js';
import { prepareCosignPlan } from '../src/lib/platform/advancedSpend.js';
import { genesisCovenantId } from '../src/lib/gamePlay.js';
import { p2shSpkHex, p2pkSpkHex } from '../src/lib/platform/codec.js';
import { push, scriptNum } from '../src/lib/platform/covenantKit.js';
import { transactionIdFor } from '../src/wallet/core/broadcast.js';
import { signPsktWithKey } from '../src/wallet/ext/signPskt.js';
import { signingRequestFile, importSignatureReply } from '../src/lib/platform/cosignExchange.js';

const seed=JSON.parse(readFileSync(0,'utf8'));
assert.equal(seed.network,'simnet');
assert.equal(seed.value,'5000000000');
sdk.initSync({module:readFileSync('node_modules/@onekeyfe/kaspa-wasm/kaspa_bg.wasm.bin')});
const key=n=>sha256(new TextEncoder().encode('simnet fixture '+n));
const pub=n=>bytesToHex(schnorr.getPublicKey(key(n)));
const script=hex=>p2shSpkHex(hexToBytes(hex));
const address=hex=>sdk.addressFromScriptPublicKey('0000'+hex,'simnet').toString();
const outputs=['484000000','490000000'].map((value_sompi,i)=>{
  const redeem_hex='016eb0'+p2pkSpkHex(pub(i));
  return {value_sompi,redeem_hex,script_public_key_hex:script(redeem_hex)};
});
const locks=outputs.map(({script_public_key_hex:lock,value_sompi},i)=>{
  const n=i?'51':'00';
  return '00cf'+n+'d588'+n+'c3'+bytesToHex(push(hexToBytes('0000'+lock)))+'88'+n+'c2'+bytesToHex(push(scriptNum(value_sompi)))+'9d';
}).join('');
const redeem='0164b000cb529d'+locks+'51';
const id=genesisCovenantId(seed.txid,seed.index,[[0,'977000000',script(redeem)]]);
const binding=i=>({covenant_id:id,authorizing_input:i});
const input=(transaction_id,index,value_sompi,redeem_hex)=>({
  previous_outpoint:{transaction_id,index},value_sompi,redeem_hex,compute_budget:60,sequence:'0',unlocking_args:[],
});
const txs=[];
function add(plan,roles=[]) {
  let result=prepareCosignPlan({plan});
  const replies=roles.map(n=>{
    const {signedJson}=signPsktWithKey({...signingRequestFile(result.read,pub(n)),privateKey:key(n)});
    return {signedJson,id:result.read.id};
  });
  for (const [i,n] of roles.entries()){
    const reopened=prepareCosignPlan({plan:structuredClone(result.partial)});
    const next=importSignatureReply(reopened.read,pub(n),JSON.stringify(replies[i]));
    result=prepareCosignPlan({plan:{...result.partial,sigs:next.sigs}});
  }
  assert.equal(result.body.check_only,true);
  const txid=transactionIdFor(result.body);
  txs.push({txid,tx:result.body.transaction,mass:result.shape.storage,outputs:plan.outputs.map(o=>address(o.script_public_key_hex))});
  return txid;
}
const genesis=add({inputs:[input(seed.txid,seed.index,seed.value,'51')],outputs:[
  {script_public_key_hex:script(redeem),value_sompi:'977000000',covenant:binding(0)},
  {script_public_key_hex:p2pkSpkHex(pub(2)),value_sompi:'4020000000'}]});
const split=add({inputs:[{...input(genesis,0,'977000000',redeem),covenant_id:id}],
  outputs:outputs.map(o=>({...o,covenant:binding(0)})),lock_time:'100'});
add({
  inputs:outputs.map((o,i)=>({...input(split,i,o.value_sompi,o.redeem_hex),covenant_id:id,unlocking_args:[{signer:pub(i)}]})),
  fee_inputs:[{previous_outpoint:{transaction_id:genesis,index:1},value_sompi:'4020000000',signer:pub(2),compute_budget:11,sequence:'0'}],
  outputs:[...outputs.map((o,i)=>({...o,covenant:binding(i)})),{script_public_key_hex:p2pkSpkHex(pub(2)),value_sompi:'4017000000'}],lock_time:'110',
},[0,2,1]);
console.log(JSON.stringify({id,txs}));
