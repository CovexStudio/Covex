#!/usr/bin/env node
// generate-covenant-expansion-matrix.mjs - phase 0 of the covenant roster expansion track.
//
// Generates docs/covenant-expansion/roster-matrix.md FROM THE CODEBASE: every planned
// covenant kind in the expansion roster, graded against five columns derived by scanning
// the sources of truth, never hand-written:
//
//   builder   a redeem builder function exists in backend/src/covenant_builder.rs
//   engine    at least one engine test function names the kind (covenant_builder.rs
//             `mod tests` section, plus covenant/*.rs)
//   tui       a covenant/tui.sh FILTERS entry names the kind
//   receipt   a mainnet receipt JSON names the kind (receipts live on the box under
//             covenant/receipts/ and are gitignored; when the scan dir is absent this
//             column says UNSCANNED-HERE rather than pretending "no")
//   wallet    the kind string is in MAINNET_CAPABLE_KINDS (site deploy gating) and in
//             NONCUSTODIAL_WALLET_KINDS (backend spend path)
//
// WHY A GENERATOR AND NOT A DOCUMENT: a hand-written inventory rots silently, and this
// track's whole point is that nothing gets built twice and nothing unproven gets called
// proven. The roster table below is authored, reviewable judgment (which kinds exist as a
// plan, and which function/filter names probe them) - but every VALUE in the emitted
// matrix comes from a scan, and the pinned facts (`must: true` probes, the already-built
// but unproven builders this matrix exists to surface) turn the matrix red when they stop
// matching instead of letting it go stale.
//
// Exit codes (repo rule: "cannot verify" is never a pass):
//   0  matrix generated; every pinned probe matched
//   1  a pinned (`must`) probe matched nothing - the matrix is stale, fix the probe or
//      the code in the same commit
//   2  a scan source is missing or a scan came back empty, or an explicitly requested
//      receipts dir does not exist - nothing was graded
//
// Usage: node scripts/generate-covenant-expansion-matrix.mjs \
//          [--root <repo-root>] [--out <file>] [--receipts <dir>]
import { readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync } from 'node:fs';
import { execSync } from 'node:child_process';
import path from 'node:path';

const args = process.argv.slice(2);
const argOf = (flag, dflt) => {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const ROOT = path.resolve(argOf('--root', '.'));
const OUT = argOf('--out', path.join(ROOT, 'docs', 'covenant-expansion', 'roster-matrix.md'));
const RECEIPTS_ARG = argOf('--receipts', '');

const die = (code, msg) => { console.error(msg); process.exit(code); };
const read = (rel) => {
  const p = path.join(ROOT, rel);
  if (!existsSync(p)) die(2, `CANNOT VERIFY: scan source missing: ${rel}`);
  return readFileSync(p, 'utf8');
};

// ---- scans (each must come back non-empty or the whole run refuses) ----------------------
const builderSrc = read('backend/src/covenant_builder.rs');
const tuiSrc = read('covenant/tui.sh');
const gatingSrc = read('frontend/src/lib/multiparty/deployGating.js');

const builderFns = [...builderSrc.matchAll(/^pub fn (redeem_[a-z0-9_]+)/gm)].map((m) => m[1]);
if (builderFns.length === 0) die(2, 'CANNOT VERIFY: zero redeem builders parsed from covenant_builder.rs');

// Engine test fns: everything after `mod tests {` in the builder, plus every fn in the
// covenant kit sources (those are all test code by construction).
const testsStart = builderSrc.indexOf('mod tests {');
if (testsStart < 0) die(2, 'CANNOT VERIFY: no `mod tests {` section in covenant_builder.rs');
let engineFns = [...builderSrc.slice(testsStart).matchAll(/fn ([a-z0-9_]+)\s*\(/g)].map((m) => m[1]);
const kitDir = path.join(ROOT, 'covenant');
for (const f of readdirSync(kitDir).filter((f) => f.endsWith('.rs'))) {
  const src = readFileSync(path.join(kitDir, f), 'utf8');
  engineFns.push(...[...src.matchAll(/fn ([a-z0-9_]+)\s*\(/g)].map((m) => m[1]));
}
engineFns = [...new Set(engineFns)];
if (engineFns.length === 0) die(2, 'CANNOT VERIFY: zero test functions parsed');

const filtersBlock = tuiSrc.match(/^FILTERS=\(([\s\S]*?)^\)/m);
const tuiFilters = filtersBlock ? [...filtersBlock[1].matchAll(/"([A-Za-z0-9_]+)"/g)].map((m) => m[1]) : [];
if (tuiFilters.length === 0) die(2, 'CANNOT VERIFY: zero FILTERS parsed from covenant/tui.sh');
const namesBlock = tuiSrc.match(/^NAMES=\(([\s\S]*?)^\)/m);
const tuiNames = namesBlock ? [...namesBlock[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]) : [];

const capMatch = gatingSrc.match(/MAINNET_CAPABLE_KINDS\s*=\s*\[([^\]]*)\]/);
if (!capMatch) die(2, 'CANNOT VERIFY: MAINNET_CAPABLE_KINDS not found in deployGating.js');
const mainnetCapable = [...capMatch[1].matchAll(/'([a-z0-9_:]+)'/g)].map((m) => m[1]);

const ncMatch = builderSrc.match(/NONCUSTODIAL_WALLET_KINDS[^=]*=\s*&\[([\s\S]*?)\];/);
if (!ncMatch) die(2, 'CANNOT VERIFY: NONCUSTODIAL_WALLET_KINDS not found in covenant_builder.rs');
const noncustodial = [...ncMatch[1].matchAll(/"([a-z0-9_]+)"/g)].map((m) => m[1]);

// Receipts: an explicitly requested dir must exist; the default dir may honestly be absent
// on a workstation (receipts are gitignored and live on the box).
let receiptFiles = null; // null = unscanned here
let receiptsDir = RECEIPTS_ARG || path.join(ROOT, 'covenant', 'receipts');
if (RECEIPTS_ARG && !existsSync(receiptsDir)) {
  die(2, `CANNOT VERIFY: receipts dir was requested but does not exist: ${receiptsDir}`);
}
if (existsSync(receiptsDir)) {
  receiptFiles = readdirSync(receiptsDir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => ({ name: f, body: readFileSync(path.join(receiptsDir, f), 'utf8') }));
}

// ---- the roster (authored probes; every value below is derived from the scans) -----------
// must:true pins a fact ("this builder already exists") so a rename turns the matrix red.
// The four pinned builders are the already-built-but-unproven set this matrix exists to
// surface, so no session ever builds one of them twice.
const ROSTER = [
  // Family A - key and time only (CLTV, CSV, multisig; no introspection)
  { id: 'A1', name: 'decaying-multisig', builder: ['redeem_timedecay_multisig'], must: true,
    engine: /timedecay/, tui: 'timedecay', receipt: ['timedecay'], kind: 'timedecay',
    note: 'builder pre-exists; start from prove, not build' },
  { id: 'A2', name: 'inheritance-ladder', builder: ['redeem_inheritance_ladder'],
    engine: /inheritance/, tui: 'inheritance', receipt: ['inheritance'], kind: 'inheritance_ladder' },
  { id: 'A3', name: 'cosigner-escape-hatch', builder: ['redeem_cosigner_escape'],
    engine: /cosigner_escape/, tui: 'cosigner', receipt: ['cosigner'], kind: 'cosigner_escape' },
  { id: 'A4', name: 'vesting-tranches', builder: ['redeem_vesting_tranche'],
    engine: /vesting_tranche/, tui: 'vesting', receipt: ['vesting'], kind: 'vesting_tranche' },
  { id: 'A5', name: 'cancelable-payment', builder: ['redeem_cancelable_payment'],
    engine: /cancelable_payment/, tui: 'cancelable', receipt: ['cancelable'], kind: 'cancelable_payment' },
  { id: 'A-debt-1', name: 'htlc CLTV refund branch spent on mainnet', builder: ['redeem_htlc'], must: true,
    engine: /htlc.*refund|refund.*htlc/, tui: 'htlc', receipt: ['htlc', 'refund'], kind: 'htlc',
    note: 'builder and TUI slot exist; the DEBT is a mainnet receipt for the refund branch' },
  // The refund tail's engine proof lives inside binary_oracle_select_routes_by_revealed_secret
  // (aged accept, fresh reject, wrong-key reject) - the probe names it, since a
  // refund-substring probe missed it and mis-reported the branch as engine-untested.
  { id: 'A-debt-2', name: 'binary select CSV refund branch spent on mainnet',
    builder: ['redeem_binary_oracle_select'], must: true,
    engine: /binary_oracle_select_routes|select.*refund|refund.*select/, tui: 'select',
    receipt: ['select', 'refund'], kind: 'binary_oracle_select',
    note: 'builder and TUI slot exist; the DEBT is a mainnet receipt for the refund branch' },

  // Family B - hash-based commit-reveal, no new trust
  // Probe token is 'oracle_selector', NOT 'nary': 'nary' is a substring of 'binary' and
  // the first cut of this matrix credited B1 with the binary-select tests because of it.
  { id: 'B1', name: 'nary-oracle-selector', builder: ['redeem_nary_oracle_selector'],
    engine: /oracle_selector/, tui: 'oracle_selector', receipt: ['oracle_selector'], kind: 'nary_oracle_selector' },
  { id: 'B2', name: 'equivocation-slashing-bond', builder: ['redeem_equivocation_slash'],
    engine: /equivocation/, tui: 'equivocation', receipt: ['equivocation'], kind: 'equivocation_slash' },
  { id: 'B3', name: 'routed-htlc', builder: ['redeem_routed_htlc'],
    engine: /routed_htlc/, tui: 'routed', receipt: ['routed'], kind: 'routed_htlc' },
  { id: 'B4', name: 'open-puzzle-bounty (mempool-snipeable BY DESIGN; caveat ships with it)',
    builder: ['redeem_open_puzzle_bounty'],
    engine: /puzzle_bounty/, tui: 'puzzle', receipt: ['puzzle'], kind: 'open_puzzle_bounty' },
  { id: 'B5', name: 'two-of-three-oracle-consensus', builder: ['redeem_oracle_consensus_2of3'],
    engine: /oracle_consensus/, tui: 'consensus', receipt: ['consensus'], kind: 'oracle_consensus_2of3' },

  // Pre-roster debt surfaced by this matrix: built, never proven, no TUI slot
  { id: 'pre-1', name: 'oracle-escrow (built, unproven)', builder: ['redeem_oracle_escrow'], must: true,
    engine: /oracle_escrow/, tui: 'oracle_escrow', receipt: ['oracle_escrow'], kind: 'oracle_escrow' },
  { id: 'pre-2', name: 'oracle-escrow-refundable (built, unproven)',
    builder: ['redeem_oracle_escrow_refundable'], must: true,
    engine: /oracle_escrow_refundable/, tui: 'oracle_escrow_refundable',
    receipt: ['oracle_escrow_refundable'], kind: 'oracle_escrow_refundable' },
  { id: 'pre-3', name: 'cooperative channel (built, unproven)', builder: ['redeem_channel'], must: true,
    engine: /channel/, tui: 'channel', receipt: ['channel'], kind: 'channel' },

  // Family C - KIP-10 introspection (entry-gated on the owner's green key-0 receipt)
  { id: 'C1', name: 'vault-two-step', builder: ['redeem_vault_two_step'],
    engine: /vault_two_step/, tui: 'vault', receipt: ['vault'], kind: 'vault_two_step' },
  { id: 'C2', name: 'fee-routed-settlement (fee output covenant-enforced)',
    builder: ['redeem_fee_routed_settlement'],
    engine: /fee_routed/, tui: 'fee_routed', receipt: ['fee_routed'], kind: 'fee_routed_settlement',
    note: 'builds on the existing bound-output emitters (winner/escrow bound)' },
  { id: 'C3', name: 'royalty-split', builder: ['redeem_royalty_split'],
    engine: /royalty/, tui: 'royalty', receipt: ['royalty'], kind: 'royalty_split' },
  { id: 'C4', name: 'template-payment-tree', builder: ['redeem_payment_tree'],
    engine: /payment_tree/, tui: 'payment_tree', receipt: ['payment_tree'], kind: 'payment_tree' },
  { id: 'C5', name: 'assurance-contract', builder: ['redeem_assurance_contract'],
    engine: /assurance/, tui: 'assurance', receipt: ['assurance'], kind: 'assurance_contract' },
  { id: 'C6', name: 'arbiter-escrow', builder: ['redeem_arbiter_escrow'],
    engine: /arbiter/, tui: 'arbiter', receipt: ['arbiter'], kind: 'arbiter_escrow' },
  { id: 'C7', name: 'janitor-consolidation', builder: ['redeem_janitor_consolidation'],
    engine: /janitor/, tui: 'janitor', receipt: ['janitor'], kind: 'janitor_consolidation' },
  { id: 'C8', name: 'penalty-channel (upgrades the cooperative channel)', builder: ['redeem_penalty_channel'],
    engine: /penalty_channel/, tui: 'penalty', receipt: ['penalty'], kind: 'penalty_channel' },

  // Family D - recursion behind the input-SPK introspection byte (0xbf); the vendored
  // engine cannot execute it, mainnet is the only oracle, micro stakes, owner-acked per deploy
  { id: 'D1', name: 'self-replicating', builder: ['redeem_self_replicating'],
    engine: /self_replicating/, tui: 'replicating', receipt: ['replicating'], kind: 'self_replicating' },
  { id: 'D2', name: 'rate-limited-drip', builder: ['redeem_rate_limited_drip'],
    engine: /rate_limited_drip/, tui: 'drip', receipt: ['drip'], kind: 'rate_limited_drip' },
  { id: 'D3', name: 'refreshable-deadman', builder: ['redeem_refreshable_deadman'],
    engine: /refreshable_deadman/, tui: 'refreshable', receipt: ['refreshable'], kind: 'refreshable_deadman' },
  { id: 'D4', name: 'subscription-pull', builder: ['redeem_subscription_pull'],
    engine: /subscription_pull/, tui: 'subscription', receipt: ['subscription'], kind: 'subscription_pull' },
];

// ---- derive every cell -------------------------------------------------------------------
let staleMust = 0;
const rows = ROSTER.map((r) => {
  const builderHits = r.builder.filter((fn) => builderFns.includes(fn));
  if (r.must && builderHits.length === 0) {
    console.error(`STALE PIN: ${r.id} promises builder ${r.builder.join(',')} and it is not in covenant_builder.rs`);
    staleMust += 1;
  }
  const engineHits = engineFns.filter((fn) => r.engine.test(fn));
  const tuiHits = tuiFilters.filter((f) => f.includes(r.tui));
  let receiptCell;
  if (receiptFiles === null) {
    receiptCell = 'UNSCANNED-HERE';
  } else {
    const hits = receiptFiles.filter((rf) =>
      r.receipt.every((tok) => rf.name.includes(tok) || rf.body.includes(tok)));
    receiptCell = hits.length ? hits.map((h) => h.name).join(', ') : 'none';
  }
  const site = mainnetCapable.includes(r.kind) ? 'site:yes' : 'site:no';
  const spend = noncustodial.includes(r.kind) ? 'spend:yes' : 'spend:no';
  return {
    id: r.id, name: r.name,
    builder: builderHits.length ? builderHits.join(', ') : 'none',
    engine: engineHits.length ? `${engineHits.length} fn(s): ${engineHits.slice(0, 3).join(', ')}${engineHits.length > 3 ? ', ...' : ''}` : 'none',
    tui: tuiHits.length ? tuiHits.join(', ') : 'none',
    receipt: receiptCell,
    wallet: `${site} ${spend}`,
    note: r.note || '',
  };
});

// ---- emit --------------------------------------------------------------------------------
let head = 'unknown';
try { head = execSync('git rev-parse --short HEAD', { cwd: ROOT }).toString().trim(); } catch { /* keep unknown */ }
const now = new Date().toISOString();

const lines = [];
lines.push('# Covenant roster expansion - inventory matrix');
lines.push('');
lines.push('GENERATED FILE - do not edit. Regenerate with:');
lines.push('');
lines.push('    node scripts/generate-covenant-expansion-matrix.mjs');
lines.push('');
lines.push(`Generated ${now} at commit ${head}.`);
lines.push('');
lines.push('Every cell is derived by scanning the tree: builder functions from');
lines.push('backend/src/covenant_builder.rs, engine test functions from its `mod tests` and');
lines.push('covenant/*.rs, TUI slots from covenant/tui.sh FILTERS, wallet exposure from');
lines.push('MAINNET_CAPABLE_KINDS (site) and NONCUSTODIAL_WALLET_KINDS (spend path).');
if (receiptFiles === null) {
  lines.push('');
  lines.push('RECEIPT COLUMN: UNSCANNED-HERE. Receipts are gitignored and live on the box under');
  lines.push('covenant/receipts/; run this generator with --receipts <dir> against a copy of that');
  lines.push('folder to grade the column. An unscanned column is never reported as "none".');
} else {
  lines.push('');
  lines.push(`Receipt scan: ${receiptFiles.length} JSON file(s) in ${receiptsDir}.`);
}
lines.push('');
lines.push('A kind is DONE only when every column is filled AND the receipt is explorer-verified;');
lines.push('an engine green is evidence, a mainnet receipt is proof.');
lines.push('');
lines.push('| id | kind | builder fn | engine tests | TUI slot | mainnet receipt | wallet exposure | note |');
lines.push('|---|---|---|---|---|---|---|---|');
for (const r of rows) {
  lines.push(`| ${r.id} | ${r.name} | ${r.builder} | ${r.engine} | ${r.tui} | ${r.receipt} | ${r.wallet} | ${r.note} |`);
}
lines.push('');
lines.push('## The TUI roster as it renders today');
lines.push('');
for (let i = 0; i < tuiNames.length; i++) {
  const label = i < 9 ? String(i + 1) : i === 9 ? '0' : String.fromCharCode(65 + i - 10);
  lines.push(`- [${label}] ${tuiNames[i]}  ->  ${tuiFilters[i] ?? 'MISSING FILTER'}`);
}
lines.push('');

mkdirSync(path.dirname(OUT), { recursive: true });
writeFileSync(OUT, lines.join('\n'));
console.log(`matrix written: ${OUT} (${rows.length} roster rows, ${tuiFilters.length} TUI slots)`);

if (staleMust > 0) {
  die(1, `MATRIX STALE: ${staleMust} pinned probe(s) no longer match the tree. Fix the probe or the code in the same commit.`);
}
process.exit(0);
