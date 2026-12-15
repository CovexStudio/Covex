// keyHex.js - one reading of a key or hash field from the API (covexx, owner bytes fix).
//
// /api/events/templates returns ctor_values such as init_owner, init_best_owner and
// init_fee_vault as lists of byte numbers ([12, 250, ...]), while state fields and wallet
// keys are hex strings. Every payout script and owner check reads the field through here.

/** Lower case hex of a byte list, Uint8Array, "1,2,3" string or hex string. Empty when missing. */
export function keyHex(v) {
  if (v == null || v === '') return '';
  if (Array.isArray(v) || (typeof Uint8Array !== 'undefined' && v instanceof Uint8Array)) {
    return Array.from(v, (b) => (Number(b) & 0xff).toString(16).padStart(2, '0')).join('');
  }
  if (typeof v === 'object' && Array.isArray(v.bytes)) return keyHex(v.bytes);
  const s = String(v).trim();
  if (/^\d+(,\s*\d+)+$/.test(s)) return keyHex(s.split(',').map((x) => Number(x)));
  return s.replace(/^0x/i, '').toLowerCase();
}

/** True when two key fields name the same key, whatever shape each one came in. */
export function sameKey(a, b) {
  const x = keyHex(a);
  return x.length > 0 && x === keyHex(b);
}
