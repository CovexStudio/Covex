#!/usr/bin/env node
// Covex conformance suite (research session).
//
// For every program in corpus/ this runner:
//   1. compiles it with the pinned silverc (sha256 checked first) and with the
//      local compiler API (POST 127.0.0.1:3006/compile, a compile-only route),
//   2. checks compile success and entry/argument metadata against the
//      program's .expect.json,
//   3. builds the deploy request body the Build page would post and checks its
//      shape locally (dry run: nothing is posted to a deploy, prepare, submit,
//      broadcast or funding route; nothing is signed),
//   4. checks that Studio's entry model turns every entry into a wired button
//      with an argument field per argument.
//
// Frontend logic is imported read-only from ../frontend/src.
// Results: results/latest.json and results/latest.md.
//
// Exit codes: 0 no unexpected failure; 1 at least one FAIL; 2 cannot verify
// (wrong compiler hash, compiler or API missing, frontend modules not loadable).
//
// Usage: nice -n 10 node conformance/run.mjs [--only c01_single_entry] [--only no-premade] [--no-api] [--selftest]
import { register } from 'node:module';
import { runNoPremade, CHECK_ID as NO_PREMADE_ID } from './checks/no-premade.mjs';
import { readFileSync, writeFileSync, readdirSync, mkdirSync, existsSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

register('./lib/loader.mjs', import.meta.url);

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const FRONT = path.join(ROOT, 'frontend', 'src');
const CORPUS = path.join(HERE, 'corpus');
const RESULTS = path.join(HERE, 'results');
const PINNED_SHA256 = '1548bbdd442ae3bc0c554dcc224384c738ae0fa40fe679b09bd5ac443fa65a2f';
const SILVERC = process.env.SILVERC_PATH || '/usr/local/bin/silverc';
const API = process.env.COVEX_COMPILE_API || 'http://127.0.0.1:3006';
// Backend cap in build_redeem_from_spec (covenant_builder.rs): redeem over 10_000 bytes is refused.
const BACKEND_REDEEM_CAP = 10_000;
// Post-Toccata consensus limits (KIP-17; rusty-kaspa crypto/txscript MAX_*_POST_TOCCATA).
const POST_TOCCATA_ELEMENT_LIMIT = 1_000_000;
// A public, well-known x-only point (the secp256k1 generator's x). No private key is involved.
const FIXTURE_XONLY = '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';

const argv = process.argv.slice(2);
const ONLY = argv.includes('--only') ? argv[argv.indexOf('--only') + 1] : null;
const NO_API = argv.includes('--no-api');
const SELFTEST = argv.includes('--selftest');
const PREMADE_ONLY = ONLY === 'no-premade' || ONLY === 'site.no_premade';


const die = (code, msg) => { console.error(msg); process.exit(code); };

// Known tasks a failing check maps to (COORDINATION.md). A failure listed here is XFAIL.
const KNOWN = {
  'api.compiler_identity': { task: 'B8', why: 'The compile response does not name the compiler sha256 it ran.' },
  'deploy.record_from_api': { task: 'B8', why: 'acceptScriptDeploy refuses a compile that does not name the pinned compiler revision.' },
  'deploy.build_page_open': { task: 'B8', why: 'Build refuses to fund the compiled choice until the compile response is verified.' },
  'api.entry_opcodes': { task: 'B1', why: 'The compile response has no per-entry opcode list.' },
  'studio.next_output': { task: 'B7', why: 'next_output is null for these entries; no built next_output plan.' },
  'studio.state_fields': { task: 'B2', why: 'The lock model carries no covenant state fields for the next state.' },
};
// Failures covered by the R1 audit rows (filed by research in COORDINATION.md).
Object.assign(KNOWN, {
  'deploy.record_pinned.size': { task: 'R1-G4', why: 'Frontend element limit is the pre-Toccata 520 bytes (genesisCovenant.js SCRIPT_ELEMENT_LIMIT).' },
  'deploy.request_shape.cap': { task: 'R1-G5', why: 'Backend 10,000-byte cap on a silverscript redeem is a Covex cap, not a protocol limit.' },
  'studio.arg_types_complete': { task: 'R1-G7', why: 'Studio keeps only the ABI kind, so a field cannot know a length or item type.' },
  'studio.sig_args_wallet_filled': { task: 'R1-G7', why: 'sig and datasig render as typed text; the wallet should supply sig.' },
});
// Gaps found by this suite and not covered by an existing task (filed as R2-G rows).
const GAPS = {
  'studio.default_label': { gap: 'R2-G1', owner: 'studio' },
  'site.no_premade': { gap: 'R2-G2', owner: 'studio' },
};

// ---------------------------------------------------------------------------------------------
const results = { suite: 'covex-conformance', started: new Date().toISOString(), host: os.hostname(), pinned_silverc: PINNED_SHA256, global: [], programs: [] };

function rec(list, id, status, detail, extra = {}) {
  const key = extra.gapKey || id;
  const row = { id, status, detail: String(detail || '') };
  if (status === 'FAIL' && KNOWN[key]) { row.status = 'XFAIL'; row.task = KNOWN[key].task; row.detail = `${KNOWN[key].why} ${row.detail}`.trim(); }
  if (status === 'PASS' && KNOWN[key] && !extra.gapKey) { row.status = 'XPASS'; row.task = KNOWN[key].task; }
  if (row.status === 'FAIL' && GAPS[key]) { row.gap = GAPS[key].gap; row.owner = GAPS[key].owner; }
  if (extra.task) { row.task = extra.task; if (row.status === 'FAIL') row.status = 'XFAIL'; }
  list.push(row);
  return row;
}


function summarize(results) {
  const all = results.programs.flatMap((p) => p.checks.map((c) => ({ ...c, program: p.program }))).concat(results.global.map((c) => ({ ...c, program: '(global)' })));
  const count = (s) => all.filter((c) => c.status === s).length;
  results.summary = { programs: results.programs.length, checks: all.length, PASS: count('PASS'), FAIL: count('FAIL'), XFAIL: count('XFAIL'), XPASS: count('XPASS'), INFO: count('INFO'), CANNOT: count('CANNOT') };
  results.programs_fully_passing = results.programs.filter((p) => p.checks.every((c) => c.status === 'PASS' || c.status === 'INFO')).map((p) => p.program);
  return all;
}

function applyNoPremade(results) {
  const check = runNoPremade({ root: ROOT, liveRoot: process.env.COVEX_LIVE_ROOT || '/var/www/covex' });
  const list = results.global;
  const idx = list.findIndex((c) => c.id === NO_PREMADE_ID);
  if (idx >= 0) list.splice(idx, 1);
  rec(list, NO_PREMADE_ID, check.status, check.detail);
  results.no_premade_checked = new Date().toISOString();
  results.no_premade_leftovers = check.leftovers || [];
  return check;
}

function writeReports(results, { noApi = NO_API } = {}) {
  const all = summarize(results);
  results.finished = results.finished || new Date().toISOString();
  mkdirSync(RESULTS, { recursive: true });
  writeFileSync(path.join(RESULTS, 'latest.json'), `${JSON.stringify(results, null, 2)}\n`);
  const md = [];
  md.push('# Conformance results', '');
  const apiNote = noApi ? 'skipped' : API;
  const pinNote = results.pinned_silverc ? `silverc ${String(results.pinned_silverc).slice(0, 16)} (pinned, verified). ` : '';
  md.push(`Run ${results.finished} UTC on ${results.host}. ${pinNote}Compile API ${apiNote}.`, '');
  if (results.no_premade_checked) {
    md.push(`site.no_premade last checked ${results.no_premade_checked} UTC.`, '');
  }
  md.push('Nothing was deployed, signed, submitted or broadcast. Deploy checks are local shape checks against fixtures.', '');
  const S = results.summary;
  md.push(`**${S.programs} programs, ${S.checks} checks: ${S.PASS} pass, ${S.FAIL} fail, ${S.XFAIL} expected fail (known task), ${S.XPASS} unexpected pass, ${S.INFO} info${S.CANNOT ? `, ${S.CANNOT} cannot verify` : ''}.**`, '');
  md.push('## Per program', '');
  const ids = [...new Set(results.programs.flatMap((p) => p.checks.map((c) => c.id)))];
  md.push(`| program | ${ids.join(' | ')} |`);
  md.push(`|---|${ids.map(() => '---').join('|')}|`);
  const cell = (c) => (!c ? '' : c.status === 'XFAIL' ? `xfail ${c.task}` : c.status === 'FAIL' ? `FAIL${c.gap ? ` ${c.gap}` : ''}` : c.status.toLowerCase());
  for (const p of results.programs) md.push(`| ${p.program.replace('.sil', '')} | ${ids.map((id) => cell(p.checks.find((c) => c.id === id))).join(' | ')} |`);
  md.push('', '## Global', '');
  for (const c of results.global) md.push(`- ${c.id}: ${c.status}${c.task ? ` (${c.task})` : ''}${c.gap ? ` ${c.gap}` : ''}. ${c.detail}`);
  md.push('', '## Failures and expected failures', '');
  for (const c of all.filter((x) => x.status === 'FAIL' || x.status === 'XFAIL' || x.status === 'XPASS')) {
    md.push(`- ${c.program} ${c.id}: ${c.status}${c.task ? ` ${c.task}` : ''}${c.gap ? ` ${c.gap} (owner ${c.owner})` : ''}. ${c.detail}`);
  }
  md.push('', '## Details', '');
  for (const p of results.programs) {
    md.push(`### ${p.program}`, '', `Contract ${p.contract}. Features: ${p.features.join(', ')}. Expected to compile: ${p.expect_compile ? 'yes' : 'no'}.${p.redeem_bytes ? ` Redeem ${p.redeem_bytes} bytes.` : ''}`, '');
    for (const c of p.checks) md.push(`- ${c.id}: ${c.status}${c.task ? ` ${c.task}` : ''}${c.gap ? ` ${c.gap}` : ''}. ${c.detail}`);
    if (p.skipped) md.push(`- ${p.skipped}`);
    md.push('');
  }
  writeFileSync(path.join(RESULTS, 'latest.md'), `${md.join('\n').replace(/[\u2013\u2014]/g, '-')}\n`);
  return all;
}

// --only no-premade: run just this check, merge into existing results, do not rerun the corpus.
if (PREMADE_ONLY) {
  mkdirSync(RESULTS, { recursive: true });
  const prevPath = path.join(RESULTS, 'latest.json');
  let merged = existsSync(prevPath) ? JSON.parse(readFileSync(prevPath, 'utf8')) : { suite: 'covex-conformance', started: new Date().toISOString(), host: os.hostname(), pinned_silverc: PINNED_SHA256, global: [], programs: [] };
  if (!Array.isArray(merged.global)) merged.global = [];
  if (!Array.isArray(merged.programs)) merged.programs = [];
  const check = applyNoPremade(merged);
  writeReports(merged);
  console.log(JSON.stringify(merged.summary));
  console.log(`results: ${path.join(RESULTS, 'latest.md')}`);
  console.log(`site.no_premade: ${check.status}. ${check.detail}`);
  process.exit(check.status === 'FAIL' ? 1 : 0);
}

// ---- global: compiler pin --------------------------------------------------------------------
if (!existsSync(SILVERC)) die(2, `CANNOT VERIFY: silverc not found at ${SILVERC}`);
const silvercSha = createHash('sha256').update(readFileSync(SILVERC)).digest('hex');
if (silvercSha !== PINNED_SHA256) die(2, `CANNOT VERIFY: silverc sha256 ${silvercSha} is not the pinned ${PINNED_SHA256}`);
rec(results.global, 'pin.silverc_sha256', 'PASS', `${SILVERC} ${silvercSha}`);

// ---- frontend modules (read-only) ------------------------------------------------------------
async function front(rel) { return import(pathToFileURL(path.join(FRONT, rel)).href); }
let F;
try {
  F = {
    scriptDeploy: await front('lib/scriptDeploy.js'),
    studioEntries: await front('lib/studioEntries.js'),
    covenantPage: await front('lib/covenantPage.js'),
    redeemer: await front('lib/redeemer/covenantRedeemer.js'),
    intended: await front('lib/redeemer/intendedDeployRedeem.js'),
    txReview: await front('wallet/core/txReview.js'),
    genesis: await front('lib/genesisCovenant.js'),
    labels: await front('lib/studioLabels.js'),
    entryArgs: await front('lib/entryArgs.js'),
  };
} catch (e) {
  die(2, `CANNOT VERIFY: frontend modules did not load: ${e.message}`);
}
const studioToolsSrc = readFileSync(path.join(FRONT, 'lib', 'studioTools.jsx'), 'utf8');
const buildDeploySrc = readFileSync(path.join(FRONT, 'components', 'BuildDeploy.jsx'), 'utf8');

// Static: does Build fund a compiled SilverScript today?
{
  const closed = /lockId === 'compiled'\)\s*\{\s*setError\('A compiled script on this page does not fund/.test(buildDeploySrc);
  rec(results.global, 'deploy.build_page_open', closed ? 'FAIL' : 'PASS',
    closed ? 'components/BuildDeploy.jsx deploy(): lockId === \'compiled\' returns "A compiled script on this page does not fund." before any request is built.' : 'Compiled choice reaches the prepare step.');
}
rec(results.global, 'limits.script_element', F.genesis.SCRIPT_ELEMENT_LIMIT === 520 ? 'INFO' : 'INFO',
  `frontend genesisCovenant.SCRIPT_ELEMENT_LIMIT = ${F.genesis.SCRIPT_ELEMENT_LIMIT}; post-Toccata consensus MAX_SCRIPT_ELEMENT_SIZE = ${POST_TOCCATA_ELEMENT_LIMIT} (KIP-17).`);

applyNoPremade(results);

// ---- helpers -----------------------------------------------------------------------------------
const WORK = path.join(HERE, 'work');
rmSync(WORK, { recursive: true, force: true });
mkdirSync(WORK, { recursive: true });
mkdirSync(RESULTS, { recursive: true });

function ctorToSilverc(ctor) {
  return (ctor || []).map((a) => {
    if (a.kind === 'bytes') { const b = Buffer.from(a.hex, 'hex'); return { kind: 'bytes', value: [...b] }; }
    if (a.kind === 'int') return { kind: 'int', value: a.value };
    if (a.kind === 'bool') return { kind: 'bool', value: a.value };
    throw new Error(`unknown ctor kind ${a.kind}`);
  });
}
const toHex = (arr) => Buffer.from(arr).toString('hex');
const kindOf = (t) => String(t?.kind || t || '');

function silvercCompile(file, ctor) {
  const ctorFile = path.join(WORK, `${path.basename(file)}.ctor.json`);
  writeFileSync(ctorFile, JSON.stringify(ctor));
  const r = spawnSync('nice', ['-n', '10', SILVERC, file, '--ctor', ctorFile, '-c'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) return { ok: false, error: (r.stderr || r.stdout || '').trim().split('\n').slice(0, 4).join(' ') };
  const abi = JSON.parse(r.stdout);
  const names = Object.keys(abi.contracts || {});
  const contract = abi.contracts[names[0]];
  return { ok: true, abi, contractName: names[0], contract, scriptHex: toHex(contract.compiled.bytecode) };
}

async function apiCompile(source, ctor) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    let res;
    try {
      res = await fetch(`${API}/compile`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ source, constructor_args: ctor }) });
    } catch (e) {
      return { reachable: false, error: e.message };
    }
    const body = await res.json().catch(() => null);
    if ((res.status === 503 || res.status === 429) && attempt < 4) { await new Promise((r) => setTimeout(r, 1500 * (attempt + 1))); continue; }
    return { reachable: true, status: res.status, body };
  }
  return { reachable: true, status: 0, body: null };
}

const canon = (v) => (Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v);
// Key order is not meaningful (the API serializes with sorted keys); arrays keep their order.
const sameJson = (a, b) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));
const dummyArg = (type) => {
  const k = String(type);
  if (k === 'int') return '1';
  if (k === 'bool') return 'true';
  return '00';
};

// ---- per program -------------------------------------------------------------------------------
let expectFiles = readdirSync(CORPUS).filter((f) => f.endsWith('.expect.json')).sort();
if (ONLY) expectFiles = expectFiles.filter((f) => f.startsWith(ONLY));
if (!expectFiles.length) die(2, 'CANNOT VERIFY: no programs in corpus/');

let apiDown = false;
for (const ef of expectFiles) {
  const exp = JSON.parse(readFileSync(path.join(CORPUS, ef), 'utf8'));
  if (SELFTEST && exp.program === 'c01_single_entry.sil') {
    exp.entries = { release: [{ name: 's', type: 'int' }] }; // planted wrong expectation
  }
  const file = path.join(CORPUS, exp.program);
  const source = readFileSync(file, 'utf8');
  const prog = { program: exp.program, contract: exp.contract, features: exp.features, expect_compile: exp.compile, checks: [] };
  results.programs.push(prog);
  const C = prog.checks;
  const ctor = ctorToSilverc(exp.ctor);

  // 1. silverc
  const sc = silvercCompile(file, ctor);
  rec(C, 'compile.silverc', sc.ok === exp.compile ? 'PASS' : 'FAIL', sc.ok ? `compiled ${sc.scriptHex.length / 2} bytes, contract ${sc.contractName}` : `refused: ${sc.error}`);
  if (sc.ok) prog.redeem_bytes = sc.scriptHex.length / 2;

  // 2. compile API
  let api = null;
  if (!NO_API) {
    const r = await apiCompile(source, ctor);
    if (!r.reachable) { apiDown = true; rec(C, 'compile.api', 'CANNOT', `API not reachable: ${r.error}`); }
    else {
      api = r.body && r.body.success ? r.body : null;
      const ok = Boolean(api);
      let detail = ok ? `HTTP ${r.status}, ${api.bytecode_len} bytes` : `HTTP ${r.status}: ${String(r.body?.error || '').slice(0, 200)}`;
      let pass = ok === exp.compile;
      if (ok && sc.ok && api.script_hex !== sc.scriptHex) { pass = false; detail += '; script_hex differs from silverc bytecode'; }
      rec(C, 'compile.api', pass ? 'PASS' : 'FAIL', detail);
    }
  }
  if (!exp.compile || !sc.ok) { prog.skipped = 'Later checks need a successful compile.'; continue; }

  // 3. ABI metadata
  const abiEntries = Object.fromEntries(Object.entries(sc.contract.entries || {}).map(([n, e]) => [n, (e.params || []).map((p) => ({ name: p.name, type: kindOf(p.type) }))]));
  const wantEntries = Object.fromEntries(Object.entries(exp.entries).map(([n, a]) => [n, a]));
  const sortObj = (o) => Object.fromEntries(Object.keys(o).sort().map((k) => [k, o[k]]));
  rec(C, 'abi.entries', sameJson(sortObj(abiEntries), sortObj(wantEntries)) ? 'PASS' : 'FAIL',
    `${Object.keys(abiEntries).length} entries: ${Object.entries(abiEntries).map(([n, a]) => `${n}(${a.map((x) => `${x.type} ${x.name}`).join(', ')})`).join('; ')}`);
  const missingTag = Object.entries(sc.contract.entries || {}).filter(([, e]) => !/^[0-9a-f]{8}$/.test(String(e.dispatch_tag || ''))).map(([n]) => n);
  rec(C, 'abi.dispatch_tags', missingTag.length ? 'FAIL' : 'PASS', missingTag.length ? `no dispatch tag: ${missingTag.join(', ')}` : 'every entry has a 4-byte dispatch tag');
  if (exp.state_fields) {
    const got = (sc.contract.runtime_state?.fields || []).map((f) => f.name);
    rec(C, 'abi.state_fields', sameJson(got, exp.state_fields) ? 'PASS' : 'FAIL', `runtime_state.fields = [${got.join(', ')}], state_span ${JSON.stringify(sc.contract.compiled?.state_span || null)}`);
  }
  if (api) {
    const apiAbi = typeof api.abi === 'string' ? JSON.parse(api.abi) : api.abi;
    const apiContract = apiAbi?.contracts ? Object.values(apiAbi.contracts)[0] : null;
    rec(C, 'abi.api_matches_silverc', apiContract && sameJson(apiContract.entries, sc.contract.entries) ? 'PASS' : 'FAIL', apiContract ? 'API abi entries equal the silverc artifact' : 'API response has no abi.contracts');
    const sha = api.compiler_sha256 || api.compiler_revision || '';
    rec(C, 'api.compiler_identity', sha === PINNED_SHA256 ? 'PASS' : 'FAIL', sha ? `names ${sha}` : `response keys: ${Object.keys(api).sort().join(', ')}`);
    const perEntry = apiContract && Object.values(apiContract.entries || {}).every((e) => Array.isArray(e.opcodes));
    const topLevel = Array.isArray(api.entries) && api.entries.every((e) => Array.isArray(e.opcodes));
    rec(C, 'api.entry_opcodes', perEntry || topLevel ? 'PASS' : 'FAIL', perEntry || topLevel ? 'per-entry opcodes present' : 'no per-entry opcode list on the response');
  }
  const compileResult = api || { abi: sc.abi, script_hex: sc.scriptHex };

  // 4. Deploy record and deploy request body (dry run, local only).
  const redeemHex = sc.scriptHex;
  {
    const viaApi = F.scriptDeploy.acceptScriptDeploy({ kind: 'silverscript', redeemHex, abi: typeof compileResult.abi === 'string' ? JSON.parse(compileResult.abi) : compileResult.abi, compilerRevision: compileResult.compiler_sha256 || compileResult.compiler_revision || '' });
    rec(C, 'deploy.record_from_api', viaApi.ok ? 'PASS' : 'FAIL', viaApi.ok ? viaApi.deploy.sentence : viaApi.error);
    const pinned = F.scriptDeploy.acceptScriptDeploy({ kind: 'silverscript', redeemHex, abi: sc.abi, compilerRevision: PINNED_SHA256 });
    let pinnedDetail = pinned.ok ? `entrypoints ${pinned.deploy.entrypoints.map((e) => e.name).join(', ')}; address ${pinned.deploy.address}` : pinned.error;
    let pinnedOk = pinned.ok;
    if (pinned.ok) {
      const names = pinned.deploy.entrypoints.map((e) => e.name).sort();
      if (!sameJson(names, Object.keys(abiEntries).sort())) { pinnedOk = false; pinnedDetail += '; entrypoints differ from ABI'; }
      if (pinned.deploy.submit !== false || pinned.deploy.sendsKas !== false || pinned.deploy.transactionId !== '') { pinnedOk = false; pinnedDetail += '; record claims a send'; }
    } else if (redeemHex.length / 2 > F.genesis.SCRIPT_ELEMENT_LIMIT) {
      pinnedDetail += ` (redeem is ${redeemHex.length / 2} bytes; frontend SCRIPT_ELEMENT_LIMIT is ${F.genesis.SCRIPT_ELEMENT_LIMIT}, the pre-Toccata element size; post-Toccata it is ${POST_TOCCATA_ELEMENT_LIMIT})`;
    }
    const oversize = !pinned.ok && redeemHex.length / 2 > F.genesis.SCRIPT_ELEMENT_LIMIT;
    rec(C, 'deploy.record_pinned', pinnedOk ? 'PASS' : 'FAIL', pinnedDetail, { gapKey: oversize ? 'deploy.record_pinned.size' : 'deploy.record_pinned' });

    // The body BuildDeploy.jsx posts: { network, deployer_addr, stake_kas, redeem: spec }.
    const deployerSpk = `20${FIXTURE_XONLY}ac`;
    const deployerAddr = F.txReview.addressFromScriptHex(deployerSpk);
    const spec = { kind: 'silverscript', redeem_script_hex: redeemHex };
    const body = { network: 'mainnet', deployer_addr: deployerAddr, stake_kas: 1, redeem: spec };
    const problems = [];
    let capHit = false;
    try {
      const local = F.intended.intendedDeployRedeemHex(spec, FIXTURE_XONLY);
      if (local !== redeemHex) problems.push('intendedDeployRedeemHex differs from the compiled redeem');
    } catch (e) { problems.push(`intendedDeployRedeemHex: ${e.message}`); }
    if (!/^kaspa:/.test(deployerAddr)) problems.push('fixture deployer address is not mainnet');
    if (typeof body.stake_kas !== 'number' || !(body.stake_kas > 0)) problems.push('stake_kas');
    if (redeemHex.length / 2 > BACKEND_REDEEM_CAP) { capHit = true; problems.push(`redeem ${redeemHex.length / 2} bytes is over the backend cap ${BACKEND_REDEEM_CAP} (build_redeem_from_spec)`); }
    const redeemBytes = F.redeemer.hexToBytes(redeemHex);
    const p2sh = F.redeemer.expectedP2shScriptHex(redeemBytes);
    const payload = F.redeemer.bytesToHex(F.redeemer.deployPayload(redeemBytes));
    if (api && api.p2sh_script_hex !== p2sh) problems.push('API p2sh_script_hex differs from expectedP2shScriptHex(redeem)');
    if (api && api.payload_hex !== payload) problems.push('API payload_hex differs from deployPayload(redeem)');
    // A fixture plan (fake outpoint, no node) through the wallet's own fail-closed verifier.
    try {
      F.redeemer.verifyDeployPlan({
        redeem_script_hex: redeemHex, stake_sompi: '100000000', deployer_addr: deployerAddr,
        inputs: [{ index: 0, outpoint_tx: 'ab'.repeat(32), outpoint_index: 0, amount_sompi: '200000000' }],
        outputs: [{ value: '100000000', script_public_key: p2sh }, { value: '99990000', script_public_key: deployerSpk }],
      }, { networkId: 'mainnet', intendedStakeSompi: 100000000n, deployerAddr });
    } catch (e) { problems.push(`verifyDeployPlan(fixture): ${e.message}`); }
    writeFileSync(path.join(WORK, `${exp.program}.deploy-body.json`), JSON.stringify(body, null, 2));
    rec(C, 'deploy.request_shape', problems.length ? 'FAIL' : 'PASS',
      problems.length ? problems.join('; ') : `POST body { network, deployer_addr, stake_kas, redeem: { kind: silverscript, redeem_script_hex (${redeemHex.length / 2} bytes) } }; P2SH ${p2sh.slice(0, 16)}...; fixture plan verified. Not posted.`,
      { gapKey: capHit ? 'deploy.request_shape.cap' : 'deploy.request_shape' });
  }

  // 5. Studio entry-to-button mapping.
  {
    const SE = F.studioEntries;
    const entries = SE.entriesFromCompile(compileResult, source);
    const byName = Object.fromEntries(entries.map((e) => [e.name, e]));
    const missing = Object.keys(abiEntries).filter((n) => !byName[n]);
    const argMismatch = Object.entries(abiEntries).filter(([n, a]) => byName[n] && !sameJson(byName[n].args.map((x) => x.name), a.map((x) => x.name))).map(([n]) => n);
    const untyped = entries.flatMap((e) => e.args.filter((a) => !a.type || a.type === '[object Object]').map((a) => `${e.name}.${a.name}`));
    rec(C, 'studio.entries', missing.length || argMismatch.length || untyped.length ? 'FAIL' : 'PASS',
      missing.length || argMismatch.length || untyped.length ? `missing ${missing.join(',') || '-'}; arg mismatch ${argMismatch.join(',') || '-'}; untyped ${untyped.join(',') || '-'}` : `${entries.length} entries, ${entries.reduce((n, e) => n + e.args.length, 0)} argument fields`);

    // Typed ABI kinds that need more than the kind name to render a field (length, item type).
    const lossy = [];
    for (const [n, e] of Object.entries(sc.contract.entries || {})) {
      for (const p of e.params || []) {
        const t = p.type || {};
        if (t.len !== undefined || t.item !== undefined) {
          const studioType = byName[n]?.args.find((a) => a.name === p.name)?.type || '';
          if (!/\d|\[/.test(studioType)) lossy.push(`${n}.${p.name}: ABI ${JSON.stringify(t)} -> Studio "${studioType}"`);
        }
      }
    }
    if (lossy.length || Object.values(sc.contract.entries || {}).some((e) => (e.params || []).some((p) => p.type?.len !== undefined || p.type?.item !== undefined))) {
      rec(C, 'studio.arg_types_complete', lossy.length ? 'FAIL' : 'PASS', lossy.length ? lossy.join('; ') : 'sized and array types keep their length and item type');
    }

    const fallback = F.covenantPage.entryShapes(source);
    const fbNames = Object.fromEntries(fallback.map((e) => [e.name, e.args.map((a) => a.name)]));
    const fbBad = Object.entries(abiEntries).filter(([n, a]) => !fbNames[n] || !sameJson(fbNames[n], a.map((x) => x.name))).map(([n]) => n);
    rec(C, 'studio.source_fallback', fbBad.length ? 'FAIL' : 'PASS', fbBad.length ? `entryShapes(source) disagrees on: ${fbBad.join(', ')}` : 'entryShapes(source) lists the same entries and argument names as the ABI');

    const lockId = 'ab'.repeat(32);
    const rows = [{ id: lockId, name: exp.contract, address: '', script_hash: '', redeem_hex: redeemHex, entries }];
    const model = SE.lockEntryModel(rows, [{ tx: lockId, source, redeemHex }]);
    const lock = model[0];
    const notWired = [];
    const labelNotes = [];
    const defaultTexts = [];
    let nextNull = 0;
    let prepared = 0;
    for (const e of Object.keys(abiEntries)) {
      const entry = lock.entries.find((x) => x.name === e);
      if (!entry) { notWired.push(`${e}: not in model`); continue; }
      if (!entry.logic) notWired.push(`${e}: no source logic`);
      const args = Object.fromEntries(entry.args.map((a) => [a.name, dummyArg(a.type)]));
      const checked = SE.validateWalletRequest({ items: [{ lock: 0, entry: e, args }] }, model);
      if (!checked.ok) { notWired.push(`${e}: ${checked.reason}`); continue; }
      const req = SE.prepareWalletRequest(checked.items, model, rows);
      const item = req.items[0];
      if (!item || item.entry !== e || Object.keys(item.args).length !== entry.args.length || req.signed !== false || req.sendsKas !== false) notWired.push(`${e}: prepared request shape`);
      else prepared += 1;
      if (!item?.next_output) nextNull += 1;
      // R2-G1: mirror EntryButtonBody. With no label, text = defaultEntryButtonText(entry.name)
      // (imported from frontend lib/entryArgs.js, the same function studioTools.jsx calls); the shown text must pass the label rule.
      const shownText = F.entryArgs.defaultEntryButtonText(e);
      const lbl = F.labels.validateButtonLabel(shownText);
      if (!lbl.ok) labelNotes.push(`${e} -> "${shownText}": ${lbl.reason}`);
      else defaultTexts.push(`${e} -> ${shownText}`);
    }
    rec(C, 'studio.buttons', notWired.length ? 'FAIL' : 'PASS', notWired.length ? notWired.join('; ') : `${prepared} entry buttons prepare a request with one field per argument`);
    // With no label (or a refused one) EntryButtonBody shows entry.name as the button text, unchecked.
    // Guard: EntryButtonBody must still fall back to defaultEntryButtonText, not the raw entry name.
    const usesDefault = /checked\.ok\s*\?\s*checked\.label\s*:\s*defaultEntryButtonText\(entry\.name\)/.test(studioToolsSrc);
    if (!usesDefault) labelNotes.push('studioTools.jsx EntryButtonBody no longer uses checked.ok ? checked.label : defaultEntryButtonText(entry.name)');
    rec(C, 'studio.default_label', labelNotes.length ? 'FAIL' : 'PASS', labelNotes.length ? `default button text breaks the label rule: ${labelNotes.join('; ')}` : `every default button text (defaultEntryButtonText) passes validateButtonLabel: ${defaultTexts.join('; ')}`);
    rec(C, 'studio.opcodes', lock.opcodes.length ? 'PASS' : 'FAIL', `${lock.opcodes.length} opcodes read from the redeem (script-wide)`);
    rec(C, 'studio.next_output', nextNull === 0 ? 'PASS' : 'FAIL', `${nextNull} of ${Object.keys(abiEntries).length} prepared requests have next_output null (no next_output_plan)`);
    const mass = SE.estimateRequestMass(model, [{ lock: 0, entry: Object.keys(abiEntries)[0] }]);
    rec(C, 'studio.mass_estimate', 'INFO', `estimate ${mass.mass} of ${mass.limit}${mass.over ? ' (over: Studio warns)' : ''}`);

    const sigArgs = entries.flatMap((e) => e.args.filter((a) => /^(sig|datasig)$/.test(a.type)).map((a) => `${e.name}.${a.name}`));
    if (sigArgs.length) {
      const handled = /type\s*===\s*['"](sig|datasig)['"]|['"]sig['"]\s*===\s*\w+\.type|walletFilled|wallet_filled|fromWallet/.test(studioToolsSrc);
      rec(C, 'studio.sig_args_wallet_filled', handled ? 'PASS' : 'FAIL',
        handled ? 'sig/datasig arguments are filled by the wallet' : `${sigArgs.length} sig/datasig argument(s) render as plain text inputs the visitor must type (${sigArgs.slice(0, 4).join(', ')}${sigArgs.length > 4 ? ', ...' : ''}); studioTools.jsx EntryButtonBody has no wallet-filled path`);
    }
    if (exp.state_fields) {
      const has = Array.isArray(lock.state_fields) || Array.isArray(rows[0].runtime_state) || Object.prototype.hasOwnProperty.call(lock, 'state');
      rec(C, 'studio.state_fields', has ? 'PASS' : 'FAIL', has ? 'lock model carries state fields' : `lockEntryModel row keys: ${Object.keys(lock).join(', ')}; state fields ${exp.state_fields.join(', ')} have no place in the request`);
    }
    if (exp.multi_input) {
      const probe = SE.validateWalletRequest({ items: [{ lock: 0, entry: Object.keys(abiEntries)[0], args: {}, extra_inputs: [{ lock: 0 }] }] }, model);
      const carried = probe.ok && probe.items[0] && Object.prototype.hasOwnProperty.call(probe.items[0], 'extra_inputs');
      rec(C, 'spend.extra_inputs', carried ? 'PASS' : 'FAIL', carried ? 'request carries extra inputs' : 'validateWalletRequest drops extra_inputs; a prepared request spends one coin per item, and covenant_exec refuses extra_inputs', { task: exp.multi_input });
    }
    if (exp.outside_witness) {
      // B3: outside signature on the unsigned request. The request has no slot for it today.
      const req = SE.prepareWalletRequest([{ lock: 0, entry: Object.keys(abiEntries)[0], args: {} }], model, rows);
      const slot = req.items[0] && ('outside_witness' in req.items[0] || 'outside_signature' in req.items[0]);
      rec(C, 'spend.outside_witness', slot ? 'PASS' : 'FAIL', slot ? 'request has an outside witness slot' : 'prepared request has no outside signature / witness slot or sighash commitment', { task: 'B3' });
    }
  }
}
if (apiDown && !NO_API) results.cannot_verify = 'compile API not reachable';

// ---- summary -------------------------------------------------------------------------------------
if (SELFTEST) {
  summarize(results);
  const planted = results.programs.find((p) => p.program === 'c01_single_entry.sil')?.checks.find((c) => c.id === 'abi.entries');
  if (!planted || planted.status !== 'FAIL') die(1, 'SELFTEST FAILED: a planted wrong expectation did not turn abi.entries red');
  console.log('SELFTEST OK: a planted wrong expectation turned c01 abi.entries red. Results not written.');
  rmSync(WORK, { recursive: true, force: true });
  process.exit(0);
}

results.finished = new Date().toISOString();
const all = writeReports(results);
const S = results.summary;
console.log(JSON.stringify(S));
console.log(`results: ${path.join(RESULTS, 'latest.md')}`);
if (results.cannot_verify) process.exit(2);
process.exit(S.FAIL > 0 ? 1 : 0);
