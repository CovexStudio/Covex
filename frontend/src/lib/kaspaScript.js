// A redeem script Kaspa can lock, pasted as hex. This is not a SilverScript
// compile and it does not build a proof. The lock is the P2SH commitment
// aa20 || blake2b256(redeem) || 87, the same bytes expectedP2shScriptHex builds.

import { blake2b } from '@noble/hashes/blake2b';

export function normalizeScriptHex(value) {
  return String(value ?? '').trim().replace(/^0x/i, '').replace(/\s+/g, '').toLowerCase();
}

function bytesToHex(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) out += bytes[i].toString(16).padStart(2, '0');
  return out;
}

/** Hex of the 35-byte P2SH locking script for a redeem. */
export function p2shLockHex(redeem) {
  const hash = blake2b(redeem, { dkLen: 32 });
  const script = new Uint8Array(35);
  script[0] = 0xaa;
  script[1] = 0x20;
  script.set(hash, 2);
  script[34] = 0x87;
  return bytesToHex(script);
}

/**
 * Accept any even-length redeem hex. Kaspa decides which opcodes run.
 * Success here is "these are the bytes". It is not an engine check and
 * it is not a constructed proof.
 */
export function kaspaScriptArtifact(raw) {
  const scriptHex = normalizeScriptHex(raw);
  if (!scriptHex || scriptHex.length % 2 !== 0 || !/^[0-9a-f]+$/.test(scriptHex)) {
    return { ok: false, error: 'A Kaspa redeem script is an even number of hex bytes.' };
  }
  const redeem = new Uint8Array(scriptHex.length / 2);
  for (let i = 0; i < redeem.length; i += 1) {
    redeem[i] = Number.parseInt(scriptHex.slice(i * 2, i * 2 + 2), 16);
  }
  return {
    ok: true,
    result: {
      success: true,
      language: 'script',
      contract_name: 'Redeem script',
      script_hex: scriptHex,
      lock_script_hex: p2shLockHex(redeem),
      bytecode_len: redeem.length,
      exec_verified: false,
      verification: 'unchecked',
    },
  };
}
