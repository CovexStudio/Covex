// cosign.js (wallet stream, G2). The Covex page side of co-signed spends, shared by the event
// page bridge (Covex.tx.partial, Covex.tx.cosign, Covex.tx.status, Covex.tx.complete) and the
// Covex /cosign page. A site builds the plan; Covex checks it, shows the plain-words review,
// asks Covex Wallet to sign only this person's slots, and hands back a share link and a file.
// No key is ever passed on: only the unsigned transaction and the signatures collected so far.
import { cleanPlan, chooseFunding, walletRequest } from './txSign.js';
import {
  buildPartial, readPartial, requestFor, addSignatures, finalBody, encodeShare, decodeShare,
  shareLink, fileName, toPortable, mergePartials,
} from './partialSpend.js';
import { spendStory } from './spendStory.js';
import { p2pkSpkHex } from './codec.js';

const low = (v) => String(v ?? '').trim().toLowerCase();

/** Reads a partly signed spend given as a share code, a link, JSON text or the object. */
export async function openPartial(partial) {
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
  const mine = p2pkSpkHex(xonly);
  const tx = r.u.tx;
  const rows = tx.outputs.map((o, n) => {
    const spk = low(o.scriptPublicKey).slice(4);
    let to = 'another script';
    if (spk === mine) to = 'your wallet';
    else if (/^aa20[0-9a-f]{64}87$/.test(spk)) to = o.covenant ? 'a covenant coin' : 'a script address';
    else if (/^20[0-9a-f]{64}ac$/.test(spk)) to = 'another wallet';
    return { n: n + 1, sompi: BigInt(o.value), to, spk };
  });
  const totalIn = tx.inputs.reduce((s, i) => s + BigInt(i.utxo.amount), 0n);
  const totalOut = rows.reduce((s, x) => s + x.sompi, 0n);
  const fromWallet = tx.inputs.filter((i) => low(i.utxo.scriptPublicKey).slice(4) === mine).reduce((s, i) => s + BigInt(i.utxo.amount), 0n);
  const outToWallets = rows.filter((x) => /^20[0-9a-f]{64}ac$/.test(x.spk)).reduce((s, x) => s + x.sompi, 0n);
  const toOthers = rows.filter((x) => x.spk !== mine && !/^aa20/.test(x.spk)).reduce((s, x) => s + x.sompi, 0n);
  const fee = totalIn - totalOut;
  return {
    rows, fromWallet, networkFee: fee < 0n ? 0n : fee, toOthers, coinsSpent: r.u.plan_inputs, outToWallets,
    movesFunds: r.u.plan_inputs > 0 && fromWallet === 0n && outToWallets > 0n,
  };
}

export function storyOf(r, { project = null, xonly = '' } = {}) {
  return spendStory({ tx: r.u.tx, planInputs: r.u.plan_inputs, slots: r.slots, counts: r.counts, project, walletXonly: xonly, entry: r.u.meta?.entry || '' });
}

/** What a site (or the /cosign page) gets back: the share code, link and where it stands. */
export async function statusOf(r, { origin } = {}) {
  const code = await encodeShare(r);
  const required = r.slots.filter((s) => !s.optional).length + (r.counts || []).reduce((t, c) => t + c.min, 0);
  return {
    id: r.id,
    code,
    link: shareLink(code, origin),
    file_name: fileName(r),
    partial: toPortable(r),
    complete: r.complete,
    signed: Object.keys(r.sigs).length,
    needed: required,
    still_needed: r.stillNeeded,
    waiting_on: r.waitingOn,
    dropped: r.dropped || [],
    entry: r.u.meta?.entry || '',
    note: r.u.meta?.note || '',
  };
}

/**
 * Signs this wallet's open slots of `r` in Covex Wallet after the Covex page review.
 * `ask(summary)` shows the review and resolves true to go on. Returns the new read spend.
 */
export async function signMine(r, { wallet, xonly, ask, project = null, sessionSign = null }) {
  const story = storyOf(r, { project, xonly });
  let next = r;
  if (sessionSign) next = await sessionSign(next);
  const signedCount = Object.keys(next.sigs).length;
  const required = next.slots.filter((s) => !s.optional).length + (next.counts || []).reduce((t, c) => t + c.min, 0);
  const review = {
    entry: next.u.meta?.entry || 'co-signed spend',
    game: next.u.meta?.project || '',
    ...(next.u.meta?.note ? { args: [{ name: 'Purpose', type: 'text', value: next.u.meta.note }] } : {}),
    cosign: { needed: required, signed: Math.min(signedCount, required), waiting: next.waitingOn.filter((k) => k !== low(xonly)).map((k) => `${k.slice(0, 8)}…${k.slice(-4)}`) },
    story: story.lines,
  };
  const req = requestFor(next, xonly, { covexReview: review });
  if (!req) return { r: next, signedNow: 0, story };
  const summary = { ...partialSummary(next, xonly), story: story.lines, cosign: review.cosign };
  if (ask && !(await ask(summary))) throw new Error('Declined on the Covex page.');
  const signed = await wallet.signTransactionInputs(req.txJsonString, req.options.signInputs, { covexReview: req.options.covexReview });
  const mine = signaturesOf(signed);
  const after = addSignatures(next, mine, xonly);
  return { r: after, signedNow: after.added, story };
}

/** Handlers for the event page bridge. */
export function cosignHandlers({ me, ask, getWallet, getProject, sessionKeys = async () => new Set(), sessionSigner = null, fetchCoins, origin, stepNote = () => '' }) {
  const project = () => getProject();
  const forThisEvent = (r) => {
    const pid = project()?.id;
    if (r.u.meta?.project_id && pid && r.u.meta.project_id !== pid) throw new Error('This spend belongs to another event. Open its link on Covex instead.');
    return r;
  };
  return {
    'tx.partial': async ({ plan: raw, note }) => {
      const { address, xonly } = me();
      const keys = await sessionKeys();
      const plan = cleanPlan(raw, xonly, { sessionKeys: keys, cosign: true });
      const totalIn = plan.inputs.reduce((s, i) => s + BigInt(i.value_sompi), 0n);
      const totalOut = plan.outputs.reduce((s, o) => s + BigInt(o.value_sompi), 0n);
      const coins = plan.genesis || totalOut >= totalIn ? await fetchCoins(address, xonly) : [];
      const funding = chooseFunding(plan, coins);
      const p = project();
      const purpose = String(note || '').slice(0, 280) || stepNote(plan, p) || '';
      const request = walletRequest(plan, funding, xonly, { project: p?.record?.name || '', note: purpose });
      let r = readPartial(buildPartial({ plan, request, funding, madeBy: xonly, walletAddress: address, project: p, note: purpose }));
      const sessionSign = sessionSigner ? (x) => sessionSigner(x, plan) : null;
      ({ r } = await signMine(r, { wallet: getWallet(), xonly, ask, project: p, sessionSign }));
      return statusOf(r, { origin });
    },
    'tx.cosign': async ({ partial }) => {
      const { xonly } = me();
      const r0 = forThisEvent(await openPartial(partial));
      const { r, signedNow } = await signMine(r0, { wallet: getWallet(), xonly, ask, project: project() });
      if (!signedNow && r === r0 && !requestFor(r0, xonly)) throw new Error('This wallet has nothing left to sign in this spend.');
      return statusOf(r, { origin });
    },
    'tx.status': async ({ partial, other }) => {
      let r = forThisEvent(await openPartial(partial));
      if (other) r = mergePartials(r, forThisEvent(await openPartial(other)));
      return { ...(await statusOf(r, { origin })), story: storyOf(r, { project: project(), xonly: '' }).lines };
    },
    'tx.complete': async ({ partial, check_only: checkOnly }) => {
      const r = forThisEvent(await openPartial(partial));
      return { body: finalBody(r, { checkOnly: !!checkOnly }), id: r.id };
    },
  };
}

/** Message signatures a covenant checks (checkMsgSig): signed in Covex Wallet, never here. */
export function messageHandlers({ me, getWallet }) {
  return {
    'wallet.signMessage': async ({ message, hash, scheme, encoding }) => {
      const { xonly } = me();
      const w = getWallet();
      if (typeof w?.signMessage !== 'function') throw new Error('This wallet cannot sign messages. Use Covex Wallet.');
      const options = { hash: hash || 'personal', scheme: scheme || 'schnorr', encoding: encoding || 'text' };
      const signature = await w.signMessage(String(message), options);
      return { signature: low(typeof signature === 'string' ? signature : signature?.signature), xonly, ...options };
    },
  };
}
