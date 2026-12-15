import { useState } from 'react';
import { useWallet } from './WalletContext';
import { apiUrl } from '../lib/apiBase';
import { postSubmitSigned, withSignerXonly } from '../lib/p2shSubmit.js';
import { fundingKeyXonly, intendedDeployRedeemHex } from '../lib/redeemer/intendedDeployRedeem';
import { payerFromClick } from '../lib/walletClick.js';
import { MAKERS, buildMakerRedeem, nextSwitchAddress, parseStake, randomPreimageHex } from '../lib/studio/makers';
import { preparedKindClosed } from '../lib/deployLocks';

async function tipDaa() {
  const response = await fetch('https://api.kaspa.org/info/blockdag');
  if (!response.ok) throw new Error('Kaspa did not return the current DAA score.');
  const body = await response.json();
  const tip = Number(body.virtualDaaScore);
  if (!Number.isSafeInteger(tip) || tip < 474165565) throw new Error('The network DAA score was not usable.');
  return tip;
}

const field = 'mt-1 w-full rounded-xl border border-white/10 bg-black/40 px-3 py-3 text-sm text-white outline-none focus:border-[#49eacb] disabled:cursor-not-allowed disabled:opacity-50 light:border-slate-300 light:bg-white light:text-slate-900';
const MAKER_PREPARED_KIND = Object.freeze({ refresh: 'keep', paylist: 'whitelist' });

function makerFundClosed(id) {
  return preparedKindClosed(MAKER_PREPARED_KIND[id] || '');
}

/**
 * The three locks a connected wallet can fund. The open covenant, when it is
 * one of these locks, gets its own action above the form that makes another.
 */
export default function CovenantMakers({ covenant, network = 'mainnet' }) {
  const { address, canSignCovenant, covenantSignReason, prepareWalletWindow, signCovenantDeploy, signCovenantSpend, connect } = useWallet();
  const kind = String(covenant?.redeem_kind || '').split(':')[0];
  const [maker, setMaker] = useState(kind === 'timelock' ? 'vault' : kind === 'htlc' ? 'sealed' : 'switch');
  const [counterparty, setCounterparty] = useState('');
  const [days, setDays] = useState('7');
  const [stake, setStake] = useState('1');
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState('');
  const [secret, setSecret] = useState('');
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
    setSecret('');
    const { payer, owner } = await walletReady();
    const stakeKas = parseStake(stake);
    const tip = await tipDaa();
    const preimageHex = maker === 'sealed' ? randomPreimageHex() : '';
    const built = buildMakerRedeem({
      maker, ownerXonly: owner, counterparty, days, tipDaa: tip, preimageHex, network,
    });
    const prep = await fetch(apiUrl('/covenant/p2sh/prepare-deploy'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ network, deployer_addr: payer, stake_kas: stakeKas, redeem: built.redeem }),
    }).then((response) => response.json());
    if (!prep.success) throw new Error(prep.error || 'The lock could not be prepared.');
    const signed = await signCovenantDeploy(prep, {
      signerXonly: prep.signer_xonly,
      intendedRedeemHex: intendedDeployRedeemHex(built.redeem, owner),
      deployerAddress: payer,
      stakeSompi: Math.round(stakeKas * 1e8),
    });
    const submitted = await fetch(apiUrl('/covenant/p2sh/submit-deploy'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session_id: prep.session_id, signatures: signed.signatures }),
    }).then((response) => response.json());
    if (!submitted.success) throw new Error(submitted.error || 'The lock was not broadcast.');
    if (preimageHex) setSecret(preimageHex);
    const id = submitted.deploy_tx_id || '';
    setNote(`${chosen.title} is live at ${submitted.p2sh_address}. It opens after DAA ${built.lockDaa}.${id ? ` Page: /covenant/${id}` : ''}`);
  }

  async function actOnThis() {
    const closed = preparedKindClosed(kind);
    if (closed) {
      setError(closed);
      return;
    }
    const { payer, owner } = await walletReady();
    const tip = await tipDaa();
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
    const prep = await fetch(apiUrl('/covenant/p2sh/prepare-spend'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        network,
        deploy_tx_id: deployTx,
        destination_addr: destination,
        redeem_script_hex: covenant.redeem_script_hex,
        redeem_kind: covenant.redeem_kind,
        branch,
        outpoint_index: covenant.outpoint_index || 0,
      }),
    }).then((response) => response.json());
    if (!prep.success) throw new Error(prep.error || 'The spend could not be prepared.');
    const signed = await signCovenantSpend(prep.spend_plan, {
      intendedDest: destination,
      signerXonly: (prep.signer_xonly || owner).toLowerCase(),
    });
    const submitted = await postSubmitSigned(apiUrl('/covenant/p2sh/submit-signed'), {
      session_id: prep.session_id,
      signature_hex: signed.signatures[0].signature_hex,
      signatures: withSignerXonly(signed.signatures, prep.signer_xonly || owner),
    });
    if (!submitted.success) throw new Error(submitted.error || 'The spend was not broadcast.');
    setNote(kind === 'deadman'
      ? `Clock restarted. The locked KAS now sits at ${destination}.`
      : `Spent. Transaction ${submitted.spend_tx_id || submitted.txid || ''}.`);
  }

  async function run(which) {
    setBusy(which);
    setError('');
    setNote('');
    try {
      if (which === 'create') await createLock();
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
          <input value={counterparty} onChange={(event) => setCounterparty(event.target.value)} placeholder="kaspa:q..." spellCheck={false} className={field} />
        </label>
      )}
      <div className={needsWindow ? 'grid grid-cols-2 gap-3' : 'grid grid-cols-1 gap-3'}>
        {needsWindow && (
          <label className="block text-xs text-gray-300 light:text-slate-600">
            Window (days)
            <input value={days} onChange={(event) => setDays(event.target.value)} type="number" min="1" max="365" className={field} />
          </label>
        )}
        <label className="block text-xs text-gray-300 light:text-slate-600">
          Amount (KAS)
          <input value={stake} onChange={(event) => setStake(event.target.value)} type="number" min="1" step="0.01" disabled={!!fundClosed} className={field} />
        </label>
      </div>
      {fundClosed ? (
        <p className="text-[13px] leading-relaxed text-[#f7f8fa] light:text-slate-800" data-maker-fund="closed">{fundClosed}</p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={!!busy || !!fundClosed} data-maker-fund={fundClosed ? 'closed' : undefined} onClick={() => run('create')} className="rounded-full bg-[#49eacb] px-4 py-2.5 text-sm font-bold text-[#04120e] disabled:cursor-not-allowed disabled:opacity-60">
          {busy === 'create' ? 'Locking…' : 'Create this lock'}
        </button>
        {thisAction && (
          <button type="button" disabled={!!busy || !!spendClosed || (needsParty && kind === 'deadman' && !counterparty)} data-maker-spend={spendClosed ? 'closed' : undefined} onClick={() => run('this')} className="rounded-full border border-white/15 px-4 py-2.5 text-sm font-bold text-white disabled:cursor-not-allowed disabled:opacity-40 light:text-slate-900">
            {busy === 'this' ? 'Sending…' : thisAction}
          </button>
        )}
      </div>
      {secret && (
        <p className="rounded-xl border border-amber-400/30 bg-amber-400/10 p-3 text-xs leading-relaxed text-amber-100 light:text-amber-900">
          Give this secret to the receiver, then close it. It is not saved on this page.
          <span className="mt-1 block break-all font-mono">{secret}</span>
        </p>
      )}
      {error && <p className="text-xs text-red-300 light:text-red-700">{error}</p>}
      {note && <p className="text-xs text-emerald-300 light:text-emerald-800">{note}</p>}
    </section>
  );
}
