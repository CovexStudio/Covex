import { expect,it,vi } from 'vitest';
import { schnorr } from '@noble/curves/secp256k1';
import { encodeKaspaAddress } from './multiparty/kaspaAddress.js';
import { buildPartial, readPartial, slotDigest } from './platform/partialSpend.js';
import { activityAccount,deviceDrafts,loadActivity,readActivityBalance,readCreatorEvents } from './activityCenter.js';
import { apiUrl } from './apiBase.js';

const key=schnorr.utils.randomPrivateKey();
const address=encodeKaspaAddress(schnorr.getPublicKey(key));
const account=activityAccount({address,appNetwork:'mainnet'});
const {signer}=account;
const id='ab'.repeat(32);
const ok=data=>({ok:true,json:async()=>data});
const event={network:'mainnet',id:1,covenant_id:id,event_type:'deployed',timestamp:1800000000};

it('reads only a checksummed mainnet account and rejects altered signer hints',async()=>{
  expect(account.state).toBe('connected');
  for(const scope of [{},{address:'bad',appNetwork:'mainnet'},{address,appNetwork:'testnet'},{address,appNetwork:'mainnet',networkMismatch:true}]) {
    const fetchImpl=vi.fn();
    await expect(loadActivity('balance',activityAccount(scope),{fetchImpl})).rejects.toThrow();
    expect(fetchImpl).not.toHaveBeenCalled();
  }
  await expect(loadActivity('reviews',{...account,signer:id},{fetchImpl:vi.fn()})).rejects.toThrow();
});
it('preserves exact balances and distinguishes zero from unreadable data',()=>{
  const base={address,network:'mainnet'};
  expect(readActivityBalance({...base,balance:0},address)).toBe(0n);
  expect(readActivityBalance({...base,balance:'9007199254740993'},address)).toBe(9007199254740993n);
  for (const balance of [-1,1.1,null,Number.MAX_SAFE_INTEGER+1,'1e9']) {
    expect(()=>readActivityBalance({...base,balance},address)).toThrow();
  }
  expect(()=>readActivityBalance({...base,balance:1},'other')).toThrow();
});
it('rejects event feed errors, wrong addresses, networks, duplicate ids and invalid contract links',()=>{
  for(const data of [{address,events:[],error:'busy'},{address:'other',events:[]},{address,events:[event,event]},
    {address,events:[{...event,network:'testnet'}]},{address,events:[{...event,covenant_id:'../unsafe'}]}]){
    expect(()=>readCreatorEvents(data,address)).toThrow();
  }
  const events=[{...event,event_type:'__proto__',detail:'untrusted content'}];
  expect(readCreatorEvents({address,events},address)).toEqual([{id:1,contract:id,label:'Indexed activity',at:1800000000000}]);
});
it('uses scoped read-only queries and does not send wallet credentials',async()=>{
  const fetchImpl=vi.fn(async()=>ok({address,events:[event]}));
  const rows=await loadActivity('events',account,{fetchImpl});
  expect(rows).toHaveLength(1);
  const [url,opts]=fetchImpl.mock.calls[0];
  expect(url).toBe(apiUrl('/events?address='+encodeURIComponent(address)+'&network=mainnet&limit=8'));
  expect(opts).toMatchObject({credentials:'omit',cache:'no-store',redirect:'error'});
  expect(opts.body).toBeUndefined();
});
it('drops stale reads when the caller disconnects and bounds stalled reads',async()=>{
  const ctrl=new AbortController();
  const fetchImpl=()=>new Promise(()=>{});
  const pending=loadActivity('balance',account,{signal:ctrl.signal,fetchImpl});
  ctrl.abort(new Error('switched'));
  await expect(pending).rejects.toThrow(/switched/);
  vi.useFakeTimers();
  try{
    const done=expect(loadActivity('events',account,{fetchImpl})).rejects.toThrow(/timed out/);
    await vi.advanceTimersByTimeAsync(15001);
    await done;
  }finally{vi.useRealTimers();}
});
it('deduplicates device drafts and excludes funded content, sources and snapshots',()=>{
  const drafts=[{id,source:'local only'},{id,source:'duplicate'},{id:signer,source:'funded',funded_as:id}];
  const host={localStorage:{getItem:k=>k==='covex:studio-drafts'?JSON.stringify(drafts):null},
    sessionStorage:{getItem:k=>k==='covex.logic.v1.mainnet'?JSON.stringify({project:{network:'mainnet',schema:1},checksum:id}):null}};
  expect(deviceDrafts('mainnet',host)).toEqual({studio:1,logic:1});
  expect(deviceDrafts('testnet',host)).toEqual({studio:1,logic:0});
  expect(deviceDrafts('mainnet',{})).toEqual({studio:null,logic:null});
});
function partial(legacy=false) {
  const scriptPublicKey='000020'+signer+'ac';
  const old={version:0,inputs:[0,1].map(index=>({transactionId:id,index,sequence:'0',sigOpCount:1,
    signatureScript:'',utxo:{amount:'100000000',scriptPublicKey}})),outputs:[{value:'199000000',scriptPublicKey}]};
  const tx=legacy?old:{version:1,lockTime:'0',subnetworkId:'00'.repeat(20),gas:'0',payload:'',
    inputs:[0,1].map(index=>({transactionId:id,index,sequence:'0',sigOpCount:0,computeBudget:10,
      signatureScript:'',utxo:{amount:'100000000',scriptPublicKey,blockDaaScore:'5',isCoinbase:false,covenantId:null}})),
    outputs:[{value:'199000000',scriptPublicKey}]};
  const p=buildPartial({plan:{inputs:[]},funding:{coins:[{},{}]},madeBy:signer,request:{txJsonString:JSON.stringify(tx)}});
  const r=readPartial(p);
  p.sigs[0]=Buffer.from(schnorr.sign(slotDigest(r.u,r.slots[0],r.parsed),key)).toString('hex');
  return {...p,expires_ms:Date.now()+60000};
}
async function check(spend,signers=[signer]) {
  const data={ok:true,now_ms:Date.now(),spends:[{id:spend.id,signers}]};
  const fetchImpl=vi.fn(async url=>ok(url.includes('?')?data:{ok:true,spend}));
  return loadActivity('reviews',account,{fetchImpl});
}
it('offers a review only after checking the partial hash, signer, signature, expiry and missing slot',async()=>{
  const spend=partial();
  const result=await check(spend);
  expect(result).toEqual({incomplete:false,rows:[{id:spend.id,expiry:spend.expires_ms,optional:false,reminderKey:expect.stringMatching(/^[a-f0-9]{64}$/),href:'/cosign#slot.'+spend.id}]});
  expect((await check({...spend,expires_ms:1})).rows).toEqual([]);
  expect((await check(spend,[id])).incomplete).toBe(true);
  expect((await check({...spend,id})).incomplete).toBe(true);
  expect((await check({...spend,sigs:{0:'00'.repeat(64)}})).incomplete).toBe(true);
  const r=readPartial(spend);
  spend.sigs[1]=Buffer.from(schnorr.sign(slotDigest(r.u,r.slots[1],r.parsed),key)).toString('hex');
  expect((await check(spend)).rows).toEqual([]);
});

it('keeps content-verified but unsupported legacy requests out of actionable reviews',async()=>{
  const spend=partial(true);
  const result=await check(spend);
  expect(result.rows).toEqual([]);
  expect(result.incomplete).toBe(true);
  expect(result.unavailable).toEqual([spend.id]);
});
