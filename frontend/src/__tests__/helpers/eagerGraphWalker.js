// Static eager-import-closure walker, shared by the runtime smoke oracle.
//
// This REPLICATES the walker pinned in src/__tests__/eagerEntryGraph.lazyChess.test.js
// (importing a *.test.* file from another test would re-register its suites,
// so the logic is duplicated here on purpose; both walkers pin the same
// closure, and eagerSmoke.render.test.jsx cross-checks the result against
// known-eager members so drift in either copy goes red).
//
// Semantics (identical to the source test):
//   - static `import ... from`, `export ... from`, and bare `import 'spec'`
//     edges count; dynamic import('spec') is the lazy boundary and does NOT.
//   - '@/' resolves to src/; css/svg/asset specifiers are skipped;
//     bare package specifiers are recorded as package edges.

import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve, relative } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url)); // src/__tests__/helpers
export const SRC_ROOT = resolve(HERE, '..', '..'); // src
export const ENTRY = join(SRC_ROOT, 'main.jsx');

function staticSpecifiers(source) {
  const specs = [];
  const fromRe = /(?:^|\n)[ \t]*(?:import|export)\b[^;'"]*?\bfrom[ \t\n]*['"]([^'"\n]+)['"]/g;
  const bareRe = /(?:^|\n)[ \t]*import[ \t]*['"]([^'"\n]+)['"]/g;
  for (const re of [fromRe, bareRe]) {
    let m;
    while ((m = re.exec(source)) !== null) specs.push(m[1]);
  }
  return specs;
}

const EXTS = ['.js', '.jsx', '.ts', '.tsx'];
function resolveLocal(fromDir, rawSpec) {
  const spec = rawSpec.replace(/\?.*$/, ''); // strip ?url / ?raw queries
  let base;
  if (spec.startsWith('./') || spec.startsWith('../')) base = resolve(fromDir, spec);
  else if (spec.startsWith('@/')) base = resolve(SRC_ROOT, spec.slice(2));
  else return null; // bare package specifier
  if (/\.(css|svg|png|jpe?g|gif|webp|json|wasm|bin)$/i.test(base)) return null;
  const candidates = [base];
  for (const ext of EXTS) candidates.push(base + ext);
  for (const ext of EXTS) candidates.push(join(base, 'index' + ext));
  for (const c of candidates) {
    if (/\.(js|jsx|ts|tsx)$/.test(c) && existsSync(c)) return c;
  }
  return null;
}

export const relFromSrc = (f) => relative(SRC_ROOT, f).replace(/\\/g, '/');

// BFS the static import closure from main.jsx. Returns the set of local
// files (absolute paths) and every (file -> bare package specifier) edge.
export function eagerClosure(entry = ENTRY) {
  const files = new Set();
  const packageEdges = [];
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.pop();
    if (files.has(file)) continue;
    files.add(file);
    const source = readFileSync(file, 'utf8');
    for (const spec of staticSpecifiers(source)) {
      const local = resolveLocal(dirname(file), spec);
      if (local) {
        if (!files.has(local)) queue.push(local);
      } else if (!spec.startsWith('.') && !spec.startsWith('@/')) {
        packageEdges.push({ file, spec });
      }
    }
  }
  return { files, packageEdges };
}
