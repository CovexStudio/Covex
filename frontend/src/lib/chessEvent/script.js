// Byte-honest redeem for Kaspa Chess Event.
//
// OP_IF
//   <match_id> <stake> <p1> <p2>   # baked at lock; dropped
//   OP_FALSE                       # Groth16 winner claim is NOT live this session
// OP_ELSE
//   <min_sequence> OpCheckSequenceVerify
//   KIP-10: exactly 1 input, exactly 2 outputs of `stake` to p1 and p2
//   OP_IF <p1> OpCheckSig OP_ELSE <p2> OpCheckSig OP_ENDIF
// OP_ENDIF
//
// Winner branch: no CheckSig, no loser key required. It cannot pay anyone.
// Timeout: either seated player may sign; introspection forces a 50/50 refund.
// Fee default 0.

const OP = {
  False: 0x00,
  If: 0x63,
  Else: 0x67,
  EndIf: 0x68,
  Drop: 0x75,
  EqualVerify: 0x88,
  CheckSig: 0xac,
  CheckSequenceVerify: 0xb1,
  TxInputCount: 0xb3,
  TxOutputCount: 0xb4,
  TxInputIndex: 0xb9,
  TxInputAmount: 0xbe,
  TxOutputAmount: 0xc2,
  TxOutputSpk: 0xc3,
  Sub: 0x94,
  NumEqualVerify: 0x9d,
};

function concat(parts) {
  const n = parts.reduce((a, p) => a + p.length, 0);
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

function hexToBytes(hex) {
  const h = String(hex || '').replace(/^0x/, '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(h)) throw new Error('expected 32-byte hex');
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function scriptNumberLE(n) {
  let v = BigInt(n);
  if (v < 0n) throw new Error('script number must be non-negative');
  if (v === 0n) return new Uint8Array([OP.False]);
  const bytes = [];
  while (v > 0n) { bytes.push(Number(v & 0xffn)); v >>= 8n; }
  if (bytes[bytes.length - 1] & 0x80) bytes.push(0x00);
  return pushData(Uint8Array.from(bytes));
}

function pushData(bytes) {
  if (bytes.length <= 75) return concat([Uint8Array.of(bytes.length), bytes]);
  if (bytes.length <= 255) return concat([Uint8Array.of(0x4c, bytes.length), bytes]);
  throw new Error('push too large');
}

function push32(hex) {
  return pushData(hexToBytes(hex));
}

function p2pkSpk(xonlyHex) {
  // version u16 LE (0) + 0x20 + xonly + OpCheckSig
  const key = hexToBytes(xonlyHex);
  const spk = new Uint8Array(36);
  spk[0] = 0x00;
  spk[1] = 0x00;
  spk[2] = 0x20;
  spk.set(key, 3);
  spk[35] = 0xac;
  return pushData(spk);
}

function bindOutput(index, amountSompi, xonlyHex) {
  // NUM(index) OpTxOutputAmount  require == amount
  // NUM(index) OpTxOutputSpk     require == p2pk(xonly)
  return concat([
    scriptNumberLE(index),
    Uint8Array.of(OP.TxOutputAmount),
    scriptNumberLE(amountSompi),
    Uint8Array.of(OP.NumEqualVerify),
    scriptNumberLE(index),
    Uint8Array.of(OP.TxOutputSpk),
    p2pkSpk(xonlyHex),
    Uint8Array.of(OP.EqualVerify),
  ]);
}

function emitSplitBinding(stakeSompi, p1, p2, feeSompi) {
  const fee = Number(feeSompi) || 0;
  const stake = Number(stakeSompi);
  if (!Number.isSafeInteger(stake) || stake <= 0) throw new Error('amount must be a positive whole number');
  if (fee !== 0) {
    // Fee-on-timeout would unbalance the 50/50; protocol fee is a winner-path
    // second output when Groth16 is live. Timeout refunds both stakes in full.
    throw new Error('timeout refund cannot bake a protocol fee');
  }
  return concat([
    Uint8Array.of(OP.TxInputCount), scriptNumberLE(2), Uint8Array.of(OP.NumEqualVerify),
    scriptNumberLE(0), Uint8Array.of(OP.TxInputAmount), scriptNumberLE(stake), Uint8Array.of(OP.NumEqualVerify),
    scriptNumberLE(1), Uint8Array.of(OP.TxInputAmount), scriptNumberLE(stake), Uint8Array.of(OP.NumEqualVerify),
    Uint8Array.of(OP.TxOutputCount), scriptNumberLE(2), Uint8Array.of(OP.NumEqualVerify),
    bindOutput(0, stake, p1),
    bindOutput(1, stake, p2),
  ]);
}

/**
 * Redeem script bytes. Winner IF branch is unsatisfiable (OP_FALSE) until a real
 * Groth16 VK for this match's public inputs is baked. Timeout ELSE is the only
 * live spend: CSV then 50/50 to p1 and p2, signed by either player.
 */
export function redeemZkChessEvent({
  matchId,
  p1,
  p2,
  stakeSompi,
  minSequence,
  feeSompi = 0,
}) {
  const winnerBranch = concat([
    push32(matchId), Uint8Array.of(OP.Drop),
    scriptNumberLE(stakeSompi), Uint8Array.of(OP.Drop),
    push32(p1), Uint8Array.of(OP.Drop),
    push32(p2), Uint8Array.of(OP.Drop),
    Uint8Array.of(OP.False),
  ]);
  const timeoutBranch = concat([
    scriptNumberLE(minSequence),
    Uint8Array.of(OP.CheckSequenceVerify),
    emitSplitBinding(stakeSompi, p1, p2, feeSompi),
    Uint8Array.of(OP.If),
    push32(p1), Uint8Array.of(OP.CheckSig),
    Uint8Array.of(OP.Else),
    push32(p2), Uint8Array.of(OP.CheckSig),
    Uint8Array.of(OP.EndIf),
  ]);
  return concat([
    Uint8Array.of(OP.If),
    winnerBranch,
    Uint8Array.of(OP.Else),
    timeoutBranch,
    Uint8Array.of(OP.EndIf),
  ]);
}

export function bytesToHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function walkOps(raw) {
  const ops = [];
  let i = 0;
  while (i < raw.length) {
    const op = raw[i];
    if (op >= 0x01 && op <= 0x4b) {
      const n = op;
      ops.push({ op, data: raw.slice(i + 1, i + 1 + n) });
      i += 1 + n;
      continue;
    }
    if (op === 0x4c) {
      const n = raw[i + 1];
      ops.push({ op, data: raw.slice(i + 2, i + 2 + n) });
      i += 2 + n;
      continue;
    }
    ops.push({ op, data: null });
    i += 1;
  }
  return ops;
}

export function inspectRedeem(bytes) {
  const hex = typeof bytes === 'string' ? bytes : bytesToHex(bytes);
  const raw = typeof bytes === 'string'
    ? Uint8Array.from(hex.match(/../g).map((b) => parseInt(b, 16)))
    : bytes;
  const ops = walkOps(raw);
  if (ops[0]?.op !== OP.If) throw new Error('redeem must start with OP_IF');
  const elseIdx = ops.findIndex((o, i) => i > 0 && o.op === OP.Else && o.data == null);
  if (elseIdx < 0) throw new Error('redeem has no OP_ELSE');
  const win = ops.slice(1, elseIdx);
  const timeout = ops.slice(elseIdx + 1, ops.length - 1);
  const winHasCheckSig = win.some((o) => o.op === OP.CheckSig);
  const winHasFalse = win.some((o) => o.op === OP.False && o.data == null);
  const timeoutHasCsv = timeout.some((o) => o.op === OP.CheckSequenceVerify);
  return {
    hex,
    winnerHasCheckSig: winHasCheckSig,
    winnerUnsatisfiable: winHasFalse && !winHasCheckSig,
    timeoutHasCsv,
    winnerOpNames: win.filter((o) => o.data == null).map((o) => o.op),
  };
}

export { OP };
