// verifySchnorr.js - the ONE fail-closed BIP340 verification boundary for the covenant
// money paths, and the signature-framing normalizer that feeds it.
//
// WHY THIS FILE EXISTS. Every wallet money path in walletSigner.js used to prove "the
// signature I am about to submit really is over the transaction I rebuilt" by calling
// kaspa-wasm's verifyInputSignature. That export DOES NOT EXIST in the installed
// @onekeyfe/kaspa-wasm build (grep the shipped kaspa.js: zero occurrences; the only verify
// export in kaspa.d.ts is verifyMessage). So the three call sites could never run, each one
// fell into a "cannot verify in this build" refusal, and every wallet-signed deploy failed
// with a message that told the user nothing they could act on. The fix is not to skip the
// check; it is to make the check possible. A Kaspa sighash is signed as a RAW BIP340
// message (the Rust signer does Message::from_digest_slice(sig_hash), there is no second
// hashing layer), so @noble's schnorr.verify over the locally recomputed 32-byte digest is
// the exact same verification, in pure JS, with no wasm to load.
//
// THE TRAP THIS FILE EXISTS TO CONTAIN. In @noble/curves 1.8.1 the three ensureBytes calls
// inside schnorrVerify sit OUTSIDE its try block:
//
//     function schnorrVerify(signature, message, publicKey) {
//         const sig = ensureBytes('signature', signature, 64);
//         const m = ensureBytes('message', message);
//         const pub = ensureBytes('publicKey', publicKey, 32);
//         try { ...
//
// so a wrong-length signature, a 33-byte compressed pubkey, or a non-hex string THROWS out
// of the library instead of returning false. A caller that wrapped the call in a try and
// treated the throw as anything other than a refusal would turn malformed bytes into a pass.
// Here every shape is gated first, the call is wrapped, and a throw and a false verdict land
// in the SAME refusal branch. There is no third outcome.

import { schnorr } from '@noble/curves/secp256k1';
import { hexToBytes, bytesToHex } from './covenantRedeemer.js';

// Strip a 66-byte push-framed signature [0x41, ...sig64, 0x01] or a 65-byte
// [...sig64, sighashtype] down to the bare 64-byte BIP340 signature. Mirrors the
// normalization in covenantRedeemer.signInput so an extracted wallet signature is in the
// SAME canonical form the dev-key path returns (the form push65() re-frames).
//
// Lives here rather than in walletSigner.js so the verification boundary can unwrap a
// wallet's framing itself: feeding a 66-byte push-framed blob straight to schnorr.verify
// throws out of @noble (see the header), and a normalizer the verifier cannot reach is a
// normalizer some future call site will forget.
export function normalizeSig64(bytes) {
  let sig = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (sig.length === 66 && sig[0] === 0x41 && sig[65] === 0x01) {
    sig = sig.slice(1, 65);
  } else if (sig.length === 65) {
    sig = sig.slice(0, 64);
  }
  if (sig.length !== 64) {
    throw new Error(`extracted signature is ${sig.length} bytes, expected a 64-byte BIP340 signature`);
  }
  return sig;
}

// Reduce any signature representation (hex string with or without a 0x prefix, byte array,
// Uint8Array) to the canonical lowercase 128-hex bare BIP340 form, or throw. Uppercase and
// 0x-prefixed hex are normalized here rather than handed to @noble, which would throw on them.
export function sig64Hex(sig) {
  let bytes;
  if (typeof sig === 'string') {
    const h = sig.trim().replace(/^0x/i, '').toLowerCase();
    if (!/^([0-9a-f]{2})+$/.test(h)) {
      throw new Error('signature is not even-length hex; refusing to verify a value that is not a signature');
    }
    bytes = hexToBytes(h);
  } else if (sig instanceof Uint8Array || Array.isArray(sig)) {
    bytes = normalizeSig64(sig);
  } else {
    throw new Error(`signature has an unexpected type (${typeof sig}); refusing to verify it`);
  }
  return bytesToHex(normalizeSig64(bytes));
}

// Reduce a public key to the bare lowercase 32-byte x-only form BIP340 verification takes.
// A 33-byte compressed key (02/03 || x) is unwrapped rather than passed through, because
// @noble throws on a 33-byte publicKey instead of returning false.
export function xonlyHex(key) {
  if (typeof key !== 'string') {
    if (key instanceof Uint8Array || Array.isArray(key)) return xonlyHex(bytesToHex(key instanceof Uint8Array ? key : Uint8Array.from(key)));
    throw new Error(`public key has an unexpected type (${typeof key}); refusing to verify against it`);
  }
  let h = key.trim().replace(/^0x/i, '').toLowerCase();
  if (h.length === 66 && (h.startsWith('02') || h.startsWith('03'))) h = h.slice(2);
  if (!/^[0-9a-f]{64}$/.test(h)) {
    throw new Error('signer key is not a 32-byte x-only public key; refusing to verify against it');
  }
  return h;
}

// Reduce a 32-byte message digest to lowercase 64-hex, or throw.
export function msg32Hex(msg) {
  const h = typeof msg === 'string'
    ? msg.trim().replace(/^0x/i, '').toLowerCase()
    : bytesToHex(msg instanceof Uint8Array ? msg : Uint8Array.from(msg));
  if (!/^[0-9a-f]{64}$/.test(h)) {
    throw new Error('message is not a 32-byte digest; refusing to verify against it');
  }
  return h;
}

/**
 * PROVE that `sig` is a valid BIP340 signature by `xonly` over the 32-byte digest `msg`, or
 * THROW. There is no boolean return and no third outcome: a false verdict and a throw from
 * inside @noble both land in the same refusal, so no caller can accidentally treat a malformed
 * input as a pass.
 *
 * THIS IS THE TERMINAL GATE. Every money path calls it LAST, so a code path that reaches a
 * successful return has provably run a real verification. Diagnostics that ask "did this
 * signature perhaps commit to some other digest" run BEFORE it and can only choose a better
 * refusal message; they can never stand in for it.
 *
 * @param {string|Uint8Array|number[]} sig  - 64 / 65 / push-framed-66 byte signature, or its hex
 * @param {string|Uint8Array} msg           - the 32-byte digest, or its hex
 * @param {string|Uint8Array} xonly         - the signer's x-only key (33-byte compressed accepted)
 * @param {string} [refusal]                - the complete message to throw when it does not verify
 * @returns {true}
 */
export function assertSchnorrVerifies(sig, msg, xonly, refusal) {
  const s = sig64Hex(sig);
  const m = msg32Hex(msg);
  const k = xonlyHex(xonly);
  let ok;
  try {
    ok = schnorr.verify(s, m, k) === true;
  } catch {
    // @noble throws (rather than returning false) on a shape its ensureBytes rejects. The
    // gates above should have caught every such shape, so reaching here means something
    // unmodelled arrived: that is a refusal, never a pass.
    ok = false;
  }
  if (!ok) {
    throw new Error(refusal || 'This signature does not verify against the transaction rebuilt on this device.');
  }
  return true;
}

/**
 * The same verification as a plain boolean, for DIAGNOSTIC comparisons only: "did this
 * signature perhaps commit to some OTHER digest". Callers use it to name a better reason for a
 * refusal they have ALREADY decided on, never to grant one. A true answer from this function is
 * not permission to submit anything; only assertSchnorrVerifies decides that.
 *
 * @returns {boolean} true only when the signature verifies; false on any malformed input too.
 */
export function schnorrVerifiesAgainst(sig, msg, xonly) {
  try {
    return schnorr.verify(sig64Hex(sig), msg32Hex(msg), xonlyHex(xonly)) === true;
  } catch {
    return false;
  }
}
