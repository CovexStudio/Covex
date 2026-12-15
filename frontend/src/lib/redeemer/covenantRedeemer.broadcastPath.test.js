// covenantRedeemer.broadcastPath.test.js - the REST-first broadcast decision rules.
//
// Three contracts, each a real failure mode:
//   1. REST success never touches the wasm/wRPC path at all (the hang cannot recur).
//   2. A node VERDICT over REST (4xx with the node's words) is FINAL - thrown verbatim so
//      the fee-adaptive caller can parse it, and the wRPC walk is NOT tried.
//   3. Only a TRANSPORT failure (fetch threw / 5xx) falls through to the wRPC walk, whose
//      connects are bounded - and the final error names both failures.
//
// The wasm loader is mocked at the kasSigner boundary; REST via opts.fetchImpl.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const rpcConnects = [];
vi.mock('../kasSigner.js', () => ({
  requireKaspaWasm: async () => ({
    RpcClient: class {
      constructor(cfg) {
        this.cfg = cfg;
      }

      async connect(options) {
        rpcConnects.push(options);
        throw new Error('wss endpoint unreachable (test)');
      }

      async disconnect() {}

      async submitTransaction() {
        throw new Error('never reached in these tests');
      }
    },
    Resolver: class {},
  }),
}));

const { broadcast } = await import('./covenantRedeemer');
const { requiredFeeFromError } = await import('./claimFeeRetry');

// A stub signed tx whose SafeJSON shape mirrors the wasm's (proven by the wasm-backed
// converter test; this file only exercises the routing decisions above it).
function stubSignedTx() {
  return {
    serializeToSafeJSON: () => ({
      version: 0,
      inputs: [{
        transactionId: 'aa'.repeat(32),
        index: 0,
        sequence: '0',
        sigOpCount: 1,
        signatureScript: '4101',
      }],
      outputs: [{
        value: '4824500',
        scriptPublicKey: { version: 0, script: '20' + 'cd'.repeat(32) + 'ac' },
      }],
      lockTime: '0',
      subnetworkId: '0'.repeat(40),
      payload: '',
    }),
  };
}

const ACCEPT_TXID = 'e'.repeat(64);

const okFetch = async () => new Response(JSON.stringify({ transactionId: ACCEPT_TXID }), { status: 200 });

// The REAL rejection prose a mainnet 2.0.1 node returns for a fee shortfall.
const FEE_REJECT_BODY = 'Rejected transaction: transaction has 2000 fees which is under the required amount of 175500 for compute mass 1755';
const feeRejectFetch = async () => new Response(FEE_REJECT_BODY, { status: 400 });

const transportFailFetch = async () => {
  throw new TypeError('fetch failed (test: REST unreachable)');
};

beforeEach(() => {
  rpcConnects.length = 0;
});

describe('broadcast - REST first', () => {
  it('resolves the txid from REST and never opens a wRPC connection', async () => {
    const txid = await broadcast(stubSignedTx(), 'mainnet', { fetchImpl: okFetch });
    expect(txid).toBe(ACCEPT_TXID);
    expect(rpcConnects).toHaveLength(0);
  });

  it('a node verdict (4xx) is final: thrown with the node words, no wRPC fallback', async () => {
    let err = null;
    try {
      await broadcast(stubSignedTx(), 'mainnet', { fetchImpl: feeRejectFetch });
    } catch (e) {
      err = e;
    }
    expect(err).toBeTruthy();
    expect(err.message).toContain('required amount of 175500');
    // The verdict must remain parseable by the fee-adaptive claim loop.
    expect(requiredFeeFromError(err.message)).toBe(175500n);
    expect(rpcConnects).toHaveLength(0);
  });

  it('a transport failure falls through to the wRPC walk with BOUNDED connects', async () => {
    let err = null;
    try {
      await broadcast(stubSignedTx(), 'mainnet', {
        fetchImpl: transportFailFetch,
        nodeUrls: ['wss://example.invalid/borsh'],
      });
    } catch (e) {
      err = e;
    }
    expect(err).toBeTruthy();
    // Both failure legs are named in the final error.
    expect(err.message).toContain('REST:');
    expect(err.message).toContain('wRPC:');
    expect(err.message).toContain('Sign & export');
    // The pinned node AND the Resolver fallback were each attempted, every connect bounded:
    // the wasm default (Retry strategy) would block forever, which was the 2026-08-17 hang.
    expect(rpcConnects.length).toBe(2);
    for (const options of rpcConnects) {
      expect(options).toBeTruthy();
      expect(options.strategy).toBe('fallback');
      expect(options.timeoutDuration).toBeGreaterThan(0);
    }
  });

  it('still refuses a non-mainnet network before touching anything', async () => {
    await expect(broadcast(stubSignedTx(), 'testnet-10', { fetchImpl: okFetch }))
      .rejects.toThrow(/unsupported networkId/);
    expect(rpcConnects).toHaveLength(0);
  });
});
