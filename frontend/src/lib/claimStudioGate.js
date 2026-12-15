import { apiUrl } from './apiBase';

/** Studio opens only for a funded covenant or one the connected wallet created (t29u). */
export async function claimStudioAllowed(txId, walletAddress, fetcher = fetch) {
  if (!/^[0-9a-f]{64}$/.test(String(txId || ''))) return { ok: false, reason: 'Studio opens for a funded covenant. Add the funding transaction id above.' };
  try {
    const r = await fetcher(apiUrl(`/covenants/${encodeURIComponent(txId)}?network=mainnet`));
    const d = r && r.ok ? await r.json() : null;
    const c = d && d.covenant;
    if (!c) return { ok: false, reason: 'No covenant is indexed for this funding transaction. Studio stays closed.' };
    const creator = String(c.creator_address || c.creator_addr || '');
    if (c.funding_state === 'funded' || (walletAddress && creator === walletAddress)) return { ok: true };
    return { ok: false, reason: 'This covenant is not funded and was not created by the connected wallet. Studio stays closed.' };
  } catch {
    return { ok: false, reason: 'The funding could not be read. Studio stays closed.' };
  }
}
