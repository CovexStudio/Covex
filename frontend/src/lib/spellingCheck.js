// Asks pinned silverc about four script-lane names. A missing function
// stays off the chip list. This module does not fund an address.

import { compilingOpcodeButtons } from './buildOpcodeButtons.js';

const SPELLINGS = Object.freeze([
  { name: 'abs', opcode: 'OpAbs', expression: 'abs(1) == 1' },
  { name: 'min', opcode: 'OpMin', expression: 'min(1, 2) == 1' },
  { name: 'max', opcode: 'OpMax', expression: 'max(1, 2) == 2' },
  { name: 'nop', opcode: 'OpNop', expression: 'nop() == true' },
]);

function opcodeFor(name) {
  const row = SPELLINGS.find((item) => item.name === name);
  return row ? row.opcode : '';
}

export function spellingSource(name) {
  const row = SPELLINGS.find((item) => item.name === name);
  if (!row) return '';
  return `pragma silverscript ^0.1.0;\n\ncontract Spell() {\n    entry main() {\n        require(${row.expression});\n    }\n}\n`;
}

/** One compile body per spelling. The body has no node url. */
export function spellingCompileBodies() {
  return SPELLINGS.map((row) => ({
    name: row.name,
    source: spellingSource(row.name),
    constructor_args: [],
  }));
}

/** One compiler answer. A returned script still does not add a chip. */
export function spellingAnswer(name, data) {
  const message = String((data && (data.compiler_message || data.error)) || '');
  const hex = data && typeof data.script_hex === 'string' ? data.script_hex.replace(/\s+/g, '') : '';
  const compiles = !!(data && data.success === true && hex && data.exec_verified !== true);
  const opcode = opcodeFor(name);
  const onChipList = opcode !== '' && compilingOpcodeButtons().some((button) => button.name === opcode);
  return {
    name,
    opcode,
    compiles,
    onChipList,
    addedChip: false,
    fundable: false,
    submitted: false,
    message,
  };
}

export function spellingIdle() {
  return {
    checked: false,
    answers: [],
    addedChip: false,
    fundable: false,
    submitted: false,
    broadcast: false,
    reason: 'Check abs, min, max, and nop with the pinned compiler. This page does not add a chip from these names and does not fund an address.',
  };
}

/** The four answers together. This check never adds a chip. */
export function spellingReading(answers) {
  const rows = Array.isArray(answers) ? answers : [];
  const compiled = rows.some((row) => row && row.compiles === true);
  let reason = 'The compiler did not answer. This page does not add a chip and does not fund an address from these names.';
  if (rows.length > 0 && compiled) {
    reason = 'The compiler returned a script. This check does not add a chip and does not fund an address.';
  } else if (rows.length > 0) {
    reason = 'The pinned compiler did not find abs, min, max, or nop. OpAbs, OpMin, OpMax, and OpNop stay off the chip list. This page does not add them as chips and does not fund an address from these names.';
  }
  return {
    checked: rows.length === SPELLINGS.length,
    answers: rows,
    addedChip: false,
    fundable: false,
    submitted: false,
    broadcast: false,
    reason,
  };
}
