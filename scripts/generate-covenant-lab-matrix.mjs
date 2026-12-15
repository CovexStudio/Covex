#!/usr/bin/env node
// generate-covenant-lab-matrix.mjs - phase 0 of the Covenant Lab plan.
//
// Generates docs/covenant-lab/coverage-matrix.md FROM THE CODEBASE: every covenant test the
// project performs anywhere (engine tests, ignored network tests, e2e journeys, the owner-run
// box-kit steps) and every wallet operation, each marked doable-on-website today yes or no,
// with the file and route that proves the answer.
//
// WHY A GENERATOR AND NOT A DOCUMENT. A hand-written matrix rots the day after it is written
// and nothing notices. This script SCANS the sources of truth (registered routes, test names,
// e2e spec files, the wallet context) and then REFUSES to emit:
//   - exit 2 when a scan source is missing or a scan comes back empty (a matrix built from
//     nothing must not look like a matrix - the cannot-verify rule, AGENTS.md rule 7);
//   - exit 1 when any row's proof does not exist (a file that is not on disk, or a route that
//     is not in the scanned route set). A proof that cannot be checked is not a proof.
//
// The CLASSIFICATION table below (which row is website-doable) is authored, reviewable
// judgment - but every claim in it is pinned to a proof the script verifies, so a renamed
// file, a deleted route, or a retired spec turns the matrix red instead of stale.
//
// Usage: node scripts/generate-covenant-lab-matrix.mjs [--root <repo-root>] [--out <file>]
import { readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync } from 'node:fs';
import { execSync } from 'node:child_process';
import path from 'node:path';

const args = process.argv.slice(2);
const argOf = (flag, dflt) => {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const ROOT = path.resolve(argOf('--root', '.'));
const OUT = argOf('--out', path.join(ROOT, 'docs', 'covenant-lab', 'coverage-matrix.md'));

const die = (code, msg) => { console.error(msg); process.exit(code); };
const read = (rel) => {
  const p = path.join(ROOT, rel);
  if (!existsSync(p)) die(2, `CANNOT VERIFY: scan source missing: ${rel}`);
  return readFileSync(p, 'utf8');
};

// ── Scan 1: registered backend routes ─────────────────────────────────────────────────────────
const routeFiles = ['backend/src/main.rs', 'backend/src/covenant_builder.rs'];
const routes = new Set();
for (const f of routeFiles) {
  const src = read(f);
  for (const m of src.matchAll(/\.route\(\s*"([^"]+)"/g)) routes.add(m[1]);
}
if (routes.size === 0) die(2, 'CANNOT VERIFY: zero routes scanned - the route parser grades nothing');

// ── Scan 2: engine-corpus and ignored tests in the backend ───────────────────────────────────
const builderSrc = read('backend/src/covenant_builder.rs');
const engineTestNames = [...builderSrc.matchAll(/fn ([a-z0-9_]+)\(/g)]
  .map((m) => m[1])
  .filter((n) => /(accept|reject|round_trip|forged|engine)/.test(n));
if (engineTestNames.length === 0) die(2, 'CANNOT VERIFY: zero engine-corpus tests matched');
const ignoredTests = [];
for (const f of ['backend/src/covenant_builder.rs', 'backend/src/external_crosscheck.rs']) {
  const src = read(f);
  for (const m of src.matchAll(/#\[ignore[^\]]*\]\s*(?:#\[[^\]]+\]\s*)*(?:async\s+)?fn ([a-z0-9_]+)/g)) {
    ignoredTests.push({ name: m[1], file: f });
  }
}

// ── Scan 3: e2e journeys ──────────────────────────────────────────────────────────────────────
const e2eDir = path.join(ROOT, 'frontend', 'e2e');
if (!existsSync(e2eDir)) die(2, 'CANNOT VERIFY: frontend/e2e missing');
const specs = [];
const walk = (d) => {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.name.endsWith('.spec.js')) specs.push(path.relative(ROOT, p).replace(/\\/g, '/'));
  }
};
walk(e2eDir);
if (specs.length === 0) die(2, 'CANNOT VERIFY: zero e2e specs found');

// ── Scan 4: wallet operations actually present in the wallet context ─────────────────────────
const walletSrc = read('frontend/src/components/WalletContext.jsx');
const WALLET_OPS = [
  'connectWallet', 'disconnectWallet', 'signMessage', 'signCovenantDeploy',
  'sendKaspa', 'signPskt', 'signTx', 'switchNetwork', 'refreshAnyBalance',
];
const walletOps = WALLET_OPS.filter((op) => walletSrc.includes(op));
if (walletOps.length === 0) die(2, 'CANNOT VERIFY: zero wallet operations matched in WalletContext');

// ── Classification: the authored judgment, every claim pinned to a checkable proof ───────────
// website: 'yes' | 'no' | 'refused-by-design' (the site says no honestly, which is a feature)
// proof:   { file } must exist on disk; { route } must be in the scanned route set.
const ROWS = [
  // -- covenant tests ---------------------------------------------------------------------------
  { group: 'Covenant test', item: 'Compile DSL or SilverScript source', website: 'yes',
    proof: { route: '/compile', file: 'frontend/src/components/SilverTerminal.jsx' } },
  { group: 'Covenant test', item: 'Disassemble any on-chain script (opcode view)', website: 'yes',
    proof: { route: '/script/disassemble', file: 'frontend/src/components/CovenantDecoder.jsx' } },
  { group: 'Covenant test', item: 'Decompile a redeem script (kind, params, spend branches)', website: 'yes',
    proof: { route: '/script/decompile', file: 'frontend/src/components/CovenantDecoder.jsx' } },
  { group: 'Covenant test', item: 'Simulate a spend and read ACCEPT with a reason', website: 'no',
    note: 'engine verdicts exist only inside cargo test today; the Lab plan phase 1 exposes them',
    proof: { file: 'backend/src/covenant_builder.rs' } },
  { group: 'Covenant test', item: 'Simulate a forged witness and read REJECT with a reason', website: 'no',
    note: 'same limit: the accept-and-reject discipline is not yet a public surface',
    proof: { file: 'backend/src/covenant_builder.rs' } },
  { group: 'Covenant test', item: 'KIP-16 opcode scripts judged honestly (NOT_SIMULATABLE)', website: 'no',
    note: 'vendored engine 0.15.0 predates the Toccata opcodes; a version limit, never a verdict',
    proof: { file: 'backend/Cargo.toml' } },
  { group: 'Covenant test', item: 'Corpus check: indexed redeem scripts vs engine + classifier', website: 'no',
    note: 'designed, not built; Lab plan phase 4', proof: { file: 'backend/src/covenant_builder.rs' } },
  { group: 'Covenant test', item: 'Deploy a mainnet-capable kind non-custodially (single-key, hashlock, CLTV, CSV)', website: 'yes',
    proof: { route: '/covenant/p2sh/prepare-deploy', file: 'frontend/src/components/BuildDeploy.jsx' } },
  { group: 'Covenant test', item: 'Deploy a gated kind (resolver-attested, timedecay)', website: 'refused-by-design',
    note: 'refused with the reason stated; the refusal is the honest surface',
    proof: { route: '/covenant/p2sh/prepare-deploy', file: 'frontend/src/lib/multiparty/deployGating.js' } },
  { group: 'Covenant test', item: 'Claim or redeem a covenant from the site', website: 'yes',
    proof: { route: '/covenant/p2sh/submit-signed', file: 'frontend/src/pages/EnforcedDeploy.jsx' } },
  { group: 'Covenant test', item: 'Recover a covenant with Covex up (lookup + kit)', website: 'yes',
    proof: { file: 'frontend/src/pages/Recover.jsx' } },
  { group: 'Covenant test', item: 'Recover with Covex gone (offline single-file tool)', website: 'yes',
    note: 'the shipped single file is a build output git never tracks (.gitignore forbids committing it); the committed proof is the template its builder inlines, gate-proven by check:cold-tool',
    proof: { file: 'frontend/tools/cold-recovery/covex-cold-recovery.template.html' } },
  { group: 'Covenant test', item: 'See a fresh deploy appear in the index', website: 'yes',
    proof: { route: '/covenants', file: 'frontend/src/pages/Explorer.jsx' } },
  // -- wallet operations (rows generated from scan 4 below) -------------------------------------
  // -- box kit (owner-run release oracle; the consensus-level proof) ----------------------------
  { group: 'Box kit', item: 'Mainnet round-trip: fund a covenant from a wallet', website: 'yes',
    note: 'the deploy path covers the funding leg', proof: { file: 'frontend/src/components/BuildDeploy.jsx' } },
  { group: 'Box kit', item: 'Forged claim REJECTED at consensus (not just in the engine)', website: 'no',
    note: 'owner-run, manual, receipt kept; stays the release oracle by design',
    proof: { file: 'frontend/e2e/local/value-movement.owner-only.spec.js' } },
  { group: 'Box kit', item: 'True claim ACCEPTED at consensus, receipt archived', website: 'no',
    note: 'same: owner-run manual proof; Lab plan phase 5 does it from the website exactly once',
    proof: { file: 'frontend/e2e/local/value-movement.owner-only.spec.js' } },
];

const WALLET_ROWS = {
  connectWallet: { website: 'yes', note: 'extension picker + in-browser key' },
  disconnectWallet: { website: 'yes' },
  signMessage: { website: 'yes', note: 'creator authentication for covenant pages' },
  signCovenantDeploy: { website: 'yes', note: 'per-input covenant deploy signatures' },
  sendKaspa: { website: 'yes', note: 'tier payment to the public treasury' },
  signPskt: { website: 'yes', note: 'the KasWare-family signing call the deploy path drives' },
  signTx: { website: 'yes', note: 'the Kastle-family signing call' },
  switchNetwork: { website: 'yes' },
  refreshAnyBalance: { website: 'yes' },
};
for (const op of walletOps) {
  const meta = WALLET_ROWS[op] || { website: 'no', note: 'present in the context, not classified' };
  ROWS.push({ group: 'Wallet operation', item: op, website: meta.website, note: meta.note,
    proof: { file: 'frontend/src/components/WalletContext.jsx' } });
}

// e2e journeys: each spec is a website-path proof by construction.
for (const s of specs) {
  ROWS.push({ group: 'e2e journey', item: path.basename(s, '.spec.js'), website: 'yes',
    note: s.includes('owner-only') ? 'owner-run only' : (s.includes('selftest') ? 'proves the guard can go red' : undefined),
    proof: { file: s } });
}
// Engine tests: each named corpus test is a row, website 'no' until phase 1 ships.
for (const t of engineTestNames) {
  ROWS.push({ group: 'Engine test', item: t, website: 'no',
    note: 'cargo-test only today', proof: { file: 'backend/src/covenant_builder.rs' } });
}
for (const t of ignoredTests) {
  ROWS.push({ group: 'Ignored network test', item: t.name, website: 'no',
    note: 'ignored by design: needs the live network', proof: { file: t.file } });
}

// ── Scan 5: the on-chain covenant kit in covenant/ ───────────────────────────────────────────
// The phase 0 deliverable names four categories of covenant test, and "box kit steps" is one of
// them. This scan exists because the matrix was generated ONCE without it and did not notice:
// the mainnet kit landed in covenant/ (about 1,855 lines of on-chain tests across three Rust
// files plus three shell steps) and the row count did not move, because nothing here read that
// directory. That is AGENTS.md rule 6(a) exactly, a gate whose input is pre-filtered by its own
// caller, and the fix is not just to add the rows but to make their ABSENCE red.
//
// So: if covenant/ exists and carries test functions, they become rows. If it exists and this
// scan finds nothing in it, that is a scan that has stopped matching and the generator refuses
// to emit rather than quietly shrinking the matrix.
//
// The kit is a REQUIRED scan source, exactly like backend/src/main.rs, and that is deliberate.
// The first version of this scan skipped silently when covenant/ was not found, on the theory
// that a checkout without the kit is a fine thing. Its own selftest then pointed the scan at an
// unreachable path and watched the matrix drop from 68 rows to 49 and still exit 0. A matrix
// that can quietly lose 19 rows because a directory moved is worse than no matrix, because the
// row count is the thing a reader trusts. So a missing kit is CANNOT VERIFY, never a smaller
// matrix.
const kitDir = path.join(ROOT, 'covenant');
const kitRows = [];
{
  if (!existsSync(kitDir)) die(2, 'CANNOT VERIFY: scan source missing: covenant/ (the on-chain kit). A matrix without the box-kit rows is not a smaller matrix, it is a wrong one.');
  // Derive the repo-relative prefix from kitDir rather than hardcoding 'covenant/'. The two are
  // the same thing in a normal checkout, which is exactly why hardcoding it survived a green run
  // and then broke the moment the selftest pointed kitDir elsewhere: every file was read from
  // <ROOT>/covenant/ regardless of where the scan was actually looking. A scan that ignores its
  // own input directory is not a scan.
  const kitPrefix = path.relative(ROOT, kitDir).replace(/\\/g, '/');
  const kitFiles = readdirSync(kitDir, { withFileTypes: true })
    .filter((e) => e.isFile() && /\.(rs|sh)$/.test(e.name))
    .map((e) => e.name)
    .sort();
  if (kitFiles.length === 0) {
    die(2, `CANNOT VERIFY: ${kitPrefix}/ exists but holds no .rs or .sh file, so the kit scan grades nothing`);
  }
  for (const name of kitFiles) {
    const rel = `${kitPrefix}/${name}`;
    const src = readFileSync(path.join(kitDir, name), 'utf8');
    if (rel.endsWith('.rs')) {
      // Test functions only: a helper like fn push_data is not a covenant test.
      const names = [...src.matchAll(/#\[(?:tokio::)?test\][^]{0,200}?fn ([a-z0-9_]+)/g)].map((m) => m[1]);
      const ignored = new Set([...src.matchAll(/#\[ignore[^\]]*\][^]{0,300}?fn ([a-z0-9_]+)/g)].map((m) => m[1]));
      for (const n of [...new Set(names)]) {
        kitRows.push({
          group: 'Box kit', item: `${path.basename(rel, '.rs')}: ${n}`, website: 'no',
          note: ignored.has(n)
            ? 'owner-run against the live network; ignored by design so a normal test run cannot spend'
            : 'runs on the box, not from the website',
          proof: { file: rel },
        });
      }
    } else {
      kitRows.push({
        group: 'Box kit', item: `${path.basename(rel)} (operator step)`, website: 'no',
        note: 'a shell step the owner runs on the box; no website equivalent exists or should',
        proof: { file: rel },
      });
    }
  }
  if (kitRows.length === 0) {
    die(2, `CANNOT VERIFY: ${kitPrefix}/ holds ${kitFiles.length} file(s) but no test function or step matched, so the kit scan grades nothing`);
  }
  ROWS.push(...kitRows);
}

// ── Proof verification: every row must point at something that exists AND that git tracks ────
// Disk existence alone is a trap this generator fell into once: it pinned a proof to the built
// cold-recovery tool, which .gitignore forbids committing, so the run was green on a built
// checkout and red on every fresh clone - the "graded the checkout, not the code" failure this
// repository has been bitten by before. A proof git does not know is not a committed proof.
// If git cannot be asked, that is CANNOT VERIFY, never a pass (AGENTS.md rule 7;
// check-doc-links.sh set the precedent that requiring git is acceptable for exactly this).
let tracked;
try {
  tracked = new Set(
    execSync('git ls-files', { cwd: ROOT, maxBuffer: 64 * 1024 * 1024 })
      .toString().split('\n').map((l) => l.trim()).filter(Boolean)
  );
  if (tracked.size === 0) throw new Error('empty');
} catch {
  die(2, 'CANNOT VERIFY: git unavailable or the root tracks no files, so file proofs cannot be checked as committed');
}
const broken = [];
for (const r of ROWS) {
  if (r.proof.file) {
    if (!existsSync(path.join(ROOT, r.proof.file))) {
      broken.push(`${r.group} / ${r.item}: proof file missing: ${r.proof.file}`);
    } else if (!tracked.has(r.proof.file)) {
      broken.push(`${r.group} / ${r.item}: proof file is not tracked by git (a build output is not a committed proof): ${r.proof.file}`);
    }
  }
  if (r.proof.route && !routes.has(r.proof.route)) {
    broken.push(`${r.group} / ${r.item}: proof route not registered: ${r.proof.route}`);
  }
}
if (broken.length) die(1, 'MATRIX RED: rows with unverifiable proofs:\n  ' + broken.join('\n  '));

// ── Emit ──────────────────────────────────────────────────────────────────────────────────────
let head = '';
try { head = execSync('git rev-parse --short=12 HEAD', { cwd: ROOT }).toString().trim(); } catch { head = 'unknown'; }
const counts = { yes: 0, no: 0, 'refused-by-design': 0 };
for (const r of ROWS) counts[r.website] = (counts[r.website] || 0) + 1;

const lines = [
  '# Covenant Lab coverage matrix (generated)',
  '',
  `Generated by scripts/generate-covenant-lab-matrix.mjs at commit ${head}. Do not edit by hand:`,
  'regenerate at every phase exit. Every proof below is verified to exist at generation time;',
  'a renamed file or retired route turns the generator red instead of leaving a stale row.',
  '',
  `Scanned: ${routes.size} registered routes, ${engineTestNames.length} engine-corpus tests,`,
  `${ignoredTests.length} ignored network tests, ${specs.length} e2e specs, ${walletOps.length} wallet operations.`,
  '',
  `Doable on the website today: ${counts.yes} yes, ${counts.no} no, ${counts['refused-by-design']} refused by design.`,
  '',
  '| Group | Item | On the website today | Proof | Note |',
  '|---|---|---|---|---|',
];
for (const r of ROWS) {
  const proof = [r.proof.route ? `route ${r.proof.route}` : null, r.proof.file || null].filter(Boolean).join(' + ');
  lines.push(`| ${r.group} | ${r.item} | ${r.website} | ${proof} | ${r.note || ''} |`);
}
lines.push('');
mkdirSync(path.dirname(OUT), { recursive: true });
writeFileSync(OUT, lines.join('\n'), 'utf8');
console.log(`OK: matrix generated: ${path.relative(ROOT, OUT)} (${ROWS.length} rows; ${counts.yes} yes / ${counts.no} no / ${counts['refused-by-design']} refused-by-design)`);
