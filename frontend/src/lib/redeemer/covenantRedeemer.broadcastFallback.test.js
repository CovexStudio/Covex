// covenantRedeemer.broadcastFallback.test.js - the REST walk: the site's own relay first, the
// public REST endpoint second, the wRPC walk last (owner decision, 2026-09-06).
//
// The rules under test, each a real failure mode:
//   1. The site relayed: done, nobody else is asked.
//   2. The site could not relay (503 node down, 404 no API, a transport failure): the public
//      endpoint is asked next, and a success there never reaches the wRPC walk.
//   3. A 400 from the site is the node's verdict on this exact transaction: final, in the
//      node's own words, parseable by the fee-adaptive claim loop; nothing else is asked.
//   4. A 504 from the site means the node took the transaction and went silent: final, says
//      the outcome is unknown; resubmitting elsewhere could spend the same coins twice.
//   5. Both REST endpoints down: the wRPC walk runs exactly as before.
//
// The wasm loader is mocked at the kasSigner boundary; REST via opts.fetchImpl.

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

function stubSignedTx() {
  return {
    serializeToSafeJSON: () => ({
      version: 0,
      inputs: [{ transactionId: 'aa'.repeat(32), index: 0, sequence: '0', sigOpCount: 1, signatureScript: '4101' }],
      outputs: [{ value: '4824500', scriptPublicKey: { version: 0, script: '20' + 'cd'.repeat(32) + 'ac' } }],
      lockTime: '0',
      subnetworkId: '0'.repeat(40),
      payload: '',
    }),
  };
}

const TXID = 'e'.repeat(64);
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

  it('503 from the site (node down): the public endpoint is asked, succeeds, and no wRPC walk runs', async () => {
    const fetchImpl = fakeFetch({ [SITE]: resp(503, { error: 'the node is not connected' }), [MAINNET_REST_BROADCAST_URL]: resp(200, { transactionId: TXID }) });
    await expect(broadcast(stubSignedTx(), 'mainnet', { fetchImpl })).resolves.toBe(TXID);
    expect(fetchImpl.calls).toEqual([SITE, MAINNET_REST_BROADCAST_URL]);
    expect(rpcConnects).toHaveLength(0);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toMatch(/gave no verdict/);
  });

  it('a site transport failure or a 404 (no API on this host) also walks on to the public endpoint', async () => {
    const down = fakeFetch({ [SITE]: new TypeError('fetch failed'), [MAINNET_REST_BROADCAST_URL]: resp(200, { transactionId: TXID }) });
    await expect(broadcast(stubSignedTx(), 'mainnet', { fetchImpl: down })).resolves.toBe(TXID);
    expect(down.calls).toEqual([SITE, MAINNET_REST_BROADCAST_URL]);
    const noApi = fakeFetch({ [SITE]: resp(404, 'not found'), [MAINNET_REST_BROADCAST_URL]: resp(200, { transactionId: TXID }) });
    await expect(broadcast(stubSignedTx(), 'mainnet', { fetchImpl: noApi })).resolves.toBe(TXID);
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

  it('a public 4xx after a site 503 is the node verdict, and both REST legs down means the wRPC walk', async () => {
    const rejected = fakeFetch({ [SITE]: resp(503, 'down'), [MAINNET_REST_BROADCAST_URL]: resp(400, FEE_REJECT_BODY) });
    await expect(broadcast(stubSignedTx(), 'mainnet', { fetchImpl: rejected })).rejects.toThrow(/required amount of 175500/);
    expect(rpcConnects).toHaveLength(0);

    const allDown = fakeFetch({ [SITE]: new TypeError('fetch failed'), [MAINNET_REST_BROADCAST_URL]: new TypeError('fetch failed') });
    let err = null;
    try { await broadcast(stubSignedTx(), 'mainnet', { fetchImpl: allDown, nodeUrls: ['wss://example.invalid/borsh'] }); } catch (e) { err = e; }
    expect(err).toBeTruthy();
    expect(err.message).toContain('REST:');
    expect(err.message).toContain('wRPC:');
    expect(allDown.calls).toEqual([SITE, MAINNET_REST_BROADCAST_URL]);
    expect(rpcConnects.length).toBe(2);
  });
});
