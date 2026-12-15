import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import {
  MARKET_FEE_KAS,
  listJobs,
  getJob,
  submitProof,
  getSpendPlan,
  createJob,
} from '../jobsApi.js';
import { apiUrl } from '../../apiBase.js';

// The /zkmarket routes DO NOT EXIST in production until the owner's next gate-pass
// landing (docs/ZK-MARKET.md, rollout step 2), so the wrappers' primary contract is
// degrading honestly: 404 and network failure are the market-not-yet-open signal
// ({ available: false }), never an exception. These tests pin that contract for
// EVERY wrapper, plus the URL/body shapes the future backend will receive.

const realFetch = globalThis.fetch;

const respond = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => {
    if (body === undefined) throw new Error('no body');
    return body;
  },
});

// One entry per exported wrapper, so a wrapper added without joining this list is
// visible in review and a wrapper that starts throwing fails here by name.
const WRAPPERS = [
  ['listJobs', () => listJobs({ network: 'testnet-12', state: 'open', limit: 10, offset: 0 })],
  ['getJob', () => getJob('job-1')],
  ['getSpendPlan', () => getSpendPlan('job-1', 'kaspatest:qq0example')],
  ['createJob', () => createJob({ network: 'testnet-12' })],
];

beforeEach(() => {
  globalThis.fetch = vi.fn(async () => respond(200, {}));
});

afterEach(() => {
  globalThis.fetch = realFetch;
  vi.restoreAllMocks();
});

describe('MARKET_FEE_KAS', () => {
  it('is the single 5 KAS marketplace fee constant', () => {
    expect(MARKET_FEE_KAS).toBe(5);
  });
});

describe('degrade honestly: the market-not-yet-open signal', () => {
  it.each(WRAPPERS)('%s returns { available: false } on 404 instead of throwing', async (_name, call) => {
    globalThis.fetch = vi.fn(async () => respond(404));
    await expect(call()).resolves.toEqual({ available: false });
  });

  it.each(WRAPPERS)('%s returns { available: false } on a network error instead of throwing', async (_name, call) => {
    globalThis.fetch = vi.fn(async () => {
      throw new TypeError('failed to fetch');
    });
    await expect(call()).resolves.toEqual({ available: false });
  });

  it.each(WRAPPERS)('%s returns { available: true, ...json } on 2xx', async (_name, call) => {
    globalThis.fetch = vi.fn(async () => respond(200, { hello: 'market' }));
    await expect(call()).resolves.toEqual({ available: true, hello: 'market' });
  });

  it('a body-less 2xx still reads as an open market', async () => {
    globalThis.fetch = vi.fn(async () => respond(204));
    await expect(getJob('job-1')).resolves.toEqual({ available: true });
  });

  it('a non-404 failure means the routes exist: available true, ok false, status kept', async () => {
    globalThis.fetch = vi.fn(async () => respond(500, { error: 'boom' }));
    await expect(getJob('job-1')).resolves.toEqual({
      available: true,
      ok: false,
      status: 500,
      error: 'boom',
    });
  });
});

describe('the URLs the future backend receives (built via apiUrl, never hand-rolled)', () => {
  it('listJobs carries every given filter in the query string', async () => {
    await listJobs({ network: 'testnet-12', state: 'open', limit: 10, offset: 0 });
    expect(globalThis.fetch).toHaveBeenCalledWith(
      apiUrl('/zkmarket/jobs?network=testnet-12&state=open&limit=10&offset=0'),
      undefined,
    );
  });

  it('listJobs with no filters is the bare feed URL', async () => {
    await listJobs();
    expect(globalThis.fetch).toHaveBeenCalledWith(apiUrl('/zkmarket/jobs'), undefined);
  });

  it('getJob URI-encodes the id', async () => {
    await getJob('a/b');
    expect(globalThis.fetch).toHaveBeenCalledWith(apiUrl('/zkmarket/jobs/a%2Fb'), undefined);
  });

  it('getSpendPlan binds prover_addr as an encoded query parameter', async () => {
    await getSpendPlan('job-1', 'kaspatest:qq0example');
    const q = new URLSearchParams({ prover_addr: 'kaspatest:qq0example' });
    expect(globalThis.fetch).toHaveBeenCalledWith(
      apiUrl(`/zkmarket/jobs/job-1/spend-plan?${q.toString()}`),
      undefined,
    );
  });

  it('submitProof refuses empty, dummy, and any other proof without calling the network', async () => {
    const long = 'ab'.repeat(40);
    for (const proofHex of ['', '00', 'dummy', 'aa', long]) {
      globalThis.fetch = vi.fn(async () => respond(200, { ok: true }));
      const res = await submitProof('job-1', { proof_hex: proofHex });
      expect(res.available).toBe(true);
      expect(res.ok).toBe(false);
      expect(res.error).toMatch(/constructed proof/);
      expect(globalThis.fetch).not.toHaveBeenCalled();
    }
  });

  it('createJob POSTs the job record as JSON to the jobs route', async () => {
    const body = { network: 'testnet-12', deploy_tx_id: 'tx0', circuit_id: 'chess_v1' };
    await createJob(body);
    expect(globalThis.fetch).toHaveBeenCalledWith(apiUrl('/zkmarket/jobs'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  });
});
