// A redeem script Kaspa can lock, pasted as hex. This is not a SilverScript
// compile and it does not build a proof. The lock is the P2SH commitment
// aa20 || blake2b256(redeem) || 87, the same bytes expectedP2shScriptHex builds.

import ATLAS from '../generated/covenant-atlas.json';
import { blake2b } from '@noble/hashes/blake2b';

export function normalizeScriptHex(value) {
  return String(value ?? '').trim().replace(/^0x/i, '').replace(/\s+/g, '').toLowerCase();
}

function bytesToHex(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) out += bytes[i].toString(16).padStart(2, '0');
  return out;
}

/** Opcode bytes in execution order. Push payloads are skipped. Null when the script is cut off. */
export function walkOpcodes(scriptHex) {
  const hex = normalizeScriptHex(scriptHex);
  if (!hex || hex.length % 2 !== 0 || !/^[0-9a-f]+$/.test(hex)) return null;
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  const found = [];
  let i = 0;
  while (i < bytes.length) {
    const op = bytes[i];
    if (op >= 1 && op <= 0x4b) {
      if (i + 1 + op > bytes.length) return null;
      found.push(op);
      i += 1 + op;
      continue;
    }
    if (op === 0x4c) {
      if (i + 2 > bytes.length) return null;
      const n = bytes[i + 1];
      if (i + 2 + n > bytes.length) return null;
      found.push(op);
      i += 2 + n;
      continue;
    }
    if (op === 0x4d) {
      if (i + 3 > bytes.length) return null;
      const n = bytes[i + 1] | (bytes[i + 2] << 8);
      if (i + 3 + n > bytes.length) return null;
      found.push(op);
      i += 3 + n;
      continue;
    }
    if (op === 0x4e) {
      if (i + 5 > bytes.length) return null;
      const n = new DataView(bytes.buffer).getUint32(i + 1, true);
      if (i + 5 + n > bytes.length) return null;
      found.push(op);
      i += 5 + n;
      continue;
    }
    found.push(op);
    i += 1;
  }
  return found;
}

const instructionSet = new Map(ATLAS.opcodes.table.map(row => [row.byte, row]));

export function scriptDefect(hex) {
  const ops = walkOpcodes(hex);
  if (!ops) return 'Incomplete Kaspa script. Check each data push and its byte length.';
  for (const [index, byte] of ops.entries()) {
    const row = instructionSet.get(byte);
    if (!row?.engine_executable) {
      return `Unsupported Kaspa opcode ${row?.name || 'unknown'} (0x${byte.toString(16).padStart(2, '0')}) at instruction ${index + 1}. Use an enabled opcode.`;
    }
  }
  return null;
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
 * Check instruction boundaries and enabled bytes. Execution still depends on the witness.
 * Success here is "these are the bytes". It is not an engine check and
 * it is not a constructed proof.
 */
export function kaspaScriptArtifact(raw) {
  const scriptHex = normalizeScriptHex(raw);
  if (!scriptHex || scriptHex.length % 2 !== 0 || !/^[0-9a-f]+$/.test(scriptHex)) {
    return { ok: false, error: 'A Kaspa redeem script is an even number of hex bytes.' };
  }
  const error = scriptDefect(scriptHex);
  if (error) return { ok: false, error };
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
