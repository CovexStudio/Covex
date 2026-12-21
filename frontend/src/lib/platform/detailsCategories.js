// detailsCategories.js. Sorts the facts Details already has into the
// Fees and payouts, Timing and Settlement and protections sections. Pure: it only reads the Details
// model (constructor values, contract roles, entries, declared steps, attesters) and never invents
// a value. A fact that fits no category stays where it is shown today.

import { LOCKTIME_THRESHOLD } from '../daa.js';
import { eventUtc, priceTextE8, unsignedEventInteger } from '../eventNumbers.js';
import { daaText, durationText, kasText } from './kindView.js';
import { plainAmount, plainPayee } from './plainAmount.js';

const opWords = (t) => String(t ?? '')
  .replace(/OpTxInputDaaScore\(\s*\d+\s*\)/g, "the coin's DAA score")
  .replace(/OpTxInputDaaScore\b/g, "the coin's DAA score")
;

const base = (name) => String(name || '').replace(/^init_/, '');
const words = (name) => base(name).replace(/_/g, ' ').trim();
const cap = (t) => (t ? t[0].toUpperCase() + t.slice(1) : t);
const isZeroHex = (t) => /^0*$/.test(String(t || ''));

function pct(bps) {
  const n = Number(bps);
  if (!Number.isFinite(n)) return String(bps);
  const p = n / 100;
  return (Number.isInteger(p) ? String(p) : p.toFixed(2).replace(/0+$/, '')) + ' percent';
}

const FEE_NAME = /fee_bps|keep_bps|(^|_)(fee|entry_fee|ticket)$/;
const TIME_DAA = /(?:_daa|(?:^|_)deadline)$/;
const TIME_WINDOW = /(^|_)(window|jwin|rw|abortw|base|inc|resolve_window|period|timeout)$/;
const TIME_TS = /(^|_)resolve_ts$/;
const SETTLE_KEY = /(^|_)(oracle_pk|referee_pk|attester|signer|signers)$/;

function ctorAll(d) {
  const out = [];
  for (const c of d.contracts || []) for (const a of c.ctor || []) out.push({ contract: c.name, ...a, key: base(a.name) });
  return out;
}

const many = (d) => (d.contracts || []).length > 1;
const label = (d, contract, text) => (many(d) ? contract + ': ' + text : text);

export function feeRows(d) {
  const rows = [];
  if (d.feeVault?.address) rows.push({ label: 'Creator fee vault', value: d.feeVault.address, kind: 'address', note: d.feeVault.plain ? 'A plain script vault with no covenant id.' : 'Contract ' + d.feeVault.contract });
  for (const a of ctorAll(d)) {
    if (a.hex || a.items) {
      if (/fee_vault$|(^|_)vault$/.test(a.key) && a.hex && !isZeroHex(a.text)) {
        rows.push({ label: label(d, a.contract, 'Fee vault written into the code'), value: a.text, kind: 'hash' });
      }
      continue;
    }
    if (!FEE_NAME.test(a.key)) continue;
    const n = Number(a.text);
    if (!Number.isFinite(n)) continue;
    if (/bps$/.test(a.key)) rows.push({ label: label(d, a.contract, /keep/.test(a.key) ? 'Kept back on a refund' : 'Fee rate'), value: pct(n) });
    else rows.push({ label: label(d, a.contract, a.key === 'ticket' ? 'Ticket price' : cap(words(a.key))), value: n >= 100000 ? kasText(n) + ' (' + n + ' sompi)' : String(n) });
  }
  for (const c of d.contracts || []) {
    const isVault = /vault/i.test(c.name) || (c.roles || []).some((r) => /fee vault/.test(r)) || d.feeVault?.contract === c.name;
    if (!isVault) continue;
    if (c.address && !rows.some((r) => r.value === c.address)) rows.push({ label: c.name + ' address', value: c.address, kind: 'address' });
    for (const e of c.entries || []) {
      if (/claim|withdraw|close|sweep/.test(e.name)) {
        rows.push({ label: c.name + ', ' + e.name, value: [e.who, ...(e.when || [])].filter(Boolean).join(' ') + (e.effect?.length ? ' Result: ' + e.effect.join('; ') + '.' : ''), kind: 'text' });
      }
    }
  }
  for (const s of d.steps || []) {
    (s.pays || []).forEach((p, k) => {
      // Plain English with real percentages: "2 percent of the stake goes to the Fee vault".
      const amount = cap(plainAmount(p.raw !== undefined && p.raw !== '' ? p.raw : p.value) || String(p.value || ''));
      rows.push({ label: s.label + ((s.pays || []).length > 1 ? ', payout ' + (k + 1) : ''), value: amount + ' goes to ' + plainPayee(p.to) + (p.keeps?.length ? ', and ' + p.keeps.join(', ') : '') + '.', kind: 'text' });
    });
  }
  return rows;
}

export function timingRows(d, tip) {
  const rows = [];
  for (const a of ctorAll(d)) {
    if (a.hex || a.items) continue;
    const n = unsignedEventInteger(a.text);
    if (!n) continue;
    if (TIME_DAA.test(a.key) && (a.key.endsWith('_daa') || n > 1000000n && n < BigInt(LOCKTIME_THRESHOLD))) rows.push({ label: label(d, a.contract, cap(words(a.key).replace(/ daa$/, ''))), value: daaText(n, tip) });
    else if (TIME_TS.test(a.key)) rows.push({ label: label(d, a.contract, cap(words(a.key))), value: eventUtc(n) || String(n) + ' Unix seconds' });
    else if (TIME_WINDOW.test(a.key) && n > 0) {
      const secs = /resolve_window/.test(a.key);
      rows.push({ label: label(d, a.contract, cap(words(a.key))), value: secs ? n + ' seconds' : n + ' DAA' + (n <= Number.MAX_SAFE_INTEGER ? ', about ' + durationText(n) : '') });
    }
  }
  const seen = new Set();
  for (const c of d.contracts || []) {
    for (const e of c.entries || []) {
      for (const w of e.when || []) {
        if (!/DAA|clock|wait|younger|time/i.test(w)) continue;
        const key = c.name + '|' + e.name + '|' + w;
        if (seen.has(key)) continue;
        seen.add(key);
        rows.push({ label: label(d, c.name, e.name), value: cap(opWords(w)) });
      }
    }
  }
  for (const s of d.steps || []) {
    const w = (s.when || []).filter((x) => /DAA|clock/i.test(x));
    if (w.length) rows.push({ label: s.label, value: w.map((x) => cap(opWords(x))).join('; ') });
  }
  return rows;
}

export function settlementRows(d) {
  const rows = [];
  for (const c of d.contracts || []) {
    if (!c.resolution) continue;
    for (const r of c.resolution.rows || []) rows.push({ label: label(d, c.name, r.label), value: r.text, kind: 'text', keys: r.keys || [], warn: !c.resolution.matches });
  }
  for (const a of ctorAll(d)) {
    if (a.hex && SETTLE_KEY.test(a.key) && !isZeroHex(a.text)) rows.push({ label: label(d, a.contract, /referee/.test(a.key) ? 'Referee key that signs results' : 'Oracle key that signs results'), value: a.text, kind: 'pubkey' });
    else if (!a.hex && !a.items && /(?:^|_)threshold_e8$/.test(a.key)) {
      const price = priceTextE8(a.text, 2);
      rows.push({ label: label(d, a.contract, 'Price threshold'), value: price ? price + ' USD per KAS' : 'Unavailable' });
    }
  }
  for (const a of d.attesters || []) rows.push({ label: 'Signed data: ' + a.label, value: a.pubkey, kind: 'pubkey', note: 'BIP340 signature over the ' + a.hash + ' hash of each message.' });
  const seen = new Set();
  for (const c of d.contracts || []) {
    for (const e of c.entries || []) {
      const text = [e.who, ...(e.when || []), ...(e.effect || [])].join(' ');
      let kind = '';
      if (/oracle|signed data|signed message/i.test(e.who + ' ' + e.label)) kind = 'Oracle attestation';
      else if (/several signatures|threshold|of the signers/i.test(e.who + ' ' + e.label)) kind = 'Several signers';
      else if (/challenge/i.test(text)) kind = 'Challenge window';
      else if (/refund/i.test(e.name + ' ' + text)) kind = 'Refund';
      if (!kind) continue;
      const key = c.name + '|' + e.name;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push({ label: label(d, c.name, kind + ', ' + e.name), value: [e.who, e.when?.length ? 'When: ' + e.when.join('; ') + '.' : '', e.effect?.length ? 'Result: ' + e.effect.join('; ') + '.' : ''].filter(Boolean).join(' '), kind: 'text' });
    }
  }
  return rows;
}
