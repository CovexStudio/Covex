import { describe, expect, it, vi } from 'vitest';
import { transactionIdFor } from '../wallet/core/broadcast.js';
import { pendingChain } from '../wallet/core/pendingChain.js';
import { buildPartial, readPartial } from './platform/partialSpend.js';
import { chooseFunding, cleanPlan, walletRequest } from './platform/txSign.js';
import { planInputGuard, requestPlanSignature, withWalletApproval } from './signingRequest.js';
import { submitCovenantSpend } from './submitCovenantSpend.js';

// No signer, keys or network. Two event coins and one wallet fee input.
const owner = '45'.repeat(32);
const funding = index => ({ txid: '46'.repeat(32), index, amount: 500000000n });
function input(index) {
  return {
    previous_outpoint: { transaction_id:'47'.repeat(32), index },
    redeem_hex:'51', signature_script_hex:'0151', compute_budget:10, value_sompi:'100000000',
  };
}
const outputs = [{ script_public_key_hex:'20' + owner + 'ac', value_sompi:'300000000' }];
function plan(index) {
  return cleanPlan({ inputs:[input(index), input(index + 1)], outputs }, owner);
}
function mixed(index) {
  const clean = plan(index);
  const request = walletRequest(clean, chooseFunding(clean, [funding(index)]), owner);
  const tx = JSON.parse(request.txJsonString);
  const body = { network:'mainnet', transaction:{
    version:1,
    inputs:tx.inputs.map(({ transactionId, index, computeBudget, signatureScript }) => ({
      previousOutpoint:{ transactionId, index }, computeBudget, signatureScript,
    })),
    outputs:tx.outputs.map(({ value, scriptPublicKey }) => ({
      amount:value, scriptPublicKey:{ version:0, scriptPublicKey:scriptPublicKey.slice(4) },
    })),
  } };
  return { request, body, txid:transactionIdFor(body) };
}
const result = (data, status = 200) => ({ status, ok:status === 200, json:async () => data });
const checked = { checked:true, may_submit:true, accepted:false, submitted:false, transaction_id:null };
const offline = vi.fn(async () => { throw new Error('simulated interruption'); });

describe('mixed spend conflicts before the wallet handoff', () => {
  it('rejects duplicate covenant coins, signature offsets and a repeated funding input', () => {
    const coin = input(1);
    expect(() => cleanPlan({ inputs:[coin, coin], outputs }, owner)).toThrow(/repeats a covenant coin/);
    const slot = { witness_offset:1 };
    const repeated = { ...coin, signature_script_hex:'41' + '00'.repeat(65) + '0151', sig_slots:[slot, slot] };
    expect(() => cleanPlan({ inputs:[repeated], outputs }, owner)).toThrow(/same signature slot/);
    const fund = { ...funding(1), txid:coin.previous_outpoint.transaction_id };
    expect(() => walletRequest(plan(1), { coins:[fund], change:0n }, owner)).toThrow(/Duplicate input/);
  });

  it.each([0x04, 0x84])('requires a matching output for SINGLE fee inputs, including imported co-signatures (%i)', type => {
    // Two covenant inputs plus fee input 2. Only payout 0 and change 1 exist.
    const original = plan(4);
    const funds = chooseFunding(original, [funding(4)]);
    const request = walletRequest(original, funds, owner);
    const unsafe = { ...original, funding_sighash:type };
    expect(() => walletRequest(unsafe, funds, owner)).toThrow(/position 3/);
    const incoming = buildPartial({ plan:unsafe, request, funding:funds, madeBy:owner });
    expect(() => readPartial(incoming)).toThrow(/position 3/);
    expect(() => planInputGuard(request.txJsonString, [{ index:2, sighashType:type }])).toThrow(/position 3/);
    // A P2SH input is governed separately by its script.
    expect(() => planInputGuard(request.txJsonString, [{ index:0, sighashType:2 }])).not.toThrow();

    const paired = cleanPlan({
      inputs:[input(4), input(5)],
      outputs:[...outputs, { ...outputs[0], value_sompi:'20000000' }],
      funding_sighash:type,
    }, owner);
    const matching = chooseFunding(paired, [funding(4)]);
    const reviewed = walletRequest(paired, matching, owner);
    expect(reviewed.options.signInputs).toEqual([{ index:2, sighashType:type }]);
    expect(() => readPartial(buildPartial({ plan:paired, request:reviewed, funding:matching, madeBy:owner }))).not.toThrow();
  });

  it.each([0, 1, 2])('blocks a stale plan when input %i is reserved, irrespective of the selected signer', async position => {
    const index = 10 + position * 5;
    const { request, body } = mixed(index);
    const competing = { network:'mainnet', transaction:{ ...body.transaction, inputs:[body.transaction.inputs[position]] } };
    const priorId = transactionIdFor(competing);
    const network = Promise.withResolvers();
    const provider = { isCovex:true, signPskt:vi.fn() };
    const prior = { txid:priorId, outcomeUnknown:true };
    const active = { current:null };
    const waiting = withWalletApproval(active, (signal, check) => requestPlanSignature(
      provider, request.txJsonString, request.options.signInputs, null, () => network.promise, signal, check,
    ), { validate:planInputGuard(request.txJsonString, request.options.signInputs) });
    await expect(submitCovenantSpend(competing, {fetchImpl:offline})).rejects.toMatchObject(prior);
    network.resolve();
    await expect(waiting).rejects.toMatchObject(prior);
    expect(active.current).toBeNull();
    expect(provider.signPskt).not.toHaveBeenCalled();
    expect(() => mixed(index)).toThrow(priorId);
  });
});

describe('checking a mixed transaction is never permission to submit it', () => {
  it('refuses a delayed engine pass after the same outpoints have been submitted', async () => {
    const { body, txid } = mixed(30);
    const deferred = Promise.withResolvers();
    const check = submitCovenantSpend({ ...body, check_only:true }, {fetchImpl:() => deferred.promise});
    const post = vi.fn(async () => result({ accepted:true, submitted:true, transaction_id:txid }));
    await expect(submitCovenantSpend(body, {fetchImpl:post})).resolves.toMatchObject({ txid });
    deferred.resolve(result(checked));
    await expect(check).rejects.toMatchObject({ txid, outcomeUnknown:true });
    await expect(submitCovenantSpend(body, {fetchImpl:post})).rejects.toMatchObject({ txid });
    expect(post).toHaveBeenCalledOnce();
  });

  it('expires a suspended preflight even if its response beats the delayed browser timer', async () => {
    vi.useFakeTimers();
    try {
      const { body } = mixed(40);
      const reply = submitCovenantSpend({ ...body, check_only:true }, {fetchImpl:async () => result(checked)});
      vi.setSystemTime(Date.now() + 21000);
      await expect(reply).rejects.toThrow(/expired/);
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });

  it('requires an unambiguous check verdict and keeps later valid checks possible', async () => {
    const { body } = mixed(50);
    const check = data => submitCovenantSpend({ ...body, check_only:true }, { fetchImpl:async () => result(data) });
    for (const bad of [{ submitted:'false' }, { accepted:1 }, { outcome_unknown:true }, { transaction_id:'11'.repeat(32) }]) {
      await expect(check({ ...checked, ...bad })).rejects.toThrow();
    }
    await expect(check(checked)).resolves.toEqual(checked);
  });

  it.each([
    [60, { submitted:false, accepted:false, transaction_id:'cd'.repeat(32) }, 400],
    [70, { submitted:true, accepted:false }, 400],
    [80, { submitted:true, accepted:true, checked:false }, 200],
    [90, { submitted:true, accepted:true, outcomeUnknown:true }, 200],
  ])('retains all reservations for an ambiguous submission at index %i', async (index, verdict, status) => {
    const { body, txid } = mixed(index);
    const fetchImpl = vi.fn(async () => result({ ...(verdict.accepted ? { transaction_id:txid } : {}), ...verdict }, status));
    await expect(submitCovenantSpend(body, {fetchImpl})).rejects.toMatchObject({ txid, outcomeUnknown:true });
    for (const coin of body.transaction.inputs) expect(() => pendingChain.assertAvailable([coin])).toThrow(txid);
    await expect(submitCovenantSpend(body, {fetchImpl})).rejects.toMatchObject({ txid });
    expect(fetchImpl).toHaveBeenCalledOnce();
  });
});
