import {expect, it} from 'vitest';
import {fundedIdentity,verifiedRoot} from '../fundedWorkspace.js';
import {compileFacts} from '../../../lib/platform/workbench.js';

const facts=compileFacts({success:true,contract_name:'Sample',script_hex:'51'});
const entry={network:'mainnet',submission:'accepted',txid:'a'.repeat(64),index:0,sompi:'100000000'};
const coin={txid:entry.txid,index:0,daa:'1',script:facts.spk,amount:entry.sompi};
const cid='c'.repeat(64);

it('keeps acceptance separate from unspent and confirmed evidence',()=>{
  expect(fundedIdentity(entry)).toBe(entry.txid);
  expect(fundedIdentity({...entry,covenant_id:cid})).toBe(cid);
  for(const diff of [{draft:true},{simulated:true},{network:'testnet'},{txid:'0'.repeat(64)},{submission:'unresolved'},{index:-1}]){
    expect(fundedIdentity({...entry,...diff})).toBe('');
  }
  const read=coins=>verifiedRoot(entry,facts,{checked:true,coins});
  expect(read([coin])).toMatchObject({txid:entry.txid,index:0,covenant_id:''});
  expect(read([coin,coin])).toBeNull();
  expect(read([])).toBeNull();
  for(const edit of [{daa:'0'},{daa:null},{unspent:false},{reorged:true},{index:1},{script:'51'},{amount:'99999999'},{covenant_id:cid}])
    expect(read([{...coin,...edit}])).toBeNull();
});

it('requires a current matching UTXO before promoting a bound successor',()=>{
  const txid='d'.repeat(64);
  const current={tx_id:txid,index:1,unspent:true,covenant_id:cid,value_sompi:'99900000',daa_score:'7',observed:true,redeem_hex:'51'};
  const output={...coin,covenant_id:cid,index:1,txid,amount:current.value_sompi,daa:'7'};
  const read=(coins,edit)=>verifiedRoot({...entry,covenant_id:cid},facts,{checked:true,coins,coin:{...current,...edit}});
  expect(read([output])).toEqual({contract:'Sample',txid,index:1,covenant_id:cid});
  for(const edit of [{unspent:false},{observed:false},{redeem_hex:'52'},{index:2},{covenant_id:entry.txid}])
    expect(read([output],edit)).toBeNull();
  expect(read([])).toBeNull();
  expect(read([{...output,amount:'1'}])).toBeNull();
});
