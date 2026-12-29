import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  fetchAddressBalanceSompi,
  fetchAddressUtxos,
  fetchAddressBalancesSompi,
  shouldFallBack,
  sameOriginBalanceUrl,
  sameOriginUtxosUrl,
  sameOriginBalancesUrl,
  BATCH_MAX_ADDRESSES,
} from '../kaspaPublicApi.js';

// WHO IS ASKED, AND WHEN (owner decision, 2026-09-06). The chain reads go to this site's own
// API first and to the public indexer only when the site gave no answer (transport) or a
// server-side failure (5xx). These tests pin the order, the rule, the one-line log, and the
// same-origin-only mode the explorer and the covenant page use. A wrong order here is a third
// party learning a visitor's address on a page load again, silently.

const ADDR = 'kaspa:qr0lr4ml9fn3chekrqmjdkergxl93l4wrk3dankcgvjq776s9wn9jkdskewva';
const PUBLIC_BAL = `https://api.kaspa.org/addresses/${encodeURIComponent(ADDR)}/balance`;
const PUBLIC_UTXOS = `https://api.kaspa.org/addresses/${encodeURIComponent(ADDR)}/utxos`;

const okJson = (body) => ({ ok: true, status: 200, json: async () => body });
const failStatus = (status) => ({ ok: false, status, json: async () => ({ error: `HTTP ${status}` }) });

/** A fetch that answers per URL and records the order it was asked in. */
function fakeFetch(plan) {
  const calls = [];
  const impl = vi.fn(async (url) => {
    calls.push(String(url));
    const answer = plan[String(url)];
    if (answer === undefined) throw new Error(`unplanned URL ${url}`);
    if (answer instanceof Error) throw answer;
    return answer;
  });
  impl.calls = calls;
  return impl;
}

let warn;
beforeEach(() => { warn = vi.spyOn(console, 'warn').mockImplementation(() => {}); });
afterEach(() => { warn.mockRestore(); });

describe('the fallback rule', () => {
  it('falls back on a transport failure and on a 5xx, never on a 4xx or an abort', () => {
    expect(shouldFallBack(new TypeError('Failed to fetch'))).toBe(true);
    expect(shouldFallBack(Object.assign(new Error('x'), { status: 500 }))).toBe(true);
    expect(shouldFallBack(Object.assign(new Error('x'), { status: 503 }))).toBe(true);
    expect(shouldFallBack(Object.assign(new Error('x'), { status: 400 }))).toBe(false);
    expect(shouldFallBack(Object.assign(new Error('x'), { status: 404 }))).toBe(false);
    expect(shouldFallBack(Object.assign(new Error('x'), { status: 429 }))).toBe(false);
    const aborted = new Error('aborted');
    aborted.name = 'AbortError';
    expect(shouldFallBack(aborted)).toBe(false);
    expect(shouldFallBack(null)).toBe(false);
  });

  it('builds the same-origin routes under the API base with the address percent-encoded', () => {
    expect(sameOriginBalanceUrl(ADDR)).toBe(`/api/address/${encodeURIComponent(ADDR)}/balance`);
    expect(sameOriginUtxosUrl(ADDR)).toBe(`/api/address/${encodeURIComponent(ADDR)}/utxos`);
    expect(sameOriginBalancesUrl(['kaspa:a', 'kaspa:b'])).toBe('/api/address/balances?addresses=kaspa%3Aa%2Ckaspa%3Ab');
    // The colon is encoded: a raw "kaspa:" in a path segment is what a proxy may rewrite.
    expect(sameOriginBalanceUrl(ADDR)).not.toContain('kaspa:');
  });
});

describe('fetchAddressBalanceSompi - same-origin first', () => {
  it('answers from the site and never asks the public indexer when the site answered', async () => {
    const fetchImpl = fakeFetch({ [sameOriginBalanceUrl(ADDR)]: okJson({ address: ADDR, balance: 123, network: 'mainnet' }) });
    await expect(fetchAddressBalanceSompi(ADDR, 'mainnet', undefined, { fetchImpl })).resolves.toBe(123);
    expect(fetchImpl.calls).toEqual([sameOriginBalanceUrl(ADDR)]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('falls back to the public indexer on a 503 from the site, and says so once', async () => {
    const fetchImpl = fakeFetch({
      [sameOriginBalanceUrl(ADDR)]: failStatus(503),
      [PUBLIC_BAL]: okJson({ address: ADDR, balance: '456' }),
    });
    await expect(fetchAddressBalanceSompi(ADDR, 'mainnet', undefined, { fetchImpl })).resolves.toBe(456);
    expect(fetchImpl.calls).toEqual([sameOriginBalanceUrl(ADDR), PUBLIC_BAL]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toMatch(/same-origin balance read failed \(HTTP 503\); falling back/);
  });

  it('falls back on a transport failure (the site is down)', async () => {
    const fetchImpl = fakeFetch({
      [sameOriginBalanceUrl(ADDR)]: new TypeError('Failed to fetch'),
      [PUBLIC_BAL]: okJson({ balance: 7 }),
    });
    await expect(fetchAddressBalanceSompi(ADDR, 'mainnet', undefined, { fetchImpl })).resolves.toBe(7);
    expect(fetchImpl.calls).toEqual([sameOriginBalanceUrl(ADDR), PUBLIC_BAL]);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('does NOT fall back on a 4xx: a refused question is not asked of someone else', async () => {
    const fetchImpl = fakeFetch({
      [sameOriginBalanceUrl(ADDR)]: failStatus(400),
      [PUBLIC_BAL]: okJson({ balance: 999 }),
    });
    await expect(fetchAddressBalanceSompi(ADDR, 'mainnet', undefined, { fetchImpl })).rejects.toThrow(/HTTP 400/);
    expect(fetchImpl.calls).toEqual([sameOriginBalanceUrl(ADDR)]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('with fallback: false the public indexer is never contacted, whatever the site said', async () => {
    const fetchImpl = fakeFetch({
      [sameOriginBalanceUrl(ADDR)]: failStatus(503),
      [PUBLIC_BAL]: okJson({ balance: 999 }),
    });
    await expect(fetchAddressBalanceSompi(ADDR, 'mainnet', undefined, { fetchImpl, fallback: false })).rejects.toThrow(/HTTP 503/);
    expect(fetchImpl.calls).toEqual([sameOriginBalanceUrl(ADDR)]);
    const down = fakeFetch({ [sameOriginBalanceUrl(ADDR)]: new TypeError('Failed to fetch') });
    await expect(fetchAddressBalanceSompi(ADDR, 'mainnet', undefined, { fetchImpl: down, fallback: false })).rejects.toThrow();
    expect(down.calls).toEqual([sameOriginBalanceUrl(ADDR)]);
  });

  it('a null balance from either source is an error, never 0', async () => {
    const fetchImpl = fakeFetch({ [sameOriginBalanceUrl(ADDR)]: okJson({ balance: null }) });
    await expect(fetchAddressBalanceSompi(ADDR, 'mainnet', undefined, { fetchImpl })).rejects.toThrow(/Unexpected balance/);
    // The parse failure is not a transport failure: the site answered, so nobody else is asked.
    expect(fetchImpl.calls).toEqual([sameOriginBalanceUrl(ADDR)]);
  });
});

describe('fetchAddressUtxos - the same order, the same shape from both sources', () => {
  const ROW = { address: ADDR, outpoint: { transactionId: 'a'.repeat(64), index: 1 }, utxoEntry: { amount: '18446744073709551615', blockDaaScore: '12345', isCoinbase: false } };
  it('reads the site first and keeps the amount as an exact string', async () => {
    const fetchImpl = fakeFetch({ [sameOriginUtxosUrl(ADDR)]: okJson([ROW]) });
    const utxos = await fetchAddressUtxos(ADDR, 'mainnet', undefined, { fetchImpl });
    expect(utxos).toEqual([{ txid: 'a'.repeat(64), index: 1, amountSompi: '18446744073709551615', daaScore: 12345, scriptHex: '' }]);
    expect(fetchImpl.calls).toEqual([sameOriginUtxosUrl(ADDR)]);
  });
  it('unwraps a packed scriptPublicKey so seed sign can emit hex', async () => {
    const packed = {
      ...ROW,
      utxoEntry: {
        ...ROW.utxoEntry,
        scriptPublicKey: { version: 0, scriptPublicKey: '000020' + 'ab'.repeat(32) + 'ac' },
      },
    };
    const fetchImpl = fakeFetch({ [sameOriginUtxosUrl(ADDR)]: okJson([packed]) });
    const utxos = await fetchAddressUtxos(ADDR, 'mainnet', undefined, { fetchImpl });
    expect(utxos[0].scriptHex).toBe('20' + 'ab'.repeat(32) + 'ac');
  });
  it('falls back to the public indexer on 5xx and parses it with the same parser', async () => {
    const fetchImpl = fakeFetch({ [sameOriginUtxosUrl(ADDR)]: failStatus(502), [PUBLIC_UTXOS]: okJson([ROW]) });
    const utxos = await fetchAddressUtxos(ADDR, 'mainnet', undefined, { fetchImpl });
    expect(utxos[0].amountSompi).toBe('18446744073709551615');
    expect(fetchImpl.calls).toEqual([sameOriginUtxosUrl(ADDR), PUBLIC_UTXOS]);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('fetchAddressBalancesSompi - the batch read is same-origin only', () => {
  const ref = 'covenant_ref:' + '12'.repeat(32);

  it('keeps indexed references unknown without poisoning an adjacent real balance', async () => {
    const addresses = ['kaspa:first', 'kaspa:second'];
    const url = sameOriginBalancesUrl(addresses);
    const fetchImpl = fakeFetch({ [url]: okJson({
      network: 'mainnet',
      balances: [
        { address: addresses[0], balance: 0 }, { address: addresses[1], balance: 1 },
        { address: ref, balance: 0 }, { address: 'kaspa:unrelated', balance: 9 },
      ],
    }) });
    const result = await fetchAddressBalancesSompi(
      [ref, addresses[0], addresses[1], ref, addresses[0]], 'mainnet-1', undefined, { fetchImpl },
    );
    expect(fetchImpl.calls).toEqual([url]);
    expect(result).toEqual({ 'kaspa:first': 0, 'kaspa:second': 1 });
    expect(result[ref]).toBeUndefined();
  });

  it('never sends standalone indexer references or treats them as a spend', async () => {
    const fetchImpl = fakeFetch({});
    await expect(fetchAddressBalancesSompi([ref], 'mainnet', undefined, { fetchImpl })).resolves.toEqual({});
    await expect(fetchAddressBalancesSompi([ref], 'testnet', undefined, { fetchImpl })).rejects.toThrow(/network/);
    expect(fetchImpl.calls).toEqual([]);
  });

  it('asks in chunks of at most 50 and returns only the addresses the node answered for', async () => {
    const addrs = Array.from({ length: 120 }, (_, i) => `kaspa:addr${i}`);
    const plan = {};
    const chunks = [addrs.slice(0, 50), addrs.slice(50, 100), addrs.slice(100)];
    chunks.forEach((chunk, ci) => {
      plan[sameOriginBalancesUrl(chunk)] = okJson({
        network: 'mainnet',
        // The node answered for all but the first address of each chunk (left OUT, not 0).
        balances: chunk.slice(1).map((address, i) => ({ address, balance: ci * 1000 + i })),
      });
    });
    const fetchImpl = fakeFetch(plan);
    const out = await fetchAddressBalancesSompi(addrs, 'mainnet', undefined, { fetchImpl });
    expect(fetchImpl.calls.length).toBe(3);
    expect(Object.keys(out).length).toBe(117);
    expect(out['kaspa:addr0']).toBeUndefined();
    expect(out['kaspa:addr1']).toBe(0);
    expect(out['kaspa:addr51']).toBe(1000);
    expect(BATCH_MAX_ADDRESSES).toBe(50);
    // No call went anywhere but the site.
    expect(fetchImpl.calls.every((u) => u.startsWith('/api/address/balances?'))).toBe(true);
  });

  it('throws when the site could not answer instead of asking a third party', async () => {
    const fetchImpl = fakeFetch({ [sameOriginBalancesUrl(['kaspa:a'])]: failStatus(503) });
    await expect(fetchAddressBalancesSompi(['kaspa:a'], 'mainnet', undefined, { fetchImpl })).rejects.toThrow(/HTTP 503/);
    expect(fetchImpl.calls).toEqual([sameOriginBalancesUrl(['kaspa:a'])]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('an empty list asks nothing', async () => {
    const fetchImpl = fakeFetch({});
    await expect(fetchAddressBalancesSompi([], 'mainnet', undefined, { fetchImpl })).resolves.toEqual({});
    expect(fetchImpl.calls).toEqual([]);
  });
});

it('rejects contradictory UTXO identities before producing normalized recovery rows', async () => {
  const row = { address:ADDR, outpoint:{transactionId:'a'.repeat(64),index:7},
    utxoEntry:{amount:'100000007',blockDaaScore:'12345',scriptPublicKey:{version:0,scriptPublicKey:'aa20'+'ab'.repeat(32)+'87'}} };
  const read = record => fetchAddressUtxos(ADDR,'mainnet',undefined,{
    verifyLock:true, fetchImpl:fakeFetch({[sameOriginUtxosUrl(ADDR)]:okJson([record])}),
  });
  expect((await read(row))[0]).toMatchObject({index:7,amountSompi:'100000007'});
  for (const patch of [{address:'other'},{pending:true},{is_accepted:'yes'},{isAccepted:false},{network:'testnet'},
    {index:0},{txid:'b'.repeat(64)},{amountSompi:'100000006'},
    {outpoint:{...row.outpoint,index:'07'}},
    {utxoEntry:{...row.utxoEntry,pending:true}},
    {utxoEntry:{...row.utxoEntry,scriptPublicKey:{...row.utxoEntry.scriptPublicKey,version:false}}},
    {utxoEntry:{...row.utxoEntry,scriptPublicKey:{...row.utxoEntry.scriptPublicKey,script:'51'}}}])
    await expect(read({...row,...patch})).rejects.toThrow();
});

it('refreshes both balance and coins without borrowing the previous balance during recovery', async () => {
  const calls = [];
  vi.stubGlobal('fetch',async (url,init) => {
    calls.push({url,cache:init.cache});
    return Response.json(url.endsWith('/balance')?{balance:calls.length}:[]);
  });
  const address = ADDR+'fixture';
  try {
    expect(await fetchAddressBalanceSompi(address,'mainnet',undefined,{verifyLock:true})).toBe(1);
    expect(await fetchAddressBalanceSompi(address,'mainnet',undefined,{verifyLock:true})).toBe(2);
    expect(await fetchAddressUtxos(address,'mainnet',undefined,{verifyLock:true})).toEqual([]);
    expect(calls.map(c=>c.cache)).toEqual(['no-store','no-store','no-store']);
  } finally { vi.unstubAllGlobals(); }
});
