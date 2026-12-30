#!/usr/bin/env node
// check-visitor-copy.mjs: the copy rules in
// /srv/covex/studio/tasks/RULES.md, as a gate. It reads every source file the site bundles
// (an import graph from src/main.jsx, tests left out) and checks the words a visitor can be
// shown: JSX text, and every string or template literal with three or more words. Class names,
// imports and code fragments are not copy and are skipped.
//
// It fails on: an em or en dash; the words bet, wager, odds, jackpot, gamble, casino, lottery,
// pot, gate, stake, template, parimutuel, prediction market, winner takes; "Covex built" or "Covex
// runs", or an outside service name. Legal and code quotations are reviewed individually.
// is listed in scripts/visitor-copy-allow.json with its reason, and that list may only shrink.
//
// Usage: node scripts/check-visitor-copy.mjs [--report] (exit 1 on any problem)
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, dirname, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { includesExcludedText } from './source-boundary.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const src = join(root, 'src');
const require = createRequire(join(root, 'package.json'));
const { parse } = require('@babel/parser');

export const DASH = /[\u2013\u2014]/;
export const BANNED = /\b(bets?|betting|wager(?:s|ing)?|odds|jackpots?|gambl(?:e|es|ing|er|ers)|casinos?|lotter(?:y|ies)|pots?|gates?|stakes?|staking|staked|templates?|parimutuel|prediction markets?|winner takes)\b/i;
export const COVEX_RUNS = /\bCovex (?:built|builds|runs|ran)\b/;
// Owner 2026-12-14: what Studio builds is never a website or site. Paths and tokens (/site-sdk/, {{site}},.site-header) are not words.
export const SITE_WORD = /(?<![-./{_\w])(?:web ?sites?|sites?)(?![-_}/\w]|\.\w)/i;
export const OUTSIDE_FACTS = /\boutside facts\b/i;
const SITE_SKIP = [];
// RULES.md: no outside service names in Covex copy.
// Never embed a private exclusion list here. External review also checks
// identifiers, filenames, generated output, tooling and removed lines.
export const OUTSIDE = /(?<![\w./])cloudflare(?![-_\w/])/i;
// Build (/sandbox) belongs to release work; its copy is reported, not gated, until it
// is reviewed there. Generated data carries its own source of truth.
const SKIP = [/^pages\/Sandbox\.jsx$/, /^components\/Build[A-Z]\w*\.jsx$/, /^components\/ArgentPanel\.jsx$/, /^generated\//];

export function problemsIn(text, rel = '', exclusions = []) {
  const p = [];
  // The public inspector identifies the website separately from covenant code.
  const sourceLabel = rel === 'components/details/PublishedSource.jsx' &&
    ['Website / UI source', 'Check all website files'].includes(text);
  if (!sourceLabel && SITE_WORD.test(text) && !SITE_SKIP.some((re) => re.test(rel))) p.push('says site or website');
  if (OUTSIDE_FACTS.test(text)) p.push('says outside facts');
  if (DASH.test(text)) p.push('dash');
  const b = text.match(BANNED);
  if (b) p.push(`word "${b[1]}"`);
  if (COVEX_RUNS.test(text)) p.push('says Covex built or runs');
  if (OUTSIDE.test(text) || includesExcludedText(text, exclusions)) p.push('names an outside service');
  return p;
}

const EXTS = ['', '.js', '.jsx', '.ts', '.tsx', '.mjs'];
function resolveImport(from, spec) {
  let base;
  if (spec.startsWith('@/')) base = join(src, spec.slice(2));
  else if (spec.startsWith('.')) base = resolve(dirname(from), spec);
  else return null;
  base = base.split('?')[0];
  for (const e of EXTS) if (existsSync(base + e) && statSync(base + e).isFile()) return base + e;
  for (const e of EXTS.slice(1)) if (existsSync(join(base, 'index' + e))) return join(base, 'index' + e);
  return null;
}
const IMPORT_RE = /(?:import|export)\s[^;"']*?from\s*["']([^"']+)["']|import\s*\(\s*["']([^"']+)["']|import\s+["']([^"']+)["']/g;
export function siteFiles() {
  const seen = new Set();
  const stack = [join(src, 'main.jsx')];
  while (stack.length) {
    const f = stack.pop();
    if (seen.has(f) || !/\.(jsx?|tsx?|mjs)$/.test(f)) continue;
    seen.add(f);
    const t = readFileSync(f, 'utf8');
    for (const m of t.matchAll(IMPORT_RE)) {
      const r = resolveImport(f, m[1] || m[2] || m[3]);
      if (r && !seen.has(r)) stack.push(r);
    }
  }
  return [...seen].map((f) => relative(src, f)).filter((r) => !/__tests__|\.test\.|\.spec\./.test(r)).sort();
}

const words = (s) => (s.match(/[A-Za-z][A-Za-z']*/g) || []).length;
const looksLikeCode = (s) => /&&|\|\||<=|>=|===|=>|[{};]\s*$|^\s*[.#]?[\w-]+\s*\{|\bfunction\b|\breturn\b|^\s*(?:import|export|const|let)\b|\/\/|<\/?[a-z]+[\s>]/.test(s);

/** The visitor strings of one source file: [{ line, text }]. */
export function copyStrings(code) {
  let ast;
  try {
    ast = parse(code, { sourceType: 'module', plugins: ['jsx', 'typescript'], errorRecovery: true });
  } catch { return []; }
  const out = [];
  const skipAttr = new Set(['className', 'class', 'style', 'href', 'to', 'src', 'id', 'key', 'type', 'name', 'role', 'd', 'viewBox', 'fill', 'stroke', 'data-testid']);
  const walk = (node, parent, attr) => {
    if (!node || typeof node.type !== 'string') return;
    if (node.type === 'ImportDeclaration' || node.type === 'ExportAllDeclaration') return;
    if (node.type === 'JSXAttribute') {
      const n = node.name && (node.name.name || '');
      if (skipAttr.has(n)) return;
    }
    if (node.type === 'ObjectProperty' && !node.computed) {
      const k = node.key && (node.key.name || node.key.value);
      if (k === 'className' || k === 'style') return;
    }
    if (node.type === 'CallExpression' && node.callee) {
      const c = node.callee;
      const name = c.type === 'Identifier' ? c.name : c.type === 'MemberExpression' && c.property ? c.property.name : '';
      if (['querySelector', 'querySelectorAll', 'RegExp', 'require', 'cn', 'clsx', 'cx', 'matchMedia', 'fetch', 'getItem', 'setItem', 'removeItem', 'addEventListener', 'postMessage'].includes(name)) return;
      if (c.type === 'MemberExpression' && c.object && c.object.name === 'console') return;
    }
    let text = null;
    if (node.type === 'JSXText') text = node.value.replace(/\s+/g, ' ').trim();
    else if (node.type === 'StringLiteral') text = node.value;
    else if (node.type === 'TemplateLiteral') {
      const joined = node.quasis.map((q) => q.value.cooked ?? q.value.raw).join('');
      // A URL or path built from parts (`/events/templates/${kind}/instances`) is not copy.
      text = /^\s*(?:https?:\/\/|\/)[^\s]*$/.test(joined) ? '' : node.quasis.map((q) => q.value.cooked ?? q.value.raw).join(' ');
    }
    if (text && text.trim()) {
      const t = text.trim();
      if (node.type === 'JSXText' ? words(t) >= 1 : (words(t) >= 3 && /\s/.test(t) && !looksLikeCode(t)) || OUTSIDE.test(t)) out.push({ line: node.loc?.start.line || 0, text: t });
      if (node.type !== 'TemplateLiteral') return;
    }
    for (const k of Object.keys(node)) {
      if (k === 'loc' || k === 'start' || k === 'end' || k === 'leadingComments' || k === 'trailingComments' || k === 'innerComments' || k === 'extra') continue;
      const v = node[k];
      if (Array.isArray(v)) v.forEach((c) => walk(c, node));
      else if (v && typeof v.type === 'string') walk(v, node);
    }
  };
  walk(ast.program, null);
  return out;
}

export function loadAllow() {
  const f = join(here, 'visitor-copy-allow.json');
  return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : { allow: [] };
}

export function checkVisitorCopy({ files = siteFiles(), exclusions = [] } = {}) {
  const { allow = [], baseline = null } = loadAllow();
  const used = new Set();
  const problems = [];
  const reported = [];
  for (const rel of files) {
    const skip = SKIP.some((re) => re.test(rel));
    const raw = readFileSync(join(src, rel), 'utf8');
    if (includesExcludedText(raw, exclusions)) {
      problems.push({ file: 'withheld', line: 0, problems: ['names an outside service'], text: '' });
      continue;
    }
    for (const s of copyStrings(raw)) {
      const p = problemsIn(s.text, rel, exclusions);
      if (!p.length) continue;
      const a = allow.find((x) => x.file === rel && s.text.includes(x.text));
      if (a) { used.add(a); continue; }
      const outside = p.includes('names an outside service');
      (skip && !outside ? reported : problems).push({ file: rel, line: s.line, problems: p, text: outside ? '' : s.text.slice(0, 140) });
    }
  }
  const notes = allow.filter((a) => !used.has(a)).map((a) => `allow entry no longer needed, drop it: src/${a.file}: ${a.text.slice(0, 60)}`);
  if (Number.isInteger(baseline) && allow.length > baseline) problems.push({ file: 'scripts/visitor-copy-allow.json', line: 0, problems: [`the allow list may only shrink (${allow.length} > ${baseline})`], text: '' });
  return { problems, reported, notes, files: files.length };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const r = checkVisitorCopy();
  const all = process.argv.includes('--report');
  for (const n of r.notes) console.log(`check-visitor-copy: note: ${n}`);
  if (all) for (const x of r.reported) console.log(`check-visitor-copy: report (not gated): src/${x.file}:${x.line}: ${x.problems.join(', ')}: ${x.text}`);
  if (r.problems.length) {
    console.error(`check-visitor-copy: ${r.problems.length} problem(s) in visitor copy`);
    for (const x of r.problems.slice(0, all ? 10000 : 60)) console.error(`  src/${x.file}:${x.line}: ${x.problems.join(', ')}: ${x.text}`);
    process.exit(1);
  }
  console.log(`check-visitor-copy: ok (${r.files} site files)`);
}
