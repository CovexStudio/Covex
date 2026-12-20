// Event actions and Studio use the same local transaction and outpoint
// checks as Co-sign. Approval always belongs to one exact request.
import { inRequestWindow } from '../approvalWindow.js';
import { fetchWalletCoins } from '../gamePlay.js';
import { verifyPlanSignatures } from '../verifyPlanSignatures.js';
import { buildPartial, canonical, verifySlotSig } from './partialSpend.js';
import { inspectCosign, signingCoverage, verifyCosignCoins } from './cosignReview.js';
import { broadcastBody, chooseFunding, feeFor, summarize } from './txSign.js';

export async function planFunding(plan, address, xonly, signal, read = fetchWalletCoins) {
  const input = plan.inputs.reduce((sum,c) => sum + BigInt(c.value_sompi), 0n);
  const output = plan.outputs.reduce((sum,c) => sum + BigInt(c.value_sompi), 0n);
  const more = plan.genesis || output + feeFor(plan, 0) > input;
  const coins = more ? await inRequestWindow(
    s => read(address, xonly, undefined, s), 18000,
    'Checking fee coins timed out. Refresh the wallet and retry.', signal,
  ) : [];
  signal?.throwIfAborted();
  return chooseFunding(plan, coins);
}

// A direct request may have no signature slots or an ECDSA slot whose
// compressed key arrives with the signature. It is never an exportable
// partial signature in either case. Inspect the same transaction fields.
export async function reviewSpend({ plan, funding, request, address, xonly }, options = {}) {
  const { unsigned } = buildPartial({ plan, request, funding, madeBy: xonly, walletAddress: address });
  const u = JSON.parse(unsigned);
  const intent = { unsigned, u, slots: u.slots, counts: [] };
  const expected = canonical({ plan, request: request.txJsonString, inputs: request.options.signInputs });
  const shape = inspectCosign(intent);
  if (shape.fee !== funding.fee) throw new Error('The review fee differs from the transaction. Rebuild the spend.');
  const summary = summarize(plan, funding, xonly);
  if (summary.rows.length !== shape.outputs.length ||
      summary.rows.some((row, i) => row.sompi !== shape.outputs[i].value || row.spk !== shape.outputs[i].scriptHex)) {
    throw new Error('The destination list changed. Rebuild the spend.');
  }
  summary.rows = summary.rows.map((row, i) => ({ ...row, address: shape.outputs[i].address }));
  summary.sources = shape.inputs.map(c => ({ point: c.point, amount: c.value, covenant: c.covenant }));
  summary.storage = shape.storage;
  summary.mass = shape.mass;
  summary.coverage = signingCoverage(request, shape.outputs.length);
  const current = () => {
    options.signal?.throwIfAborted();
    if (canonical({ plan, request: request.txJsonString, inputs: request.options.signInputs }) !== expected) {
      throw new Error('The transaction changed. Start another review.');
    }
  };
  const recheck = async () => {
    current();
    await verifyCosignCoins(intent, options);
    current();
  };
  await recheck();
  return {
    summary, recheck, current,
    finish(signed, sessionSigs = {}) {
      current();
      if (request.needsWallet) {
        verifyPlanSignatures({ txJsonString: request.txJsonString, signInputs: request.options.signInputs, address, answer: signed });
      } else if (signed) throw new Error('Unexpected wallet signature.');
      const body = broadcastBody(plan, request, signed, { walletAddress: address, sessionSigs });
      for (const slot of u.slots) {
        const input = body.transaction.inputs[slot.input];
        const at = (slot.offset ?? 1) * 2;
        const sig = input.signatureScript.slice(at, at + 128);
        const hashType = input.signatureScript.slice(at + 128, at + 130);
        // Unnamed ECDSA keys are checked against the returned compressed
        // wallet key by verifyPlanSignatures above.
        if (hashType !== slot.sighash.toString(16).padStart(2, '0') ||
           ((slot.scheme !== 'ecdsa' || slot.signer.length === 66) && !verifySlotSig(u, slot, sig))) {
          throw new Error('The signature for input ' + (slot.input + 1) + ' does not match this transaction.');
        }
      }
      inspectCosign(intent, body.transaction);
      return body;
    },
  };
}
