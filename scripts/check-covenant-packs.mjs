#!/usr/bin/env node
// check-covenant-packs.mjs - the covenant pack gate (Atlas phase 5a).
//
// Packs are DATA and hostile input by construction. This gate validates every pack it can
// find (the in-repo neutral fixture, plus any owner-registered packs under
// shared/covenant-packs/registry/ and frontend/src/packs/) and holds five promises, each
// with a planted-red selftest:
//
//   1. SCHEMA: the pack validates against shared/covenant-packs/pack.schema.json (walker
//      refuses unknown keywords with exit 2, so the schema cannot outgrow its gate).
//   2. COMMITMENT TRUTH: every script_commitment is recomputed from the carried redeem
//      with this gate's own blake2b-256. The implementation self-checks against the
//      platform's blake2b-512 on a known vector at startup (exit 2 on mismatch), and is
//      pinned to the CONSENSUS blake2b256 through the neutral fixture, which the Rust
//      grader covenant_builder::tests::covenant_pack_fixtures verifies with the real
//      thing on every CI run. Two implementations, one committed fixture, no drift.
//   3. NO MARKUP: no pack string carries an angle bracket; rendering additionally escapes
//      to the ui_generator standard, but the gate refuses at the source.
//   4. NO STORED REALITY: keys matching enforcement-reality or banner wording are
//      violations; a pack can never restyle what the chain enforces.
//   5. SIZE CAP: a pack file over 65536 bytes is refused.
//
// Also: descriptor_kind must be a decompiler roster kind (from the generated Atlas), no
// pack string may look like a payment destination, and the Rust twin must stay wired into
// the ci-local fast slice or this gate goes red.
//
// Exit codes: 0 pass; 1 violation; 2 cannot verify.
//
// Usage: node scripts/check-covenant-packs.mjs [--pack FILE ...] [--root DIR]
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const ROOT = (() => {
  const i = args.indexOf('--root');
  return path.resolve(i >= 0 && args[i + 1] ? args[i + 1] : path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
})();
const EXTRA_PACKS = [];
for (let i = 0; i < args.length; i++) if (args[i] === '--pack' && args[i + 1]) EXTRA_PACKS.push(args[++i]);

const die = (code, msg) => { console.error(msg); process.exit(code); };
const SIZE_CAP = 65536;

// ---- blake2b (RFC 7693), unkeyed, arbitrary digest length ----------------------------------

const IV = [
  0x6a09e667f3bcc908n, 0xbb67ae8584caa73bn, 0x3c6ef372fe94f82bn, 0xa54ff53a5f1d36f1n,
  0x510e527fade682d1n, 0x9b05688c2b3e6c1fn, 0x1f83d9abfb41bd6bn, 0x5be0cd19137e2179n,
];
const SIGMA = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
  [14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3],
  [11, 8, 12, 0, 5, 2, 15, 13, 10, 14, 3, 6, 7, 1, 9, 4],
  [7, 9, 3, 1, 13, 12, 11, 14, 2, 6, 5, 10, 4, 0, 15, 8],
  [9, 0, 5, 7, 2, 4, 10, 15, 14, 1, 11, 12, 6, 8, 3, 13],
  [2, 12, 6, 10, 0, 11, 8, 3, 4, 13, 7, 5, 15, 14, 1, 9],
  [12, 5, 1, 15, 14, 13, 4, 10, 0, 7, 6, 3, 9, 2, 8, 11],
  [13, 11, 7, 14, 12, 1, 3, 9, 5, 0, 15, 4, 8, 6, 2, 10],
  [6, 15, 14, 9, 11, 3, 0, 8, 12, 2, 13, 7, 1, 4, 10, 5],
  [10, 2, 8, 4, 7, 6, 1, 5, 15, 11, 9, 14, 3, 12, 13, 0],
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
  [14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3],
];
const M64 = (1n << 64n) - 1n;
const rotr = (x, n) => ((x >> n) | (x << (64n - n))) & M64;

function compress(h, block, t, last) {
  const m = new Array(16);
  for (let i = 0; i < 16; i++) {
    let w = 0n;
    for (let j = 7; j >= 0; j--) w = (w << 8n) | BigInt(block[i * 8 + j]);
    m[i] = w;
  }
  const v = h.concat(IV.slice());
  // Pack files are capped far below 2^64 bytes, so the high word of the offset is always
  // zero; only the low word is folded in.
  v[12] ^= BigInt(t) & M64;
  if (last) v[14] = (~v[14]) & M64;
  const G = (a, b, c, d, x, y) => {
    v[a] = (v[a] + v[b] + x) & M64;
    v[d] = rotr(v[d] ^ v[a], 32n);
    v[c] = (v[c] + v[d]) & M64;
    v[b] = rotr(v[b] ^ v[c], 24n);
    v[a] = (v[a] + v[b] + y) & M64;
    v[d] = rotr(v[d] ^ v[a], 16n);
    v[c] = (v[c] + v[d]) & M64;
    v[b] = rotr(v[b] ^ v[c], 63n);
  };
  for (let r = 0; r < 12; r++) {
    const s = SIGMA[r];
    G(0, 4, 8, 12, m[s[0]], m[s[1]]);
    G(1, 5, 9, 13, m[s[2]], m[s[3]]);
    G(2, 6, 10, 14, m[s[4]], m[s[5]]);
    G(3, 7, 11, 15, m[s[6]], m[s[7]]);
    G(0, 5, 10, 15, m[s[8]], m[s[9]]);
    G(1, 6, 11, 12, m[s[10]], m[s[11]]);
    G(2, 7, 8, 13, m[s[12]], m[s[13]]);
    G(3, 4, 9, 14, m[s[14]], m[s[15]]);
  }
  for (let i = 0; i < 8; i++) h[i] = (h[i] ^ v[i] ^ v[i + 8]) & M64;
}

function blake2b(data, outLen) {
  const h = IV.slice();
  h[0] ^= 0x01010000n ^ BigInt(outLen);
  let t = 0;
  let i = 0;
  // Every block except the last is full; an empty message still compresses one zero block.
  while (data.length - i > 128) {
    const block = data.subarray(i, i + 128);
    t += 128;
    compress(h, block, t, false);
    i += 128;
  }
  const lastLen = data.length - i;
  const block = new Uint8Array(128);
  block.set(data.subarray(i));
  t += lastLen;
  compress(h, block, t, true);
  const out = new Uint8Array(outLen);
  for (let k = 0; k < outLen; k++) out[k] = Number((h[k >> 3] >> BigInt(8 * (k & 7))) & 0xffn);
  return out;
}

const hex = (u8) => [...u8].map((b) => b.toString(16).padStart(2, '0')).join('');

// Self-check the implementation against the platform's blake2b-512 before trusting it.
{
  const probe = new TextEncoder().encode('covex-pack-gate-selfcheck');
  let platform;
  try {
    platform = createHash('blake2b512').update(probe).digest('hex');
  } catch {
    die(2, 'CANNOT VERIFY: this platform has no blake2b512 to self-check the pack hash against');
  }
  if (hex(blake2b(probe, 64)) !== platform) {
    die(2, 'CANNOT VERIFY: the pack gate blake2b self-check failed against the platform hash; refusing to grade commitments with an unproven implementation');
  }
}
const blake2b256hex = (bytes) => hex(blake2b(bytes, 32));

// ---- load contract surfaces -----------------------------------------------------------------

const loadJson = (p, what) => {
  if (!existsSync(p)) die(2, `CANNOT VERIFY: ${what} missing: ${p}`);
  try {
    return JSON.parse(readFileSync(p, 'utf8').replace(/\r\n/g, '\n'));
  } catch (e) {
    die(2, `CANNOT VERIFY: ${what} is not valid JSON: ${e.message}`);
    return null;
  }
};

const schema = loadJson(path.join(ROOT, 'shared', 'covenant-packs', 'pack.schema.json'), 'pack schema');
const atlas = loadJson(path.join(ROOT, 'docs', 'covenant-lab', 'covenant-atlas.json'), 'generated Atlas');
const rosterIds = new Set((atlas.kind_roster?.kinds || []).map((k) => k.id));
if (rosterIds.size === 0) die(2, 'CANNOT VERIFY: the Atlas roster is empty');

// ---- collect packs --------------------------------------------------------------------------

const packFiles = [];
const FIXTURE = path.join(ROOT, 'tests', 'fixtures', 'pack_fixtures', 'neutral-pack.json');
if (existsSync(FIXTURE)) packFiles.push(FIXTURE);
for (const dir of [path.join(ROOT, 'shared', 'covenant-packs', 'registry'), path.join(ROOT, 'frontend', 'src', 'packs')]) {
  if (!existsSync(dir)) continue;
  for (const f of readdirSync(dir)) if (f.endsWith('.json')) packFiles.push(path.join(dir, f));
}
packFiles.push(...EXTRA_PACKS.map((p) => path.resolve(p)));
if (packFiles.length === 0) {
  die(2, 'CANNOT VERIFY: no pack files found anywhere (the neutral fixture is expected in-repo), so this gate grades nothing');
}

// ---- validate -------------------------------------------------------------------------------

const violations = [];
const flag = (msg) => violations.push(msg);
const REALITY_KEY = /reality|banner|enforc/i;
const DESTINATION = /kaspa:[a-z0-9]{6,}/i;

const IGNORED = new Set(['$schema', '$id', 'title', 'description']);
const KNOWN = new Set(['type', 'properties', 'required', 'additionalProperties', 'items', 'const', 'minItems', 'minLength', 'maxLength', 'pattern']);

function validate(node, sub, at) {
  for (const k of Object.keys(sub)) {
    if (!KNOWN.has(k) && !IGNORED.has(k)) die(2, `CANNOT VERIFY: schema keyword '${k}' (at ${at}) is not implemented by this walker`);
  }
  if (sub.const !== undefined && node !== sub.const) { flag(`${at}: must equal ${JSON.stringify(sub.const)}`); return; }
  const t = Array.isArray(node) ? 'array' : node === null ? 'null' : typeof node;
  if (sub.type && t !== sub.type) { flag(`${at}: expected ${sub.type}, got ${t}`); return; }
  if (sub.type === 'string') {
    if (sub.minLength !== undefined && node.length < sub.minLength) flag(`${at}: shorter than ${sub.minLength}`);
    if (sub.maxLength !== undefined && node.length > sub.maxLength) flag(`${at}: longer than ${sub.maxLength}`);
    if (sub.pattern && !new RegExp(sub.pattern).test(node)) flag(`${at}: does not match ${sub.pattern}`);
  }
  if (sub.type === 'array') {
    if (sub.minItems !== undefined && node.length < sub.minItems) flag(`${at}: fewer than ${sub.minItems} item(s)`);
    if (sub.items) node.forEach((el, i) => validate(el, sub.items, `${at}[${i}]`));
  }
  if (sub.type === 'object') {
    for (const req of sub.required || []) if (!(req in node)) flag(`${at}: missing required '${req}'`);
    for (const [key, val] of Object.entries(node)) {
      if (sub.properties && Object.prototype.hasOwnProperty.call(sub.properties, key)) {
        validate(val, sub.properties[key], `${at}.${key}`);
      } else if (sub.additionalProperties === false) {
        flag(`${at}: unexpected key '${key}'`);
      }
    }
  }
}

let graded = 0;
for (const file of packFiles) {
  const rel = path.relative(ROOT, file).replace(/\\/g, '/');
  const bytes = statSync(file).size;
  if (bytes > SIZE_CAP) {
    flag(`${rel}: pack file is ${bytes} bytes, over the ${SIZE_CAP}-byte cap`);
    continue;
  }
  let pack;
  try {
    pack = JSON.parse(readFileSync(file, 'utf8').replace(/\r\n/g, '\n'));
  } catch (e) {
    flag(`${rel}: not valid JSON (${e.message})`);
    continue;
  }
  graded++;
  validate(pack, schema, rel);
  // Hostile-input rules beyond structure. The hex-bearing fields (redeem_hex,
  // script_commitment) are exempt from the free-text scans: the schema already pins them
  // to hex and the commitment recompute grades their content.
  (function walk(node, at, keyName) {
    if (Array.isArray(node)) { node.forEach((v, i) => walk(v, `${at}[${i}]`, keyName)); return; }
    if (node && typeof node === 'object') {
      for (const [k, v] of Object.entries(node)) {
        if (REALITY_KEY.test(k)) flag(`${at}.${k}: packs may not store enforcement-reality or banner wording`);
        walk(v, `${at}.${k}`, k);
      }
      return;
    }
    if (typeof node !== 'string') return;
    if (/[<>]/.test(node)) flag(`${at}: pack strings may not carry markup (angle brackets)`);
    if (DESTINATION.test(node)) flag(`${at}: a pack string may never carry a payment-destination-shaped value`);
    if (keyName !== 'redeem_hex' && keyName !== 'script_commitment' && keyName !== 'script_commitments' && keyName !== '_comment') {
      // Reality wording is not storable in VALUES either (the phase 5 critic found the
      // key-only scan let a reality-claiming display label through green).
      if (/reality|enforc|guarante|trustless|banner|consensus/i.test(node)) {
        flag(`${at}: pack strings may not carry enforcement-reality wording (found in the value)`);
      }
      // A display string has no business carrying a 40+ character machine run: that is
      // how a bare address or smuggled hex rides a label past the scheme-based scan.
      if (/[a-z0-9]{40,}/i.test(node)) {
        flag(`${at}: pack display strings may not carry long machine runs (addresses and hex belong in their typed fields)`);
      }
    }
  })(pack, rel, '');
  const recognized = new Set(pack.recognition?.script_commitments || []);
  if (recognized.size !== (pack.recognition?.script_commitments || []).length) {
    flag(`${rel}: duplicate script commitments in the recognition set`);
  }
  // Every recognized commitment must be BACKED by carried covenant evidence: the phase 5
  // critic planted an evidence-free commitment in the recognition set and the gate said
  // clean, contradicting the recompute promise. Recognition without evidence is refused.
  for (const rc of recognized) {
    if (!(pack.covenants || []).some((c) => c && c.script_commitment === rc)) {
      flag(`${rel}: recognition commitment ${String(rc).slice(0, 12)}... carries no covenant evidence, so it cannot be recomputed`);
    }
  }
  for (const [i, c] of (pack.covenants || []).entries()) {
    const at = `${rel}.covenants[${i}]`;
    if (!recognized.has(c.script_commitment)) flag(`${at}: script_commitment is not in the pack's recognition set`);
    if (c.descriptor_kind && !rosterIds.has(c.descriptor_kind)) {
      flag(`${at}: descriptor_kind '${c.descriptor_kind}' is not a decompiler roster kind`);
    }
    if (typeof c.redeem_hex === 'string' && /^[0-9a-f]+$/.test(c.redeem_hex) && c.redeem_hex.length % 2 === 0) {
      const redeem = Uint8Array.from(c.redeem_hex.match(/../g).map((b) => parseInt(b, 16)));
      const got = blake2b256hex(redeem);
      if (got !== c.script_commitment) {
        flag(`${at}: script_commitment does not match blake2b-256 of the carried redeem (got ${got})`);
      }
    } else {
      flag(`${at}: redeem_hex is not whole-byte hex, so the commitment cannot be verified`);
    }
  }
}
if (graded === 0) die(2, 'CANNOT VERIFY: zero packs graded');

// The Rust twin (real consensus blake2b256 + decode-verified fixtures) must stay wired.
const builderSrc = readFileSync(path.join(ROOT, 'backend', 'src', 'covenant_builder.rs'), 'utf8');
if (!/mod covenant_pack_fixtures/.test(builderSrc)) {
  flag('backend/src/covenant_builder.rs no longer carries covenant_pack_fixtures; the fixture commitments are ungraded by the consensus hash');
}
const ciLocal = readFileSync(path.join(ROOT, 'scripts', 'ci-local.sh'), 'utf8');
if (!/^[^#\n]*covenant_pack_fixtures::/m.test(ciLocal)) {
  flag('scripts/ci-local.sh fast slice does not run covenant_pack_fixtures:: on a live line');
}

if (violations.length) {
  console.error(`PACK GATE RED: ${violations.length} violation(s):`);
  for (const v of violations) console.error(`  - ${v}`);
  process.exit(1);
}
console.log(`OK: ${graded} pack(s) graded clean (schema, commitments recomputed, no markup, no stored reality, size cap ${SIZE_CAP}).`);
