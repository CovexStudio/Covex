// autoClaim.js. Step 05 Publish: once the covenant coin is on chain, claim it
// from Build with the same proof the Claim page uses (the source recompiles to this exact
// script, signed by the creating wallet) and carry the covenant id and the genesis transaction.
import { challenge, lookupTarget, prove } from './claimApi.js';
import { humanize } from './claimModel.js';
import { claimPoint } from './claimOutput.js';
import { checkClaimReceipt, checkOutputChallenge, handoffMatches, selectClaimCoin } from './selectClaimCoin.js';
import { siteKeyOf } from './publishHandoff.js';

const cap = (s) => String(s || '').replace(/^./, (c) => c.toUpperCase());
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
export const WAIT_MS = Object.freeze([1500, 2500, 4000, 6000, 8000, 10000, 12000, 15000]);

/** The body of the proof for a handoff and a signature. Pure. */
export function proveBody({ handoff, address, signature, nonce, outpoint, name, listed = false }) {
  return {
    target: handoff.address,
    signer_address: address,
    ...(outpoint ? { outpoint } : {}),
    signature: typeof signature === 'string' ? signature : signature?.signature || '',
    nonce,
    site: { name: name || cap(humanize(handoff.contract || 'covenant')), description: '', listed: !!listed },
    source: handoff.source,
    constructor_args: handoff.constructor_args || [],
    ...(handoff.covenant_id ? { covenant_id: handoff.covenant_id } : {}),
    ...(handoff.genesis_tx_id ? { genesis_tx_id: handoff.genesis_tx_id } : {}),
  };
}

/**
 * Wait for the coin, ask for a challenge, sign it, prove. Resolves { ok, claim, key, error, code }.
 * api and sleep can be replaced in tests. It never throws.
 */
export async function autoClaim({ handoff, address, signMessage, onStage = () => {}, api = { challenge, lookupTarget, prove }, sleep = wait, backoff = WAIT_MS }) {
  try {
    if (!handoff?.script_hash || !handoff.source) return { ok: false, error: 'There is no covenant from Build to claim.', code: 'no_handoff' };
    if (!address) return { ok: false, error: 'Connect Covex Wallet to claim this covenant.', code: 'no_wallet' };
    if (typeof signMessage !== 'function') return { ok: false, error: 'This wallet cannot sign a message.', code: 'no_sign' };
    onStage('waiting');
    let lookup;
    let unreadable = false;
    for (let i = 0; i <= backoff.length; i += 1) {
      try { lookup = await api.lookupTarget(handoff.address); unreadable = false; } catch { unreadable = true; }
      if (!unreadable && lookup?.on_chain) break;
      if (i < backoff.length) await sleep(backoff[i]);
    }
    if (unreadable) return { ok: false, error: 'The node could not confirm the output. Try saving again.', code: 'unavailable' };
    if (!lookup?.on_chain) return { ok: false, error: 'The node does not show the new coin yet. It can take a minute. Try Publish again.', code: 'not_yet' };
    if (lookup.coins?.length !== 1) return { ok: false, error: 'Open Claim in Build and choose the exact output to save.', code: 'choose_output' };
    const selected = selectClaimCoin(lookup);
    if (!handoffMatches(handoff, selected, address) || (!claimPoint(handoff.coin) && !handoff.genesis_tx_id && !handoff.covenant_id)) {
      return { ok: false, error: 'The live output does not match the funded project. Review it in Build.', code: 'output_changed' };
    }
    const { outpoint } = selected;
    onStage('challenge');
    const ch = checkOutputChallenge(await api.challenge(handoff.script_hash, 'output', outpoint), handoff.script_hash, outpoint);
    onStage('sign');
    const signature = await signMessage(ch.message);
    if (!(typeof signature === 'string' ? signature : signature?.signature)) return { ok: false, error: 'The wallet did not sign.', code: 'no_signature' };
    onStage('prove');
    const r = await api.prove(proveBody({ handoff: { ...handoff, covenant_id: selected.covenant_id },
      address, signature, nonce: ch.nonce, outpoint }));
    const existing = (r?.code === 'already_claimed' || r?.code === 'already_yours') && r.claim?.claimer_address === address;
    if (r?.ok === true || existing) {
      checkClaimReceipt(r.claim, selected, address, existing);
      return { ok: true, claim: r.claim, key: siteKeyOf(r.claim), code: r.code || '' };
    }
    return { ok: false, error: r?.error || 'The proof was refused.', code: r?.code || 'refused' };
  } catch (e) {
    const m = String(e?.message || e);
    return { ok: false, error: /reject|denied|cancel/i.test(m) ? 'You cancelled the signature. Nothing was claimed.' : m, code: 'error' };
  }
}
