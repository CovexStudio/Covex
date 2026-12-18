import { describe,it,expect } from 'vitest';
import { schnorr } from '@noble/curves/secp256k1';
import { bytesToHex } from '@noble/hashes/utils';
import { example } from './logicProject.js';
import { terms, receipts, mergeApprovals, readAgreement, encodeAgreement } from './projectAgreement.js';
import { signMessageWithKey } from '../wallet/core/signMessage.js';

function setup(){
  const network='mainnet';
  const p=example('vault',network);
  const keys=p.actors.map(()=>schnorr.utils.randomPrivateKey());
  p.actors.forEach((a,i)=>{a.publicKey=bytesToHex(schnorr.getPublicKey(keys[i]));});
  const t=terms(p,network,'1.20000001','af'.repeat(32));
  const approvals=keys.map((k,i)=>({key:p.actors[i].publicKey,signature:signMessageWithKey(t.message,k)}));
  return {p,t,approvals,network};
}
describe('Local proposal exchange with isolated participants',()=>{
  it('combines only independently valid receipts and round-trips the amount in sompi',()=>{
    const {t,approvals,network}=setup();
    expect(t.amount).toBe('1.20000001');
    const copy=readAgreement(encodeAgreement(t,approvals.slice(0,2)),network);
    expect(copy.proposal.digest).toBe(t.digest);
    expect(mergeApprovals(copy.proposal,copy.proofs,approvals)).toEqual(approvals);
  });
  it('rejects alterations to the amount, signers, network, signatures, round and conditions',()=>{
    const {t,approvals,network,p}=setup();
    for(const delta of [{amount:'2.00000000'},{round:'03'.repeat(32)},{version:2}]){
      expect(()=>readAgreement(JSON.stringify({...JSON.parse(encodeAgreement(t,approvals)),...delta}),network)).toThrow();
    }
    expect(()=>readAgreement(encodeAgreement(t,[]),'testnet-12')).toThrow();
    expect(()=>receipts(t,[approvals[0],approvals[0]])).toThrow();
    expect(()=>receipts(t,[{...approvals[0],signature:approvals[1].signature}])).toThrow();
    p.paths[1].rules[0].value='800000000';
    expect(()=>receipts(terms(p,network,t.amount,t.round),approvals)).toThrow();
    expect(()=>terms(p,network,'0.123456789',t.round)).toThrow();
  });
});
