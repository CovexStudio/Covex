import KIT_RAW from '../../lib/platform/covenantKit.js?raw';

export const KIT_FILE = 'covex-kit.js';
export const PARTS_JSON = 'covex-parts.json';
export const PARTS_JS = 'covex-parts.js';

export function stripComments(src) {
  const s = String(src);
  let out = '';
  let i = 0;
  let prev = '';
  const regexOk = () => /[(,=:[!&|?{};+\-*%<>~^]$|^$|\breturn$|\btypeof$/.test(out.replace(/\s+$/, ''));
  while (i < s.length) {
    const c = s[i];
    const n = s[i + 1];
    if (c === '/' && n === '/') { while (i < s.length && s[i] !== '\n') i += 1; continue; }
    if (c === '/' && n === '*') { const e = s.indexOf('*/', i + 2); i = e < 0 ? s.length : e + 2; continue; }
    if (c === '"' || c === "'" || c === '`') {
      let j = i + 1;
      while (j < s.length && s[j] !== c) { if (s[j] === '\\') j += 1; j += 1; }
      out += s.slice(i, j + 1); i = j + 1; prev = c; continue;
    }
    if (c === '/' && regexOk()) {
      let j = i + 1; let cls = false;
      while (j < s.length) { const d = s[j]; if (d === '\\') { j += 2; continue; } if (d === '[') cls = true; else if (d === ']') cls = false; else if (d === '/' && !cls) break; else if (d === '\n') break; j += 1; }
      j += 1; while (/[a-z]/i.test(s[j] || '')) j += 1;
      out += s.slice(i, j); i = j; prev = '/'; continue;
    }
    out += c; prev = c; i += 1;
  }
  void prev;
  return out.split('\n').map((l) => l.replace(/\s+$/, '')).filter((l, k, a) => l !== '' || (a[k - 1] ?? '') !== '').join('\n').trim() + '\n';
}

const BASE = String.raw`export function hexToBytes(hex) {
  const h = String(hex || '').replace(/^0x/, '');
  if (h.length % 2 || /[^0-9a-f]/i.test(h)) throw new Error('Not hex: ' + h.slice(0, 16));
  const b = new Uint8Array(h.length / 2);
  for (let i = 0; i < b.length; i += 1) b[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return b;
}
export function bytesToHex(b) {
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}
function concat(...parts) {
  const n = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(n);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
const B2_IV = [0x6a09e667f3bcc908n, 0xbb67ae8584caa73bn, 0x3c6ef372fe94f82bn, 0xa54ff53a5f1d36f1n, 0x510e527fade682d1n, 0x9b05688c2b3e6c1fn, 0x1f83d9abfb41bd6bn, 0x5be0cd19137e2179n];
const B2_S = [[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15], [14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3], [11, 8, 12, 0, 5, 2, 15, 13, 10, 14, 3, 6, 7, 1, 9, 4], [7, 9, 3, 1, 13, 12, 11, 14, 2, 6, 5, 10, 4, 0, 15, 8], [9, 0, 5, 7, 2, 4, 10, 15, 14, 1, 11, 12, 6, 8, 3, 13], [2, 12, 6, 10, 0, 11, 8, 3, 4, 13, 7, 5, 15, 14, 1, 9], [12, 5, 1, 15, 14, 13, 4, 10, 0, 7, 6, 3, 9, 2, 8, 11], [13, 11, 7, 14, 12, 1, 3, 9, 5, 0, 15, 4, 8, 6, 2, 10], [6, 15, 14, 9, 11, 3, 0, 8, 12, 2, 13, 7, 1, 4, 10, 5], [10, 2, 8, 4, 7, 6, 1, 5, 15, 11, 9, 14, 3, 12, 13, 0]];
const B2_M = (1n << 64n) - 1n;
const b2r = (x, n) => ((x >> n) | (x << (64n - n))) & B2_M;
function b2compress(h, block, t, last) {
  const v = [...h, ...B2_IV];
  const m = [];
  for (let i = 0; i < 16; i += 1) { let w = 0n; for (let k = 7; k >= 0; k -= 1) w = (w << 8n) | BigInt(block[i * 8 + k]); m.push(w); }
  v[12] ^= t & B2_M;
  v[13] ^= t >> 64n;
  if (last) v[14] ^= B2_M;
  const g = (a, b, c, d, x, y) => {
    v[a] = (v[a] + v[b] + x) & B2_M; v[d] = b2r(v[d] ^ v[a], 32n);
    v[c] = (v[c] + v[d]) & B2_M; v[b] = b2r(v[b] ^ v[c], 24n);
    v[a] = (v[a] + v[b] + y) & B2_M; v[d] = b2r(v[d] ^ v[a], 16n);
    v[c] = (v[c] + v[d]) & B2_M; v[b] = b2r(v[b] ^ v[c], 63n);
  };
  for (let r = 0; r < 12; r += 1) {
    const s = B2_S[r % 10];
    g(0, 4, 8, 12, m[s[0]], m[s[1]]); g(1, 5, 9, 13, m[s[2]], m[s[3]]); g(2, 6, 10, 14, m[s[4]], m[s[5]]); g(3, 7, 11, 15, m[s[6]], m[s[7]]);
    g(0, 5, 10, 15, m[s[8]], m[s[9]]); g(1, 6, 11, 12, m[s[10]], m[s[11]]); g(2, 7, 8, 13, m[s[12]], m[s[13]]); g(3, 4, 9, 14, m[s[14]], m[s[15]]);
  }
  for (let i = 0; i < 8; i += 1) h[i] ^= v[i] ^ v[i + 8];
}
export function blake2b32(data) {
  const h = B2_IV.slice();
  h[0] ^= 0x01010020n;
  const n = data.length;
  let t = 0n;
  let at = 0;
  while (n - at > 128) { t += 128n; b2compress(h, data.subarray(at, at + 128), t, false); at += 128; }
  const last = new Uint8Array(128);
  last.set(data.subarray(at));
  t += BigInt(n - at);
  b2compress(h, last, t, true);
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i += 1) out[i] = Number((h[i >> 3] >> BigInt(8 * (i & 7))) & 0xffn);
  return out;
}
`;

const API = String.raw`
const covex = () => { if (!window.Covex) throw new Error('Load /site-sdk/v1.js before this file.'); return window.Covex; };
const big = (v) => (typeof v === 'bigint' ? v : BigInt(String(v ?? 0)));
const plain = (v) => (typeof v === 'bigint' ? v.toString() : v);
export async function coin(id = COVENANT_ID) {
  const r = await covex().chain.coin(id);
  const c = r?.coin;
  if (!c?.redeem_hex || c.covenant_id !== id) return null;
  if (c.simulated === true) return c;
  if (r.unspent !== true || !c.address || !Number.isSafeInteger(c.index) ||
      !/^[0-9a-f]{64}$/.test(c.txid)) return null;
  const src = CONTRACT.scriptHex;
  const start = CONTRACT.stateOffset * 2;
  const end = start + CONTRACT.stateLen * 2;
  const redeem = c.redeem_hex;
  if (!src || src.length !== redeem.length || src.slice(0, start) !== redeem.slice(0, start) ||
      src.slice(end) !== redeem.slice(end)) return null;
  const outputs = await covex().chain.utxos(c.address);
  const hits = outputs.filter(o => o.txid === c.txid && o.index === c.index);
  const row = hits[0];
  if (hits.length !== 1 || row.covenant_id !== id || row.script !== p2shLock(redeem) ||
      !/^[1-9][0-9]*$/.test(row.amount) || !/^[1-9][0-9]*$/.test(row.daa)) return null;
  return { ...c, value: row.amount, value_sompi: row.amount, daa_score: row.daa };
}
export async function state(id = COVENANT_ID) {
  const c = await coin(id);
  return c ? stateOfRedeem(CONTRACT, c.redeem_hex || c.redeemHex) : null;
}
export function kas(sompi) {
  const v = big(sompi);
  const whole = v / 100000000n;
  const frac = (v % 100000000n).toString().padStart(8, '0').replace(/0+$/, '');
  return whole.toLocaleString('en-US') + (frac ? '.' + frac : '') + ' KAS';
}
export function show(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'bigint') return v.toLocaleString('en-US');
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (Array.isArray(v)) return v.map(show).join(', ');
  return String(v);
}
export function watch(fn, id = COVENANT_ID) {
  let last = null;
  let alive = true;
  let revision = 0;
  const read = async () => {
    const current = ++revision;
    let c = null;
    let s = null;
    try {
      c = await coin(id);
      if (c) s = stateOfRedeem(CONTRACT, c.redeem_hex);
    } catch { c = null; }
    if (!alive || current !== revision) return;
    const key = JSON.stringify([c?.txid, c?.index, c?.value, c?.simulated, s], (k, v) => plain(v));
    if (key !== last) { last = key; fn(s, c); }
  };
  read();
  let stop = () => {};
  try { stop = covex().live.on('coin', read) || stop; } catch (e) { void e; }
  const timer = setInterval(read, 15000);
  return () => { alive = false; clearInterval(timer); try { stop(); } catch (e) { void e; } };
}
export async function plan(entry, args = {}, opts = {}) {
  const c = await coin(opts.covenantId || COVENANT_ID);
  if (!c) throw new Error('A current unspent output could not be verified. Refresh the page.');
  if (c.simulated) throw new Error('Simulated outputs cannot request a signature.');
  if (opts.expected && (opts.expected.txid !== c.txid || opts.expected.index !== c.index ||
      opts.expected.redeem_hex !== c.redeem_hex || opts.expected.simulated)) {
    throw new Error('This output changed. Refresh and review the current state.');
  }
  const input = planInput(CONTRACT, c, entry, args, { budget: opts.budget ?? 10, signer: opts.signer || '' });
  const value = big(c.value_sompi ?? c.value ?? c.amount ?? 0);
  const fee = big(opts.feeSompi ?? 300000);
  const pays = (opts.pay || []).map((p) => ({ lock: p.script || p2pkLock(p.xonly), sompi: big(p.sompi) }));
  const paid = pays.reduce((s, p) => s + p.sompi, 0n);
  const outputs = [];
  if (opts.keep !== false) {
    const redeem = opts.state && Object.keys(opts.state).length ? redeemWithState(CONTRACT, c.redeem_hex, opts.state) : c.redeem_hex;
    const keep = opts.keepSompi != null ? big(opts.keepSompi) : value - fee - paid;
    if (keep <= 0n) throw new Error('The coin is too small to keep the covenant and pay the fee.');
    outputs.push(planOutput(redeem, keep, { redeem: true, covenantId: c.covenant_id, input: 0 }));
  }
  for (const p of pays) outputs.push(planOutput(p.lock, p.sompi));
  if (!outputs.length) throw new Error('This spend has no outputs. Add a payment or keep the covenant.');
  return { tx_version: 1, entry, inputs: [input], outputs, lock_time: String(opts.lockTime || 0), payload_hex: '' };
}
export async function call(entry, args = {}, opts = {}) {
  const p = await plan(entry, args, opts);
  const signed = await covex().tx.sign(p);
  const sent = await covex().tx.send(signed.body, !!opts.checkOnly);
  return sent;
}
`;

export function contractJson(contract) {
  if (!contract) return null;
  return { name: contract.name, scriptHex: contract.scriptHex, entries: contract.entries, fields: contract.fields, stateOffset: contract.stateOffset, stateLen: contract.stateLen };
}

export function kitSource({ contract, covenantId = '' }) {
  const core = stripComments(KIT_RAW)
    .replace(/^import[^\n]*\n/m, '')
    .replace(/^export \{ hexToBytes, bytesToHex \};\n/m, '');
  return BASE + '\n' + core + '\nexport const CONTRACT = ' + JSON.stringify(contractJson(contract), null, 2) + ';\nexport const COVENANT_ID = ' + JSON.stringify(String(covenantId || '')) + ';\n' + API;
}
