// Output-bound locks. The script pays one address, for the coin minus a baked fee.
// winner_bound pays one key. escrow_bound pays party A, party B, or the refund key after it ages.

export const BOUND_FEE_SOMPI = 10_000;

const OP_IF = 0x63;
const OP_ELSE = 0x67;
const OP_ENDIF = 0x68;
const OP_EQUAL = 0x87;
const OP_EQUALVERIFY = 0x88;
const OP_CHECKSIG = 0xac;
const OP_CSV = 0xb2;
const OP_IN_COUNT = 0xb3;
const OP_OUT_COUNT = 0xb4;
const OP_IN_INDEX = 0xb9;
const OP_IN_AMOUNT = 0xbe;
const OP_OUT_AMOUNT = 0xc2;
const OP_OUT_SPK = 0xc3;
const OP_SUB = 0x94;
const OP_NUMEQUALVERIFY = 0x9d;

function hexOf(bytes) {
  return bytes.map((b) => b.toString(16).padStart(2, '0')).join('');
}

function keyBytes(hex, what) {
  const h = String(hex || '').trim().toLowerCase().replace(/^0x/, '');
  if (!/^[0-9a-f]{64}$/.test(h)) throw new Error(`${what} must be 32 bytes.`);
  return h.match(/../g).map((b) => parseInt(b, 16));
}

function pushNum(n) {
  if (n === 0) return [0x00];
  if (n >= 1 && n <= 16) return [0x50 + n];
  let v = BigInt(n);
  const body = [];
  while (v > 0n) {
    body.push(Number(v & 0xffn));
    v >>= 8n;
  }
  if (body[body.length - 1] & 0x80) body.push(0x00);
  return [body.length, ...body];
}

function p2pkSpk(key) {
  return [0x24, 0x00, 0x00, 0x20, ...key, OP_CHECKSIG];
}

function binding(fee, key) {
  return [
    OP_IN_COUNT, 0x51, OP_NUMEQUALVERIFY,
    OP_OUT_COUNT, 0x51, OP_NUMEQUALVERIFY,
    OP_IN_INDEX, OP_IN_AMOUNT,
    ...pushNum(fee), OP_SUB,
    0x00, OP_OUT_AMOUNT, OP_NUMEQUALVERIFY,
    0x00, OP_OUT_SPK, ...p2pkSpk(key), OP_EQUALVERIFY,
  ];
}

export function redeemWinnerBoundHex(winnerHex, feeSompi = BOUND_FEE_SOMPI) {
  const winner = keyBytes(winnerHex, 'The recipient key');
  if (!Number.isSafeInteger(feeSompi) || feeSompi < 1 || feeSompi > 10_000_000) {
    throw new Error('The baked fee must be a whole number of sompi up to 0.1 KAS.');
  }
  return hexOf([...binding(feeSompi, winner), 0x20, ...winner, OP_CHECKSIG]);
}

export function redeemEscrowBoundHex({ partyA, partyB, refund, lockDaa, feeSompi = BOUND_FEE_SOMPI }) {
  const a = keyBytes(partyA, 'Party A');
  const b = keyBytes(partyB, 'Party B');
  const back = keyBytes(refund, 'The refund key');
  const age = Number(lockDaa);
  if (!Number.isSafeInteger(age) || age <= 0) throw new Error('The refund age must be a positive number of blocks.');
  if (!Number.isSafeInteger(feeSompi) || feeSompi < 1 || feeSompi > 10_000_000) {
    throw new Error('The baked fee must be a whole number of sompi up to 0.1 KAS.');
  }
  return hexOf([
    OP_IF, ...binding(feeSompi, a), 0x20, ...a, OP_CHECKSIG,
    OP_ELSE, OP_IF, ...binding(feeSompi, b), 0x20, ...b, OP_CHECKSIG,
    OP_ELSE, ...pushNum(age), OP_CSV, 0x20, ...back, OP_CHECKSIG,
    OP_ENDIF, OP_ENDIF,
  ]);
}

function readNum(bytes, i) {
  const op = bytes[i];
  if (op === 0x00) return { value: 0, next: i + 1 };
  if (op >= 0x51 && op <= 0x60) return { value: op - 0x50, next: i + 1 };
  if (op >= 1 && op <= 8) {
    let value = 0n;
    for (let k = 0; k < op; k += 1) value |= BigInt(bytes[i + 1 + k]) << BigInt(8 * k);
    return { value: Number(value), next: i + 1 + op };
  }
  throw new Error('This output-bound script has a fee this page cannot read.');
}

function readBinding(bytes, i) {
  const expect = [OP_IN_COUNT, 0x51, OP_NUMEQUALVERIFY, OP_OUT_COUNT, 0x51, OP_NUMEQUALVERIFY, OP_IN_INDEX, OP_IN_AMOUNT];
  for (const op of expect) {
    if (bytes[i] !== op) throw new Error('This is not an output-bound covenant.');
    i += 1;
  }
  const fee = readNum(bytes, i);
  i = fee.next;
  if (bytes[i] !== OP_SUB || bytes[i + 1] !== 0x00 || bytes[i + 2] !== OP_OUT_AMOUNT || bytes[i + 3] !== OP_NUMEQUALVERIFY) {
    throw new Error('This is not an output-bound covenant.');
  }
  i += 4;
  if (bytes[i] !== 0x00 || bytes[i + 1] !== OP_OUT_SPK || bytes[i + 2] !== 0x24) {
    throw new Error('This is not an output-bound covenant.');
  }
  const key = hexOf(bytes.slice(i + 6, i + 38));
  i += 39;
  if (bytes[i] !== OP_EQUALVERIFY && bytes[i] !== OP_EQUAL) throw new Error('This is not an output-bound covenant.');
  return { fee: fee.value, key, next: i + 1, signed: bytes[i] === OP_EQUALVERIFY };
}

export function parseBound(redeemHex) {
  const h = String(redeemHex || '').toLowerCase().replace(/[^0-9a-f]/g, '');
  const bytes = h.match(/../g).map((b) => parseInt(b, 16));
  if (bytes[0] === OP_IF) {
    const a = readBinding(bytes, 1);
    if (bytes[a.next] !== 0x20) throw new Error('Party A is missing.');
    const partyA = hexOf(bytes.slice(a.next + 1, a.next + 33));
    let i = a.next + 33;
    if (bytes[i] !== OP_CHECKSIG || bytes[i + 1] !== OP_ELSE || bytes[i + 2] !== OP_IF) {
      throw new Error('This escrow does not have both pay paths.');
    }
    const b = readBinding(bytes, i + 3);
    if (bytes[b.next] !== 0x20) throw new Error('Party B is missing.');
    const partyB = hexOf(bytes.slice(b.next + 1, b.next + 33));
    i = b.next + 33;
    if (bytes[i] !== OP_CHECKSIG || bytes[i + 1] !== OP_ELSE) throw new Error('This escrow has no refund path.');
    const age = readNum(bytes, i + 2);
    i = age.next;
    if (bytes[i] !== OP_CSV || bytes[i + 1] !== 0x20) throw new Error('This escrow refund is not readable.');
    const refund = hexOf(bytes.slice(i + 2, i + 34));
    return { kind: 'escrow_bound', fee: a.fee, partyA, partyB, refund, minSequence: age.value };
  }
  const paid = readBinding(bytes, 0);
  if (bytes[paid.next] !== 0x20 || bytes[paid.next + 33] !== OP_CHECKSIG) {
    throw new Error('This winner lock does not require the recipient signature.');
  }
  return { kind: 'winner_bound', fee: paid.fee, winner: hexOf(bytes.slice(paid.next + 1, paid.next + 33)) };
}
