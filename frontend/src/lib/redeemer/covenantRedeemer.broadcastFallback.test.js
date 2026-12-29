// One selected transport per approval. Each case
// builds its own outpoint because a prior acceptance reserves that coin.
import { transactionIdFor } from '../../wallet/core/broadcast.js';
import { restTransactionFromSigned } from './covenantRedeemer.js';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const rpcConnects = [];
vi.mock('../kasSigner.js', () => ({
  requireKaspaWasm: async () => ({
    RpcClient: class {
      constructor(cfg) { this.cfg = cfg; }
      async connect(options) { rpcConnects.push(options); throw new Error('wss endpoint unreachable (test)'); }
      async disconnect() {}
      async submitTransaction() { throw new Error('never reached in these tests'); }
    },
    Resolver: class {},
  }),
}));

const { broadcast, restBroadcastEndpoints, sameOriginBroadcastUrl, MAINNET_REST_BROADCAST_URL } = await import('./covenantRedeemer');
const { requiredFeeFromError } = await import('./claimFeeRetry');

let inputIndex = 0;
function stubSignedTx() {
  return {
    serializeToSafeJSON: () => ({
      version: 0,
      inputs: [{ transactionId: 'aa'.repeat(32), index: inputIndex, sequence: '0', sigOpCount: 1, signatureScript: '4101' }],
      outputs: [{ value: '4824500', scriptPublicKey: { version: 0, script: '20' + 'cd'.repeat(32) + 'ac' } }],
      lockTime: '0',
      subnetworkId: '0'.repeat(40),
      payload: '',
    }),
  };
}

let TXID;
beforeEach(() => {
  inputIndex++;
  TXID = transactionIdFor(restTransactionFromSigned(stubSignedTx()));
});
const SITE = sameOriginBroadcastUrl();
const FEE_REJECT_BODY = 'Rejected transaction: transaction has 2000 fees which is under the required amount of 175500 for compute mass 1755';

/** A fetch that answers per URL (a Response, or an Error to throw) and records the order. */
function fakeFetch(plan) {
  const calls = [];
  const impl = async (url) => {
    calls.push(String(url));
    const a = plan[String(url)];
    if (a === undefined) throw new Error(`unplanned URL ${url}`);
    if (a instanceof Error) throw a;
    return a();
  };
  impl.calls = calls;
  return impl;
}
const resp = (status, body) => () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });

let warn;
beforeEach(() => { rpcConnects.length = 0; warn = vi.spyOn(console, 'warn').mockImplementation(() => {}); });
afterEach(() => { warn.mockRestore(); });

describe('the REST endpoints, in order', () => {
  it('is the site relay under the API base, then the public endpoint', () => {
    expect(SITE).toBe('/api/broadcast');
    expect(restBroadcastEndpoints()).toEqual([SITE, MAINNET_REST_BROADCAST_URL]);
    expect(restBroadcastEndpoints({ restUrls: ['a', 'b'] })).toEqual(['a', 'b']);
  });
});

describe('broadcast - the site relay first', () => {
  it('resolves from the site and asks nobody else', async () => {
    const fetchImpl = fakeFetch({ [SITE]: resp(200, { transactionId: TXID, tx_id: TXID, success: true }) });
    await expect(broadcast(stubSignedTx(), 'mainnet', { fetchImpl })).resolves.toBe(TXID);
    expect(fetchImpl.calls).toEqual([SITE]);
    expect(rpcConnects).toHaveLength(0);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([503,502,429,307])('HTTP %i cannot replay the body through a second transport', async status=>{
    const fetchImpl=fakeFetch({[SITE]:resp(status,{submitted:false,error:'node unavailable'}), [MAINNET_REST_BROADCAST_URL]:resp(200,{transactionId:TXID})});
    for(let attempt=0;attempt<2;attempt++){
      await expect(broadcast(stubSignedTx(),'mainnet',{fetchImpl})).rejects.toMatchObject({outcomeUnknown:true, txid:TXID});
    }
    expect(fetchImpl.calls).toEqual([SITE]);
    expect(rpcConnects).toHaveLength(0);
  });

  it('succeeds on the public endpoint only when preselected', async()=>{
    const fetchImpl=fakeFetch({[MAINNET_REST_BROADCAST_URL]:resp(200,{transactionId:TXID})});
    await expect(broadcast(stubSignedTx(),'mainnet',{fetchImpl,restUrls:[MAINNET_REST_BROADCAST_URL]})).resolves.toBe(TXID);
    expect(fetchImpl.calls).toEqual([MAINNET_REST_BROADCAST_URL]);
    expect(rpcConnects).toHaveLength(0);
  });

  it('both a lost reply and a missing relay stop after the first attempted submission', async () => {
    const down = fakeFetch({ [SITE]: new TypeError('fetch failed'), [MAINNET_REST_BROADCAST_URL]: resp(200, { transactionId: TXID }) });
    await expect(broadcast(stubSignedTx(), 'mainnet', { fetchImpl: down })).rejects.toMatchObject({outcomeUnknown:true, txid:TXID});
    expect(down.calls).toEqual([SITE]);
    inputIndex++;
    TXID = transactionIdFor(restTransactionFromSigned(stubSignedTx()));
    const noApi = fakeFetch({ [SITE]: resp(404, 'not found'), [MAINNET_REST_BROADCAST_URL]: resp(200, { transactionId: TXID }) });
    await expect(broadcast(stubSignedTx(), 'mainnet', { fetchImpl: noApi })).rejects.toMatchObject({outcomeUnknown:true,txid:TXID});
    expect(noApi.calls).toEqual([SITE]);
    expect(rpcConnects).toHaveLength(0);
  });

  it('400 from the site is the node verdict: final, verbatim, parseable, nothing else asked', async () => {
    const fetchImpl = fakeFetch({ [SITE]: resp(400, { error: FEE_REJECT_BODY, success: false, tx_id: null }), [MAINNET_REST_BROADCAST_URL]: resp(200, { transactionId: TXID }) });
    let err = null;
    try { await broadcast(stubSignedTx(), 'mainnet', { fetchImpl }); } catch (e) { err = e; }
    expect(err).toBeTruthy();
    expect(err.message).toContain('required amount of 175500');
    expect(requiredFeeFromError(err.message)).toBe(175500n);
    expect(fetchImpl.calls).toEqual([SITE]);
    expect(rpcConnects).toHaveLength(0);
  });

  it('504 from the site is an unknown outcome: final, names the explorer, nothing else asked', async () => {
    const fetchImpl = fakeFetch({ [SITE]: resp(504, { error: 'timed out after 10s waiting for the node; the outcome is unknown' }), [MAINNET_REST_BROADCAST_URL]: resp(200, { transactionId: TXID }) });
    await expect(broadcast(stubSignedTx(), 'mainnet', { fetchImpl })).rejects.toThrow(/outcome is UNKNOWN[\s\S]*explorer/);
    expect(fetchImpl.calls).toEqual([SITE]);
    expect(rpcConnects).toHaveLength(0);
  });

  it('a public rejection is final, and an ambiguous relay outage cannot be retried', async () => {
    const rejected = fakeFetch({ [SITE]: resp(503, {submitted:false}), [MAINNET_REST_BROADCAST_URL]: resp(400, FEE_REJECT_BODY) });
    await expect(broadcast(stubSignedTx(), 'mainnet', { fetchImpl: rejected, restUrls:[MAINNET_REST_BROADCAST_URL] })).rejects.toThrow(/required amount of 175500/);
    expect(rejected.calls).toEqual([MAINNET_REST_BROADCAST_URL]);
    expect(rpcConnects).toHaveLength(0);

    const allDown = fakeFetch({ [SITE]: new TypeError('fetch failed'), [MAINNET_REST_BROADCAST_URL]: new TypeError('fetch failed') });
    let err = null;
    try { await broadcast(stubSignedTx(), 'mainnet', { fetchImpl: allDown, nodeUrls: ['wss://example.invalid/borsh'] }); } catch (e) { err = e; }
    expect(err).toBeTruthy();
    expect(err.outcomeUnknown).toBe(true);
    expect(allDown.calls).toEqual([SITE]);
    expect(rpcConnects).toHaveLength(0);
  });
});

it('reserves the outpoint when the submitted ID differs and never retries a duplicate', async () => {
  const fetchImpl = fakeFetch({[SITE]:resp(200,{transactionId:'ee'.repeat(32)})});
  await expect(broadcast(stubSignedTx(),'mainnet',{fetchImpl})).rejects.toMatchObject({txid:TXID,outcomeUnknown:true});
  await expect(broadcast(stubSignedTx(),'mainnet',{fetchImpl})).rejects.toMatchObject({txid:TXID,outcomeUnknown:true});
  expect(fetchImpl.calls).toEqual([SITE]);
});

it('bounds a lost body and keeps u64 fields exact', async () => {
  const tx = stubSignedTx().serializeToSafeJSON();
  tx.inputs[0].sequence = '18446744073709551615';
  const signed = {serializeToSafeJSON:() => tx};
  expect(restTransactionFromSigned(signed).transaction.inputs[0].sequence).toBe(tx.inputs[0].sequence);
  const fetchImpl = vi.fn(async () => ({status:200,ok:true,text:() => new Promise(() => {})}));
  await expect(broadcast(signed,'mainnet',{fetchImpl,timeoutMs:10})).rejects.toMatchObject({outcomeUnknown:true});
  expect(fetchImpl).toHaveBeenCalledOnce();
  tx.version = 1;
  expect(() => restTransactionFromSigned(signed)).toThrow('version 1');
});
