#!/usr/bin/env node
// check-csp-traces-measurement.mjs - the report-only policy and the browser measurement must
// agree in BOTH directions.
//
//   forward   every source value in every directive of every variant's report-only policy has a
// measured line behind it: a host must be an origin the measurement recorded (a
//             request from a page of that variant, a frame it opened, a socket it opened, or a
//             literal in the shipped code); a hash must be an inline script or style the
//             measurement hashed on a page of that variant; 'wasm-unsafe-eval' needs WebAssembly
// evidence; blob: and data: need the browser to have reported that scheme against
//             that directive family. A value nobody measured a need for does not ship.
//   reverse   every origin the measurement saw a page contact, frame or connect to appears in a
//             directive of that page's variant; every origin literal in the shipped code that
//             the sources classify as a CSP-governed use (a fetch, a socket, a frame, a
//             stylesheet, a font, an image) appears in some variant's policy or is declared
//             navigation-only, with a reason, in scripts/check-csp-origins.mjs.
//   the traps 'unsafe-inline' is red in any script directive and permitted only in
//             style-src-attr and the legacy style-src fallback; 'unsafe-eval' is red anywhere;
// a wildcard or a bare scheme (`https:`, `*`) is red anywhere.
//
// Exit codes: 0 pass; 1 a value without a line or a line without a value; 2 cannot verify (the
// measurement or the source missing, or a policy that parses to nothing).
//
//   node scripts/check-csp-traces-measurement.mjs [--doc FILE] [--module FILE] [--ledger FILE]

import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const argOf = (flag) => {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : null;
};
const DOC = argOf('--doc') || resolve(ROOT, 'docs', 'security', 'asset-graph.local.json');
const MODULE = argOf('--module') || resolve(ROOT, 'deploy', 'security-headers.mjs');
const LEDGER = argOf('--ledger') || resolve(ROOT, 'scripts', 'check-csp-origins.mjs');

const cannot = (msg) => {
  console.error(`CANNOT VERIFY: ${msg}`);
  process.exit(2);
};
for (const [label, p] of [['measurement', DOC], ['header source', MODULE], ['origins ledger', LEDGER]]) {
  if (!existsSync(p)) cannot(`${label} missing: ${p}`);
}
const doc = JSON.parse(readFileSync(DOC, 'utf8'));
const headers = await import(pathToFileURL(MODULE).href);
const ledgerText = readFileSync(LEDGER, 'utf8');
// The ledger declares by origin; a declaration covers the host under either scheme (an XML
// namespace is written http:// in the markup and https:// in the ledger, and neither is fetched).
const navigationOnlyHosts = new Set([...ledgerText.matchAll(/^\s*'(https?:\/\/[^']+)':\s*'/gm)].map((m) => m[1].replace(/^https?:\/\//, '')));
const navigationOnly = { has: (origin) => navigationOnlyHosts.has(origin.replace(/^https?:\/\//, '')) };

const SELF = 'self';
const pages = Object.entries(doc.canonical.pages || {}).map(([key, p]) => ({ key, variant: headers.variantForPath(p.canonical.document?.redirected_to || key), ...p.canonical }));
if (pages.length === 0) cannot('the measurement holds no pages');

// The site and embed variants serve the SAME application (the embed carve-out is one route of
// the SPA with a different frame-ancestors); evidence measured on either counts for both. The
// tools pages are a different application and keep their own evidence. The creator runner is
// its own document with its own policy, so a contact on a site page is not a creator contact.
const family = (variant) => (variant === 'tools' || variant === 'creator' ? variant : 'app');

// ---- what the measurement says, per variant ---------------------------------------------------
const measured = {};
for (const v of headers.VARIANTS) {
  measured[v] = { origins: new Set(), scriptHashes: new Set(), styleHashes: new Set(), wasm: false, blobScript: false, dataImg: false, blobImg: false, pages: 0 };
}
for (const p of pages) {
  for (const v of headers.VARIANTS) {
    if (family(v) !== family(p.variant)) continue;
  const m = measured[v];
  m.pages += 1;
  for (const o of Object.keys(p.governed_requests || {})) if (o !== SELF) m.origins.add(o);
  // `self` is a TOKEN in the measurement, not an origin, and the policy spells it 'self' rather
  // than as a host. The other two loops have always filtered it; this one did not have to until
  // 2026-09-08, when the DAG backdrop moved behind this origin and a same-origin frame appeared
  // on 37 pages for the first time. Without the filter the gate demanded a directive value
  // literally called "self" and went red on the exact change that removed the third party.
  for (const o of p.frame_origins || []) if (o !== SELF) m.origins.add(o);
  for (const w of p.websockets || []) if (!w.startsWith(SELF)) m.origins.add(w);
  for (const s of p.inline_scripts || []) if (s.sha256) m.scriptHashes.add(s.sha256);
  for (const s of p.inline_styles || []) if (s.sha256) m.styleHashes.add(s.sha256);
  if (p.wasm_compile_observed) m.wasm = true;
  for (const v of p.probe_violations || []) {
    if (v.blocked === 'blob' && /^script-src/.test(v.directive)) m.blobScript = true;
    if (v.blocked === 'data' && /^img-src/.test(v.directive)) m.dataImg = true;
    if (v.blocked === 'blob' && /^img-src/.test(v.directive)) m.blobImg = true;
  }
  if ((p.blob_urls || []).some((b) => /javascript/i.test(b.mime))) m.blobScript = true;
  }
}
const staticOrigins = new Map(); // origin -> Set(sinks)
for (const [o, e] of Object.entries((doc.canonical.static || {}).source_origins || {})) staticOrigins.set(o, new Set(Object.keys(e.sinks || {})));
for (const c of Object.values((doc.canonical.static || {}).chunks || {})) for (const o of Object.keys(c.origins || {})) if (!staticOrigins.has(o)) staticOrigins.set(o, new Set());
const staticApis = new Set();
for (const c of Object.values((doc.canonical.static || {}).chunks || {})) for (const a of Object.keys(c.apis || {})) staticApis.add(a);
const wasmInCode = [...staticApis].some((a) => /WebAssembly/.test(a));
const workerInCode = staticApis.has('new Worker') || staticApis.has('serviceWorker.register');
const blobInCode = staticApis.has('URL.createObjectURL');
const advertised = (doc.canonical.build_inputs || {}).advertised_origin || null;

// ---- the policy, parsed --------------------------------------------------------------------------
function parsePolicy(text) {
  const out = new Map();
  for (const part of text.split(';')) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    if (!tokens.length) continue;
    out.set(tokens[0], tokens.slice(1));
  }
  return out;
}

const problems = [];
let checked = 0;
const red = (msg) => problems.push(msg);

for (const variant of headers.VARIANTS) {
  const m = measured[variant];
  const policy = parsePolicy(headers.reportOnlyCsp(variant));
  if (policy.size === 0) cannot(`the ${variant} policy parsed to nothing`);
  const allValues = new Set();
  for (const [directive, values] of policy) {
    // The report sink is not a source: report-uri names a same-origin path and report-to names
    // the endpoint group the Reporting-Endpoints header declares. Neither loads anything.
    if (directive === 'report-uri' || directive === 'report-to') {
      for (const value of values) {
        checked += 1;
        if (directive === 'report-uri' && !/^\//.test(value)) red(`${variant} report-uri: ${value} is not a same-origin path`);
      }
      continue;
    }
    for (const value of values) {
      checked += 1;
      allValues.add(value);
      const isScriptDirective = /^script-src/.test(directive);
      const isStyleDirective = /^style-src/.test(directive);
      if (value === "'unsafe-eval'") red(`${variant} ${directive}: 'unsafe-eval' is never permitted`);
      else if (value === "'unsafe-inline'") {
        if (!(directive === 'style-src-attr' || directive === 'style-src')) red(`${variant} ${directive}: 'unsafe-inline' voids the directive; only style-src-attr (and the legacy style-src fallback) may carry it`);
      } else if (value === "'wasm-unsafe-eval'") {
        if (!isScriptDirective) red(`${variant} ${directive}: 'wasm-unsafe-eval' belongs to script-src`);
        else if (!(m.wasm || wasmInCode)) red(`${variant} ${directive}: 'wasm-unsafe-eval' has no WebAssembly evidence in the measurement`);
      } else if (value === "'self'" || value === "'none'") {
        /* always traceable: the page itself, or nothing */
      } else if (value === '*' && directive === 'frame-ancestors') {
        /* the embed carve-out: who may frame US, not what we load; the site config's reason */
        if (variant !== 'embed') red(`${variant} ${directive}: * is only the embed carve-out's`);
      } else if (value === '*' || /^https?:$/.test(value) || /^wss?:$/.test(value)) {
        red(`${variant} ${directive}: ${value} is a wildcard or a bare scheme; third parties are allowlisted by exact origin`);
      } else if (value === 'blob:') {
        if (isScriptDirective && !m.blobScript) red(`${variant} ${directive}: blob: has no measured blob script on a ${variant} page`);
        else if (directive === 'worker-src' && !(workerInCode && blobInCode)) red(`${variant} ${directive}: blob: has no worker-from-blob evidence in the shipped code`);
        else if (/^img-src/.test(directive) && !m.blobImg) red(`${variant} ${directive}: blob: has no measured blob image on a ${variant} page`);
        else if (!isScriptDirective && directive !== 'worker-src' && !/^img-src/.test(directive)) red(`${variant} ${directive}: blob: has no measured line`);
      } else if (value === 'data:') {
        if (!/^img-src/.test(directive)) red(`${variant} ${directive}: data: is only traced for images`);
        else if (!m.dataImg) red(`${variant} ${directive}: data: has no measured data: image on a ${variant} page`);
      } else if (/^'sha(256|384|512)-/.test(value)) {
        const h = value.slice(1, -1);
        if (isScriptDirective && !m.scriptHashes.has(h)) red(`${variant} ${directive}: hash ${h} matches no inline script measured on a ${variant} page`);
        else if (isStyleDirective && !m.styleHashes.has(h)) red(`${variant} ${directive}: hash ${h} matches no inline style measured on a ${variant} page`);
        else if (!isScriptDirective && !isStyleDirective) red(`${variant} ${directive}: a hash makes no sense here`);
      } else if (/^(https?|wss?):\/\//.test(value)) {
        const origin = value.replace(/\/+$/, '');
        const inPages = m.origins.has(origin);
        const inCode = staticOrigins.has(origin);
        if (!inPages && !inCode) red(`${variant} ${directive}: ${origin} was never measured on a ${variant} page nor found in the shipped code`);
      } else {
        red(`${variant} ${directive}: unrecognized source value ${value}`);
      }
    }
  }
  // The forward check only rejects stale pins. Also require a pin for
  // every observed top-level style, including standalone tool pages.
  if (variant !== 'creator') {
    const allowed = new Set(policy.get('style-src-elem') || []);
    for (const page of pages) {
      if (page.variant !== variant) continue;
      for (const style of page.inline_styles || []) {
        if (style.frame !== 'top') continue;
        checked += 1;
        if (!style.sha256 || !allowed.has(`'${style.sha256}'`))
          red(`${page.key}: unpinned top-level style ${style.sha256 || 'without digest'}`);
      }
    }
  }
  // reverse: what pages of this variant contacted must be permitted somewhere in this policy
  for (const origin of m.origins) {
    checked += 1;
    if (advertised && origin === advertised) continue; // the site itself, seen absolute on a local preview
    if (!allValues.has(origin)) red(`${variant}: the measurement saw a ${variant} page contact ${origin}, and no directive of the ${variant} policy names it`);
  }
}

// reverse, from the code: governed sinks must be named by some variant or be declared navigation
const namedAnywhere = new Set();
for (const variant of headers.VARIANTS) for (const [, values] of parsePolicy(headers.reportOnlyCsp(variant))) for (const v of values) if (/^(https?|wss?):\/\//.test(v)) namedAnywhere.add(v.replace(/\/+$/, ''));
const GOVERNED_SINKS = new Set(['connect-src', 'frame-src', 'style-src', 'font-src', 'img-src']);
for (const [origin, sinks] of staticOrigins) {
  if (advertised && origin === advertised) continue;
  if (![...sinks].some((s) => GOVERNED_SINKS.has(s))) continue; // links, popups, comments: not a subject
  checked += 1;
  if (!namedAnywhere.has(origin) && !navigationOnly.has(origin)) red(`the shipped code uses ${origin} as ${[...sinks].filter((s) => GOVERNED_SINKS.has(s)).join('/')} and no variant's policy names it, nor does the origins ledger declare it navigation-only`);
}

if (checked === 0) cannot('nothing was checked');
if (problems.length) {
  console.error('CSP TRACES RED: the report-only policy and the measurement disagree:');
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
console.log(`OK: ${checked} policy values and measured origins traced both ways across ${headers.VARIANTS.length} variants (${pages.length} measured pages, ${staticOrigins.size} origin literals in the shipped code).`);
process.exit(0);
