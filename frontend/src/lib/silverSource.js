// silverSource.js - pure helpers for the Build page's Add Oracle section. They
// rewrite the covenant DSL source in the editor; no React, no fetches,
// unit-tested in isolation.
//
// THE DIRECTIVE GRAMMAR IS THE BACKEND'S, BYTE FOR BYTE. backend/src/compiler.rs
// parse_dsl reads the resolution mode from a comment matching
//     ;; ── Resolution: <Word>
// (the "── " box-drawing prefix is LITERAL and required; only the first word is
// inspected: contains "custom" -> custom, anything else -> oracle, absent ->
// oracle). The resolver key comes from ";; Key: <hex>". Do not "clean up" these
// spellings: a miss silently changes the declared mode with zero errors.
//
// The proof mode and its ";; Verifier: <key>" directive went with the rest of the
// ZK on 2026-09-07, on both sides: parse_dsl no longer recognises the word, so a
// declaration written here would compile to plain oracle resolution and the source
// would claim something the compiler does not read.
//
// HOW MANY OF EACH A COVENANT CAN CARRY (verified against this platform, not
// assumed):
//   RESOLVERS: MANY. shared/covenant-config models resolution.oracle with a
//   'multi' provider, a providers[] list and an integer threshold, and the
//   deploy path takes pubkeys_hex[] plus `required`, which is a real k-of-n
//   quorum the script engine enforces. A covenant may therefore name several
//   resolvers and require a threshold of them to agree.
//
// Several resolvers are written as ONE ';; Key:' line with comma-separated keys
// rather than several ';; Key:' lines, because the backend regex captures only
// the FIRST match: separate lines would silently drop every key after the first,
// while one line carries the whole set into the compiled metadata intact.
//
// HONESTY: these directives set the DECLARED resolution mode carried in the
// compiled metadata payload. The compiled bytecode contains no resolver check;
// on-chain enforcement of a resolver condition comes from the covenant kind
// chosen at deploy time. UI copy that says otherwise is overclaiming; see the
// Build page's own note.

// The literal prefix the backend regex requires. U+2500 box-drawing characters,
// NOT em dashes (the repo's punctuation gate bans those; these are allowed).
export const RESOLUTION_PREFIX = ';; ── Resolution:';

const RESOLUTION_LINE = /^\s*;; ── Resolution:.*$/gm;
const KEY_LINE = /^\s*;; Key:.*$/gm;
const THRESHOLD_LINE = /^\s*;; Threshold:.*$/gm;

// A minimal covenant that compiles: parse_outcomes refuses a source with zero
// Outcome branches, and VerifyPayout takes (source, recipient, amount) as three
// DISTINCT identifiers. 'locked' names the covenant's locked value.
export const MINIMAL_COVENANT = `Covenant MyCovenant {
  fee: 0
  Outcome::Released => { VerifyPayout(treasury, recipient, locked) }
}`;

/** True when the source already carries a Covenant block to inject into. */
export function hasCovenantBlock(source) {
  return /Covenant\s+\w+\s*\{/.test(source || '');
}

/**
 * The declared resolution mode of the source, mirroring parse_dsl: 'oracle' |
 * 'custom' when a directive is present, null when none is declared.
 * (The backend defaults an absent directive to oracle; the editor treats
 * "nothing declared" as its own state so the toggles read the truth.)
 */
export function declaredResolution(source) {
  const m = /;; ── Resolution:\s*(\S+)/.exec(source || '');
  if (!m) return null;
  const word = m[1].toLowerCase();
  if (word.includes('custom')) return 'custom';
  return 'oracle';
}

/** The declared resolver key (";; Key: <hex>"), or '' when none. */
export function declaredKey(source) {
  const m = /;; Key:\s*(.+)/.exec(source || '');
  return m ? m[1].trim() : '';
}

/** The declared resolvers as a list. One key or many; empty when none. */
export function declaredKeys(source) {
  const raw = declaredKey(source);
  if (!raw) return [];
  return raw.split(',').map((k) => k.trim()).filter(Boolean);
}

/**
 * The declared quorum (";; Threshold: k"). Null when the covenant names no
 * threshold, which means every named resolver is expected to sign.
 */
export function declaredThreshold(source) {
  const m = /;; Threshold:\s*(\d+)/.exec(source || '');
  return m ? Number(m[1]) : null;
}

const ZK_KEY_LINE = /^[ \t]*;; ZkKey:.*$/gm;
const ZK_COMMENT_LINE = /^\/\/ ZkKey:.*$/gm;

/** The verifying key recorded in the source, if the author added one. */
export function declaredZkKey(source) {
  const dsl = /;; ZkKey:\s*([0-9a-fA-F]+)/.exec(source || '');
  if (dsl) return dsl[1].toLowerCase();
  const sil = /\/\/ ZkKey:\s*([0-9a-fA-F]+)/.exec(source || '');
  return sil ? sil[1].toLowerCase() : '';
}

/**
 * Record a verifying key in the source. A Covenant block gets a `;; ZkKey` line.
 * SilverScript gets a `// ZkKey` comment, which the compiler drops. An empty
 * editor receives the minimal covenant first. A non-empty source with neither
 * shape is returned unchanged.
 */
export function setZkKey(source, vk) {
  const key = String(vk || '').trim().toLowerCase().replace(/^0x/, '').replace(/[^0-9a-f]/g, '');
  let src = String(source || '')
    .replace(ZK_KEY_LINE, ' ')
    .replace(ZK_COMMENT_LINE, ' ')
    .split('\n')
    .filter((line) => line !== ' ')
    .join('\n');
  if (!key) return src;
  if (hasCovenantBlock(src) || !src.trim()) {
    if (!hasCovenantBlock(src)) src = MINIMAL_COVENANT;
    return src.replace(/(Covenant\s+\w+\s*\{)/, `$1\n  ;; ZkKey: ${key}`);
  }
  const line = `// ZkKey: ${key}`;
  if (/^pragma[^\n]*\n/.test(src)) return src.replace(/^(pragma[^\n]*\n)/, `$1${line}\n`);
  return `${line}\n${src}`;
}

/** Remove every managed directive line (resolution, key, threshold). */
export function stripResolution(source) {
  return (source || '')
    .replace(RESOLUTION_LINE, ' ')
    .replace(KEY_LINE, ' ')
    .replace(THRESHOLD_LINE, ' ')
    .split('\n')
    .filter((l) => l !== ' ')
    .join('\n');
}

/**
 * Set the declared resolution of the source and return the rewritten text.
 *   mode 'oracle': inserts the resolver directive (+ ";; Key: <key>" when a key
 *                  is given).
 *   mode null:     removes the directives entirely.
 * The directive lines are inserted directly under the covenant's opening brace.
 * An EMPTY editor gains MINIMAL_COVENANT first, so the result always compiles.
 *
 * A NON-EMPTY source that declares no Covenant block is returned UNCHANGED. These
 * directives are Covex DSL comments, and in a SilverScript buffer they have nowhere
 * to go: hasCovenantBlock only matches `Covenant <Name> {`, so this used to PREPEND
 * the whole scaffold above the author's own contract. The result parsed as neither
 * language, and declaredResolution then found the directive and painted the switch
 * ON, so the page reported a resolver its author never wrote on a covenant that
 * could no longer compile.
 *
 * That is the path a visitor actually takes, not a hypothetical: the language
 * reference is the FIRST card in the sidebar, so they copy a snippet into the editor
 * and then reach for the switch directly below it.
 */
export function setResolution(source, mode, key = '') {
  let src = stripResolution(source);
  if (mode == null) return src;
  if (!hasCovenantBlock(src)) {
    // Nothing to inject into means nothing is injected. Return `source`, not `src`,
    // so a refused write cannot silently strip directive lines on the way out.
    if (src.trim()) return source;
    src = MINIMAL_COVENANT;
  }
  // `key` accepts a bare string (one resolver) or { keys: [...], threshold: n }.
  const opts = key && typeof key === 'object' ? key : { keys: [key], threshold: null };
  const keys = (opts.keys || []).map((x) => String(x || '').trim()).filter(Boolean);
  const lines = [];
  const many = keys.length > 1;
  lines.push(`  ${RESOLUTION_PREFIX} Covex Oracle (deployer-bound resolver${many ? 's' : ''})`);
  if (keys.length) lines.push(`  ;; Key: ${keys.join(',')}`);
  // A threshold only means something with several resolvers, and is clamped
  // into 1..n so the source can never declare a quorum that cannot be met.
  if (many) {
    const q = Math.min(Math.max(1, Number(opts.threshold) || keys.length), keys.length);
    lines.push(`  ;; Threshold: ${q}`);
  }
  return src.replace(/(Covenant\s+\w+\s*\{)/, `$1\n${lines.join('\n')}`);
}
