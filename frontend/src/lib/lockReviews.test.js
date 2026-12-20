import { lookupRoomCoin, requireRoomReview, roomOutpoint, signRoom } from './roomSpend.js';
import { describe, expect, it, vi } from 'vitest';
import { schnorr } from '@noble/curves/secp256k1';
import { bytesToHex } from '@noble/hashes/utils';
import { privateClaimFile, readClaimFile, readPrivateClaim } from './studio/sealedBackup.js';
import { commitmentHex } from './deployLocks.js';
import { reviewJointSpend, postJointSpend } from './lockSpend.js';
import { checkClaimSecret, reviewWalletSpend, postSubmitSigned } from './p2shSubmit.js';
import { apiUrl } from './apiBase.js';
import { createPendingChain } from '../wallet/core/pendingChain.js';
import { intendedDeployRedeemHex } from './redeemer/intendedDeployRedeem.js';
import { buildMakerRedeem, randomPreimageHex } from './studio/makers.js';
import { signDigests, spendPlan, spendOpts } from './redeemer/__tests__/walletSignerFixtures.js';
import { spendPlanSighashHex } from './redeemer/spendSighash.js';

describe('Private sealed payment backup', () => {
  it('only exports a private copy and matches its public hash', async () => {
    const value = randomPreimageHex();
    const text = privateClaimFile(value);
    const copy = await readClaimFile(new Blob([text]),commitmentHex(value));
    expect(copy === value).toBe(true);
    expect(Object.keys(JSON.parse(text))).toEqual(['format','hash_hex','preimage_hex']);
    expect(() => readPrivateClaim(text,commitmentHex(randomPreimageHex()))).toThrow(/matching/);
    expect(() => readPrivateClaim(text.replace(value,randomPreimageHex()))).toThrow(/matching/);
    expect(() => readPrivateClaim(text.replace('{','{"key":true,'))).toThrow(/matching/);
    await expect(readClaimFile(new Blob([' '.repeat(513)]))).rejects.toThrow(/smaller/);
  });
  it('keeps parser details out of failures', () => {
    const x = randomPreimageHex();
    try { readPrivateClaim('{ "' + x); }
    catch (e) { expect(e.message.includes(x)).toBe(false);return; }
    throw Error('A truncated claim file was accepted.');
  });
});

function setup(maker='duo', branch='close') {
  const keys = [0,1].map(() => schnorr.utils.randomPrivateKey());
  const actors = keys.map(k=>bytesToHex(schnorr.getPublicKey(k)));
  const value = randomPreimageHex();
  const built = buildMakerRedeem({ maker, ownerXonly:actors[0],counterparty:actors[1],
    days:1,tipDaa:500000000,preimageHex:value,network:'mainnet' });
  const redeem = intendedDeployRedeemHex(built.redeem,actors[0]);
  const kind=built.redeem.kind;
  const claim=branch==='claim'||branch==='heir';
  const coop=branch==='close';
  const who = claim ? 1 : 0;
  const signer=actors[who];
  const plan=spendPlan({branch, kind_base:kind, redeem_hex:redeem,
    lock_time:branch==='refund'||branch==='heir'?built.lockDaa:0, sig_op_count:maker==='duo'?3:2});
  const intent=spendOpts({transactionId:plan.input.transaction_id,index:0,redeemHex:redeem,kind,branch,signerXonly:signer});
  const digest=spendPlanSighashHex(plan, {intendedDest:intent.intendedDest,payloadHex:plan.payload_hex});
  const prep={ success:true,session_id:'local',sighash:digest,spend_plan:plan,
    required_signers:(coop?actors:[signer]).map(xonly=>({xonly})) };
  const chain=createPendingChain({storage:null});
  const review = other => (coop?reviewJointSpend:reviewWalletSpend)(prep,{...intent, ...other},chain);
  const reviewed = review();
  const signatures=(coop?[0,1]:[who]).map(i=>({signer_xonly:actors[i],signature_hex:signDigests([digest],keys[i])[0].signature_hex}));
  const body={session_id:'local',signatures,...(coop?{}:{signature_hex:signatures[0].signature_hex})};
  if(branch==='claim')body.preimage_hex=value;
  const fetchImpl=vi.fn(async()=>Response.json({success:true,spend_tx_id:reviewed.txid}));
  const send = patch=>coop ? postJointSpend((patch||body).signatures,{prep,intent,reviewed,chain,fetchImpl}) : postSubmitSigned(apiUrl('/covenant/p2sh/submit-signed'),{...body,...patch},
    {prep,intent,reviewed,fetchImpl,chain});
  return { prep, body, send, actors, review, reviewed, value, redeem, fetchImpl };
}
describe('Lock-room branches and cooperative approval', () => {
  it.each([['duo','close'],['duo','refund'],['sealed','claim'],['sealed','refund'],['switch','owner'],['switch','heir']])(
    '%s %s validates a locally signed transaction and requires the same receipt', async (maker,branch)=>{
      const {send,reviewed,fetchImpl}=setup(maker,branch);
      expect((await send()).spend_tx_id).toBe(reviewed.txid);
      await expect(send()).rejects.toThrow(/in use|pending|reserved/);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    });
  it('checks both authorized wallets independently and commits to the same payment',()=>{
    const {actors,prep,review,reviewed}=setup();
    expect(reviewed.members).toEqual(actors);
    expect(review({signerXonly:actors[1]})).toEqual(reviewed);
    prep.required_signers[0].xonly=actors[1];
    expect(()=>review()).toThrow(/requested members/);
  });
  it('requires two distinct complete signatures for the exact transaction',async()=>{
    const {body,send,fetchImpl}=setup();
    const [a,b]=body.signatures;
    for (const signatures of [[a],[b,b],[a,b,a],[a,{...b,signature_hex:a.signature_hex}],[{...a,index:1},b]]) {
      await expect(send({signatures})).rejects.toThrow();
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it('checks a file before approval and once more before releasing its contents',async()=>{
    const {send,redeem,value,fetchImpl}=setup('sealed','claim');
    checkClaimSecret(redeem,value);
    expect(()=>checkClaimSecret(redeem+'51',value)).toThrow(/does not match/);
    await expect(send({preimage_hex:randomPreimageHex()})).rejects.toThrow(/does not match/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it('keeps secrets off the refund branch',async()=>{
    const {send,value,fetchImpl}=setup('sealed','refund');
    await expect(send({preimage_hex:value})).rejects.toThrow(/Remove/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('Lock-room review lifetime', () => {
  const id='10'.repeat(32);
  it('validates both transaction and output before lookup', async()=>{
    expect(roomOutpoint(id+':3',3)).toEqual({transactionId:id,index:3});
    for(const text of [id+'!',id+':garbage',id+':4294967296',id+':0:1']) expect(()=>roomOutpoint(text)).toThrow();
    expect(()=>roomOutpoint(id+':3',4)).toThrow();
    const row={tx_id:id,network:'mainnet',outpoint_index:3,redeem_script_hex:'51',redeem_kind:'timelock'};
    const lookup=extra=>lookupRoomCoin(id+':3',{fetchImpl:async()=>Response.json({...row,...extra})});
    expect((await lookup()).index).toBe(3);
    await expect(lookup({network:'testnet-10'})).rejects.toThrow(/mainnet/);
    await expect(lookup({outpoint_index:0})).rejects.toThrow(/mainnet/);
    await expect(lookup({tx_id:'12'.repeat(32)})).rejects.toThrow(/mainnet/);
  });
  it('refuses different locks, signers and expired or clock-shifted reviews',async()=>{
    const { actors,prep,reviewed,body }=setup();
    const plan=prep.spend_plan;
    const coin={networkId:'mainnet',transactionId:plan.input.transaction_id,index:0,kind:'channel',
      redeemKind:'channel:500864000',redeemHex:plan.redeem_hex};
    const intent={...coin,signerXonly:actors[0],intendedDest:plan.destination_addr,branch:'close'};
    const expires=Date.now()+540000;
    const draft={payer:'first',prep,intent,reviewed,cooperative:true,expires};
    const request={signal:new AbortController().signal,requireCurrent(){}};
    const run=(d,payer,signer,i,patch)=>signRoom({draft:d,coin,payer,signer,request,
      sign:async()=>({signatures:[{signature_hex:body.signatures[i].signature_hex}]}),...patch});
    for(const time of [expires,expires+1,expires-540001]) {
      expect(()=>requireRoomReview(draft,coin,'first',actors[0],undefined,time)).toThrow(/expired/);
    }
    await expect(run(draft,'second',actors[1],1)).rejects.toThrow(/account changed/);
    await expect(run(draft,'first',actors[0],0,{coin:{...coin,index:7}})).rejects.toThrow(/changed/);
    await expect(run(draft,'first',actors[0],1)).rejects.toThrow();
    const {partial}=await run(draft,'first',actors[0],0);
    await expect(run(partial,'first',actors[0],0)).rejects.toThrow(/other wallet/);
    const bad={...partial,first:{...partial.first,signature_hex:body.signatures[1].signature_hex}};
    const sign=vi.fn();
    await expect(run(bad,'second',actors[1],1,{sign})).rejects.toThrow();
    expect(sign).not.toHaveBeenCalled();
  });
});
