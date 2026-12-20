import { normalizeNetworkId } from '../lib/kaspaNetworkIds.js';
import SealedBackup from '../components/SealedBackup.jsx';
import { usePrivateSeal } from '../components/usePrivateSeal.js';
import { safeUint } from '../lib/exactUint.js';
import { readChainTip } from '../lib/composer/nowDaa.js';
import { prepareFunding, requestDeploySignature, submitPreparedDeploy } from '../lib/deploySubmission.js';
import { localRecordUnsaved, unsavedRecordMessage } from '../lib/ledger/broadcastRecord.js';
import { fundingAmount } from '../lib/deployQuote.js';
import { useState } from 'react';
import { useWallet } from './WalletContext';
import { apiUrl } from '../lib/apiBase';
import { useWalletReview } from '../components/useWalletReview.js';
import { prepareWalletSpend, reviewWalletSpend, postSubmitSigned, withSignerXonly } from '../lib/p2shSubmit.js';
import { fundingKeyXonly, intendedDeployRedeemHex } from '../lib/redeemer/intendedDeployRedeem';
import { payerFromClick } from '../lib/walletClick.js';
import { MAKERS, buildMakerRedeem, nextSwitchAddress } from '../lib/studio/makers';
import { outcomeFundClosed, preparedKindClosed } from '../lib/deployLocks';

async function tipDaa(network) {
  const reading = await readChainTip(network);
  return safeUint(reading.daa);
}

const field = 'mt-1 w-full rounded-xl border border-white/10 bg-black/40 px-3 py-3 text-sm text-white outline-none focus:border-[#49eacb] disabled:cursor-not-allowed disabled:opacity-50 light:border-slate-300 light:bg-white light:text-slate-900';
const MAKER_PREPARED_KIND = Object.freeze({ refresh: 'keep', paylist: 'whitelist' });

function makerFundClosed(id) {
  if (id === 'predict') return outcomeFundClosed('binary_oracle_select');
  return preparedKindClosed(MAKER_PREPARED_KIND[id] || '');
}

/**
 * The three locks a connected wallet can fund. The open covenant, when it is
 * one of these locks, gets its own action above the form that makes another.
 */
export default function CovenantMakers({ covenant, network: selected = 'mainnet' }) {
  const network = normalizeNetworkId(selected);
  const { address, networkMismatch, appNetwork, canSignCovenant, covenantSignReason, prepareWalletWindow, signCovenantDeploy, signCovenantSpend, connect } = useWallet();
  const kind = String(covenant?.redeem_kind || '').split(':')[0];
  const [maker, setMaker] = useState(kind === 'timelock' ? 'vault' : kind === 'htlc' ? 'sealed' : 'switch');
  const [counterparty, setCounterparty] = useState('');
  const [days, setDays] = useState('7');
  const [stake, setStake] = useState('1');
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState('');
  const seal = usePrivateSeal(maker === 'sealed', [network, address, counterparty, days, stake, covenant?.tx_id]);
  const spendReview = useWalletReview(JSON.stringify([covenant?.tx_id,covenant?.outpoint_index,covenant?.redeem_script_hex,maker,days,counterparty,network,appNetwork,networkMismatch]),address);
  const review = useWalletReview(JSON.stringify([maker, network, appNetwork, networkMismatch, stake, counterparty, days, covenant?.tx_id]), address);
  const [error, setError] = useState('');
  const chosen = MAKERS.find((item) => item.id === maker) || MAKERS[0];
  const needsParty = maker !== 'vault' && maker !== 'cooling' && maker !== 'refresh';
  const needsWindow = maker !== 'refresh' && maker !== 'paylist';

  async function walletReady() {
    const payer = await payerFromClick({
      address,
      canSignCovenant,
      covenantSignReason,
      prepareWalletWindow,
      connect,
      action: 'use this lock',
    });
    return { payer, owner: fundingKeyXonly(payer) };
  }

  async function createLock() {
    const closed = makerFundClosed(maker);
    if (closed) {
      setError(closed);
      return;
    }
    const preimageHex = seal.read();
    const { stakeKas, stakeSompi } = fundingAmount(stake, 100000000n);
    const { payer, owner } = await walletReady();
    const request = review.begin(payer);
    try {
      const tip = await tipDaa(network);
      request.requireCurrent();
      const built = buildMakerRedeem({
        maker, ownerXonly: owner, counterparty, days, tipDaa: tip, preimageHex, network,
      });
      const prep = await prepareFunding(apiUrl('/covenant/p2sh/prepare-deploy'), { network, deployer_addr: payer, stake_kas: stakeKas, redeem: built.redeem }, request);
      request.requireCurrent();
      const intent = {
        signerXonly: prep.signer_xonly,
        intendedRedeemHex: intendedDeployRedeemHex(built.redeem, owner),
        deployerAddress: payer,
        stakeSompi,
        signal: request.signal,
      };
      const signed = await requestDeploySignature(signCovenantDeploy, prep, intent);
      request.requireCurrent();
      // Never use the same secret again after a possible submission.
      seal.clear();
      const submitted = await submitPreparedDeploy(apiUrl('/covenant/p2sh/submit-deploy'), prep, intent, signed.signatures, request);
      if (localRecordUnsaved(submitted)) throw new Error(unsavedRecordMessage(submitted.deploy_tx_id));
      const id = submitted.deploy_tx_id;
      const availability = built.relative ? 'Minimum age ' + built.lockDaa + ' DAA.'
        : (maker === 'switch' ? 'Heir access' : maker === 'vault' ? 'Unlock' : 'Refund') + ' at DAA ' + built.lockDaa + '.';
      setNote(chosen.title + ' submitted. Check confirmation for ' + id + '. ' + availability
        + (preimageHex ? ' Then share the saved secret privately with the receiver.' : ''));
    } finally { request.finish(); }
  }

  async function actOnThis() {
    const closed = preparedKindClosed(kind);
    if (closed) {
      setError(closed);
      return;
    }
    const { payer, owner } = await walletReady();
    const tip = await tipDaa(network);
    const deployTx = String(covenant.tx_id || '').split(':')[0];
    let destination = payer;
    let branch;
    if (kind === 'deadman') {
      const built = buildMakerRedeem({ maker: 'switch', ownerXonly: owner, counterparty, days, tipDaa: tip, network });
      destination = nextSwitchAddress(owner, built.counterparty, built.lockDaa);
      branch = 'owner';
    } else if (kind === 'htlc' || kind === 'channel') {
      branch = 'refund';
    } else if (kind === 'keep') {
      destination = covenant.p2sh_address || covenant.address || '';
      if (!destination) throw new Error('This refreshing lock has no address to continue to.');
    } else if (kind === 'whitelist') {
      const chosen = String(counterparty || '').split(/[\s,]+/).map((part) => part.trim()).filter(Boolean);
      if (chosen.length !== 1) throw new Error('Enter one allowed address to pay.');
      destination = chosen[0];
    } else if (kind !== 'timelock' && kind !== 'rcsv') {
      throw new Error('This page is not one of the locks Studio can spend.');
    }
    const request = spendReview.begin(payer);
    try {
      const index = safeUint(covenant.outpoint_index ?? String(covenant.tx_id).split(':')[1] ?? 0);
      if (index === null || index > 0xffffffff) throw new Error('Review the exact output number before spending.');
      const prep = await prepareWalletSpend(apiUrl('/covenant/p2sh/prepare-spend'), {
        network, deploy_tx_id: deployTx, destination_addr: destination,
        redeem_script_hex: covenant.redeem_script_hex, redeem_kind: covenant.redeem_kind,
        branch, outpoint_index: index,
      }, request);
      if (!prep.success) throw new Error(prep.error || 'The spend could not be prepared.');
      const intent = { intendedDest: destination, signerXonly: owner, networkId: network, kind, branch,
        transactionId: deployTx, index, redeemHex: covenant.redeem_script_hex };
      const reviewed = reviewWalletSpend(prep, intent);
      request.requireCurrent();
      const signed = await signCovenantSpend(prep.spend_plan, {
        intendedDest: destination, signerXonly: owner, signal: request.signal,
      });
      const submitted = await postSubmitSigned(apiUrl('/covenant/p2sh/submit-signed'), {
        session_id: prep.session_id, signature_hex: signed.signatures[0].signature_hex,
        signatures: withSignerXonly(signed.signatures, owner),
      }, { prep, intent, reviewed, ...request });
      const id = submitted.spend_tx_id;
      setNote(localRecordUnsaved(submitted) ? unsavedRecordMessage(id)
        : 'Submitted ' + id + '. Wait for confirmation before relying on the new output.');
    } finally { request.finish(); }
  }

  async function run(which) {
    if (busy) return;
    setBusy(which);
    setError('');
    setNote('');
    try {
      if (networkMismatch || network !== 'mainnet' || (appNetwork && normalizeNetworkId(appNetwork) !== network)) {
        throw new Error('Match the wallet and this mainnet lock before continuing.');
      }
      if (which === 'connect') await walletReady();
      else if (which === 'create') await createLock();
      else await actOnThis();
    } catch (caught) {
      setError(caught?.message || String(caught));
    } finally {
      setBusy('');
    }
  }

  const openMaker = kind === 'deadman' ? 'switch' : kind === 'timelock' ? 'vault' : kind === 'htlc' ? 'sealed' : kind === 'channel' ? 'duo' : kind === 'rcsv' ? 'cooling' : kind === 'keep' ? 'refresh' : kind === 'whitelist' ? 'paylist' : '';
  const thisAction = openMaker && openMaker === maker
    ? (kind === 'deadman' ? "I'm still here" : kind === 'keep' ? 'Refresh it' : kind === 'whitelist' ? 'Pay it' : kind === 'timelock' || kind === 'rcsv' ? 'Open it' : 'Take it back')
    : '';
  const fundClosed = makerFundClosed(maker);
  const spendClosed = preparedKindClosed(kind);

  return (
    <section aria-label="Make a lock" className="space-y-4 rounded-2xl border border-white/[0.08] bg-[#0c0e14] p-5 light:border-slate-200 light:bg-white">
      <div>
        <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-[#49eacb]">Make a lock</p>
        <h2 className="mt-1 text-lg font-black text-white light:text-slate-900">Fund a lock your wallet can open later</h2>
        <p className="mt-1 text-[13px] leading-relaxed text-gray-300 light:text-slate-700">The script is what pays. After it is live, design its public page in Studio.</p>
      </div>
      <div role="radiogroup" aria-label="Kind of lock" className="grid gap-2">
        {MAKERS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="radio"
            aria-checked={maker === item.id}
            disabled={!!busy}
            onClick={() => setMaker(item.id)}
            className={`rounded-2xl border px-3 py-3 text-left ${maker === item.id ? 'border-[#49eacb] bg-[#49eacb]/10' : 'border-white/10 light:border-slate-200'}`}
          >
            <span className="block text-sm font-bold text-white light:text-slate-900">{item.title}</span>
            <span className="mt-0.5 block text-xs leading-relaxed text-gray-400 light:text-slate-600">{item.sentence}</span>
          </button>
        ))}
      </div>
      {needsParty && (
        <label className="block text-xs text-gray-300 light:text-slate-600">
          {maker === 'switch' ? 'Heir address' : maker === 'duo' ? 'Second wallet' : maker === 'paylist' ? (kind === 'whitelist' ? 'Address to pay' : 'Allowed addresses') : 'Receiver address'}
          <input disabled={!!busy} value={counterparty} onChange={(event) => setCounterparty(event.target.value)} placeholder="kaspa:q..." spellCheck={false} className={field} />
        </label>
      )}
      <div className={needsWindow ? 'grid grid-cols-2 gap-3' : 'grid grid-cols-1 gap-3'}>
        {needsWindow && (
          <label className="block text-xs text-gray-300 light:text-slate-600">
            Window (days)
            <input disabled={!!busy} value={days} onChange={(event) => setDays(event.target.value)} type="number" min="1" max="365" className={field} />
          </label>
        )}
        <label className="block text-xs text-gray-300 light:text-slate-600">
          Amount (KAS)
          <input value={stake} onChange={(event) => setStake(event.target.value)} type="number" min="1" step="0.00000001" disabled={!!busy || !!fundClosed} className={field} />
        </label>
      </div>
      {fundClosed ? (
        <p className="text-[13px] leading-relaxed text-[#f7f8fa] light:text-slate-800" data-maker-fund="closed">{fundClosed}</p>
      ) : null}
      <SealedBackup seal={seal} busy={!!busy} address={address} connect={()=>run('connect')}/>
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={!!busy || !!fundClosed || !seal.ready} data-maker-fund={fundClosed ? 'closed' : undefined} onClick={() => run('create')} className="rounded-full bg-[#49eacb] px-4 py-2.5 text-sm font-bold text-[#04120e] disabled:cursor-not-allowed disabled:opacity-60">
          {busy === 'create' ? 'Preparing payment…' : seal.active ? 'Review sealed payment' : 'Create this lock'}
        </button>
        {thisAction && (
          <button type="button" disabled={!!busy || !!spendClosed || (needsParty && kind === 'deadman' && !counterparty)} data-maker-spend={spendClosed ? 'closed' : undefined} onClick={() => run('this')} className="rounded-full border border-white/15 px-4 py-2.5 text-sm font-bold text-white disabled:cursor-not-allowed disabled:opacity-40 light:text-slate-900">
            {busy === 'this' ? 'Sending…' : thisAction}
          </button>
        )}
      </div>
      {busy && busy!=='connect' && <button type="button" className="min-h-11 underline" onClick={()=>{review.cancel();spendReview.cancel();}}>Cancel request</button>}
      {error && <p role="alert" className="break-all text-sm text-red-300">{error}</p>}
      {note && <p role="status" className="break-words [overflow-wrap:anywhere] text-sm text-emerald-300">{note}</p>}
    </section>
  );
}
