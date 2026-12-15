// composer/redeem.js
//
// The LOCK-side composition engine: build the redeem script bytes for a composition tree.
// This is the byte-critical piece (a wrong byte = a wrong P2SH = stranded funds), so every
// fragment + the add_lock_time encoding below were derived from the REAL Rust ScriptBuilder
// output (via the live prepare-deploy) and are pinned in composer.redeem.test.js against a
// ground-truth golden (redeem_golden.json). composing atomics reproduces the existing
// singlesig/hashlock/timelock/rcsv leaves and the htlc (OR) + channel (OR-of-AND) scripts
// byte-for-byte.
//
// The only two new combinators vs the existing per-kind builders:
//   AND = concatenate child fragments; every non-final child is emitted in its VERIFY form
//         (OpCheckSigVerify) so exactly one clean boolean reaches the engine at the end.
//   OR  = a right-nested OP_IF / OP_ELSE / OP_ENDIF ladder; each branch is terminal.

import { OPCODES, pushData } from '../redeemer/covenantRedeemer';

function cat(parts) {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
const u8 = (arr) => Uint8Array.from(arr);
const hexToBytes = (h) => Uint8Array.from(String(h).match(/../g).map((x) => parseInt(x, 16)));

/**
 * Minimal little-endian signed script-number bytes for a positive integer.
 * Trailing 0x00 sign-pad if the top byte's high bit is set (keeps it positive).
 * Used for general script numbers (amounts, counts). Not for lock-time or sequence.
 */
export function scriptNumberLE(n) {
  let v = BigInt(n);
  if (v < 0n) throw new Error('lock value must be non-negative');
  if (v === 0n) return new Uint8Array(0);
  const bytes = [];
  while (v > 0n) { bytes.push(Number(v & 0xffn)); v >>= 8n; }
  if (bytes[bytes.length - 1] & 0x80) bytes.push(0x00);
  return u8(bytes);
}

/**
 * Unsigned minimal little-endian encoding matching rusty-kaspa ScriptBuilder::add_lock_time
 * (and add_u64) for sequence and lock values. No sign pad: 36000 -> a08c, 128 -> 80, 32768 -> 0080.
 * Verified: 5000000 -> 40 4b 4c, 4320 -> e0 10.
 */
export function lockTimeNumberLE(n) {
  let v = BigInt(n);
  if (v < 0n) throw new Error('lock value must be non-negative');
  if (v === 0n) return new Uint8Array(0);
  const bytes = [];
  while (v > 0n) { bytes.push(Number(v & 0xffn)); v >>= 8n; }
  return u8(bytes);
}

// add_lock_time(n) = canonical data push of the unsigned minimal lock-time bytes
// (pushData prepends the OpData length opcode).
function addLockTime(n) {
  return pushData(lockTimeNumberLE(n));
}

// The trailing checksig of a leaf: VERIFY form when this leaf is not the final clause of an
// AND chain (so it consumes its boolean and execution continues), plain CheckSig otherwise.
const checkSig = (terminal) => u8([terminal ? OPCODES.OpCheckSig : OPCODES.OpCheckSigVerify]);

function norm32(v) {
  const b = typeof v === 'string' ? hexToBytes(v) : v;
  if (b.length !== 32) throw new Error(`expected a 32-byte value, got ${b.length}`);
  return b;
}

// Redeem fragment for a single LEAF. terminal controls the final CheckSig vs CheckSigVerify.
export function redeemLeaf(kind, params = {}, terminal = true) {
  switch (kind) {
    case 'singlesig':
      return cat([pushData(norm32(params.pubkey)), checkSig(terminal)]);
    case 'hashlock':
      return cat([u8([OPCODES.OpBlake2b]), pushData(norm32(params.hash32)), u8([OPCODES.OpEqualVerify]), pushData(norm32(params.pubkey)), checkSig(terminal)]);
    case 'timelock':
      return cat([addLockTime(params.lock_daa), u8([OPCODES.OpCheckLockTimeVerify]), pushData(norm32(params.pubkey)), checkSig(terminal)]);
    case 'rcsv':
      return cat([addLockTime(params.min_sequence), u8([OPCODES.OpCheckSequenceVerify]), pushData(norm32(params.pubkey)), checkSig(terminal)]);
    default:
      throw new Error(`leaf kind "${kind}" has no redeem fragment in this slice`);
  }
}

/** IF hashlock(receiver) ELSE CLTV(sender). Matches redeem_htlc. */
export function redeemHtlc({ hash32, receiver, lock_daa, sender }) {
  return cat([
    u8([OPCODES.OpIf]),
    redeemLeaf('hashlock', { hash32, pubkey: receiver }, true),
    u8([OPCODES.OpElse]),
    redeemLeaf('timelock', { lock_daa, pubkey: sender }, true),
    u8([OPCODES.OpEndIf]),
  ]);
}

/** IF owner ELSE CLTV(heir). Matches redeem_deadman. */
export function redeemDeadman({ owner, heir, lock_daa }) {
  return cat([
    u8([OPCODES.OpIf]),
    redeemLeaf('singlesig', { pubkey: owner }, true),
    u8([OPCODES.OpElse]),
    redeemLeaf('timelock', { lock_daa, pubkey: heir }, true),
    u8([OPCODES.OpEndIf]),
  ]);
}

/** kaspa-txscript m-of-n CHECKMULTISIG: OP_m <keys> OP_n OP_CHECKMULTISIG. */
export function redeemMultisig(pubkeys, required) {
  const keys = (pubkeys || []).map(norm32);
  if (!Number.isSafeInteger(required) || required < 1 || required > keys.length || keys.length > 16) {
    throw new Error('A multisig lists 1 to 16 keys and needs 1 to n signatures.');
  }
  return cat([
    u8([0x50 + required]),
    ...keys.map((key) => pushData(key)),
    u8([0x50 + keys.length, OPCODES.OpCheckMultiSig]),
  ]);
}

/** IF req_now-of-n CHECKMULTISIG ELSE <lock_daa> CLTV req_after-of-n CHECKMULTISIG ENDIF. */
export function redeemTimedecay({ pubkeys, reqNow, reqAfter, lock_daa }) {
  if (!(reqAfter < reqNow)) {
    throw new Error('The after quorum must be smaller than the anytime quorum.');
  }
  return cat([
    u8([OPCODES.OpIf]),
    redeemMultisig(pubkeys, reqNow),
    u8([OPCODES.OpElse]),
    addLockTime(lock_daa),
    u8([OPCODES.OpCheckLockTimeVerify]),
    redeemMultisig(pubkeys, reqAfter),
    u8([OPCODES.OpEndIf]),
  ]);
}

/** 2-of-2: CHECKSIGVERIFY then CHECKSIG. */
export function redeem2of2({ p1, p2 }, terminal = true) {
  return cat([
    pushData(norm32(p1)),
    u8([OPCODES.OpCheckSigVerify]),
    pushData(norm32(p2)),
    checkSig(terminal),
  ]);
}

/** IF 2-of-2 ELSE CLTV(p1). Matches redeem_channel. */
export function redeemChannel({ p1, p2, lock_daa }) {
  return cat([
    u8([OPCODES.OpIf]),
    redeem2of2({ p1, p2 }, true),
    u8([OPCODES.OpElse]),
    redeemLeaf('timelock', { lock_daa, pubkey: p1 }, true),
    u8([OPCODES.OpEndIf]),
  ]);
}

/**
 * Binary outcome selector (conditional-outcome lock):
 *   IF blake2b(preimage)==h_a AND checkSig(winner_a)
 *   ELSE IF blake2b(preimage)==h_b AND checkSig(winner_b)
 *   ELSE CSV refund to refund key
 * Matches backend redeem_binary_oracle_select byte-for-byte (right-nested IF/ELSE).
 */
export function redeemBinaryOracleSelect({ hA, winnerA, hB, winnerB, minSequence, refund }) {
  return cat([
    u8([OPCODES.OpIf]),
    redeemLeaf('hashlock', { hash32: hA, pubkey: winnerA }, true),
    u8([OPCODES.OpElse]),
    u8([OPCODES.OpIf]),
    redeemLeaf('hashlock', { hash32: hB, pubkey: winnerB }, true),
    u8([OPCODES.OpElse]),
    redeemLeaf('rcsv', { min_sequence: minSequence, pubkey: refund }, true),
    u8([OPCODES.OpEndIf]),
    u8([OPCODES.OpEndIf]),
  ]);
}

const OP_TX_INPUT_COUNT = 0xb3;
const OP_TX_OUTPUT_COUNT = 0xb4;
const OP_TX_INPUT_AMOUNT = 0xbe;
const OP_TX_OUTPUT_AMOUNT = 0xc2;
const OP_TX_OUTPUT_SPK = 0xc3;
const OP_ADD = 0x93;
const OP_SUB = 0x94;
const OP_NUM_EQUAL_VERIFY = 0x9d;

function pushI64(n) {
  const v = Number(n);
  if (v === 0) return u8([0x00]);
  if (v >= 1 && v <= 16) return u8([0x50 + v]);
  return pushData(scriptNumberLE(v));
}

function pushP2pkSpk(xonly) {
  const pk = norm32(xonly);
  const spk = new Uint8Array(36);
  spk[0] = 0x00;
  spk[1] = 0x00;
  spk[2] = 0x20;
  spk.set(pk, 3);
  spk[35] = OPCODES.OpCheckSig;
  return pushData(spk);
}

function twoTicketBinding(feeSompi, recipientHex) {
  const parts = [
    u8([OP_TX_INPUT_COUNT]),
    pushI64(2),
    u8([OP_NUM_EQUAL_VERIFY]),
    u8([OP_TX_OUTPUT_COUNT]),
    pushI64(1),
    u8([OP_NUM_EQUAL_VERIFY]),
    pushI64(0),
    u8([OP_TX_INPUT_AMOUNT]),
    pushI64(1),
    u8([OP_TX_INPUT_AMOUNT]),
    u8([OP_ADD]),
    pushI64(feeSompi),
    u8([OP_SUB]),
    u8([0x00]),
    u8([OP_TX_OUTPUT_AMOUNT]),
    u8([OP_NUM_EQUAL_VERIFY]),
  ];
  if (recipientHex) {
    parts.push(u8([0x00]), u8([OP_TX_OUTPUT_SPK]), pushP2pkSpk(recipientHex), u8([OPCODES.OpEqualVerify]));
  }
  return cat(parts);
}

/**
 * Two-ticket pool. Matches backend redeem_conditional_pool.
 * side 0 claims with hA; side 1 claims with hB.
 */
export function redeemConditionalPool({
  owner, side, hA, hB, feePk, feeSompi, minSequence,
}) {
  const winH = Number(side) === 1 ? hB : hA;
  const loseH = Number(side) === 1 ? hA : hB;
  const hashThen = (hash32) => cat([
    u8([OPCODES.OpBlake2b]),
    pushData(norm32(hash32)),
    u8([OPCODES.OpEqualVerify]),
  ]);
  return cat([
    u8([OPCODES.OpIf]),
    hashThen(winH),
    twoTicketBinding(feeSompi, owner),
    pushData(norm32(owner)),
    u8([OPCODES.OpCheckSigVerify]),
    pushData(norm32(feePk)),
    u8([OPCODES.OpCheckSig]),
    u8([OPCODES.OpElse]),
    u8([OPCODES.OpIf]),
    hashThen(loseH),
    twoTicketBinding(feeSompi, null),
    pushData(norm32(feePk)),
    u8([OPCODES.OpCheckSig]),
    u8([OPCODES.OpElse]),
    redeemLeaf('rcsv', { min_sequence: minSequence, pubkey: owner }, true),
    u8([OPCODES.OpEndIf]),
    u8([OPCODES.OpEndIf]),
  ]);
}

function parimutuelPayouts(winners, losersTotal, feeBps, txFee) {
  const winTotal = winners.reduce((s, w) => s + BigInt(w.stake), 0n);
  if (winTotal === 0n) throw new Error('no winning deposit');
  if (winners.some((w) => BigInt(w.stake) === 0n)) throw new Error('each winner deposit must be positive');
  const pot = winTotal + BigInt(losersTotal);
  const fee = (pot * BigInt(feeBps)) / 10000n;
  const tx = BigInt(txFee);
  if (fee + tx >= pot) throw new Error('fee exceeds the pool');
  const dist = pot - fee - tx;
  const amounts = [];
  let allocated = 0n;
  winners.forEach((w, i) => {
    const a = i + 1 === winners.length ? dist - allocated : (dist * BigInt(w.stake)) / winTotal;
    amounts.push(Number(a));
    allocated += a;
  });
  return { amounts, fee: Number(fee) };
}

function emitParimutuelInputs(p) {
  const nIn = p.yes.length + p.no.length;
  const parts = [u8([OP_TX_INPUT_COUNT]), pushI64(nIn), u8([OP_NUM_EQUAL_VERIFY])];
  let i = 0;
  for (const leg of [...p.yes, ...p.no]) {
    parts.push(pushI64(i), u8([OP_TX_INPUT_AMOUNT]), pushI64(leg.stake), u8([OP_NUM_EQUAL_VERIFY]));
    i += 1;
  }
  return cat(parts);
}

function emitParimutuelPayouts(p, yesWon) {
  const winners = yesWon ? p.yes : p.no;
  const losersTotal = (yesWon ? p.no : p.yes).reduce((s, l) => s + Number(l.stake), 0);
  const { amounts, fee } = parimutuelPayouts(winners, losersTotal, p.fee_bps, p.tx_fee_sompi);
  const nOut = winners.length + (fee > 0 ? 1 : 0);
  const parts = [u8([OP_TX_OUTPUT_COUNT]), pushI64(nOut), u8([OP_NUM_EQUAL_VERIFY])];
  winners.forEach((leg, idx) => {
    parts.push(
      pushI64(idx), u8([OP_TX_OUTPUT_AMOUNT]), pushI64(amounts[idx]), u8([OP_NUM_EQUAL_VERIFY]),
      pushI64(idx), u8([OP_TX_OUTPUT_SPK]), pushP2pkSpk(leg.xonly), u8([OPCODES.OpEqualVerify]),
    );
  });
  if (fee > 0) {
    const idx = winners.length;
    parts.push(
      pushI64(idx), u8([OP_TX_OUTPUT_AMOUNT]), pushI64(fee), u8([OP_NUM_EQUAL_VERIFY]),
      pushI64(idx), u8([OP_TX_OUTPUT_SPK]), pushP2pkSpk(p.fee_pk), u8([OPCODES.OpEqualVerify]),
    );
  }
  return cat(parts);
}

/** Buyer-owned parimutuel ticket. Matches backend redeem_parimutuel_bid. */
export function redeemParimutuelBid(p) {
  return cat([
    u8([OPCODES.OpIf]),
    u8([OPCODES.OpBlake2b]),
    u8([0x76]), // OpDup
    pushData(norm32(p.h_a)),
    u8([0x87]), // OpEqual
    u8([OPCODES.OpIf]),
    u8([0x75]), // OpDrop
    emitParimutuelPayouts(p, true),
    u8([OPCODES.OpElse]),
    pushData(norm32(p.h_b)),
    u8([OPCODES.OpEqualVerify]),
    emitParimutuelPayouts(p, false),
    u8([OPCODES.OpEndIf]),
    emitParimutuelInputs(p),
    u8([OPCODES.OpTrue]),
    u8([OPCODES.OpElse]),
    redeemLeaf('rcsv', { min_sequence: p.min_sequence, pubkey: p.owner }, true),
    u8([OPCODES.OpEndIf]),
  ]);
}

/**
 * Build the redeem script for a composition node.
 *   LEAF -> redeemLeaf(terminal)
 *   AND  -> concat children; non-final children VERIFY-form, final child inherits `terminal`
 *   OR   -> OP_IF b0 OP_ELSE ( b1 ... ) OP_ENDIF, right-nested; each branch terminal
 */
export function buildComposedRedeem(node, terminal = true) {
  if (!node || typeof node !== 'object') throw new Error('bad node');
  if (node.node === 'leaf') return redeemLeaf(node.kind, node.params, terminal);
  if (node.node === 'and') {
    const kids = node.children || [];
    if (kids.length === 0) throw new Error('AND needs at least one child');
    return cat(kids.map((c, i) => buildComposedRedeem(c, i === kids.length - 1 ? terminal : false)));
  }
  if (node.node === 'or') {
    const kids = node.children || [];
    if (kids.length === 0) throw new Error('OR needs at least one child');
    if (kids.length === 1) return buildComposedRedeem(kids[0], terminal);
    // Right-nested ladder: IF <b0> ELSE <rest...> ENDIF
    const rest = kids.length === 2
      ? buildComposedRedeem(kids[1], true)
      : buildComposedRedeem({ node: 'or', children: kids.slice(1) }, true);
    return cat([u8([OPCODES.OpIf]), buildComposedRedeem(kids[0], true), u8([OPCODES.OpElse]), rest, u8([OPCODES.OpEndIf])]);
  }
  throw new Error(`unknown node "${node.node}"`);
}
