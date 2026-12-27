import { MAINNET_TREASURY_ADDRESS } from '../config/treasury.js';
import { apiUrl } from './apiBase.js';
import { uint64 } from './exactUint.js';
import { eligiblePaidStatus } from './paidStatus.js';
import { readSpendJson } from './spendJson.js';
import { apiTierName, checkPlacementAddress, readTierPayment, tierPaymentNote, validTierAmounts } from './tierIntent.js';

const mainnet = network => network === 'mainnet' || network === 'mainnet-1';

// The payer authorizes a note. The beneficiary can intentionally differ.
// Store only the fields needed to correlate the eventual public receipt.
export function reviewedTierNote(payer, scope, plan, intent, note) {
  if (!plan?.price || !apiTierName(plan.id) || !scope ||
      intent?.network !== 'mainnet' || intent.treasury_address !== MAINNET_TREASURY_ADDRESS ||
      scope.activeWalletId !== 'CovexWeb' || scope.address !== payer ||
      !mainnet(scope.appNetwork) || scope.networkMismatch || !checkPlacementAddress(payer).ok ||
      !checkPlacementAddress(intent?.beneficiary).ok || intent.tier !== apiTierName(plan?.id) ||
      intent.status !== 'waiting' || !validTierAmounts(intent,plan?.price) ||
      !Number.isSafeInteger(intent.required_confirmations) || intent.required_confirmations <= 0 ||
      !note || note !== tierPaymentNote(intent.tier,intent.beneficiary)) return null;
  const {tier,beneficiary,price_kas,required_confirmations} = intent;
  return {via:'note',payer,intent:{tier,beneficiary,price_kas,required_confirmations}};
}

export function markerMatchesWallet(marker, address, provider, network) {
  const payer = marker?.reviewed?.payer || marker?.address;
  if (!marker || !address || address !== payer || !mainnet(network) || !mainnet(marker.network)) return false;
  // A legacy hint has no provider. Only a matching note from the original
  // account can corroborate it. Never downgrade a partial modern review.
  if ('reviewed' in marker || 'provider' in marker) {
    return marker.provider === 'CovexWeb' && marker.provider === provider && marker.reviewed?.via === 'note' &&
      marker.reviewed.payer === address && marker.reviewed.intent?.beneficiary === marker.address;
  }
  return !provider || provider === 'CovexWeb';
}

// Account status proves current access. Only the exact transaction receipt
// can show that this payment was credited. Neither read suffices on its own.
export async function confirmedTierMarker(marker, address, fetchImpl = fetch) {
  const tier = apiTierName(marker?.id);
  if (!tier || apiTierName(marker.tier) !== tier || !/^[a-f0-9]{64}$/.test(marker.txid) ||
      !checkPlacementAddress(address).ok || !checkPlacementAddress(marker.address).ok) return null;
  const result = await fetchImpl(apiUrl('/paid-status?address='+encodeURIComponent(address)+'&network=mainnet'),{cache:'no-store'});
  if (!result.ok || address !== marker.address) return null;
  const status = readSpendJson(await result.text());
  if (!eligiblePaidStatus(status,address) || status.status !== 'active' || status.highest_tier !== tier) return null;
  const reviewed = marker.reviewed;
  if (reviewed && (reviewed.via !== 'note' || reviewed.intent?.tier !== tier ||
      reviewed.intent.beneficiary !== address || !checkPlacementAddress(reviewed.payer).ok)) return null;
  const payment = await readTierPayment(marker.txid,fetchImpl,reviewed);
  if (payment.status !== 'confirmed' || !eligiblePaidStatus(status,address)) return null;
  // Older markers lack the original price. Require every available identity
  // and a complete server verdict. They cannot resolve gifts by assumption.
  if (!reviewed && (payment.tx_id !== marker.txid || payment.via !== 'note' ||
      payment.beneficiary !== address || payment.payer !== address || payment.tier !== tier ||
      payment.treasury_address !== MAINNET_TREASURY_ADDRESS || payment.network !== 'mainnet' ||
      !Number.isSafeInteger(payment.required_confirmations) || payment.required_confirmations <= 0 ||
      payment.confirmations !== payment.required_confirmations ||
      typeof payment.amount_sompi_exact !== 'string' || !uint64(payment.amount_sompi_exact))) return null;
  return status;
}
