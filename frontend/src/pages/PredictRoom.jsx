import { safeUint } from '../lib/exactUint.js';
import { readChainTip } from '../lib/composer/nowDaa.js';
import { prepareFunding, requestDeploySignature, submitPreparedDeploy } from '../lib/deploySubmission.js';
import { localRecordUnsaved, unsavedRecordMessage } from '../lib/ledger/broadcastRecord.js';
import { fundingAmount } from '../lib/deployQuote.js';
import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useWallet } from '../components/WalletContext';
import { apiUrl } from '../lib/apiBase';
import { fundingKeyXonly, intendedDeployRedeemHex } from '../lib/redeemer/intendedDeployRedeem';
import { payerFromClick } from '../lib/walletClick.js';
import { buildMakerRedeem } from '../lib/studio/makers';
import { DAA_PER_DAY } from '../lib/studio/deadmanScript';
import { loadAttestorBooking } from '../lib/attestor.js';
import { AMOUNT_CHIPS, DAY_CHIPS } from '../lib/lockRooms.js';
import EventChrome from '../components/EventChrome.jsx';

const field = 'mt-2 w-full min-h-11 rounded-xl border border-white/10 bg-[#10131a] px-4 py-3 text-[16px] text-[#f7f8fa] outline-none focus:border-[#49eacb]';
const mint = 'min-h-11 rounded-xl bg-[#49eacb] px-4 text-sm font-semibold text-[#07080c] disabled:cursor-not-allowed disabled:opacity-45';
const line = 'min-h-11 rounded-xl border border-white/15 px-4 text-sm font-semibold text-[#f7f8fa] disabled:opacity-45';

export default function PredictRoom() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const {
    address, canSignCovenant, covenantSignReason, prepareWalletWindow,
    signCovenantDeploy, connect,
  } = useWallet();
  const [requestId, setRequestId] = useState(() => String(searchParams.get('request') || '').trim());
  const [booking, setBooking] = useState(null);
  const [stake, setStake] = useState('1');
  const [days, setDays] = useState('7');
  const [yesKey, setYesKey] = useState('');
  const [noKey, setNoKey] = useState('');
  const [busy, setBusy] = useState('');
  const [status, setStatus] = useState('');
  const [created, setCreated] = useState(null);

  async function loadBooking() {
    setBusy('load');
    setStatus('');
    try {
      const next = await loadAttestorBooking(requestId);
      setBooking(next);
      setStatus(next.question
        ? `Loaded. ${next.outcomes[0] || 'Yes'} / ${next.outcomes[1] || 'No'}.`
        : 'Hashes loaded from the attestor booking.');
    } catch (error) {
      setBooking(null);
      setStatus(error?.message || 'The attestor booking could not be loaded.');
    } finally {
      setBusy('');
    }
  }

  async function readyWallet() {
    const payer = await payerFromClick({
      address,
      canSignCovenant,
      covenantSignReason,
      prepareWalletWindow,
      connect,
      action: 'create this lock',
    });
    return { payer, owner: fundingKeyXonly(payer) };
  }

  async function createLock() {
    setBusy('create');
    setStatus('');
    try {
      const { payer, owner } = await readyWallet();
      if (!booking?.hashA) throw new Error('Load a paid attestor booking first.');
      const { stakeKas, stakeSompi } = fundingAmount(stake, 100000000n);
      const refund = safeUint(booking.refundBlocks ?? 0);
      if (refund === null) throw new Error('The booking has no valid refund delay. Reload it before funding.');
      const current = await readChainTip('mainnet');
      const built = buildMakerRedeem({
        maker: 'predict',
        ownerXonly: owner,
        days,
        tipDaa: safeUint(current.daa),
        hashA: booking.hashA,
        hashB: booking.hashB,
        yesKey: yesKey.trim() || owner,
        noKey: noKey.trim() || owner,
        refundBlocks: Math.max((safeUint(days) ?? NaN) * DAA_PER_DAY, refund),
        network: 'mainnet',
      });
      const redeemHex = intendedDeployRedeemHex(built.redeem, owner);
      const prep = await prepareFunding(apiUrl('/covenant/p2sh/prepare-deploy'), {
          network: 'mainnet',
          deployer_addr: payer,
          stake_kas: stakeKas,
          redeem: built.redeem,
        });
      const intent = {
        signerXonly: prep.signer_xonly || owner,
        intendedRedeemHex: redeemHex,
        deployerAddress: payer,
        stakeSompi,
      };
      const signed = await requestDeploySignature(signCovenantDeploy, prep, intent);
      const submitted = await submitPreparedDeploy(apiUrl('/covenant/p2sh/submit-deploy'), prep, intent, signed.signatures);
      if (localRecordUnsaved(submitted)) throw new Error(unsavedRecordMessage(submitted.deploy_tx_id));
      const txId = submitted.deploy_tx_id;
      const p2sh = submitted.p2sh_address || '';
      setCreated({ txId, p2sh });
      setStatus(`Submitted${p2sh ? ` at ${p2sh}` : ''}. Open YES or NO on the covenant page after the attestor reveals one secret.`);
      if (txId) navigate(`/covenant/${txId}`);
    } catch (error) {
      setStatus(error?.message || 'The prediction lock was not created.');
    } finally {
      setBusy('');
    }
  }

  async function connectNow() {
    if (typeof prepareWalletWindow === 'function' && !prepareWalletWindow()) {
      setStatus('Allow pop-ups for covex.studio, then press Connect again.');
      return;
    }
    try {
      await connect('CovexWeb');
    } catch (error) {
      setStatus(error?.message || 'Covex Wallet did not open.');
    }
  }

  return (
    <div className="max-w-3xl mx-auto px-4 pt-16 pb-24">
      <EventChrome
        indexedOnly
        emptyCoin={!created}
        covenant={{
          name: 'Named-attestor lock',
          network: 'mainnet',
          description: 'One coin. Two published hashes from a paid attestor booking. The winning secret plus that side\'s key spends it. A silent attestor refunds after the delay.',
          address: created?.p2sh || '',
          redeem_kind: 'binary_oracle_select',
          tx_id: created?.txId || '',
        }}
      />
      <p className="mb-4 text-[11px] font-bold uppercase tracking-[0.22em] text-kaspa-green">Named attestor</p>
      <h1 className="h-display text-white">One coin. Two published <span className="text-kaspa-green">hashes</span>.</h1>
      <p className="lede mt-5 max-w-2xl">
        Paste a paid request id. Loading hashes does not spend. Send this prediction spends one coin after a paid booking loads.
        One secret is revealed after the deadline.
        Frozen-roster ticket markets stay recovery-only.
      </p>

      <section className="mt-8 rounded-2xl border border-white/[0.08] bg-[#0c0e14] p-4 sm:p-5 space-y-4">
        <label className="block text-xs text-[#f7f8fa]" htmlFor="predict-request">
          Attestor request id
          <input
            id="predict-request"
            value={requestId}
            onChange={(e) => setRequestId(e.target.value)}
            placeholder="64 hex characters"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            className={field}
          />
        </label>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={mint} disabled={!!busy} onClick={loadBooking}>
            {busy === 'load' ? 'Loading' : 'Load hashes'}
          </button>
          {!address ? (
            <button type="button" className={line} onClick={connectNow}>Connect Covex Wallet</button>
          ) : null}
        </div>
        {status ? <p className="text-sm text-[#f7f8fa]" role="status">{status}</p> : null}
        {booking ? (
          <div className="space-y-2 text-[13px] leading-relaxed text-[#f7f8fa]">
            {booking.question ? <p>{booking.question}</p> : null}
            <p>YES hash {booking.hashA}</p>
            <p>NO hash {booking.hashB}</p>
            {booking.deadlineDaa ? <p>Resolution DAA {booking.deadlineDaa.toLocaleString()}</p> : null}
            <p>Silent-attestor refund {booking.refundBlocks.toLocaleString()} blocks after funding.</p>
          </div>
        ) : null}
      </section>

      <section className="mt-6 rounded-2xl border border-white/[0.08] bg-[#0c0e14] p-4 sm:p-5 space-y-4">
        <h2 className="text-sm font-semibold text-white">Send the coin</h2>
        <div>
          <p className="text-xs text-[#f7f8fa]">Amount (KAS)</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {AMOUNT_CHIPS.map((chip) => (
              <button key={chip} type="button" className={stake === chip ? mint : line} onClick={() => setStake(chip)}>
                {chip}
              </button>
            ))}
          </div>
          <input value={stake} onChange={(e) => setStake(e.target.value)} className={field} inputMode="decimal" />
        </div>
        <div>
          <p className="text-xs text-[#f7f8fa]">Return window if the attestor stays silent</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {DAY_CHIPS.map((chip) => (
              <button key={chip} type="button" className={String(days) === chip ? mint : line} onClick={() => setDays(chip)}>
                {chip}d
              </button>
            ))}
          </div>
        </div>
        <label className="block text-xs text-[#f7f8fa]">
          YES key (x-only or kaspa address)
          <input value={yesKey} onChange={(e) => setYesKey(e.target.value)} placeholder="Defaults to this wallet" className={field} />
        </label>
        <label className="block text-xs text-[#f7f8fa]">
          NO key (x-only or kaspa address)
          <input value={noKey} onChange={(e) => setNoKey(e.target.value)} placeholder="Defaults to this wallet" className={field} />
        </label>
        <button type="button" className={mint} disabled={!!busy || !booking} onClick={createLock}>
          {busy === 'create' ? 'Sending' : 'Send this prediction'}
        </button>
        <p className="text-[12px] leading-relaxed text-[#f7f8fa]/80">
          After it is live, publish the page in Studio. Open YES, Open NO, and refund are the buttons on that covenant.
        </p>
      </section>

      {created?.txId ? (
        <p className="mt-3">
          <Link className="text-sm font-semibold text-[#49eacb]" to={`/covenant/${created.txId}`}>Open the covenant page</Link>
        </p>
      ) : null}
    </div>
  );
}
