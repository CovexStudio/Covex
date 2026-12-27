import { opcodeReadiness } from './opcodePolicy.js';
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

// This is the editor's limit. The site rail and genesis record share it.
// Kaspa separately meters the entire signature script, including the witness.
export const EDITOR_REDEEM_LIMIT = 10_000;
const instructionSet = new Map(ATLAS.opcodes.table.map(row => [row.byte, row]));

function scan(scriptHex, checkPolicy) {
  const hex = normalizeScriptHex(scriptHex);
  if (!hex || hex.length % 2 !== 0 || !/^[0-9a-f]+$/.test(hex)) {
    return { error: 'Use an even number of hexadecimal digits for a Kaspa script.' };
  }
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  const found = [];
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < bytes.length;) {
    const start = i;
    const op = bytes[i++];
    if (checkPolicy) {
      const row = instructionSet.get(op);
      if (op === 0xa6) {
        return { error: 'Unsupported Kaspa opcode 0xa6 at byte ' + start + '. ' + opcodeReadiness(op,'compile').reason };
      }
      if (!row?.engine_executable) {
        const why = row?.class === 'disabled' ? 'disabled' : row?.class === 'always-illegal' ? 'always illegal' : 'unassigned';
        return { error: 'Unsupported Kaspa opcode ' + (row?.name || 'unknown') + ' (0x' + op.toString(16).padStart(2, '0') +
          ') at byte ' + start + '. This instruction is ' + why + '. Use an enabled opcode or push the value as data.' };
      }
    }
    found.push(op);
    if (op < 1 || op > 0x4e) continue;
    const width = op <= 75 ? 0 : 2 ** (op - 0x4c);
    if (i + width > bytes.length) {
      return { incomplete: true, error: 'Incomplete data push at byte ' + start + '. Provide a ' + width + '-byte little-endian length.' };
    }
    const n = width === 4 ? view.getUint32(i, true) : width === 2 ? view.getUint16(i, true) : width === 1 ? bytes[i] : op;
    i += width;
    if (n > bytes.length - i) {
      return { incomplete: true, error: 'Incomplete data push at byte ' + start + '. Expected ' + n + ' bytes, found ' +
        (bytes.length - i) + '. Check the length or supply the missing data.' };
    }
    i += n;
  }
  return { found };
}

/** Decode every instruction boundary, including disabled bytes, for disassembly. */
export function walkOpcodes(scriptHex) {
  return scan(scriptHex, false).found || null;
}

export function scriptDefect(hex, { editing = false } = {}) {
  const code = normalizeScriptHex(hex);
  if (code.length > 2 * EDITOR_REDEEM_LIMIT) return 'This editor accepts at most 10,000 redeem bytes. Shorten the script or reduce pushed data.';
  const result = scan(code, true);
  return editing && result.incomplete ? null : result.error || null;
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
