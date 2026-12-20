import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve, relative } from 'node:path';

// Heavy game and market dependency boundary.
//
// Chess and the market detail page are live routes. Their large dependencies must
// stay behind dynamic imports so the homepage does not pay for them.
//
//   1. the eager-graph walker is non-vacuous (it really walks the shell), and
//   2. no chess dependency enters the EAGER closure, and
//   3. App.jsx keeps the heavy live routes behind React.lazy dynamic imports.
//
// The packages themselves are still listed in package.json (dependency removal
// is a separate, deliberate act); this test guarantees no shipped code pulls them.

const HERE = dirname(fileURLToPath(import.meta.url)); // src/__tests__
const SRC_ROOT = resolve(HERE, '..'); // src
const ENTRY = join(SRC_ROOT, 'main.jsx');

// Static `import... from 'spec'`, `export... from 'spec'` (re-export edges
// count), and bare side-effect `import 'spec'`. Dynamic import('spec') is
// deliberately NOT matched by the eager walker: dynamic imports are the lazy
// boundary, not a leak. Anchored at line starts so commented-out examples inside
// block comments or strings do not create phantom edges.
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

// Resolve a relative or '@/' alias specifier to a real source file under src/.
// Returns null for package specifiers and non-JS assets (css/svg/images/?url).
const EXTS = ['.js', '.jsx', '.ts', '.tsx'];
function resolveLocal(fromDir, rawSpec) {
  const spec = rawSpec.replace(/\?.*$/, ''); // strip ?url / ?raw queries
  let base;
  if (spec.startsWith('./') || spec.startsWith('../')) base = resolve(fromDir, spec);
  else if (spec.startsWith('@/')) base = resolve(SRC_ROOT, spec.slice(2));
  else return null; // bare package specifier - handled separately
  if (/\.(css|svg|png|jpe?g|gif|webp|json|wasm|bin)$/i.test(base)) return null;
  const candidates = [base];
  for (const ext of EXTS) candidates.push(base + ext);
  for (const ext of EXTS) candidates.push(join(base, 'index' + ext));
  for (const c of candidates) {
    if (/\.(js|jsx|ts|tsx)$/.test(c) && existsSync(c)) return c;
  }
  return null;
}

// BFS the static import closure from the entry.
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

// Every source file under src/, excluding tests: this is the "shipped code" set.
function allShippedSources() {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) {
        if (name === '__tests__') continue;
        walk(full);
        continue;
      }
      if (!/\.(js|jsx|ts|tsx)$/.test(name)) continue;
      if (/\.test\.(js|jsx|ts|tsx)$/.test(name)) continue;
      out.push(full);
    }
  };
  walk(SRC_ROOT);
  return out;
}

const rel = (f) => relative(SRC_ROOT, f).replace(/\\/g, '/');
const files = eagerClosure();
const shipped = allShippedSources();

describe('eager entry graph walker stays non-vacuous', () => {
  it('sanity: the walker actually walks the shell', () => {
    // If the resolver breaks, the closure collapses and every other assertion
    // here would pass vacuously. Pin known-eager members and a floor.
    const names = [...files].map(rel);
    expect(names).toContain('main.jsx');
    expect(names).toContain('App.jsx');
    expect(names).toContain('pages/Explorer.jsx');
    expect(names).toContain('components/WalletContext.jsx');
    expect(files.size).toBeGreaterThanOrEqual(20);
  });

  it('sanity: the shipped-source sweep really enumerates src/', () => {
    const names = shipped.map(rel);
    expect(names).toContain('App.jsx');
    expect(names).toContain('components/CovexTerminal.jsx');
    expect(names).toContain('pages/CovenantInteractive.jsx');
    expect(shipped.length).toBeGreaterThan(100);
  });
});

describe('the game and market surfaces stay out of the eager frontend', () => {
  it('no eager module statically imports chess.js or react-chessboard', () => {
    const offenders = [];
    for (const file of files) {
      for (const spec of staticSpecifiers(readFileSync(file, 'utf8'))) {
        if (
          spec === 'chess.js' || spec.startsWith('chess.js/') ||
          spec === 'react-chessboard' || spec.startsWith('react-chessboard/')
        ) {
          offenders.push(`${rel(file)} -> ${spec}`);
        }
      }
    }
    expect(offenders, `chess dependency re-entered the frontend: ${offenders.join(', ')}`).toEqual([]);
  });

  it('no shipped module imports a deleted game module by path', () => {
    // The MVP cut deleted these. An import of any of them would not even build,
    // but pinning them here names the invariant so a revert is caught by intent,
    // not by a confusing resolver error.
    const DELETED = [
      'FullScreenChess', 'FullScreenPoker', 'FullScreenBlackjack', 'FullScreenCheckers',
      'FullScreenConnect4', 'FullScreenTicTacToe', 'FullScreenReversi', 'FullScreenRPS',
      'GamePotPanel', 'GamePreview', 'GameThemeConfig', 'ChessPreviewConfig', 'SeatButton',
      'ZkProvableBadge', 'ProveItYourselfKit', 'ReceiptAttach', 'ZkSettleDisclosure',
      'playableGames', 'gamePot', 'gameTheme', 'pokerTheme', 'blackjackTheme', 'chessTheme',
      'checkersTheme', 'connect4Theme', 'reversiTheme', 'markGameTheme', 'chessTimeControl',
      'useGameSync', 'proveItYourselfKit', 'receiptAttach',
    ];
    const offenders = [];
    for (const file of shipped) {
      for (const spec of staticSpecifiers(readFileSync(file, 'utf8'))) {
        if (!spec.startsWith('.') && !spec.startsWith('@/')) continue;
        const tail = spec.replace(/\.(js|jsx|ts|tsx)$/, '');
        if (DELETED.some((d) => tail === d || tail.endsWith(`/${d}`))) {
          offenders.push(`${rel(file)} -> ${spec}`);
        }
      }
    }
    expect(offenders, `deferred module re-imported: ${offenders.join(', ')}`).toEqual([]);
  });

  it('the deleted deferred modules are really gone from disk', () => {
    // Non-vacuity guard for the sweep above: if these files came back, the import
    // check could pass while the surface is live again behind a lazy boundary.
    const GONE = [
      'components/FullScreenChess.jsx',
      'components/GamePotPanel.jsx',
      'components/GamePreview.jsx',
      'lib/playableGames.js',
      'lib/gamePot.js',
      'hooks/useGameSync.js',
    ];
    const present = GONE.filter((f) => existsSync(join(SRC_ROOT, f)));
    expect(present, `deferred module reappeared on disk: ${present.join(', ')}`).toEqual([]);
  });
});

describe('App.jsx keeps the heavy routes behind React.lazy dynamic imports', () => {
  it('CovenantInteractive and Sandbox are lazy route chunks; pre-made pages are not mounted (t42u)', () => {
    const appSrc = readFileSync(join(SRC_ROOT, 'App.jsx'), 'utf8');
    expect(appSrc).toMatch(/lazy\(\(\) => import\('\.\/pages\/CovenantInteractive'\)\)/);
    expect(appSrc).toContain("lazy(() => import('./pages/studio-ide/StudioLanding.jsx'))");
    const landing = readFileSync(join(SRC_ROOT, 'pages/studio-ide/StudioLanding.jsx'), 'utf8');
    expect(landing).toContain("lazy(() => import('../SourceDesk.jsx'))");
    expect(appSrc).not.toMatch(/import\('\.\/pages\/Chess'\)/);
    expect(appSrc).not.toMatch(/import\('\.\/pages\/Markets'\)/);
  });

  it('the lazy-only page modules stay OUT of the eager closure', () => {
    const names = new Set([...files].map(rel));
    const mustStayLazy = [
      'pages/CovenantInteractive.jsx',
      'components/CovexTerminal.jsx',
      'pages/SourceDesk.jsx', 'pages/studio-ide/StudioLanding.jsx', 'pages/Sandbox.jsx', // the Build page: SilverTerminal + BuildDeploy + the compile path
      'pages/Chess.jsx',
      'pages/Markets.jsx',
      'pages/ZkStudio.jsx', // statically imports CovexTerminal exports
    ];
    const leaked = mustStayLazy.filter((f) => names.has(f));
    expect(leaked, `lazy-only modules reached statically from main.jsx: ${leaked.join(', ')}`).toEqual([]);
  });
});
