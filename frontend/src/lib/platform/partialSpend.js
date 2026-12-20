// partialSpend.js (wallet stream, G2 co-signing). A spend that needs signatures from more than
// one person: one person builds it and signs their own part in Covex Wallet, then passes the
// partly signed spend on as a share link, a file, or a Covex pending-spend slot. Each other
// signer opens it, reads the same plain-words review, and adds only their own signatures in
// their own Covex Wallet. Anyone sends it once every signature is in.
//
// What travels is the unsigned transaction exactly as every wallet signs it, the list of
// signature slots (which coin, which key, which signature type), and the signatures collected
// so far. Never a key. The id is a keyed hash of the unsigned part, so two people holding the
// same id hold the same transaction to the byte, and every reader re-checks every signature
// against the digest it computes itself: a wrong or forged signature is dropped, never sent.
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { blake2b } from '@noble/hashes/blake2b';
import { bytesToHex, hexToBytes, p2pkSpkHex } from './codec.js';
import { parseSafeJsonTx } from '../../wallet/ext/signPskt.js';
import { calcTxSighashHex, calcTxSighashEcdsaHex, ALLOWED_SIGHASH_TYPES } from '../redeemer/spendSighash.js';
import { NATIVE_SUBNETWORK } from './txSign.js';
import { requireFundingOutput } from '../p2shSignInputs.js';

export const PARTIAL_VERSION = 1;
export const MAX_UNSIGNED = 192 * 1024;
const ID_KEY = new TextEncoder().encode('CovexPartialSpend');
const HEX32 = /^[0-9a-f]{64}$/;
const SIG64 = /^[0-9a-f]{128}$/;
const low = (v) => String(v ?? '').trim().toLowerCase();

/** JSON with sorted object keys, so the same content always gives the same bytes and id. */
export function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
}

export function partialId(unsigned) {
  return bytesToHex(blake2b(new TextEncoder().encode(String(unsigned)), { dkLen: 32, key: ID_KEY }));
}

/** The x-only part of a slot signer (an ECDSA slot names the 33 byte compressed key). */
export const keyX = (signer) => (String(signer || '').length === 66 ? String(signer).slice(2) : String(signer || ''));

/**
 * Starts a partly signed spend from a cleaned plan and its wallet request (txSign.walletRequest).
 * `madeBy` is the x-only key of the person who built it (their funding coins are signed by it).
 */
export function buildPartial({ plan, request, funding, madeBy = '', walletAddress = '', project = null, note = '', now = Date.now() }) {
  const tx = JSON.parse(request.txJsonString);
  const first = plan.inputs.length;
  const slots = [];
  plan.inputs.forEach((inp, i) => {
    for (const s of inp.sig_slots) {
      slots.push({
        input: i, offset: s.witness_offset, signer: s.signer, param: s.param,
        sighash: s.sighash || 1, scheme: s.scheme || 'schnorr', by: s.by === 'session' ? 'session' : 'key',
        ...(s.optional ? { optional: true } : {}),
      });
    }
  });
  (funding?.coins || []).forEach((_, k) => {
    slots.push({ input: first + k, offset: null, signer: low(madeBy), param: 'funding', sighash: plan.funding_sighash || 1, scheme: 'schnorr', by: 'key' });
  });
  const u = {
    v: PARTIAL_VERSION,
    network: 'mainnet',
    tx,
    plan_inputs: first,
    slots,
    need: plan.inputs.map((inp, i) => (inp.min_signatures ? { input: i, min: inp.min_signatures } : null)).filter(Boolean),
    meta: {
      entry: String(plan.entry || '').slice(0, 60),
      project_id: String(project?.id || '').slice(0, 80),
      project: String(project?.record?.name || project?.name || '').slice(0, 80),
      note: String(note || '').slice(0, 280),
      made_by: low(madeBy),
      source_address: funding?.coins?.length ? String(walletAddress || '') : '',
      genesis_ids: request.genesisIds || {},
      created_ms: Number(now) || 0,
    },
  };
  const unsigned = canonical(u);
  if (unsigned.length > MAX_UNSIGNED) throw new Error('This spend is too large to pass on.');
  return { covex_partial: PARTIAL_VERSION, id: partialId(unsigned), unsigned, sigs: {} };
}

/** The digest one slot signs, computed here from the transaction itself. */
export function slotDigest(u, slot, parsed = parseSafeJsonTx(u.tx)) {
  const params = {
    version: parsed.version, inputs: parsed.inputs, outputs: parsed.outputs, lockTime: parsed.lockTime,
    gas: parsed.gas, payloadHex: parsed.payloadHex, inputIndex: slot.input, hashType: slot.sighash,
  };
  return slot.scheme === 'ecdsa' ? calcTxSighashEcdsaHex(params) : calcTxSighashHex(params);
}

export function verifySlotSig(u, slot, sigHex, parsed) {
  const sig = low(sigHex);
  if (!SIG64.test(sig)) return false;
  const digest = slotDigest(u, slot, parsed);
  try {
    if (slot.scheme === 'ecdsa') return secp256k1.verify(sig, digest, slot.signer, { lowS: true, prehash: false });
    return schnorr.verify(sig, digest, slot.signer);
  } catch { return false; }
}

// Legacy files place every contract first. Interleaved copies commit the
// exact sorted contract positions in the unsigned document. Never infer them
// from signer labels or assume all ordinary coins belong to one fee payer.
export function isContractInput(u, index) {
  return u.contract_inputs === undefined ? index < u.plan_inputs : u.contract_inputs.includes(index);
}

function checkUnsigned(u) {
  if (!u || typeof u !== 'object' || u.v !== PARTIAL_VERSION) throw new Error('This is not a Covex partly signed spend.');
  if (u.network !== 'mainnet') throw new Error('This spend is not for Kaspa mainnet.');
  const parsed = parseSafeJsonTx(u.tx);
  const n = parsed.inputs.length;
  const pi = Number(u.plan_inputs);
  if (!Number.isInteger(pi) || pi < 0 || pi > n) throw new Error('The spend names more covenant coins than it has.');
  if (u.contract_inputs !== undefined) {
    const positions = u.contract_inputs;
    if (!Array.isArray(positions) || positions.length !== pi || !pi || pi >= n ||
        positions.some((i, k) => !Number.isInteger(i) || i < 0 || i >= n || (k && i <= positions[k - 1])) ||
        positions.every((i, k) => i === k)) {
      throw new Error('The interleaved contract input positions are invalid.');
    }
  }
  if (!Array.isArray(u.slots) || !u.slots.length || u.slots.length > 200) throw new Error('The spend has no signature slots.');
  const covered = new Set();
  u.slots.forEach((s, k) => {
    if (!s || typeof s !== 'object') throw new Error(`Signature ${k + 1} is not readable.`);
    if (!Number.isInteger(s.input) || s.input < 0 || s.input >= n) throw new Error(`Signature ${k + 1} points outside the transaction.`);
    if (!ALLOWED_SIGHASH_TYPES.includes(s.sighash)) throw new Error(`Signature ${k + 1} has a signature type Kaspa does not allow.`);
    if (s.scheme !== 'schnorr' && s.scheme !== 'ecdsa') throw new Error(`Signature ${k + 1} has an unknown scheme.`);
    if (s.scheme === 'schnorr' ? !HEX32.test(s.signer) : !/^0[23][0-9a-f]{64}$/.test(s.signer)) throw new Error(`Signature ${k + 1} names no valid key.`);
    const script = hexToBytes(low(u.tx.inputs[s.input].signatureScript || ''));
    if (isContractInput(u, s.input)) {
      const at = s.offset;
      if (!Number.isInteger(at) || at < 1 || at + 65 > script.length || script[at - 1] !== 0x41 || script.slice(at, at + 65).some((b) => b !== 0)) {
        throw new Error(`Signature ${k + 1} does not point at an empty signature place in its coin.`);
      }
      const spot = `${s.input}:${at}`;
      if (covered.has(spot)) throw new Error('Two signatures point at the same place.');
      covered.add(spot);
    } else {
      if (s.offset !== null || script.length !== 0) throw new Error(`Funding coin ${s.input + 1} is not a plain wallet coin.`);
      if (low(parsed.inputs[s.input].prevSpkHex) !== p2pkSpkHex(s.signer)) throw new Error(`Funding coin ${s.input + 1} is not a coin of the key that signs it.`);
      if (covered.has(`f${s.input}`)) throw new Error('A funding coin is signed twice.');
      covered.add(`f${s.input}`);
      requireFundingOutput(s.input, s.sighash, parsed.outputs.length);
    }
  });
  for (let i = 0; i < n; i += 1) if (!isContractInput(u, i) && !covered.has(`f${i}`)) throw new Error(`Funding coin ${i + 1} has no signer.`);
  const need = Array.isArray(u.need) ? u.need : [];
  const seen = new Set();
  for (const q of need) {
    const on = u.slots.filter((s) => s.input === q?.input);
    if (!q || !Number.isInteger(q.input) || !isContractInput(u, q.input) || seen.has(q.input) || !Number.isInteger(q.min) || q.min < 1 || q.min > on.length) throw new Error('The spend has a signature count that does not fit its coins.');
    if (on.filter((s) => s.optional !== true).length > q.min) throw new Error('The spend has a signature count that does not fit its coins.');
    seen.add(q.input);
  }
  for (const s of u.slots) {
    if (s.optional !== undefined && s.optional !== true) throw new Error('A signature slot is not readable.');
    if (s.optional && !seen.has(s.input)) throw new Error('An optional signature has no signature count.');
  }
  return parsed;
}

/**
 * Reads a partly signed spend (object, JSON text) and checks it all: the id is the hash of the
 * unsigned part, the slots point at empty signature places, and every signature verifies
 * against the digest computed here. Bad signatures are dropped and listed in `dropped`.
 */
export function readPartial(input) {
  let p = input;
  if (typeof p === 'string') {
    try { p = JSON.parse(p); } catch { throw new Error('That is not a Covex partly signed spend.'); }
  }
  if (!p || typeof p !== 'object' || p.covex_partial !== PARTIAL_VERSION || typeof p.unsigned !== 'string') throw new Error('That is not a Covex partly signed spend.');
  if (p.unsigned.length > MAX_UNSIGNED) throw new Error('This spend is too large.');
  const id = partialId(p.unsigned);
  if (p.id !== undefined && low(p.id) !== id) throw new Error('This spend was changed after it was made: its id does not match its content.');
  let u;
  try { u = JSON.parse(p.unsigned); } catch { throw new Error('This spend is not readable.'); }
  if (canonical(u) !== p.unsigned) throw new Error('This spend is not in its canonical form.');
  const parsed = checkUnsigned(u);
  const sigs = {};
  const dropped = [];
  for (const [k, v] of Object.entries(p.sigs && typeof p.sigs === 'object' ? p.sigs : {})) {
    const slot = u.slots[Number(k)];
    if (!/^[0-9]{1,3}$/.test(k) || !slot) { dropped.push(k); continue; }
    if (verifySlotSig(u, slot, v, parsed)) sigs[k] = low(v); else dropped.push(k);
  }
  return finish({ id, unsigned: p.unsigned, u, sigs, dropped, parsed });
}

function finish(r) {
  const slots = r.u.slots.map((s, n) => ({ ...s, n, signed: Object.prototype.hasOwnProperty.call(r.sigs, String(n)) }));
  // Required slots must all be signed. On a coin with a signature count (M of N), the optional
  // slots count towards it, and once it is met the rest may stay empty.
  const counts = (r.u.need || []).map((q) => {
    const on = slots.filter((s) => s.input === q.input);
    return { input: q.input, min: q.min, of: on.length, have: on.filter((s) => s.signed).length };
  });
  const short = new Set(counts.filter((c) => c.have < c.min).map((c) => c.input));
  const missing = slots.filter((s) => !s.signed && (!s.optional || short.has(s.input)));
  const required = missing.filter((s) => !s.optional);
  const stillNeeded = required.length + counts.reduce((t, c) => t + Math.max(0, c.min - c.have - slots.filter((s) => s.input === c.input && !s.signed && !s.optional).length), 0);
  const waitingOn = [...new Set(missing.map((s) => s.signer))];
  return { ...r, slots, missing, waitingOn, counts, stillNeeded, complete: stillNeeded === 0 };
}

/** Witness filler for an optional slot nobody signed: 64 zero bytes and the ALL type, which
 *  checkSig reads as a plain false (no script error), so an M of N count simply skips it. */
export const NO_SIGNATURE = '00'.repeat(64);

/** The portable object of a read spend (what a link, file or pending slot carries). */
export function toPortable(r) {
  return { covex_partial: PARTIAL_VERSION, id: r.id, unsigned: r.unsigned, sigs: { ...r.sigs } };
}

/** Joins two copies of the same spend: every signature that verifies, from either. */
export function mergePartials(a, b) {
  const ra = a.u ? a : readPartial(a);
  const rb = b.u ? b : readPartial(b);
  if (ra.id !== rb.id) throw new Error('These are two different spends, so their signatures cannot be joined.');
  return finish({ ...ra, sigs: { ...ra.sigs, ...rb.sigs }, dropped: [...ra.dropped, ...rb.dropped] });
}

/** True when a slot is for this wallet (x-only key; ECDSA slots match on their x coordinate). */
export const slotIsFor = (slot, xonly) => keyX(slot.signer) === low(xonly);

/**
 * The Covex Wallet request for the slots this wallet still has to sign: one signInputs entry per
 * coin, with that slot's signature type and scheme. Null when there is nothing left for it.
 */
export function requestFor(r, xonly, { covexReview = {} } = {}) {
  const want = new Map();
  for (const s of r.slots) {
    if (s.signed || s.by === 'session' || !slotIsFor(s, xonly)) continue;
    const kind = `${s.sighash}:${s.scheme}`;
    const had = want.get(s.input);
    if (had && had.kind !== kind) throw new Error(`Coin ${s.input + 1} asks your wallet for two different kinds of signature.`);
    want.set(s.input, { kind, sighashType: s.sighash, scheme: s.scheme });
  }
  if (!want.size) return null;
  const signInputs = [...want.entries()].sort((x, y) => x[0] - y[0]).map(([index, w]) => ({ index, sighashType: w.sighashType, ...(w.scheme !== 'schnorr' ? { scheme: w.scheme } : {}), ...(isContractInput(r.u, index) ? { p2sh: true } : {}) }));
  return { txJsonString: JSON.stringify(r.u.tx), options: { signInputs, covexReview } };
}

/**
 * Adds the signatures a wallet (or a session key) returned. Each must verify for a slot of that
 * key on that coin; anything else is refused, so a wallet answer can never fill someone else's slot.
 * `signatures` is [{ index, signatureHex, pubkeyHex? }] (signPskt's answer).
 */
export function addSignatures(r, signatures, signerKey) {
  const sigs = { ...r.sigs };
  let added = 0;
  for (const g of signatures || []) {
    const index = Number(g.index);
    const hex = low(g.signatureHex ?? g.signature_hex ?? g.signature);
    const pub = low(g.pubkeyHex || signerKey);
    const fits = r.slots.filter((s) => s.input === index && !Object.prototype.hasOwnProperty.call(sigs, String(s.n)) && (s.signer === pub || (s.scheme === 'schnorr' && s.signer === keyX(pub))));
    let ok = false;
    for (const s of fits) {
      if (verifySlotSig(r.u, s, hex, r.parsed)) { sigs[String(s.n)] = hex; added += 1; ok = true; }
    }
    if (!ok) throw new Error(`The signature for coin ${index + 1} does not verify for this spend, so it was not added.`);
  }
  return { ...finish({ ...r, sigs }), added };
}

/** The POST /covenant/broadcast body once every signature is in. */
export function finalBody(r, { checkOnly = false } = {}) {
  if (!r.complete) throw new Error(`This spend still needs ${r.stillNeeded} signature${r.stillNeeded === 1 ? '' : 's'}.`);
  const tx = r.u.tx;
  const pi = r.u.plan_inputs;
  const inputs = tx.inputs.map((inp, i) => {
    let script;
    if (isContractInput(r.u, i)) {
      const bytes = hexToBytes(low(inp.signatureScript));
      for (const s of r.slots.filter((x) => x.input === i)) {
        const sg = r.sigs[String(s.n)];
        bytes.set(hexToBytes(sg || NO_SIGNATURE), s.offset);
        bytes[s.offset + 64] = sg ? s.sighash : 0x01;
      }
      script = bytesToHex(bytes);
    } else {
      const s = r.slots.find((x) => x.input === i);
      script = `41${r.sigs[String(s.n)]}${s.sighash.toString(16).padStart(2, '0')}`;
    }
    return { previousOutpoint: { transactionId: inp.transactionId, index: Number(inp.index) }, signatureScript: script, sequence: Number(inp.sequence), sigOpCount: 0, computeBudget: Number(inp.computeBudget) };
  });
  const outputs = tx.outputs.map((o) => ({ amount: String(o.value), scriptPublicKey: { version: 0, scriptPublicKey: o.scriptPublicKey.slice(4) }, ...(o.covenant ? { covenant: { authorizingInput: o.covenant.authorizingInput, covenantId: o.covenant.covenantId } } : {}) }));
  const body = { network: 'mainnet', ...(checkOnly ? { check_only: true } : {}), transaction: { version: 1, inputs, outputs, lockTime: Number(tx.lockTime), subnetworkId: NATIVE_SUBNETWORK, payload: tx.payload } };
  const src = r.u.meta?.source_address;
  if (src && inputs.length > pi) body.source_addresses = inputs.map((_, i) => (isContractInput(r.u, i) ? '' : src));
  return body;
}

// ---- Passing it on ------------------------------------------------------------------------
// A share code is "cvx1." and the spend as deflated JSON in base64url (the link keeps it after
// the #, so it never reaches any server), or "cvx0." with plain JSON where a browser cannot
// compress. A file is the same JSON, pretty printed.

const b64url = (bytes) => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const unb64url = (text) => {
  const t = String(text).replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(t + '='.repeat((4 - (t.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
};

async function pipe(bytes, stream) {
  const out = new Response(new Blob([bytes]).stream().pipeThrough(stream));
  return new Uint8Array(await out.arrayBuffer());
}

export async function encodeShare(r) {
  const json = new TextEncoder().encode(JSON.stringify(r.u ? toPortable(r) : r));
  if (typeof globalThis.CompressionStream === 'function') {
    try { return `cvx1.${b64url(await pipe(json, new globalThis.CompressionStream('deflate-raw')))}`; } catch { /* fall through */ }
  }
  return `cvx0.${b64url(json)}`;
}

export const MAX_SHARE = 400 * 1024;

export async function decodeShare(code) {
  let c = String(code || '').trim();
  const hash = c.indexOf('#');
  if (hash >= 0) c = c.slice(hash + 1);
  c = c.replace(/^p=/, '');
  if (c.length > MAX_SHARE) throw new Error('That share code is too long.');
  let bytes;
  try {
    if (c.startsWith('cvx1.')) {
      if (typeof globalThis.DecompressionStream !== 'function') throw new Error('This browser cannot open compressed share codes.');
      bytes = await pipe(unb64url(c.slice(5)), new globalThis.DecompressionStream('deflate-raw'));
    } else if (c.startsWith('cvx0.')) bytes = unb64url(c.slice(5));
    else if (c.startsWith('{')) bytes = new TextEncoder().encode(c);
    else throw new Error('x');
  } catch (e) {
    throw new Error(e && /browser/.test(e.message) ? e.message : 'That is not a Covex share code or link.', { cause: e });
  }
  if (bytes.length > MAX_UNSIGNED * 2) throw new Error('That share code is too large.');
  return readPartial(new TextDecoder().decode(bytes));
}

export function shareLink(code, origin = (typeof location !== 'undefined' ? location.origin : '')) {
  return `${String(origin).replace(/\/+$/, '')}/cosign#${code}`;
}

export function fileName(r) {
  return `covex-spend-${r.id.slice(0, 12)}.json`;
}

export function fileText(r) {
  return JSON.stringify(toPortable(r), null, 2);
}
