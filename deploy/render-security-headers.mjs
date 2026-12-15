#!/usr/bin/env node
// render-security-headers.mjs - write the header set from deploy/security-headers.mjs into every
// managed block of the site and staging configs, or prove that they already carry it.
//
// The deployer installs exactly one file, deploy/nginx-covex-site.conf, so the headers are
// written INTO that file rather than into an include it would never see. A managed block is any
// server or location block that sets at least one of the managed header names; in each, the
// managed lines are removed and the whole generated set is written at the position of the
// first one, with that line's indentation. Every other line of the file, comments included, is
// left byte for byte where it was. The variant is decided by the block's own opener: the
// /embed/ carve-out is `embed`, everything else is `site`.
//
// Modes:
//   (none)            check: regenerate both configs in memory and compare with the files on
//                     disk. Exit 1 on any difference (the first one is printed), exit 2 when a
//                     config is missing or holds no managed block at all (a check that found
//                     nothing to grade must not pass).
//   --write           rewrite the files in place.
//   --probe URL       online: GET the URL and require the served managed headers to equal the
//                     expected set for that path's variant, name for name and byte for byte.
//                     A header the variant omits must be absent. Exit 2 with no response or an
//                     empty header set, exit 1 on any mismatch.
//   --module FILE     read the header source from another file (the selftest feeds it a
//                     mutated copy); --site FILE / --staging FILE do the same for the configs.
//
// Exit codes follow AGENTS.md rule 7: 0 pass, 1 red, 2 cannot verify.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { request as httpsRequest } from 'node:https';
import { request as httpRequest } from 'node:http';

const HERE = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const argOf = (flag) => {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : null;
};
const MODULE = argOf('--module') || resolve(HERE, 'security-headers.mjs');
const CONFS = [
  { label: 'site', path: argOf('--site') || resolve(HERE, 'nginx-covex-site.conf') },
  { label: 'staging', path: argOf('--staging') || resolve(HERE, 'nginx-covex-staging.conf') },
];

const cannot = (msg) => {
  console.error(`CANNOT VERIFY: ${msg}`);
  process.exit(2);
};

if (!existsSync(MODULE)) cannot(`header source missing: ${MODULE}`);
const headers = await import(pathToFileURL(MODULE).href);
const managed = new Set(headers.MANAGED_HEADERS);

function renderLines(variant, indent) {
  return headers
    .headersFor(variant)
    .filter((h) => h.value !== null)
    .map((h) => {
      // nginx has no escape for a double quote inside a double-quoted string, and the
      // Reporting-Endpoints value carries them (csp="/api/csp-report"). Single-quote those,
      // which nginx accepts identically; a value containing both kinds would be a bug worth
      // failing on rather than guessing at.
      if (h.value.includes('"') && h.value.includes("'")) {
        throw new Error(`security-headers: ${h.name} carries both quote characters and cannot be rendered`);
      }
      const q = h.value.includes('"') ? "'" : '"';
      return `${indent}add_header ${h.name} ${q}${h.value}${q} always;`;
    });
}

/**
 * Rewrite one config's text. Returns {text, blocks} where blocks is the number of managed blocks
 * found; zero blocks is the caller's cue that this file is not a shape this renderer knows.
 */
export function render(text) {
  const lines = text.split('\n');
  const stack = []; // opener line indexes, innermost last
  const blockOf = new Map(); // line index of a managed add_header -> opener index
  const anyHeader = new Map(); // opener index -> line index of the block's first add_header
  const openers = new Map(); // opener index -> opener text
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    if (/^(server|location\b[^{]*|http|events|map\b[^{]*)\s*\{$/.test(line)) {
      stack.push(i);
      openers.set(i, line);
      continue;
    }
    if (line === '}') {
      stack.pop();
      continue;
    }
    const m = /^add_header\s+([A-Za-z0-9-]+)\s/.exec(line);
    if (!m || !stack.length) continue;
    const opener = stack[stack.length - 1];
    // A block that sets ANY header is a managed block, whether or not it sets one of ours:
    // nginx footgun 1 means a location with its own add_header inherits none of the server's,
    // so a block carrying only Cache-Control serves no security header at all. Managed lines
    // are replaced; the block's other headers stay where they are.
    if (!anyHeader.has(opener)) anyHeader.set(opener, i);
    if (managed.has(m[1])) blockOf.set(i, opener);
  }
  const byBlock = new Map();
  for (const [opener, firstAny] of anyHeader) byBlock.set(opener, { firstAny, managedIdxs: [] });
  for (const [lineIdx, opener] of blockOf) byBlock.get(opener).managedIdxs.push(lineIdx);
  const out = [];
  const skip = new Set(blockOf.keys());
  const insertAt = new Map();
  for (const [opener, { firstAny, managedIdxs }] of byBlock) {
    // The set goes where the block's first managed line was; a block that had none gets it
    // ahead of its first header, so the security set leads and the block's own headers follow.
    const first = managedIdxs.length ? Math.min(...managedIdxs) : firstAny;
    const indent = /^(\s*)/.exec(lines[first])[1];
    const variant = headers.variantForLocation(openers.get(opener) || '');
    insertAt.set(first, renderLines(variant, indent));
  }
  for (let i = 0; i < lines.length; i += 1) {
    if (insertAt.has(i)) out.push(...insertAt.get(i));
    if (skip.has(i)) continue;
    out.push(lines[i]);
  }
  return { text: out.join('\n'), blocks: byBlock.size };
}

function firstDifference(a, b) {
  const al = a.split('\n');
  const bl = b.split('\n');
  let i = 0;
  while (i < al.length && i < bl.length && al[i] === bl[i]) i += 1;
  return { line: i + 1, have: al[i] ?? '(end of file)', want: bl[i] ?? '(end of file)' };
}

async function probe(url) {
  const u = new URL(url);
  const isHttps = u.protocol === 'https:';
  const res = await new Promise((resolveP, reject) => {
    const req = (isHttps ? httpsRequest : httpRequest)(
      { host: u.hostname, port: u.port || (isHttps ? 443 : 80), path: u.pathname + u.search, method: 'GET', headers: { 'user-agent': 'covex-security-headers-probe' }, servername: u.hostname, timeout: 15000 },
      (r) => {
        r.resume();
        r.on('end', () => resolveP({ status: r.statusCode, headers: r.headers }));
      },
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  }).catch((e) => cannot(`${url} could not be reached (${e.message}), so nothing was inspected`));
  if (!res.headers || Object.keys(res.headers).length === 0) cannot(`${url} answered with no headers at all`);
  const variant = headers.variantForPath(u.pathname);
  const expected = headers.headersFor(variant);
  let failures = 0;
  let inspected = 0;
  console.log(`probed ${url} -> HTTP ${res.status} (variant ${variant})`);
  for (const { name, value } of expected) {
    inspected += 1;
    const got = res.headers[name.toLowerCase()];
    if (value === null) {
      if (got !== undefined) {
        failures += 1;
        console.error(`FAIL  ${name} is served ("${got}") but this variant omits it`);
      } else console.log(`ok    ${name} (absent, as this variant requires)`);
      continue;
    }
    if (got === undefined) {
      failures += 1;
      console.error(`FAIL  ${name} is missing from the response`);
    } else if (got !== value) {
      failures += 1;
      console.error(`FAIL  ${name} is "${got}" but the source says "${value}"`);
    } else console.log(`ok    ${name}`);
  }
  console.log(`inspected=${inspected} failures=${failures}`);
  process.exit(failures ? 1 : 0);
}

const probeUrl = argOf('--probe');
if (probeUrl) {
  await probe(probeUrl);
} else {
  const write = args.includes('--write');
  let failures = 0;
  let graded = 0;
  for (const conf of CONFS) {
    if (!existsSync(conf.path)) cannot(`${conf.label} config missing: ${conf.path}`);
    const text = readFileSync(conf.path, 'utf8');
    if (/\r/.test(text)) cannot(`${conf.path} carries CR bytes; the configs are pinned to LF and this renderer only writes LF`);
    const { text: rendered, blocks } = render(text);
    if (blocks === 0) cannot(`${conf.path} holds no block with a managed header, so there was nothing to render`);
    graded += blocks;
    if (write) {
      if (rendered !== text) {
        writeFileSync(conf.path, rendered);
        console.log(`wrote ${conf.path} (${blocks} managed block(s))`);
      } else console.log(`unchanged ${conf.path} (${blocks} managed block(s))`);
    } else if (rendered !== text) {
      failures += 1;
      const d = firstDifference(text, rendered);
      console.error(`HEADER PARITY RED: ${conf.path} does not carry the header set deploy/security-headers.mjs would write.`);
      console.error(`  first difference at line ${d.line}:`);
      console.error(`    on disk:   ${d.have.trim()}`);
      console.error(`    generated: ${d.want.trim()}`);
      console.error('  Fix: edit deploy/security-headers.mjs, run `node deploy/render-security-headers.mjs --write`, commit both.');
    } else console.log(`ok    ${conf.label}: ${blocks} managed block(s) match the source`);
  }
  if (!write && graded === 0) cannot('no managed block was graded anywhere');
  if (!write && failures) process.exit(1);
  if (!write) console.log(`HEADER PARITY: PASS (${graded} managed blocks across ${CONFS.length} configs)`);
  process.exit(0);
}
