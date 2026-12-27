import { useContext, useState } from 'react';
import { WalletContext } from './WalletContext.jsx';
import { fetchAddressUtxos } from '../lib/kaspaPublicApi.js';
import { broadcastTransaction } from '../wallet/core/broadcast.js';
import { schnorrXonlyHexFromAddress } from '../lib/multiparty/kaspaAddress.js';
import {
  assertSiteFee,
  assertSiteSignature,
  pickLockCoin,
  signatureFromWallet,
  signingPlan,
  siteRestTransaction,
  siteWalletTxJson,
} from '../lib/covenantRail.js';

/**
 * Send KAS to the real P2SH of this redeem, or submit the named witness.
 * A signature slot is filled by the key in your wallet. This component does
 * not invent a signature, a preimage, or a proof.
 */
export default function SiteSpendSubmit({ address, lockScriptHex, plan }) {
  const wallet = useContext(WalletContext);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = String(address || '');
  const needsSignature = (plan?.signatureSlots?.length || 0) > 0;

  async function connectIfNeeded() {
    if (wallet?.address) return wallet.address;
    if (typeof wallet?.connect !== 'function') {
      throw new Error('Connect Covex Wallet, then press the same button.');
    }
    const result = await wallet.connect('CovexWeb');
    if (result && result.success === false) throw new Error(result.error || 'The wallet did not open.');
    const next = String(result?.address || wallet.address || '').trim();
    if (!next) throw new Error('Connect Covex Wallet, then press the same button.');
    return next;
  }

  function onSubmit() {
    if (busy || !plan) return;
    if (needsSignature && typeof wallet?.prepareWalletWindow === 'function' && !wallet.prepareWalletWindow()) {
      setStatus('Allow pop-ups for covex.studio, then press the button again.');
      return;
    }
    setBusy(true);
    setStatus('Looking up the coin on Kaspa.');
    if (needsSignature && typeof wallet?.signalWalletBusy === 'function') wallet.signalWalletBusy();
    void (async () => {
      try {
        const utxos = await fetchAddressUtxos(lock, 'mainnet');
        const coin = pickLockCoin(utxos, lockScriptHex);
        if (!coin) {
          throw new Error('Kaspa does not list a coin at this lock. Send KAS to the address above, wait for it to land, then press the button again.');
        }
        if (coin.amountSompi !== plan.inputs[0].amountSompi) {
          throw new Error(`This lock holds ${coin.amountSompi} sompi. The outputs plus the fee must equal that amount.`);
        }
        const signedPlan = signingPlan({ spend: plan, outpoint: coin });
        assertSiteFee(signedPlan);
        let signature = '';
        let accountAddress;
        if (needsSignature) {
          setStatus('Approve the signature in your wallet.');
          const payer = await connectIfNeeded();
          const xonly = schnorrXonlyHexFromAddress(payer);
          if (!xonly) throw new Error('Connect the schnorr key in your wallet. This page signs a slot only when that slot is that key.');
          if (typeof wallet?.signTransactionInputs !== 'function') {
            throw new Error('This wallet cannot sign this transaction.');
          }
          const signed = await wallet.signTransactionInputs(siteWalletTxJson(signedPlan), [0]);
          signature = signatureFromWallet(signed, xonly);
          assertSiteSignature(signedPlan, signature, xonly);
          accountAddress = payer;
        }
        setStatus('Submitting the transaction.');
        const txid = await broadcastTransaction(siteRestTransaction(signedPlan, signature), { accountAddress });
        setStatus(`Kaspa accepted the transaction ${txid}. That is not a confirmation.`);
      } catch (error) {
        setStatus(error?.message || 'The transaction was not submitted.');
      } finally {
        if (typeof wallet?.clearWalletBusy === 'function') wallet.clearWalletBusy();
        setBusy(false);
      }
    })();
  }

  if (!lock) return null;

  return (
    <div className="space-y-3" data-testid="site-spend-submit">
      {plan ? null : <p className="text-[15px] leading-relaxed text-[#f7f8fa]">Fund it with Deploy on Kaspa. A funded covenant is spent from its interface.</p>}
      {plan ? (
        <button
          type="button"
          data-testid="site-spend-sign"
          disabled={busy}
          onClick={onSubmit}
          className="inline-flex min-h-11 items-center justify-center rounded-full border border-[#49eacb]/50 bg-[#49eacb]/10 px-4 text-[13px] font-semibold text-[#f7f8fa] disabled:opacity-60"
        >
          {needsSignature ? 'Sign and submit' : 'Submit this witness'}
        </button>
      ) : null}
      <p className="text-[12px] leading-5 text-[#9aa3ad]">
        The key in your wallet signs a signature slot when that slot is that key. A script that requires a different key, a preimage, or a proof does not pass. This page does not invent a preimage or a proof.
      </p>
      {status ? <p className="text-[13px] leading-relaxed text-[#f7f8fa]" data-testid="site-spend-status">{status}</p> : null}
    </div>
  );
}
