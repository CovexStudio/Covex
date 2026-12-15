import { useState } from 'react';
import { useWallet } from './WalletContext';
import { apiUrl } from '../lib/apiBase';
import { fundingKeyXonly, intendedDeployRedeemHex } from '../lib/redeemer/intendedDeployRedeem';
import { liveLockRecord, publishLiveLock } from '../lib/covenantReuse.js';
import { payerFromClick } from '../lib/walletClick.js';

export default function ReuseLock({ covenant, pageId }) {
  const {
    address, canSignCovenant, covenantSignReason, prepareWalletWindow,
    signCovenantDeploy, connect, signMessage,
  } = useWallet();
  const [stake, setStake] = useState('1');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [txid, setTxid] = useState('');
  const redeemHex = String(covenant?.redeem_script_hex || '').toLowerCase().replace(/^0x/, '');
  const redeemKind = String(covenant?.redeem_kind || 'silverscript');

  async function lockAgain() {
    if (busy) return;
    if (!redeemHex) {
      setStatus('This page has no redeem script to lock again.');
      return;
    }
    let payer = address;
    try {
      payer = await payerFromClick({
        address,
        canSignCovenant,
        covenantSignReason,
        prepareWalletWindow,
        connect,
        action: 'lock again',
      });
    } catch (error) {
      setStatus(error?.message || 'The wallet did not open.');
      return;
    }
    const n = Number(stake);
    if (!Number.isFinite(n) || n < 1) {
      setStatus('Send at least 1 KAS.');
      return;
    }
    setBusy(true);
    setStatus('Preparing the same script on a new coin.');
    setTxid('');
    try {
      const owner = fundingKeyXonly(payer);
      const redeem = { kind: 'silverscript', redeem_script_hex: redeemHex };
      const intended = intendedDeployRedeemHex(redeem, owner);
      const prep = await fetch(apiUrl('/covenant/p2sh/prepare-deploy'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          network: 'mainnet',
          deployer_addr: payer,
          stake_kas: n,
          redeem,
        }),
      }).then((row) => row.json());
      if (!prep.success) throw new Error(prep.error || 'The lock could not be prepared.');
      const signed = await signCovenantDeploy(prep, {
        signerXonly: prep.signer_xonly || owner,
        intendedRedeemHex: intended,
        deployerAddress: payer,
        stakeSompi: Math.round(n * 1e8),
      });
      const submitted = await fetch(apiUrl('/covenant/p2sh/submit-deploy'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session_id: prep.session_id, signatures: signed.signatures }),
      }).then((row) => row.json());
      if (!submitted.success) throw new Error(submitted.error || 'The lock was not broadcast.');
      const id = String(submitted.deploy_tx_id || '').split(':')[0];
      setTxid(id);
      setStatus('Locked. Approve the page update so this page follows the new coin.');
      if (pageId && typeof signMessage === 'function') {
        await publishLiveLock({
          covenantId: pageId,
          address: payer,
          signMessage,
          prepareWalletWindow,
          liveLock: liveLockRecord({
            txId: id,
            address: submitted.p2sh_address || covenant?.address || '',
            redeemHex,
            redeemKind,
          }),
        });
        setStatus('Next lock is live on this page. The same buttons spend the new coin.');
      }
    } catch (error) {
      setStatus(error?.message || 'The next lock was not funded.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-2xl border border-white/[0.08] bg-[#0c0e14] p-5" data-testid="reuse-lock">
      <p className="text-[11px] uppercase tracking-[0.14em] font-semibold text-[#86868b]">Reusable lock</p>
      <h2 className="mt-1 text-[17px] font-semibold tracking-tight text-[#f7f8fa]">Send again on this page</h2>
      <p className="mt-2 text-[13px] leading-relaxed text-[#c8c8cc]">
        This coin paid out. The script is the same. Send a new amount here and the same buttons keep working.
      </p>
      <label className="mt-4 block text-[12px] font-semibold text-[#86868b]">
        Amount (KAS)
        <input
          value={stake}
          onChange={(event) => setStake(event.target.value)}
          type="number"
          min="1"
          step="0.01"
          inputMode="decimal"
          className="mt-2 w-full min-h-11 rounded-xl border border-white/10 bg-[#10131a] px-4 py-3 text-[16px] text-[#f7f8fa] outline-none"
        />
      </label>
      <button
        type="button"
        disabled={busy}
        onClick={lockAgain}
        className="mt-4 min-h-11 rounded-xl bg-[#49eacb] px-4 text-[14px] font-semibold text-[#07080c]"
      >
        {busy ? 'Waiting for the wallet' : 'Send this amount again'}
      </button>
      {status ? <p className="mt-3 text-[13px] leading-relaxed text-[#c8c8cc]" role="status">{status}</p> : null}
      {txid ? <p className="mt-2 break-all font-mono text-[11px] text-[#63636a]">{txid}</p> : null}
    </div>
  );
}
