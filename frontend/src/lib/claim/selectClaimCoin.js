import { uint64 } from '../exactUint.js';
import { claimPoint } from './claimOutput.js';
import { p2shAddressOf, scriptHashOf } from './claimModel.js';

const hexId = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
export const sameClaimPoint = (a, b) => !!a && !!b && a.tx_id === b.tx_id && a.index === b.index;
const mismatch = 'The selected output changed or is no longer available. Find the covenant again.';

export function checkClaimLookup(data, target) {
  const hash = data?.script_hash;
  if (!hexId(hash) || data.address !== p2shAddressOf(hash) ||
      (target !== data.address && target !== hash) || (data.redeem_hex && scriptHashOf(data.redeem_hex) !== hash)) {
    throw new Error('The returned script or address does not match your lookup.');
  }
  if (!Array.isArray(data.coins) || data.on_chain !== (data.coins.length > 0) || data.node_error != null || data.ok !== true) {
    throw new Error('The node did not confirm the unspent outputs. Try again.');
  }
  let sum = 0n;
  const seen = new Set();
  for (const coin of data.coins) {
    const point = claimPoint(coin);
    const value = uint64(coin?.value_sompi);
    if (!sameClaimPoint(point, coin) || !value || (coin.covenant_id != null && !hexId(coin.covenant_id))) {
      throw new Error('The node returned an invalid output or amount.');
    }
    const key = point.tx_id + ':' + point.index;
    if (seen.has(key)) throw new Error('The node repeated an output. Read the address again.');
    seen.add(key);
    sum += value;
  }
  if (uint64(data.balance_sompi) !== sum) throw new Error('The total does not match the unspent outputs.');
  return data;
}

export function claimChoices(lookup, match, explicit) {
  const choices = lookup.coins.filter(coin => (!match.outpoint || sameClaimPoint(match.outpoint, coin)) &&
    (!match.expectedTx || match.expectedTx === coin.tx_id) &&
    (!match.expectedId || match.expectedId === coin.covenant_id));
  if (!choices.length && (lookup.on_chain || match.outpoint || match.expectedTx || match.expectedId)) {
    throw new Error('The requested output is not available at this address. Check the transaction and index.');
  }
  // An index read can return one matching row while the address holds several
  // outputs. Only a typed outpoint or a deliberate output click settles that choice.
  const selected = choices.length === 1 && (lookup.coins.length === 1 || (explicit && match.outpoint));
  return { choices, initial: selected ? choices[0] : null };
}

/** Never treat an address, its balance, or the largest output as the selected coin. */
export function selectClaimCoin(data, outpoint) {
  checkClaimLookup(data, data?.address);
  const single = data.coins.length === 1;
  if (!outpoint && !single) throw new Error('Choose an output before continuing.');
  const point = claimPoint(outpoint ?? data.coins[0]);
  const coin = data.coins.find(c => sameClaimPoint(c, point));
  if (!coin) throw new Error(mismatch);
  const id = coin.covenant_id ?? (single ? data.covenant_id : null) ?? null;
  if ((id !== null && !hexId(id)) || (single && data.covenant_id != null && id !== data.covenant_id)) {
    throw new Error('The node reported conflicting covenant identities.');
  }
  const record = data.covex_record;
  const located = record && (record.tx_id != null || record.index != null || record.txid != null || record.outpoint_index != null);
  const matches = (located ? sameClaimPoint(claimPoint(record), point) : single) &&
    (!record?.covenant_id || record.covenant_id === id);
  return { ...data, selected_coin: coin, outpoint: point, covenant_id: id, covex_record: matches ? record : null };
}

export function sameClaimTarget(previous, updated) {
  return previous.address === updated.address && previous.script_hash === updated.script_hash &&
    previous.covenant_id === updated.covenant_id && sameClaimPoint(previous.outpoint, updated.outpoint) &&
    uint64(previous.selected_coin.value_sompi) === uint64(updated.selected_coin.value_sompi) &&
    previous.claim?.claimer_address === updated.claim?.claimer_address &&
    previous.claim?.source_sha256 === updated.claim?.source_sha256 && previous.claim?.proof === updated.claim?.proof &&
    previous.claim?.provisional === updated.claim?.provisional;
}

export function handoffMatches(handoff, selected, signer) {
  if (!handoff || !selected || (handoff.claimer_address && handoff.claimer_address !== signer) ||
      handoff.address !== selected.address || handoff.script_hash !== selected.script_hash ||
      (handoff.covenant_id && handoff.covenant_id !== selected.covenant_id)) return false;
  if (handoff.coin) return sameClaimPoint(claimPoint(handoff.coin), selected.outpoint);
  if (handoff.genesis_tx_id) return handoff.genesis_tx_id === selected.outpoint.tx_id;
  return !!handoff.covenant_id || selected.coins.length === 1;
}

export function checkOutputChallenge(ch, hash, point) {
  const valid = claimPoint(point);
  if (ch?.ok !== true || !hexId(hash) || !sameClaimPoint(valid, point) ||
      typeof ch?.nonce !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(ch.nonce) ||
      ch.message !== ['covex-claim-output', hash, point.tx_id, point.index, ch.nonce].join(':')) {
    throw new Error('The challenge does not match the selected output. Reload the page and check the output again.');
  }
  return ch;
}

export function checkClaimReceipt(claim, selected, signer, existing = false) {
  const receipt = existing ? claim?.latest_coin || claim?.coin_at_claim : claim?.coin_at_claim;
  if (!claim || claim.claimer_address !== signer || claim.script_hash !== selected.script_hash ||
      (claim.address && claim.address !== selected.address) ||
      (claim.covenant_id ?? null) !== selected.covenant_id ||
      !sameClaimPoint(claimPoint(receipt), selected.outpoint) ||
      (!existing && uint64(receipt.value_sompi) !== uint64(selected.selected_coin.value_sompi))) {
    throw new Error('The claim receipt could not be matched to this wallet and output. Check your claims before trying again.');
  }
}
