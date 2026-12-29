import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { schnorr } from '@noble/curves/secp256k1';
import { bytesToHex } from '@noble/hashes/utils';
import { commitmentHex } from './deployLocks.js';
import { redeemMultisig, redeemChannel, redeemTimedecay, redeemLeaf } from './composer/redeem.js';
import { fixtureRequest, lockWitness, postJointSpend, reviewJointSpend } from './lockSpend.js';
import { expectedP2shScriptHex, sigOpCount, hexToBytes } from './redeemer/covenantRedeemer.js';
import { spendPlanSighashHex } from './redeemer/spendSighash.js';
import { encodeKaspaAddress, spendPlan } from './redeemer/__tests__/walletSignerFixtures.js';
import { createPendingChain } from '../wallet/core/pendingChain.js';

vi.mock('./kasSigner.js', () => ({
  requireKaspaWasm: async () => {
    const sdk = await import('@onekeyfe/kaspa-wasm/kaspa.js');
    const file = fileURLToPath(new URL('../../node_modules/@onekeyfe/kaspa-wasm/kaspa_bg.wasm.bin', import.meta.url));
    sdk.initSync({ module: new Uint8Array(readFileSync(file)) });
    return sdk;
  },
}));

function setup(kind = 'multisig', branch = '') {
  const keys = [schnorr.utils.randomPrivateKey(), schnorr.utils.randomPrivateKey()];
  const pubkeys = keys.map(k => bytesToHex(schnorr.getPublicKey(k)));
  const lock = kind === 'multisig' ? redeemMultisig(pubkeys, 2)
    : kind === 'channel' ? redeemChannel({ p1:pubkeys[0], p2:pubkeys[1], lock_daa:200 })
      : redeemTimedecay({ pubkeys, reqNow:2, reqAfter:1, lock_daa:200 });
  const redeemHex = bytesToHex(lock);
  const plan = spendPlan({ kind_base:kind, branch, redeem_hex:redeemHex, lock_time:branch === 'after' ? 200 : 0,
    total:kind === 'multisig' ? 2 : null, sig_op_count:sigOpCount(kind,{ total:2 }) });
  const intent = { kind, branch, networkId:'mainnet', signerXonly:pubkeys[0], redeemHex,
    transactionId:plan.input.transaction_id, index:0, amountSompi:plan.input.amount_sompi, intendedDest:plan.destination_addr };
  const counted = kind === 'timedecay' ? { ...plan, total:2 } : plan;
  const digest = spendPlanSighashHex(counted,{ intendedDest:intent.intendedDest, payloadHex:plan.payload_hex });
  const prep = { success:true, session_id:'offline', spend_plan:plan, required_signers:pubkeys.map(xonly=>({xonly})), sighash:digest };
  const signatures = keys.map((k,i) => ({ signer_xonly:pubkeys[i], signature_hex:bytesToHex(schnorr.sign(digest,k)) }));
  const chain = createPendingChain();
  const reviewed = reviewJointSpend(prep,intent,chain);
  const receipt = { success:true, spend_tx_id:reviewed.txid };
  return { prep,intent,chain,reviewed,receipt,signatures };
}

describe('one-recipient joint spends', () => {
  it.each([['multisig','',2],['channel','close',2],['timedecay','now',2],['timedecay','after',1]])(
    'checks %s %s, exact quorum, payload and ID', async (kind,branch,count) => {
      const fixture=setup(kind,branch);
      const { prep,reviewed,receipt,signatures,chain }=fixture;
      expect(reviewed.required).toBe(count);
      const fetchImpl=vi.fn(async()=>Response.json(receipt));
      const submit=()=>postJointSpend(signatures.slice(0,count),{ ...fixture,fetchImpl });
      await expect(submit()).resolves.toEqual(receipt);
      expect(JSON.parse(fetchImpl.mock.calls[0][1].body).signatures.length).toBe(count);
      expect(fetchImpl).toHaveBeenCalledOnce();
      expect(() => chain.assertAvailable(reviewed.transaction.inputs)).toThrow();
      expect(prep.sighash).toBe(reviewed.digest);
    });
  it('refuses a sibling outpoint, another branch, foreign member, split, or altered payload before review', () => {
    const { prep,intent,chain }=setup();
    const wrong={ ...intent,index:1 };
    expect(() => reviewJointSpend(prep,wrong,chain)).toThrow();
    for (const edit of [{branch:'after'}, {payload_hex:''}, {sequence:999}, {lock_time:123}, {total:3}]) {
      const supplied={...prep,spend_plan:{...prep.spend_plan,...edit}};
      expect(() => reviewJointSpend(supplied,intent,chain)).toThrow();
    }
    expect(() => reviewJointSpend({...prep,required_signers:[]},intent,chain)).toThrow();
    expect(() => reviewJointSpend({...prep,split:{}},intent,chain)).toThrow();
  });
  it('rejects missing, invalid and reordered signatures, stale reviews and cancellation before the POST', async () => {
    const f=setup();
    const [a,b]=f.signatures;
    const fetchImpl=vi.fn();
    const submit=(s,extra={})=>postJointSpend(s,{...f,fetchImpl,...extra});
    for(const sigs of [[a],[b,a],[a,a],[a,{...b,signature_hex:a.signature_hex}]]) {
      await expect(submit(sigs)).rejects.toThrow();
    }
    await expect(submit([a,b],{reviewed:{...f.reviewed,session:'old'}})).rejects.toThrow();
    await expect(submit([a,b],{signal:globalThis.AbortSignal.abort()})).rejects.toThrow();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it.each(['lost','false','mismatch','alias','declined','duplicate'])('reserves the outpoint on a %s answer',async mode=>{
    const f=setup();
    const fetchImpl=vi.fn(async()=>{
      if(mode==='lost')throw new Error('dropped');
      if(mode==='declined')return Response.json({...f.receipt,accepted:false});
      if(mode==='duplicate')return Response.json({...f.receipt,duplicate:true});
      if(mode==='false')return Response.json({...f.receipt,success:false});
      return Response.json({...f.receipt,[mode==='alias'?'tx_id':'spend_tx_id']:'0'.repeat(64)});
    });
    const send=()=>postJointSpend(f.signatures,{...f,fetchImpl});
    await expect(send()).rejects.toMatchObject({outcomeUnknown:true,txid:f.reviewed.txid});
    await expect(send()).rejects.toThrow();
    expect(fetchImpl).toHaveBeenCalledOnce();
  });
  it('does not disclose a secret selected by the response',()=>{
    const preimage=bytesToHex(globalThis.crypto.getRandomValues(new Uint8Array(32)));
    const signerXonly=bytesToHex(schnorr.getPublicKey(schnorr.utils.randomPrivateKey()));
    const redeemHex=bytesToHex(redeemLeaf('hashlock',{hash32:commitmentHex(preimage),pubkey:signerXonly}));
    const intent={kind:'hashlock',signerXonly,redeemHex};
    expect(Boolean(lockWitness({needs_preimage:true},intent,preimage).preimage_hex)).toBe(true);
    expect(() => lockWitness({needs_preimage:true},{...intent,kind:'singlesig'},preimage)).toThrow();
    expect(() => lockWitness({needs_preimage:true},intent,preimage+'00')).toThrow();
    expect(lockWitness({needs_preimage:false},{kind:'htlc',branch:'refund'},preimage)).toEqual({});
  });
  it('accepts a trimmed exact amount from the testnet service and rejects conflicting amounts',async()=>{
    const script = setup().intent.redeemHex;
    const spk = expectedP2shScriptHex(hexToBytes(script));
    const reply = {success:true,deploy_tx_id:'a'.repeat(64),outpoint:'a'.repeat(64)+':0',locked_sompi:100000000,
      locked_kas_exact:'1',redeem_script_hex:script,p2sh_address:encodeKaspaAddress('kaspatest',8,hexToBytes(spk.slice(4,-2)))};
    const send=()=>fixtureRequest('deploy',{network:'testnet-12',use_dev_mode:true,stake_kas:'1.00000000'},
      { fetchImpl:async()=>Response.json(reply) });
    await expect(send()).resolves.toMatchObject({success:true});
    reply.locked_kas_exact='1.00000001';
    await expect(send()).rejects.toMatchObject({outcomeUnknown:true});
  });
  it('limits the fixture fallback to explicit testnet server wallets and whitelisted fields',async()=>{
    const id='a'.repeat(64);
    const fetchImpl=vi.fn(async()=>Response.json({success:true,spend_tx_id:id}));
    const send=changes=>fixtureRequest('spend',{ network:'testnet-12', use_dev_mode:true, ignored:true, ...changes },{fetchImpl});
    await expect(send({network:'mainnet'})).rejects.toThrow();
    await expect(send({network:'mainnet-2'})).rejects.toThrow();
    await expect(send({use_dev_mode:false})).rejects.toThrow();
    expect(fetchImpl).not.toHaveBeenCalled();
    await expect(send({})).resolves.toMatchObject({spend_tx_id:id});
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body)).toEqual({network:'testnet-12',use_dev_mode:true});
  });
});
