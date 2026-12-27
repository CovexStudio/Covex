import { encodeKaspaAddress } from './multiparty/kaspaAddress.js';
import { cleanPlan, chooseFunding, walletRequest, broadcastBody } from './platform/txSign.js';
import { p2shSpkHex } from './platform/codec.js';
import { planInputGuard } from './signingRequest.js';
import { describe, expect, it, vi } from 'vitest';
import { submitCovenantSpend } from './submitCovenantSpend.js';
import { postJson } from './gamePlay.js';
import { transactionIdFor } from '../wallet/core/broadcast.js';

function spend(index, parent = 'aa') {
  return { network: 'mainnet', transaction: {
    version: 1,
    inputs: [{ previousOutpoint: { transactionId: parent.repeat(32), index }, computeBudget: 10, signatureScript: '51' }],
    outputs: [{ amount: '50000000', scriptPublicKey: { version: 0, scriptPublicKey: '51' } }],
  } };
}
const result = body => vi.fn(async () => ({ status: 200, ok: true, json: async () => body }));

describe('Covenant replay and node acceptance', () => {
  it('never promotes an HTTP 200 refusal or a replay verdict to node acceptance', async () => {
    const body = spend(1);
    const denied = { submitted: false, accepted: false, checked: true, may_submit: false, error: 'Funding disabled' };
    const route = '/covenant/broadcast';
    await expect(postJson(route, body, result(denied))).rejects.toThrow('Funding disabled');
    await expect(postJson(route, { ...body, check_only: true }, result(denied))).rejects.toThrow('Funding disabled');
    const check = { submitted: false, accepted: false, checked: true, may_submit: true };
    await expect(postJson(route, { ...body, check_only: true }, result(check))).resolves.toMatchObject({ body: check });
    await expect(postJson(route, body, result(check))).rejects.toThrow('did not accept');
  });

  it('submits the immutable snapshot once and only recognizes its own consensus id', async () => {
    const body = spend(2);
    const txid = transactionIdFor(body);
    const fetchImpl = result({ transaction_id: txid, submitted: true, accepted: true });
    const first = submitCovenantSpend(body, {fetchImpl});
    body.transaction.outputs[0].amount = '123';
    await expect(first).resolves.toMatchObject({ txid });
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body)).toEqual(spend(2));
    await expect(submitCovenantSpend(body, {fetchImpl})).rejects.toMatchObject({txid});
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it('keeps an ambiguous result reserved on mismatch, failed transport, or truncated response', async () => {
    const variants = [
      result({ transaction_id: '00'.repeat(32), submitted: true, accepted: true }),
      result({ transaction_id: transactionIdFor(spend(4)), tx_id: '00'.repeat(32), submitted: true, accepted: true }),
      vi.fn(async () => { throw new Error('offline'); }),
      result(null),
      result({ transaction_id: transactionIdFor(spend(7)), txid: '00'.repeat(32), submitted: true, accepted: true }),
      vi.fn(async () => ({ status: 400, ok: false, json: async () => ({ accepted: false }) })),
      result({ txid: transactionIdFor(spend(9)), submitted: true, accepted: true }),
      vi.fn(async () => ({ status: 200, ok: true, json: () => new Promise(() => {}) })),
    ];
    for (const [i, fetchImpl] of variants.entries()) {
      const body = spend(3+i);
      const shape = {txid: transactionIdFor(body), outcomeUnknown: true};
      await expect(submitCovenantSpend(body, {fetchImpl, timeoutMs: 25})).rejects.toMatchObject(shape);
      await expect(submitCovenantSpend(body, {fetchImpl})).rejects.toMatchObject(shape);
      expect(fetchImpl).toHaveBeenCalledOnce();
    }
  });

  it.each([
    [20, 'transaction ID is already in the mempool'],
    [21, 'transaction ID was already accepted by the consensus'],
    [22, 'orphan transaction ID is already in the orphan pool'],
    [23, 'output abc is already spent by transaction ID in the mempool'],
  ])('retains the input reservation on a node duplicate response (%i)', async (index, reason) => {
    const body = spend(index);
    const txid = transactionIdFor(body);
    const fetchImpl = vi.fn(async () => ({
      status: 400, ok: false,
      json: async () => ({ submitted: true, accepted: false, error: 'Rejected transaction: ' + reason.replace('ID', txid) }),
    }));
    const expected = { txid, outcomeUnknown: true };
    const route = '/covenant/broadcast';
    await expect(postJson(route, body, fetchImpl)).rejects.toMatchObject(expected);
    // No repeated POST, even if the second transaction spends the same
    // outpoint with another fee and therefore has a different ID.
    const altered = spend(index);
    altered.transaction.outputs[0].amount = '49999999';
    await expect(postJson(route, altered, fetchImpl)).rejects.toMatchObject(expected);
    await expect(postJson(route, { ...altered, check_only: true }, fetchImpl)).rejects.toMatchObject(expected);
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it('keeps a genuine refusal and a different transaction spending this coin distinct from a duplicate', async () => {
    const body = spend(14);
    const refusal = error => async () => ({ status: 400, ok: false,
      json: async () => ({ submitted: true, accepted: false, error }) });
    await expect(submitCovenantSpend(body, { fetchImpl: refusal('fee too low') })).rejects.toThrow('fee too low');
    const different = '01'.repeat(32);
    await expect(submitCovenantSpend(body, { fetchImpl: refusal(`output abc already spent by transaction ${different} in the mempool`) }))
      .rejects.toMatchObject({ code: 'coin_moved' });
  });

  it('rejects malformed, aborted and mismatched requests before transmission', async () => {
    const fetchImpl = vi.fn();
    const ctrl = new AbortController();
    ctrl.abort();
    await expect(submitCovenantSpend(spend(29), {fetchImpl, signal: ctrl.signal})).rejects.toThrow();
    await expect(submitCovenantSpend({ ...spend(29), network:'testnet' }, {fetchImpl})).rejects.toThrow('mainnet');
    await expect(submitCovenantSpend({ ...spend(29), check_only:'true' }, {fetchImpl})).rejects.toThrow('mode');
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('A5 · contradictory relay replies stay unresolved', () => {
  for (const [offset, extra] of [
    {unknown:true},{success:false},{ok:false},{contention:true},{duplicate:true},
    {pending:true},{is_accepted:false},{status:'rejected'},{reorged:true},{unavailable:true},
    {checked:'true'},{may_submit:'false'},{outcome_unknown:'yes'},{accepted:true,error:'not relayed'},
  ].entries()) {
    it('never promotes conflicting evidence '+JSON.stringify(extra),async()=>{
      const body=spend(411+offset, 'bb');
      const id=transactionIdFor(body);
      const fetchImpl=result({submitted:true, accepted:true, transaction_id:id, ...extra});
      await expect(submitCovenantSpend(body,{fetchImpl})).rejects.toMatchObject({outcomeUnknown:true, txid:id});
      await expect(submitCovenantSpend(body,{fetchImpl})).rejects.toMatchObject({outcomeUnknown:true, txid:id});
      expect(fetchImpl).toHaveBeenCalledOnce();
    });
  }
  it('refuses a negative success flag even when the replay says may_submit',async()=>{
    const fetchImpl=result({submitted:false,accepted:false,checked:true,may_submit:true,success:false});
    await expect(submitCovenantSpend({...spend(501, 'bb'),check_only:true},{fetchImpl})).rejects.toThrow();
    expect(fetchImpl).toHaveBeenCalledOnce();
  });
});

describe('Reservations after a negative reply',()=>{
  it.each([{duplicate:true},{pending:true},{contention:true},{success:true},{ok:true}])('prevents a retry on ambiguous rejection %j',async extra=>{
    const body=spend(Object.keys(extra)[0].charCodeAt(0),'cc');
    const fetchImpl=result({submitted:false,accepted:false,...extra});
    for(let i=0;i<2;i++) await expect(submitCovenantSpend(body,{fetchImpl})).rejects.toMatchObject({outcomeUnknown:true});
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(fetchImpl.mock.calls[0][1].redirect).toBe('error');
  });
  it('does not strand an undispatched input when the review is cancelled',async()=>{
    const body=spend(24,'dd');
    const fetchImpl=result({submitted:false,accepted:false,reason:'explicit refusal'});
    const ctrl=new AbortController();
    ctrl.abort();
    await expect(submitCovenantSpend(body,{signal:ctrl.signal,fetchImpl})).rejects.toMatchObject({beforeDispatch:true});
    expect(fetchImpl).not.toHaveBeenCalled();
    await expect(submitCovenantSpend(body,{fetchImpl})).rejects.toMatchObject({nodeVerdict:true});
    expect(fetchImpl).toHaveBeenCalledOnce();
  });
});

describe('A5 and D2 · wire contradictions and preflight quarantine', () => {
  const unknown = async (index, checked, status, reply) => {
    const body = spend(index, 'e1');
    const txid = transactionIdFor(body);
    const fetchImpl = vi.fn(async () => new Response(reply(txid), { status }));
    const expected = { txid, outcomeUnknown:true };
    await expect(submitCovenantSpend({ ...body, check_only:checked }, { fetchImpl })).rejects.toMatchObject(expected);
    const changed = spend(index, 'e1');
    changed.transaction.outputs[0].amount = '49999999';
    await expect(submitCovenantSpend(changed, { fetchImpl })).rejects.toMatchObject(expected);
    expect(fetchImpl).toHaveBeenCalledOnce();
  };
  it('rejects duplicate keys in raw network JSON including escaped keys', async () => {
    for (const [i, field] of ['"accepted":false', '"accept\\u0065d":false', '"transaction_id":"other"'].entries()) {
      await unknown(i, false, 200, id =>
        '{' + field + ',"accepted":true,"submitted":true,"transaction_id":"' + id + '"}');
    }
  });
  it('does not trust an inconsistent acceptance or a different network', async () => {
    for (const [i, extra] of [
      {txId:'00'.repeat(32)}, {isAccepted:false}, {network:'testnet'}, {replaced:true}, {evicted:true},
    ].entries()) {
      await unknown(10+i, false, 200, id => JSON.stringify({submitted:true, accepted:true, transaction_id:id, ...extra}));
    }
  });
  it('does not release inputs on an incomplete or contradictory refusal', async () => {
    for (const [i, [status,extra]] of [
      [502, {}], [503, {unavailable:true}], [400, {reorged:true}], [400, {txId:'00'.repeat(32)}],
    ].entries()) {
      await unknown(20+i, false, status, () => JSON.stringify({submitted:false,accepted:false,...extra}));
    }
  });
  it('retains the local ID and guards every input when a check reports a possible submission', async () => {
    await unknown(30, true, 200, id => JSON.stringify({checked:true, may_submit:true, txId:id}));
    await unknown(31, true, 200, id => JSON.stringify({submitted:true,accepted:true,transaction_id:id}));
    await unknown(32, true, 504, () => JSON.stringify({unknown:true}));
  });
});

it('recognizes the stale chain guard in the wallet and covenant relays without fallback', async () => {
  const { broadcastTransaction } = await import('../wallet/core/broadcast.js');
  const error = 'Chain freshness could not be verified. No transaction submitted. Refresh chain status before another attempt.';
  const send = vi.fn(async () => Response.json(
    { error, success:false, accepted:false, submitted:false },
    { status:400 },
  ));
  const opts = { fetchImpl:send, endpoints:['/fixture-primary','/fixture-secondary'] };
  const transaction = spend(8686, '8e');
  await expect(broadcastTransaction(transaction,opts)).rejects.toMatchObject({ nodeVerdict:true });
  await expect(submitCovenantSpend(transaction,opts)).rejects.toMatchObject({ nodeVerdict:true });
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls.map(([url]) => url)).not.toContain('/fixture-secondary');
});

it('blocks repeat initial funding before signature, check and relay after a different coin is selected', async () => {
  const payer = encodeKaspaAddress(new Uint8Array(32).fill(42));
  const other = encodeKaspaAddress(new Uint8Array(32).fill(45));
  const key = '2a'.repeat(32);
  const plan = cleanPlan({ inputs:[], outputs:[{
    script_public_key_hex:p2shSpkHex(new Uint8Array([0x51])), value_sompi:'200000000', covenant:{genesis:true},
  }] }, key);
  function prepare(byte, amount) {
    const funding = chooseFunding(plan, [{txid:byte.repeat(32),index:5,amount,daa:'12'}]);
    const request = walletRequest(plan,funding,key);
    // This local transport fixture needs a correctly sized witness, never a private key.
    const marker = {signatures:[{index:0, signatureHex:'ee'.repeat(64)}]};
    const body = broadcastBody(plan,request,marker,{walletAddress:payer});
    return { request, body, guard:planInputGuard(request.txJsonString,request.options.signInputs) };
  }
  const first = prepare('81',500000000n);
  const next = prepare('82',600000000n);
  expect(first.request.genesisId).not.toBe(next.request.genesisId);
  expect(first.body.transaction.outputs[1].amount).not.toBe(next.body.transaction.outputs[1].amount);
  expect(() => first.guard(payer)).not.toThrow();
  expect(() => first.guard(other)).toThrow(/account changed/);
  const fetchImpl = vi.fn(async () => { throw new Error('test response lost'); });
  const uncertain = {txid:transactionIdFor(first.body),outcomeUnknown:true};
  const options = {accountAddress:payer,fetchImpl};
  await expect(submitCovenantSpend(first.body,options)).rejects.toMatchObject(uncertain);
  expect(() => next.guard(payer)).toThrow(/funding is unresolved/);
  await expect(submitCovenantSpend({...next.body,check_only:true},options)).rejects.toMatchObject(uncertain);
  await expect(submitCovenantSpend(next.body,options)).rejects.toMatchObject(uncertain);
  expect(fetchImpl).toHaveBeenCalledOnce();
});
