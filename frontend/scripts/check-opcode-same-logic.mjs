// Compile every source in src/lib/opcodeSameLogic.js with production silverc and check
// the bytes: an `emits` source must contain its opcode, a `same-logic` source must not need
// the missing byte and must contain every byte listed in `uses`.
// Usage: SILVERC_PATH=/usr/local/bin/silverc node scripts/check-opcode-same-logic.mjs
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { OPCODE_SAME_LOGIC } from '../src/lib/opcodeSameLogic.js';

const BYTE = {
  OpIf: 0x63, OpNotIf: 0x64, OpVerify: 0x69, OpEqualVerify: 0x88, OpXor: 0x86, Op1Add: 0x8b, Op1Sub: 0x8c,
  OpNegate: 0x8f, OpAbs: 0x90, OpNot: 0x91, OpAdd: 0x93, OpSub: 0x94, OpLessThan: 0x9f, OpGreaterThan: 0xa0,
  OpMin: 0xa3, OpMax: 0xa4, OpInvert: 0x83, OpCheckMultiSigECDSA: 0xa9, OpCheckSigECDSA: 0xab, OpCheckSig: 0xac,
  OpCheckSigVerify: 0xad, OpCheckMultiSig: 0xae, OpCheckMultiSigVerify: 0xaf, OpAuthOutputCount: 0xcb,
  OpAuthOutputIdx: 0xcc, OpInputCovenantId: 0xcf, OpCovInputCount: 0xd0, OpCovInputIdx: 0xd1,
  OpCovOutputCount: 0xd2, OpCovOutputIdx: 0xd3, OpOutputCovenantId: 0xd5, OpOutputAuthorizingInput: 0xd6,
};

const silverc = process.env.SILVERC_PATH || '';
if (!silverc) { console.error('SILVERC_PATH is required'); process.exit(2); }
const sha = createHash('sha256').update(readFileSync(silverc)).digest('hex');
if (!sha.startsWith('1548bbdd442ae3bc')) { console.error(`silverc sha ${sha.slice(0, 16)} is not the pinned compiler`); process.exit(2); }

function opcodes(script) {
  const seen = new Set();
  for (let i = 0; i < script.length;) {
    const op = script[i];
    if (op >= 1 && op <= 75) { i += 1 + op; continue; }
    if (op === 0x4c) { i += 2 + script[i + 1]; continue; }
    if (op === 0x4d) { i += 3 + script[i + 1] + (script[i + 2] << 8); continue; }
    if (op === 0x4e) { i += 5 + (script[i + 1] | (script[i + 2] << 8) | (script[i + 3] << 16)) + script[i + 4] * 0x1000000; continue; }
    seen.add(op); i += 1;
  }
  return seen;
}

function ctorFor(source) {
  const params = (source.match(/contract\s+\w+\(([^)]*)\)/)?.[1] || '').split(',').map((p) => p.trim()).filter(Boolean);
  return params.map((p) => {
    const type = p.split(/\s+/)[0];
    if (type === 'int') return { kind: 'int', value: 1, data: 1 };
    const len = type === 'pubkey' ? 32 : Number(type.match(/^byte\[(\d+)\]$/)?.[1] || 0);
    if (!len) throw new Error(`no sample value for ${type}`);
    const bytes = Array.from({ length: len }, (_, i) => (type === 'byte[33]' && i === 0 ? 2 : 17));
    return { kind: 'bytes', value: bytes, data: bytes };
  });
}

const dir = mkdtempSync(join(tmpdir(), 'same-logic-'));
let failed = 0;
let checked = 0;
try {
  for (const [name, row] of Object.entries(OPCODE_SAME_LOGIC)) {
    if (!row.source) continue;
    checked += 1;
    const src = join(dir, `${name}.sil`);
    const ctor = join(dir, `${name}.ctor.json`);
    const out = join(dir, `${name}.json`);
    writeFileSync(src, row.source);
    writeFileSync(ctor, JSON.stringify(ctorFor(row.source)));
    const run = spawnSync(silverc, [src, '--ctor', ctor, '-o', out], { encoding: 'utf8' });
    if (run.status !== 0) { failed += 1; console.error(`FAIL ${name}: ${(run.stderr || run.stdout).trim().split('\n')[0]}`); continue; }
    const art = JSON.parse(readFileSync(out, 'utf8'));
    const ops = opcodes(Object.values(art.contracts)[0].compiled.bytecode);
    const want = row.kind === 'emits' ? [name] : row.uses;
    const missing = want.filter((op) => !ops.has(BYTE[op]));
    const leaked = row.kind === 'same-logic' && ops.has(BYTE[name]);
    if (missing.length || leaked) { failed += 1; console.error(`FAIL ${name}: missing ${missing.join(' ')}${leaked ? ' emits the byte it replaces' : ''}`); continue; }
    console.log(`ok   ${name} (${row.kind})`);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log(`${checked - failed} of ${checked} sources compile with the expected bytes`);
process.exit(failed ? 1 : 0);
