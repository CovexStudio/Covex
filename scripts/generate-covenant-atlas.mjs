#!/usr/bin/env node
// generate-covenant-atlas.mjs - phase 0 of the covenant Atlas plan (the codes-to-UI track).
//
// Emits docs/covenant-lab/covenant-atlas.json: ONE generated registry of every code the
// covenant system speaks - the opcode table, the payload grammar, the compiler abi surface,
// the decompiler kind roster with params and spend branches, and per-kind capability status.
//
// ZERO HAND-WRITTEN ROWS. This script contains no literal opcode name, no covenant kind id,
// and no parameter type string. Every row is extracted from the repository sources it cites
// (backend/src/disassembler.rs, decompiler.rs, compiler.rs, covenant_types.rs,
// covenant_builder.rs, frontend/src/lib/multiparty/deployGating.js, the satisfier goldens),
// so the Atlas cannot drift from the code without the drift gate
// (scripts/check-covenant-atlas-drift.sh) turning red. The gate additionally scans THIS
// file for quoted canary literals taken from the committed Atlas, so a hand-written row
// cannot sneak back in.
//
// Refusal discipline (same as generate-covenant-lab-matrix.mjs):
//   exit 2  a scan source is missing or a scan came back empty - CANNOT VERIFY, never an
// Atlas built from less (the check rule);
//   exit 1  a cross-check between scans failed (a template with no construct arm, a roster
//           kind with no params or branches) - the Atlas is RED, not smaller.
//
// Determinism: no timestamps, no commit stamps, sources normalized to LF before scanning.
// Regenerating on an identical tree must be byte-identical; that is what the drift gate
// compares.
//
// Usage: node scripts/generate-covenant-atlas.mjs [--root <repo-root>] [--out <file>]
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const argOf = (flag, dflt) => {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const ROOT = path.resolve(argOf('--root', '.'));
const OUT = argOf('--out', path.join(ROOT, 'docs', 'covenant-lab', 'covenant-atlas.json'));

const die = (code, msg) => { console.error(msg); process.exit(code); };
const SOURCES = [];
const read = (rel) => {
  const p = path.join(ROOT, rel);
  if (!existsSync(p)) die(2, `CANNOT VERIFY: scan source missing: ${rel}`);
  if (!SOURCES.includes(rel)) SOURCES.push(rel);
  // LF-normalize so a CRLF checkout cannot change the extracted rows or the output bytes.
  return readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
};

// ---- tiny Rust-source helpers ---------------------------------------------------------------

/** Extract the brace-matched body of `fn <name>` from Rust source. Dies (2) if absent or
 *  unbalanced. Brace counting is naive about braces inside string literals, which is safe for
 *  the scanned files because Rust format strings escape literal braces as {{ }} (balanced). */
function fnBody(src, name, rel) {
  const m = new RegExp(`\\bfn ${name}\\s*[(<]`).exec(src);
  if (!m) die(2, `CANNOT VERIFY: fn ${name} not found in ${rel}`);
  let i = src.indexOf('{', m.index);
  if (i < 0) die(2, `CANNOT VERIFY: fn ${name} in ${rel} has no body`);
  let depth = 0;
  const start = i;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') {
      depth--;
      if (depth === 0) return src.slice(start + 1, i);
    }
  }
  die(2, `CANNOT VERIFY: fn ${name} in ${rel} has an unbalanced body`);
}

/** All `0xNN => "Name"` arms in a chunk of Rust. */
function byteNameArms(body) {
  const out = new Map();
  for (const m of body.matchAll(/0x([0-9a-fA-F]{2})\s*=>\s*"([A-Za-z0-9]+)"/g)) {
    out.set(parseInt(m[1], 16), m[2]);
  }
  return out;
}

/** The byte set expressed by a matches! alternation (single bytes and..= ranges). */
function byteSet(body) {
  const out = new Set();
  for (const m of body.matchAll(/0x([0-9a-fA-F]{2})(?:\s*\.\.=\s*0x([0-9a-fA-F]{2}))?/g)) {
    const a = parseInt(m[1], 16);
    const b = m[2] ? parseInt(m[2], 16) : a;
    for (let x = a; x <= b; x++) out.add(x);
  }
  return out;
}

/** Parse one Rust string literal starting at src[i] === '"'. Returns [content, endIndex]. */
function rustString(src, i) {
  let out = '';
  i++;
  while (i < src.length) {
    const c = src[i];
    if (c === '\\') { out += src[i + 1] === 'n' ? '\n' : src[i + 1]; i += 2; continue; }
    if (c === '"') return [out, i + 1];
    out += c;
    i++;
  }
  return [out, i];
}

/** Split a variant-keyed match body into per-variant arm texts. Works for match bodies where
 *  every enum variant appears exactly once as its own arm (params/branches/labels/kind ids). */
function variantArms(body, enumName) {
  const refs = [...body.matchAll(new RegExp(`${enumName}::([A-Za-z0-9]+)`, 'g'))];
  const arms = new Map();
  for (let i = 0; i < refs.length; i++) {
    const name = refs[i][1];
    const from = refs[i].index + refs[i][0].length;
    const to = i + 1 < refs.length ? refs[i + 1].index : body.length;
    // First occurrence wins; later refs to the same variant inside another arm are ignored.
    if (!arms.has(name)) arms.set(name, body.slice(from, to));
  }
  return arms;
}

/** CamelCase -> snake_case. */
const snake = (s) => s.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();

// ---- scan 1: the opcode table (backend/src/disassembler.rs + backend/Cargo.toml) ------------

const DIS_REL = 'backend/src/disassembler.rs';
const dis = read(DIS_REL);

const cargo = read('backend/Cargo.toml');
const engineCargo = read('backend/toccata-engine/Cargo.toml');
const cratesPin = /\bkaspa-txscript\s*=\s*"([^"]+)"/.exec(cargo);
const nodeTag = /kaspa-txscript\s*=\s*\{[^}]*tag\s*=\s*"v([^"]+)"/.exec(engineCargo);
if (!cratesPin || !nodeTag) die(2, 'CANNOT VERIFY: the script engine dependency pin was not found in backend/Cargo.toml or backend/toccata-engine/Cargo.toml');
// The git tag is the execution oracle (production kaspad). The crates.io pin remains
// for script construction until those call sites move.
const ENGINE = `kaspa-txscript ${nodeTag[1]}`;

const legacyNames = byteNameArms(fnBody(dis, 'legacy_name', DIS_REL));
if (legacyNames.size === 0) die(2, `CANNOT VERIFY: zero named opcode arms scanned from ${DIS_REL}`);
const overlayNames = byteNameArms(fnBody(dis, 'toccata_name', DIS_REL));
if (overlayNames.size === 0) die(2, `CANNOT VERIFY: zero overlay opcode arms scanned from ${DIS_REL}`);
const aliasNames = byteNameArms(fnBody(dis, 'opcode_alias', DIS_REL));
if (aliasNames.size === 0) die(2, `CANNOT VERIFY: zero opcode alias arms scanned from ${DIS_REL}`);

const disabledSet = byteSet(fnBody(dis, 'is_disabled_byte', DIS_REL));
const illegalSet = byteSet(fnBody(dis, 'is_always_illegal_byte', DIS_REL));
const condSet = byteSet(fnBody(dis, 'is_conditional_byte', DIS_REL));
const unknownSet = byteSet(fnBody(dis, 'is_unknown_byte', DIS_REL));
const liveSet = byteSet(fnBody(dis, 'is_kip10_live_byte', DIS_REL));
for (const [label, s] of [['disabled', disabledSet], ['always-illegal', illegalSet],
  ['flow-control', condSet], ['reserved-unknown', unknownSet], ['fork-live', liveSet]]) {
  if (s.size === 0) die(2, `CANNOT VERIFY: the ${label} byte classifier scanned empty from ${DIS_REL}`);
}

// Derived name ranges from opcode_name: `if (0xA..=0xB).contains(&byte)` blocks each with a
// format template, plus the trailing fallback template for unassigned bytes.
const opNameBody = fnBody(dis, 'opcode_name', DIS_REL);
const rangeBlocks = [...opNameBody.matchAll(
  /\(0x([0-9a-fA-F]{2})\s*\.\.=\s*0x([0-9a-fA-F]{2})\)\.contains\(&byte\)[^]*?format!\("([A-Za-z]+)\{(byte)?\}"(?:,\s*byte\s*-\s*0x([0-9a-fA-F]{2}))?\)/g,
)];
if (rangeBlocks.length < 2) die(2, `CANNOT VERIFY: the derived-name ranges in opcode_name scanned ${rangeBlocks.length} block(s), expected the data-push and small-int ranges`);
const fallbackTpl = [...opNameBody.matchAll(/format!\("([A-Za-z]+)\{byte\}"\)/g)].pop();
if (!fallbackTpl) die(2, 'CANNOT VERIFY: the unassigned-byte name template was not found in opcode_name');

function derivedName(byte) {
  for (const b of rangeBlocks) {
    const lo = parseInt(b[1], 16);
    const hi = parseInt(b[2], 16);
    if (byte >= lo && byte <= hi) {
      return b[5] !== undefined ? `${b[3]}${byte - parseInt(b[5], 16)}` : `${b[3]}${byte}`;
    }
  }
  return null;
}

// Push layout: the fixed data-push range is the first derived range; the length-prefixed push
// opcodes are the explicit small arms of push_layout.
const pushBody = fnBody(dis, 'push_layout', DIS_REL);
const prefixedPush = new Set();
for (const m of pushBody.matchAll(/^\s*0x([0-9a-fA-F]{2})\s*=>\s*\{/gm)) prefixedPush.add(parseInt(m[1], 16));
const fixedPushRange = /0x([0-9a-fA-F]{2})\s*\.\.=\s*0x([0-9a-fA-F]{2})\s*=>/.exec(pushBody);
if (!fixedPushRange || prefixedPush.size === 0) die(2, `CANNOT VERIFY: push_layout ranges scanned empty from ${DIS_REL}`);
const fixedPushLo = parseInt(fixedPushRange[1], 16);
const fixedPushHi = parseInt(fixedPushRange[2], 16);

// KIP ownership tags from kip_for_byte: the fork-live early return, explicit byte arms, and
// the overlay-wide default arm.
const kipBody = fnBody(dis, 'kip_for_byte', DIS_REL);
const liveKip = /is_kip10_live_byte\(byte\)[^]*?Some\("([^"]+)"\)/.exec(kipBody);
const kipArms = [...kipBody.matchAll(/0x([0-9a-fA-F]{2})(?:\s*\.\.=\s*0x([0-9a-fA-F]{2}))?\s*=>\s*Some\("([^"]+)"\)/g)];
const kipDefault = /_ if toccata_name\(byte\)\.is_some\(\)\s*=>\s*Some\("([^"]+)"\)/.exec(kipBody);
if (!liveKip || kipArms.length === 0 || !kipDefault) die(2, `CANNOT VERIFY: the KIP ownership arms scanned incompletely from ${DIS_REL}`);
function kipFor(byte) {
  if (liveSet.has(byte)) return liveKip[1];
  for (const m of kipArms) {
    const a = parseInt(m[1], 16);
    const b = m[2] ? parseInt(m[2], 16) : a;
    if (byte >= a && byte <= b) return m[3];
  }
  if (overlayNames.has(byte)) return kipDefault[1];
  return null;
}

const opcodeRows = [];
for (let byte = 0; byte <= 0xff; byte++) {
  const name = derivedName(byte) || legacyNames.get(byte) || `${fallbackTpl[1]}${byte}`;
  const disabled = disabledSet.has(byte);
  const illegal = illegalSet.has(byte);
  const conditional = condSet.has(byte);
  const reservedUnknown = unknownSet.has(byte);
  const fixedPush = byte >= fixedPushLo && byte <= fixedPushHi;
  const lenPush = prefixedPush.has(byte);
  const smallInt = rangeBlocks.some((b) => b[5] !== undefined
    && byte >= parseInt(b[1], 16) && byte <= parseInt(b[2], 16));
  const cls = illegal ? 'always-illegal'
    : disabled ? 'disabled'
    : conditional ? 'flow-control'
    : fixedPush ? 'data-push-fixed'
    : lenPush ? 'data-push-prefixed'
    : smallInt ? 'small-int-push'
    : reservedUnknown ? 'reserved-unknown'
    : 'named';
  const row = {
    byte,
    hex: byte.toString(16).padStart(2, '0'),
    name,
    class: cls,
    engine_executable: !(disabled || illegal || reservedUnknown),
  };
  if (aliasNames.has(byte)) row.also_known_as = [aliasNames.get(byte)];
  if (overlayNames.has(byte)) {
    row.covenant_era_overlay = {
      name: overlayNames.get(byte),
      kip: kipFor(byte),
      mainnet_live: overlayNames.has(byte),
    };
  } else if (liveSet.has(byte)) {
    die(1, `ATLAS RED: byte 0x${byte.toString(16)} is fork-live but carries no overlay name`);
  }
  opcodeRows.push(row);
}

// ---- scan 2: payload grammar (compiler.rs, covenant_types.rs, decompiler.rs) ----------------

const COMPILER_REL = 'backend/src/compiler.rs';
// The terminal test module contains entire SilverScript fixtures. Their
// constructors and entrypoints are not part of the production compiler ABI.
const compilerFile = read(COMPILER_REL);
const testsAt = compilerFile.search(/^#\[cfg\(test\)\]\s+mod tests\s*\{/m);
if (testsAt < 0 || /^(?:pub\b|fn |impl |use |mod |const |struct |enum |#\[)/m.test(
  compilerFile.slice(compilerFile.indexOf('{', testsAt) + 1),
)) die(2, 'CANNOT VERIFY: expected compiler tests in a terminal module');
const compiler = compilerFile.slice(0, testsAt);
// The synchronous and cancellable paths both delegate to compile_unit.
// Scan the actual payload builder, never a lookalike literal in a fixture.
const wrapper = fnBody(compiler, 'compile', COMPILER_REL).trim();
const preview = fnBody(compiler, 'compile_preview', COMPILER_REL);
if (!/^compile_unit\(\s*unit,\s*&limits::RequestLease::default\(\)\s*\)$/.test(wrapper)
    || !/return\s+compile_unit\(&parse_dsl\(source\)\?,\s*request\);/.test(preview)) {
  die(2, 'CANNOT VERIFY: compiler entry points no longer delegate to compile_unit');
}
function payloadPrefix(name) {
  const body = fnBody(compiler,name,COMPILER_REL);
  const match = /let\s+mut\s+payload\s*=\s*vec!\[0x([0-9a-fA-F]{2}),\s*0x([0-9a-fA-F]{2})\]/.exec(body);
  if (!match) die(2, 'CANNOT VERIFY: missing payload prefix in '+name);
  return match[1]+match[2];
}
const payloadPrefixHex = payloadPrefix('compile_unit');
if (payloadPrefixHex !== payloadPrefix('compile_verbatim')) {
  die(1, 'ATLAS RED: DSL and SilverScript payload prefixes disagree');
}

const TYPES_REL = 'backend/src/covenant_types.rs';
const covTypes = read(TYPES_REL);
const wrapperCheck = /starts_with\("([0-9a-fA-F]+)"\)[^]*?ends_with\("([0-9a-fA-F]+)"\)/.exec(covTypes);
const wrapperLen = /\((\d+)\s*\.\.=\s*(\d+)\)\.contains\(&raw_len\)/.exec(covTypes);
if (!wrapperCheck || !wrapperLen) die(2, `CANNOT VERIFY: the P2SH wrapper shape was not found in ${TYPES_REL}`);

const DECOMPILER_REL = 'backend/src/decompiler.rs';
const decompiler = read(DECOMPILER_REL);
const commitBody = fnBody(decompiler, 'commitment_matches', DECOMPILER_REL);
const commitLens = [...commitBody.matchAll(/len\(\)\s*==\s*(\d+)/g)].map((m) => parseInt(m[1], 10));
const commitBytes = [...commitBody.matchAll(/commitment\[(\d+)\]\s*==\s*0x([0-9a-fA-F]{2})/g)]
  .map((m) => ({ index: parseInt(m[1], 10), byte: m[2] }));
if (commitLens.length === 0 || commitBytes.length === 0) die(2, `CANNOT VERIFY: commitment_matches shape scanned empty from ${DECOMPILER_REL}`);

const opName = (hexByte) => {
  const row = opcodeRows[parseInt(hexByte, 16)];
  return row ? row.name : null;
};

// ---- scan 3: the compiler abi surface (compiler.rs) -----------------------------------------

const schemaSentence = /a successful compile writes\s*([^]*?)- and no `(\w+)`/.exec(compiler);
if (!schemaSentence) die(2, `CANNOT VERIFY: the verified output-schema sentence was not found in ${COMPILER_REL}`);
const schemaKeys = [...schemaSentence[1].matchAll(/`(\w+)`/g)].map((m) => m[1]);
if (schemaKeys.length === 0) die(2, 'CANNOT VERIFY: zero output-schema keys extracted');
const excludedKey = schemaSentence[2];

const bytecodeKeys = (() => {
  const m = /const BYTECODE_KEYS[^=]*=\s*&\[([^\]]*)\]/.exec(compiler);
  if (!m) die(2, `CANNOT VERIFY: BYTECODE_KEYS was not found in ${COMPILER_REL}`);
  return [...m[1].matchAll(/"(\w+)"/g)].map((x) => x[1]);
})();
if (bytecodeKeys.length === 0) die(2, 'CANNOT VERIFY: BYTECODE_KEYS scanned empty');

const entryKeyword = (() => {
  const m = /const ENTRY_KEYWORD[^=]*=\s*"(\w+)"/.exec(compiler);
  if (!m) die(2, `CANNOT VERIFY: ENTRY_KEYWORD was not found in ${COMPILER_REL}`);
  return m[1];
})();

const entrypoints = new Map();
// Rust format! also binds the entry keyword to a named argument in
// emit_generic. Resolve that binding from the actual emitter.
const genericBody = fnBody(compiler, 'emit_generic', COMPILER_REL);
const alias = /\b(\w+)\s*=\s*ENTRY_KEYWORD\s*,/.exec(genericBody);
const emitters = alias
  ? compiler.replace(genericBody, genericBody.replaceAll(`{${alias[1]}}`, entryKeyword))
  : compiler;
for (const m of emitters.matchAll(
  new RegExp(`(?:\\{ENTRY_KEYWORD\\}|\\b${entryKeyword})\\s+(\\w+)\\(([^)]*)\\)`, 'g'),
)) {
  const sig = `${m[1]}(${m[2].trim()})`;
  if (!entrypoints.has(sig)) {
    entrypoints.set(sig, {
      name: m[1],
      args: m[2].split(',').map((a) => a.trim()).filter(Boolean).map((a) => {
        const [t, n] = a.split(/\s+/);
        return { type: t, name: n };
      }),
    });
  }
}
if (entrypoints.size === 0) die(2, `CANNOT VERIFY: zero entrypoint signatures scanned from ${COMPILER_REL}`);

const constructorShapes = new Set();
for (const m of compiler.matchAll(/contract\s+(?:\{\}|\{name\}|[A-Za-z]\w*)\(([^)]*)\)/g)) {
  const inner = m[1].trim();
  if (inner) constructorShapes.add(inner);
}
if (constructorShapes.size === 0) die(2, `CANNOT VERIFY: zero contract constructor shapes scanned from ${COMPILER_REL}`);

const ctorKinds = [...fnBody(compiler, 'build_constructor_args', COMPILER_REL)
  .matchAll(/"kind":\s*"(\w+)"/g)].map((m) => m[1]);
if (ctorKinds.length === 0) die(2, 'CANNOT VERIFY: zero constructor-arg kinds scanned from build_constructor_args');

const abiArgTypes = [...new Set([
  ...[...entrypoints.values()].flatMap((e) => e.args.map((a) => a.type)),
  ...[...constructorShapes].flatMap((s) => s.split(',').map((a) => a.trim().split(/\s+/)[0])),
])].sort();

// The decompiler's decoded-parameter value types: documented on DecodedParam, observed across
// the params_for arms.
const decodedDoc = /Value type:\s*((?:`\w+`(?:\s*\|\s*)?)+)/.exec(decompiler);
const documentedParamTypes = decodedDoc ? [...decodedDoc[1].matchAll(/`(\w+)`/g)].map((m) => m[1]) : [];
if (documentedParamTypes.length === 0) die(2, `CANNOT VERIFY: the DecodedParam value-type doc line was not found in ${DECOMPILER_REL}`);

// ---- scan 4: the kind roster (decompiler.rs + covenant_builder.rs) --------------------------

const specsBody = fnBody(decompiler, 'fixed_specs', DECOMPILER_REL);
const fixedPairs = [...specsBody.matchAll(/\(\s*"([a-z0-9_]+)",\s*(redeem_[a-z0-9_]+)\(/g)]
  .map((m) => ({ key: m[1], builder: m[2] }));
if (fixedPairs.length === 0) die(2, `CANNOT VERIFY: zero fixed templates scanned from fixed_specs in ${DECOMPILER_REL}`);

const constructBody = fnBody(decompiler, 'construct_fixed', DECOMPILER_REL);
const keyToVariant = new Map(
  [...constructBody.matchAll(/"([a-z0-9_]+)"\s*=>\s*RedeemKind::([A-Za-z0-9]+)/g)]
    .map((m) => [m[1], m[2]]),
);
for (const p of fixedPairs) {
  if (!keyToVariant.has(p.key)) die(1, `ATLAS RED: fixed template '${p.key}' has no construct_fixed arm`);
}

const detectors = [];
for (const m of decompiler.matchAll(/\bfn (try_[a-z0-9_]+)\s*\(/g)) {
  const body = fnBody(decompiler, m[1], DECOMPILER_REL);
  const built = /RedeemKind::([A-Za-z0-9]+)\s*\{/.exec(body);
  if (built) detectors.push({ token: m[1].replace(/^try_/, ''), fn: m[1], variant: built[1] });
}
if (detectors.length === 0) die(2, `CANNOT VERIFY: zero variable-arity detectors scanned from ${DECOMPILER_REL}`);

const paramsBody = fnBody(decompiler, 'params_for', DECOMPILER_REL);
const helperMap = new Map();
for (const m of paramsBody.matchAll(/let (\w+) = \|role[^]*?r#type:\s*"(\w+)"/g)) {
  helperMap.set(m[1], m[2]);
}
if (helperMap.size < 2) die(2, `CANNOT VERIFY: the params_for type helpers scanned ${helperMap.size} entries; the closure scan has stopped matching`);

function paramsOfArm(arm, variant) {
  const found = [];
  for (const m of arm.matchAll(/\b(\w+)\(\s*"([a-z0-9_]+)"/g)) {
    if (helperMap.has(m[1])) found.push({ i: m.index, p: { role: m[2], type: helperMap.get(m[1]) } });
  }
  for (const m of arm.matchAll(/\b(\w+)\(\s*&format!\(\s*"([^"]+)"/g)) {
    if (helperMap.has(m[1])) {
      found.push({ i: m.index, p: { role_format: m[2], type: helperMap.get(m[1]), variable_arity: true } });
    }
  }
  for (const m of arm.matchAll(/role:\s*(?:"([a-z0-9_]+)"\.into\(\)|format!\("([^"{}]*\{[^"]*)"[^)]*\))[^}]*?r#type:\s*"(\w+)"\.into\(\)/g)) {
    found.push({ i: m.index, p: m[1] ? { role: m[1], type: m[3] } : { role_format: m[2], type: m[3], variable_arity: true } });
  }
  if (found.length === 0) die(1, `ATLAS RED: no decoded params extracted for variant ${variant}`);
  return found.sort((a, b) => a.i - b.i).map((f) => f.p);
}
const paramArms = variantArms(paramsBody, 'RedeemKind');

const branchesBody = fnBody(decompiler, 'branches_for', DECOMPILER_REL);
const branchArms = variantArms(branchesBody, 'RedeemKind');

/** Parse every branch(name, condition, satisfier) call in an arm, top-level-comma aware. */
function branchesOfArm(arm, variant) {
  const out = [];
  let idx = 0;
  for (;;) {
    const at = arm.indexOf('branch(', idx);
    if (at < 0) break;
    let i = at + 'branch('.length;
    let depth = 1;
    const argStarts = [i];
    while (i < arm.length && depth > 0) {
      const c = arm[i];
      if (c === '"') { const [, end] = rustString(arm, i); i = end; continue; }
      // Line comments inside a call carry prose quotes, commas, and parens that are not
      // arguments; skip to end of line so a comment can never split or swallow an argument.
      if (c === '/' && arm[i + 1] === '/') {
        const nl = arm.indexOf('\n', i);
        i = nl < 0 ? arm.length : nl + 1;
        continue;
      }
      if (c === '(') depth++;
      else if (c === ')') { depth--; if (depth === 0) break; }
      else if (c === ',' && depth === 1) argStarts.push(i + 1);
      i++;
    }
    const rawArgs = [];
    for (let a = 0; a < argStarts.length; a++) {
      const from = argStarts[a];
      const to = a + 1 < argStarts.length ? argStarts[a + 1] - 1 : i;
      rawArgs.push(arm.slice(from, to).trim());
    }
    // Rust call sites carry trailing commas; an empty final argument is that comma, not data.
    if (rawArgs.length > 0 && rawArgs[rawArgs.length - 1] === '') rawArgs.pop();
    if (rawArgs.length !== 3) die(1, `ATLAS RED: a branch() call in variant ${variant} did not parse into 3 arguments`);
    const norm = (raw) => {
      if (raw.startsWith('"')) return rustString(raw, 0)[0];
      const f = raw.indexOf('format!(');
      if (f >= 0) {
        const q = raw.indexOf('"', f);
        if (q >= 0) return rustString(raw, q)[0];
      }
      die(1, `ATLAS RED: a branch() argument in variant ${variant} is neither a literal nor a format template: ${raw.slice(0, 60)}`);
      return '';
    };
    out.push({ name: norm(rawArgs[0]), condition: norm(rawArgs[1]), satisfier: norm(rawArgs[2]) });
    idx = i + 1;
  }
  if (out.length === 0) die(1, `ATLAS RED: no spend branches extracted for variant ${variant}`);
  return out;
}

// reality_for maps variant patterns (possibly OR-joined) to literals, with a wildcard default.
const realityBody = fnBody(decompiler, 'reality_for', DECOMPILER_REL);
const realityByVariant = new Map();
let realityDefault = null;
{
  const lits = [];
  for (let i = 0; i < realityBody.length; i++) {
    if (realityBody[i] === '"') {
      const [content, end] = rustString(realityBody, i);
      lits.push({ content, start: i });
      i = end - 1;
    }
  }
  if (lits.length === 0) die(2, 'CANNOT VERIFY: reality_for holds no reality strings');
  let cursor = 0;
  const wildcardAt = realityBody.search(/_\s*=>/);
  for (const lit of lits) {
    const segment = realityBody.slice(cursor, lit.start);
    if (wildcardAt >= 0 && wildcardAt >= cursor && wildcardAt < lit.start) {
      realityDefault = lit.content;
    } else {
      for (const v of segment.matchAll(/RedeemKind::([A-Za-z0-9]+)/g)) {
        realityByVariant.set(v[1], lit.content);
      }
    }
    cursor = lit.start + lit.content.length;
  }
  if (realityDefault === null) die(2, 'CANNOT VERIFY: reality_for has no wildcard default arm');
}

const labelArms = variantArms(fnBody(decompiler, 'label_for', DECOMPILER_REL), 'RedeemKind');
const firstLit = (arm, what, variant) => {
  const q = arm.indexOf('"');
  if (q < 0) die(1, `ATLAS RED: no ${what} literal for variant ${variant}`);
  return rustString(arm, q)[0];
};

const BUILDER_REL = 'backend/src/covenant_builder.rs';
const builder = read(BUILDER_REL);
const kindStrArms = variantArms(fnBody(builder, 'kind_str', BUILDER_REL), 'RedeemKind');
if (kindStrArms.size === 0) die(2, `CANNOT VERIFY: kind_str arms scanned empty from ${BUILDER_REL}`);

// ---- scan 5: engine proof citations (covenant_builder.rs test corpus) -----------------------

// Every fn in the builder file, with its brace-matched body and whether a test attribute
// directly precedes it.
const fns = [];
for (const m of builder.matchAll(/\bfn ([a-z0-9_]+)\s*[(<]/g)) {
  // Walk back line by line over doc comments and attributes; a test attribute in that run
  // (and only there) marks this fn as a test. A window-based lookback was wrong here: a
  // short helper fn directly above a test put a `fn` inside the window and hid the attribute.
  const beforeLines = builder.slice(0, m.index).split('\n');
  let isTest = false;
  for (let li = beforeLines.length - 1; li >= 0; li--) {
    const line = beforeLines[li].trim();
    if (line === '' || (li === beforeLines.length - 1 && !line.startsWith('fn'))) {
      // The fn keyword's own line prefix (indentation, `pub`, `async`) rides here too.
      if (/#\[(?:tokio::)?test\]/.test(line)) { isTest = true; break; }
      continue;
    }
    if (line.startsWith('#[') || line.startsWith('//')) {
      if (/#\[(?:tokio::)?test\]/.test(line)) { isTest = true; break; }
      continue;
    }
    break;
  }
  let bodyStart = builder.indexOf('{', m.index);
  if (bodyStart < 0) continue;
  let depth = 0; let end = bodyStart;
  for (let i = bodyStart; i < builder.length; i++) {
    if (builder[i] === '{') depth++;
    else if (builder[i] === '}') { depth--; if (depth === 0) { end = i; break; } }
  }
  const body = builder.slice(bodyStart + 1, end);
  const existing = fns.find((f) => f.name === m[1]);
  if (existing) {
    // Same fn name in two test modules: keep both bodies for the call-graph scan, and let a
    // test attribute on either occurrence count.
    existing.body += `\n${body}`;
    existing.isTest = existing.isTest || isTest;
  } else {
    fns.push({ name: m[1], body, isTest });
  }
}
if (fns.length === 0) die(2, `CANNOT VERIFY: zero fns scanned from ${BUILDER_REL}`);

// Fixpoint: fns that reach the real script engine (directly or through helpers).
const engineFns = new Set(fns.filter((f) => f.body.includes('TxScriptEngine')).map((f) => f.name));
if (engineFns.size === 0) die(2, `CANNOT VERIFY: no fn in ${BUILDER_REL} references the script engine`);
let grew = true;
while (grew) {
  grew = false;
  for (const f of fns) {
    if (engineFns.has(f.name)) continue;
    for (const r of engineFns) {
      if (new RegExp(`\\b${r}\\s*\\(`).test(f.body)) { engineFns.add(f.name); grew = true; break; }
    }
  }
}
const engineTests = fns.filter((f) => f.isTest && engineFns.has(f.name)).map((f) => f.name);
if (engineTests.length === 0) die(2, `CANNOT VERIFY: zero engine-reaching tests found in ${BUILDER_REL}`);

// ---- scan 6: satisfier goldens + the deploy pin ---------------------------------------------

const GOLDEN_REL = 'tests/fixtures/satisfier_golden.json';
const golden = JSON.parse(read(GOLDEN_REL));
const goldenVectors = golden.vectors || [];
if (goldenVectors.length === 0) die(2, `CANNOT VERIFY: ${GOLDEN_REL} holds no vectors`);
const goldenKinds = new Map();
for (const v of goldenVectors) {
  if (!goldenKinds.has(v.kind)) goldenKinds.set(v.kind, []);
  goldenKinds.get(v.kind).push(v.branch);
}

const GATING_REL = 'frontend/src/lib/multiparty/deployGating.js';
const gating = read(GATING_REL);
const AVAILABILITY_REL = 'frontend/src/lib/productDeployAvailability.js';
const availability = read(AVAILABILITY_REL);
const availableMatch = /PRODUCT_DEPLOY_KINDS\s*=\s*Object\.freeze\(\[([\s\S]*?)\]\)/.exec(availability);
if (!availableMatch) die(2, 'CANNOT VERIFY: product availability pin missing');
const availableKinds = [...availableMatch[1].matchAll(/'([^']+)'/g)].map(m => m[1]);
// deployGating.js re-exports the product list as the capability pin, so a second
// literal array is not there to scan. A file that still writes the array is read
// the old way.
const reexportPin = /MAINNET_CAPABLE_KINDS\s*=\s*PRODUCT_DEPLOY_KINDS\b/.test(gating);
let pin;
if (reexportPin) {
  pin = availableKinds;
} else {
  const pinMatch = /MAINNET_CAPABLE_KINDS\s*=\s*\[([^\]]*)\]/.exec(gating);
  if (!pinMatch) die(2, `CANNOT VERIFY: the deploy pin was not found in ${GATING_REL}`);
  pin = [...pinMatch[1].matchAll(/'([a-z0-9_]+)'/g)].map((m) => m[1]);
}
if (pin.length === 0) die(2, 'CANNOT VERIFY: the deploy pin scanned empty');

// ---- scan 7: phase 1+ surfaces (absent today, honest columns say so) ------------------------

const DESCRIPTOR_REL = 'shared/covenant-actions/registry.json';
const descriptorRegistry = existsSync(path.join(ROOT, DESCRIPTOR_REL))
  ? JSON.parse(readFileSync(path.join(ROOT, DESCRIPTOR_REL), 'utf8').replace(/\r\n/g, '\n'))
  : null;
const PANEL_REL = 'frontend/src/components/CovenantActionPanel.jsx';
const panelSrc = existsSync(path.join(ROOT, PANEL_REL))
  ? readFileSync(path.join(ROOT, PANEL_REL), 'utf8').replace(/\r\n/g, '\n')
  : null;

// ---- assemble the roster --------------------------------------------------------------------

/** Does any name in `names` match this kind's tokens (template key or snake variant)? */
// An API kind can compile to an already recognized shape. Derive these aliases from
// the actual shared redeem function, considering only variants absent from the roster.
const redeemArms = variantArms(fnBody(builder, 'redeem_script', BUILDER_REL), 'RedeemKind');
const redeemFunction = (variant) => /\b(redeem_[a-z0-9_]+)\s*\(/.exec(redeemArms.get(variant) || '')?.[1];
function tokenAliases(id, variant) {
  const shape = redeemFunction(variant);
  const aliases = [...kindStrArms.keys()].filter(other =>
    shape && redeemFunction(other) === shape && !rosterDefs.some(d => d.variant === other),
  ).map(snake);
  return [...new Set([id, snake(variant), ...aliases])];
}
function segsOf(s) { return s.split('_'); }
function testCites(kindAliases) {
  const cites = [];
  for (const t of engineTests) {
    const name = t.replace(/^noncustodial_/, '');
    const segs = segsOf(name);
    // Longest alias of ANY roster kind that prefix-matches claims the test; this kind cites it
    // only when that longest match is one of its own aliases.
    let best = null;
    for (const other of allAliases) {
      const os = segsOf(other);
      if (os.length <= segs.length && os.every((s, i) => s === segs[i])) {
        if (!best || segsOf(best).length < os.length) best = other;
      }
    }
    if (best && kindAliases.includes(best)) cites.push(t);
  }
  return cites;
}

const rosterDefs = [
  ...fixedPairs.map((p) => ({ id: p.key, variant: keyToVariant.get(p.key), variable_arity: false, matched_by: `fixed template (${p.builder})` })),
  ...detectors.map((d) => ({ id: d.token, variant: d.variant, variable_arity: true, matched_by: `structural detector (fn ${d.fn})` })),
];
const allAliases = rosterDefs.flatMap((d) => tokenAliases(d.id, d.variant));

const roster = rosterDefs.map((d) => {
  const arm = paramArms.get(d.variant);
  if (!arm) die(1, `ATLAS RED: roster kind '${d.id}' (variant ${d.variant}) has no params_for arm`);
  const bArm = branchArms.get(d.variant);
  if (!bArm) die(1, `ATLAS RED: roster kind '${d.id}' (variant ${d.variant}) has no branches_for arm`);
  const lArm = labelArms.get(d.variant);
  if (!lArm) die(1, `ATLAS RED: roster kind '${d.id}' (variant ${d.variant}) has no label_for arm`);
  const kArm = kindStrArms.get(d.variant);
  if (!kArm) die(1, `ATLAS RED: roster kind '${d.id}' (variant ${d.variant}) has no kind_str arm`);
  const aliases = tokenAliases(d.id, d.variant);
  const cites = testCites(aliases);
  const goldenHit = aliases.find((a) => goldenKinds.has(a));
  const descriptorHit = descriptorRegistry
    ? aliases.some((a) => Object.prototype.hasOwnProperty.call(descriptorRegistry, a))
    : false;
  const panelHit = panelSrc ? aliases.some((a) => panelSrc.includes(`'${a}'`)) : false;
  return {
    id: d.id,
    variant: d.variant,
    aliases,
    label: firstLit(lArm, 'label', d.variant),
    kind_id_format: firstLit(kArm, 'kind id', d.variant),
    reality: realityByVariant.get(d.variant) || realityDefault,
    variable_arity: d.variable_arity,
    matched_by: d.matched_by,
    params: paramsOfArm(arm, d.variant),
    branches: branchesOfArm(bArm, d.variant),
    status: {
      decompile_recognized: true,
      satisfier_goldens_exist: Boolean(goldenHit),
      engine_executable: cites.length > 0,
      mainnet_capable: aliases.some((a) => pin.includes(a)),
      product_deploy_available: aliases.some((a) => availableKinds.includes(a)),
      action_descriptor_exists: descriptorHit,
      panel_wired: panelHit,
    },
    evidence: {
      engine_tests: cites,
      satisfier_golden_branches: goldenHit ? goldenKinds.get(goldenHit) : [],
    },
  };
});
if (roster.length !== fixedPairs.length + detectors.length) {
  die(1, `ATLAS RED: roster row count ${roster.length} does not equal templates ${fixedPairs.length} + detectors ${detectors.length}`);
}

// Full builder-variant inventory (from kind_str, which is exhaustive over the enum): every
// variant, its id format and label, and whether the decompiler can reach it. Variants outside
// the roster get no params/branches here on purpose: nothing renders from them until a later
// phase proves them.
const rosterVariants = new Set(rosterDefs.map((d) => d.variant));
const observedParamTypes = [...new Set(
  [...paramsBody.matchAll(/r#type:\s*"(\w+)"/g)].map((m) => m[1]),
)].sort();
const builderVariants = [...kindStrArms.keys()].map((variant) => ({
  variant,
  kind_id_format: firstLit(kindStrArms.get(variant), 'kind id', variant),
  label: labelArms.has(variant) ? firstLit(labelArms.get(variant), 'label', variant) : null,
  reality: realityByVariant.get(variant) || realityDefault,
  decompile_recognized: rosterVariants.has(variant),
  roster_id: rosterVariants.has(variant) ? rosterDefs.find((d) => d.variant === variant).id : null,
}));

// ---- emit -----------------------------------------------------------------------------------

const statusCounts = {};
for (const r of roster) {
  for (const [k, v] of Object.entries(r.status)) {
    statusCounts[k] = statusCounts[k] || { yes: 0, no: 0 };
    statusCounts[k][v ? 'yes' : 'no']++;
  }
}

const atlas = {
  _atlas: {
    title: 'Covex covenant Atlas (generated)',
    generated_by: 'scripts/generate-covenant-atlas.mjs',
    drift_gate: 'scripts/check-covenant-atlas-drift.sh',
    rule: 'Do not edit by hand. Every row is extracted from the sources listed below; the drift gate regenerates and byte-compares on every CI run, so a hand edit or a stale Atlas fails the gate. No timestamps and no commit stamps, so regeneration on an identical tree is byte-identical.',
    sources: SOURCES,
  },
  engine: {
    dependency: ENGINE,
    source: 'backend/toccata-engine/Cargo.toml',
    note: 'Execution oracle is rusty-kaspa kaspa-txscript at the git tag recorded above, with covenants enabled, matching production kaspad 2.0.1 after Toccata DAA 474165565. The crates.io kaspa-txscript 0.15.0 dependency remains for script construction and the RPC stack. The catalog is every opcode Kaspa names, one row per byte. engine_executable is a status column, not the catalog. The same 256 names are in rusty-kaspa v2.1.0, the latest release checked on 2026-11-16. Bytes the disassembler classifies as reserved-unknown, disabled, or always-illegal stay in the catalog and are not executable. Template spend call sites that still invoke the 0.15.0 engine are listed in GAP.md and are not this pin.',
  },
  opcodes: {
    count: opcodeRows.length,
    sources: [DIS_REL],
    catalog_rule: 'The catalog is every opcode Kaspa names: one row per byte. engine_executable is a status column, not the catalog. An alias recorded by the disassembler is another name for the same byte, not an extra opcode. A disabled byte, an always-illegal byte, or a reserved-unknown byte stays in the catalog. Kaspa rejects those bytes at execution.',
    engine_executable_rule: 'engine_executable = not (disabled or always-illegal or reserved-unknown), all three sets extracted from the byte classifiers in the disassembler. The rule mirrors those classifiers only; a byte outside them can still fail at execution under other engine rules. The flag does not decide which opcodes belong in the catalog.',
    covenant_era_overlay_rule: 'The overlay names are the covenant-era bytes in the disassembler name table, checked against rusty-kaspa v2.0.1 and again against v2.1.0, the latest release as of 2026-11-16. The names match. mainnet_live is true for every named overlay byte: production kaspad 2.0.1 is past Toccata activation DAA 474165565 and those bytes execute when covenants are enabled. Disabled bytes and invalid bytes stay in the catalog and stay fail-closed. They are whatever the disassembler classifiers list.',
    table: opcodeRows,
  },
  payload_grammar: {
    deploy_payload: {
      prefix_hex: payloadPrefixHex,
      rule: `tx payload = the 2-byte ${payloadPrefixHex} prefix followed by raw compiled bytecode; script_hex is the bare bytecode with no prefix`,
      source: COMPILER_REL,
    },
    p2sh_wrapper: {
      starts_with_hex: wrapperCheck[1],
      ends_with_hex: wrapperCheck[2],
      wrapped_len_range: [parseInt(wrapperLen[1], 10), parseInt(wrapperLen[2], 10)],
      opcode_shape: [opName(wrapperCheck[1].slice(0, 2)), 'data-push(32)', opName(wrapperCheck[2])].filter(Boolean),
      rule: 'The only structure provable from a raw on-chain script is this exact wrapper; the redeem logic behind the hash is opaque until spend. Categories are never derived from wrapper bytes.',
      sources: [TYPES_REL, DECOMPILER_REL],
    },
    commitment_check: {
      accepted_lengths: [...new Set(commitLens)],
      pinned_bytes: commitBytes,
      source: DECOMPILER_REL,
    },
  },
  compiler_abi: {
    source: COMPILER_REL,
    output_schema_keys: schemaKeys,
    output_schema_excluded_key: excludedKey,
    bytecode_keys_accepted: bytecodeKeys,
    entry_keyword: entryKeyword,
    entrypoints: [...entrypoints.values()].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
    constructor_shapes: [...constructorShapes].sort(),
    constructor_arg_kinds: [...new Set(ctorKinds)].sort(),
    abi_arg_types_observed: abiArgTypes,
    decoded_param_types_documented: documentedParamTypes,
    decoded_param_types_observed: observedParamTypes,
  },
  kind_roster: {
    count: roster.length,
    sources: [DECOMPILER_REL, BUILDER_REL, GOLDEN_REL, GATING_REL],
    status_column_rules: {
      decompile_recognized: 'the kind has a fixed template in fixed_specs or a structural detector, so decompile() can reach it and verify by re-emit',
      satisfier_goldens_exist: `at least one cross-language satisfier vector in ${GOLDEN_REL} names this kind`,
      engine_executable: `at least one test in ${BUILDER_REL} runs this kind through the real script engine (call-graph fixpoint from the engine constructor); the citing tests are listed in evidence`,
      mainnet_capable: `the script shape has an API name on the protocol capability pin in ${GATING_REL}; current product availability is a separate requirement`,
      product_deploy_available: `the kind has a currently offered funding and recovery flow in ${AVAILABILITY_REL}; runtime checks still apply`,
      action_descriptor_exists: `an action descriptor for this kind exists at ${DESCRIPTOR_REL} (phase 1 deliverable; absent today means no)`,
      panel_wired: `the derived action panel at ${PANEL_REL} names this kind (phase 3 deliverable; absent today means no)`,
    },
    status_counts: statusCounts,
    kinds: roster,
  },
  builder_variants: {
    count: builderVariants.length,
    source: BUILDER_REL,
    note: 'Every builder variant by its kind-id format. Variants with decompile_recognized false have no verified decode path, so no interactive surface may derive from them; they appear here so the map is complete, not to imply capability.',
    variants: builderVariants,
  },
  satisfier_goldens: {
    file: GOLDEN_REL,
    vector_count: goldenVectors.length,
    kinds: Object.fromEntries([...goldenKinds.entries()]),
  },
  product_availability: { source: AVAILABILITY_REL, kinds: availableKinds },
  mainnet_pin: {
    source: GATING_REL,
    kinds: pin,
    rule: 'Declared protocol capability is not a promise of a current deploy flow. API aliases can share one decoded script shape. Product availability and runtime checks can refuse a capability listed here.',
  },
};

mkdirSync(path.dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(atlas, null, 2) + '\n', 'utf8');
console.log(`OK: atlas generated: ${path.relative(ROOT, OUT)} (${opcodeRows.length} opcode rows, ${roster.length} roster kinds, ${builderVariants.length} builder variants, ${goldenVectors.length} golden vectors)`);
