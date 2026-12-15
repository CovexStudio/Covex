// The 710-byte amount program. This module does not split it and does not broadcast it.

import { splitContract } from './covenantWorkers.js';

const ENTRY = /entry\s+[A-Za-z_][A-Za-z0-9_]*\s*\(/g;

/** Constructor for the checked-in amount program: max inputs 4, max outputs 4, amount 1000. */
export function lineageCompileBody(source) {
  return {
    source: String(source || ''),
    constructor_args: [
      { kind: 'int', value: 4, data: 4 },
      { kind: 'int', value: 4, data: 4 },
      { kind: 'int', value: 1000, data: 1000 },
    ],
  };
}

/** The compiler answer. One entry stays one entry. Worker output is discarded. */
export function lineageReading(data, source) {
  const text = String(source || '');
  const hex = String((data && data.script_hex) || '').replace(/\s+/g, '');
  const bytes = hex.length / 2;
  const compiled = !!(data && data.success === true && bytes > 0 && Number.isInteger(bytes));
  const entries = [...text.matchAll(ENTRY)].length;
  splitContract(text);
  const message = compiled
    ? `The pinned compiler returned ${bytes} bytes.`
    : String((data && (data.compiler_message || data.error)) || 'The compiler did not return a redeem script.');
  const sentence = message && !/[.]$/.test(message) ? `${message}.` : message;
  const kept = entries === 1
    ? 'The 710-byte program stays one entry. This page does not split it and does not broadcast it.'
    : 'This page keeps the program in one file. This page does not split it and does not broadcast it.';
  return {
    compiles: compiled,
    bytes: compiled ? bytes : 0,
    entries,
    staysOneEntry: entries === 1,
    split: false,
    workers: 0,
    fundable: false,
    broadcast: false,
    submitted: false,
    reason: `${sentence} ${kept}`,
  };
}
