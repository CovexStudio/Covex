// Refreshing lock. Byte layout matches backend/src/continuation.rs redeem_keep.
// One signature, one input, one output, same script, amount minus the baked fee.

export const KEEP_FEE_SOMPI = 100_000;

function pushScriptNum(n) {
  if (n === 0) return [0x00];
  if (n >= 1 && n <= 16) return [0x50 + n];
  let v = BigInt(n);
  const out = [];
  while (v > 0n) {
    out.push(Number(v & 0xffn));
    v >>= 8n;
  }
  if (out[out.length - 1] & 0x80) out.push(0x00);
  return [out.length, ...out];
}

/** @param {string} ownerHex 32-byte x-only key, hex. @param {number} feeSompi */
export function redeemKeepHex(ownerHex, feeSompi = KEEP_FEE_SOMPI) {
  const owner = String(ownerHex || '').trim().toLowerCase().replace(/^0x/, '');
  if (!/^[0-9a-f]{64}$/.test(owner)) {
    throw new Error('A refreshing lock needs the 32-byte key that will sign it.');
  }
  if (!Number.isSafeInteger(feeSompi) || feeSompi < 10_000 || feeSompi > 10_000_000) {
    throw new Error('The refreshing-lock fee is 10000 to 10000000 sompi.');
  }
  const bytes = [
    0x20, ...owner.match(/../g).map((b) => parseInt(b, 16)),
    0xad,
    0xb3, 0x51, 0x9d,
    0xb4, 0x51, 0x9d,
    0xb9, 0xbe,
    ...pushScriptNum(feeSompi),
    0x94,
    0x00, 0xc2, 0x9d,
    0xb9, 0xbf,
    0x00, 0xc3, 0x87,
  ];
  return bytes.map((b) => b.toString(16).padStart(2, '0')).join('');
}

function p2pkSpk(ownerBytes) {
  return [0x24, 0x00, 0x00, 0x20, ...ownerBytes, 0xac];
}

/** Pay list. Same fee and amount rules as the refreshing lock. The output key must be listed. */
export function redeemWhitelistHex(ownerHex, recipientHexes, feeSompi = KEEP_FEE_SOMPI) {
  const owner = String(ownerHex || '').trim().toLowerCase().replace(/^0x/, '');
  if (!/^[0-9a-f]{64}$/.test(owner)) {
    throw new Error('A pay list needs the 32-byte key that will sign it.');
  }
  const keys = (recipientHexes || []).map((value) => String(value || '').trim().toLowerCase().replace(/^0x/, ''));
  if (keys.length < 1 || keys.length > 8 || keys.some((key) => !/^[0-9a-f]{64}$/.test(key))) {
    throw new Error('A pay list needs 1 to 8 keys, each 32 bytes of hex.');
  }
  if (new Set(keys).size !== keys.length) throw new Error('A pay list key is repeated.');
  if (!Number.isSafeInteger(feeSompi) || feeSompi < 10_000 || feeSompi > 10_000_000) {
    throw new Error('The pay-list fee is 10000 to 10000000 sompi.');
  }
  const ownerBytes = owner.match(/../g).map((b) => parseInt(b, 16));
  const bytes = [
    0x20, ...ownerBytes, 0xad,
    0xb3, 0x51, 0x9d,
    0xb4, 0x51, 0x9d,
    0xb9, 0xbe,
    ...pushScriptNum(feeSompi),
    0x94,
    0x00, 0xc2, 0x9d,
  ];
  keys.forEach((key, index) => {
    const raw = key.match(/../g).map((b) => parseInt(b, 16));
    bytes.push(...p2pkSpk(raw), 0x00, 0xc3, 0x87);
    if (index > 0) bytes.push(0x9b);
  });
  return bytes.map((b) => b.toString(16).padStart(2, '0')).join('');
}
