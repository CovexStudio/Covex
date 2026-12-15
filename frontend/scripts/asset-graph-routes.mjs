#!/usr/bin/env node
// asset-graph-routes.mjs - the ONE reader of the router's route list.
//
// The browser asset-graph measurement (measure-asset-graph.mjs) must cover EVERY route the
// router registers, and the drift gate (scripts/check-asset-graph-drift.sh) must be able to
// prove that it did. Both therefore need "the routes the router has", and if each derived
// that list its own way they could disagree by construction: the generator measures the
// routes it thinks exist, the gate compares against the routes it thinks exist, and a route
// falling between the two readings is graded by nobody. So the reading lives here, once,
// and is derived from src/App.jsx itself: nothing in this file, the generator, or the gate
// carries a route path as a literal. (The gate's canary scan enforces that the generator
// does not; see the gate header for the exact rule.)
//
// What is read: every `<Route path="...">` inside src/App.jsx. Each entry records
//   path       the path string exactly as the router declares it, parameters and the
//              catch-all star included (never quoted here: the gate's canary scan forbids any
//              measured route path as a literal in this file, comments included)
//   redirect   the `<Navigate to="...">` target when the element is a redirect, else null
//   gated_by   the boolean expression guarding the Route (`{composerEnabled() && <Route ...`),
//              else null. A gated route is still a route: when its flag is off the path
//              falls through to the catch-all, and the measurement visits it either way so
//              the document says what the site serves there.
//
// NON-VACUITY. A reading that finds zero routes is not "no routes", it is a broken reader
// (the router moved, the attribute quoting changed), and per AGENTS.md rule 7 that is a
// refusal (exit 2 from the CLI, a thrown error from the API), never an empty list.
//
// CLI:  node scripts/asset-graph-routes.mjs [--root <repo root>]   (prints JSON, one route per line)

import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

/** Repo-root-relative location of the router. One place, so a move is one edit. */
export const ROUTER_FILE = join('frontend', 'src', 'App.jsx');

/**
 * Extract the route list from the router source text.
 * @param {string} src the contents of src/App.jsx
 * @returns {Array<{path: string, redirect: string|null, gated_by: string|null}>}
 */
export function extractRoutes(src) {
  const routes = [];
  // One <Route ...> element per match, attributes in any order. The element may span lines.
  const re = /<Route\b([^>]*?)\/?>/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    const attrs = m[1];
    const pathMatch = /\bpath=(?:"([^"]*)"|'([^']*)')/.exec(attrs);
    if (!pathMatch) continue; // an index or layout route carries no path; none exist today
    const path = pathMatch[1] ?? pathMatch[2];
    const nav = /<Navigate\b[^>]*\bto=(?:"([^"]*)"|'([^']*)')/.exec(attrs);
    const redirect = nav ? (nav[1] ?? nav[2]) : null;
    // A guard is the JSX expression immediately before this element on the same line:
    // `{flag() && <Route`. Look back from the match start to the previous newline.
    const lineStart = src.lastIndexOf('\n', m.index) + 1;
    const before = src.slice(lineStart, m.index);
    const guard = /\{\s*(.+?)\s*&&\s*$/.exec(before);
    routes.push({ path, redirect, gated_by: guard ? guard[1] : null });
  }
  if (routes.length === 0) {
    throw new Error('asset-graph-routes: zero <Route path=...> entries found; the reader is broken, not the router');
  }
  const seen = new Set();
  for (const r of routes) {
    if (seen.has(r.path)) throw new Error(`asset-graph-routes: duplicate route path ${r.path}`);
    seen.add(r.path);
  }
  return routes;
}

/**
 * Read the router from a repo root and extract its routes.
 * @param {string} root absolute path of the repository root
 */
export function readRouterRoutes(root) {
  const file = resolve(root, ROUTER_FILE);
  if (!existsSync(file)) {
    throw new Error(`asset-graph-routes: router not found at ${file}`);
  }
  return extractRoutes(readFileSync(file, 'utf8'));
}

// ---- CLI ---------------------------------------------------------------------------------
// Only when node was started ON this file. Under `node -e`, argv[1] is the first argument of
// the snippet, and a snippet that imports this module while passing its path as that argument
// would otherwise run this branch, print the real router's routes and exit before the snippet
// ever ran (the gate's selftest found exactly that).
const evalMode = process.execArgv.some((a) => a === '-e' || a === '--eval' || a === '-p' || a === '--print');
const invokedDirectly = !evalMode && process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  const args = process.argv.slice(2);
  const rootIdx = args.indexOf('--root');
  const root = rootIdx >= 0 ? resolve(args[rootIdx + 1]) : resolve(HERE, '..', '..');
  try {
    const routes = readRouterRoutes(root);
    for (const r of routes) process.stdout.write(JSON.stringify(r) + '\n');
    process.exit(0);
  } catch (e) {
    process.stderr.write(`CANNOT VERIFY: ${e && e.message ? e.message : String(e)}\n`);
    process.exit(2);
  }
}
