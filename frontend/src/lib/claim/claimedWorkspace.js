// claimedWorkspace.js. A covenant claimed in Build (Build, Claim it) becomes a Studio
// workspace for the wallet that claimed it. Build saves it on this device when the claim lands, and
// Studio opens /studio/w/<id> from this tab's claimed handoff or from the claim Covex recorded, also
// in a fresh browser or on a direct visit. Only the recorded claimer may open it for editing: a
// claim with no claimer, no connected wallet, or another wallet connected never becomes a workspace.
// Public data only: never a key, never a signature.
import { buildStateFromClaim } from './claimToBuild.js';
import { readHandoff } from './publishHandoff.js';
import { readMine, saveMine, artifactFrom } from '../platform/myCovenants.js';

const HEX64 = /^[0-9a-f]{64}$/;
const low = (x) => String(x || '').trim().toLowerCase();
const addr = (x) => String(x || '').trim();

/** Every id /studio/w/<id> may use for this claimed covenant: covenant id, script hash, coin tx ids. */
function idsOf(body, c, h) {
  return [body?.covenant_id, c?.covenant_id, c?.script_hash, c?.latest_script_hash, body?.latest_script_hash,
    h?.covenant_id, h?.script_hash, h?.coin?.tx_id, h?.genesis_tx_id,
    c?.latest_coin?.tx_id, c?.latest_coin?.txid, c?.coin_at_claim?.tx_id, c?.coin_at_claim?.txid,
    ...(Array.isArray(body?.coins) ? body.coins.map((x) => x?.tx_id || x?.txid) : [])]
    .map(low).filter((x) => HEX64.test(x));
}

/** True when the connected wallet is the wallet Covex recorded as the claimer. */
export function isClaimer(claimer, me) {
  return !!addr(me) && !!addr(claimer) && addr(claimer) === addr(me);
}

function entryFrom({ body, c, got, claimer }) {
  const h = got.handoff;
  const coinTx = low(h.coin?.tx_id);
  if (!HEX64.test(coinTx)) return null;
  const rec = [c?.latest_coin, c?.coin_at_claim, ...(Array.isArray(body?.coins) ? body.coins : [])]
    .find((x) => x && low(x.tx_id || x.txid) === coinTx && x.value_sompi != null);
  const index = Number(h.coin?.index ?? 0);
  if (!Number.isSafeInteger(index) || index < 0) return null;
  const redeem = low(h.coin?.redeem_hex || h.redeem_hex);
  return {
    covenant_id: HEX64.test(low(h.covenant_id)) ? low(h.covenant_id) : '',
    txid: coinTx,
    index,
    address: String(c?.latest_address || body?.latest_address || h.address || ''),
    contract: got.contract || h.contract || '',
    source: got.source,
    constructor_args: Array.isArray(h.constructor_args) ? h.constructor_args : [],
    artifact: artifactFrom({ script_hex: redeem, contract_name: got.contract || h.contract }, got.contract || ''),
    sompi: rec ? String(rec.value_sompi) : '',
    owner: addr(claimer),
    claimed: true,
  };
}

/**
 * The Studio workspace entry for a claim Covex returned (GET /claims/:key), or null.
 * Requires a funded coin, its source, and the connected wallet to be the recorded claimer.
 */
export function mineFromClaim(body, { me = '', cid = '', proved = null } = {}) {
  if (!body || body.ok === false) return null;
  const c = body.claim || proved;
  if (!c || typeof c !== 'object') return null;
  if (!isClaimer(c.claimer_address, me)) return null;
  if (!(c.latest_coin || c.coin_at_claim || (Array.isArray(body.coins) && body.coins.length))) return null;
  const got = buildStateFromClaim(body, proved);
  if (!got.ok) return null;
  if (cid && !idsOf(body, c, got.handoff).includes(low(cid))) return null;
  return entryFrom({ body, c, got, claimer: c.claimer_address });
}

/**
 * The Studio workspace entry from this tab's claimed handoff, or null. The handoff names its
 * claimer (saved by Build when the claim lands); without it, or for another wallet, nothing opens.
 */
export function mineFromClaimedHandoff(h, { me = '', cid = '' } = {}) {
  if (!h || h.claimed !== true || !isClaimer(h.claimer_address, me)) return null;
  if (cid && !idsOf(null, null, h).includes(low(cid))) return null;
  const source = typeof h.source === 'string' ? h.source : '';
  const coinTx = low(h.coin?.tx_id);
  if (!source.trim() || !HEX64.test(coinTx)) return null;
  const index = Number(h.coin?.index ?? 0);
  if (!Number.isSafeInteger(index) || index < 0) return null;
  return {
    covenant_id: HEX64.test(low(h.covenant_id)) ? low(h.covenant_id) : '',
    txid: coinTx,
    index,
    address: String(h.address || ''),
    contract: String(h.contract || ''),
    source,
    constructor_args: Array.isArray(h.constructor_args) ? h.constructor_args : [],
    artifact: artifactFrom({ script_hex: low(h.coin?.redeem_hex || h.redeem_hex), contract_name: h.contract }, h.contract || ''),
    sompi: '',
    owner: addr(h.claimer_address),
    claimed: true,
  };
}

/** Build, after a claim lands: keep the claimed covenant on this device for its claimer. */
export function rememberClaimedInBuild(body, proved = null, storage = undefined) {
  const c = body?.claim || proved;
  const entry = mineFromClaim(body, { me: c?.claimer_address || '', proved });
  if (!entry) return null;
  const ok = storage === undefined ? saveMine(entry) : saveMine(entry, storage);
  return ok ? entry : null;
}

/**
 * Studio, when this browser has no saved copy of /studio/w/<cid>: first this tab's claimed handoff,
 * then the claim Covex recorded. Saves and returns the entry only for the recorded claimer.
 * `fetchClaim(cid)` is the claim lookup; a missing claim (404) simply returns null.
 */
export async function hydrateClaimedWorkspace(cid, me, { fetchClaim, mine = undefined, handoff = undefined } = {}) {
  const k = low(cid);
  if (!HEX64.test(k) || !addr(me)) return null;
  const read = () => (mine === undefined ? readMine(k) : readMine(k, mine));
  const save = (e) => (mine === undefined ? saveMine(e) : saveMine(e, mine));
  const already = read();
  if (already) return null;

  const h = handoff === undefined ? readHandoff() : readHandoff(handoff);
  const fromHandoff = mineFromClaimedHandoff(h, { me, cid: k });
  const handoffHere = !!(h?.claimed === true && idsOf(null, null, h).includes(k));
  // When Covex answers about this covenant, its recorded claim decides, even over this tab's handoff.
  if (typeof fetchClaim === 'function') {
    let body;
    try { body = await fetchClaim(k); } catch { body = undefined; }
    if (body !== undefined) {
      const entry = mineFromClaim(body, { me, cid: k });
      if (entry) return save(entry) ? entry : null;
      if (body && body.ok !== false && body.claim) return null;
      // body.ok === false: Covex has no claim for this id.
    }
  }
  // Covex could not answer (or has no claim): this tab's claimed handoff may open it for its claimer.
  if (fromHandoff && handoffHere) return save(fromHandoff) ? fromHandoff : null;
  return null;
}
