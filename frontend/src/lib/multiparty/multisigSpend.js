// multisigSpend.js - pure m-of-n multisig SPEND logic (multi-party plan I2):
// read the true quorum from the ON-CHAIN redeem script, validate every co-signature
// in the browser against the exact spend sighash, and select exactly m signatures
// in script order for submission.
//
// WHY: the backend has always accepted a true m-subset (covenant_builder.rs
// assemble_noncustodial_satisfier: "Missing members are skipped (an m-of-n
// subset)"), but the old UI over-required all n signatures and forwarded pasted
// co-signatures UNVALIDATED - a corrupted or wrong-parameter co-signature was only
// discovered as a node rejection after a server round-trip. This module makes the
// on-chain quorum the source of truth and catches a bad co-signature locally,
// before anything is submitted.
//
// FAIL-CLOSED DISCIPLINE (money path):
//   - The redeem script is parsed strictly: exactly `OP_m <32-byte key pushes> OP_n
//     OpCheckMultiSig` (the layout backend redeem_multisig / rusty-kaspa
//     multisig_redeem_script emits for 1 <= m <= n <= 16). Anything else - ECDSA
//     multisig, trailing bytes, quorum/key-count mismatch, duplicate members - is
//     refused with the reason, never guessed at.
//   - ANY invalid pasted line poisons the submission, even if quorum is met without
//     it: a corrupted signature means a co-signer must resend, and silently dropping
//     it would hide the corruption from both parties.
//   - Exactly m signatures are emitted (the satisfier must push exactly `required`
//     signatures - covenant_builder.rs:966), in SCRIPT (pubkey) order, the order
//     OpCheckMultiSig pops.
//
// Gates: __tests__/multisigSpend.test.js (the plan's I2 acceptance list, red-first,
// byte-checked against tests/fixtures/satisfier_golden.json).

import { schnorr } from '@noble/curves/secp256k1';
import { hexToBytes, bytesToHex } from '../redeemer/covenantRedeemer';

const OP_1 = 0x51;
const OP_16 = 0x60;
const OP_DATA_32 = 0x20;
const OP_CHECKMULTISIG = 0xae;        // schnorr variant (the one every Covex multisig uses)
const OP_CHECKMULTISIG_ECDSA = 0xaf;  // NOT satisfiable by schnorr member signatures

const short = (x) => `${String(x).slice(0, 12)}…`;

/**
 * Parse an m-of-n multisig redeem script. STRICT: accepts exactly the layout the
 * backend emits (`OP_m <32-byte pushes> OP_n OpCheckMultiSig`, small-int opcodes,
 * so 1 <= m <= n <= 16) and throws an actionable error on anything else.
 *
 * @param {string} redeemHex
 * @returns {{ required: number, total: number, members: string[] }} members in SCRIPT order (lowercase 64-hex)
 */
export function parseMultisigRedeem(redeemHex) {
  const hex = String(redeemHex ?? '').trim().replace(/^0x/i, '').toLowerCase();
  if (!hex) throw new Error('No redeem script supplied.');
  const b = hexToBytes(hex); // throws on non-hex / odd length
  // Minimum: OP_m + one 33-byte key push + OP_n + OpCheckMultiSig = 36 bytes.
  if (b.length < 36) throw new Error('This is not a multisig redeem script (too short to hold a quorum and a member key).');
  if (b[0] < OP_1 || b[0] > OP_16) {
    throw new Error('This is not a supported multisig redeem script: it does not begin with an OP_1..OP_16 quorum (this app supports 1..16 members).');
  }
  const required = b[0] - (OP_1 - 1);
  const members = [];
  let i = 1;
  while (i < b.length && b[i] === OP_DATA_32) {
    if (i + 33 > b.length) throw new Error('Truncated multisig redeem script: a member-key push runs past the end.');
    members.push(bytesToHex(b.slice(i + 1, i + 33)));
    i += 33;
  }
  if (members.length === 0) {
    throw new Error('This is not a multisig redeem script: no 32-byte member-key pushes follow the quorum.');
  }
  if (i >= b.length) throw new Error('Truncated multisig redeem script: the declared member count is missing.');
  if (b[i] < OP_1 || b[i] > OP_16) {
    throw new Error('This is not a supported multisig redeem script: the member count after the keys is not OP_1..OP_16.');
  }
  const total = b[i] - (OP_1 - 1);
  i += 1;
  if (i >= b.length) throw new Error('Truncated multisig redeem script: OpCheckMultiSig is missing.');
  if (b[i] === OP_CHECKMULTISIG_ECDSA) {
    throw new Error('This redeem script uses the ECDSA OpCheckMultiSig variant, which schnorr member signatures cannot satisfy. This app supports the schnorr multisig only.');
  }
  if (b[i] !== OP_CHECKMULTISIG) {
    throw new Error('This is not a multisig redeem script: the terminal opcode is not OpCheckMultiSig.');
  }
  i += 1;
  if (i !== b.length) {
    throw new Error('This is not a plain multisig redeem script: unexpected bytes after OpCheckMultiSig. (Composite scripts are not spendable through this m-of-n flow.)');
  }
  if (total !== members.length) {
    throw new Error(`Malformed multisig redeem: it declares ${total} members but lists ${members.length} keys.`);
  }
  if (required > total) {
    throw new Error(`Unspendable quorum: the redeem requires ${required} signatures but has only ${total} member keys (required exceeds members).`);
  }
  const seen = new Set();
  for (let k = 0; k < members.length; k++) {
    if (seen.has(members[k])) {
      throw new Error(`This multisig lists a duplicate member key (${short(members[k])}). One signature would count twice toward the quorum, so this app refuses to spend it.`);
    }
    seen.add(members[k]);
  }
  return { required, total, members };
}

/**
 * Parse pasted co-signature lines. One entry per non-empty line, format
 * `<member_xonly>:<signature_hex>` (":", "," or whitespace separators; optional 0x
 * prefixes; any hex case). Malformed lines come back with a 1-based `line` number
 * and an `error` - they are NEVER silently dropped.
 *
 * @param {string} text
 * @returns {Array<{ line: number, raw: string, xonly?: string, sig?: string, error?: string }>}
 */
export function parseCosigLines(text) {
  const out = [];
  const lines = String(text ?? '').split('\n');
  for (let n = 0; n < lines.length; n++) {
    const raw = lines[n].trim();
    if (!raw) continue;
    const line = n + 1;
    const parts = raw.split(/[:\s,]+/).filter(Boolean).map((s) => s.replace(/^0x/i, '').toLowerCase());
    if (parts.length !== 2) {
      out.push({ line, raw, error: `line ${line}: expected <member_xonly>:<signature_hex> (two hex values), got ${parts.length} value(s).` });
      continue;
    }
    const [xonly, sig] = parts;
    if (!/^[0-9a-f]{64}$/.test(xonly)) {
      out.push({ line, raw, error: `line ${line}: the member key must be the 64-hex x-only public key (32 bytes), got ${xonly.length} characters.` });
      continue;
    }
    if (!/^[0-9a-f]{128}$/.test(sig)) {
      out.push({ line, raw, error: `line ${line}: the signature must be the 128-hex BIP340 signature (64 bytes, no sighash-type byte), got ${sig.length} characters.` });
      continue;
    }
    out.push({ line, raw, xonly, sig });
  }
  return out;
}

// schnorr.verify that never throws (noble throws on malformed points; a malformed
// co-signature must surface as "does not verify", not as an exception).
function verifies(sigHex, msgHex, xonlyHex) {
  try {
    return schnorr.verify(sigHex, msgHex, xonlyHex) === true;
  } catch {
    return false;
  }
}

/**
 * Validate all available signatures against the spend sighash and select EXACTLY the
 * m the satisfier needs, in script order. The single entry point for both spend
 * surfaces (EnforcedDeploy session spends and the Recover offline flow).
 *
 * @param {object} p
 * @param {string} p.redeemHex   - the multisig redeem script (quorum source of truth)
 * @param {string} p.sighashHex  - the LOCALLY computed/verified 64-hex spend sighash
 * @param {Array<{xonly?:string, sig?:string, line?:number, error?:string}>} [p.entries]
 *        pre-parsed co-signature entries (parseCosigLines output, or {xonly, sig} pairs)
 * @param {string} [p.text]      - raw pasted text (parsed here) when entries not given
 * @param {{xonly:string, sigHex:string}} [p.local]
 *        the local seat's signature (over the SAME sighash). Counted only if the key
 *        is a member; verified like every other seat (tripwire, not trust).
 * @returns {{ ok: boolean, required: number, total: number, members: string[],
 *            signatures: Array<{signer_xonly:string, signature_hex:string}>,
 *            signedCount: number, signedXonlys: string[], missingXonlys: string[],
 *            usedXonlys: string[], surplusXonlys: string[], errors: string[] }}
 *         ok=true only when every supplied line is valid AND >= m member seats signed;
 *         `signatures` then holds exactly m entries in script (pubkey) order.
 */
export function collectQuorum(p) {
  const { redeemHex, sighashHex, entries, text, local } = p || {};
  const { required, total, members } = parseMultisigRedeem(redeemHex);
  const sighash = String(sighashHex ?? '').trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(sighash)) {
    throw new Error('collectQuorum: sighashHex must be the 64-hex spend sighash.');
  }

  const list = Array.isArray(entries) ? entries : parseCosigLines(text ?? '');
  const errors = [];
  const sigByIndex = new Map(); // memberIndex -> signature_hex

  for (const e of list) {
    if (!e) continue;
    if (e.error) { errors.push(e.error); continue; }
    const xonly = String(e.xonly ?? '').replace(/^0x/i, '').toLowerCase();
    const sig = String(e.sig ?? '').replace(/^0x/i, '').toLowerCase();
    const where = e.line ? `line ${e.line}: ` : '';
    if (!/^[0-9a-f]{64}$/.test(xonly) || !/^[0-9a-f]{128}$/.test(sig)) {
      errors.push(`${where}malformed co-signature entry (need a 64-hex x-only key and a 128-hex signature).`);
      continue;
    }
    const idx = members.indexOf(xonly);
    if (idx === -1) {
      errors.push(`${where}${short(xonly)} is not a member key of this multisig - only the ${total} committed member keys can sign it (wrong key).`);
      continue;
    }
    if (sigByIndex.has(idx)) {
      errors.push(`${where}member ${idx + 1} (${short(xonly)}) is supplied twice - a duplicate seat cannot double-count toward the quorum.`);
      continue;
    }
    if (!verifies(sig, sighash, xonly)) {
      errors.push(`${where}signature does not verify against this spend's sighash for member ${idx + 1} (${short(xonly)}) - it is corrupted, from the wrong key, or was signed over different parameters (wrong sighash). Caught locally; nothing was submitted.`);
      continue;
    }
    sigByIndex.set(idx, sig);
  }

  if (local && local.xonly && local.sigHex) {
    const xonly = String(local.xonly).replace(/^0x/i, '').toLowerCase();
    const sig = String(local.sigHex).replace(/^0x/i, '').toLowerCase();
    const idx = members.indexOf(xonly);
    if (idx !== -1 && !sigByIndex.has(idx)) {
      if (verifies(sig, sighash, xonly)) {
        sigByIndex.set(idx, sig);
      } else {
        errors.push('your own signature failed verification against the locally computed sighash - refusing to proceed (this should never happen; report it).');
      }
    }
    // A non-member local key is simply not a seat (coordinator-only spend) - no error.
  }

  const signedIndices = [...sigByIndex.keys()].sort((a, b) => a - b);
  const signedXonlys = signedIndices.map((i) => members[i]);
  const missingXonlys = members.filter((m) => !signedXonlys.includes(m));
  const base = {
    required,
    total,
    members,
    signedCount: signedIndices.length,
    signedXonlys,
    missingXonlys,
    errors,
  };

  if (errors.length > 0 || signedIndices.length < required) {
    return { ...base, ok: false, signatures: [], usedXonlys: [], surplusXonlys: [] };
  }

  // Exactly m, in script (pubkey) order - the order OpCheckMultiSig pops.
  const usedIndices = signedIndices.slice(0, required);
  const surplusIndices = signedIndices.slice(required);
  return {
    ...base,
    ok: true,
    signatures: usedIndices.map((i) => ({ signer_xonly: members[i], signature_hex: sigByIndex.get(i) })),
    usedXonlys: usedIndices.map((i) => members[i]),
    surplusXonlys: surplusIndices.map((i) => members[i]),
  };
}
