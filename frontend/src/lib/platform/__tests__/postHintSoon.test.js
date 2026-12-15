import { describe, it, expect } from 'vitest';
import { postHintSoon, HINT_DELAYS } from '../api.js';

const err = (status) => Object.assign(new Error('x'), { status });
const wait = () => Promise.resolve();

describe('postHintSoon', () => {
  it('retries while the server says the output is not unspent yet', async () => {
    let n = 0;
    const post = async () => { n += 1; if (n < 3) throw err(409); return { ok: true }; };
    await expect(postHintSoon({}, { wait, post })).resolves.toEqual({ ok: true });
    expect(n).toBe(3);
  });
  it('stops at once on another error', async () => {
    let n = 0;
    const post = async () => { n += 1; throw err(400); };
    await expect(postHintSoon({}, { wait, post })).rejects.toMatchObject({ status: 400 });
    expect(n).toBe(1);
  });
  it('gives up after the last delay', async () => {
    let n = 0;
    const post = async () => { n += 1; throw err(503); };
    await expect(postHintSoon({}, { wait, post, delays: [1, 1] })).rejects.toMatchObject({ status: 503 });
    expect(n).toBe(2);
  });
  it('asks soon after a send so the move shows fast, and keeps trying for over a minute', async () => {
    expect(HINT_DELAYS[0]).toBeLessThanOrEqual(500);
    expect(HINT_DELAYS.slice(0, 4).reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(3500);
    expect(HINT_DELAYS.reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(60000);
    const seen = [];
    let n = 0;
    const post = async () => { n += 1; if (n < 2) throw err(409); return { ok: true }; };
    await postHintSoon({}, { wait: async (ms) => { seen.push(ms); }, post });
    expect(seen).toEqual([350, 650]);
  });
});
