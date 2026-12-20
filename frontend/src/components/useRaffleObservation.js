import { useCallback, useMemo } from 'react';
import { publishedRaffleKit, raffleViewFromPublished, walkRaffleLive } from '../lib/rafflePageBuy.js';
import { fetchAddressTransactions, fetchAddressUtxos, fetchTransaction } from '../lib/kaspaPublicApi.js';
import { useObservedRead } from './useObservedRead.js';

/** The authoring desk and public event see the same view. An unloaded preview has no coin proof. */
export function useRaffleObservation(covenant, kind, id, viewerAddress) {
  const network = covenant?.network || 'mainnet';
  const originAddress = covenant?.address;
  const originRedeemHex = covenant?.redeem_script_hex;
  const config = covenant?.custom_ui_config;
  const isRaffle = kind === 'raffle_lucky' || kind === 'raffle_ten';
  const read = useCallback(signal => walkRaffleLive({
    kind, originTxId: String(id || '').split(':')[0].toLowerCase(), originAddress, originRedeemHex,
    publishedKit: publishedRaffleKit(config), viewerAddress,
    fetchUtxos: addr => fetchAddressUtxos(addr, network, signal),
    fetchTxs: addr => fetchAddressTransactions(addr, network, signal),
    fetchTx: txId => fetchTransaction(txId, network, signal),
  }), [kind, id, originAddress, originRedeemHex, config, network, viewerAddress]);
  const result = useObservedRead(read, !!(isRaffle && originAddress && originRedeemHex), 8000, 30000);
  const raffleLive = useMemo(() => {
    if (!isRaffle || result) return result?.value?.view ?? null;
    const seed = raffleViewFromPublished({ kind, config, viewerAddress });
    return seed ? { ...seed, preview: true } : null;
  }, [isRaffle, kind, config, viewerAddress, result]);
  return { isRaffle, raffleLive, walked: result?.value };
}
