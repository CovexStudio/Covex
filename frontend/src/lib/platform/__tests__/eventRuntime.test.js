import { describe, expect, it, vi } from 'vitest';
import { createEventDispatch, prepareKeylessSpend } from '../eventDispatch.js';
import { createEventReviews } from '../eventReviews.js';
import { readEventHoldings, rootLockMatch } from '../eventCoins.js';

const tx = () => ({ network: 'mainnet', transaction: {outputs: [{value:'500000000'}]} });
describe('trusted event transaction review', () => {
  it('only submits an exact approval once, even on parallel callbacks', async () => {
    const submit = vi.fn(async () => 'ok');
    const transport = createEventDispatch({submit});
    const {signal} = new AbortController();
    const body = tx();
    transport.release(body,signal);
    body.transaction.outputs[0].value = '500000001';
    await expect(transport.send({body},signal)).rejects.toThrow(/approval/);
    const first = transport.send({body:tx()},signal);
    await expect(transport.send({body:tx()},signal)).rejects.toThrow(/approval/);
    expect(await first).toBe('ok');
    expect(submit.mock.calls.map(([request])=>request)).toEqual([{...tx(),check_only:true},tx()]);
  });
  it.each(['expiry','account','cancel','cleared','simulation'])('rejects a stale permit after %s', async mode => {
    const session = new AbortController();
    let time = 0;
    const submit = vi.fn(async () => { if(mode==='expiry') time += 120000; });
    const dispatch = createEventDispatch({submit,now:()=>time});
    dispatch.release({...tx(),check_only:mode==='simulation'},session.signal);
    if(mode==='cleared')dispatch.clear();
    if(mode==='cancel')session.abort();
    await expect(dispatch.send({body:tx()},mode==='account'?new AbortController().signal:session.signal)).rejects.toThrow();
    expect(submit.mock.calls.every(([request])=>request.check_only===true)).toBe(true);
  });
  it('ignores a delayed approval after cancellation and checks the clock on resume',async()=>{
    let sheet, time=0;
    const host=new EventTarget();
    const gate=createEventReviews(x=>{sheet=x;},{now:()=>time,host});
    gate.start();
    const first=gate.ask('transaction',{});
    const late=sheet.answer;
    await expect(gate.ask('transaction',{})).rejects.toThrow(/Finish/);
    gate.close();
    await expect(first).rejects.toThrow(/changed/);
    gate.start();
    const second=gate.ask('transaction',{});
    const execute=vi.fn();
    late(true,execute);
    expect(execute).not.toHaveBeenCalled();
    time=120000;
    host.dispatchEvent(new Event('pageshow'));
    await expect(second).rejects.toThrow(/expired/);
    expect(sheet).toBeNull();
    gate.close();
  });
});
describe('event holdings',()=>{
  const coin={txid:'aa'.repeat(32),index:1,unspent:true,covenant_id:'bb'.repeat(32),value:'9007199254740993'};
  const children={checked_at:200,complete:true,count:1,sompi:'200000000',coins:[{txid:'cc'.repeat(32),index:0,value:'200000000'}]};
  const read=(changes,at=200000)=>readEventHoldings({instances:[coin],children,...changes},at);
  it('retains exact amounts and expires incomplete observations',()=>{
    expect(read({}).value).toBe(9007199454740993n);
    expect(read({},245001).value).toBeNull();
  });
  it.each([{node_read:false},{truncated:true},{instances:[coin,coin]}, {children:null},
    {children:{...children,count:0}}, {children:{...children,sompi:'0'}}, {children:{...children,complete:false}},
    {instances:[{...coin,value:Number(coin.value)}]}])('does not present a partial total %j',change=>{
    expect(read(change)).toEqual({complete:false,value:null,coins:[]});
  });
});

it('matches only the exact accepted funding output regardless of index ordering',()=>{
  const root={txid:'aa'.repeat(32),index:1};
  const match={index:1,script_public_key:'ab'};
  const other={index:3,script_public_key:'cd'};
  const tx={transaction_id:root.txid,is_accepted:true,outputs:[match,other]};
  expect(rootLockMatch(tx,root,'ab')).toBe(true);
  expect(rootLockMatch(tx,root,'cd')).toBe(false);
  for (const change of [{is_accepted:false},{outputs:[other]},{outputs:[match,match]},{transaction_id:'ff'.repeat(32)}]) {
    expect(rootLockMatch({...tx,...change},root,'ab')).toBeNull();
  }
});

describe('keyless covenant spend validation and dispatch', () => {
  const coinTxid = '11'.repeat(32);
  const covenantId = '22'.repeat(32);
  const p2shSpk = 'aa20' + '33'.repeat(32) + '87';
  const walletXonly = '44'.repeat(32);
  const otherXonly = '55'.repeat(32);
  const walletSpk = '20' + walletXonly + 'ac';
  const otherSpk = '20' + otherXonly + 'ac';
  const projectCoins = [{ txid: coinTxid, index: 0, value: '1000000000', covenant_id: covenantId, unspent: true }];

  const keylessBody = (overrides = {}) => ({
    network: 'mainnet',
    check_only: false,
    transaction: {
      version: 1,
      inputs: [{
        previousOutpoint: { transactionId: coinTxid, index: 0 },
        signatureScript: '010203',
        sequence: 0,
        sigOpCount: 0,
        computeBudget: 27,
      }],
      outputs: [{
        amount: '995000000',
        scriptPublicKey: { version: 0, scriptPublicKey: p2shSpk },
        covenant: { authorizingInput: 0, covenantId },
      }],
      lockTime: 0,
      subnetworkId: '00'.repeat(20),
      payload: '4356583101',
      ...overrides,
    },
  });

  it('requires fresh, unchanged inputs after reading a direct event approval', () => {
    const body = keylessBody();
    const [coin] = projectCoins;
    const review = prepareKeylessSpend(body, projectCoins, walletXonly);
    expect(() => review.recheck(body, [{ ...coin }], walletXonly)).not.toThrow();
    for (const updated of [
      [], [coin,coin], [{...coin,index:1}], [{...coin,unspent:false}], [{...coin,value:'1000000001'}],
      [{...coin,covenant_id:'00'.repeat(32)}], [{...coin,redeem_hex:'010203'}],
    ]) expect(() => review.recheck(body, updated, walletXonly)).toThrow(/review/i);
    const changed = keylessBody({payload:'abcd'});
    expect(() => review.recheck(changed, projectCoins, walletXonly)).toThrow(/review/i);
    expect(() => review.recheck(body, projectCoins, otherXonly)).toThrow(/review/i);
    const replacement = keylessBody({inputs:[{...body.transaction.inputs[0],
      previousOutpoint:{transactionId:coin.txid,index:1}}]});
    const newReview = prepareKeylessSpend(replacement,[{...coin,index:1,value:'1000000001'}],walletXonly);
    expect(newReview.summary.sources[0].point).toBe(coin.txid+':1');
    expect(newReview.summary.networkFee).toBe(5000001n);
    expect(newReview.summary.fromWallet).toBe(0n);
  });

  it('builds a review summary for a valid keyless covenant continuation', () => {
    const res = prepareKeylessSpend(keylessBody(), projectCoins, walletXonly);
    expect(res).not.toBeNull();
    expect(res.summary.keyless).toBe(true);
    expect(res.summary.fromWallet).toBe(0n);
    expect(res.summary.networkFee).toBe(5000000n);
    expect(res.summary.coinsSpent).toBe(1);
    expect(res.summary.movesFunds).toBe(false);
    expect(res.summary.outToWallets).toBe(0n);
    expect(res.summary.sources).toEqual([{ point: coinTxid + ':0', amount: 1000000000n, covenant: covenantId }]);
    expect(res.summary.rows).toHaveLength(1);
    expect(res.summary.rows[0].to).toBe('a covenant coin');
    expect(res.summary.rows[0].sompi).toBe(995000000n);
  });

  it('marks keyless wallet payouts as moving funds and distinguishes your wallet vs another wallet', () => {
    const toMe = prepareKeylessSpend(keylessBody({
      outputs: [{ amount: '995000000', scriptPublicKey: { version: 0, scriptPublicKey: walletSpk } }],
    }), projectCoins, walletXonly);
    expect(toMe.summary.movesFunds).toBe(true);
    expect(toMe.summary.outToWallets).toBe(995000000n);
    expect(toMe.summary.toOthers).toBe(0n);
    expect(toMe.summary.rows[0].to).toBe('your wallet');

    const toOther = prepareKeylessSpend(keylessBody({
      outputs: [{ amount: '995000000', scriptPublicKey: { version: 0, scriptPublicKey: otherSpk } }],
    }), projectCoins, walletXonly);
    expect(toOther.summary.movesFunds).toBe(true);
    expect(toOther.summary.toOthers).toBe(995000000n);
    expect(toOther.summary.rows[0].to).toBe('another wallet');
  });

  it('rejects non-keyless, wallet-input, spent-coin, or malformed spends', () => {
    // Wallet UTXO / unknown coin
    expect(prepareKeylessSpend(keylessBody({
      inputs: [
        ...keylessBody().transaction.inputs,
        { previousOutpoint: { transactionId: '99'.repeat(32), index: 0 }, signatureScript: '00', sequence: 0, sigOpCount: 0 },
      ],
    }), projectCoins)).toBeNull();
    // Spent coin in project list
    expect(prepareKeylessSpend(keylessBody(), [{ ...projectCoins[0], unspent: false }])).toBeNull();
    // Non-zero sigOpCount
    expect(prepareKeylessSpend(keylessBody({
      inputs: [{ ...keylessBody().transaction.inputs[0], sigOpCount: 1 }],
    }), projectCoins)).toBeNull();
    // Duplicate input
    expect(prepareKeylessSpend(keylessBody({
      inputs: [keylessBody().transaction.inputs[0], keylessBody().transaction.inputs[0]],
    }), projectCoins)).toBeNull();
    // check_only: true on body
    expect(prepareKeylessSpend({ ...keylessBody(), check_only: true }, projectCoins)).toBeNull();
    // Wrong network
    expect(prepareKeylessSpend({ ...keylessBody(), network: 'testnet' }, projectCoins)).toBeNull();
    // Output exceeds input (negative fee)
    expect(prepareKeylessSpend(keylessBody({
      outputs: [{ amount: '1000000001', scriptPublicKey: { version: 0, scriptPublicKey: p2shSpk } }],
    }), projectCoins)).toBeNull();
    // Wrong version / subnetwork
    expect(prepareKeylessSpend(keylessBody({ version: 2 }), projectCoins)).toBeNull();
    expect(prepareKeylessSpend(keylessBody({ subnetworkId: '01'.repeat(20) }), projectCoins)).toBeNull();
  });

  it('tracks permits via hasPermit and submits a released keyless spend exactly once', async () => {
    const submit = vi.fn(async (req) => (req.check_only ? { checked: true, may_submit: true } : { accepted: true, submitted: true, txid: 'aa'.repeat(32) }));
    const dispatch = createEventDispatch({ submit });
    const ac = new AbortController();
    const body = keylessBody();

    expect(dispatch.hasPermit(body, ac.signal)).toBe(false);
    expect(prepareKeylessSpend(body, projectCoins)).not.toBeNull();

    dispatch.release(body, ac.signal);
    expect(dispatch.hasPermit(body, ac.signal)).toBe(true);
    expect(dispatch.hasPermit({ ...body, check_only: true }, ac.signal)).toBe(false);

    // Mutated body has no permit and is rejected
    const mutated = keylessBody({
      outputs: [{ amount: '994000000', scriptPublicKey: { version: 0, scriptPublicKey: otherSpk } }],
    });
    expect(dispatch.hasPermit(mutated, ac.signal)).toBe(false);
    await expect(dispatch.send({ body: mutated, check_only: false }, ac.signal)).rejects.toThrow(/approval/);

    // Exact approved keyless spend submits once, then cannot be replayed
    const out = await dispatch.send({ body, check_only: false }, ac.signal);
    expect(out.txid).toBe('aa'.repeat(32));
    expect(dispatch.hasPermit(body, ac.signal)).toBe(false);
    await expect(dispatch.send({ body, check_only: false }, ac.signal)).rejects.toThrow(/approval/);
  });
});

describe('keyless permit released inside reviews.run', () => {
  it('a permit released with the page signal is accepted by send; a run child signal is not', async () => {
    const submit = vi.fn(async (req) => (req.check_only ? { checked: true } : { txid: 'ab'.repeat(32) }));
    const reviews = createEventReviews(() => {}, { host: null });
    reviews.start();
    const body = tx();
    const good = createEventDispatch({ submit });
    await reviews.run(async () => { good.release(body, reviews.signal()); });
    expect(good.hasPermit(body, reviews.signal())).toBe(true);
    expect((await good.send({ body }, reviews.signal())).txid).toBe('ab'.repeat(32));
    const bad = createEventDispatch({ submit });
    await reviews.run(async signal => { bad.release(body, signal); });
    expect(bad.hasPermit(body, reviews.signal())).toBe(false);
    await expect(bad.send({ body }, reviews.signal())).rejects.toThrow(/approval/);
    reviews.close();
  });
});
