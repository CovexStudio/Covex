// walletSendAdapters.test.js
//
// PROVIDER-CONTRACT tests for the connected-wallet PAYMENT path. Every expectation here is
// pinned to a wallet's OWN published source, cited in the test name or comment, so a future
// "simplification" back to the broken shape fails CI instead of silently killing every payment.
//
// What CANNOT be proven here (and is NOT claimed): that a real KasWare/Kastle/Kasperia popup
// accepts these arguments on a live network. No browser extension can be installed or clicked
// in CI. These tests pin the ARGUMENTS WE SEND and the RESULTS WE PARSE against each wallet's
// published/open-source contract; the end-to-end signature still needs the manual test list.

import { describe, it, expect, vi } from 'vitest';
import {
  MAX_SAFE_SOMPI,
  KASTLE_MIN_SEND_SOMPI,
  WALLET_SEND_CONTRACTS,
  sendContractFor,
  prepareSendAmount,
  extractTxId,
  isRealTxId,
  sendWithProvider,
} from '../walletSendAdapters.js';

const ADDR = 'kaspa:qypexampleexampleexampleexampleexampleexampleexampleexample';
const TXID = 'a1'.repeat(32); // 64 hex chars

describe('prepareSendAmount: the amount dialect each wallet actually accepts', () => {
  // REGRESSION GUARD (the bug that broke every connected-wallet payment): sendPayment used to
  // hand sendKaspa a BigInt. KasWare's page provider runs `JSON.stringify(data, null, 2)` on
  // EVERY request (kasware-wallet/extension src/content-script/pageProvider/index.ts `_request`),
  // and JSON.stringify throws on a BigInt, so the promise rejected before the popup opened.
  it('NEVER returns a BigInt for any roster wallet (JSON.stringify would throw)', () => {
    for (const id of Object.keys(WALLET_SEND_CONTRACTS)) {
      const arg = prepareSendAmount(id, 500_000_000n);
      expect(typeof arg, `${id} must not receive a BigInt`).not.toBe('bigint');
      // Proves the value survives the exact serialization KasWare performs.
      expect(() => JSON.stringify({ sompi: arg })).not.toThrow();
    }
  });

  it('KasWare / Kastle / OKX get a NUMBER (documented `sompi: number`)', () => {
    expect(prepareSendAmount('KasWare', 500_000_000n)).toBe(500_000_000);
    expect(prepareSendAmount('Kastle', 500_000_000n)).toBe(500_000_000);
    expect(prepareSendAmount('OKX', 500_000_000n)).toBe(500_000_000);
  });

  // jeanku/kasperia-extension: `sendKaspa = async (toAddress: string, amount: string, options)`
  // then `Number.isInteger(Number(amount)) && num > 0`.
  it('Kasperia gets a decimal STRING (its provider declares `amount: string`)', () => {
    expect(prepareSendAmount('Kasperia', 500_000_000n)).toBe('500000000');
  });

  // forbole/kastle api/background/handlers/kaspa/sendSompi.ts:
  // sompi: z.number().min(Number(0.2 * 10 ** 8), "sompi must be greater than 0.2 KAS")
  it('Kastle refuses below its own 0.2 KAS minimum, with an explanation, before any popup', () => {
    expect(KASTLE_MIN_SEND_SOMPI).toBe(20_000_000n);
    expect(() => prepareSendAmount('Kastle', 19_999_999n)).toThrow(/0\.2 KAS|its own minimum/i);
    expect(prepareSendAmount('Kastle', 20_000_000n)).toBe(20_000_000);
  });

  it('the 0.2 KAS floor is Kastle-specific and is NOT imposed on other wallets', () => {
    expect(prepareSendAmount('KasWare', 1_000n)).toBe(1000);
    expect(prepareSendAmount('Kasperia', 1_000n)).toBe('1000');
  });

  it('refuses a zero/negative amount', () => {
    expect(() => prepareSendAmount('KasWare', 0n)).toThrow(/greater than zero/i);
    expect(() => prepareSendAmount('KasWare', -1n)).toThrow(/greater than zero/i);
  });

  it('refuses an amount that a JS number cannot carry exactly, rather than sending a wrong one', () => {
    expect(() => prepareSendAmount('KasWare', MAX_SAFE_SOMPI + 1n)).toThrow(/too large|precision/i);
    expect(prepareSendAmount('KasWare', MAX_SAFE_SOMPI)).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('rejects a non-BigInt amount instead of coercing one', () => {
    expect(() => prepareSendAmount('KasWare', 5)).toThrow(/BigInt/);
    expect(() => prepareSendAmount('KasWare', '5')).toThrow(/BigInt/);
  });

  it('an unknown wallet id falls back to the safe number dialect, never to a BigInt', () => {
    expect(sendContractFor('SomeFutureWallet').amountType).toBe('number');
    expect(prepareSendAmount('SomeFutureWallet', 7n)).toBe(7);
  });
});

describe('extractTxId: the return shape each wallet actually produces', () => {
  it('passes a bare 64-hex transaction id straight through (Kastle, Kasperia)', () => {
    expect(extractTxId(TXID)).toBe(TXID);
    expect(extractTxId(TXID.toUpperCase())).toBe(TXID);
  });

  // kasware-wallet/extension src/background/controller/wallet.ts sendKaspa pushes
  // `transaction.serializeToSafeJSON()` and returns that string - NOT a txid.
  it('pulls the id out of a KasWare serialized transaction instead of returning the blob', () => {
    const safeJson = JSON.stringify({ id: TXID, version: 0, inputs: [{}], outputs: [{}] });
    expect(extractTxId(safeJson)).toBe(TXID);
    // The failure this replaces: the whole document was surfaced as the "transaction id".
    expect(extractTxId(safeJson)).not.toBe(safeJson);
  });

  it('accepts the other id spellings an undocumented provider may use', () => {
    expect(extractTxId({ transactionId: TXID })).toBe(TXID);
    expect(extractTxId({ txId: TXID })).toBe(TXID);
    expect(extractTxId({ txid: TXID })).toBe(TXID);
    expect(extractTxId({ transaction: { id: TXID } })).toBe(TXID);
  });

  it('returns null rather than guessing when the wallet reports nothing readable', () => {
    expect(extractTxId(null)).toBe(null);
    expect(extractTxId('')).toBe(null);
    expect(extractTxId('not a txid')).toBe(null);
    expect(extractTxId('{ this is not json')).toBe(null);
    expect(extractTxId({ id: 'deadbeef' })).toBe(null); // wrong length: not a txid
    expect(extractTxId({ nothing: 'here' })).toBe(null);
    expect(extractTxId(12345)).toBe(null);
  });
});

// Payment surfaces store a SYNTHETIC local marker ('dev-tx-<ts>', 'pricing-dev-<ts>') to
// correlate a broadcast they are polling for. Those are not transaction ids, and rendering one
// as an explorer link produces a dead link - which is exactly the kind of copy that promises
// something the code cannot do.
describe('isRealTxId: only a real transaction id may become an explorer link', () => {
  it('accepts a 64-hex id and nothing else', () => {
    expect(isRealTxId(TXID)).toBe(true);
    expect(isRealTxId(TXID.toUpperCase())).toBe(true);
    expect(isRealTxId('dev-tx-1754500000000')).toBe(false);
    expect(isRealTxId('pricing-dev-1754500000000')).toBe(false);
    expect(isRealTxId('a1'.repeat(31))).toBe(false); // too short
    expect(isRealTxId(null)).toBe(false);
    expect(isRealTxId(undefined)).toBe(false);
    expect(isRealTxId(12345)).toBe(false);
  });
});

describe('sendWithProvider: connect-time behaviours a UI must handle', () => {
  it('sends through sendKaspa with the wallet-correct amount and returns the real txid', async () => {
    const provider = { sendKaspa: vi.fn(async () => TXID) };
    const res = await sendWithProvider(provider, 'Kastle', ADDR, 500_000_000n);
    expect(provider.sendKaspa).toHaveBeenCalledWith(ADDR, 500_000_000);
    expect(res).toEqual({ sent: true, txid: TXID });
  });

  it('KasWare: the serialized-transaction return is normalized to its id', async () => {
    const provider = { sendKaspa: vi.fn(async () => JSON.stringify({ id: TXID })) };
    const res = await sendWithProvider(provider, 'KasWare', ADDR, 100_000_000n);
    expect(provider.sendKaspa).toHaveBeenCalledWith(ADDR, 100_000_000);
    expect(res.txid).toBe(TXID);
  });

  it('Kasperia: the amount crosses the boundary as a string', async () => {
    const provider = { sendKaspa: vi.fn(async () => TXID) };
    await sendWithProvider(provider, 'Kasperia', ADDR, 100_000_000n);
    expect(provider.sendKaspa).toHaveBeenCalledWith(ADDR, '100000000');
  });

  // USER REJECTION. KasWare and Kasperia both wrap rejections with eth-rpc-errors
  // `serializeError`, so a decline arrives as { code: 4001, message: 'User rejected the request.' }.
  it('propagates a user rejection instead of swallowing it', async () => {
    const rejection = Object.assign(new Error('User rejected the request.'), { code: 4001 });
    const provider = { sendKaspa: vi.fn(async () => { throw rejection; }) };
    await expect(sendWithProvider(provider, 'KasWare', ADDR, 100_000_000n)).rejects.toBe(rejection);
  });

  // WALLET ABSENT.
  it('throws an honest error when there is no provider at all', async () => {
    await expect(sendWithProvider(null, 'KasWare', ADDR, 100_000_000n)).rejects.toThrow(/No wallet connected/i);
  });

  it('throws an honest error when the provider exposes no send method', async () => {
    await expect(sendWithProvider({ getAccounts: () => [] }, 'KasWare', ADDR, 100_000_000n))
      .rejects.toThrow(/does not expose a send method/i);
  });

  // MALFORMED PROVIDER RESPONSE. The money already moved (the call resolved), so this must NOT
  // look like a failure the caller can retry through another path - that would pay twice. It
  // reports sent:true with txid:null, and the caller surfaces "no id reported".
  it('a resolved-but-unparseable response counts as SENT with no id, never as a retryable failure', async () => {
    const provider = { sendKaspa: vi.fn(async () => ({ weird: 'shape' })) };
    const res = await sendWithProvider(provider, 'OKX', ADDR, 100_000_000n);
    expect(res).toEqual({ sent: true, txid: null });
  });

  it('a bad amount is refused BEFORE the provider is called (no popup for a doomed send)', async () => {
    const provider = { sendKaspa: vi.fn(async () => TXID) };
    await expect(sendWithProvider(provider, 'Kastle', ADDR, 1_000n)).rejects.toThrow(/0\.2 KAS|minimum/i);
    expect(provider.sendKaspa).not.toHaveBeenCalled();
  });

  it.each(['sendTransaction','request'])('does not open %s after the user withdraws review',async method=>{
    const provider={[method]:vi.fn(async()=>TXID)};
    const request=new AbortController();
    request.abort(new Error('Review withdrawn'));
    await expect(sendWithProvider(provider,'InApp',ADDR,123456789n,{signal:request.signal})).rejects.toThrow('Review withdrawn');
    expect(provider[method]).not.toHaveBeenCalled();
  });

  it.each(['sendTransaction','request'])('handles a late %s reply without a second dispatch',async method=>{
    const request=new AbortController();
    let finish;
    const pending=new Promise(resolve=>{finish=resolve;});
    pending.cancelCovexReview=vi.fn();
    const provider={[method]:vi.fn(()=>pending)};
    const result=sendWithProvider(provider,'InApp',ADDR,123456789n,{signal:request.signal});
    request.abort(new Error('Check the wallet'));
    finish(TXID);
    await expect(result).rejects.toThrow('Check the wallet');
    expect(provider[method]).toHaveBeenCalledOnce();
    expect(pending.cancelCovexReview).toHaveBeenCalledOnce();
  });

  it('falls back to sendTransaction / request for providers without sendKaspa', async () => {
    const p1 = { sendTransaction: vi.fn(async () => ({ txId: TXID })) };
    expect((await sendWithProvider(p1, 'InApp', ADDR, 100n)).txid).toBe(TXID);
    expect(p1.sendTransaction).toHaveBeenCalledWith({ to: ADDR, amount: 100 });

    const p2 = { request: vi.fn(async () => ({ txid: TXID })) };
    expect((await sendWithProvider(p2, 'InApp', ADDR, 100n)).txid).toBe(TXID);
    expect(p2.request).toHaveBeenCalledWith({ method: 'sendTransaction', params: { to: ADDR, amount: 100 } });
  });
});
