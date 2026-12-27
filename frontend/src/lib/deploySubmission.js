import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { inRequestWindow } from './approvalWindow.js';
import { readP2shReply } from './p2shReply.js';
// Bind the acknowledgement to the same locally rebuilt transaction that the wallet reviewed.
import { transactionIdFor } from '../wallet/core/broadcast.js';
import { beforeDispatchError, consistentSubmission, pendingChain } from '../wallet/core/pendingChain.js';
import { lockedSompiFromKas } from './deployQuote.js';
import { uint64 } from './exactUint.js';
import { reviewedDeployTransaction, outputScriptForAddress } from './redeemer/spendSighash.js';

const TIMEOUT_MS = 25_000;
const absent = (value) => value === undefined;

export function reviewedFunding(prep, intent) {
  const plan = prep?.deploy_plan;
  const transaction = reviewedDeployTransaction(plan, intent);
  const address = prep.p2sh_address;
  const redeem = String(intent.intendedRedeemHex || '').toLowerCase();
  const amount = BigInt(intent.stakeSompi);
  if (prep.success !== true || !prep.session_id || !address || !redeem ||
      typeof address !== 'string' || address.split(':')[0] !== intent.deployerAddress.split(':')[0] ||
      outputScriptForAddress(address).scriptHex !== transaction.outputs[0].scriptPublicKey.scriptPublicKey ||
      (!absent(plan.p2sh_address) && plan.p2sh_address !== address) ||
      (!absent(prep.stake_sompi) && uint64(prep.stake_sompi) !== amount) ||
      (!absent(prep.locked_kas_exact) && lockedSompiFromKas(prep.locked_kas_exact) !== amount) ||
      prep.redeem_script_hex !== redeem || plan.redeem_hex !== redeem) {
    throw new Error('The prepared lock, network or amount differs from this funding request. Rebuild the transaction.');
  }
  return { transaction, txid: transactionIdFor({ transaction }), address, amount, redeem };
}

function unknown(id) {
  return Object.assign(new Error('Funding status is unknown. Check transaction ' + id +
    ' in your wallet or a block explorer before sending another payment.'), { txid: id, outcomeUnknown: true });
}

// The old creator forms can select replacement inputs after a reload.
// Keep a separate unresolved receipt for an account and lock. Participation
// and repeated payments use their own operation-specific journals.
function creatorReceipt(intent, review) {
  if (!intent.creatorFunding) return null;
  const hash = sha256(new TextEncoder().encode(intent.deployerAddress + '/' + review.address));
  const key = 'covex.creator.deploy.v1:' + bytesToHex(hash);
  const storage = globalThis.localStorage;
  if (!storage) throw new Error('Enable browser storage before funding.');
  const prior = storage.getItem(key);
  if (prior !== null) {
    if (/^[0-9a-f]{64}$/.test(prior)) throw unknown(prior);
    throw new Error('The previous funding record is unreadable. Check your wallet history.');
  }
  return { key, storage };
}

function reconcile(reply, review) {
  const { address, amount, redeem, txid } = review;
  if (reply?.success !== true || !consistentSubmission(reply, txid) || reply.deploy_tx_id !== txid ||
      reply.p2sh_address !== address || reply.redeem_script_hex !== redeem ||
      reply.outpoint !== txid + ':0' || uint64(reply.locked_sompi) !== amount ||
      (!absent(reply.locked_kas_exact) && lockedSompiFromKas(reply.locked_kas_exact) !== amount)) {
    throw unknown(txid);
  }
  return reply;
}

/** Nothing is retried here. A missing reply leaves the inputs reserved for reconciliation. */
export async function submitPreparedDeploy(url, prep, intent, signatures, {
  fetchImpl = globalThis.fetch, chain = pendingChain, signal, requireCurrent,
} = {}) {
  const { verifyDeployBeforeSubmit } = await import('./redeemer/walletSigner.js');
  const snapshot = { ...intent, serverSighashes: prep.inputs };
  const reviewed = reviewedFunding(prep, snapshot);
  const sessionId = prep.session_id;
  const signed = Array.isArray(signatures) ? signatures.map(({ index, signature_hex }) => ({ index, signature_hex })) : [];
  await verifyDeployBeforeSubmit(prep.deploy_plan, signed, snapshot);
  const { txid, transaction } = reviewed;
  const journal = creatorReceipt(snapshot, reviewed);
  const submit = () => chain.submit(txid, transaction, async () => {
    try {
      requireCurrent?.();
      if (signal?.aborted || sessionId !== prep.session_id || reviewedFunding(prep, snapshot).txid !== txid) {
        throw new Error('The funding request changed or was cancelled. Nothing was submitted.');
      }
      if (journal) {
        creatorReceipt(snapshot, reviewed);
        journal.storage.setItem(journal.key, txid);
        if (journal.storage.getItem(journal.key) !== txid) throw new Error('Could not retain the transaction ID. Nothing was sent.');
      }
    } catch (error) { throw beforeDispatchError(error); }
    const controller = new AbortController();
    let fail;
    const timeout = new Promise((_, reject) => { fail = reject; });
    const abort = () => { fail(unknown(txid)); controller.abort(); };
    signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(abort, TIMEOUT_MS);
    let result;
    try {
      const send = async () => {
        const res = await fetchImpl(url, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          redirect: 'error', signal: controller.signal,
          body: JSON.stringify({ session_id: sessionId, signatures: signed }),
        });
        if (!res.ok) throw unknown(txid);
        return readP2shReply(res);
      };
      result = await Promise.race([send(), timeout]);
      const response = result.refusal ? null : reconcile(result.body, reviewed);
      if (journal && response?.local_record !== 'unsaved') {
        try {
          if (journal.storage.getItem(journal.key) === txid) journal.storage.removeItem(journal.key);
        } catch { /* A retained receipt still blocks another send. */ }
      }
      if (response) return response;
    } catch {
      throw unknown(txid);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    }
    throw result.refusal;
  });
  const locks = globalThis.navigator?.locks;
  return journal && locks?.request ? locks.request(journal.key, { ifAvailable:true }, lock => {
    if (!lock) throw new Error('Funding this lock is already in progress in another tab.');
    return submit();
  }) : submit();
}

/** Bound a read/prepare, including response parsing. This endpoint never submits. */
export async function prepareFunding(url, payload, { fetchImpl = globalThis.fetch, signal } = {}) {
  if (signal?.aborted) throw new Error('Funding preparation was cancelled.');
  return inRequestWindow(async active => {
    const response = await fetchImpl(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload), redirect: 'error', signal: active,
    });
    const data = await response.json();
    if (!response.ok || data?.success !== true) {
      throw new Error(typeof data?.error === 'string' ? data.error : 'The funding plan could not be prepared.');
    }
    return data;
  }, 15_000, 'Funding preparation expired. Nothing was signed.', signal);
}

/** Refuse an unavailable input or an inconsistent plan before asking for user approval. */
export async function requestDeploySignature(sign, prep, intent) {
  const review = reviewedFunding(prep, intent);
  creatorReceipt(intent, review);
  pendingChain.assertAvailable(review.transaction.inputs);
  return sign(prep, intent);
}
