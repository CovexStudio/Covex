// Display recorded evidence only. None of these examples change the editor,
// signing policy, funding rules, or dynamic simulation of a user's project.
import atlas from '../generated/covenant-atlas.json';
import * as actors from './argentProbe.js';
import { opcodeCapabilities } from './opcodeCapabilities.js';
import { sameLogicFor } from './opcodeSameLogic.js';
import lessons from './opcodeLessonsData.js';
import probes from './opcodeProbeIndex.js';

const byByte = Array.from({ length: 256 }, () => ({ argent: [] }));
for (const example of lessons.examples) {
  for (const byte of Object.keys(example.anchors)) {
    const index = byByte[byte];
    if (example.actor) index.argent.push(example);
    else index.silver = example;
  }
}

const limitations = {
  0xa6: 'A real proof and its verification data are required. No proof was generated or verified.',
  0xad: 'No valid transaction signature was supplied to this case.',
  0xd4: 'This example supplies no selected-chain accessor or retained block.',
  0xd7: 'A Schnorr signature over the matching message digest is required.',
  0xd8: 'An ECDSA signature over the matching message digest is required.',
};
const status = {
  data: 'Data only',
  skip: 'Skipped instruction',
  covenant: 'Bound v1 transaction',
  execute: 'Executed in v0',
  literal: 'Constant pushed',
  push: 'Payload pushed',
};

function explain(byte, mode) {
  if (mode === 'data') return 'The passing script pushes this byte as data. The failing script places it in an untaken branch where the VM still forbids it.';
  if (mode === 'skip') return 'The passing script skips this instruction. Reaching it fails in this fixture. ' + (limitations[byte] || '');
  if (mode === 'covenant') return 'The input authorizes one bound output. The rejected script runs the instruction without its operands.';
  if (mode === 'push') return 'The script pushes a payload and checks its length. Removing one payload byte makes the push incomplete.';
  if (mode === 'literal') return 'Both scripts drop this constant. The last item determines whether the script passes.';
  if (byte === 0xab || byte === 0xac) return 'An empty signature yields false. The passing script negates it. No signature was verified.';
  if ([0xa9, 0xae, 0xaf].includes(byte)) return 'The passing script requires zero signatures from zero keys. The rejected count exceeds the number of keys. No signature was verified.';
  return 'The result applies to the whole script in this transaction. Compare the operands and the last stack item.';
}

export function witnessText(items) {
  // A dash encodes an empty *item*. It must never disappear when copied.
  return items.map(item => item || '-').join('\n');
}

export function opcodeLesson(row) {
  const byte = row.byte;
  const [mode, yes, no] = probes[byte];
  const { silver, argent } = byByte[byte];
  const support = opcodeCapabilities({ ...row, klass: atlas.opcodes.table[byte].class });
  const emitted = lessons.compileOnly[byte];
  const alternative = sameLogicFor(row.name);
  return {
    version: lessons.vm,
    raw: { mode, title: status[mode], note: explain(byte, mode).trim(), yes, no, error: lessons.errors[byte] },
    silver, emitted, support,
    alternative: alternative?.kind === 'same-logic' && !silver && !emitted ? alternative : null,
    argent: argent.map(example => {
      const key = 'ARGENT_' + example.actor.toUpperCase();
      return { ...example, original: actors[key], source: actors[key + '_SILVER'] };
    }),
  };
}
