// Mass of a script before anyone pays.
//
// Script bytes and state bytes share one budget of about 300 KB. The block
// mass is 500000. A million-operation script ceiling is not this limit.
// This module does not broadcast and does not invent a transaction id.

import { stateOutputScriptHex } from './genesisCovenant.js';
import { normalizeScriptHex } from './kaspaScript.js';
import { redeemSigOpCount } from './covenantRail.js';
import { pushData } from './redeemer/covenantRedeemer.js';
import { massAndSizeForShape } from '../wallet/core/feeMass.js';

// Vendored kaspa-consensus-core mainnet max_block_mass.
export const MAX_BLOCK_MASS = 500_000n;
// About 300 KB. The script and the state share this budget.
export const SCRIPT_STATE_BUDGET_BYTES = 300 * 1024;

function closed(reason) {
  return {
    ok: false,
    scriptBytes: 0,
    stateBytes: 0,
    sharedBytes: 0,
    budgetBytes: SCRIPT_STATE_BUDGET_BYTES,
    mass: '0',
    blockMass: MAX_BLOCK_MASS.toString(),
    fitsBudget: false,
    fitsBlock: false,
    fits: false,
    pays: false,
    sendsKas: false,
    submit: false,
    transactionId: '',
    reason,
  };
}

function hexBytes(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/**
 * Mass of revealing this redeem into one output.
 * `stateHex` is the state that shares the budget. When it is absent, a redeem
 * that fits one element uses the 35-byte state script as that state.
 */
export function scriptMassReading({ redeemHex, stateHex = '' } = {}) {
  const redeem = normalizeScriptHex(redeemHex);
  if (!redeem || redeem.length % 2 !== 0 || !/^[0-9a-f]+$/.test(redeem)) {
    return closed('The redeem script is an even number of hex bytes. This page does not send KAS.');
  }
  const scriptBytes = redeem.length / 2;
  const namedState = normalizeScriptHex(stateHex);
  const namedOk = Boolean(namedState) && namedState.length % 2 === 0 && /^[0-9a-f]+$/.test(namedState);
  const stateScript = namedOk ? namedState : (stateOutputScriptHex(redeem) || '');
  const stateBytes = stateScript ? stateScript.length / 2 : 0;
  const sharedBytes = scriptBytes + stateBytes;
  const outputLen = stateScript ? BigInt(stateBytes) : 35n;
  let sigOps = 0n;
  let sigOpOverflow = false;
  try {
    sigOps = BigInt(redeemSigOpCount(redeem));
  } catch {
    sigOpOverflow = true;
  }
  const sigScriptLen = BigInt(pushData(hexBytes(redeem)).length);
  const { mass } = massAndSizeForShape(
    [{ sigScriptLen, sigOps }],
    [outputLen],
    0,
  );
  const shown = sigOpOverflow ? MAX_BLOCK_MASS + 1n : mass;
  const fitsBudget = sharedBytes <= SCRIPT_STATE_BUDGET_BYTES;
  const fitsBlock = !sigOpOverflow && mass <= MAX_BLOCK_MASS;
  const fits = fitsBudget && fitsBlock;
  const head = `Script ${scriptBytes} bytes. State ${stateBytes} bytes. Together ${sharedBytes} bytes of the ${SCRIPT_STATE_BUDGET_BYTES} byte budget.`;
  const grams = `Compute mass ${shown.toString()}. Block mass ${MAX_BLOCK_MASS.toString()}.`;
  let limit = 'The mass fits this block.';
  if (!fitsBudget && !fitsBlock) {
    limit = `This pair is past the ${SCRIPT_STATE_BUDGET_BYTES} byte budget. This compute mass is past the block mass. Block mass is the limit.`;
  } else if (!fitsBudget) {
    limit = `This pair is past the ${SCRIPT_STATE_BUDGET_BYTES} byte budget. Block mass is the limit.`;
  } else if (!fitsBlock) {
    limit = 'This compute mass is past the block mass. Block mass is the limit.';
  }
  return {
    ok: true,
    scriptBytes,
    stateBytes,
    sharedBytes,
    budgetBytes: SCRIPT_STATE_BUDGET_BYTES,
    mass: shown.toString(),
    blockMass: MAX_BLOCK_MASS.toString(),
    fitsBudget,
    fitsBlock,
    fits,
    pays: false,
    sendsKas: false,
    submit: false,
    transactionId: '',
    reason: `${head} ${grams} ${limit} This page does not send KAS.`,
  };
}
