// gb3final: legacy (v8) events compile their values into the code, so the code bytes of a live v8
// coin cannot be compared to the one pinned build. The proof for them is the same one anybody can
// run: compile the published legacy source with this event's own constructor values on the pinned
// silverc and compare the lock to the output Kaspa holds from the genesis transaction.
import { sha256 } from '@noble/hashes/sha256';

const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
const stripComments = (s) => String(s || '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

/** [{type, name}] of the contract header: `contract Name(byte[32] a, int b, ...)`. */
export function ctorParamsOf(source) {
  const m = /\bcontract\s+\w+\s*\(([^)]*)\)/.exec(stripComments(source));
  if (!m) return [];
  return m[1].split(',').map((p) => p.trim()).filter(Boolean).map((p) => {
    const parts = p.split(/\s+/);
    return { type: parts.slice(0, -1).join(' '), name: parts[parts.length - 1] };
  });
}

const bytesOf = (v) => {
  if (Array.isArray(v)) return v.map(Number);
  const s = String(v || '');
  if (/^([0-9a-f]{2})+$/i.test(s)) return s.match(/../g).map((x) => parseInt(x, 16));
  return null;
};

/** silverc constructor args from the row's named values, or null when one is missing. */
export function ctorArgsFor(params, values) {
  let vals = values;
  if (typeof vals === 'string') { try { vals = JSON.parse(vals); } catch { vals = null; } }
  if (!params.length || !vals || typeof vals !== 'object') return null;
  const out = [];
  for (const p of params) {
    const v = vals[p.name];
    if (v === undefined || v === null) return null;
    if (p.type === 'int') {
      if (!Number.isFinite(Number(v))) return null;
      out.push({ kind: 'int', value: Number(v), data: Number(v) });
    } else {
      const b = bytesOf(v);
      if (!b) return null;
      out.push({ kind: 'bytes', value: b, data: b });
    }
  }
  return out;
}

/**
 * The legacy version of `versions` whose source, compiled with this row's values, gives a lock
 * that the genesis transaction holds on chain. Null when none does or a read fails.
 * Deps: fetchText(url) -> source text, compile(source, args) -> p2sh script hex, genesisScripts() -> [hex].
 */
export async function matchLegacyVersion({ row, versions, fetchText, compile, genesisScripts }) {
  const cands = (versions || []).filter((v) => v.legacy && v.source_url);
  if (!row || !cands.length) return null;
  let scripts = null;
  for (const v of cands) {
    try {
      const text = await fetchText(v.source_url);
      if (v.source_sha256 && hex(sha256(new TextEncoder().encode(text))) !== String(v.source_sha256).toLowerCase()) continue;
      const args = ctorArgsFor(ctorParamsOf(text), row.ctor_values);
      if (!args) continue;
      const p2sh = String(await compile(text, args) || '').toLowerCase();
      if (!p2sh) continue;
      if (!scripts) scripts = (await genesisScripts() || []).map((s) => String(s).toLowerCase());
      if (scripts.includes(p2sh)) return v;
    } catch { /* try the next version */ }
  }
  return null;
}
