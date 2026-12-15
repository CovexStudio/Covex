import { schnorr } from '@noble/curves/secp256k1';
import { describe, expect, it } from 'vitest';
import { amountSignJson, signAmountSighash } from './amountSignRequest.js';

const FIXTURE_KEY = new Uint8Array(32).fill(0x11);

describe('amount-state signature request', () => {
  it('round-trips the keep sighash and a changed output invalidates it', () => {
    const keep = amountSignJson(1000);
    const lower = amountSignJson(900);
    expect(keep.ok).toBe(true);
    expect(keep.signed).toBe(false);
    expect(keep.broadcast).toBe(false);
    expect(keep.feeSompi).toBe(0);
    expect(keep.inputSompi).toBe(1000);
    expect(keep.outputSompi).toBe(1000);
    expect(keep.outputState).toBe(1000);
    expect(keep.sighashHex).toMatch(/^[0-9a-f]{64}$/);
    expect(lower.sighashHex).not.toBe(keep.sighashHex);
    expect(keep.reason).toContain('does not hold a key');
    expect(keep.reason).toContain('does not submit');
    const signed = signAmountSighash({ toAmount: 1000, privateKey: FIXTURE_KEY });
    expect(signed.signed).toBe(true);
    expect(signed.broadcast).toBe(false);
    expect(schnorr.verify(signed.signatureHex, keep.sighashHex, signed.publicKey)).toBe(true);
    expect(schnorr.verify(signed.signatureHex, lower.sighashHex, signed.publicKey)).toBe(false);
    const high = amountSignJson(1001);
    expect(high.ok).toBe(false);
    expect(high.signed).toBe(false);
    expect(high.broadcast).toBe(false);
  });
});
