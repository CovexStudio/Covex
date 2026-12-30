#!/usr/bin/env node
// check-platform-generic.mjs. The creator tools stay pure:
// no event specific code in Studio, no starter code, and no new per kind routes. Legacy code that
// still serves live instances is listed in scripts/legacy-quarantine.json, and that list may only
// shrink: a file may not gain kind mentions, a route may not be added, and an entry that is not in
// the frozen baseline below fails the check.
//
// Usage: node scripts/check-platform-generic.mjs [--snapshot]
// check-no-premade.mjs runs it on every publish.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hardcodedSource } from './source-boundary.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const src = join(root, 'src');

export const KIND_TERMS = /tic.?tac.?toe|tic_match|connect.?4|checkers|chess|raffle|price_event|pool_event|guess_cent|guess_pips|dead.?switch|deadman|predict|lottery|kasparov/gi;
const ROUTE_TERMS = /tic.?tac|tic_match|connect.?4|checkers|chess|raffle|price_event|pool_event|guess|dead.?switch|deadman|predict|lottery|games|event|market|pools|switch|vault|sealed|gift|agree|kasparov|\/c\//i;

// The Studio surface: every file that /build, /studio, /studio/publish and /studio/p load for creators.
const SURFACE_DIRS = [
  ['pages', /^(Sandbox|StudioWorkspace|StudioPublish)\.jsx$/],
  ['components', /^(Build\w*|Argent\w*|SilverTerminal|UiStudio|Studio\w*|TerminalBar|StarterSelect)\.jsx$/],
  ['lib/platform', /\.js$/],
  ['lib', /^(studioExamples|argentStudio)\.js$/],
  ['sites', /^(ProjectSite|GeneratedPage|ClaimRoute)\.jsx$/],
];
const SDK = join(root, 'public', 'site-sdk');

// Frozen when the gate was added (2026-12-04). New entries fail; entries may be removed.
const BASELINE_FILES = ['components/BuildDeploy.jsx', 'components/StudioAuthoring.jsx', 'components/StudioSmartTools.jsx'];
const BASELINE_ROUTES = ['/studio/games', '/studio/games/chess/:hash/:gtx', '/dev/chess-play', '/studio/games/:kind', '/studio/c/raffle', '/studio/c/raffle/:covenantId', '/c/chess/:hash/:gtx', '/studio/c/chess/:hash/:gtx', '/markets', '/markets/:id', '/pools', '/raffle', '/raffle-king', '/raffle/:id', '/vault', '/switch', '/sealed', '/gift', '/agree', '/predict', '/zk-market', '/zk-market/job/:id', '/chess', '/tictactoe', '/kaspa-chess-event', '/checkers', '/studio/c/:kind', '/studio/c/:kind/:covenantId', '/c/:kind', '/c/:kind/:covenantId'];

const hits = (text) => (text.match(KIND_TERMS) || []).length;

export function surfaceFiles() {
  const out = [];
  for (const [dir, re] of SURFACE_DIRS) {
    const d = join(src, dir);
    if (!existsSync(d)) continue;
    for (const name of readdirSync(d)) if (re.test(name)) out.push(`${dir}/${name}`);
  }
  return out.sort();
}

export function appRoutes(text) {
  return [...text.matchAll(/path="([^"]+)"/g)].map((m) => m[1]);
}

export function checkPlatformGeneric({ snapshot = false, exclusions = [] } = {}) {
  const q = JSON.parse(readFileSync(join(here, 'legacy-quarantine.json'), 'utf8'));
  const fq = q.frontend || {};
  const problems = [];
  const notes = [];
  const counts = {};
  for (const rel of surfaceFiles()) {
    const n = hits(readFileSync(join(src, rel), 'utf8'));
    if (n) counts[rel] = n;
  }
  if (existsSync(SDK)) for (const name of readdirSync(SDK)) if (name.endsWith('.js')) {
    const n = hits(readFileSync(join(SDK, name), 'utf8'));
    if (n) counts[`public/site-sdk/${name}`] = n;
  }
  const routes = appRoutes(readFileSync(join(src, 'App.jsx'), 'utf8')).filter((r) => ROUTE_TERMS.test(r));
  if (snapshot) return { counts, routes };

  const allowed = fq.files || {};
  for (const [rel, n] of Object.entries(counts)) {
    const max = allowed[rel]?.max_mentions;
    if (max == null) problems.push(`Studio file mentions an event kind ${n} times and is not in the quarantine: src/${rel}`);
    else if (n > max) problems.push(`quarantined Studio file gained kind mentions (${n} > ${max}): src/${rel}`);
    else if (n < max) notes.push(`src/${rel} now has ${n} kind mentions; lower max_mentions to ${n}`);
  }
  for (const rel of Object.keys(allowed)) {
    if (!BASELINE_FILES.includes(rel)) problems.push(`quarantine may only shrink, but it lists a new file: ${rel}`);
    if (!counts[rel]) notes.push(`src/${rel} no longer mentions a kind; drop it from the quarantine`);
  }
  const qr = fq.routes || [];
  for (const r of qr) if (!BASELINE_ROUTES.includes(r)) problems.push(`quarantine may only shrink, but it lists a new route: ${r}`);
  for (const r of routes) if (!qr.includes(r)) problems.push(`App.jsx has a kind shaped route outside the quarantine: ${r}`);
  for (const r of qr) if (!routes.includes(r)) notes.push(`route ${r} is gone; drop it from the quarantine`);

  // No starter code ships in Build.
  const ex = readFileSync(join(src, 'lib/studioExamples.js'), 'utf8');
  if (!/export const STUDIO_EXAMPLES = Object\.freeze\(\[\]\);/.test(ex)) problems.push('Build ships starter code again: STUDIO_EXAMPLES must stay empty');
  const ar = readFileSync(join(src, 'lib/argentStudio.js'), 'utf8');
  if (!/export const ARGENT_EXAMPLES = Object\.freeze\(\[\]\);/.test(ar)) problems.push('Build ships starter code again: ARGENT_EXAMPLES must stay empty');
  // No ties to any outside data service: the creator declares every signer.
  const boundary = surfaceFiles();
  for (const dir of ['lib/observations', 'components/observations', 'pages/studio-ide']) {
    if (existsSync(join(src, dir))) {
      for (const name of readdirSync(join(src, dir))) {
        if (/\.jsx?$/.test(name)) boundary.push(join(dir, name));
      }
    }
  }
  for (const rel of boundary) {
    if (hardcodedSource(readFileSync(join(src, rel), 'utf8'), exclusions)) problems.push('Studio includes a preconfigured external source');
  }
  if (existsSync(SDK)) for (const name of readdirSync(SDK)) if (hardcodedSource(readFileSync(join(SDK, name), 'utf8'), exclusions)) problems.push('The SDK includes a preconfigured external source');
  // No contract source baked into the Studio surface or the creator platform.
  for (const rel of surfaceFiles()) {
    if (/pragma silverscript|^\s*contract\s+\w+\s*\(/m.test(readFileSync(join(src, rel), 'utf8'))) problems.push(`Studio file carries contract source: src/${rel}`);
  }
  return { problems, notes, files: Object.keys(counts).length, routes: routes.length };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (process.argv.includes('--snapshot')) { console.log(JSON.stringify(checkPlatformGeneric({ snapshot: true }), null, 2)); process.exit(0); }
  const r = checkPlatformGeneric();
  for (const n of r.notes) console.log(`check-platform-generic: note: ${n}`);
  if (r.problems.length) { console.error(`check-platform-generic: ${r.problems.length} problem(s)\n  ${r.problems.join('\n  ')}`); process.exit(1); }
  console.log(`check-platform-generic: ok (${r.files} quarantined Studio files, ${r.routes} legacy routes)`);
}
