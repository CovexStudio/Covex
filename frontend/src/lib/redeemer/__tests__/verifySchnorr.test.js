// verifySchnorr.test.js - the encoding gates on the ONE verification boundary.
//
// These exist because of a trap in @noble/curves 1.8.1: the three ensureBytes calls inside
// schnorrVerify sit OUTSIDE its try block, so a wrong-length signature, a 33-byte compressed
// public key, or a non-hex string THROWS out of the library rather than returning false. A
// caller that wrapped the call in a try and did anything other than refuse on the throw would
// turn malformed bytes into a pass. Every shape below must land on a refusal, and the throw and
// the false verdict must be indistinguishable to the caller.

import { describe, it, expect } from 'vitest';
import { schnorr } from '@noble/curves/secp256k1';
import {
  normalizeSig64,
  sig64Hex,
  xonlyHex,
  msg32Hex,
  assertSchnorrVerifies,
  schnorrVerifiesAgainst,
} from '../verifySchnorr.js';
import { bytesToHex, hexToBytes, push65 } from '../covenantRedeemer.js';

const PRIV = '11'.repeat(32);
const XONLY = bytesToHex(schnorr.getPublicKey(PRIV));
const OTHER_XONLY = bytesToHex(schnorr.getPublicKey('22'.repeat(31) + '09'));
const MSG = 'a'.repeat(64); // any 32-byte digest
const SIG = bytesToHex(schnorr.sign(MSG, PRIV));

describe('the @noble ensureBytes trap: malformed shapes must refuse, never throw out of a caller', () => {
  it('a 33-byte compressed pubkey THROWS inside @noble rather than returning false', () => {
    // The trap itself, asserted against the installed library so a version bump that fixes it
    // (or makes it worse) is visible here rather than in production.
    expect(() => schnorr.verify(SIG, MSG, `02${XONLY}`)).toThrow();
    expect(() => schnorr.verify('ab'.repeat(63), MSG, XONLY)).toThrow();
  });

  it('the boundary turns every one of those into a refusal', () => {
    expect(() => assertSchnorrVerifies(SIG, MSG, `02${XONLY}0`)).toThrow(/x-only public key/i);
    expect(() => assertSchnorrVerifies('ab'.repeat(63), MSG, XONLY)).toThrow(/64-byte/i);
    expect(schnorrVerifiesAgainst('nothexatall', MSG, XONLY)).toBe(false);
  });
});

describe('assertSchnorrVerifies: one gate, one verdict', () => {
  it('POSITIVE: a real signature over the real digest by the real key passes', () => {
    expect(assertSchnorrVerifies(SIG, MSG, XONLY)).toBe(true);
  });

  it('NEGATIVE: a different key refuses', () => {
    expect(() => assertSchnorrVerifies(SIG, MSG, OTHER_XONLY)).toThrow();
  });

  it('NEGATIVE: a different message refuses', () => {
    expect(() => assertSchnorrVerifies(SIG, 'b'.repeat(64), XONLY)).toThrow();
  });

  it('NEGATIVE: a garbage signature of the right length refuses', () => {
    expect(() => assertSchnorrVerifies('cd'.repeat(64), MSG, XONLY)).toThrow();
  });

  it('throws the caller-supplied refusal verbatim, so the message can name the next step', () => {
    expect(() => assertSchnorrVerifies('cd'.repeat(64), MSG, XONLY, 'Refusing to submit: do X.'))
      .toThrow('Refusing to submit: do X.');
  });
});

describe('signature framing is unwrapped before it reaches the verifier', () => {
  it('accepts the 66-byte push framing [0x41 || sig64 || 0x01] a wallet finalizes', () => {
    const framed = push65(hexToBytes(SIG));
    expect(framed.length).toBe(66);
    expect(sig64Hex(framed)).toBe(SIG);
    expect(assertSchnorrVerifies(framed, MSG, XONLY)).toBe(true);
    expect(assertSchnorrVerifies(bytesToHex(framed), MSG, XONLY)).toBe(true);
  });

  it('accepts the 65-byte sig64 || sighashtype form', () => {
    expect(sig64Hex(`${SIG}01`)).toBe(SIG);
    expect(assertSchnorrVerifies(`${SIG}01`, MSG, XONLY)).toBe(true);
  });

  it('accepts a bare 64-byte signature unchanged', () => {
    expect(sig64Hex(SIG)).toBe(SIG);
    expect(sig64Hex(hexToBytes(SIG))).toBe(SIG);
  });

  it('REJECTS a 63-byte blob by length, naming the expected form', () => {
    expect(() => sig64Hex('cd'.repeat(63))).toThrow(/64-byte/i);
    expect(() => normalizeSig64(new Uint8Array(63))).toThrow(/64-byte/i);
  });

  it('REJECTS odd-length and non-hex signature strings rather than passing them through', () => {
    expect(() => sig64Hex('abc')).toThrow(/even-length hex/i);
    expect(() => sig64Hex('zz'.repeat(64))).toThrow(/even-length hex/i);
  });
});

describe('key and message normalization', () => {
  it('unwraps a 33-byte compressed key (02/03 || x) to its x-only form', () => {
    expect(xonlyHex(`02${XONLY}`)).toBe(XONLY);
    expect(xonlyHex(`03${XONLY}`)).toBe(XONLY);
  });

  it('normalizes a 0x prefix and uppercase rather than handing them to @noble', () => {
    expect(xonlyHex(`0x${XONLY.toUpperCase()}`)).toBe(XONLY);
    expect(sig64Hex(`0X${SIG.toUpperCase()}`)).toBe(SIG);
    expect(msg32Hex(`0x${MSG.toUpperCase()}`)).toBe(MSG);
    // And the normalized forms still verify, so normalization is lossless.
    expect(assertSchnorrVerifies(`0X${SIG.toUpperCase()}`, `0x${MSG.toUpperCase()}`, `0x${XONLY.toUpperCase()}`)).toBe(true);
  });

  it('REJECTS a key that is not 32 bytes and a message that is not 32 bytes', () => {
    expect(() => xonlyHex('ab'.repeat(20))).toThrow(/x-only public key/i);
    expect(() => msg32Hex('ab'.repeat(20))).toThrow(/32-byte digest/i);
  });

  it('REJECTS types that are not a string or bytes, instead of coercing them', () => {
    expect(() => sig64Hex(null)).toThrow();
    expect(() => sig64Hex(12345)).toThrow();
    expect(() => xonlyHex({})).toThrow();
  });
});

describe('schnorrVerifiesAgainst is diagnostic only and never grants anything', () => {
  it('agrees with the gate on a valid signature', () => {
    expect(schnorrVerifiesAgainst(SIG, MSG, XONLY)).toBe(true);
  });

  it('returns false rather than throwing for every malformed shape', () => {
    for (const bad of ['cd'.repeat(63), 'zz'.repeat(64), '', null, 42]) {
      expect(schnorrVerifiesAgainst(bad, MSG, XONLY)).toBe(false);
    }
    expect(schnorrVerifiesAgainst(SIG, 'ab', XONLY)).toBe(false);
    expect(schnorrVerifiesAgainst(SIG, MSG, 'ab')).toBe(false);
  });
});
