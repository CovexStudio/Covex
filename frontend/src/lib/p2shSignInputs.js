// Audit W-05 (Studio side): a script hash (covenant) coin is locked by the 35 byte lock
// aa 20 <32 byte hash> 87 at script version 0. Covex Wallet checks that lock before it signs an
// input marked p2sh: true, and refuses when the request names any other script (for example the
// redeem script in place of the lock). Covex marks exactly the inputs whose lock really is that
// script hash lock, and nothing else: a plain key coin (funding, change, split) stays unmarked.

const P2SH_LOCK = /^aa20[0-9a-f]{64}87$/;

/**
 * True when a scriptPublicKey is the version 0 script hash lock. Accepts the packed form the
 * signing JSON uses ("0000" version + script hex) or an object { version, script | scriptPublicKey }.
 */
export function isP2shSpk(spk) {
  if (spk && typeof spk === 'object') {
    const version = Number(spk.version ?? 0);
    const script = String(spk.script ?? spk.scriptPublicKey ?? '').toLowerCase();
    return version === 0 && P2SH_LOCK.test(script);
  }
  const hex = String(spk || '').toLowerCase();
  return hex.length === 74 && hex.startsWith('0000') && P2SH_LOCK.test(hex.slice(4));
}

/**
 * Return a copy of signInputs where every entry whose input in tx is locked to a script hash
 * carries p2sh: true. tx is the signing JSON (object or string). Entries keep their order.
 */
export function markP2shInputs(tx, signInputs) {
  let body = tx;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { body = null; }
  }
  const inputs = Array.isArray(body?.inputs) ? body.inputs : [];
  return (Array.isArray(signInputs) ? signInputs : []).map((entry) => {
    const input = inputs[Number(entry?.index)];
    return input && isP2shSpk(input.utxo?.scriptPublicKey) ? { ...entry, p2sh: true } : { ...entry };
  });
}

/**
 * What a page hands WalletContext.signTransactionInputs: a plain input index as before (signed
 * SIGHASH_ALL), or, for an input marked p2sh, { index, sighashType: 1, p2sh: true } so Covex Wallet
 * checks the lock. WalletContext passes the flag to Covex Wallet only. The signature type stays
 * what the index form always meant, so nothing but the lock check changes.
 */
export function walletSignEntries(signInputs) {
  return (Array.isArray(signInputs) ? signInputs : []).map((entry) => (
    entry && entry.p2sh === true ? { index: Number(entry.index), sighashType: 1, p2sh: true } : entry.index
  ));
}
