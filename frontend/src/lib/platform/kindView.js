// kindView.js (creator platform, gap 3). Explore shows a creator's declared kind: which coins are
// instances, which state fields to show and how, and which values mean open, live or done.
// Everything comes from the declaration and the compiler's state layout. No kind is built in.
import { unsignedEventInteger } from '../eventNumbers.js';
import { decodeState } from './codec.js';

export const DAA_PER_SECOND = 10;

export function kasText(sompi) {
  const s = BigInt(sompi);
  const neg = s < 0n;
  const a = neg ? -s : s;
  const w = a / 100000000n;
  const f = (a % 100000000n).toString().padStart(8, '0').replace(/0+$/, '');
  return `${neg ? '-' : ''}${w}${f ? `.${f}` : ''} KAS`;
}

export function durationText(daa) {
  const sec = Number(BigInt(daa) / BigInt(DAA_PER_SECOND));
  if (sec < 60) return `${sec} s`;
  const m = Math.floor(sec / 60);
  const rest = sec % 60;
  if (m < 60) return rest ? `${m} min ${rest} s` : `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} h ${m % 60} min`;
  return `${Math.floor(h / 24)} days`;
}

/** A DAA score as "DAA n (about YYYY-MM-DD HH:MM UTC)" from the tip and the time it was read. */
export function daaText(daa, tip) {
  const d = unsignedEventInteger(daa);
  if (d === null) return 'DAA unavailable';
  const base = unsignedEventInteger(tip?.daa);
  const at = tip?.at;
  if (!base || !Number.isSafeInteger(at) || at <= 0 || at > 253402300799999 ||
      (tip.expiresAt != null && (!Number.isFinite(tip.expiresAt) || tip.expiresAt <= Date.now()))) return `DAA ${d}`;
  const ms = at + Number(d - base) * (1000 / DAA_PER_SECOND);
  if (!Number.isSafeInteger(ms) || ms <= 0 || ms > 253402300799999) return `DAA ${d}`;
  const iso = new Date(ms).toISOString().slice(0, 16).replace('T', ' ');
  return `DAA ${d} (about ${iso} UTC)`;
}

export function stateOf(project, inst) {
  const c = project?.compiled?.[inst?.contract];
  if (!c?.state_fields || !inst?.state_hex) return null;
  try { return decodeState(c.state_fields, inst.state_hex); } catch { return null; }
}

/** One declared field as display parts: { label, text, hex? } (hex shows as a one line id). */
export function fieldValue(field, inst, state, tip) {
  let raw;
  if (field.from === 'value') raw = String(inst.value ?? '0');
  else if (field.from === 'age_daa') raw = tip?.daa && inst.daa ? String(BigInt(tip.daa) - BigInt(inst.daa)) : null;
  else raw = state ? state[field.from.slice(6)] : null;
  const label = field.label || field.key;
  if (raw === null || raw === undefined) return { label, text: 'Unknown' };
  try {
    switch (field.format) {
      case 'kas': return { label, text: kasText(raw) };
      case 'int': return { label, text: String(raw) };
      case 'daa': return { label, text: daaText(raw, tip) };
      case 'duration_daa': return { label, text: `${raw} DAA, ${durationText(raw)}` };
      case 'enum': return { label, text: field.enum?.[String(raw)] ?? String(raw) };
      case 'hex': return { label, hex: String(raw) };
      case 'text': {
        const t = /^[0-9a-f]*$/i.test(String(raw)) && String(raw).length % 2 === 0
          ? new TextDecoder('utf-8', { fatal: false }).decode(Uint8Array.from(String(raw).match(/../g) || [], (h) => parseInt(h, 16))).replace(/[\u0000-\u001f\u2013\u2014]/g, ' ').trim()
          : String(raw);
        return { label, text: t.slice(0, 80) };
      }
      default: return { label, text: String(raw) };
    }
  } catch {
    return { label, text: String(raw) };
  }
}

export function phaseOf(kind, state, inst) {
  if (inst && inst.unspent === false) return 'done';
  const ph = kind?.phases;
  if (!ph || !state) return inst?.unspent ? 'live' : null;
  const v = Number(state[ph.field.slice(6)]);
  if ((ph.open || []).includes(v)) return 'open';
  if ((ph.live || []).includes(v)) return 'live';
  if ((ph.done || []).includes(v)) return 'done';
  return null;
}

/** Counts and the open rows a card shows. */
export function summarize(project, instances, tip, max = 3) {
  const kind = project?.record?.kind;
  const counts = { open: 0, live: 0, done: 0 };
  const open = [];
  for (const inst of instances || []) {
    const st = stateOf(project, inst);
    const ph = phaseOf(kind, st, inst);
    if (ph) counts[ph] += 1;
    if (ph === 'open' && open.length < max) open.push({ inst, fields: (kind?.fields || []).map((f) => fieldValue(f, inst, st, tip)) });
  }
  return { counts, open };
}
