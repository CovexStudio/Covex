import { uint64 } from './exactUint.js';
import { explorePageKey } from './explorePageKey.js';
import { boundedPageRead, p2shScript, verifiedPageCoins } from './pageOutpoint.js';
import { expectedP2shScriptHex, hexToBytes } from './redeemer/covenantRedeemer.js';

export function recoveryKitIdentityValid(kit) {
  if (kit.address && kit.p2sh_address && kit.address !== kit.p2sh_address) return false;
  if (!kit.tx_id || !kit.txid) return true;
  const primary = explorePageKey(kit.tx_id, kit.outpoint_index);
  const alias = explorePageKey(kit.txid, kit.outpoint_index);
  return !!primary && !!alias && primary.hash === alias.hash && (!alias.explicit || primary.key === alias.key);
}

export function recoveryReference(kit) {
  if (kit?.tx_id == null && kit?.outpoint_index === undefined) return null;
  const point = explorePageKey(kit?.tx_id, kit?.outpoint_index);
  if (!point) throw new Error('The saved transaction and output number disagree. Verify the original recovery data.');
  return point.key === point.hash ? point.hash + ':0' : point.key;
}

export function recoveryHoldings(kit, rows, reported) {
  const total = verifiedPageCoins(rows, kit.address).reduce((sum,coin) => sum + coin.amountSompi, 0n);
  if (uint64(total) === null || (reported !== null && uint64(reported) !== total)) {
    throw new Error('The address total and available payments disagree. Refresh the outputs before continuing.');
  }
  return total;
}

// The address total is never a spend input. Validate the entire answer
// before offering an output, including when a single coin remains.
export function recoveryCoins(kit, rows, choice) {
  let origin = recoveryReference(kit);
  if (!rows?.length && (rows == null || Array.isArray(rows))) return { origin, coins:[], selected:null };
  if (!Array.isArray(rows) || !['mainnet','mainnet-1'].includes(kit?.network)) {
    throw new Error('Choose a verified Kaspa mainnet payment.');
  }
  const redeem = String(kit?.redeem_script_hex || '').trim().replace(/^0x/i, '');
  if (!/^(?:[a-f0-9]{2}){1,10000}$/i.test(redeem) ||
      expectedP2shScriptHex(hexToBytes(redeem)) !== p2shScript(kit.address)) {
    throw new Error('The redeem script does not match the mainnet lock address. Verify your recovery kit.');
  }
  if (rows.some(row => !uint64(row?.amountSompi))) {
    throw new Error('The public node returned an amount for this coin that this page cannot use as an exact positive sompi value.');
  }
  const verified = verifiedPageCoins(rows, kit.address);
  const oldKey = explorePageKey(kit.tx_id);
  const ambiguous = oldKey && !oldKey.explicit && kit.outpoint_index === undefined &&
    verified.filter(coin => coin.txid === oldKey.hash).length > 1;
  if (ambiguous) origin = null;
  const coins = verified.map(coin => {
    const id = coin.txid + ':' + coin.index;
    const original = id === origin;
    if (original && [kit.amount_sompi,kit.locked_sompi].some(n => n !== undefined && uint64(n) !== coin.amountSompi)) {
      throw new Error('The recorded amount differs from this Kaspa output. Verify the original payment.');
    }
    const binding = [kit.network, origin, id, coin.amountSompi, coin.scriptHex].join('|');
    return { ...coin, id, original, binding };
  });
  const selected = coins.find(coin => choice === undefined ? coin.original : coin.binding === choice);
  return { origin, ambiguous, coins, selected:selected ?? null };
}

export async function recheckRecoveryCoin(kit, selected, read, signal) {
  if (!selected?.binding) throw new Error('Choose a payment before continuing.');
  const rows = await boundedPageRead(read, signal);
  const current = recoveryCoins(kit, rows, selected.binding).selected;
  if (!current || signal?.aborted) throw new Error('This payment changed or is no longer available. Review its output and amount again.');
  return current;
}
