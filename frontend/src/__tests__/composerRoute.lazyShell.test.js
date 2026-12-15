import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve, relative } from 'node:path';

// PERF + KILL-SWITCH pin for the composer route (plan I1):
//   1. /composer stays behind the fail-closed composerEnabled() flag helper
//      (VITE_COVEX_COMPOSER; see lib/composer/composer.flag.test.js). A flag-off
//      visit renders a one-line explanation and does not mount the composer.
//      App.jsx renders NO nav link to it, so a default build exposes nothing.
//   2. pages/Composer.jsx stays behind React.lazy. The shared redeem builder is
//      intentionally eager because the live deploy verifier rebuilds every offered
//      funding script locally before money moves. Editor-only modules stay lazy.
//
// The closure walker below is intentionally duplicated from
// eagerEntryGraph.lazyChess.test.js (test files export nothing; sharing a
// helper module would couple the two pins).

const HERE = dirname(fileURLToPath(import.meta.url)); // src/__tests__
const SRC_ROOT = resolve(HERE, '..'); // src
const ENTRY = join(SRC_ROOT, 'main.jsx');

// Static `import ... from 'spec'`, `export ... from 'spec'` and bare
// side-effect `import 'spec'`. Dynamic import('spec') is deliberately NOT
// matched: dynamic imports are the lazy boundary, not a leak.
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
  const spec = rawSpec.replace(/\?.*$/, '');
  let base;
  if (spec.startsWith('./') || spec.startsWith('../')) base = resolve(fromDir, spec);
  else if (spec.startsWith('@/')) base = resolve(SRC_ROOT, spec.slice(2));
  else return null;
  if (/\.(css|svg|png|jpe?g|gif|webp|json|wasm|bin)$/i.test(base)) return null;
  const candidates = [base];
  for (const ext of EXTS) candidates.push(base + ext);
  for (const ext of EXTS) candidates.push(join(base, 'index' + ext));
  for (const c of candidates) {
    if (/\.(js|jsx|ts|tsx)$/.test(c) && existsSync(c)) return c;
  }
  return null;
}

function eagerClosure() {
  const files = new Set();
  const queue = [ENTRY];
  while (queue.length > 0) {
    const file = queue.pop();
    if (files.has(file)) continue;
    files.add(file);
    const source = readFileSync(file, 'utf8');
    for (const spec of staticSpecifiers(source)) {
      const local = resolveLocal(dirname(file), spec);
      if (local && !files.has(local)) queue.push(local);
    }
  }
  return files;
}

const rel = (f) => relative(SRC_ROOT, f).replace(/\\/g, '/');
const files = eagerClosure();
const names = new Set([...files].map(rel));
const appSrc = readFileSync(join(SRC_ROOT, 'App.jsx'), 'utf8');

describe('composer route: fail-closed flag gate + lazy chunk (I1)', () => {
  it('sanity: the walker actually walks the shell and the flag helper is eager (non-vacuous oracle)', () => {
    // If the resolver breaks, every exclusion below passes vacuously. Pin
    // known-eager members, a floor, and the flag helper itself: the helper
    // MUST be eager or the conditional route registration cannot run.
    expect(names).toContain('main.jsx');
    expect(names).toContain('App.jsx');
    expect(names).toContain('pages/Explorer.jsx');
    expect(names).not.toContain('pages/Composer.jsx');
    expect(files.size).toBeGreaterThanOrEqual(20);
  });

  it('the flag helper is dependency-free (no static imports, so the eager graph gains nothing)', () => {
    const flagSrc = readFileSync(join(SRC_ROOT, 'lib', 'composer', 'flag.js'), 'utf8');
    expect(staticSpecifiers(flagSrc)).toEqual([]);
  });

  it('the Composer page and editor-only engine modules stay OUT of the eager closure', () => {
    const mustStayLazy = [
      'pages/Composer.jsx',
      'lib/composer/tree.js',
      'lib/composer/validate.js',
      'lib/composer/describe.js',
      'lib/composer/satisfier.js',
    ];
    const leaked = mustStayLazy.filter((f) => names.has(f));
    expect(leaked, `composer modules reached statically from main.jsx: ${leaked.join(', ')}`).toEqual([]);
  });

  it('App.jsx does not mount the composer page', () => {
    expect(appSrc).not.toMatch(/lazy\(\(\) => import\('\.\/pages\/Composer'\)\)/);
    expect(appSrc).not.toMatch(/import\s+[^;]*from\s+['"]\.\/pages\/Composer['"]/);
  });

  it('App.jsx registers one /composer route and sends it to Studio', () => {
    expect(appSrc.match(/path="\/composer"/g) || []).toHaveLength(1);
    expect(appSrc).toContain('path="/composer"');
    expect(appSrc).toContain('Navigate to="/studio"');
    expect(appSrc).not.toMatch(/\{composerEnabled\(\)\s*&&\s*\(?\s*<Route\s+path="\/composer"/);
  });

  it('App.jsx renders no nav or footer link to /composer (no exposure while experimental)', () => {
    expect(appSrc).not.toContain("to=\"/composer\"");
    expect(appSrc).not.toContain("'/composer'");
  });
});
