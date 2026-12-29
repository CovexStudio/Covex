import { sha256Hex } from './platform/codec.js';
import { savedEvents } from './eventDiscovery.js';

const id64 = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);

// A display partition for receipts saved by this browser. Never proof of ownership or spendability.
export const participantTag = signer => id64(signer)
  ? sha256Hex(new TextEncoder().encode('covex.event.mainnet/' + signer)) : null;

export function participation(signer, host = globalThis) {
  const tag = participantTag(signer);
  if (!tag) return [];
  try {
    const raw = host.localStorage.getItem('covex.event.receipts.v1');
    if (raw === null) return [];
    if (raw.length > 5 * 1024 * 1024) return null;
    const records = JSON.parse(raw);
    if (!Array.isArray(records)) return null;
    const result = new Map();
    for (const row of records) {
      if (row?.participant !== tag || row.network !== 'mainnet') continue;
      const { covenant_id:contract, tx_id:tx, index } = row;
      if (!id64(contract) || !id64(tx) || !Number.isInteger(index) || index < 0 || index > 0xffffffff) return null;
      const outpoint = tx + ':' + index;
      if (result.has(outpoint) && result.get(outpoint).contract !== contract) return null;
      result.set(outpoint, {contract, outpoint});
    }
    return [...result.values()].reverse();
  } catch { return null; }
}

export function deviceEvents(host = globalThis) {
  const ids = savedEvents(host);
  return ids ? [...ids].reverse() : null;
}
