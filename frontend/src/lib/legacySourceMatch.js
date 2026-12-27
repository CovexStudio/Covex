// legacy (v8) events compile their values into the code, so the code bytes of a live v8
// coin cannot be compared to the one pinned build. The proof for them is the same one anybody can
// run: compile the published legacy source with this event's own constructor values on the pinned
// silverc and compare the lock to the output Kaspa holds from the genesis transaction.
import { sha256 } from '@noble/hashes/sha256';

import { hash } from './covenantSpec/indexedValues.js';

// Compare the final compiler output to the archived reference. A compiler
// transformation can legitimately change the raw, pre-transformation hash.
export function registryBuildIssue(version) {
  if (!version) return 'unverified';
  const built = version.compiled_template_hash;
  const references = [version.pin_template_hash, version.template_hash].filter(v => v != null);
  for (const pin of references) {
    if (!hash(pin) || !hash(built)) return 'incomplete';
    if (pin.toLowerCase() !== built.toLowerCase()) return 'mismatch';
  }
  if (version.verified !== true) return 'unverified';
  const checks = version.checks;
  if (!hash(built) || !hash(version.source_sha256) ||
      version.source_url !== '/covenant-src/v/' + version.source_sha256 + '.sil' ||
      (version.legacy !== undefined && typeof version.legacy !== 'boolean') ||
      (version.per_instance !== undefined && typeof version.per_instance !== 'boolean') ||
      !Array.isArray(checks) || checks.length < 2) return 'incomplete';
  if (checks.some(c => c?.ok !== true || (c.want !== undefined &&
      (!hash(c.want) || !hash(c.got) || c.want.toLowerCase() !== c.got.toLowerCase())))) return 'failed';

  // An attested source check and a distinct build check are both required.
  // Some older receipts record the digest only in the build check. Listings
  // and fee vaults can instead carry a byte-for-byte script comparison.
  const [sourceCheck, ...buildChecks] = checks;
  if (!hash(sourceCheck.want)) return 'incomplete';
  const digestMatched = buildChecks.some(c => hash(c.got) && hash(c.want) && c.got.toLowerCase() === built.toLowerCase());
  if (references.length) return digestMatched ? '' : 'incomplete';
  if (version.legacy !== undefined) return 'incomplete';
  if (version.per_instance !== true && digestMatched) return '';
  const scriptCheck = buildChecks.find(c =>
    c.check === 'recompiled script equals the registry script byte for byte' && /^[1-9]\d* bytes$/.test(c.got));
  if (!scriptCheck) return 'incomplete';
  if (version.per_instance === true) {
    const script = version.pin_redeem_hex;
    if (typeof script !== 'string' || !/^(?:[\da-f]{2})+$/i.test(script) ||
        scriptCheck.got !== script.length / 2 + ' bytes') return 'incomplete';
  } else if (version.role !== 'event fee vault') return 'incomplete';
  return '';
}

// A row explicitly identified as historical cannot borrow the current
// release's matching bytes. Rows predating the flag still need an exact match.
export function versionsForRow(versions, row) {
  return (versions || []).filter(v => !!v && (typeof row?.legacy !== 'boolean' || !!v.legacy === row.legacy));
}

const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
const stripComments = (s) => String(s || '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

/** [{type, name}] of the contract header: `contract Name(byte[32] a, int b,...)`. */
export function ctorParamsOf(source) {
  const m = /\bcontract\s+\w+\s*\(([^)]*)\)/.exec(stripComments(source));
  if (!m) return [];
  return m[1].split(',').map((p) => p.trim()).filter(Boolean).map((p) => {
    const parts = p.split(/\s+/);
    return { type: parts.slice(0, -1).join(' '), name: parts[parts.length - 1] };
  });
}

const bytesOf = (v) => {
  if (Array.isArray(v)) return v.every((n) => Number.isInteger(n) && n >= 0 && n <= 255) ? v : null;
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
      if (!(typeof v === 'number' || (typeof v === 'string' && /^-?(?:0|[1-9]\d*)$/.test(v)))) return null;
      if (!Number.isSafeInteger(Number(v))) return null;
      out.push({ kind: 'int', value: Number(v), data: Number(v) });
    } else {
      const b = bytesOf(v);
      const width = /^byte\[(\d+)\]$/.exec(p.type);
      if (!b || (width && Number(width[1]) !== b.length) || (p.type === 'pubkey' && b.length !== 32)) return null;
      out.push({ kind: 'bytes', value: b, data: b });
    }
  }
  return out;
}

// A source-only legacy record has no registry build to compare. It can supply
// bytes to a separate, event-specific rebuild. Any build evidence, including
// a missing/null pin in an otherwise recorded receipt, keeps the stricter path.
function sourceOnlyVersion(v, versions) {
  return v.legacy === true && v.per_instance === true && v.verified === false &&
    Array.isArray(v.checks) && v.checks.length === 0 &&
    !['template_hash', 'pin_template_hash', 'compiled_template_hash', 'raw_template_hash',
      'pin_redeem_hex'].some(field => Object.hasOwn(v, field)) &&
    hash(v.source_sha256) && v.source_url === '/covenant-src/v/' + v.source_sha256 + '.sil' &&
    !versions.some(other => other !== v && other?.source_sha256 === v.source_sha256);
}

/**
 * The legacy version of `versions` whose source, compiled with this row's values, gives a lock
 * that the genesis transaction holds on chain. Null when none does or a read fails.
 * Deps: fetchText(url) -> source text, compile(source, args) -> p2sh script hex, genesisScripts() -> [hex] for exactly the requested output.
 */
export async function matchLegacyVersion({ row, versions, fetchText, compile, genesisScripts, includeCurrent = false, allowIndependent = false, signal }) {
  const cands = versionsForRow(versions, row).filter(v =>
    (v.legacy || (includeCurrent && v.per_instance)) && v.source_url &&
    (!registryBuildIssue(v) || (allowIndependent && sourceOnlyVersion(v, versions))));
  if (!row || !cands.length) return null;
  let scripts = null;
  for (const v of cands) {
    if (signal?.aborted) return null;
    if (!/^[a-f0-9]{64}$/i.test(v.source_sha256)) continue;
    try {
      const text = await fetchText(v.source_url, v.source_sha256);
      const bytes = new TextEncoder().encode(text);
      if ((v.bytes !== undefined && v.bytes !== bytes.length) || hex(sha256(bytes)) !== v.source_sha256.toLowerCase()) continue;
      const args = ctorArgsFor(ctorParamsOf(text), row.ctor_values);
      if (!args) continue;
      const p2sh = String(await compile(text, args) || '').toLowerCase();
      if (!/^aa20[a-f0-9]{64}87$/.test(p2sh)) continue;
      if (!scripts) scripts = (await genesisScripts() || []).map((s) => String(s).toLowerCase());
      if (!signal?.aborted && scripts.length === 1 && scripts[0] === p2sh) return v;
    } catch { /* try the next version */ }
  }
  return null;
}
