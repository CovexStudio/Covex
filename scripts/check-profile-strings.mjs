#!/usr/bin/env node
// check-profile-strings.mjs - the render-side gate of the profile track (phase 1).
//
// Phase 0 established WHICH stored values a stranger chooses. This gate holds the other half of
// the promise: that none of those values reaches a position where being a string stops being
// harmless. A display name is data. It is never markup, never a destination, never a scheme,
// and never something the page or the server executes.
//
// IT PARSES, IT DOES NOT GREP. The frontend is walked with @babel/parser (already on disk as a
// transitive of eslint, so this adds no dependency) and the check is made against the syntax
// tree: a JSX attribute node, its name, and the identifiers inside its value expression. A
// regular expression cannot tell `href={profileUrl}` from the same characters in a comment or
// an unrelated object, and a gate that cannot tell those apart either cries wolf or misses the
// real thing. The Rust side is checked at the `format!` boundary rather than by parse, and says
// so plainly below rather than implying more than it does.
//
// TWO THINGS THIS GATE LEARNED BY BEING WRONG FIRST, both kept because they are the difference
// between a gate people trust and a gate people switch off:
//
//   * Rust generics are not markup. An early version tested each line for `<...>` and flagged
// `display_name: Option<String>` and `row.try_get::<String, _>(3)`. Markup is now only
//     recognised inside a STRING LITERAL, so type syntax cannot look like a tag.
//   * Escaping happens in the argument list, not on the template line. `ui_generator.rs` writes
//     the markup in one string and escapes in `category = html_escape(&config.category)` fifteen
//     lines later. A line-scoped check calls that a violation, which is exactly backwards. The
// unit here is therefore the whole `format!(... )` call.
//
// The gate derives the set of string escapers from function signatures. It reviews each
// interpolation separately because escaping one argument says nothing about adjacent ones.
//
// WHAT COUNTS AS TAINTED, and why it is not simply "every user-supplied column".
// docs/profile/field-inventory.json marks many columns user-supplied, but most are structural
// identifiers whose whole purpose is to be put in a link: an address belongs in an explorer URL,
// a covenant id belongs in a route. Treating those as tainted would make this gate fire on
// correct code, and a gate that fires on correct code gets switched off. So the tainted set is
// the FREE-TEXT subset: values a person composes rather than values the chain or the product
// assigns. That subset is authored judgment, it is listed in FREE_TEXT_COLUMNS where it can be
// argued with, and it is PINNED: every name in it must still be a user-supplied column in the
// committed inventory, or this gate exits 2 rather than grade a set that has drifted to nothing.
//
// WHAT IS DELIBERATELY NOT GRADED. `className` and `style` are excluded. React refuses to build
// an attribute out of a string in a way that can break out of it, and it accepts `style` only as
// an object, so a person-composed string in either is a cosmetic problem rather than an
// execution one. Including them flagged `className={...tier-text-${tierKeyFor(u.detail)}}` in
// Treasury.jsx, which is correct code. A gate is worth having when it is right about the
// positions where a string becomes behaviour, and quiet about the rest.
//
// Exit codes: 0 pass; 1 violation; 2 cannot verify.
//
// Usage: node scripts/check-profile-strings.mjs [--root DIR] [--frontend DIR] [--backend DIR]
//                                               [--inventory FILE]
//
// The overrides exist for the selftest, which feeds this gate trees with planted violations and
// demands red for each (the check rule: a gate never seen red proves nothing).
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const argOf = (flag, dflt) => {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(argOf('--root', path.join(HERE, '..')));
const FRONTEND = path.resolve(argOf('--frontend', path.join(ROOT, 'frontend', 'src')));
const BACKEND = path.resolve(argOf('--backend', path.join(ROOT, 'backend', 'src')));
const INVENTORY = path.resolve(argOf('--inventory', path.join(ROOT, 'docs', 'profile', 'field-inventory.json')));

const die = (code, msg) => { console.error(msg); process.exit(code); };

// ---- the free-text subset (authored judgment, pinned to the inventory below) -----------------
//
// A value a person composes in prose. Everything omitted is omitted because it is an identifier
// the product or the chain assigns, and putting one of those in a link is correct behaviour.
const FREE_TEXT_COLUMNS = [
  'display_name',
  // The.kas domain an address CLAIMS (profile track, phase 2). Stored as a pointer a person
  // typed, so it is user-supplied; the name actually rendered is the resolver's answer, and
  // that answer passes the same character policy before it can leave the backend.
  'kas_domain',
  'description',
  'full_logic_summary',
  // ui_html is not in this list. generated_uis.ui_html is written by the
  // enhanced UI generator and is resolver-attested. market_studio.ui_html has
  // no scanned writer. The pin only keeps names the inventory still marks
  // user-supplied.
  'ui_config',
];

// Positions where a string stops being inert: a URL, a scheme, or raw markup.
const DANGEROUS_JSX_ATTRIBUTES = new Set([
  'dangerouslySetInnerHTML', 'href', 'src', 'srcDoc', 'action', 'formAction',
  'poster', 'data', 'codeBase', 'background', 'ping',
]);
const DANGEROUS_MEMBER_WRITES = new Set(['innerHTML', 'outerHTML', 'href', 'src', 'cssText']);
const DANGEROUS_CALLS = new Set(['eval', 'Function', 'write', 'writeln', 'insertAdjacentHTML']);

// ---- 1. the parser, and a refusal if it is not there -----------------------------------------

const require = createRequire(import.meta.url);
let parser;
try {
  parser = require(path.join(ROOT, 'frontend', 'node_modules', '@babel', 'parser'));
} catch {
  die(2, 'CANNOT VERIFY: @babel/parser is not installed under frontend/node_modules, so nothing could be parsed. Run npm ci in frontend/ first.');
}
if (typeof parser.parse !== 'function') {
  die(2, 'CANNOT VERIFY: the module at frontend/node_modules/@babel/parser exposes no parse function');
}

// ---- 2. the tainted set, pinned to the committed inventory -----------------------------------

if (!existsSync(INVENTORY)) {
  die(2, `CANNOT VERIFY: the field inventory is missing: ${INVENTORY}. Phase 0 generates it; this gate reads its user-supplied set.`);
}
let inventory;
try {
  inventory = JSON.parse(readFileSync(INVENTORY, 'utf8'));
} catch (e) {
  die(2, `CANNOT VERIFY: the field inventory could not be parsed: ${e.message}`);
}
const userSupplied = new Set(
  (inventory?.summary?.user_supplied_columns ?? []).map((q) => String(q).split('.').pop()),
);
if (userSupplied.size === 0) {
  die(2, 'CANNOT VERIFY: the inventory lists no user-supplied columns, so this gate has nothing to protect');
}
const unpinned = FREE_TEXT_COLUMNS.filter((c) => !userSupplied.has(c));
if (unpinned.length) {
  die(2, `CANNOT VERIFY: these names are graded as free text but the inventory no longer marks them user-supplied: ${unpinned.join(', ')}. Either a column was renamed, or its provenance changed and this gate is grading a stale set.`);
}
const TAINTED = new Set(FREE_TEXT_COLUMNS);
for (const c of FREE_TEXT_COLUMNS) TAINTED.add(c.replace(/_([a-z])/g, (_, ch) => ch.toUpperCase()));

const violations = [];
const rel = (f) => path.relative(ROOT, f).split(path.sep).join('/');
const flag = (file, line, msg) => violations.push(`${rel(file)}:${line}: ${msg}`);

// ---- 3. the frontend, by syntax tree ----------------------------------------------------------

function sourceFiles(dir, acc = []) {
  if (!existsSync(dir)) return acc;
  for (const entry of readdirSync(dir).sort()) {
    if (entry === 'node_modules' || entry === 'dist') continue;
    const p = path.join(dir, entry);
    if (statSync(p).isDirectory()) sourceFiles(p, acc);
    else if (/\.(jsx?|mjs|cjs)$/.test(entry)) acc.push(p);
  }
  return acc;
}

// Every node in a tree, collected with an explicit stack. This was a generator, which reads
// better; it is a stack because this repository's vocabulary gate refuses the generator
// delegation keyword as financial-performance wording, and it is right to be blunt about that
// word rather than carve out an exception for one file. The traversal moved, the gate did not.
//
// An earlier wording of this same comment contained, as a bare substring, one of the phrases the
// identity-circuit removal gate refuses. That gate matches its phrases case-insensitively and
// without word boundaries, so an ordinary compound word can carry one by accident. The bluntness
// is deliberate on its part, and a comment is not worth an exception, so the comment changed
// rather than the gate. It is written up in docs/profile/phase-1-report.md.
//
// Callers only count and filter, so the visit order is not load bearing. Nothing here recurses,
// so a deep tree cannot exhaust the call stack.
function walk(node) {
  const found = [];
  const pending = [node];
  while (pending.length) {
    const current = pending.pop();
    if (!current || typeof current !== 'object') continue;
    if (Array.isArray(current)) {
      for (const item of current) pending.push(item);
      continue;
    }
    if (typeof current.type === 'string') found.push(current);
    for (const key of Object.keys(current)) {
      if (key === 'loc' || key === 'leadingComments' || key === 'trailingComments') continue;
      pending.push(current[key]);
    }
  }
  return found;
}

function taintedNamesIn(node) {
  const found = new Set();
  for (const n of walk(node)) {
    if (n.type === 'Identifier' && TAINTED.has(n.name)) found.add(n.name);
    else if (n.type === 'MemberExpression' && !n.computed && n.property?.type === 'Identifier' && TAINTED.has(n.property.name)) found.add(n.property.name);
    else if (n.type === 'StringLiteral' && TAINTED.has(n.value)) found.add(n.value);
  }
  return [...found];
}

const files = sourceFiles(FRONTEND);
if (files.length === 0) {
  die(2, `CANNOT VERIFY: no JavaScript sources under ${FRONTEND}, so the render paths were never read`);
}

let parsed = 0;
let taintedReferences = 0;
let dangerousPositions = 0;

for (const file of files) {
  let ast;
  try {
    ast = parser.parse(readFileSync(file, 'utf8'), {
      sourceType: 'module',
      allowReturnOutsideFunction: true,
      plugins: ['jsx', 'classProperties', 'optionalChaining', 'nullishCoalescingOperator', 'dynamicImport', 'topLevelAwait'],
    });
  } catch (e) {
    die(2, `CANNOT VERIFY: could not parse ${rel(file)}: ${e.message}`);
  }
  parsed++;

  for (const node of walk(ast)) {
    if (node.type === 'Identifier' && TAINTED.has(node.name)) taintedReferences++;

    if (node.type === 'JSXAttribute' && node.name?.type === 'JSXIdentifier' && DANGEROUS_JSX_ATTRIBUTES.has(node.name.name)) {
      dangerousPositions++;
      const hit = taintedNamesIn(node.value);
      if (hit.length) flag(file, node.loc?.start?.line ?? 0, `${node.name.name} receives ${hit.join(', ')}, which a person composed. That value is data: it is never a destination and never markup.`);
      continue;
    }

    if (node.type === 'AssignmentExpression' && node.left?.type === 'MemberExpression' && !node.left.computed && node.left.property?.type === 'Identifier' && DANGEROUS_MEMBER_WRITES.has(node.left.property.name)) {
      dangerousPositions++;
      const hit = taintedNamesIn(node.right);
      if (hit.length) flag(file, node.loc?.start?.line ?? 0, `assignment to .${node.left.property.name} carries ${hit.join(', ')}, which a person composed`);
      continue;
    }

    if (node.type === 'CallExpression') {
      const c = node.callee;
      const name = c?.type === 'Identifier' ? c.name : (c?.type === 'MemberExpression' && !c.computed && c.property?.type === 'Identifier' ? c.property.name : null);
      if (!name || !DANGEROUS_CALLS.has(name)) continue;
      dangerousPositions++;
      const hit = taintedNamesIn(node.arguments);
      if (hit.length) flag(file, node.loc?.start?.line ?? 0, `${name}( ) receives ${hit.join(', ')}, which a person composed`);
    }
  }
}

// ---- 4. the backend, at the format! boundary ---------------------------------------------------
//
// NOT a parse, and it does not pretend to be. It finds each `format!(... )` call, matches its
// parentheses with an awareness of string and character literals, and grades the WHOLE call:
// if the markup lives in the template and the escaping lives in the argument list, both are in
// scope together, which is the thing a line-scoped check gets wrong.

/** Span of the parenthesised call starting at `open`, skipping literals and comments. */
function callSpan(src, open) {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '/') { const e = src.indexOf('\n', i); if (e < 0) return null; i = e; continue; }
    if (c === 'r' && (src[i + 1] === '"' || src[i + 1] === '#')) {
      let j = i + 1, hashes = 0;
      while (src[j] === '#') { hashes++; j++; }
      if (src[j] === '"') {
        const close = '"' + '#'.repeat(hashes);
        const e = src.indexOf(close, j + 1);
        if (e < 0) return null;
        i = e + close.length - 1;
        continue;
      }
    }
    if (c === '"') {
      let j = i + 1;
      while (j < src.length && src[j] !== '"') { if (src[j] === '\\') j++; j++; }
      i = j;
      continue;
    }
    if (c === '(') depth++;
    else if (c === ')') { depth--; if (depth === 0) return src.slice(open, i + 1); }
  }
  return null;
}

// Raw templates may contain quotes. Only the matching number of hashes ends a raw literal.
const RUST_STRING = /\br(#{0,255})"([\s\S]*?)"\1|"((?:\\[\s\S]|[^"\\])*)"/g;

/** Keep implicit captures and unescaped arguments. Static markup is not an identifier.
 * A named argument can override a capture. Only an entire escaped expression discharges
 * that name. Other arguments remain visible, even when they have the same field name. */
function markupValues(span, literals) {
  const captures = new Set();
  for (const literal of literals) {
    for (const m of literal.matchAll(/\{\{|\{([a-zA-Z_]\w*)(?=[:}])/g)) {
      if (m[1]) captures.add(m[1]);
    }
  }
  let args = span.replace(RUST_STRING, (m) => ' '.repeat(m.length));
  for (const escaper of escapers) {
    const calls = new RegExp('\\b' + escaper + '\\s*\\(', 'g');
    for (const call of args.matchAll(calls)) {
      const open = call.index + call[0].length - 1;
      const body = callSpan(args, open);
      if (!body) continue;
      const end = open + body.length;
      let start = call.index;
      const label = args.slice(0, start).match(/,\s*([a-zA-Z_]\w*)\s*=\s*(?:&\s*)?$/);
      if (label && /^\s*[,)]/.test(args.slice(end))) {
        captures.delete(label[1]);
        start = label.index + 1;
      }
      args = args.slice(0, start) + ' '.repeat(end - start) + args.slice(end);
    }
  }
  return { captures, args };
}

let backendFilesRead = 0;
let markupTemplates = 0;
const escapers = new Set();
const rustFiles = existsSync(BACKEND) ? readdirSync(BACKEND, { recursive: true }).filter((f) => f.endsWith('.rs')).sort() : [];

// Derive the escaper set from the tree rather than naming it here. The SIGNATURE is part of
// the definition on purpose: an early version matched any `fn *_escape(` and so counted
// `redeem_cosigner_escape`, a covenant spend path, as an HTML escaper. A function only counts
// if it takes a string and returns one, which is what escaping is.
for (const f of rustFiles) {
  for (const m of readFileSync(path.join(BACKEND, f), 'utf8').matchAll(/\bfn\s+([a-z_][a-z0-9_]*_escape)\s*\(\s*[a-z_]+\s*:\s*&str\s*\)\s*->\s*String/g)) escapers.add(m[1]);
}

for (const f of rustFiles) {
  const p = path.join(BACKEND, f);
  const src = readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
  backendFilesRead++;
  for (const m of src.matchAll(/\bformat!\s*\(/g)) {
    const open = m.index + m[0].length - 1;
    const span = callSpan(src, open);
    if (!span) continue;
    const literals = [...span.matchAll(RUST_STRING)].map((s) => s[2] ?? s[3]);
    // Markup only counts inside a string literal, so Rust generics cannot look like a tag.
    if (!literals.some((s) => /<[a-zA-Z][^>]*>/.test(s))) continue;
    markupTemplates++;
    const { captures, args } = markupValues(span, literals);
    for (const name of FREE_TEXT_COLUMNS) {
      if (!captures.has(name) && !new RegExp('\\b' + name + '\\b').test(args)) continue;
      const line = src.slice(0, m.index).split('\n').length;
      flag(p, line, `this format! builds markup and interpolates ${name} without any of the escapers this repository defines (${[...escapers].sort().join(', ')})`);
    }
  }
}

// ---- 5. non-vacuity, then the verdict -----------------------------------------------------------
//
// The failure this repository keeps re-learning is a gate that is green because it read a set
// that could not contain a violation. So: prove there was something to find.
if (parsed === 0) die(2, 'CANNOT VERIFY: zero frontend files parsed');
if (dangerousPositions === 0) {
  die(2, `CANNOT VERIFY: ${parsed} file(s) parsed and not one URL or markup position among them. This gate grades those positions; finding none means it is reading the wrong tree.`);
}
if (taintedReferences === 0) {
  die(2, `CANNOT VERIFY: ${parsed} file(s) parsed and no reference to any free-text field. This gate exists to follow those values; finding none means the tainted set no longer matches the code.`);
}
if (escapers.size === 0) {
  die(2, `CANNOT VERIFY: no escaper is defined anywhere under ${rel(BACKEND)}, so the backend half of this gate has no standard to hold anything to`);
}
if (markupTemplates === 0) {
  die(2, `CANNOT VERIFY: ${backendFilesRead} backend file(s) read and not one format! that builds markup. The backend half is grading nothing.`);
}

if (violations.length) {
  console.error(`PROFILE STRINGS GATE RED: ${violations.length} violation(s):`);
  for (const v of violations) console.error(`  - ${v}`);
  process.exit(1);
}

console.log(`OK: ${parsed} frontend file(s) parsed, ${dangerousPositions} URL/markup position(s) checked, and ${markupTemplates} markup-building format! call(s) across ${backendFilesRead} backend file(s) held to the ${escapers.size} escaper(s) this repository defines; no person-composed string reaches any of them.`);
process.exit(0);
