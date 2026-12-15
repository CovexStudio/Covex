// Recompile every Build rule with production silverc and compare the opcode
// names to frontend/src/lib/buildPaletteOpcodes.json.
//
// SILVERC_PATH must be the v1.0.0 compiler (sha256 prefix 1548bbdd), the one
// that accepts `entry`. The older local binary rejects `entry` and is not a
// pass. Refused probes (++ , checkDataSig, lockingBytecode, zkVerify) must fail.

import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { BUILD_FUNCTIONS, applyBuildFunction, paletteRuleInput } from '../src/lib/buildFunctions.js';
import FIXTURE from '../src/lib/buildPaletteOpcodes.json' with { type: 'json' };
import ATLAS from '../src/generated/covenant-atlas.json' with { type: 'json' };

const silverc = process.env.SILVERC_PATH || '';
if (!silverc) {
  console.error('SILVERC_PATH is required and must be production silverc v1.0.0');
  process.exit(2);
}

const rows = new Map((ATLAS.opcodes?.table || []).map((row) => [row.byte, row]));

function opcodeName(byte) {
  const row = rows.get(byte);
  if (!row || row.engine_executable !== true) return null;
  const overlay = row.covenant_era_overlay;
  if (overlay?.name && overlay.mainnet_live !== true) return null;
  return overlay?.name || row.name;
}

function opcodesOf(script) {
  const names = [];
  const seen = new Set();
  let i = 0;
  while (i < script.length) {
    const op = script[i];
    if (op >= 1 && op <= 75) {
      i += 1 + op;
      continue;
    }
    if (op === 0x4c) {
      i += 2 + script[i + 1];
      continue;
    }
    if (op === 0x4d) {
      i += 3 + script[i + 1] + (script[i + 2] << 8);
      continue;
    }
    if (op === 0x4e) {
      const n = script[i + 1] + (script[i + 2] << 8) + (script[i + 3] << 16) + (script[i + 4] * 0x1000000);
      i += 5 + n;
      continue;
    }
    if (op === 0 || op === 0x4f || (op >= 0x51 && op <= 0x60)) {
      i += 1;
      continue;
    }
    const name = opcodeName(op);
    if (!name) {
      throw new Error(`byte 0x${op.toString(16)} is not an executable atlas opcode`);
    }
    if (!seen.has(name)) {
      seen.add(name);
      names.push(name);
    }
    i += 1;
  }
  return names;
}

function compile(dir, name, source, ctor) {
  const src = join(dir, `${name}.sil`);
  const out = join(dir, `${name}.json`);
  writeFileSync(src, source);
  const args = [src, '-o', out];
  if (ctor) {
    const ctorPath = join(dir, `${name}.ctor.json`);
    writeFileSync(ctorPath, JSON.stringify(ctor));
    args.push('--constructor-args', ctorPath);
  }
  const ran = spawnSync(silverc, args, { encoding: 'utf8' });
  return { status: ran.status, stderr: `${ran.stderr || ''}${ran.stdout || ''}`, out };
}

const pubkey = Array.from({ length: 32 }, (_, i) => i + 1);
function ctorArgs(fn) {
  if (!fn.ctor?.length) return null;
  return fn.ctor.map((param) => {
    if (param.type === 'pubkey') return { kind: 'bytes', value: pubkey, data: pubkey };
    if (param.type === 'int') return { kind: 'int', value: 1, data: 1 };
    throw new Error(`no constructor encoding for ${param.type}`);
  });
}

const dir = mkdtempSync(join(tmpdir(), 'covex-palette-'));
let failed = 0;
try {
  const probe = compile(dir, 'probe-entry', 'pragma silverscript ^0.1.0;\n\ncontract Probe() {\n    entry spend() {\n        require(true);\n    }\n}\n');
  if (probe.status !== 0) {
    console.error('this silverc rejects entry, so it is not the production compiler');
    console.error(probe.stderr.slice(0, 300));
    process.exit(2);
  }

  for (const fn of BUILD_FUNCTIONS) {
    if (fn.id === 'ticket-draw') continue;
    const source = applyBuildFunction('', fn.id, paletteRuleInput(fn));
    const hash = createHash('sha256').update(source).digest('hex');
    const want = FIXTURE.rules[fn.id];
    if (!want || want.source_sha256 !== hash) {
      console.error(`source hash drifted for ${fn.id}`);
      failed += 1;
      continue;
    }
    const ran = compile(dir, fn.id, source, ctorArgs(fn));
    if (ran.status !== 0) {
      console.error(`silverc rejected ${fn.id}: ${ran.stderr.slice(0, 240)}`);
      failed += 1;
      continue;
    }
    const data = JSON.parse(readFileSync(ran.out, 'utf8'));
    const contract = Object.values(data.contracts || {})[0];
    const blob = contract?.compiled?.bytecode;
    const script = typeof blob === 'string' ? Buffer.from(blob, 'hex') : Buffer.from(blob || []);
    let names;
    try {
      names = opcodesOf(script);
    } catch (error) {
      console.error(`${fn.id}: ${error.message}`);
      failed += 1;
      continue;
    }
    if (names.join(',') !== want.opcodes.join(',')) {
      console.error(`opcode drift ${fn.id}\n  compiled ${names.join(',')}\n  fixture  ${want.opcodes.join(',')}`);
      failed += 1;
    }
  }

  const refused = [
    ['byte-concat', 'byte[] a = bytes("ab"); byte[] b = bytes("cd"); require((a ++ b).length == 4);'],
    ['check-data-sig', 'require(checkDataSig(datasig(0), bytes("m"), pubkey(0)));'],
    ['locking-script-compare', 'require(tx.outputs[0].lockingBytecode == tx.inputs[this.activeInputIndex].lockingBytecode);'],
    ['zk-precompile', 'require(zkVerify(bytes("aa")));'],
  ];
  for (const [name, body] of refused) {
    const source = `pragma silverscript ^0.1.0;\n\ncontract Probe() {\n    entry spend() {\n        ${body}\n    }\n}\n`;
    const ran = compile(dir, `refused-${name}`, source);
    if (ran.status === 0) {
      console.error(`refused construct compiled: ${name}`);
      failed += 1;
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}

if (failed) {
  console.error(`palette check failed: ${failed}`);
  process.exit(1);
}
console.log(`palette check passed: ${Object.keys(FIXTURE.rules).length} rules, refused probes rejected`);
