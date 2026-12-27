import { safeUint, uint64 } from './exactUint.js';
import { outputScriptForAddress } from './redeemer/spendSighash.js';

// Legacy deploy records without a suffix mean output zero. Network rows
// always need an explicit index, even for zero.
export function pagePoint(reference, index) {
  const match = typeof reference === 'string' && /^([a-f0-9]{64})(?::([0-9]{1,10}))?$/i.exec(reference);
  if (!match) return null;
  const n = safeUint(index === undefined ? match[2] ?? 0 : index);
  if (n === null || n > 0xffffffff || (match[2] !== undefined && n !== safeUint(match[2]))) return null;
  return { txid: match[1].toLowerCase(), index: n };
}

export function samePoint(a, b) {
  return !!a && !!b && a.txid === b.txid && a.index === b.index;
}

export function rowPoint(row) {
  if (row?.index == null || typeof row.txid !== 'string' || row.txid.length !== 64) return null;
  return pagePoint(row.txid, row.index);
}

export function acceptedRow(row) {
  return !!row && !row.pending && !row.reorged &&
    (row.is_accepted === undefined || row.is_accepted === true) &&
    (row.isAccepted === undefined || row.isAccepted === true);
}

export function p2shScript(address) {
  if (!/^kaspa:p[a-z0-9]+$/.test(address)) return '';
  try {
    const script = outputScriptForAddress(address).scriptHex;
    return /^aa20[a-f0-9]{64}87$/.test(script) ? script : '';
  } catch { return ''; }
}

// Neither aggregate balance nor a higher-value payment at the same address
// identifies a coin. Malformed or repeated records cannot authorize a spend.
export function verifiedPageCoins(rows, address) {
  const scriptHex = p2shScript(address);
  if (!scriptHex || !Array.isArray(rows)) throw new Error('The lock address or Kaspa coin list could not be verified.');
  const seen = new Set();
  return rows.map(row => {
    const point = rowPoint(row);
    const amountSompi = uint64(row?.amountSompi);
    if (!point || !amountSompi || !acceptedRow(row) || row.scriptHex !== scriptHex ||
        (row.address != null && row.address !== address) || row.covenantId || row.isCoinbase) {
      throw new Error('Kaspa returned an unavailable or incompatible coin for this lock. Refresh before signing.');
    }
    const key = point.txid + ':' + point.index;
    if (seen.has(key)) throw new Error('Kaspa returned this output more than once. Refresh before signing.');
    seen.add(key);
    return { ...point, amountSompi, scriptHex };
  });
}

// Bound the operation as well as the fetch. Some transports ignore abort,
// especially on a suspended phone. A late completion cannot resume approval.
export function boundedPageRead(read, parent, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    const controller = new AbortController();
    const started = Date.now();
    const timeout = () => done(reject, new Error('The Kaspa check expired. Refresh the coin and review again.'));
    const timer = setTimeout(timeout, timeoutMs);
    function cancel() { done(reject, new Error('Coin review cancelled.')); }
    function done(finish, value) {
      clearTimeout(timer);
      parent?.removeEventListener('abort', cancel);
      controller.abort();
      finish(value);
    }
    if (parent?.aborted) return cancel();
    parent?.addEventListener('abort', cancel, { once: true });
    Promise.resolve().then(() => {
      controller.signal.throwIfAborted();
      return read(controller.signal);
    }).then(
      result => {
        const elapsed = Date.now() - started;
        if (elapsed < 0 || elapsed >= timeoutMs) timeout();
        else done(resolve, result);
      },
      error => done(reject, error),
    );
  });
}
