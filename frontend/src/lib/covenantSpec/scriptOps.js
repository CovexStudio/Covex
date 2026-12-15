// covenantSpec/scriptOps.js (Covenant Creator, details stream, 2026-12-10).
// Reads the compiled Kaspa script itself: splits it into the entries the compiler dispatches on
// (OpDup, the 4 byte entry tag, OpEqual, OpIf) and counts, per entry, the opcodes that decide who
// may spend: signature checks, message signature checks, proofs and lock time checks. The Details
// explainer compares these counts with what it read from the source, so a claim like "anyone can
// send this" is never shown when the compiled script checks a signature.

const OP = {
  OpIf: 0x63, OpNotIf: 0x64, OpElse: 0x67, OpEndIf: 0x68, OpDup: 0x76, OpEqual: 0x87,
};

// Opcodes that check a signature, a signed message or a proof, and the lock time checks.
export const SCRIPT_GATES = Object.freeze({
  0xab: 'ecdsa', // OpCheckSigECDSA
  0xac: 'sig', // OpCheckSig
  0xad: 'sig', // OpCheckSigVerify
  0xae: 'multisig', // OpCheckMultiSig
  0xaf: 'multisig', // OpCheckMultiSigVerify
  0xa9: 'multisig', // OpCheckMultiSigECDSA
  0xd7: 'msgsig', // OpCheckSigFromStack
  0xa6: 'proof', // OpZkPrecompile
  0xb0: 'locktime', // OpCheckLockTimeVerify
  0xb1: 'sequence', // OpCheckSequenceVerify
});

function hexBytes(hex) {
  const h = String(hex || '').replace(/^0x/, '').toLowerCase();
  if (!/^[0-9a-f]*$/.test(h) || h.length % 2) return null;
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** The script as a list of { op, data } (data as hex for pushes). Returns null when it does not decode. */
export function decodeScript(hex) {
  const b = hexBytes(hex);
  if (!b) return null;
  const ops = [];
  let i = 0;
  while (i < b.length) {
    const op = b[i];
    let len = 0; let skip = 1;
    if (op >= 0x01 && op <= 0x4b) len = op;
    else if (op === 0x4c) { len = b[i + 1]; skip = 2; }
    else if (op === 0x4d) { len = b[i + 1] | (b[i + 2] << 8); skip = 3; }
    else if (op === 0x4e) { len = (b[i + 1] | (b[i + 2] << 8) | (b[i + 3] << 16)) + b[i + 4] * 16777216; skip = 5; }
    if (i + skip + len > b.length) return null;
    const data = len ? Array.from(b.slice(i + skip, i + skip + len), (x) => x.toString(16).padStart(2, '0')).join('') : '';
    ops.push({ op, data, at: i });
    i += skip + len;
  }
  return ops;
}

function countGates(ops, from, to) {
  const c = { sig: 0, ecdsa: 0, multisig: 0, msgsig: 0, proof: 0, locktime: 0, sequence: 0 };
  for (let k = from; k < to; k += 1) { const g = SCRIPT_GATES[ops[k].op]; if (g) c[g] += 1; }
  return c;
}

/**
 * Per entry gate counts: { [entryName]: { sig, ecdsa, multisig, msgsig, proof, locktime, sequence } }.
 * `entries` maps entry names to { dispatch_tag } as the compiler reports them. An entry whose tag
 * is not found is left out, so a caller treats it as unknown.
 */
export function entryGates(scriptHex, entries) {
  const ops = decodeScript(scriptHex);
  if (!ops) return null;
  const tags = {};
  for (const [name, e] of Object.entries(entries || {})) if (e?.dispatch_tag) tags[String(e.dispatch_tag).toLowerCase()] = name;
  const out = {};
  for (let k = 0; k + 3 < ops.length; k += 1) {
    if (ops[k].op !== OP.OpDup || ops[k + 2].op !== OP.OpEqual || ops[k + 3].op !== OP.OpIf) continue;
    const name = tags[ops[k + 1].data];
    if (!name || out[name]) continue;
    let depth = 0; let end = ops.length;
    for (let j = k + 4; j < ops.length; j += 1) {
      const op = ops[j].op;
      if (op === OP.OpIf || op === OP.OpNotIf) depth += 1;
      else if (op === OP.OpEndIf) { if (depth === 0) { end = j; break; } depth -= 1; }
      else if (op === OP.OpElse && depth === 0) { end = j; break; }
    }
    out[name] = countGates(ops, k + 4, end);
  }
  return out;
}

/** Gate counts over the whole script (for a script with no dispatch). */
export function scriptGates(scriptHex) {
  const ops = decodeScript(scriptHex);
  return ops ? countGates(ops, 0, ops.length) : null;
}
