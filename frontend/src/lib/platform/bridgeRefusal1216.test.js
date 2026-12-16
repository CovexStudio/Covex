// bridgeRefusal1216.test.js - every refusal on the Covex page side of the bridge names the
// request, so the site's call settles instead of waiting for its timeout (2026-12-16).
import { describe, it, expect } from 'vitest';
import { parseRequest, startBridge } from './bridge.js';

function harness(handlers) {
  const replies = [];
  const frameWin = { postMessage: (m) => replies.push(m) };
  let onMsg = null;
  const win = { addEventListener: (_, f) => { onMsg = f; }, removeEventListener: () => {} };
  startBridge({ frame: { contentWindow: frameWin }, handlers, win });
  return { replies, send: (data) => onMsg({ source: frameWin, data }) };
}

describe('bridge refusals carry the request id', () => {
  it('an oversized single message is refused with its id', () => {
    const r = parseRequest({ cvx: 1, id: 'big1', method: 'wallet.signMessage', params: { message: 'x'.repeat(70 * 1024) } });
    expect(r).toEqual({ ok: false, id: 'big1', error: 'Message is too large.' });
  });
  it('bad params are refused with the id', async () => {
    const h = harness({ 'wallet.signMessage': async () => 'never' });
    await h.send({ cvx: 1, id: 'bad1', method: 'wallet.signMessage', params: { message: '' } });
    expect(h.replies[0]).toMatchObject({ id: 'bad1', ok: false });
    expect(h.replies[0].error).toMatch(/^Bad params for wallet.signMessage/);
  });
  it('a handler refusal, such as the guard or a cancel, reaches the site with its words', async () => {
    const refusal = 'This message starts like a transaction signature hash, so it is not signed as a message.';
    const h = harness({ 'wallet.signMessage': async () => { throw new Error(refusal); } });
    await h.send({ cvx: 1, id: 'g1', method: 'wallet.signMessage', params: { message: 'TransactionSigningHashECDSA test', hash: 'sha256' } });
    expect(h.replies[0]).toEqual({ cvx: 1, id: 'g1', ok: false, error: refusal });
  });
  it('an unknown method is refused with the id', async () => {
    const h = harness({});
    await h.send({ cvx: 1, id: 'u1', method: 'wallet.nope', params: {} });
    expect(h.replies[0]).toMatchObject({ id: 'u1', ok: false });
  });
});
