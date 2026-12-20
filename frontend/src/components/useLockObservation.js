import { useCallback } from 'react';
import { useObservedRead } from './useObservedRead.js';
import { fetchAddressUtxos, hasPublicApi } from '../lib/kaspaPublicApi.js';
import { outpointDaa } from '../lib/lockObservation.js';

export function useOutpointDaa(address, network, reference, index, enabled = true) {
  const read = useCallback(async signal => {
    const rows = await fetchAddressUtxos(address, network, signal, { fallback: false });
    return outpointDaa(rows, reference, index);
  }, [address, network, reference, index]);
  const observed = useObservedRead(read, !!(enabled && address && reference && hasPublicApi(network)), 8000);
  return observed?.value ?? null;
}
