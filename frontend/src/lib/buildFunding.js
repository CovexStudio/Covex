import { assertDraftCurrent, reserveWorkspace, acceptWorkspace } from './genesisWorkspace.js';
import { setItemWithEviction } from './storageQuota.js';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { pendingChain } from '../wallet/core/pendingChain.js';
import { transactionIdFor } from '../wallet/core/broadcast.js';
import { assertStorageMass } from './storageMass.js';
import { schnorrXonlyHexFromAddress } from './multiparty/kaspaAddress.js';
import { uint64 } from './exactUint.js';
import { assertGenesisReview, buildGenesisPlan, genesisBroadcastBodyFor, genesisSignRequest } from './claim/genesisPlan.js';
import { readIndexedTx } from './platform/api.js';
import { boundedApproval } from './signingRequest.js';
import { submitCovenantSpend } from './submitCovenantSpend.js';
import { verifyPlanSignatures } from './verifyPlanSignatures.js';

export const STAGE_LINES = Object.freeze({
  idle: '',
  building: 'Reading your coins and sizing the fee',
  review: '',
  signing: 'Confirm in your wallet. It shows every output before it signs.',
  checking: 'The server engine is replaying the signed transaction',
  sending: 'Sending to the Kaspa network',
  submitted: 'The node accepted the transaction. Confirmation is pending.',
  uncertain: 'Submission is uncertain. Check this transaction before doing anything else. Do not send it again.',
  saved: 'A previous submission is recorded on this device. Check its confirmation before continuing.',
});

export function argText(a) {
  if (a == null) return '';
  const v = typeof a === 'object' ? (a.value ?? a.hex ?? a.data ?? a) : a;
  if (Array.isArray(v) && v.every((n) => Number.isInteger(n) && n >= 0 && n < 256)) return v.map((n) => n.toString(16).padStart(2, '0')).join('');
  return typeof v === 'object' ? JSON.stringify(v) : String(v);
}

// Outpoint reservations expire. Preserve an independent receipt per account
// and lock so a reload cannot turn a lost response into a new funding plan
// with different coins. It can block a send, never establish acceptance.
const ID = /^[0-9a-f]{64}$/;
function receiptKey(address, hash) {
  if (!address || !ID.test(hash)) throw new Error('Review the account and script hash before funding.');
  return 'covex.mainnet.genesis.v1:' + bytesToHex(sha256(new TextEncoder().encode(address + '/' + hash)));
}

export function fundingReceipt(address, hash, storage = globalThis.localStorage) {
  const text = storage?.getItem(receiptKey(address, hash));
  if (!text) return null;
  let record;
  try { record = JSON.parse(text); } catch { /* unreadable receipt below */ }
  if (!ID.test(record?.txid) || !/^[1-9]\d*$/.test(record?.amount) || !(record?.binding === '' || ID.test(record?.binding))) {
    throw new Error('A funding receipt cannot be read. Check your wallet history before funding again.');
  }
  // Receipts written before the amount breakdown contain the lock only.
  const totals = [record.feeSompi, record.changeSompi, record.platformSompi, record.debitSompi];
  if (!uint64(record.amount) || (totals.some(v => v !== undefined) &&
      (totals.some(v => typeof v !== 'string' || uint64(v) === null) ||
       uint64(record.platformSompi) !== 0n || !uint64(record.feeSompi) ||
       uint64(record.debitSompi) !== uint64(record.amount) + uint64(record.feeSompi)))) {
    throw new Error('A funding receipt has inconsistent totals. Check your wallet history before funding again.');
  }
  return record;
}

// Rebuild from the review, including the fee and change, before a signature
// can leave the wallet. A valid signature alone cannot establish intent.
function checkReviewedPlan(plan, address, workspace) {
  const xonly = schnorrXonlyHexFromAddress(address);
  const seen = new Set();
  for (const coin of plan.coins) {
    const outpoint = coin.txid + ':' + coin.index;
    if (!ID.test(coin.txid) || !Number.isSafeInteger(coin.index) || coin.index < 0 ||
        coin.index > 0xffffffff || seen.has(outpoint) || !uint64(coin.amount) ||
        (coin.address && coin.address !== address)) {
      throw new Error('Review the funding inputs again. A coin is invalid or repeated.');
    }
    seen.add(outpoint);
  }
  const rebuilt = buildGenesisPlan({
    compile:workspace?.artifact || { script_hex:plan.redeemHex },
    source:workspace?.source, bind:workspace ? 'auto' : plan.bound ? 'bound' : 'plain',
    coins:plan.coins, amountSompi:plan.amountSompi, xonly,
  });
  const fields = ['scriptHash','redeemHex','p2shHex','p2shAddress','covenantId','feeSompi','changeSompi','platformSompi','debitSompi','txJsonString'];
  if (fields.some(k => plan[k] !== rebuilt[k]) || JSON.stringify(plan.tx) !== plan.txJsonString) {
    throw new Error('The funding inputs, lock, change or fee changed. Review again.');
  }
  assertGenesisReview(plan);
  if (workspace && rebuilt.compilerIdentity !== plan.compilerIdentity) {
    throw new Error('Review the current compiler and program again before funding.');
  }
  assertStorageMass(plan.tx);
}

export function assertFundingOpen(plan, address, storage) {
  if (fundingReceipt(address, plan.scriptHash, storage)) throw new Error('This covenant already has a submission. Check its transaction before signing again.');
  pendingChain.assertAvailable(plan.tx.inputs);
}

export async function fundGenesis({ plan, address, name, sign, signal, current, onStage,
  approveSend, workspace, storage = globalThis.localStorage, locks = globalThis.navigator?.locks, fetchImpl, timeoutMs }) {
  const key = receiptKey(address, plan.scriptHash);
  if (!storage) throw new Error('Enable browser storage to retain the transaction ID before funding.');
  let marker = null;
  const draftKey = workspace?.draft_id && 'covex:studio-funding:' + workspace.draft_id;
  const review = () => {
    signal.throwIfAborted();
    current();
    assertDraftCurrent(workspace, storage, marker);
  };
  const guardedFetch = (...args) => { review(); return (fetchImpl || globalThis.fetch)(...args); };
  const submit = async lock => {
    if (!lock) throw new Error('Funding is already being reviewed in another tab.');
    review();
    assertFundingOpen(plan, address, storage);
    checkReviewedPlan(plan, address, workspace);
    const req = genesisSignRequest(plan, { game:name });
    onStage('signing');
    const answer = await boundedApproval(() => sign(req.txJsonString, req.inputIndexes,
      { covexReview:req.options.covexReview }, signal), 205000, 'Wallet approval expired. Review again.', signal);
    review();
    checkReviewedPlan(plan, address, workspace);
    verifyPlanSignatures({ txJsonString:req.txJsonString, signInputs:req.options.signInputs, address, answer });
    const check = genesisBroadcastBodyFor(plan, answer, { checkOnly:true, address });
    const out = check.transaction.outputs[0];
    if (out.amount !== String(plan.amountSompi) || out.scriptPublicKey.version !== 0 ||
        out.scriptPublicKey.scriptPublicKey !== 'aa20' + plan.scriptHash + '87' ||
        (out.covenant?.covenantId || '') !== plan.covenantId) {
      throw new Error('The first coin changed after the review. Nothing was sent.');
    }
    const txid = transactionIdFor(check);
    const receipt = { txid, amount:String(plan.amountSompi), binding:plan.covenantId,
      feeSompi:String(plan.feeSompi), changeSompi:String(plan.changeSompi),
      platformSompi:String(plan.platformSompi), debitSompi:String(plan.debitSompi) };
    const persist = () => {
      const protectIds = [receipt.txid, receipt.binding, workspace?.draft_id].filter(Boolean);
      if (workspace) reserveWorkspace({ snapshot:workspace, receipt, plan, owner:address }, storage);
      if (!setItemWithEviction(storage, key, JSON.stringify(receipt), { protectIds }).ok) throw new Error('Could not retain the funding receipt. Nothing was sent.');
      if (draftKey) {
        marker = receipt.binding || receipt.txid;
        if (!setItemWithEviction(storage, draftKey, marker, { protectKeys: [key], protectIds }).ok) throw new Error('Could not retain the funding receipt. Nothing was sent.');
      }
      if (fundingReceipt(address, plan.scriptHash, storage)?.txid !== txid) throw new Error('Could not retain the funding receipt. Nothing was sent.');
    };
    onStage('checking');
    try {
      await submitCovenantSpend(check, { signal, accountAddress:address, fetchImpl:guardedFetch, timeoutMs });
    } catch (e) {
      // A server claiming submission during preflight is never authorization
      // to send again. Preserve the local ID even if its answer was malformed.
      if (e?.outcomeUnknown && e.txid === txid) {
        try { persist(); } catch { /* surface the ID in this tab regardless */ }
        return { stage:'uncertain', receipt };
      }
      throw e;
    }
    review();
    if (approveSend) {
      // The exact body stays private to this operation, across the final
      // explicit send decision. Only the derived ID reaches the UI.
      const approved = await boundedApproval(() => approveSend(txid), 120000,
        'The send review expired. Check your inputs and review again.', signal);
      review();
      if (approved !== true) throw new Error('Review cancelled. Nothing was sent.');
    }
    assertFundingOpen(plan, address, storage);
    checkReviewedPlan(plan, address, workspace);
    try { persist(); } catch (cause) {
      // No request has left this tab. Undo only this failed reservation.
      try {
        if (storage.getItem(key) === JSON.stringify(receipt)) storage.removeItem(key);
        if (draftKey && storage.getItem(draftKey) === marker) storage.removeItem(draftKey);
        if (workspace) storage.removeItem('covex.mainnet.editor.v1:' + receipt.txid);
      } catch { /* Restoration still requires an independent index lookup. */ }
      throw new Error('Could not save a funding receipt on this device. Nothing was sent. Check browser storage.', { cause });
    }
    onStage('sending');
    try {
      await submitCovenantSpend({ ...check, check_only:false }, { signal, accountAddress:address, fetchImpl:guardedFetch, timeoutMs });
      // A failure in a local write after node acceptance can never remove
      // the duplicate-send guard. The original snapshot remains recoverable.
      if (workspace) {
        try {
          const opened = acceptWorkspace({ receipt, hash:plan.scriptHash, owner:address }, storage);
          return { stage:'submitted', receipt, opened };
        } catch { return { stage:'submitted', receipt }; }
      }
      return { stage:'submitted', receipt };
    } catch (error) {
      if (error?.outcomeUnknown) return { stage:'uncertain', receipt };
      // The shared submitter only throws a definitive refusal here when no
      // acceptance was possible. Never clear a competing tab's receipt.
      if (storage.getItem(key) === JSON.stringify(receipt)) {
        storage.removeItem(key);
        if (draftKey && storage.getItem(draftKey) === marker) storage.removeItem(draftKey);
        if (workspace) storage.removeItem('covex.mainnet.editor.v1:' + receipt.txid);
      }
      throw error;
    }
  };
  const send = () => locks?.request ? locks.request(key, { ifAvailable:true }, submit) : submit(true);
  if (!draftKey) return send();
  if (!locks?.request) throw new Error('This browser does not support locking this draft across tabs.');
  return locks.request(draftKey, { ifAvailable:true }, lock => {
    if (!lock) throw new Error('Funding this draft is already being reviewed in another tab.');
    return send();
  });
}

// An accepted POST proves node admission, not chain acceptance. A saved
// receipt only names the transaction to look up, never grants a permission.
export async function checkGenesis(receipt, script, options) {
  const tx = await readIndexedTx(receipt.txid, options);
  if (tx.is_accepted !== true) throw new Error('Confirmation is still pending. Check again later. Do not send it again.');
  const zero = tx.outputs?.filter(o => o.index === 0 || o.index === '0') || [];
  const output = zero[0];
  const binding = String(output?.covenant_id || '').toLowerCase();
  if (zero.length !== 1 || String(output.script_public_key || '').toLowerCase() !== script ||
      (output.script_public_key_version !== undefined && uint64(output.script_public_key_version) !== 0n) ||
      !uint64(output.amount) ||
      (typeof output.amount === 'number' && !Number.isSafeInteger(output.amount)) ||
      String(output.amount) !== receipt.amount || binding !== receipt.binding) {
    throw new Error('The index did not confirm the expected first coin. Check the transaction in your wallet. Do not send it again.');
  }
  return true;
}
