#!/usr/bin/env node
// CI guard (roadmap A11): fail if any iframe that renders USER/creator content
// (srcDoc / custom_ui_html / dangerouslySetInnerHTML) also carries
// `allow-same-origin`. That combination with `allow-scripts` lets the framed
// document reach the parent origin's cookies, localStorage, and wallet provider:
// a full XSS / account-takeover escape. Viz iframes that use `src=` (the DAG background, which
// since 2026-09-08 is a same-origin path the edge relays) legitimately keep allow-same-origin
// and are NOT flagged because they carry no srcDoc. What that costs is written down where it
// belongs, in deploy/dag-relay.mjs and in the component: relayed code served from this origin
// runs with this origin's privileges, which is bounded by this origin storing preferences and
// not keys.
import { readFileSync, readdirSync, statSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

// Defaults to this package's src/. An explicit root may be passed so the selftest beside this
// file can point the real gate at planted trees, rather than testing an edited copy of it.
const root = process.argv[2]
  ? process.argv[2]
  : join(dirname(fileURLToPath(import.meta.url)), '..', 'src');

function walk(dir) {
  let out = [];
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    out = statSync(p).isDirectory()
      ? out.concat(walk(p))
      : (/\.(jsx?|tsx?)$/.test(e) ? out.concat(p) : out);
  }
  return out;
}

// Extract whole <iframe ...> tags, quote and brace aware.
//
// The previous matcher was /<iframe\b[\s\S]*?\/?>/g, which stops at the FIRST '>' in the source.
// Any '>' inside an attribute value truncates the captured tag and hides every attribute after it
// from checks 1 and 3. That was not theoretical: measured 2026-09-11, the shipped
// src/components/DagBackground.jsx iframe was captured as 87 characters, ending inside
// `onLoad={() =>`, so the scan never saw that tag's sandbox= or allow-same-origin at all. An
// iframe carrying creator srcDoc plus allow-same-origin, or creator HTML with no sandbox, would
// pass unseen for the same reason, and this gate exists to stop precisely that.
//
// A regex cannot do this reliably because JSX attribute values nest braces and template literals.
// Scan instead: track quoting and brace depth, and only accept a '>' at depth 0 outside a string.
function extractIframeTags(src) {
  const tags = [];
  const open = /<iframe\b/gi;
  let m;
  while ((m = open.exec(src)) !== null) {
    let i = m.index + m[0].length;
    let out = m[0];
    let depth = 0;
    let quote = null;
    while (i < src.length) {
      const c = src[i];
      if (quote) {
        out += c;
        if (c === '\\') { out += src[i + 1] ?? ''; i += 2; continue; }
        if (c === quote) quote = null;
        i++;
        continue;
      }
      if (c === '"' || c === "'" || c === '`') { quote = c; out += c; i++; continue; }
      if (c === '{') depth++;
      else if (c === '}') depth--;
      else if (c === '>' && depth === 0) { out += c; break; }
      out += c;
      i++;
    }
    tags.push(out);
  }
  return tags;
}

const violations = [];
const files = walk(root);

// A floor. walk() returning nothing (a moved or renamed src/) would otherwise leave every check
// with an empty input set and print OK, which is a pass reported by a scan that read no files.
if (files.length === 0) {
  console.error('CANNOT VERIFY: no .js/.jsx/.ts/.tsx files found under ' + root + ', so this gate graded nothing.');
  process.exit(2);
}

for (const file of files) {
  const src = readFileSync(file, 'utf8');
  const rel = file.replace(root, 'src');
  const tags = extractIframeTags(src);

  // ── Check 1 (original): user-content iframe must not also be allow-same-origin. ──
  for (const tag of tags) {
    const userContent = /srcDoc|custom_ui_html|dangerouslySetInnerHTML/.test(tag);
    const sameOrigin = /allow-same-origin/.test(tag);
    if (userContent && sameOrigin) {
      violations.push(`${rel}: [same-origin] ${tag.replace(/\s+/g, ' ').slice(0, 140)}`);
    }
  }

  // ── Check 2: creator HTML (custom_ui_html / custom_ui_code) must NEVER be rendered
  // via dangerouslySetInnerHTML. That bypasses the iframe sandbox entirely (full XSS
  // in the parent origin: cookies, localStorage, wallet provider). ──
  const dsih = /dangerouslySetInnerHTML\s*=\s*\{\{[\s\S]{0,200}?\}\}/g;
  let dm;
  while ((dm = dsih.exec(src)) !== null) {
    if (/custom_ui_html|custom_ui_code/.test(dm[0])) {
      violations.push(`${rel}: [dangerouslySetInnerHTML of creator HTML] ${dm[0].replace(/\s+/g, ' ').slice(0, 140)}`);
    }
  }

  // ── Check 3: any iframe whose srcDoc renders creator HTML MUST carry a sandbox= attr.
  // (allow-same-origin is separately forbidden by check 1.) ──
  for (const tag of tags) {
    // Was /srcDoc\s*=\s*\{[^}]*custom_ui_html/, which stops at the first '}' and so missed any
    // srcDoc whose expression contains a nested brace, which a `${...}` interpolation always does.
    // Now that the tag is captured whole, co-occurrence within the one tag is the honest test and
    // is strictly harder to slip past than the old positional match.
    const rendersCreator = /srcDoc\s*=/.test(tag) && /custom_ui_html|custom_ui_code/.test(tag);
    if (rendersCreator && !/\bsandbox\s*=/.test(tag)) {
      violations.push(`${rel}: [missing sandbox on creator srcDoc iframe] ${tag.replace(/\s+/g, ' ').slice(0, 140)}`);
    }
  }

  // ── Check 4: a file that injects creator HTML into an iframe via a Blob/object URL
  // (iframeRef.current.src = URL.createObjectURL(... custom_ui_html ...)) MUST also
  // declare a sandbox= on an <iframe> somewhere in the same file. ──
  const blobsCreator = /URL\.createObjectURL/.test(src) && /custom_ui_html|custom_ui_code/.test(src) && /\.src\s*=/.test(src);
  if (blobsCreator && !/\bsandbox\s*=/.test(src)) {
    violations.push(`${rel}: [Blob-URL creator iframe without a sandbox= attribute in file]`);
  }

  // Check 5: the shared postMessage runner replaces srcDoc for executable creator
  // pages. Every consumer must keep the opaque-origin allow-scripts sandbox. A plain
  // `src={CREATOR_FRAME_SRC}` is otherwise easy to mistake for trusted same-origin UI.
  if (tags.length > 0 && /CREATOR_FRAME_SRC|sendCreatorDocument/.test(src)) {
    const runnerFrames = tags.filter((tag) => /CREATOR_FRAME_SRC/.test(tag));
    if (runnerFrames.length === 0) {
      violations.push(`${rel}: [creator runner imported without a runner iframe]`);
    }
    for (const tag of runnerFrames) {
      if (!/\bsandbox\s*=\s*"allow-scripts"/.test(tag)) {
        violations.push(`${rel}: [creator runner iframe lacks exact sandbox=\"allow-scripts\"] ${tag.replace(/\s+/g, ' ').slice(0, 140)}`);
      }
      if (/allow-same-origin/.test(tag)) {
        violations.push(`${rel}: [creator runner iframe grants same-origin] ${tag.replace(/\s+/g, ' ').slice(0, 140)}`);
      }
    }
  }
}

if (violations.length) {
  console.error('SANDBOX GUARD FAILED: creator/user HTML rendered unsafely:');
  for (const v of violations) console.error('  ' + v);
  console.error('Creator HTML (custom_ui_html/custom_ui_code) must render ONLY inside a sandboxed');
  console.error('iframe (sandbox set, never allow-same-origin), never via dangerouslySetInnerHTML.');
  process.exit(1);
}
console.log('OK: creator HTML only renders inside sandboxed iframes (' + files.length + ' files scanned)');
