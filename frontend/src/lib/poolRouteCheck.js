// Pair names two locks. Gate counts covenant inputs.
// Neither one routes a league or names the contract on input 0.
// This module does not change those programs and does not broadcast them.

import { GATE_SOURCE, PAIR_SOURCE } from './covenantCatalog.js';

function bytesOf(hex) {
  const value = String(hex).match(/../g).map((part) => Number.parseInt(part, 16));
  return { kind: 'bytes', value, data: value };
}

const AMOUNT_LOCK = '0000aa20be1d559d79f2df9040597055373c1ce8a70f0e2ad721d2985b36b60f732ce6db87';
const TOUCH_LOCK = '0000aa20f3790521c673f393780ba7e9616b45f593055d95d5d765b8edf3849f5b2ae6b487';

export function pairCompileBody() {
  return {
    source: PAIR_SOURCE,
    constructor_args: [bytesOf(AMOUNT_LOCK), bytesOf(TOUCH_LOCK)],
  };
}

export function gateCompileBody() {
  return {
    source: GATE_SOURCE,
    constructor_args: [{ kind: 'int', value: 1, data: 1 }],
  };
}

function scriptBytes(data) {
  const hex = String((data && data.script_hex) || '').replace(/\s+/g, '');
  if (!(data && data.success === true) || hex.length === 0 || hex.length % 2 !== 0) return 0;
  return hex.length / 2;
}

function shown(data, label, bytes) {
  if (bytes > 0) return `${label} compiled to ${bytes} bytes.`;
  const message = String((data && (data.compiler_message || data.error)) || `${label} did not return a redeem script.`);
  return /[.]$/.test(message) ? message : `${message}.`;
}

/** Compiler sizes. Pair and the input count do not route a pool. */
export function poolRouteReading(pairData, gateData) {
  const pairBytes = scriptBytes(pairData);
  const gateBytes = scriptBytes(gateData);
  return {
    pairBytes,
    routesLeague: false,
    routesPool: false,
    gateBytes,
    identifiesContract: false,
    broadcast: false,
    submitted: false,
    fundable: false,
    reason: `${shown(pairData, 'Pair', pairBytes)} ${shown(gateData, 'Input count', gateBytes)} Pair and the input count do not route a pool. Pair does not route a league. The input count does not identify which contract sits on input 0. This page does not broadcast either program.`,
  };
}
