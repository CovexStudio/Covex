// The same two public envelopes as the offline Co-sign utility. No SDK
// conversion, key material, signature discovery, wallet prompts or network.
import { addSignatures, keyX, readPartial, requestFor, toPortable } from './partialSpend.js';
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
  if (new Set(slots.map(s => s.input)).size !== slots.length) {
    throw new Error('This participant has multiple slots on one input. Use the complete Co-sign file.');
  }
  return slots;
}

function intent(read, account, signed) {
  const copy = readPartial(toPortable(read));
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

export function importSignatureReply(read, account, text) {
  if (typeof text !== 'string' || text.length > 65536) throw new Error('Choose a JSON signature reply under 64 KiB.');
  let file;
  try { file = JSON.parse(text); }
  catch { throw new Error('The reply is not readable JSON. Choose the original signature file.'); }
  if (!fields(file, ['id','signatures']) || !Array.isArray(file.signatures)) {
    throw new Error('Choose a signature reply. To import a full Co-sign file, use Join another copy.');
  }
  if (file.id !== read.id) throw new Error('The reply belongs to a different spend. Compare the full spend IDs.');
  const { copy, slots, verify } = intent(read, account, false);
  if (file.signatures.length !== slots.length) throw new Error('The reply must cover exactly the listed inputs for this participant.');
  const remaining = new Map(slots.map(s => [s.input, s]));
  for (const sig of file.signatures) {
    const s = remaining.get(sig?.index);
    if (!fields(sig, ['index','pubkeyHex','signatureHex','scheme','sighashType']) || !s ||
        sig.pubkeyHex !== s.signer || typeof sig.signatureHex !== 'string' || !/^[0-9a-f]{128}$/.test(sig.signatureHex) ||
        (sig.scheme === undefined ? 'schnorr' : sig.scheme) !== s.scheme ||
        (sig.sighashType === undefined ? 1 : sig.sighashType) !== s.sighash) {
      throw new Error('Unexpected input, signer or signature type. Compare the selected participant and signing request.');
    }
    remaining.delete(s.input);
  }
  verify(file.signatures);
  const next = addSignatures(copy, file.signatures);
  // A reused key must never turn one approval into a delegated or extra slot.
  if (next.added !== slots.length || slots.some(s => !next.sigs[s.n])) {
    throw new Error('The reply would fill an unrequested slot. Use the complete Co-sign file.');
  }
  // Imported signatures remain local, even if the original was a hosted copy.
  return readPartial(toPortable(next));
}
