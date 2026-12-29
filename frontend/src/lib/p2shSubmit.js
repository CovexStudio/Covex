// The wallet signs one exact prepared mainnet transaction. Derive the ID
// before approval and keep the outpoint reserved if acceptance is uncertain.
import { readRoomProgram } from './covenantProfile.js';
import { commitmentHex } from './deployLocks.js';
import { apiUrl } from './apiBase.js';
import { uint64, safeUint } from './exactUint.js';
import { requestJson } from './submitCovenantSpend.js';
import { spendFeeWithinBound } from './redeemer/spendFeeBound.js';
import {
  expectedP2shScriptHex, assertSignerForBranch, hexToBytes,
} from './redeemer/covenantRedeemer.js';
import { outputScriptForAddress, spendPlanSighashHex } from './redeemer/spendSighash.js';
import { transactionIdFor } from '../wallet/core/broadcast.js';
import { beforeDispatchError, consistentSubmission, pendingChain } from '../wallet/core/pendingChain.js';

const PREPARE = '/covenant/p2sh/prepare-spend';
const SUBMIT = '/covenant/p2sh/submit-signed';
const SPEND_MARKER = '636f7665782d703273682d7370656e64';
const HEX32 = /^[a-f0-9]{64}$/;
const hex = value => String(value ?? '').toLowerCase();
const post = body => ({
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  redirect: 'error', body: JSON.stringify(body),
});

export async function prepareWalletSpend(url, request, options) {
  if (url !== apiUrl(PREPARE) || request.network !== 'mainnet') {
    throw new Error('Check the selected Kaspa network before preparing the spend.');
  }
  const { ok, body } = await requestJson(PREPARE, post(request), options);
  if (!ok || typeof body?.success !== 'boolean') {
    throw new Error('The spending plan is unavailable. Reconnect and request a new plan.');
  }
  return body;
}

/** Match a sealed payment before approaching the wallet. Do not send a
 * private preimage to the server merely to find out which coin it opens. */
export function checkClaimSecret(redeem, preimage) {
  const script = readRoomProgram(redeem);
  if (script?.kind !== 'htlc' || typeof preimage !== 'string' ||
      !/^(?:[0-9a-f]{2}){1,64}$/.test(preimage) || commitmentHex(preimage) !== script.params.secretHash) {
    throw new Error('The saved secret does not match this payment. Check the original file and lock.');
  }
}

/** The single-signer, one-input, one-output spend. The two-party
 * channel branch goes through reviewJointSpend and postJointSpend. */
export function reviewWalletSpend(prep, intent, chain = pendingChain) {
  const plan = prep?.spend_plan;
  const input = plan?.input;
  const { intendedDest, networkId, signerXonly, transactionId, index, redeemHex, lockAddress, amountSompi, branch, kind } = intent;
  if (networkId !== 'mainnet' || !intendedDest?.startsWith('kaspa:') ||
      prep?.success !== true || !prep.session_id || prep.split || !input || plan.version !== 0 ||
      plan.split_destination_addr || plan.payload_hex !== SPEND_MARKER ||
      (prep.destination && prep.destination !== intendedDest) || plan.destination_addr !== intendedDest) {
    throw new Error('Only one verified mainnet recipient can be reviewed here. Check the destination or open Recover for other outputs.');
  }
  const recorded = safeUint(index);
  const amount = uint64(input.amount_sompi);
  const output = uint64(plan.output_amount_sompi);
  const fee = uint64(plan.fee_sompi);
  const sequence = uint64(plan.sequence);
  const lockTime = uint64(plan.lock_time);
  if (!HEX32.test(transactionId) || transactionId !== input.transaction_id ||
      recorded === null || recorded > 0xffffffff || recorded !== safeUint(input.index) ||
      !amount || !output || !fee || output + fee !== amount || sequence === null || lockTime === null ||
      (amountSompi !== undefined && uint64(amountSompi) !== amount) ||
      (prep.amount_sompi !== undefined && uint64(prep.amount_sompi) !== amount) ||
      !spendFeeWithinBound(plan, plan.sig_op_count).ok) {
    throw new Error('The coin, amount, fee or timing differs from the requested spend. Refresh the event and review the exact output.');
  }
  if ((!redeemHex && !lockAddress) || !/^(?:[0-9a-f]{2})+$/.test(plan.redeem_hex) ||
      (redeemHex && hex(redeemHex) !== plan.redeem_hex) ||
      (kind && plan.kind_base !== kind) || hex(plan.branch) !== hex(branch)) {
    throw new Error('This spending branch or script differs from the selected lock.');
  }
  const expected = expectedP2shScriptHex(hexToBytes(plan.redeem_hex));
  for (const address of [lockAddress, prep.p2sh_address]) {
    if (address != null && (!address.startsWith('kaspa:') || outputScriptForAddress(address).scriptHex !== expected)) {
      throw new Error('This spending script does not match the funded address.');
    }
  }
  if (!HEX32.test(signerXonly) || (prep.signer_xonly && hex(prep.signer_xonly) !== signerXonly)) {
    throw new Error('The selected account does not match the required signer.');
  }
  assertSignerForBranch(plan.redeem_hex, plan.kind_base, plan.branch || prep.branch, signerXonly);
  if (['htlc', 'deadman', 'channel'].includes(plan.kind_base)) {
    const script = readRoomProgram(plan.redeem_hex);
    const timeout = branch === 'refund' || branch === 'heir';
    if (script?.kind !== plan.kind_base || sequence !== 0n ||
        (script.kind === 'channel' && branch !== 'refund') ||
        lockTime !== (timeout ? uint64(script.params.lockDaa) : 0n) ||
        (prep.required_signers && (prep.required_signers.length !== 1 || prep.required_signers[0]?.xonly !== signerXonly))) {
      throw new Error('The lock script, timing or required account differs from the selected branch.');
    }
  }
  const digest = spendPlanSighashHex(plan, { intendedDest, payloadHex: plan.payload_hex });
  if (digest !== prep.sighash) throw new Error('The wallet review and prepared signature message disagree. Request a fresh spend.');
  const script = outputScriptForAddress(intendedDest);
  const transaction = {
    version: 0, lockTime: String(lockTime), gas: '0', payload: plan.payload_hex,
    inputs: [{ previousOutpoint: { transactionId, index: recorded }, sequence: String(sequence) }],
    outputs: [{ amount: String(output), scriptPublicKey: { scriptPublicKey: script.scriptHex, version: script.version } }],
  };
  chain.assertAvailable(transaction.inputs);
  return { transaction, txid: transactionIdFor({ transaction }), digest, session: prep.session_id };
}

function pending(id) {
  return Object.assign(new Error('Submission status is unknown. Check transaction ' + id +
    ' in your wallet or an explorer before retrying. It may already have been sent.'),
  { outcomeUnknown: true, txid: id });
}


// Shared helpers for POST /covenant/p2sh/submit-signed.
//
// The wallet signer returns { signatures: [{ index, signature_hex }] } (lib/redeemer/walletSigner.js).
// The backend contract is { signatures: [{ signer_xonly, signature_hex }] }. A single input spend knows
// its signer from prepare-spend, so the page names it here instead of sending the bare wallet shape.

export function withSignerXonly(signatures, signerXonly) {
  const key = String(signerXonly || '').trim().replace(/^0x/i, '').toLowerCase();
  return (Array.isArray(signatures) ? signatures : []).map((s) => ({
    ...s,
    signer_xonly: String(s?.signer_xonly || key).trim().replace(/^0x/i, '').toLowerCase(),
  }));
}

// Read the answer as text first. A server that refuses the body before the handler runs answers with
// plain text, and res.json() would show the owner a raw parse error such as "Unexpected token 'F'".
export async function readSubmitResponse(res) {
  let text;
  try { text = await res.text(); } catch { text = ''; }
  let body;
  try { body = text ? JSON.parse(text) : null; } catch { body = null; }
  if (body && typeof body === 'object') return body;
  const status = Number(res?.status) || 0;
  return {
    success: false,
    error: `The spend could not be submitted${status ? ` (the server answered ${status})` : ''}. Check the transaction status before trying again.`,
  };
}

export async function postSubmitSigned(url, body, { prep, intent, reviewed, chain = pendingChain,
  signal, fetchImpl, timeoutMs = 25000, requireCurrent } = {}) {
  if (url !== apiUrl(SUBMIT) || !reviewed || signal?.aborted) throw new Error('Review the spend before submitting.');
  const signedBody = post(body);
  const { session_id, signature_hex, signatures, preimage_hex } = JSON.parse(signedBody.body);
  const { signerXonly, intendedDest, networkId } = intent;
  const plan = prep.spend_plan;
  if (!Array.isArray(signatures) || signatures.length !== 1 || signatures[0]?.signature_hex !== signature_hex ||
      (signatures[0].index != null && signatures[0].index !== 0) || signatures[0].signer_xonly !== signerXonly ||
      typeof signature_hex !== 'string' || !/^[0-9a-f]{128}$/i.test(signature_hex)) {
    throw new Error('The signer or signature does not match the selected input.');
  }
  if (plan.kind_base === 'htlc') {
    if (plan.branch === 'claim') checkClaimSecret(plan.redeem_hex, preimage_hex);
    else if (preimage_hex !== undefined) throw new Error('Remove the claim secret before requesting a refund.');
  }
  const { verifyWalletSignedSpend } = await import('./redeemer/walletSigner.js');
  await verifyWalletSignedSpend(plan, signature_hex, { signerXonly, intendedDest, networkId });
  const { transaction, txid, digest, session } = reviewWalletSpend(prep, intent, chain);
  if (signal?.aborted || plan !== prep.spend_plan || session !== session_id || session !== reviewed.session ||
      txid !== reviewed.txid || digest !== reviewed.digest || signerXonly !== intent.signerXonly) {
    throw new Error('The spending request changed or was cancelled. Review the current event.');
  }
  return chain.submit(txid, transaction, async () => {
    try {
      requireCurrent?.();
      if (signal?.aborted) throw new Error('The spending request was cancelled.');
    } catch (error) { throw beforeDispatchError(error); }
    const result = await requestJson(SUBMIT, signedBody, { signal, fetchImpl, timeoutMs })
      .catch(() => { throw pending(txid); });
    if (result.refusal) throw result.refusal;
    try {
      const reply = result.body;
      if (!result.ok || reply?.success !== true || reply.spend_tx_id !== txid ||
          !consistentSubmission(reply, txid)) throw pending(txid);
      return reply;
    } catch {
      throw pending(txid);
    }
  });
}
