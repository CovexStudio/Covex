// claimToBuild.js (grokbot2 CC-CLAIM, owner t238u). A covenant made elsewhere and claimed in
// Build leaves Build in the same state as one compiled and funded there: its source and
// constructor values in the editor, the same publish handoff in this tab (source, values,
// script, address, covenant id, genesis), and the same Continue to deploy path. Pure, so the
// equivalence is tested without a wallet or a node. Never a key, never a signature.
import { extractSpec } from '../covenantSpec/extract.js';
import { ctorValuesFromRecord } from './claimModel.js';
import { handoffFrom } from './publishHandoff.js';

const HEX64 = /^[0-9a-f]{64}$/;
const low = (x) => String(x || '').toLowerCase();

/**
 * From GET /claims/:key (body) and the claim the proof returned, what Build loads.
 * Returns { ok: true, source, values, contract, handoff } or { ok: false, needSource, error }.
 */
export function buildStateFromClaim(body, proved = null) {
  const c = body?.claim || proved;
  if (!c || !HEX64.test(low(c.script_hash))) return { ok: false, needSource: false, error: 'Covex did not return the claim.' };
  const source = typeof c.source === 'string' ? c.source : '';
  if (!source.trim()) return { ok: false, needSource: true, claim: c, error: '' };
  let spec = null;
  try { spec = extractSpec(source); } catch { spec = null; }
  const params = spec?.params || [];
  const args = Array.isArray(c.constructor_args) ? c.constructor_args : [];
  const values = ctorValuesFromRecord(params, args);
  const contract = String(c.source_compile?.contract || spec?.contract || '');
  const covenantId = HEX64.test(low(body?.covenant_id)) ? low(body.covenant_id) : HEX64.test(low(c.covenant_id)) ? low(c.covenant_id) : '';
  // The open coin now: the node's first coin at the newest address, else the one Covex recorded.
  const nodeCoin = Array.isArray(body?.coins) && body.coins.length ? body.coins[0] : null;
  const rec = c.latest_coin || c.coin_at_claim || null;
  const coinSrc = nodeCoin || rec;
  const coin = coinSrc ? { tx_id: coinSrc.tx_id || coinSrc.txid, index: coinSrc.index ?? coinSrc.outpoint_index ?? 0, redeem_hex: body?.latest_script_hex || c.redeem_hex } : null;
  const handoff = handoffFrom({
    source,
    constructorArgs: args,
    redeemHex: c.redeem_hex,
    scriptHash: c.script_hash,
    address: c.address,
    covenantId,
    genesisTxId: c.genesis_tx_id || '',
    contract,
    coin,
    claimed: true,
  });
  return { ok: true, source, values, contract, handoff };
}

/** The fields Build and Deploy read from a handoff, without the time it was saved. */
export function handoffCore(h) {
  if (!h) return null;
  const { saved_at: _t, coin: _c, claimed: _k, ...rest } = h;
  return rest;
}
