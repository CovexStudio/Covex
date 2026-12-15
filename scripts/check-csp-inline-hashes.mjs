#!/usr/bin/env node
// check-csp-inline-hashes.mjs - the gate that makes a hash-pinned script policy safe to ship.
//
// WHY THIS EXISTS. deploy/nginx-covex-site.conf pins the sha256 of every EXECUTABLE inline
// <script> in index.html into its script-src. That is the only way to lock script without
// 'unsafe-inline' on a statically served SPA. It is also a loaded gun: index.html is rebuilt by
// Vite on every deploy, the nginx config is installed by the auto-deployer, and if one inline
// script changes by a single byte its hash stops matching, the browser refuses to run it, and the
// site serves a blank page to everyone. This estate has already had a content policy make a whole
// site inert once. So the hashes are not allowed to drift silently: this gate recomputes them from
// the BUILT html and fails when the config disagrees.
//
// It grades the built output (frontend/dist/index.html) when there is one, because that is what
// nginx actually serves, and falls back to the source (frontend/index.html) with a loud note when
// there is not. A run that could not find either grades nothing and exits 2 (AGENTS.md rule 7).
//
// application/ld+json and any other non-executable type is IGNORED on purpose: the browser never
// executes a data block, so CSP never blocks it, and pinning a hash for one would be noise that
// breaks the gate every time the structured data is edited.
//
// Exit codes: 0 pass; 1 the config and the html disagree; 2 could not verify.
//
// Usage: node scripts/check-csp-inline-hashes.mjs [--html FILE] [--conf FILE]
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
const args = process.argv.slice(2);
const argOf = (f, d) => { const i = args.indexOf(f); return i >= 0 && args[i + 1] ? args[i + 1] : d; };

const CONF = argOf('--conf', path.join(ROOT, 'deploy', 'nginx-covex-site.conf'));
const BUILT = path.join(ROOT, 'frontend', 'dist', 'index.html');
const SRC = path.join(ROOT, 'frontend', 'index.html');
let HTML = argOf('--html', null);
let graded = null;
if (!HTML) {
  if (existsSync(BUILT)) { HTML = BUILT; graded = 'built output'; }
  else if (existsSync(SRC)) { HTML = SRC; graded = 'SOURCE html (no build present - run after `npm run build` for the real check)'; }
}

const die = (code, msg) => { console.error(msg); process.exit(code); };
if (!HTML) die(2, `CANNOT VERIFY: no index.html to grade (looked for ${BUILT} and ${SRC})`);
if (!existsSync(HTML)) die(2, `CANNOT VERIFY: the html to grade does not exist: ${HTML}`);
if (!existsSync(CONF)) die(2, `CANNOT VERIFY: nginx config missing: ${CONF}`);

const html = readFileSync(HTML, 'utf8');
const conf = readFileSync(CONF, 'utf8');

// Every <script> ... </script>, with its attributes, so the non-executable types can be dropped.
const scripts = [...html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/gi)];
if (scripts.length === 0) die(2, `CANNOT VERIFY: no <script> element found in ${HTML}, so this graded nothing`);

const executable = [];
for (const [, attrs, body] of scripts) {
  if (/\bsrc\s*=/i.test(attrs)) continue;                       // external: covered by 'self'
  const type = (attrs.match(/\btype\s*=\s*["']?([^"'\s>]+)/i) || [, ''])[1].toLowerCase();
  // The browser executes classic and module scripts. Anything else is a data block.
  if (type && !['text/javascript', 'application/javascript', 'module'].includes(type)) continue;
  if (body.trim() === '') continue;
  executable.push(body);
}
if (executable.length === 0) die(2, `CANNOT VERIFY: ${HTML} has no executable inline script, which is not a shape this gate was written for`);

const hashOf = (s) => 'sha256-' + createHash('sha256').update(s, 'utf8').digest('base64');
const needed = executable.map(hashOf);

// A STALE dist would let this gate pass against html nobody serves any more, which is the exact
// false green it exists to prevent. When both exist, the built output must agree with the source
// on the inline scripts; if it does not, the build is out of date and this run has graded nothing
// trustworthy (AGENTS.md rule 7: cannot verify is not a pass).
if (HTML === BUILT && existsSync(SRC)) {
  const srcHtml = readFileSync(SRC, 'utf8');
  const srcExec = [];
  for (const [, attrs, body] of srcHtml.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (/\bsrc\s*=/i.test(attrs)) continue;
    const t = (attrs.match(/\btype\s*=\s*["']?([^"'\s>]+)/i) || [, ''])[1].toLowerCase();
    if (t && !['text/javascript', 'application/javascript', 'module'].includes(t)) continue;
    if (body.trim() === '') continue;
    srcExec.push(hashOf(body));
  }
  const drifted = srcExec.filter((h) => !needed.includes(h)).concat(needed.filter((h) => !srcExec.includes(h)));
  if (drifted.length) {
    console.error('CANNOT VERIFY: frontend/dist/index.html and frontend/index.html disagree on their');
    console.error('  inline scripts, so the build is stale and grading it would prove nothing about');
    console.error('  what the next deploy ships. Run `npm run build` in frontend/ and re-run.');
    for (const h of drifted) console.error(`    differs: ${h}`);
    process.exit(2);
  }
}

// Every sha256-... the config pins in a SCRIPT directive. Style directives pin their own hashes
// (the inline style elements the measurement recorded) and those are not scripts: reading them
// here would report every style hash as a stale script pin.
const scriptPolicies = (source) => {
  const found = [];
  for (const policy of source.matchAll(/add_header\s+(Content-Security-Policy(?:-Report-Only)?)\s+"([^"]*)"/g)) {
    const hashes = [];
    for (const directive of policy[2].split(';')) {
      const tokens = directive.trim().split(/\s+/);
      if (!/^script-src/.test(tokens[0] || '')) continue;
      for (const m of directive.matchAll(/'(sha256-[A-Za-z0-9+/=]+)'/g)) {
        if (!hashes.includes(m[1])) hashes.push(m[1]);
      }
    }
    found.push({ name: policy[1], hashes });
  }
  return found;
};

const allPolicies = scriptPolicies(conf);
const pinned = [...new Set(allPolicies.flatMap((policy) => policy.hashes))];

// Hashes are scoped by the policy that the requested URL actually receives. A hash placed in a
// shell policy does not authorize the same script under /tools/. Keep a small nginx-block reader
// here so the gate can prove the tool hashes are present in the exact location that serves them.
// It deliberately ignores braces inside quoted strings and comments, although the generated CSP
// values currently contain neither.
const locationBlocks = (source, header) => {
  const blocks = [];
  for (const match of source.matchAll(header)) {
    const open = match.index + match[0].lastIndexOf('{');
    let depth = 0;
    let quote = null;
    let comment = false;
    let escaped = false;
    let closed = false;
    for (let i = open; i < source.length; i++) {
      const c = source[i];
      if (comment) {
        if (c === '\n') comment = false;
        continue;
      }
      if (escaped) { escaped = false; continue; }
      if (quote) {
        if (c === '\\') { escaped = true; continue; }
        if (c === quote) quote = null;
        continue;
      }
      if (c === '#') { comment = true; continue; }
      if (c === '"' || c === "'") { quote = c; continue; }
      if (c === '{') depth += 1;
      if (c === '}') depth -= 1;
      if (depth === 0) {
        blocks.push(source.slice(match.index, i + 1));
        closed = true;
        break;
      }
    }
    if (!closed) die(2, `CANNOT VERIFY: unterminated nginx location block in ${CONF}`);
  }
  return blocks;
};

// A pin is stale only if it matches NO page nginx serves. The shell is not the only page under
// the policy: the static tools under /tools/ carry inline scripts of their own and get their
// own location block with their own pins (the `tools` variant in deploy/security-headers.mjs),
// so their hashes are legitimately in the config and must not read as stale. Every served html
// is graded: the built output when there is one, the committed sources otherwise, and the
// generated cold-recovery tool wherever it exists.
const servedHtml = new Set([HTML]);
const walk = (dir) => {
  if (!existsSync(dir)) return;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (/\.html$/i.test(e.name)) servedHtml.add(p);
  }
};
walk(path.join(ROOT, 'frontend', 'dist', 'tools'));
walk(path.join(ROOT, 'frontend', 'public', 'tools'));
for (const file of [
  path.join(ROOT, 'frontend', 'dist', 'creator-frame.html'),
  path.join(ROOT, 'frontend', 'public', 'creator-frame.html'),
]) {
  if (existsSync(file)) servedHtml.add(file);
}
const everywhere = new Set(needed);
const toolNeeded = new Set();
for (const file of servedHtml) {
  if (file === HTML) continue;
  const text = readFileSync(file, 'utf8').replace(/<!--[\s\S]*?-->/g, '');
  for (const [, attrs, body] of text.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (/\bsrc\s*=/i.test(attrs)) continue;
    const t = (attrs.match(/\btype\s*=\s*["']?([^"'\s>]+)/i) || [, ''])[1].toLowerCase();
    if (t && !['text/javascript', 'application/javascript', 'module'].includes(t)) continue;
    if (body.trim() === '') continue;
    const hash = hashOf(body.replace(/\r\n?/g, '\n'));
    everywhere.add(hash);
    // The creator runner is served by its own location, not by /tools/.
    if (!file.endsWith(`${path.sep}creator-frame.html`)) toolNeeded.add(hash);
  }
}
// Every executable inline script from every served page needs a pin. Previously this only checked
// `needed`, the app shell hashes, while tool pages were added solely to the stale-pin set below.
// That let a newly generated recovery-tool script ship without a matching hash and made the
// browser block its UI under /tools/ even though this gate reported green.
const missing = [...everywhere].filter((h) => !pinned.includes(h));
const stale = pinned.filter((h) => !everywhere.has(h));

const toolBlocks = locationBlocks(conf, /^[ \t]*location\s+\^~\s+\/tools\/\s*\{/gm);
const toolPolicyMissing = [];
if (toolNeeded.size && toolBlocks.length === 0) {
  toolPolicyMissing.push({ policy: 'missing /tools/ location', hashes: [...toolNeeded] });
}
for (const [blockIndex, block] of toolBlocks.entries()) {
  const policies = scriptPolicies(block);
  if (policies.length === 0) {
    toolPolicyMissing.push({ policy: `/tools/ block ${blockIndex + 1} has no CSP`, hashes: [...toolNeeded] });
    continue;
  }
  for (const policy of policies) {
    const hashes = [...toolNeeded].filter((hash) => !policy.hashes.includes(hash));
    if (hashes.length) {
      toolPolicyMissing.push({ policy: `/tools/ block ${blockIndex + 1} ${policy.name}`, hashes });
    }
  }
}

if (missing.length || stale.length || toolPolicyMissing.length) {
  console.error('CSP HASH GATE RED: the pinned script hashes no longer match the html nginx serves.');
  console.error(`  graded: ${HTML}`);
  console.error(`  config: ${CONF}`);
  if (missing.length) {
    console.error('  inline scripts with NO pinned hash (these would be BLOCKED, blanking the page):');
    for (const h of missing) console.error(`    ${h}`);
  }
  if (stale.length) {
    console.error('  hashes pinned in the config that match nothing in the html (stale):');
    for (const h of stale) console.error(`    ${h}`);
  }
  if (toolPolicyMissing.length) {
    console.error('  tool scripts missing from the /tools/ policy that serves them (these would be BLOCKED):');
    for (const problem of toolPolicyMissing) {
      console.error(`    ${problem.policy}:`);
      for (const hash of problem.hashes) console.error(`      ${hash}`);
    }
  }
  console.error('  Fix: update the script-src hashes in the nginx config to exactly the list above,');
  console.error('  in the SAME commit as the html change, or the next deploy serves a blank page.');
  process.exit(1);
}

// ---------------------------------------------------------------------------------------------
// SECOND INVARIANT: every enforcing Content-Security-Policy must have a Report-Only twin in the
// SAME block.
//
// This is footgun 1 from the nginx config's own header, turned into a check because it already
// bit once and cost a silent no-op: a location that declares any add_header inherits NONE of the
// server-level ones. The report-only policy was first added at server level and to /embed/ only,
// so `location /` (the SPA) and `^~ /covenant/` - both of which repeat the four security headers
// themselves - kept sending the old policy and nothing else. It landed, deployed, reloaded nginx
// cleanly, and did absolutely nothing. Nothing anywhere went red.
//
// The rule is deliberately blunt: wherever an enforcing policy is set, its report-only twin must
// be set too. A blunt invariant is enforceable; "only the html-serving locations" would need this
// gate to know which those are, and would rot the moment a new location is added.
const confLines = conf.split('\n');
const indentOf = (s) => (s.match(/^\s*/) || [''])[0].length;
const orphans = [];
for (let i = 0; i < confLines.length; i++) {
  if (!/add_header\s+Content-Security-Policy\s+"/.test(confLines[i])) continue;
  const indent = indentOf(confLines[i]);
  let twin = false;
  for (let j = i + 1; j < confLines.length; j++) {
    const l = confLines[j];
    if (/add_header\s+Content-Security-Policy-Report-Only/.test(l)) { twin = true; break; }
    // Stop at the end of this block, or at the next enforcing policy (a new scope's copy).
    if (/^\s*}/.test(l) && indentOf(l) < indent) break;
    if (/add_header\s+Content-Security-Policy\s+"/.test(l)) break;
  }
  if (!twin) orphans.push({ line: i + 1, text: confLines[i].trim().slice(0, 90) });
}
if (orphans.length) {
  console.error('CSP HASH GATE RED: an enforcing policy has no Report-Only twin in its own block.');
  console.error('  nginx footgun 1: a location that sets ANY add_header inherits NONE of the');
  console.error('  server-level ones, so a policy added only at server level silently does nothing');
  console.error('  for every location that repeats its own headers.');
  for (const o of orphans) console.error(`    ${CONF}:${o.line}  ${o.text}`);
  process.exit(1);
}

console.log(`OK: ${needed.length} executable inline script(s) in ${graded}, every hash pinned in its serving nginx policy, no stale pins.`);
console.log(`OK: every enforcing Content-Security-Policy in the config carries a Report-Only twin in its own block.`);
process.exit(0);
