// callForm.js (grokbot3 CC-29, owner pt150u/pt151u). Pure helpers behind the typed call form of a
// claimed covenant: which control each entry parameter gets, how its text becomes the value the
// script takes (KAS to sompi, a kaspa: address to a key, a DAA score), how readouts read, and how
// the transaction outputs of a call are derived from the covenant's own extracted rules so a normal
// visitor only fills the form and taps. No I/O, no keys.
import { kasText, kasToSompi } from './genesisPlan.js';
import { addressOfXonly, bytesToHex, xonlyOfAddress } from './claimModel.js';
import { argKind } from './claimCall.js';
import { daaScoreText } from '../covenantSpec/extract.js';
import { daaClockBase, daaOfMs, formatNumber, formatUtcEstimate, msOfDaa } from '../daa.js';
import { ADDRESS_VERSION, decodeKaspaAddress } from '../multiparty/kaspaAddress.js';

const KAS_NAME = /(^|_)(amount|value|sompi|stake|price|payout|withdraw|pay|bid|deposit|reward|prize|ticket|balance|pot|floor|cap)(_|$)/i;
const DAA_NAME = /(daa|deadline|until|expiry|expire|timeout|unlock|locktime|lock_time|opens?_at|closes?_at|start_at|end_at)/i;
const KEY_NAME = /(_pk|key|owner|heir|to|winner|player|payee|recipient|beneficiary|receiver|sender|admin)$/i;

const typeOf = (p) => (p?.type && typeof p.type === 'object' ? p.type : { kind: String(p?.type || '') });

/** The control a parameter gets: sig, bool, kas, daa, key, int, string, list, byte or hex. */
export function controlOf(p) {
  const t = typeOf(p);
  const kind = argKind(p);
  const name = String(p?.name || '');
  if (kind === 'sig') return { control: 'sig' };
  if (kind === 'bool') return { control: 'bool' };
  if (kind === 'string') return { control: 'string' };
  if (kind === 'dynamic_array' || /^int\[\]$/.test(kind)) return { control: 'list' };
  if (kind === 'int') {
    if (DAA_NAME.test(name)) return { control: 'daa' };
    if (KAS_NAME.test(name) && !/(count|step|index|round|num|phase|bps)/i.test(name)) return { control: 'kas' };
    return { control: 'int' };
  }
  if (kind === 'pubkey') return { control: 'key', bytes: 32 };
  if (kind === 'byte') return { control: 'hex', bytes: 1 };
  const n = Number((kind.match(/byte\[(\d+)\]/) || [])[1] || (kind === 'fixed_bytes' ? t.len : 0) || 0);
  if (n === 32 && KEY_NAME.test(name)) return { control: 'key', bytes: 32 };
  return { control: 'hex', bytes: n };
}

/** A DAA score for a UTC moment (an estimate from the pinned clock reading), or null. */
export function daaFromUtc(text, anchor = null) {
  const t = String(text ?? '').trim().replace(' ', 'T');
  if (!t) return null;
  const ms = Date.parse(/(Z|[+-]\d\d:?\d\d)$/.test(t) ? t : `${t}${t.length <= 10 ? 'T00:00:00' : ''}Z`.replace(/ZZ$/, 'Z'));
  if (!Number.isFinite(ms)) return null;
  const daa = daaOfMs(ms, anchor || daaClockBase());
  return daa > 0 ? daa : null;
}

/** "DAA score 700,000,000 (about 14 Mar 2027, 02:11 UTC)" for what was typed, or ''. */
export function daaLine(text) {
  const t = String(text ?? '').replace(/[,\s_]/g, '');
  return /^\d+$/.test(t) ? daaScoreText(t) : '';
}

/** UTC moment of a DAA score as text for a date field ("2027-03-14 02:11"), or ''. */
export function utcOfDaa(daa, anchor = null) {
  const base = anchor || daaClockBase();
  const n = Number(daa);
  if (!Number.isFinite(n) || n <= base.daa) return '';
  return new Date(Math.round(msOfDaa(n, base) / 60000) * 60000).toISOString().slice(0, 16).replace('T', ' ');
}

/** KAS and sompi, side by side: "1.5 KAS (150,000,000 sompi)" for typed KAS, or ''. */
export function kasLine(text) {
  const s = kasToSompi(text);
  return s == null ? '' : `${kasText(s)} KAS (${formatNumber(s)} sompi)`;
}

/** A wallet key typed as a kaspa:q address or 64 hex, as 64 hex, or ''. Never a script address. */
export function keyHexOf(text) {
  const t = String(text ?? '').trim().toLowerCase();
  if (/^[0-9a-f]{64}$/.test(t)) return t;
  if (/^kaspa(test)?:/.test(t)) {
    try {
      const d = decodeKaspaAddress(t);
      return d.version === ADDRESS_VERSION.PUBKEY && d.payload.length === 32 ? bytesToHex(d.payload) : '';
    } catch { return ''; }
  }
  return '';
}

/**
 * The text the encoder takes for one typed value: KAS becomes sompi, an address becomes its key,
 * a DAA score loses its commas. Throws a sentence for a value that is not valid for its control.
 */
export function encodedValue(p, raw, label = (n) => n) {
  const { control } = controlOf(p);
  const v = typeof raw === 'string' ? raw.trim() : raw;
  const name = label(p.name);
  if (control === 'kas') {
    const s = kasToSompi(v);
    if (s == null) throw new Error(`${name} must be an amount in KAS, such as 1.5.`);
    return s.toString();
  }
  if (control === 'daa') {
    const t = String(v ?? '').replace(/[,\s_]/g, '');
    if (!/^\d+$/.test(t)) throw new Error(`${name} must be a DAA score (whole number). Pick a UTC moment to fill it in.`);
    return t;
  }
  if (control === 'key') {
    const h = keyHexOf(v);
    if (!h) throw new Error(`${name} must be a kaspa:q wallet address or a 32 byte key in hex.`);
    return h;
  }
  return v;
}

/** All values of an entry in the form the encoder takes. */
export function encodedValues(params, vals, label) {
  const out = {};
  for (const p of params || []) {
    if (controlOf(p).control === 'sig') continue;
    out[p.name] = encodedValue(p, vals?.[p.name], label);
  }
  return out;
}

/** Same as encodedValues, but a value that is empty or not valid yet is left out (for live previews). */
export function tryEncodedValues(params, vals) {
  const out = {};
  for (const p of params || []) {
    if (controlOf(p).control === 'sig') continue;
    const v = vals?.[p.name];
    if (v === undefined || v === '') continue;
    try { out[p.name] = encodedValue(p, v); } catch { /* not a valid value yet */ }
  }
  return out;
}

// ---- readouts ----------------------------------------------------------------------------------

/** { label, display } for a value of the covenant, in the words a visitor uses. Null display = show as is. */
export function readoutFace(name, type, value) {
  const n = String(name || '').replace(/^init_/, '');
  const v = String(value ?? '');
  if (/(^|_)fee_?bps$|(^|_)bps$/i.test(n) && /^\d+$/.test(v)) {
    const pct = Number(v) / 100;
    return { label: /fee/i.test(n) ? 'Creator fee' : 'Rate', display: `${Number.isInteger(pct) ? pct : pct.toFixed(2).replace(/0+$/, '')}%` };
  }
  if (type === 'int' && /^\d+$/.test(v)) {
    if (DAA_NAME.test(n) && !/_bps$/.test(n) && Number(v) > 1e6) return { label: null, display: daaScoreText(v) };
    if (KAS_NAME.test(n) && !/(count|step|index|round|num|phase)/i.test(n) && Number(v) >= 1000) return { label: null, display: `${kasText(BigInt(v))} KAS` };
  }
  return { label: null, display: null };
}

// ---- outputs of a call -------------------------------------------------------------------------

const TOKEN = /\s*(\d+|[A-Za-z_]\w*|[-+*/%()])/y;

/** Evaluate a whole number expression of names and + - * / % over `scope` (BigInt), or null. */
export function evalInt(expr, scope) {
  const src = String(expr ?? '').trim();
  if (!src) return null;
  const toks = [];
  TOKEN.lastIndex = 0;
  let at = 0;
  while (at < src.length) {
    TOKEN.lastIndex = at;
    const m = TOKEN.exec(src);
    if (!m) return null;
    toks.push(m[1]); at = TOKEN.lastIndex;
  }
  let i = 0;
  const atom = () => {
    const t = toks[i]; i += 1;
    if (t === undefined) throw new Error('end');
    if (t === '(') { const v = sum(); if (toks[i] !== ')') throw new Error('paren'); i += 1; return v; }
    if (t === '-') return -atom();
    if (/^\d+$/.test(t)) return BigInt(t);
    if (scope[t] !== undefined && /^-?\d+$/.test(String(scope[t]))) return BigInt(scope[t]);
    throw new Error('name');
  };
  const prod = () => {
    let v = atom();
    while (['*', '/', '%'].includes(toks[i])) {
      const op = toks[i]; i += 1; const r = atom();
      if ((op === '/' || op === '%') && r === 0n) throw new Error('zero');
      v = op === '*' ? v * r : op === '/' ? v / r : v % r;
    }
    return v;
  };
  const sum = () => {
    let v = prod();
    while (['+', '-'].includes(toks[i])) { const op = toks[i]; i += 1; const r = prod(); v = op === '+' ? v + r : v - r; }
    return v;
  };
  try { const v = sum(); return i === toks.length ? v : null; } catch { return null; }
}

/** The lock time and input sequence a call must carry for its `tx.daa` and `this.ageDaa` rules. */
export function timeLockFor({ action, scope = {} }) {
  let lockTime = 0n; let sequence = 0n;
  for (const t of action?.timeLocks || []) {
    const v = evalInt(t.value, scope);
    if (v == null) continue;
    const n = v + (t.strict ? 1n : 0n);
    if (t.age) { if (n > sequence) sequence = n; } else if (n > lockTime) lockTime = n;
  }
  return { lockTime: Number(lockTime), sequence: Number(sequence) };
}

/**
 * The outputs of one call, from the extracted rules of the entry.
 * action: a site model action ({ stateUpdates, pays, ends, continues, floors }); state: current values
 * by field name; fields: [{ name, type }]; coinValue: sompi of the covenant coin; vals: encoded entry
 * values by name; constants: { NAME: value }; me: connected wallet address.
 * Returns { outs, feeFromWallet, manual: [field names the form could not work out], explain }.
 */
export function deriveCall({ action, state = {}, fields = [], coinValue = 0, vals = {}, constants = {}, me = '' }) {
  const scope = { ...constants, ...state, ...vals };
  const outs = [];
  const manual = [];
  const explain = [];
  const updates = action?.stateUpdates || [];
  const hasKeep = updates.length > 0 || (!!action?.continues && !action?.ends);
  const idx = (u) => (u.index === null || u.index === undefined ? 0 : Number(u.index));
  for (const u of [...updates].sort((a, b) => idx(a) - idx(b))) {
    const values = {};
    for (const c of u.changed || []) {
      const f = fields.find((x) => x.name === c.field);
      const got = f && f.type === 'int' ? evalInt(c.value, scope) : null;
      if (got != null) values[c.field] = got.toString();
      else if (/^[A-Za-z_]\w*$/.test(String(c.value)) && scope[c.value] !== undefined) values[c.field] = String(scope[c.value]);
      else manual.push(c.field);
    }
    outs[idx(u)] = { keep: true, address: '', kas: '', rest: true, values };
    explain.push(`The coin stays in this covenant${Object.keys(values).length ? ` with ${Object.entries(values).map(([k, v]) => `${k} = ${v}`).join(', ')}` : ''}.`);
  }
  for (const pay of action?.pays || []) {
    const hex = pay.key ? String(scope[pay.key] ?? '') : '';
    const address = /^[0-9a-f]{64}$/.test(hex) ? addressOfXonly(hex) : '';
    const i = Number(pay.index);
    if (!outs[i]) outs[i] = { keep: false, address, kas: '', rest: false };
    if (!address) manual.push(pay.key || `output ${i}`);
    explain.push(`Output ${i} pays ${address ? 'the address in the covenant' : 'an address you choose'}.`);
  }
  let list = outs.filter(Boolean);
  if (!list.length) {
    list = [{ keep: false, address: me || '', kas: '', rest: true }];
    explain.push(me ? 'The coin goes to your connected wallet.' : 'Choose where the coin goes.');
  } else if (!list.some((o) => o.rest)) {
    list[list.length - 1] = { ...list[list.length - 1], rest: true };
  }
  // A covenant that must keep its whole value (a floor on the first output) cannot also pay the
  // network fee out of that coin, so the wallet pays the fee.
  const floor = !!action?.floors?.length || hasKeep;
  // `tx.daa >= N` is a lock time check: the transaction must carry lock time N (and a non final
  // sequence). `this.ageDaa >= N` is the same for the input sequence.
  const clock = timeLockFor({ action, scope });
  if (clock.lockTime) explain.push(`It carries lock time ${formatNumber(clock.lockTime)} (a DAA score), because this call waits for the network clock.`);
  if (clock.sequence) explain.push(`It carries sequence ${formatNumber(clock.sequence)}, because this call waits for the coin to age.`);
  return { outs: list, feeFromWallet: floor, manual: [...new Set(manual)], explain, lockTime: clock.lockTime, sequence: clock.sequence };
}

export const sameKey = (a, b) => !!a && !!b && xonlyOfAddress(a) === xonlyOfAddress(b);
export { formatUtcEstimate };
