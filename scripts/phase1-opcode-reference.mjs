// Feed the offline matrix from the exact Atlas, UI reference and compiler examples.
// The WASM enum is intentionally old. Verify serialized P2SH locks, not VM support.
import { readFileSync } from 'node:fs';
import { strict as assert } from 'node:assert';
import { blake2b } from '../frontend/node_modules/@noble/hashes/blake2b.js';
import * as wasm from '../frontend/node_modules/@onekeyfe/kaspa-wasm/kaspa.js';
import { opcodeReference, opcodeCategory, FAILS_WHEN_RUN } from '../frontend/src/lib/opcodeReference.js';
import { opcodeCapabilities } from '../frontend/src/lib/opcodeCapabilities.js';
import { OPCODE_SAME_LOGIC } from '../frontend/src/lib/opcodeSameLogic.js';

import lessons from '../frontend/src/lib/opcodeLessonsData.js';

const read = p => readFileSync(new URL('../' + p, import.meta.url));
assert.equal(JSON.parse(read('frontend/node_modules/@onekeyfe/kaspa-wasm/package.json')).version, '1.0.2');
const atlas = JSON.parse(read('docs/covenant-lab/covenant-atlas.json'));
const palette = JSON.parse(read('frontend/src/lib/buildPaletteOpcodes.json'));
const copy = JSON.parse(read('frontend/src/generated/covenant-atlas.json'));
assert.deepEqual(copy.opcodes.table, atlas.opcodes.table);
const module = await WebAssembly.compile(read('frontend/node_modules/@onekeyfe/kaspa-wasm/kaspa_bg.wasm.bin'));
wasm.initSync({ module });
const rows = atlas.opcodes.table.map(row => {
  const name = row.covenant_era_overlay?.name || row.name;
  const { stack, text } = opcodeReference(name, row.byte, row.class);
  const family = opcodeCategory(row.byte, row.class);
  const rules = Object.keys(palette.rules).filter(k => palette.rules[k].opcodes.includes(name));
  const alternative = OPCODE_SAME_LOGIC[name];
  const support = opcodeCapabilities({byte:row.byte,name,klass:row.class,stack});
  if (!row.engine_executable) {
    for(const ids of Object.values(support.fixtures)) assert.equal(ids.length,0,name);
  } else if (row.byte>0x60) {
    assert.deepEqual([...support.fixtures.build].sort(), [...rules].sort(), name);
  }
  const wasmName = wasm.Opcodes[row.byte];
  assert.ok(wasmName);
  const script = Uint8Array.of(row.byte);
  const builder = new wasm.ScriptBuilder();
  builder.addOps(script);
  const lock = builder.createPayToScriptHashScript();
  assert.equal(lock.version, 0);
  assert.equal(lock.script, 'aa20' + Buffer.from(blake2b(script, { dkLen: 32 })).toString('hex') + '87');
  lock.free();
  builder.free();
  return {
    byte: row.byte, hex: row.hex, name, family, stack, text, wasmName, rules, support,
    evidence: {
      rejectedWith: lessons.errors[row.byte],
      compileOnly: lessons.compileOnly[row.byte]?.id || null,
      lessons: lessons.examples.filter(ex => Object.hasOwn(ex.anchors, row.byte))
        .map(ex => ({id:ex.id, actor:ex.actor || null, offset:ex.anchors[row.byte], version:ex.binding ? 1 : 0})),
    },
    fails: FAILS_WHEN_RUN.has(name), admitted: row.engine_executable,
    activation: row.covenant_era_overlay?.mainnet_live,
    studio: alternative?.kind, equivalents: alternative?.uses,
  };
});
console.log(JSON.stringify(rows));
