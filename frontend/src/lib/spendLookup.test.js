import {describe,it,expect,vi} from 'vitest';
import {argument,destinationLock,inspectRedeem,lookupSpend,guidedPlan} from './spendLookup.js';
import {prepareCosignPlan} from './platform/advancedSpend.js';
import {addressFromScriptHex} from '../wallet/core/txReview.js';
import {needsCovenantBinding} from './claim/genesisPlan.js';
import {transferSpend,receiveSpend} from './spendTransfer.js';
import {parseSpendPackage,serializeSpendPackage} from './spendPackage.js';

const txid='42'.repeat(32), cid='a3'.repeat(32),key='2a'.repeat(32);
const redeem='20'+key+'ac';
const {script,address}=inspectRedeem(redeem);
const row={address,outpoint:{transactionId:txid,index:2},utxoEntry:{amount:'100000000',blockDaaScore:'100',covenantId:cid,
  scriptPublicKey:{version:0,scriptPublicKey:script},isCoinbase:false}};
const opts={reference:txid+':2',redeem};
const mock=(rows=[row])=>vi.fn(async path=>({ok:true,json:async()=>path.includes('/covenants/')?
  {covenant:{tx_id:txid,outpoint_index:2,redeem_script_hex:redeem,covenant_id:cid}}:
  path.includes('/transactions/')?{transaction_id:txid,outputs:[{index:2,script_public_key:script,amount:'100000000'}]}:rows}));
const fields={to:addressFromScriptHex(redeem),amount:'97200000',budget:'60',sequence:'1',lockTime:'0',args:[{type:'signature',value:key}]};
describe('Build Spend',()=>{
  it.each([opts,{reference:address},{redeem},{reference:cid},{reference:txid+':2'}])('checks unspent public reference %o',async input=>{
    const fetchImpl=mock();
    const [coin]=await lookupSpend({...input,fetchImpl});
    expect(coin).toMatchObject({txid,index:2,covenant_id:cid,script,daa:'100',sompi:'100000000'});
    expect(fetchImpl.mock.calls.every(([path])=>!path.includes(redeem))).toBe(true);
  });
  it('round trips a source-free public record, constructs an exact authorized signer request', async()=>{
    const record=parseSpendPackage(serializeSpendPackage({network:'mainnet',redeem_hex:redeem,txid,index:2,covenant_id:cid}));
    const [coin]=await lookupSpend({...opts,record,fetchImpl:mock()});
    const plan=guidedPlan(coin,fields);
    const result=prepareCosignPlan({plan,xonly:key,address:fields.to});
    expect(result.request.options.signInputs).toHaveLength(1);
    expect(result.shape.fee).toBe(2800000n);
    expect(result.read.u.tx.inputs[0].sequence).toBe('1');
    expect(result.shape.outputs[0].address).toBe(fields.to);
    expect(result.body).toBeNull();
    expect(prepareCosignPlan({plan:result.partial}).read.id).toBe(result.read.id);
    expect(()=>guidedPlan(coin,{...fields,amount:'100000001'})).toThrow();
    expect(()=>prepareCosignPlan({plan:guidedPlan(coin,{...fields,amount:'99999999'})})).toThrow();
  });
  it('rejects missing, duplicate, stale and mismatched UTXOs',async()=>{
    for(const rows of [[],[row,row],[{...row,address:'other'}],[{...row,utxoEntry:{...row.utxoEntry,amount:42}}]]){
      await expect(lookupSpend({...opts,fetchImpl:mock(rows)})).rejects.toThrow();
    }
    for(const input of [{record:{network:'testnet'}},{record:{sompi:'2'}},{record:{covenant_id:null}},{redeem:'51'},{reference:txid+':3'}]){
      await expect(lookupSpend({...opts,...input,fetchImpl:mock()})).rejects.toThrow();
    }
    expect(()=>destinationLock('kaspa:wrong')).toThrow();
  });
  it('reads instruction boundaries for binding and preserves script numbers',()=>{
    for(const byte of ['cb','cc','cf','d0','d1','d2','d3','d5','d6']){
      expect(needsCovenantBinding({redeemHex:'00'+byte})).toBe(true);
      expect(needsCovenantBinding({redeemHex:'01'+byte+'51'})).toBe(false);
    }
    expect(argument({type:'integer',value:'-128'})).toBe('8080');
    expect(argument({type:'boolean',value:'false'})).toBe('');
    expect(()=>argument({type:'bytes',value:'1'})).toThrow();
    expect(()=>argument({type:'signature',value:'aa'})).toThrow();
  });
  it('enforces account scope and single use without persistence',()=>{
    let t=transferSpend('mock','A');
    expect(receiveSpend(t,'B')).toBe('');
    expect(receiveSpend(t,'A')).toBe('');
    t=transferSpend('mock','A');
    expect(receiveSpend(t,'A')).toBe('mock');
    expect(receiveSpend(t,'A')).toBe('');
  });
});
