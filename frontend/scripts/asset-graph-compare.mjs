#!/usr/bin/env node
// asset-graph-compare.mjs - the document-side helpers the drift gate needs, so the gate's shell
// script never parses JSON by hand and every comparison is one canonical re-serialization away
// from byte equality. Each subcommand prints plain lines and exits 0 / 1 / 2 with the same
// meanings as every other gate here (pass / red / cannot verify).
//
//   canaries DOC          every origin, bare hostname and route path the document records, in
//                         the three quote forms a source file could carry them in; exit 2 when
//                         fewer than CANARY_FLOOR were extracted (a scan with nothing to look
//                         for grades nothing)
//   routes DOC            the router paths of the pages measured as routes, one per line
//   static-pages DOC      the static pages measured, one per line
//   floors DOC            the evidence floors a measured page must clear; red names the hole
//   diff-static A B       the `static`, `edge` and advertised-origin parts of A vs B; red on
//                         any difference, with an excerpt
//   diff-canonical A B    the whole canonical section of A vs B; red on any difference
//   built-at DOC          the build stamp the document measured (observed.static.build_info)
//   summary DOC           one line of counts for the PASS message
//
// No literal origin or route path lives here either: the canary scan covers this file too.

import { readFileSync } from 'node:fs';
import { SELF, byteOrder, recanonicalize, sortedUnique, stableStringify } from './asset-graph-static.mjs';

const CANARY_FLOOR = 5;

function load(path) {
  let doc;
  try {
    doc = JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    process.stderr.write(`CANNOT VERIFY: ${path} is not a readable JSON document (${e.message})\n`);
    process.exit(2);
  }
  if (!doc || typeof doc !== 'object' || !doc.canonical || typeof doc.canonical !== 'object') {
    process.stderr.write(`CANNOT VERIFY: ${path} carries no canonical section\n`);
    process.exit(2);
  }
  return doc;
}

function pages(doc) {
  return Object.entries(doc.canonical.pages || {}).map(([key, p]) => ({ key, ...p.canonical }));
}

function isOrigin(s) {
  return typeof s === 'string' && /^(https?|wss?):\/\//.test(s);
}

function canaries(doc) {
  const origins = new Set();
  const st = doc.canonical.static || {};
  for (const c of Object.values(st.chunks || {})) for (const o of Object.keys(c.origins || {})) origins.add(o);
  for (const o of Object.keys(st.source_origins || {})) origins.add(o);
  if (isOrigin(st.advertised_origin)) origins.add(st.advertised_origin);
  for (const p of pages(doc)) {
    for (const o of Object.keys(p.governed_requests || {})) origins.add(o);
    for (const o of p.frame_origins || []) origins.add(o);
    for (const w of p.websockets || []) origins.add(w.startsWith(SELF) ? SELF : w);
  }
  const values = new Set();
  for (const o of origins) {
    if (!isOrigin(o)) continue;
    values.add(o);
    const host = o.replace(/^[a-z]+:\/\//, '').replace(/:\d+$/, '');
    if (host && host !== 'localhost' && !/^\d+(\.\d+){3}$/.test(host)) values.add(host);
  }
  for (const p of pages(doc)) {
    if (p.kind !== 'route' || typeof p.router_path !== 'string') continue;
    if (p.router_path.length < 2 || p.router_path === '*') continue;
    values.add(p.router_path);
  }
  return sortedUnique([...values]);
}

function floors(doc) {
  const problems = [];
  const all = pages(doc);
  if (all.length === 0) problems.push('the document measured zero pages');
  const routes = all.filter((p) => p.kind === 'route');
  if (routes.length === 0) problems.push('the document measured zero routes');
  const governedOrigins = new Set();
  const governedKinds = new Set();
  for (const p of all) {
    const d = p.document || {};
    if (!d.status_ok) problems.push(`${p.key}: the document did not load`);
    const selfTypes = (p.governed_requests || {})[SELF] || [];
    const selfScript = selfTypes.some((t) => t.type === 'script');
    // A fetched document (the unfurl page) is judged like a static page: its own HTML rendered.
    // A route that navigated away (d.redirected_to) is judged by where it landed on BOTH floors,
    // exactly as the generator's own copy of these floors does; the two must not disagree, or the
    // gate holes a page the instrument accepted.
    const staticLike = p.kind === 'static' || d.fetched || !!d.redirected_to;
    if (!staticLike && !selfScript) problems.push(`${p.key}: no same-origin script was loaded, so the app was not measured`);
    if (staticLike && !d.body_rendered) problems.push(`${p.key}: the page rendered an empty body`);
    if (p.kind === 'route' && !d.redirected_to && !d.app_shell) problems.push(`${p.key}: the app shell did not mount`);
    if (p.kind === 'route' && p.router_path === '*' && !d.not_found) problems.push(`${p.key}: the catch-all did not render the not-found page`);
    if (p.kind === 'route' && p.router_gated_by && !d.not_found) problems.push(`${p.key}: a flag-gated route rendered in a build whose flags are pinned off`);
    if (p.kind === 'route' && p.router_redirect && !d.redirected_to) problems.push(`${p.key}: the router declares a redirect the browser did not perform`);
    for (const [o, entries] of Object.entries(p.governed_requests || {})) {
      governedOrigins.add(o);
      for (const e of entries || []) if (e && e.type) governedKinds.add(e.type);
    }
    for (const o of p.frame_origins || []) governedOrigins.add(o);
    if (!Array.isArray(p.probe_violations)) problems.push(`${p.key}: no probe result recorded`);
  }
  // THE GLOBAL BACKSTOP: the browser really fetched things, on the whole document rather than
  // page by page. A dead instrument - one that never truly loaded these pages - records almost
  // nothing, and a document that simply asserts it did could otherwise satisfy every per-page
  // floor above.
  //
  // WHY IT STOPPED COUNTING ORIGINS (2026-09-07). It used to demand at least three distinct
  // origins. That was only ever a proxy for liveness, and it worked only while a page LOAD
  // reached a third party: the DAG frame contributed one and the font provider another. The
  // frame moved behind a click on 2026-09-06 and the fonts moved onto this origin on
  // 2026-09-07, so the count fell to two and the floor began refusing the exact state both
  // changes were made to reach. A floor that fails when the subject gets better is measuring
  // the wrong thing.
  //
  // Counting KINDS measures the same liveness and assumes nothing about who else is contacted:
  // a real load of this site pulls its document, its scripts, its stylesheets, its fonts and
  // its images, and calls its own API, and an instrument that recorded nothing has none of
  // them. Six kinds are observed today; the floor sits at five so that one of them going away
  // for a real reason is a conversation rather than a silent pass.
  if (governedOrigins.size < 1) problems.push('no origin was recorded on any page, so nothing was measured');
  if (governedKinds.size < 5) {
    problems.push(
      `only ${governedKinds.size} distinct request kind(s) across every page ` +
        `(${[...governedKinds].sort().join(', ') || 'none'}); a real load of this site fetches a ` +
        'document, scripts, stylesheets, fonts and images, and calls its own API',
    );
  }
  const creator = all.find((p) => p.key.endsWith('#creator-page'));
  const creatorFrame = (v) => v.frame === 'srcdoc' || v.frame === 'creator-frame';
  if (creator && !creator.srcdoc_frames && !creator.document?.creator_script_ran) problems.push(`${creator.key}: the creator page did not run its document inside the creator frame`);
  if (creator && !(creator.probe_violations || []).some(creatorFrame)) problems.push(`${creator.key}: the probe reported nothing from the creator frame, so creator content was not measured`);
  return problems;
}

function excerpt(aText, bText, label) {
  const a = aText.split('\n');
  const b = bText.split('\n');
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
  const from = Math.max(0, i - 6);
  const lines = [`  first difference at line ${i + 1} of the canonical rendering (${label}):`];
  for (let k = from; k < Math.min(a.length, i + 8); k += 1) lines.push(`    committed  ${k + 1}: ${a[k]}`);
  for (let k = from; k < Math.min(b.length, i + 8); k += 1) lines.push(`    measured   ${k + 1}: ${b[k]}`);
  return lines.join('\n');
}

function staticPart(doc) {
  return {
    static: doc.canonical.static,
    edge: doc.canonical.edge,
    advertised_origin: (doc.canonical.build_inputs || {}).advertised_origin,
  };
}

const [cmd, ...rest] = process.argv.slice(2);
switch (cmd) {
  case 'canaries': {
    const list = canaries(load(rest[0]));
    if (list.length < CANARY_FLOOR) {
      process.stderr.write(`CANNOT VERIFY: only ${list.length} canary value(s) extracted from the document; the scan would grade nothing\n`);
      process.exit(2);
    }
    for (const v of list) {
      process.stdout.write(`"${v}"\n'${v}'\n\`${v}\`\n`);
    }
    process.exit(0);
    break;
  }
  case 'routes': {
    for (const p of pages(load(rest[0]))) if (p.kind === 'route' && typeof p.router_path === 'string') process.stdout.write(p.router_path + '\n');
    process.exit(0);
    break;
  }
  case 'static-pages': {
    for (const p of pages(load(rest[0]))) if (p.kind === 'static') process.stdout.write(p.key + '\n');
    process.exit(0);
    break;
  }
  case 'floors': {
    const problems = floors(load(rest[0]));
    if (problems.length) {
      process.stdout.write(problems.map((p) => `  ${p}`).join('\n') + '\n');
      process.exit(1);
    }
    process.exit(0);
    break;
  }
  case 'diff-static':
  case 'diff-canonical': {
    const a = load(rest[0]);
    const b = load(rest[1]);
    const pick = cmd === 'diff-static' ? staticPart : (d) => d.canonical;
    const at = stableStringify(pick(a));
    const bt = stableStringify(pick(b));
    if (at === bt) process.exit(0);
    process.stdout.write(excerpt(at, bt, cmd === 'diff-static' ? 'static section' : 'canonical section') + '\n');
    process.exit(1);
    break;
  }
  case 'built-at': {
    const d = load(rest[0]);
    const info = ((d.observed || {}).static || {}).build_info || {};
    process.stdout.write(String(info.builtAt || '') + '\n');
    process.exit(0);
    break;
  }
  case 'summary': {
    const d = load(rest[0]);
    const all = pages(d);
    const origins = new Set();
    for (const p of all) {
      for (const o of Object.keys(p.governed_requests || {})) origins.add(o);
      for (const o of p.frame_origins || []) origins.add(o);
    }
    process.stdout.write(`${all.filter((p) => p.kind === 'route').length} route(s), ${all.filter((p) => p.kind === 'static').length} static page(s), ${all.filter((p) => p.kind === 'variant').length} variant(s), ${origins.size} distinct governed origin(s)\n`);
    process.exit(0);
    break;
  }
  case 'recanonicalize': {
    process.stdout.write(recanonicalize(readFileSync(rest[0], 'utf8')));
    process.exit(0);
    break;
  }
  default:
    process.stderr.write('usage: asset-graph-compare.mjs canaries|routes|static-pages|floors|diff-static|diff-canonical|built-at|summary|recanonicalize ...\n');
    process.exit(2);
}
// byteOrder is imported for parity with the other modules' sort discipline; keep it referenced.
void byteOrder;
