// Broadcast of a wallet-signed covenant spend, and the node's answer.
//
// The visitor's wallet signs the request that handNextOutput built. This
// module takes that signed transaction back, checks that only the signature
// script changed, and posts it to the one route that keeps a version-1
// covenant binding: POST /covenant/broadcast on the Covex backend. That route
// runs the post-Toccata engine on the signed input, compares it with the
// node's own UTXO row, and only then submits.
//
// It never posts to /broadcast or to a public REST indexer. Both of those use
// pre-Toccata types and drop the binding.
//
// This module does not sign. A transaction id appears only when the node
// accepted the spend and named it. Anything else leaves transactionId empty.
//
// The legacy handoff uses the same durable reservation and transaction ID
// check as other covenant spends. It must never choose another transport.

import { affirmativeCheck, contradictoryReply, possibleSubmission, relayIds, submitCovenantSpend } from './submitCovenantSpend.js';

export const COVENANT_BROADCAST_PATH = '/covenant/broadcast';

export const BROADCAST_OUTCOMES = Object.freeze([
  'accepted', 'rejected', 'contention', 'refused', 'unavailable', 'unknown', 'checked',
]);

export const NOT_LIVE_REASON = 'This server does not have the covenant broadcast route yet. Nothing was submitted.';
export const REFETCH_REASON = 'Read this coin again and rebuild the next output before anyone signs again.';

const HEX64 = /^[0-9a-f]{64}$/;
const HEX = /^(?:[0-9a-f]{2})+$/;

function refuse(reason) {
  return { ok: false, body: null, reason, signed: false, pageSigned: false, transactionId: '', submit: false, broadcast: false };
}

function parse(raw) {
  if (raw && typeof raw === 'object') return raw;
  try {
    return JSON.parse(String(raw ?? ''));
  } catch {
    return null;
  }
}

// Stable text of a value with sorted keys, so two shapes compare by content.
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

// "0000" + script hex is the wallet's spelling of version 0 plus the script.
function splitVersioned(raw) {
  const text = String(raw ?? '').toLowerCase();
  if (text.length < 6 || !HEX.test(text)) return null;
  const version = Number.parseInt(text.slice(0, 4), 16);
  if (version !== 0) return null;
  return { version: 0, scriptPublicKey: text.slice(4) };
}

/**
 * Turn the wallet's signed transaction into the body the route reads.
 *
 * `handoff` is the result of handNextOutput. `signedRaw` is what the wallet
 * returned, in the same wire shape it was given. Everything except
 * inputs[0].signatureScript must be byte for byte what was handed over.
 */
export function signedBroadcastBody(handoff, signedRaw, { checkOnly = false } = {}) {
  if (!handoff || handoff.handed !== true || !handoff.request?.txJsonString) {
    return refuse('There is no wallet request to match. Build the next output and hand it to the wallet first.');
  }
  const covenantId = String(handoff.covenantId || '').toLowerCase();
  if (!HEX64.test(covenantId)) return refuse('The wallet request names no covenant id.');
  const asked = parse(handoff.request.txJsonString);
  const signed = parse(signedRaw);
  if (!asked || !signed || typeof signed !== 'object' || Array.isArray(signed)) {
    return refuse('The signed transaction is not JSON.');
  }
  if (!Array.isArray(signed.inputs) || signed.inputs.length !== 1 || !Array.isArray(signed.outputs) || signed.outputs.length !== 1) {
    return refuse('A covenant spend from this page has one input and one output.');
  }
  const sig = String(signed.inputs[0]?.signatureScript ?? '').toLowerCase();
  if (!sig || !HEX.test(sig)) {
    return refuse('The input has no signature script. The wallet signs before this page sends anything.');
  }
  const stripped = { ...signed, inputs: [{ ...signed.inputs[0], signatureScript: '' }] };
  if (canonical(stripped) !== canonical(asked)) {
    return refuse('The signed transaction is not the one this page handed to the wallet. Only the signature script may change.');
  }
  const input = asked.inputs[0];
  const output = asked.outputs[0];
  const lock = splitVersioned(input.utxo?.scriptPublicKey);
  const next = splitVersioned(output.scriptPublicKey);
  if (!lock || !next) return refuse('A script in the request is not version 0.');
  if (String(output.covenant?.covenantId || '').toLowerCase() !== covenantId || output.covenant?.authorizingInput !== 0) {
    return refuse('The output binding is not the covenant id of this coin.');
  }
  const transaction = {
    version: 1,
    inputs: [{
      previousOutpoint: { transactionId: String(input.transactionId).toLowerCase(), index: Number(input.index) },
      signatureScript: sig,
      sequence: String(input.sequence),
      sigOpCount: 0,
      computeBudget: Number(input.computeBudget),
      utxo: {
        amount: String(input.utxo.amount),
        scriptPublicKey: lock,
        covenantId,
      },
    }],
    outputs: [{
      amount: String(output.value),
      scriptPublicKey: next,
      covenant: { authorizingInput: 0, covenantId },
    }],
    lockTime: String(asked.lockTime),
    subnetworkId: String(asked.subnetworkId),
    gas: String(asked.gas),
    payload: String(asked.payload ?? ''),
  };
  const body = { transaction, network: 'mainnet' };
  if (checkOnly) body.check_only = true;
  return { ok: true, body, reason: '', signed: false, pageSigned: false, transactionId: '', submit: false, broadcast: false };
}

/**
 * Read the route's answer. Only an accept from the node carries a
 * transaction id, and only the id the node returned.
 */
export function classifyBroadcastAnswer(status, answer, { checkOnly = false } = {}) {
  const a = answer && typeof answer === 'object' ? answer : {};
  const nodeReason = typeof a.reason === 'string' && a.reason ? a.reason : '';
  const base = { status, submitted: a.submitted === true, accepted: false, transactionId: '', refetch: false, nodeReason };
  const unknown = { ...base, outcome: 'unknown', refetch: true, reason: 'The result is uncertain. Check the transaction before another attempt.' };
  if ((checkOnly || status === 404 || status === 503) && possibleSubmission(a)) return unknown;
  if (status === 404) {
    return { ...base, outcome: 'unavailable', submitted: false, reason: NOT_LIVE_REASON };
  }
  if (checkOnly) {
    if (status === 200 && affirmativeCheck(a)) {
      return { ...base, outcome: 'checked', submitted: false, reason: 'The engine accepts this signed spend. Nothing was submitted.' };
    }
    return { ...base, outcome: 'refused', submitted: false, reason: `The engine refused this signed spend. Nothing was submitted.${nodeReason ? ` ${nodeReason}` : ''}` };
  }
  if (status === 200 && a.submitted === true && a.accepted === true) {
    const id = String(a.transaction_id || '').toLowerCase();
    if (contradictoryReply(a) || relayIds(a).some(value => typeof value !== 'string' || value.toLowerCase() !== id)) return unknown;
    if (!HEX64.test(id)) {
      return { ...base, outcome: 'unknown', refetch: true, reason: `The node answered without a transaction id. ${REFETCH_REASON}` };
    }
    return { ...base, outcome: 'accepted', accepted: true, transactionId: id, reason: `The node accepted transaction ${id}.` };
  }
  if (status === 200 || a.accepted === true || a.outcomeUnknown === true || a.outcome_unknown === true) return unknown;
  if (status === 409 || a.contention === true || a.duplicate === true) {
    return { ...base, outcome: 'contention', refetch: true, reason: `Someone spent this coin first, or the same spend is already pending. ${REFETCH_REASON}` };
  }
  if (status === 504 || a.unknown === true) {
    return { ...base, outcome: 'unknown', refetch: true, reason: `The outcome is unknown. ${REFETCH_REASON}` };
  }
  if (status === 400 && a.submitted === true) {
    return { ...base, outcome: 'rejected', reason: `The node rejected this spend.${nodeReason ? ` ${nodeReason}` : ''}` };
  }
  if (status === 503) {
    return { ...base, outcome: 'unavailable', submitted: false, reason: `The route could not reach the engine or the node. Nothing was submitted.${nodeReason ? ` ${nodeReason}` : ''}` };
  }
  return { ...base, outcome: 'refused', submitted: false, reason: `The route refused this spend before the node saw it.${nodeReason ? ` ${nodeReason}` : ''}` };
}

/**
 * Post a body made by signedBroadcastBody to the covenant route and classify
 * the answer. A network error after the request left is an unknown outcome.
 */
export async function sendSignedCovenant(made, { fetchImpl = globalThis.fetch } = {}) {
  if (!made || made.ok !== true || !made.body?.transaction) {
    return classifyBroadcastAnswer(422, { reason: made?.reason || 'There is no signed transaction to send.' });
  }
  const keys = Object.keys(made.body).sort().join(',');
  if (keys !== 'network,transaction' && keys !== 'check_only,network,transaction') {
    return classifyBroadcastAnswer(422, { reason: 'The body has a field this page does not send.' });
  }
  const checkOnly = made.body.check_only === true;
  if (typeof fetchImpl !== 'function') {
    return classifyBroadcastAnswer(503, { reason: 'This page has no network access.' }, { checkOnly });
  }
  try {
    const result = await submitCovenantSpend(made.body, {fetchImpl});
    if (checkOnly) return classifyBroadcastAnswer(200, result, {checkOnly});
    return classifyBroadcastAnswer(200, {...result, transaction_id:result.txid});
  } catch (error) {
    if (error.outcomeUnknown) {
      return {...classifyBroadcastAnswer(504, {unknown:true}), lookupId:error.txid};
    }
    if (checkOnly) return classifyBroadcastAnswer(error.httpStatus || 503, {reason:error.message}, {checkOnly});
    const base = classifyBroadcastAnswer(422, {reason:error.message});
    return {...base, outcome:error.code === 'coin_moved' ? 'contention' : 'refused',
      reason:error.message, refetch:error.code === 'coin_moved'};
  }
}
