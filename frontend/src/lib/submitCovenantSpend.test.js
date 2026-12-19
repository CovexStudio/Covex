import { describe, expect, it, vi } from 'vitest';
import { submitCovenantSpend } from './submitCovenantSpend.js';
import { postJson } from './gamePlay.js';
import { transactionIdFor } from '../wallet/core/broadcast.js';

function spend(index) {
  return { network: 'mainnet', transaction: {
    version: 1,
    inputs: [{ previousOutpoint: { transactionId: 'aa'.repeat(32), index }, computeBudget: 10, signatureScript: '51' }],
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
