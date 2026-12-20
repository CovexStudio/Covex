// The same two public envelopes as the offline Co-sign utility. No SDK
// conversion, key material, signature discovery, wallet prompts or network.
import { addSignatures, canonical, keyX, readPartial, requestFor, toPortable } from './partialSpend.js';
import { inspectCosign, remainingSlots } from './cosignReview.js';
import { p2pkSpkHex } from './codec.js';
import { verifyPlanSignatures } from '../verifyPlanSignatures.js';
import { addressFromScriptHex } from '../../wallet/core/txReview.js';

const fields = (item, allowed) => item && typeof item === 'object' && !Array.isArray(item) &&
  Object.keys(item).every(k => allowed.includes(k));

export function exchangeAccounts(read) {
  const keys = slots => [...new Set(slots.filter(s => s.by === 'key').map(s => keyX(s.signer)))];
  return { waiting: keys(remainingSlots(read)), signed: keys(read.slots.filter(s => s.signed)) };
}

export function exchangeSlots(read, account, signed) {
  const slots = (signed ? read.slots.filter(s => s.signed) : remainingSlots(read))
    .filter(s => s.by === 'key' && keyX(s.signer) === account);
  if (!slots.length) throw new Error(signed ? 'No verified signatures for this participant.' : 'No outstanding signature for this participant.');
  // The reply's spend ID is metadata. Never rely on it to bind inputs or
  // outputs left open by a more permissive signature.
  if (slots.some(s => s.sighash !== 1)) {
    throw new Error('Separate files require SIGHASH_ALL on each selected input. Use the full Co-sign file to review other types.');
  }
  const owned = read.slots.filter(s => keyX(s.signer) === account);
  if (new Set(owned.map(s => s.input)).size !== owned.length) {
    throw new Error('This participant has multiple slots on one input. Use the complete Co-sign file.');
  }
  return slots;
}

function intent(read, account, signed) {
  const copy = readPartial(toPortable(read));
  if (canonical(read.u) !== copy.unsigned) throw new Error('The spend changed during review. Reopen the original copy.');
  if (read.dropped?.length || copy.dropped.length) throw new Error('Choose a copy without invalid signatures.');
  inspectCosign(copy);
  const slots = exchangeSlots(copy, account, signed);
  const request = requestFor({ ...copy, slots: slots.map(s => ({ ...s, signed:false })) }, account);
  const verify = signatures => verifyPlanSignatures({
    txJsonString:request.txJsonString, signInputs:request.options.signInputs,
    address:addressFromScriptHex(p2pkSpkHex(account)), answer:{ signatures },
  });
  return { copy, request, slots, verify };
}

export function signingRequestFile(read, account) {
  const { copy, request } = intent(read, account, false);
  return { id:copy.id, ...request };
}

export function signatureReplyFile(read, account) {
  const { copy, slots, verify } = intent(read, account, true);
  const signatures = slots.map(s => ({
    index:s.input, pubkeyHex:s.signer, signatureHex:copy.sigs[s.n], scheme:s.scheme, sighashType:s.sighash,
  })).sort((a,b) => a.index - b.index);
  verify(signatures);
  return { id:copy.id, signatures };
}

// An independent signer may preserve the wallet's exact signedJson wire
// instead of extracting compact signatures. Refuse conversion through a
// different transaction model. Only partialSigs may differ from the request.
function walletReply(file, request, slots) {
  let wire;
  try { wire = JSON.parse(file.signedJson); }
  catch { throw new Error('The wallet response is not a readable signed transaction.'); }
  if (!Array.isArray(wire?.inputs)) throw new Error('Use the complete signedJson transaction from the wallet.');
  const signatures = [];
  const inputs = wire.inputs.map((input, index) => {
    const { partialSigs, ...txInput } = input || {};
    if (partialSigs !== undefined) {
      const slot = slots.find(s => s.input === index);
      if (!slot || !fields(partialSigs, [slot.signer]) || Object.keys(partialSigs).length !== 1) {
        throw new Error('The wallet reply includes an unexpected input or signer.');
      }
      signatures.push({ index, pubkeyHex:slot.signer, signatureHex:partialSigs[slot.signer],
        scheme:slot.scheme, sighashType:slot.sighash });
    }
    return txInput;
  });
  if (canonical({ ...wire, inputs }) !== canonical(JSON.parse(request.txJsonString))) {
    throw new Error('The wallet response changed the reviewed transaction. Start with the original request.');
  }
  return signatures;
}

export function importSignatureReply(read, account, text) {
  if (typeof text !== 'string' || text.length > 65536) throw new Error('Choose a JSON signature reply under 64 KiB.');
  let file;
  try { file = JSON.parse(text); }
  catch { throw new Error('The reply is not readable JSON. Choose the original signature file.'); }
  const wallet = fields(file, ['id','signedJson']) && typeof file.signedJson === 'string';
  if (!wallet && (!fields(file, ['id','signatures']) || !Array.isArray(file.signatures))) {
    throw new Error('Choose a signature reply. To import a full Co-sign file, use Join another copy.');
  }
  if (file.id !== read.id) throw new Error('The reply belongs to a different spend. Compare the full spend IDs.');
  const { copy, slots, verify, request } = intent(read, account, false);
  const signatures = wallet ? walletReply(file, request, slots) : file.signatures;
  // A participant who resumes from the same partially signed document may
  // export all their signatures, including those we already verified. Only
  // accept identical repeats. Never replace or count an earlier approval.
  const remaining = new Map(slots.map(s => [s.input, s]));
  const previous = new Map(copy.slots.filter(s => s.signed && s.by === 'key' &&
    keyX(s.signer) === account && s.sighash === 1).map(s => [s.input, s]));
  const fresh = [];
  const seen = new Set();
  for (const sig of signatures) {
    const s = remaining.get(sig?.index) || previous.get(sig?.index);
    if (!fields(sig, ['index','pubkeyHex','signatureHex','scheme','sighashType']) || !s || seen.has(s.input) ||
        sig.pubkeyHex !== s.signer || typeof sig.signatureHex !== 'string' || !/^[0-9a-f]{128}$/.test(sig.signatureHex) ||
        (sig.scheme === undefined ? 'schnorr' : sig.scheme) !== s.scheme ||
        (sig.sighashType === undefined ? 1 : sig.sighashType) !== s.sighash) {
      throw new Error('Unexpected input, signer or signature type. Compare the selected participant and signing request.');
    }
    seen.add(s.input);
    if (s.signed) {
      if (copy.sigs[s.n] !== sig.signatureHex) throw new Error('The reply changes an earlier signature. Compare the original copies.');
      continue;
    }
    fresh.push(sig);
    remaining.delete(s.input);
  }
  if (remaining.size) throw new Error('The reply must cover all listed inputs for this participant.');
  verify(fresh);
  const next = addSignatures(copy, fresh);
  // A reused key must never turn one approval into a delegated or extra slot.
  if (next.added !== slots.length || slots.some(s => !next.sigs[s.n])) {
    throw new Error('The reply would fill an unrequested slot. Use the complete Co-sign file.');
  }
  // Imported signatures remain local, even if the original was a hosted copy.
  return readPartial(toPortable(next));
}
