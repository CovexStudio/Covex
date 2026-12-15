// Byte identity with the hash-pin WinnerPayout source.
// silverc 1548bbdd compiles it to 333 bytes when the constructor holds a
// 32-byte key hash, fee 1000, a 32-byte funder, timeout 100, and a 32-byte
// match id. A raw verifying key in the redeem is 584 bytes, past the
// 520-byte pre-activation push. This page does not fund that redeem.
// A local engine replay accepted one recompile whose constructor
// hash is blake2b of the verifying key in that run. payoutFundable stays
// false, and this page still does not show a lock address.

import { bytesToHex, pushData, push65 } from './redeemer/covenantRedeemer.js';

export const MAX_ELEMENT = 520;
export const MEASURED_REDEEM_LEN = 333;
export const PAY_TAG = Uint8Array.from([0xd3, 0xc3, 0x86, 0xa5]);
export const REFUND_TAG = Uint8Array.from([0x17, 0xa2, 0x02, 0x7b]);
export const SITE_PROOF_SENTENCE = 'Covex does not build the proof. This circuit binds a key and does not decide a game.';
export const CLOSED_SENTENCE = 'A recorded engine run accepted this source when the constructor hash is the blake2b of the verifying key used in the proof. The pay output is the winner key at the input amount minus the miner fee. The refund output is the funder key, for that same amount, after the timeout. That run used a compute allowance large enough for the precompile. It is not a broadcast and not a mainnet spend. The sample hash on this form is not that key. This page does not show a lock address and does not send KAS.';

export const WINNER_PAYOUT_SOURCE = `pragma silverscript ^0.1.0;

contract WinnerPayout(
    byte[32] verifyingKeyHash,
    int minerFee,
    pubkey funder,
    int timeout,
    byte[32] matchId
) {
    entry pay(byte[] proof, pubkey winner, byte[32] statement, byte[] verifyingKey) {
        require(blake2b(verifyingKey) == verifyingKeyHash);
        byte[] locked = OpNum2Bin(tx.inputs[this.activeInputIndex].value, 8);
        byte[] preimage = byte[](winner) + locked + byte[](statement) + byte[](matchId);
        byte[32] digest = blake2b(preimage);
        byte[32] mask = byte[32](0xffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff1f);
        g16.verify(verifyingKey, proof, byte[32](digest & mask));
        require(tx.outputs.length == 1);
        require(tx.outputs[0].scriptPubKey == byte[](new ScriptPubKeyP2PK(winner)));
        require(tx.outputs[0].value == tx.inputs[this.activeInputIndex].value - minerFee);
    }

    entry refund(sig s) {
        require(this.ageDaa >= timeout);
        require(tx.outputs.length == 1);
        require(tx.outputs[0].scriptPubKey == byte[](new ScriptPubKeyP2PK(funder)));
        require(tx.outputs[0].value == tx.inputs[this.activeInputIndex].value - minerFee);
        require(checkSig(s, funder));
    }
}
`;

export function isWinnerPayout(source) {
  return String(source ?? '') === WINNER_PAYOUT_SOURCE;
}

/** Always false. The recorded engine accept does not open a lock address or a send. */
export function payoutFundable() {
  return false;
}

function concatParts(parts) {
  let total = 0;
  for (const part of parts) total += part.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const part of parts) {
    out.set(part, off);
    off += part.length;
  }
  return out;
}

function requireBytes(value, label) {
  if (!(value instanceof Uint8Array)) throw new Error(`${label} is missing`);
  if (value.length < 1 || value.length > MAX_ELEMENT) {
    throw new Error(`${label} must be 1 to ${MAX_ELEMENT} bytes`);
  }
  return value;
}

function requireExact(value, label, size) {
  if (!(value instanceof Uint8Array)) throw new Error(`${label} is missing`);
  if (value.length !== size) throw new Error(`${label} must be exactly ${size} bytes`);
  return value;
}

export function buildPayWitness({ proof, winner, statement, verifyingKey }) {
  return concatParts([
    pushData(requireBytes(proof, 'proof')),
    pushData(requireExact(winner, 'winner', 32)),
    pushData(requireExact(statement, 'statement', 32)),
    pushData(requireBytes(verifyingKey, 'verifying key')),
    pushData(PAY_TAG),
  ]);
}

export function buildRefundWitness({ signature }) {
  return concatParts([
    push65(requireExact(signature, 'signature', 64)),
    pushData(REFUND_TAG),
  ]);
}

export function payTagHex() {
  return bytesToHex(PAY_TAG);
}

export function refundTagHex() {
  return bytesToHex(REFUND_TAG);
}
