import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { ADDRESS_VERSION, decodeKaspaAddress } from './multiparty/kaspaAddress.js';
import { previewSignPskt } from '../wallet/ext/signPskt.js';

function keyOf(address) {
  const account = decodeKaspaAddress(address);
  if (account.version !== ADDRESS_VERSION.PUBKEY || account.payload.length !== 32) {
    throw new Error('Reconnect the Covex Wallet account that owns this spend.');
  }
  return Array.from(account.payload, b => b.toString(16).padStart(2, '0')).join('');
}

function comparable(tx) {
  // A signature response may add partialSigs and reorder JSON properties, nothing else.
  return JSON.stringify(tx, (key, v) => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return v;
    return Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]]));
  });
}
function transaction(wire) {
  const data = typeof wire === 'string' ? JSON.parse(wire) : wire;
  return data?.transaction || data?.tx || data;
}

/** Covex returns the original PSKT with signatures attached. Check the original
 * digests and requested input set, including when a provider wraps the wire. */
export function verifyPlanSignatures({ txJsonString, signInputs, address, answer }) {
  const expectedKey = keyOf(address);
  const { digests } = previewSignPskt({ txJsonString, options: { signInputs } });
  const expected = new Map(digests.map(d => [d.index, d]));
  const original = transaction(txJsonString);
  const verify = signatures => {
    const seen = new Set();
    const missing = () => digests.find(d => !seen.has(d.index))?.index;
    for (const s of signatures) {
      const index = typeof s?.index === 'string' && /^(?:0|[1-9]\d*)$/.test(s.index) ? Number(s.index) : s?.index;
      const d = expected.get(index);
      if (!d) {
        // Only name a position from the original transaction. Never display
        // a wallet-supplied label, key or signature as part of the error.
        if (Number.isSafeInteger(index) && index >= 0 && index < original?.inputs?.length) {
          throw new Error(`Unexpected signature for input ${index + 1}. Review the requested inputs again.`);
        }
        const needed = missing();
        throw new Error('Unexpected signature position. ' + (needed === undefined
          ? 'Review the requested inputs again.' : `Input ${needed + 1} still needs a signature.`));
      }
      if (seen.has(index)) throw new Error(`Input ${index + 1} has a duplicate signature. Review the input again.`);
      if ((s.sighashType !== undefined && s.sighashType !== d.sighashType) ||
          (s.scheme !== undefined && s.scheme !== d.scheme)) {
        throw new Error(`Input ${index + 1} has a different signature type. Review its signing conditions again.`);
      }
      const sig = String(s.signatureHex ?? s.signature_hex ?? s.signature ?? '').toLowerCase();
      const pub = String(s.pubkeyHex || expectedKey).toLowerCase();
      let valid = false;
      if (/^[0-9a-f]{128}$/.test(sig)) {
        try {
          valid = d.scheme === 'ecdsa'
            ? /^(02|03)[0-9a-f]{64}$/.test(pub) && pub.slice(2) === expectedKey &&
              secp256k1.verify(sig, d.sighashHex, pub, { lowS: true, prehash: false })
            : pub === expectedKey && schnorr.verify(sig, d.sighashHex, pub);
        } catch { /* malformed key or signature */ }
      }
      if (!valid) throw new Error(`Input ${index + 1} has an invalid signature for this transaction or account. Reconnect and review it again.`);
      seen.add(index);
    }
    const needed = missing();
    if (needed !== undefined) throw new Error(`Wallet returned an incomplete signature set. Input ${needed + 1} still needs a signature.`);
  };
  if (Array.isArray(answer?.signatures)) {
    verify(answer.signatures);
    if (!answer.signedJson && !answer.inputs && !answer.transaction && !answer.tx) return;
  }
  const signed = transaction(answer?.signedJson ?? answer);
  if (!Array.isArray(signed?.inputs)) throw new Error('Wallet did not return a readable signed transaction.');
  const unsigned = tx => ({ ...tx, inputs: tx.inputs.map(input => {
    const originalInput = { ...input };
    delete originalInput.partialSigs;
    return originalInput;
  }) });
  if (comparable(unsigned(signed)) !== comparable(unsigned(original))) {
    throw new Error('Wallet returned a different transaction. Nothing was submitted.');
  }
  const signatures = signed.inputs.flatMap((inp, index) =>
    Object.entries(inp.partialSigs || {}).map(([pubkeyHex, signatureHex]) => ({ index, pubkeyHex, signatureHex })));
  verify(signatures);
}
