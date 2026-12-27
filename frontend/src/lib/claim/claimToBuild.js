// claimToBuild.js. A covenant made elsewhere and claimed in
// Build leaves Build in the same state as one compiled and funded there: its source and
// constructor values in the editor, the same publish handoff in this tab (source, values,
// script, address, covenant id, genesis), and the same Continue to deploy path. Pure, so the
// equivalence is tested without a wallet or a node. Never a key, never a signature.
import { extractSpec } from '../covenantSpec/extract.js';
import { ctorValuesFromRecord, p2shAddressOf, scriptHashOf } from './claimModel.js';
import { claimOutput } from './claimOutput.js';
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
  let spec;
  try { spec = extractSpec(source); } catch { spec = null; }
  const params = spec?.params || [];
  const args = Array.isArray(c.constructor_args) ? c.constructor_args : [];
  const values = ctorValuesFromRecord(params, args);
  const contract = String(c.source_compile?.contract || spec?.contract || '');
  const covenantId = HEX64.test(low(body?.covenant_id)) ? low(body.covenant_id) : HEX64.test(low(c.covenant_id)) ? low(c.covenant_id) : '';
  const output = claimOutput(body, c);
  if (!output) return {
    ok: false, needSource: false,
    error: 'The current claim output could not be verified. Reload the claim before opening it in Build.',
  };
  const currentHash = low(body?.latest_script_hash || c.latest_script_hash || c.script_hash);
  const currentAddress = body?.latest_address || c.latest_address;
  const redeem = low(body?.latest_script_hex || c.redeem_hex);
  if (!HEX64.test(currentHash) || scriptHashOf(redeem) !== currentHash ||
      (currentAddress && p2shAddressOf(currentHash) !== currentAddress) ||
      (c.latest_script_hash && low(c.latest_script_hash) !== currentHash) ||
      (c.latest_address && c.latest_address !== currentAddress) ||
      (proved?.script_hash && low(proved.script_hash) !== low(c.script_hash)) ||
      (proved?.claimer_address && proved.claimer_address !== c.claimer_address) ||
      (proved?.covenant_id && low(proved.covenant_id) !== covenantId)) {
    return { ok: false, needSource: false, error: 'The current lock does not match the claim. Refresh its details.' };
  }
  const coin = { ...output, redeem_hex: redeem };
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
  return { ok: true, source, values, contract, handoff, output };
}

/** The fields Build and Deploy read from a handoff, without the time it was saved. */
export function handoffCore(h) {
  if (!h) return null;
  const rest = { ...h };
  delete rest.saved_at;
  delete rest.coin;
  delete rest.claimed;
  return rest;
}
