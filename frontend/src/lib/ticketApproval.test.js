import { describe,expect,it,vi } from 'vitest';
import { schnorr } from '@noble/curves/secp256k1';
import { encodeKaspaAddress } from './multiparty/kaspaAddress.js';
import { reviewTicket,ticketSummary } from './ticketApproval.js';
import { signPsktWithKey } from '../wallet/ext/signPskt.js';
import { requestPlanSignature } from './signingRequest.js';
import { signaturesFromWallet } from './poolBuy.js';
import * as lucky from './luckyKaspian.js';
import * as luckyPlan from './luckyPlan.js';
import * as ten from './ticket10.js';
import * as tenPlan from './ticket10Plan.js';

function setup(useTen=false,walletId='Covex',userAgent='Mobile Safari') {
  const script=useTen?ten:lucky;
  const planner=useTen?tenPlan:luckyPlan;
  const key=schnorr.utils.randomPrivateKey(), pub=schnorr.getPublicKey(key);
  const payer=encodeKaspaAddress(pub);
  const terms=script.termsFrom(pub,pub,script.blake2b256('synthetic'),565768305n);
  const board=script.emptyBoard();
  const price=script.TICKET_SOMPI;
  const plan=planner.planTicket10Buy({board,terms,buyerAddress:payer,secretHash:script.blake2b256('fixture'),
    covenant:{txid:'ab'.repeat(32),index:0,amount:200000000n,scriptHex:planner.kitAddress(planner.publicKit(terms,board)).scriptHex},
    utxos:[{txid:'cd'.repeat(32),index:1,amountSompi:String(price+100000000n)}]});
  const run=Object.assign(new AbortController(),{count:1,position:1,payer,walletId});
  const provider={isCovex:true,signPskt:vi.fn(req=>signPsktWithKey({...req,privateKey:key}).signedJson)};
  const wallet={address:payer,activeWalletId:walletId,appNetwork:'mainnet',canSignCovenant:true,
    prepareWalletWindow:vi.fn(()=>true),
    signTransactionInputs:vi.fn((tx,indexes,_,signal)=>requestPlanSignature(provider,tx,indexes.map(index=>({index,sighashType:1})),{},()=>true,signal))};
  const screens=[];
  const request=()=>reviewTicket({run,plan,price,show:s=>screens.push(s),readWallet:()=>wallet,host:{navigator:{userAgent}}});
  return {run,plan,price,wallet,screens,provider,request};
}
describe('In-page ticket approval',()=>{
  it.each([false,true])('presents the exact buyer debit and waits for one explicit click (ten-seat %s)',async useTen=>{
    const {plan,price,request,provider,wallet,screens}=setup(useTen);
    const pending=request();
    expect(wallet.prepareWalletWindow).not.toHaveBeenCalled();
    expect(wallet.signTransactionInputs).not.toHaveBeenCalled();
    const [review]=screens;
    expect(review.phase).toBe('review');
    expect(review.summary).toEqual({payer:wallet.address,ticket:price,debit:price+plan.fee,fee:plan.fee,
      nextAddress:plan.nextAddress,back:plan.change,locked:price+200000000n});
    review.requestSignature();
    review.requestSignature();
    const signed=await pending;
    expect(signaturesFromWallet(signed,plan)).toHaveLength(1);
    expect(wallet.prepareWalletWindow).not.toHaveBeenCalled();
    expect(provider.signPskt).toHaveBeenCalledOnce();
    expect(screens[1]).toMatchObject({phase:'signing',hosted:false});
  });
  it.each(['Mobile Safari','Desktop'])('defers hosted mobile handoff, prepares the desktop window only after consent (%s)',async ua=>{
    const {request,screens,wallet}=setup(false,'CovexWeb',ua);
    const pending=request();
    expect(wallet.prepareWalletWindow).not.toHaveBeenCalled();
    screens[0].requestSignature();
    await pending;
    expect(wallet.prepareWalletWindow).toHaveBeenCalledTimes(ua==='Desktop'?1:0);
    expect(screens[1].hosted).toBe(true);
  });
  it.each(['account','network','plan','provider','popup'])('does not request a signature after a change or failure in %s',async change=>{
    const {request,screens,wallet,plan}=setup(false,'CovexWeb','Desktop');
    const pending=request();
    if (change==='account') wallet.address='different';
    if (change==='network') wallet.networkMismatch={wallet:'testnet'};
    if (change==='plan') plan.inputs[1].transactionId='fa'.repeat(32);
    if (change==='provider') wallet.activeWalletId='Covex';
    if (change==='popup') wallet.prepareWalletWindow.mockReturnValue(false);
    screens[0].requestSignature();
    await expect(pending).rejects.toThrow();
    expect(wallet.signTransactionInputs).not.toHaveBeenCalled();
  });
  it('refuses changed change scripts, ticket amounts and payment input lists',()=>{
    const {plan,price,wallet}=setup();
    expect(()=>ticketSummary(plan,wallet.address,price+1n)).toThrow();
    expect(()=>ticketSummary({...plan,buyerIndexes:[0]},wallet.address,price)).toThrow();
    plan.outputs[1].scriptHex=plan.outputs[0].scriptHex;
    expect(()=>ticketSummary(plan,wallet.address,price)).toThrow();
  });
  it('does not reopen an expired review or send a late request',async()=>{
    vi.useFakeTimers();
    try {
      const {request,screens,wallet}=setup();
      const pending=expect(request()).rejects.toThrow(/expired/);
      await vi.advanceTimersByTimeAsync(120001);
      screens[0].requestSignature();
      await pending;
      expect(wallet.signTransactionInputs).not.toHaveBeenCalled();
    } finally {vi.useRealTimers();}
  });
  it('cancels the review and ignores later clicks',async()=>{
    const {run,request,screens,wallet}=setup();
    const pending=request();
    run.abort(new Error('Cancelled'));
    screens[0].requestSignature();
    await expect(pending).rejects.toThrow(/Cancelled/);
    expect(wallet.signTransactionInputs).not.toHaveBeenCalled();
  });
  it('stops a stalled signer and does not retry automatically',async()=>{
    vi.useFakeTimers();
    try {
      const {run,request,screens,wallet}=setup();
      wallet.signTransactionInputs.mockReturnValue(new Promise(()=>{}));
      const pending=expect(request()).rejects.toThrow(/signature expired/);
      screens[0].requestSignature();
      await vi.advanceTimersByTimeAsync(181001);
      await pending;
      expect(run.signal.aborted).toBe(true);
      expect(wallet.signTransactionInputs).toHaveBeenCalledOnce();
    } finally {vi.useRealTimers();}
  });
  it('detects an identity change while a signature is pending',async()=>{
    const {request,screens,wallet}=setup();
    const late=Promise.withResolvers();
    wallet.signTransactionInputs.mockReturnValue(late.promise);
    const pending=request();
    screens[0].requestSignature();
    await vi.waitFor(()=>expect(wallet.signTransactionInputs).toHaveBeenCalledOnce());
    wallet.address='other';
    late.resolve('late response');
    await expect(pending).rejects.toThrow(/changed/);
  });
});
