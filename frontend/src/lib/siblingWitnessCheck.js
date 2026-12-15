// The checked-in sibling witnesses. Touch asks for the known amount-state pair.
// Alone stays one input. Nothing here broadcasts.

import { SIBLING_SOURCE } from './covenantCatalog.js';
import { SIBLING_ENTRIES } from './covenantFamily.js';

const SIMULATION_ID = '07'.repeat(32);

function entryOf(name) {
  return SIBLING_ENTRIES.find((row) => row.name === name);
}

function covenantIdOf(raw) {
  const id = String(raw || '').trim().toLowerCase();
  return /^[0-9a-f]{64}$/.test(id) && id !== SIMULATION_ID ? id : '';
}

function responseId(row) {
  const id = row && typeof row.covenantId === 'string' ? row.covenantId.trim().toLowerCase() : '';
  return /^[0-9a-f]{64}$/.test(id) ? id : '';
}

/** Alone is one input. Touch asks for the amount-state pair and does not set extra_inputs. */
export function siblingWitnessBody(name, covenantId) {
  const entry = entryOf(name);
  const body = {
    source: SIBLING_SOURCE,
    entry: entry.name,
    witness_hex: entry.witness,
    constructor_args: [{ kind: 'int', value: 1, data: 1 }],
    tx_version: 0,
    input_amount: 1000,
    lock_time: 0,
  };
  if (entry.name === 'touch') body.amount_pair = true;
  const id = covenantIdOf(covenantId);
  if (id) body.covenant_id = id;
  return body;
}

export function siblingWitnessReport(alone, touch, covenantId) {
  const aloneAccepted = !!(alone && alone.engineAccepted === true);
  const touchAccepted = !!(touch && touch.engineAccepted === true);
  const touchReason = touch && typeof touch.reason === 'string' ? touch.reason : '';
  const amountPair = !!(touch && touch.amountPair === true && touchAccepted);
  const postedCovenantId = covenantIdOf(covenantId);
  const aloneCovenantId = responseId(alone);
  const touchCovenantId = responseId(touch);
  const indexedAccept = postedCovenantId !== ''
    && aloneAccepted
    && aloneCovenantId === postedCovenantId
    && alone.simulationCovenantId === false;
  return {
    aloneAccepted,
    touchAccepted,
    secondInputAdded: amountPair,
    extraInputs: false,
    touchVerifyError: !touchAccepted,
    submitted: !!((alone && alone.submitted === true) || (touch && touch.submitted === true)),
    broadcast: !!((alone && alone.broadcast === true) || (touch && touch.broadcast === true)),
    indexed: !!((alone && alone.indexed === true) || (touch && touch.indexed === true)),
    postedCovenantId,
    aloneCovenantId,
    touchCovenantId,
    simulationCovenantId: !indexedAccept,
    aloneReason: alone && typeof alone.reason === 'string' ? alone.reason : '',
    touchReason,
    reason: [
      indexedAccept
        ? `Alone was accepted under covenant id ${aloneCovenantId}. This id is not the local simulation id.`
        : (aloneAccepted
          ? 'Alone was accepted on this one-input route.'
          : 'Alone was not accepted on this one-input route.'),
      touchAccepted
        ? (amountPair
          ? 'Touch accepted beside the amount-state lock. Input 0 is that lock. This page does not submit.'
          : 'Touch was accepted on this one-input route. This page does not add a second covenant input.')
        : `The touch witness stays a VerifyError.${touchReason && touchReason !== 'VerifyError' ? ` ${touchReason}.` : ''} Touch still needs an amount-state input beside it. This page does not add a second covenant input.`,
      indexedAccept
        ? (touchCovenantId
          ? `Touch returned covenant id ${touchCovenantId}. Neither call submits or broadcasts.`
          : 'The same id was posted for touch. Touch did not echo a covenant id. Neither call submits or broadcasts.')
        : 'Neither call broadcasts. The covenant id on an accept is the local simulation id.',
    ].join(' '),
  };
}
