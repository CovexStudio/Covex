// Bytes for the amount-state witness the local engine already ran.
// This module does not sign, broadcast, or fund.

export const DISPATCH_TAG = Object.freeze([0x24, 0x9d, 0x2e, 0xbf]);
export const STATE_OFFSET = 1;
export const STATE_LENGTH = 9;
export const REDEEM_BYTES = 710;
export const LOCAL_COVENANT_ID = '07'.repeat(32);

function signedAmount(value) {
  if (typeof value !== 'bigint' && !Number.isSafeInteger(value)
      && !(typeof value === 'string' && /^-?\d{1,19}$/.test(value))) {
    throw new Error('The amount must be an exact whole number.');
  }
  const n = BigInt(value);
  if (n < -(1n << 63n) || n >= (1n << 63n)) throw new Error('The amount does not fit in eight bytes.');
  return n;
}

// Keep the existing Number API within its safe range. Larger values always
// remain bigint rather than returning an adjacent, representable integer.
function amountResult(n) {
  return n >= BigInt(Number.MIN_SAFE_INTEGER) && n <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(n) : n;
}

function i64le(value) {
  const out = new Uint8Array(8);
  let n = signedAmount(value);
  if (n < 0n) n = (1n << 64n) + n;
  for (let i = 0; i < 8; i += 1) {
    out[i] = Number((n >> BigInt(i * 8)) & 0xffn);
  }
  return out;
}

function pushData(data) {
  if (data.length === 0) return new Uint8Array([0]);
  if (data.length <= 75) {
    const out = new Uint8Array(1 + data.length);
    out[0] = data.length;
    out.set(data, 1);
    return out;
  }
  if (data.length <= 0xff) {
    const out = new Uint8Array(2 + data.length);
    out[0] = 0x4c;
    out[1] = data.length;
    out.set(data, 2);
    return out;
  }
  const out = new Uint8Array(3 + data.length);
  out[0] = 0x4d;
  out[1] = data.length & 0xff;
  out[2] = (data.length >> 8) & 0xff;
  out.set(data, 3);
  return out;
}

function concat(parts) {
  const len = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(len);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

export function toHex(bytes) {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Amounts as one push, then the dispatch tag. The redeem push is separate. */
export function encodeAmountWitness(amounts) {
  if (!Array.isArray(amounts) || amounts.length === 0) {
    throw new Error('A continuation names at least one amount');
  }
  const payload = concat(amounts.map((amount) => i64le(amount)));
  return concat([pushData(payload), pushData(Uint8Array.from(DISPATCH_TAG))]);
}

/** Replace the 9-byte state span. The first byte is the push length 8. */
export function redeemWithAmount(redeem, amount) {
  if (!(redeem instanceof Uint8Array) || redeem.length < STATE_OFFSET + STATE_LENGTH) {
    throw new Error('The redeem is shorter than the state span');
  }
  const next = new Uint8Array(redeem);
  next[STATE_OFFSET] = 8;
  next.set(i64le(amount), STATE_OFFSET + 1);
  return next;
}

export function readStateAmount(redeem) {
  if (!(redeem instanceof Uint8Array) || redeem.length < STATE_OFFSET + STATE_LENGTH) return null;
  if (redeem[STATE_OFFSET] !== 8) return null;
  let n = 0n;
  for (let i = 0; i < 8; i += 1) n |= BigInt(redeem[STATE_OFFSET + 1 + i]) << BigInt(i * 8);
  if (n >= 0x8000000000000000n) n -= 0x10000000000000000n;
  return amountResult(n);
}

/**
 * Describe a family spend from the compiled amount-state redeem.
 * accepted follows the local engine: one output of 1000 or 900 from an
 * input of 1000, a split of 1000 into 400 and 600, or a merge of 500 and
 * 500 into 1000. Other shapes are described and marked not accepted.
 */
export function describeFamilySpend({ inputAmounts, outputAmounts }) {
  const inputs = (inputAmounts || []).map(signedAmount);
  const outputs = (outputAmounts || []).map(signedAmount);
  const inputSum = inputs.reduce((sum, amount) => sum + amount, 0n);
  const outputSum = outputs.reduce((sum, amount) => sum + amount, 0n);
  const known = knownAccept(inputs, outputs);
  const witness = encodeAmountWitness(outputs.length ? outputs : [0]);
  return {
    redeemBytes: REDEEM_BYTES,
    dispatchTag: '249d2ebf',
    stateOffset: STATE_OFFSET,
    stateLength: STATE_LENGTH,
    covenantId: LOCAL_COVENANT_ID,
    witnessHex: toHex(witness),
    inputSum: amountResult(inputSum),
    outputSum: amountResult(outputSum),
    accepted: known,
    fundable: false,
    broadcast: false,
    reason: known
      ? 'A local engine run accepted this shape. The next outputs carry the same program. The run is not a broadcast. This page does not submit it.'
      : outputSum > inputSum
        ? 'The output amounts are above the input state. The local engine rejected that shape.'
        : 'This shape was not in the local engine run. This page does not treat it as accepted.',
  };
}

function knownAccept(inputs, outputs) {
  const same = (left, right) => left.length === right.length && left.every((value, index) => value === BigInt(right[index]));
  if (same(inputs, [1000]) && (same(outputs, [1000]) || same(outputs, [900]) || same(outputs, [400, 600]))) return true;
  if (same(inputs, [500, 500]) && same(outputs, [1000])) return true;
  return false;
}
