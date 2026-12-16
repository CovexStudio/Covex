// ideSettle.js (Studio finish, 2026-12-16). Staged only.
// Settlement protections in the Studio workspace: the same result settings Build writes under
// Add a rule (M of N signers, a challenge window before payout, a full refund fallback). Reads
// them back from covenant.sil with the same reader Build and the event Details use, and writes
// them with the same writer, so the code in the covenant is the same whichever place set it.
import { applyResolution, readResolution, resolutionPieces, DEFAULT_RESOLUTION } from '../../lib/resolutionRule.js';

const MARK_OPEN = '    // Result settings written by the signature rule in Build. Change them there or edit them here.';
const OWN_NOTE = '    // Write your own entries below. Pay out with res_final(), refund with res_refunding().';

const squash = (t) => String(t || '').replace(/\/\/[^\n]*/g, '').replace(/\s+/g, ' ').trim();

function stateFieldsOf(body) {
  const out = [];
  const re = /^\s{4}(int|bool|byte|pubkey|string|byte\[\d*\])\s+(\w+)\s*=\s*[^;]+;/gm;
  let m = re.exec(body);
  while (m) {
    if (!/^res_/.test(m[2])) out.push(m[2]);
    m = re.exec(body);
  }
  return out;
}

function contractSpan(src) {
  const m = /contract\s+(\w+)\s*\(([^)]*)\)\s*\{/.exec(src);
  if (!m) return null;
  const open = m.index + m[0].length - 1;
  let depth = 0;
  for (let i = open; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') { depth -= 1; if (depth === 0) return { m, open, close: i }; }
  }
  return null;
}

// Finds `piece` in `body` as whole lines, ignoring comments and spacing, and returns [start, end]
// in body, or null. Only used when the source still matches what the rule wrote.
function findPiece(body, piece) {
  const want = squash(piece);
  if (!want) return null;
  const lines = body.split('\n');
  let at = 0;
  const starts = lines.map((l) => { const s = at; at += l.length + 1; return s; });
  const firstWord = want.split(' ')[0];
  for (let i = 0; i < lines.length; i += 1) {
    if (!squash(lines[i]).startsWith(firstWord)) continue;
    for (let j = i; j < lines.length; j += 1) {
      const got = squash(lines.slice(i, j + 1).join('\n'));
      if (got === want) {
        // Pieces carry leading comment lines that squash drops, so take the comment lines just above too.
        let k = i;
        while (k > 0 && /^\s*\/\//.test(lines[k - 1])) k -= 1;
        let start = starts[k];
        let end = starts[j] + lines[j].length;
        if (body[end] === '\n') end += 1;
        return [start, end];
      }
      if (!want.startsWith(got)) break;
    }
  }
  return null;
}

/** The covenant source without the result settings the rule wrote, or null when they cannot be removed safely. */
export function stripResolution(source) {
  const src = String(source || '');
  const read = readResolution(src);
  if (!read || !read.matches) return null;
  const span = contractSpan(src);
  if (!span) return null;
  let body = src.slice(span.open + 1, span.close);
  const p = resolutionPieces(read.settings, { stateFields: stateFieldsOf(body) });
  const ranges = [];
  for (const piece of [p.state, p.constants, ...p.functions, ...p.entries]) {
    const r = findPiece(body, piece);
    if (!r) return null;
    ranges.push(r);
  }
  ranges.sort((a, b) => b[0] - a[0]);
  for (const [s, e] of ranges) body = body.slice(0, s) + body.slice(e);
  body = body.split('\n').filter((l) => l !== MARK_OPEN && l !== OWN_NOTE).join('\n');
  body = body.replace(/\n{3,}/g, '\n\n').replace(/^\s*\n/, '\n').replace(/\n\s*$/, '\n');
  const ctor = span.m[2].split(',').map((x) => x.trim()).filter(Boolean).filter((x) => !/^res_/.test(x.split(/\s+/).pop())).join(', ');
  const head = `contract ${span.m[1]}(${ctor}) {`;
  return `${src.slice(0, span.m.index)}${head}${body}}${src.slice(span.close + 1)}`;
}

const kas = (sompi) => {
  const n = BigInt(sompi || 0);
  if (n === 0n) return '';
  const w = n / 100000000n;
  const f = (n % 100000000n).toString().padStart(8, '0').replace(/0+$/, '');
  return f ? `${w}.${f}` : `${w}`;
};

/** Form values for ResultSettings, from what readResolution returns. */
export function formOf(read) {
  if (!read) return { ...DEFAULT_RESOLUTION };
  const s = read.settings;
  const pos = (v) => (BigInt(v) > 0n ? String(v) : '');
  const bound = (v) => (BigInt(v) < 0n ? '' : String(v));
  return {
    ...DEFAULT_RESOLUTION,
    attest: 'value',
    signers: s.signers,
    needed: s.needed,
    hash: s.hash,
    agree: s.agree,
    toleranceBps: s.toleranceBps < 0 ? 0 : s.toleranceBps,
    settle: s.settle,
    decimals: s.decimals,
    min: bound(s.min),
    max: bound(s.max),
    fromDaa: pos(s.fromDaa),
    window: String(s.window),
    conflictNeeded: s.conflictNeeded || 1,
    onConflict: s.onConflict,
    backupSigners: s.backupSigners,
    backupNeeded: s.backupNeeded,
    bondKas: kas(s.bond),
    refundDaa: pos(s.refundDaa),
    stepFeeKas: kas(s.stepFee) || '0',
  };
}

/**
 * Writes `next` into the covenant source.
 * next.attest 'spend' removes result settings the rule wrote. Otherwise they are added, or replaced.
 * Returns { ok, source, error }.
 */
export function writeSettlement(source, next) {
  const src = String(source || '');
  const read = readResolution(src);
  let base = src;
  if (read) {
    if (!read.matches) return { ok: false, source: src, error: 'The result settings in covenant.sil were edited by hand, so Studio cannot rewrite them safely. Change them in the source.' };
    base = stripResolution(src);
    if (base === null) return { ok: false, source: src, error: 'Studio could not find where the result settings start and end in covenant.sil. Change them in the source.' };
    const sp = contractSpan(base);
    // The covenant was only the result settings (Build wrote a whole contract into an empty editor).
    if (sp && !squash(base.slice(sp.open + 1, sp.close))) base = '';
  }
  if (!next || next.attest !== 'value') return { ok: true, source: read ? base : src };
  const r = applyResolution(base, next);
  return r.ok ? { ok: true, source: r.source } : { ok: false, source: src, error: r.error };
}
