// cosign.js (wallet stream, G2). The Covex page side of co-signed spends, shared by the event
// page bridge (Covex.tx.partial, Covex.tx.cosign, Covex.tx.status, Covex.tx.complete) and the
// Covex /cosign page. A site builds the plan; Covex checks it, shows the plain-words review,
// asks Covex Wallet to sign only this person's slots, and hands back a share link and a file.
// No key is ever passed on: only the unsigned transaction and the signatures collected so far.
import { cleanPlan, chooseFunding, feeFor, walletRequest } from './txSign.js';
import { withCosignWitnesses } from './cosignWitness.js';
import {
  buildPartial, readPartial, addSignatures, encodeShare, decodeShare,
  shareLink, fileName, toPortable, mergePartials, canonical,
} from './partialSpend.js';
import { inspectCosign, cosignBody, remainingSlots, remainingRequest, signatureCount, signingCoverage, verifyCosignCoins } from './cosignReview.js';
import { boundedApproval } from '../signingRequest.js';
import { verifyPlanSignatures } from '../verifyPlanSignatures.js';
import { addressFromScriptHex } from '../../wallet/core/txReview.js';
import { pendingChain } from '../../wallet/core/pendingChain.js';
import { spendStory } from './spendStory.js';
import { p2pkSpkHex } from './codec.js';
import { secp256k1 } from '@noble/curves/secp256k1';
import { messageDigest, verifyMessageSignature, assertMessageSignable } from '../../wallet/core/signMessage.js';
import { slotIdOf, slotLink, putPending, getPending, listPending } from './pendingSlot.js';
import { sessionMessageSign, sessionPublicKeys } from './session.js';

const low = (v) => String(v ?? '').trim().toLowerCase();

/** Reads a partly signed spend given as a share code, a link, JSON text or the object. */
export async function openPartial(partial, { fetchImpl } = {}) {
  const slot = slotIdOf(partial);
  if (slot) return getPending(slot, { fetchImpl });
  if (partial && typeof partial === 'object') return readPartial(partial);
  const t = String(partial || '').trim();
  if (t.startsWith('{')) return readPartial(t);
  return decodeShare(t);
}

/** The wallet signatures from a Covex Wallet answer: [{ index, signatureHex, pubkeyHex }]. */
export function signaturesOf(signed) {
  if (Array.isArray(signed?.signatures)) {
    return signed.signatures.map((s) => ({ index: Number(s.index), signatureHex: low(s.signatureHex ?? s.signature_hex ?? s.signature), pubkeyHex: low(s.pubkeyHex || '') }));
  }
  const wire = typeof signed === 'string' ? JSON.parse(signed) : (signed?.signedJson ? JSON.parse(signed.signedJson) : signed);
  const tx = wire?.transaction || wire?.tx || wire;
  const out = [];
  (tx?.inputs || []).forEach((inp, index) => {
    for (const [pub, sig] of Object.entries(inp?.partialSigs || {})) out.push({ index, signatureHex: low(sig), pubkeyHex: low(pub) });
  });
  return out;
}

/** The Covex page review numbers (ReviewSheet shape) for a partly signed spend. */
export function partialSummary(r, xonly) {
  const mine = xonly ? p2pkSpkHex(xonly) : '';
  const tx = r.u.tx;
  const rows = tx.outputs.map((o, n) => {
    const spk = low(o.scriptPublicKey).slice(4);
    let to = 'another script';
    if (spk === mine) to = 'your wallet';
    else if (/^aa20[0-9a-f]{64}87$/.test(spk)) to = o.covenant ? 'a covenant coin' : 'a script address';
    else if (/^(20[0-9a-f]{64}ac|210[23][0-9a-f]{64}ab)$/.test(spk)) to = 'another wallet';
    return { n: n + 1, sompi: BigInt(o.value), to, spk };
  });
  const totalIn = tx.inputs.reduce((s, i) => s + BigInt(i.utxo.amount), 0n);
  const totalOut = rows.reduce((s, x) => s + x.sompi, 0n);
  const fromWallet = tx.inputs.filter((i) => low(i.utxo.scriptPublicKey).slice(4) === mine).reduce((s, i) => s + BigInt(i.utxo.amount), 0n);
  const outToWallets = rows.filter((x) => /^(20[0-9a-f]{64}ac|210[23][0-9a-f]{64}ab)$/.test(x.spk)).reduce((s, x) => s + x.sompi, 0n);
  const toOthers = rows.filter((x) => x.spk !== mine && !/^aa20/.test(x.spk)).reduce((s, x) => s + x.sompi, 0n);
  const fee = totalIn - totalOut;
  return {
    rows, fromWallet, networkFee: fee < 0n ? 0n : fee, toOthers, coinsSpent: r.u.plan_inputs, outToWallets,
    movesFunds: r.u.plan_inputs > 0 && fromWallet === 0n && outToWallets > 0n,
  };
}

export function storyOf(r, { project = null, xonly = '' } = {}) {
  return spendStory({ tx: r.u.tx, planInputs: r.u.plan_inputs, contractInputs: r.u.contract_inputs, slots: r.slots, counts: r.counts, project, walletXonly: xonly, entry: r.u.meta?.entry || '' });
}

/** What a site (or the /cosign page) gets back: the share code, link and where it stands. */
export async function statusOf(r, { origin } = {}) {
  const code = await encodeShare(r);
  const required = signatureCount(r);
  return {
    id: r.id,
    code,
    link: shareLink(code, origin),
    file_name: fileName(r),
    partial: toPortable(r),
    complete: r.complete,
    signed: r.slots.filter(slot => slot.signed).length,
    needed: required,
    still_needed: r.stillNeeded,
    waiting_on: [...new Set(remainingSlots(r).map(s => s.signer))],
    dropped: r.dropped || [],
    entry: r.u.meta?.entry || '',
    note: r.u.meta?.note || '',
    slot: r.slot ? { id: r.slot, link: slotLink(r.slot, origin), expires_ms: r.expires_ms || 0 } : null,
  };
}

/** Keeps the waiting copy on Covex up to date when this spend came from there or was asked to go there. */
async function syncSlot(r, host, fetchImpl) {
  if (!host && !r.slot) return r;
  try {
    const put = await putPending(r, { fetchImpl });
    return { ...r, slot: r.id, expires_ms: put.expires_ms || r.expires_ms || 0, slot_error: '' };
  } catch (e) {
    return { ...r, slot_error: String(e.message || e).slice(0, 200) };
  }
}

/**
 * Signs this wallet's open slots of `r` in Covex Wallet after the Covex page review.
 * `ask(summary)` shows the review and resolves true to go on. Returns the new read spend.
 */
export async function signMine(r, { wallet, xonly, ask, project = null, sessionSign = null, fetchImpl, signal, current = () => {} }) {
  const shape = inspectCosign(r);
  if (r.dropped?.length) throw new Error('A signature did not verify. Reopen a clean copy before signing.');
  const story = storyOf(r, { project, xonly });
  const providerRequest = remainingRequest(r, xonly);
  const reviewLines = [...signingCoverage(providerRequest, r.u.tx.outputs.length), ...story.lines];
  const sessionNeeded = !!sessionSign && remainingSlots(r).some(s => s.by === 'session');
  if (!providerRequest && !sessionNeeded) return { r, signedNow:0, story };
  // An asynchronous response must never attach to a spend edited or merged
  // while a wallet, session or coin check was outstanding.
  const reviewState = () => canonical([r.id, r.unsigned, r.u, r.slots, r.sigs, r.missing, r.counts]);
  const reviewed = reviewState();
  const stillActive = () => {
    signal?.throwIfAborted();
    current();
    if (reviewState() !== reviewed) throw new Error('The spend changed during review. Reopen the latest copy.');
    pendingChain.assertAvailable(r.u.tx.inputs);
  };
  const progress = read => {
    const needed = signatureCount(read);
    const others = [...new Set(remainingSlots(read).map(s => s.signer))].filter(k => (k.length === 66 ? k.slice(2) : k) !== low(xonly));
    return { needed, signed:needed - read.stillNeeded, waiting:others.map(k => `${k.slice(0, 8)}…${k.slice(-4)}`) };
  };
  // Ask before invoking even a delegated signer. The standalone page has
  // already shown its own consent dialog when it supplies ask:null.
  stillActive();
  const summary = { ...partialSummary(r, xonly), story:reviewLines.slice(), cosign:progress(r), mass:shape.mass, storage:shape.storage };
  if (ask && !(await boundedApproval(() => ask(summary), 120000, 'The Co-sign review expired. Check the original spend again.', signal))) throw new Error('Declined on the Covex page.');
  stillActive();
  await verifyCosignCoins(r, { signal, fetchImpl });
  stillActive();
  let next = r;
  if (sessionNeeded) {
    const original = r.unsigned;
    // Give the delegate a separate copy. It can only fill open session slots.
    const allowed = new Set(remainingSlots(r).filter(s => s.by === 'session').map(s => String(s.n)));
    const updated = await sessionSign(readPartial(toPortable(r)));
    stillActive();
    if (updated.unsigned !== original) throw new Error('The session returned a different spend.');
    const verified = readPartial(toPortable(updated));
    if (verified.dropped.length) throw new Error('The session returned an invalid signature.');
    if (Object.entries(verified.sigs).some(([i, value]) => value !== r.sigs[i] && !allowed.has(i))) {
      throw new Error('The session returned a signature outside its assigned slots. Review the original spend.');
    }
    next = mergePartials(r, verified);
  }
  const review = {
    entry:next.u.meta?.entry || 'co-signed spend',
    game:next.u.meta?.project || '',
    ...(next.u.meta?.note ? { args:[{ name:'Purpose', type:'text', value:next.u.meta.note }] } : {}),
    // The wallet derives its own coverage. Preserve its bounded story
    // space for the contract rules, independently of the input count.
    cosign:progress(next), story:story.lines,
  };
  const req = remainingRequest(next, xonly, { covexReview:review });
  if (!req) return { r:next, signedNow:Object.keys(next.sigs).length - Object.keys(r.sigs).length, story };
  const { txJsonString, options:{ signInputs } } = req;
  // A delegate can satisfy a threshold during review. Only remove those
  // completed inputs. Never expand or change what the user authorized.
  const approved = new Set(providerRequest?.options.signInputs.map(item => JSON.stringify(item)));
  if (txJsonString !== providerRequest?.txJsonString || signInputs.some(item => !approved.has(JSON.stringify(item)))) {
    throw new Error('The requested signatures changed during review. Reopen the updated spend and review it again.');
  }
  const signed = await wallet.signTransactionInputs(txJsonString, signInputs.map(s => ({ ...s })), { covexReview:review }, signal);
  stillActive();
  verifyPlanSignatures({ txJsonString, signInputs, address:addressFromScriptHex(p2pkSpkHex(xonly)), answer:signed });
  const after = addSignatures(next, signaturesOf(signed), xonly);
  return { r:after, signedNow:after.added, story };
}

/** Handlers for the event page bridge. */
export function cosignHandlers({ me, ask, getWallet, getProject, sessionKeys = async () => new Set(), sessionSigner = null, fetchCoins, origin, stepNote = () => '', fetchImpl = undefined, signalFor, reviewComplete }) {
  const project = () => getProject();
  let active = false;
  const once = task => async input => {
    if (active) throw new Error('Finish or cancel the current Co-sign review first.');
    const { address, xonly } = me();
    const signal = signalFor?.();
    const initial = getWallet();
    const id = project()?.id;
    const route = globalThis.location?.href;
    const current = () => {
      signal?.throwIfAborted();
      const wallet = getWallet();
      // The event's me() callback may open a connection prompt when a
      // wallet disconnects. Check the observed account directly in that case.
      const accountChanged = initial?.address ? wallet?.address !== address : me().xonly !== xonly;
      if (accountChanged || wallet?.appNetwork !== initial?.appNetwork || wallet?.activeWalletId !== initial?.activeWalletId ||
          project()?.id !== id || globalThis.location?.href !== route) {
        throw new Error('The wallet, network, event or page changed. Start a fresh review.');
      }
    };
    active = true;
    try { return await task(input, current, { address, xonly, signal }); }
    finally { active = false; }
  };
  const forThisEvent = (r) => {
    const pid = project()?.id;
    if (r.u.meta?.project_id && pid && r.u.meta.project_id !== pid) throw new Error('This spend belongs to another event. Open its link on Covex instead.');
    return r;
  };
  return {
    'tx.partial': once(async ({ plan: raw, note, host }, current, { address, xonly, signal }) => {
      const keys = await sessionKeys();
      const plan = cleanPlan(withCosignWitnesses(raw), xonly, { sessionKeys: keys, cosign: true });
      const totalIn = plan.inputs.reduce((s, i) => s + BigInt(i.value_sompi), 0n);
      const totalOut = plan.outputs.reduce((s, o) => s + BigInt(o.value_sompi), 0n);
      const coins = plan.genesis || totalOut + feeFor(plan, 0) > totalIn ? await fetchCoins(address, xonly) : [];
      const funding = chooseFunding(plan, coins);
      const p = project();
      const purpose = String(note || '').slice(0, 280) || stepNote(plan, p) || '';
      const request = walletRequest(plan, funding, xonly, { project: p?.record?.name || '', note: purpose });
      let r = readPartial(buildPartial({ plan, request, funding, madeBy: xonly, walletAddress: address, project: p, note: purpose }));
      const sessionSign = sessionSigner ? (x) => sessionSigner(x, plan) : null;
      ({ r } = await signMine(r, { wallet: getWallet(), xonly, ask, project: p, sessionSign, fetchImpl, signal, current }));
      current();
      r = await syncSlot(r, host === true, fetchImpl);
      return { ...(await statusOf(r, { origin })), ...(r.slot_error ? { slot_error: r.slot_error } : {}) };
    }),
    'tx.cosign': once(async ({ partial, host }, current, { xonly, signal }) => {
      const r0 = forThisEvent(await openPartial(partial, { fetchImpl }));
      const { r: signed, signedNow } = await signMine(r0, { wallet: getWallet(), xonly, ask, project: project(), fetchImpl, signal, current });
      if (!signedNow && signed === r0 && !remainingRequest(r0, xonly)) throw new Error('This wallet has nothing left to sign in this spend.');
      current();
      const r = await syncSlot(signed, host === true, fetchImpl);
      return { ...(await statusOf(r, { origin })), ...(r.slot_error ? { slot_error: r.slot_error } : {}) };
    }),
    // The spends waiting on Covex for this wallet in this event.
    'tx.waiting': async () => {
      const { xonly } = me();
      const rows = await listPending({ signer: xonly, project: project()?.id, fetchImpl });
      return { spends: rows.map((x) => ({ ...x, slot: x.id, link: slotLink(x.id, origin) })) };
    },
    'tx.status': async ({ partial, other }) => {
      let r = forThisEvent(await openPartial(partial, { fetchImpl }));
      if (other) r = mergePartials(r, forThisEvent(await openPartial(other, { fetchImpl })));
      return { ...(await statusOf(r, { origin })), story: storyOf(r, { project: project(), xonly: '' }).lines };
    },
    'tx.complete': async ({ partial, check_only: checkOnly }) => {
      const signal = signalFor?.();
      const r = forThisEvent(await openPartial(partial, { fetchImpl }));
      const body = cosignBody(r, { checkOnly: !!checkOnly });
      await verifyCosignCoins(r, { fetchImpl, signal });
      signal?.throwIfAborted();
      if (!checkOnly && reviewComplete) await reviewComplete(r, body, signal);
      signal?.throwIfAborted();
      return { body, id: r.id };
    },
  };
}

/** The compressed (33 byte) key of an ECDSA message signature, recovered and then checked. */
export function compressedKeyOf(signatureHex, message, options, xonly) {
  try {
    const d = messageDigest(message, options);
    for (const bit of [0, 1]) {
      let pub = '';
      try { pub = secp256k1.Signature.fromCompact(signatureHex).addRecoveryBit(bit).recoverPublicKey(d).toHex(true); } catch { continue; }
      if (pub.slice(2) === low(xonly) && verifyMessageSignature(signatureHex, message, pub, options)) return pub;
    }
  } catch { /* fall through */ }
  return '';
}

/** Message signatures a covenant checks (checkMsgSig): signed in Covex Wallet, or by a session key. */
export function messageHandlers({ me, getWallet, store = null, pid = '' }) {
  const keyCache = new Map();
  const walletSign = async (message, options) => {
    const { xonly } = me();
    // Guard fix 2026-12-16: a message that starts like a transaction signature hash is refused
    // here, before Covex Wallet is asked, so no wallet window or approval prompt opens and the
    // site gets the refusal at once.
    assertMessageSignable(String(message), options);
    const w = getWallet();
    if (typeof w?.signMessage !== 'function') throw new Error('This wallet cannot sign messages. Use Covex Wallet.');
    const signature = low(await (async () => { const s = await w.signMessage(String(message), options); return typeof s === 'string' ? s : s?.signature; })());
    const out = { signature, xonly, ...options };
    if (options.scheme === 'ecdsa') {
      const compressed = compressedKeyOf(signature, String(message), options, xonly);
      if (compressed) { out.public_key = compressed; keyCache.set(xonly, compressed); }
    }
    return out;
  };
  const handlers = {
    'wallet.signMessage': async ({ message, hash, scheme, encoding }) => walletSign(message, { hash: hash || 'personal', scheme: scheme || 'schnorr', encoding: encoding || 'text' }),
    // The wallet's key in both forms. The compressed form comes from one harmless ECDSA signature
    // that Covex Wallet shows for review, so it is asked for only once per page.
    'wallet.publicKey': async () => {
      const { xonly } = me();
      if (!keyCache.has(xonly)) await walletSign('Covex public key', { hash: 'sha256', scheme: 'ecdsa', encoding: 'text' });
      return { xonly, compressed: keyCache.get(xonly) || '' };
    },
  };
  if (store) {
    handlers['session.signMessage'] = async ({ label, message, hash, scheme, encoding }) => sessionMessageSign(store, pid, label, String(message), { hash, scheme, encoding });
    handlers['session.publicKey'] = async ({ label }) => sessionPublicKeys(store, pid, label);
  }
  return handlers;
}
