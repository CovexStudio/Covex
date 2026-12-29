import { describe, it, expect } from 'vitest';
import { ctorMapOf, registerInstance } from '../lib/gameRegistration.js';
import { estimateSpendFee, NETWORK_FEE_SOMPI } from '../lib/gamePlay.js';

describe('create fixes (mainnet creates)', () => {
  it('posts the request ctor map, never the prepared array', () => {
    expect(ctorMapOf({ ctor: { a: 1 } }, { ctor: [1, 2] })).toEqual({ ctor: { a: 1 } });
    expect(ctorMapOf({}, { ctor: [1, 2] })).toEqual({});
    expect(ctorMapOf({}, { ctor: { b: 2 } })).toEqual({ ctor: { b: 2 } });
  });
  it('retries registration while the node says not unspent yet', async () => {
    const replies = [{ ok: false, status: 409 }, { ok: false, status: 409 }, { ok: true, status: 200 }];
    let n = 0;
    const r = await registerInstance('k', {}, { post: async () => replies[n++], sleep: async () => {} });
    expect(r.ok).toBe(true); expect(n).toBe(3);
    n = 0;
    const r2 = await registerInstance('k', {}, { post: async () => { n += 1; return { ok: false, status: 422 }; }, sleep: async () => {} });
    expect(r2.status).toBe(422); expect(n).toBe(1);
  });
  it('pays at least the node minimum for a create', () => {
    expect(NETWORK_FEE_SOMPI).toBeGreaterThanOrEqual(1224400);
    const plan = { inputs: [{ signature_script_hex: 'aa'.repeat(400), compute_budget: 11 }], outputs: [{ script_public_key_hex: 'bb'.repeat(40) }] };
    expect(estimateSpendFee(plan, { extraInputs: 1 })).toBeGreaterThanOrEqual(2000000);
  });
});
