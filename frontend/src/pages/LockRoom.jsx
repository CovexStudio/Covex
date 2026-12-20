import { lookupRoomCoin, requireRoomReview, reviewRoom, roomOutpoint, signRoom } from '../lib/roomSpend.js';
import { normalizeNetworkId } from '../lib/kaspaNetworkIds.js';
import { useWalletReview } from '../components/useWalletReview.js';
import SealedBackup, { ClaimFileInput } from '../components/SealedBackup.jsx';
import { usePrivateSeal } from '../components/usePrivateSeal.js';
import useNowDaa from '../components/composer/useNowDaa.js';
import { safeUint } from '../lib/exactUint.js';
import { readChainTip } from '../lib/composer/nowDaa.js';
import PageLockUpdate from '../components/PageLockUpdate.jsx';
import { pageLockChange } from '../lib/covenantReuse.js';
import { prepareFunding, requestDeploySignature, submitPreparedDeploy } from '../lib/deploySubmission.js';
import { localRecordUnsaved, unsavedRecordMessage } from '../lib/ledger/broadcastRecord.js';
import { exactKasFromSompi, fundingAmount } from '../lib/deployQuote.js';
import { useEffect, useRef, useState } from 'react';
import { useWallet } from '../components/WalletContext';
import { apiUrl } from '../lib/apiBase';
import { fundingKeyXonly, intendedDeployRedeemHex } from '../lib/redeemer/intendedDeployRedeem';
import { payerFromClick } from '../lib/walletClick.js';
import { buildMakerRedeem, nextSwitchAddress } from '../lib/studio/makers';
import { DAA_PER_DAY, deadmanRedeemHex } from '../lib/studio/deadmanScript';
import { AMOUNT_CHIPS, DAY_CHIPS, ROOM_ART } from '../lib/lockRooms.js';
import EventChrome from '../components/EventChrome.jsx';
import GreenWord from '../components/GreenWord.jsx';
import { lockIsEmpty, liveLockRecord, publishLiveLock } from '../lib/covenantReuse.js';

const ROOMS = {
  vault: {
    kicker: 'Time vault',
    title: 'Nothing moves until the score.',
    lead: 'You lock KAS to your own wallet. Before the DAA score, the script refuses every spend, including yours. After that score, only the wallet that locked it can open it.',
    steps: [
      ['You lock it', 'Your wallet funds a script that names your key and a future DAA score.'],
      ['The chain waits', 'A spend before that score fails. No other wallet is named, so nobody else can open it later either.'],
      ['You open it', 'After the score, this page asks your wallet to send the coin back to your address.'],
    ],
  },
  switch: {
    kicker: "Dead man's switch",
    title: 'Stay present, or the heir takes it.',
    lead: 'Your wallet can move the coin at any time. If you stay quiet past the DAA score, the heir wallet can take it. Until the heir does, you can still restart the window.',
    steps: [
      ['You arm it', 'The script names your key, the heir key, and a score. You keep the coin while you keep showing up.'],
      ['You restart it', "I'm still here spends the coin into a fresh switch with a new score. The heir does not receive it."],
      ['The heir takes it', 'After the score, the heir wallet can send the coin to itself. Your key can still move it until that spend lands.'],
    ],
  },
  sealed: {
    kicker: 'Sealed payment',
    title: 'The receiver opens it with a secret.',
    lead: 'You lock KAS for another wallet. They open it by revealing the secret you give them. If they never do, you can take it back after the score.',
    steps: [
      ['You seal it', 'The script commits the hash of a secret, the receiver key, your key, and a refund score. The secret itself is not stored here.'],
      ['They open it', 'The receiver wallet signs and reveals the secret. The script checks the hash and their key, then pays their address.'],
      ['You take it back', 'After the score, and only if they have not already opened it, your wallet can send the coin back to you.'],
    ],
  },
  gift: {
    kicker: 'Cancelable gift',
    title: 'They can claim it. You can still cancel.',
    lead: 'You lock KAS for another wallet. They can claim it after the score. Until they do, your wallet can cancel and take the coin back, including after the score.',
    steps: [
      ['You fund it', 'The script names your key as the cancel path and their key as the claim path, plus the score when their path opens.'],
      ['You can cancel', 'Your signature pays the coin back to you. This works before the score and after it, until they claim.'],
      ['They claim it', 'After the score, their wallet sends the coin to their address. If both of you try, the first spend that lands wins.'],
    ],
  },
  agree: {
    kicker: 'Two-key agreement',
    title: 'Both wallets release it, or you take it back.',
    lead: 'You lock KAS with a second wallet. Paying it onward needs both signatures on the same transaction. If you never agree, your wallet can take it back after the score.',
    steps: [
      ['You name the other wallet', 'The script requires that key and yours together to pay the coin anywhere else.'],
      ['You both sign', 'One wallet starts the release. The other signs that same transaction within 10 minutes. Then it broadcasts.'],
      ['You unwind alone', 'After the score, your wallet can take the coin back without the other signature.'],
    ],
  },
};

const EXISTING = {
  vault: ['Open a vault you already locked', 'Paste the transaction id of a time vault. This page will not open a different kind of lock.'],
  switch: ['Use a switch you already armed', 'Paste the transaction id of a dead man\'s switch. This page will not open a different kind of lock.'],
  sealed: ['Open a sealed payment you already funded', 'Paste the transaction id of a sealed payment. This page will not open a different kind of lock.'],
  gift: ['Use a gift you already funded', 'Paste the transaction id of a cancelable gift. This page will not open a different kind of lock.'],
  agree: ['Finish an agreement you already funded', 'Paste the transaction id of a two-key agreement. This page will not open a different kind of lock.'],
};

function lockMatchesRoom(kind, redeemKind) {
  const base = String(redeemKind || '').split(':')[0];
  if (kind === 'vault') return base === 'timelock' || base === 'relative_timelock' || base === 'rcsv';
  if (kind === 'switch' || kind === 'gift') return base === 'deadman';
  if (kind === 'sealed') return base === 'htlc';
  if (kind === 'agree') return base === 'channel';
  return false;
}

const field = 'mt-2 w-full min-h-11 rounded-xl border border-white/10 bg-[#10131a] px-4 py-3 text-[16px] text-[#f7f8fa] outline-none focus:border-[#49eacb]';
const buttonStyle = 'inline-flex min-h-11 items-center justify-center rounded-xl px-4 py-2 text-sm font-semibold leading-5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-kaspa-green disabled:opacity-50';
const mint = buttonStyle + ' bg-[#49eacb] text-[#061611] enabled:hover:bg-[#85f5de]';
const quiet = buttonStyle + ' border border-white/20 text-[#f7f8fa] enabled:hover:border-white/50';
const panel = 'mt-4 min-w-0 rounded-2xl bg-[#0c0e14] p-4 sm:p-6 [overflow-wrap:anywhere]';
const heading = 'text-xl font-semibold leading-7 tracking-tight text-white';
const chip = 'min-h-11 min-w-0 rounded-lg text-sm font-medium tabular-nums focus-visible:outline-2 focus-visible:outline-kaspa-green';
const chipOn = chip + ' bg-[#49eacb] text-[#081615]';
const chipOff = chip + ' bg-white/[0.065] text-[#e1ebeb] hover:bg-white/10';

function ChipPick({ options, value, onChange, suffix, name }) {
  return (
    <div role="group" aria-label={name==='amount'?'KAS presets':'Day presets'}
      className={'mt-2 grid gap-1 '+(options.length===5?'grid-cols-[repeat(auto-fit,minmax(min(44px,100%),1fr))]':'grid-cols-[repeat(3,minmax(0,1fr))] sm:grid-cols-6')} data-lock-chips={name}>
      {options.map((opt) => (
        <button
          key={opt}
          type="button"
          data-lock-chip={name}
          aria-label={opt+' '+(suffix==='days' && String(opt)==='1'?'day':suffix)}
          aria-pressed={String(value) === String(opt)}
          onClick={() => onChange(String(opt))}
          className={String(value) === String(opt) ? chipOn : chipOff}
        >
          {opt}
        </button>
      ))}
    </div>
  );
}

function kindMeta(room, lockDaa) {
  if (room === 'vault') return { maker: 'vault', redeemKind: `timelock:${lockDaa}` };
  if (room === 'sealed') return { maker: 'sealed', redeemKind: `htlc:${lockDaa}` };
  if (room === 'agree') return { maker: 'duo', redeemKind: `channel:${lockDaa}` };
  return { maker: 'switch', redeemKind: `deadman:${lockDaa}` };
}

async function tipDaa(network) {
  const reading = await readChainTip(network);
  return safeUint(reading.daa);
}

function remember(lock) {
  try {
    const raw = JSON.parse(localStorage.getItem('covex.lockroom.v1') || '[]');
    const list = Array.isArray(raw) ? raw : [];
    const next = [lock, ...list.filter((item) => item.txId !== lock.txId)].slice(0, 8);
    localStorage.setItem('covex.lockroom.v1', JSON.stringify(next));
  } catch { /* a private browser can still use the lock on this page */ }
}

export default function LockRoom(props) {
  const {kind,covenant,pageId}=props;
  return <CurrentRoom key={JSON.stringify([kind,pageId,covenant?.network,covenant?.tx_id,covenant?.outpoint_index])} {...props}/>;
}

function CurrentRoom({ kind = 'vault', covenant = null, embedded = false, pageId = '' }) {
  const room = ROOMS[kind] || ROOMS.vault;
  const { address, networkMismatch, appNetwork, canSignCovenant, covenantSignReason, prepareWalletWindow, signCovenantDeploy, signCovenantSpend, connect } = useWallet();
  const emptyLock = lockIsEmpty(covenant);
  const [counterparty, setCounterparty] = useState('');
  const [days, setDays] = useState('7');
  const [stake, setStake] = useState('1');
  const [payTo, setPayTo] = useState('');
  const [secretInput, setSecretInput] = useState('');
  const [lookup, setLookup] = useState('');
  const [held, setHeld] = useState(null);
  const [pageUpdate, setPageUpdate] = useState(null);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState('');
  const [pendingSpend, setPendingSpend] = useState(null);
  const [spent, markSpent] = useState('');
  const [creating, startAnother] = useState(false);
  const reviewTitle = useRef(null);
  useEffect(()=>{
    if (pendingSpend) reviewTitle.current?.focus();
  },[pendingSpend]);
  const network = normalizeNetworkId(covenant?.network || 'mainnet');
  const review = useWalletReview(JSON.stringify([kind, pageId, network, covenant?.tx_id, held?.txId,
    covenant?.redeem_script_hex, covenant?.outpoint_index, appNetwork, networkMismatch, stake, counterparty, days, payTo, lookup]), address);
  const seal = usePrivateSeal(kind === 'sealed', [network, address, counterparty, days, stake, pageId]);
  const reading = useNowDaa(true, network);
  const liveTip = reading.state === 'live' ? reading.nowDaa : null;
  const art = ROOM_ART[kind] || ROOM_ART.vault;
  const daaWindow = safeUint(days);
  const windowBlocks = Number.isInteger(daaWindow) && daaWindow >= 1 && daaWindow <= 365
    ? daaWindow * DAA_PER_DAY
    : null;

  const pageTx = String(held?.txId || covenant?.tx_id || '').split(':')[0];
  const pageKind = held?.redeemKind || covenant?.redeem_kind || '';
  const pageRedeem = held?.redeemHex || covenant?.redeem_script_hex || '';
  const needsParty = kind !== 'vault';
  async function readyWallet() {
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
    const preimageHex = seal.read();
    const { stakeKas, stakeSompi } = fundingAmount(stake, 100000000n);
    const { payer, owner } = await readyWallet();
    const request = review.begin(payer);
    try {
      const tip = await tipDaa(network);
      request.requireCurrent();
      const built = buildMakerRedeem({
        maker: kindMeta(kind, 0).maker,
        ownerXonly: owner,
        counterparty,
        days,
        tipDaa: tip,
        preimageHex,
        network: 'mainnet',
      });
      const redeemHex = intendedDeployRedeemHex(built.redeem, owner);
      const prep = await prepareFunding(apiUrl('/covenant/p2sh/prepare-deploy'), { network: 'mainnet', deployer_addr: payer, stake_kas: stakeKas, redeem: built.redeem }, request);
      request.requireCurrent();
      const intent = {
        signerXonly: prep.signer_xonly || owner,
        intendedRedeemHex: redeemHex,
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
      const txId = submitted.deploy_tx_id;
      const lock = {
        txId,
        address: submitted.p2sh_address || '',
        redeemHex,
        redeemKind: kindMeta(kind, built.lockDaa).redeemKind,
        lockDaa: built.lockDaa,
        room: kind,
      };
      if (txId) {
        markSpent('');
        startAnother(false);
        setHeld(lock);
        remember(lock);
      }
      setPageUpdate(pageLockChange(pageId, payer, liveLockRecord(lock)));
      const where = lock.address ? ` at ${lock.address}` : '';
      const next = !txId
        ? ''
        : kind === 'vault'
          ? ' After the score, open it on this page with this wallet.'
          : kind === 'sealed'
            ? ' After confirmation, share the saved secret privately with the receiver. They can open the payment here.'
            : ` The other wallet can open /covenant/${txId}.`;
      setStatus(`Funding submitted. Check confirmation for ${txId}${where}. It uses DAA ${built.lockDaa}.${next}`);
    } finally { request.finish(); }
  }

  function selectedCoin() {
    const {transactionId,index} = roomOutpoint(held?.txId || covenant?.tx_id,
      held ? held.index ?? 0 : covenant?.outpoint_index);
    const base = pageKind.split(':')[0];
    if (!lockMatchesRoom(kind, pageKind) || !pageRedeem) {
      throw new Error('Review the original lock and its script before spending.');
    }
    const label = base === 'relative_timelock' ? 'rcsv' : base;
    return {
      transactionId,index,kind:label,networkId:network,redeemHex:pageRedeem.toLowerCase(),
      redeemKind:label + pageKind.slice(base.length),
      lockAddress:held ? held.address || undefined : covenant?.p2sh_address || undefined,
    };
  }

  async function loadListed() {
    const request = review.begin();
    try {
      const {row,transactionId,index} = await lookupRoomCoin(lookup,request);
      request.requireCurrent();
      if (!lockMatchesRoom(kind, row.redeem_kind)) throw new Error('That lock is a different kind. Open its original page.');
      startAnother(false);
      setHeld({
        txId:transactionId,index,address:row.p2sh_address || '',
        redeemHex:row.redeem_script_hex,redeemKind:row.redeem_kind,
        lockDaa:safeUint(row.redeem_kind.split(':')[1]),room:kind,
      });
      setSecretInput('');
      setPageUpdate(null);
      setStatus('Loaded output ' + index + ' of ' + transactionId + '. Check the lock before spending.');
    } finally { request.finish(); }
  }

  async function previewSpend(action) {
    if (!address) {
      await readyWallet();
      setStatus('Connected. Select the action again to prepare a transaction.');
      return;
    }
    const coin = selectedCoin();
    const owner = fundingKeyXonly(address);
    const request = review.begin(address);
    try {
      let destination=address, next;
      const branch = { renew:'owner',owner:'owner',heir:'heir',claim:'claim',refund:'refund',agree:'close' }[action];
      if (action === 'renew') {
        const tip = await tipDaa(network);
        request.requireCurrent();
        const built = buildMakerRedeem({
          maker:'switch',ownerXonly:owner,counterparty,days,tipDaa:tip,network,
        });
        destination = nextSwitchAddress(owner,built.counterparty,built.lockDaa);
        next = { address:destination, redeemHex:deadmanRedeemHex(owner,built.counterparty,built.lockDaa),
          redeemKind:'deadman:'+built.lockDaa,lockDaa:built.lockDaa,room:'switch',index:0 };
      }
      if (action === 'agree') destination=payTo.trim() || address;
      const draft = await reviewRoom({coin,payer:address,signer:owner,branch,destination,next,request,
        secret:branch==='claim'?secretInput.trim().toLowerCase():undefined});
      request.requireCurrent();
      setPendingSpend(draft);
      setStatus('');
    } finally { request.finish(); }
  }

  async function confirmSpend() {
    if (!pendingSpend || !address) throw new Error('Connect the named wallet and check this payment before signing.');
    const coin = selectedCoin();
    const { intent, next } = pendingSpend;
    const signer = fundingKeyXonly(address);
    const secret = intent.branch==='claim' ? secretInput.trim().toLowerCase() : undefined;
    requireRoomReview(pendingSpend,coin,address,signer,secret);
    const { payer, owner } = await readyWallet();
    const request = review.begin(payer);
    try {
      const {partial,submitted} = await signRoom({
        draft:pendingSpend,coin,payer,signer:owner,secret,request,sign:signCovenantSpend,
      });
      if (partial) {
        setPendingSpend(partial);
        setStatus('First signature checked. Connect the other account in this tab and review the same release.');
        return;
      }
      const txId = submitted.spend_tx_id;
      setPendingSpend(null);
      setSecretInput('');
      if (!next) markSpent(coin.transactionId + ':' + coin.index);
      if (next) {
        const lock = { ...next,txId };
        setHeld(lock);
        remember(lock);
        setPageUpdate(pageLockChange(pageId, payer, liveLockRecord(lock)));
      }
      setStatus(localRecordUnsaved(submitted) ? unsavedRecordMessage(txId)
        : 'Submitted ' + txId + '. Check confirmation before relying on ' + (next?'the renewed window.':'this payment.'));
    } finally { request.finish(); }
  }

  useEffect(()=>{
    if (!pendingSpend) return;
    const expires=pendingSpend.expires;
    const expire = () => {
      if(Date.now() < expires) return;
      review.cancel();
      setPendingSpend(null);
      setStatus('Review expired. Check your wallet before preparing another spend.');
    };
    const timer=setTimeout(expire,Math.max(0,expires-Date.now()));
    window.addEventListener('pageshow',expire);
    document.addEventListener('visibilitychange',expire);
    return ()=>{
      clearTimeout(timer);
      window.removeEventListener('pageshow',expire);
      document.removeEventListener('visibilitychange',expire);
    };
  },[pendingSpend,review]);

  async function run(action) {
    if (busy) return;
    setBusy(action);
    setStatus('');
    try {
      if (networkMismatch || network !== 'mainnet' || (appNetwork && normalizeNetworkId(appNetwork) !== network)) {
        throw new Error('Match the wallet and this mainnet lock before continuing.');
      }
      if (pendingSpend && action!=='confirm-spend') throw new Error('Finish this review or go back to edit the payment.');
      if (action === 'connect') await readyWallet();
      else if (action === 'create') await createLock();
      else if (action === 'load') await loadListed();
      else if (action === 'confirm-spend') await confirmSpend();
      else await previewSpend(action);
    } catch (error) {
      if (error.outcomeUnknown) {
        setPendingSpend(null);
        setSecretInput('');
      }
      setStatus(error?.message || 'Check the lock details and try again.');
    } finally {
      setBusy('');
    }
  }

  const showCreate = emptyLock && (!held || creating);
  const used = spent && spent === pageTx+':'+(held?.index ?? covenant?.outpoint_index ?? 0);
  const staleWallet = pendingSpend && !pendingSpend.first && pendingSpend.payer !== address;
  const sameRecipient = address && pendingSpend?.intent.intendedDest === address;
  const notice = status && <p role="status" className="mt-4 text-sm leading-relaxed text-[#e6eeee] [overflow-wrap:anywhere]">{status}</p>;
  return (
    <div className={embedded ? '' : 'relative z-10 min-h-[70vh]'}>
      <div className={embedded ? 'mx-auto min-w-0 max-w-3xl py-1' : 'mx-auto max-w-4xl px-3 py-8 sm:px-6 sm:py-12'}>
        {!embedded && !pendingSpend && (
          <>
        {art ? (
          <div className="relative mb-8 min-h-[240px] overflow-hidden rounded-2xl border border-white/[0.08]">
            <img src={art} alt="" aria-hidden="true" className="absolute inset-0 h-full w-full object-cover" />
            <div className="absolute inset-0 bg-gradient-to-t from-[#07080c] via-[#07080c]/55 to-transparent" />
          </div>
        ) : null}
        <p className="mb-4 text-[11px] font-bold uppercase tracking-[0.22em] text-kaspa-green">{room.kicker}</p>
        <h1 className="h-display max-w-3xl text-white"><GreenWord text={room.title} /></h1>
        <p className="lede mt-5 max-w-2xl">{room.lead}</p>
          </>
        )}

        {!embedded && !pendingSpend && (
          <div className="mt-8 grid gap-4 md:grid-cols-3">
            {room.steps.map(([title, body]) => (
              <article key={title} className="rounded-2xl border border-white/[0.08] bg-[#0c0e14] p-5">
                <h2 className="h-page text-white">{title}</h2>
                <p className="mt-3 text-[15px] leading-relaxed text-[#f7f8fa]">{body}</p>
              </article>
            ))}
          </div>
        )}

        {emptyLock && (
        showCreate && !pendingSpend && <section className={panel} data-lock-create="1">
          <h2 className={heading}>{kind==='sealed'?'New sealed payment':'Amount and timing'}</h2>
          <fieldset disabled={!!busy || !!pendingSpend} className="min-w-0">
          {needsParty && (
            <label className="mt-5 block text-[13px] font-semibold text-[#f7f8fa]">
              {kind === 'switch' ? 'Heir address' : kind === 'agree' ? 'Second wallet' : kind === 'gift' ? 'Recipient address' : 'Receiver address'}
              <input value={counterparty} onChange={(event) => setCounterparty(event.target.value)} placeholder="kaspa:q..." spellCheck={false} className={field} />
            </label>
          )}
          <div className="mt-4 grid min-w-0 gap-4 sm:grid-cols-2">
            <div>
              <p className="text-[13px] font-semibold text-[#f7f8fa]">Amount (KAS)</p>
              <ChipPick name="amount" options={AMOUNT_CHIPS} value={stake} onChange={setStake} suffix="KAS" />
              <label className="mt-1 block">
                <span className="sr-only">Custom amount</span>
                <input
                  value={stake}
                  onChange={(event) => setStake(event.target.value)}
                  type="number"
                  min="1"
                  step="0.00000001"
                  inputMode="decimal"
                  data-lock-amount="1"
                  className={field}
                />
              </label>
            </div>
            <div>
              <p className="text-[13px] font-semibold text-[#f7f8fa]">Window (days)</p>
              <ChipPick name="days" options={DAY_CHIPS} value={days} onChange={setDays} suffix="days" />
              <label className="mt-1 block">
                <span className="sr-only">Custom days</span>
                <input
                  value={days}
                  onChange={(event) => setDays(event.target.value)}
                  type="number"
                  min="1"
                  max="365"
                  inputMode="numeric"
                  data-lock-days="1"
                  className={field}
                />
              </label>
            </div>
          </div>
          </fieldset>
          <div className="mt-4 space-y-1 text-sm leading-relaxed text-gray-300">
            <p>{kind==='vault' ? 'Only this wallet can withdraw after the unlock score.'
              : kind==='switch'||kind==='gift' ? 'You can spend immediately. The other party can spend after the deadline if the coin is still available.'
              : kind==='sealed' ? 'The receiver signs and reveals your secret. Once the refund score is reached, you can also spend any unclaimed payment.'
              : 'Release takes two signatures. After the deadline, the funder may refund an unspent payment.'}</p>
            {windowBlocks && liveTip && Number.isSafeInteger(liveTip+windowBlocks) ?
              <p className="tabular-nums">Estimated deadline · DAA {(liveTip+windowBlocks).toLocaleString()}. Check the final score in your wallet.</p>
              : <p>{!windowBlocks?'Enter 1 to 365 whole days.':'Waiting for a fresh DAA score. Check the network and retry.'}</p>}
          </div>
          <SealedBackup seal={seal} busy={!!busy || !!pendingSpend} address={address} connect={()=>run('connect')}/>
          <button type="button" disabled={!!busy || !!pendingSpend || !seal.ready} onClick={() => run('create')} className={`mt-5 ${mint}`}>
            {busy === 'create' ? 'Preparing payment…' : seal.active ? 'Review sealed payment' : 'Create this lock'}
          </button>
          {creating && held && <button type="button" className="min-h-11 px-3 underline" disabled={!!busy} onClick={()=>{startAnother(false);seal.clear();setStatus('');}}>Back to lock</button>}
          {busy === 'create' && <button type="button" className="min-h-11 px-3 underline" onClick={review.cancel}>Cancel request</button>}
          {notice}
        </section>
        )}

        {!creating && <section className={panel}>
          {!pendingSpend && <>
          <h2 className={heading}>{pageTx ? 'Current lock' : 'Open an existing lock'}</h2>
          {pageTx ? <div className="mt-3 min-w-0 text-sm text-gray-300">
            <p className="break-all font-mono">{pageTx}:{held?.index ?? covenant?.outpoint_index ?? String(covenant?.tx_id).split(':')[1] ?? 0}</p>
            {held?.lockDaa ? <p className="mt-1">DAA threshold {held.lockDaa.toLocaleString()}</p> : null}
          </div> : <p className="mt-2 text-sm text-gray-300">{(EXISTING[kind] || EXISTING.vault)[1]}</p>}
          {!covenant && (
            <label className="mt-4 block text-[13px] font-semibold text-[#f7f8fa]">
              Transaction ID or Covex link
              <input disabled={!!busy||!!pendingSpend} value={lookup} onChange={(event) => setLookup(event.target.value)} spellCheck={false} className={field} />
            </label>
          )}
          {!covenant && (
            <button type="button" disabled={!!busy||!!pendingSpend} onClick={() => run('load')} className={`mt-4 ${quiet}`}>
              {busy === 'load' ? 'Loading' : 'Load this lock'}
            </button>
          )}

          {used && <p className="mt-3 text-sm text-gray-300">A spend is pending for this output. Check its confirmation before continuing.</p>}
          {pageTx && !used ? (
          <div className="mt-5 flex flex-wrap gap-2">
            {kind === 'vault' && (
              <button type="button" disabled={!!busy} onClick={() => run('open')} className={mint}>
                {String(pageKind).startsWith('rcsv') || String(pageKind).startsWith('relative_timelock') ? 'Open it after it ages' : 'Open it to my wallet'}
              </button>
            )}
            {(kind === 'switch' || kind === 'gift') && (
              <button type="button" disabled={!!busy} onClick={() => run(kind === 'gift' ? 'owner' : 'renew')} className={mint}>
                {kind === 'gift' ? 'Cancel it to my wallet' : "I'm still here"}
              </button>
            )}
            {kind === 'switch' && (
              <button type="button" disabled={!!busy} onClick={() => run('owner')} className={quiet}>Send it to my wallet</button>
            )}
            {(kind === 'switch' || kind === 'gift') && (
              <button type="button" disabled={!!busy} onClick={() => run('heir')} className={quiet}>
                {kind === 'gift' ? 'Claim it to my wallet' : 'Take it as the heir'}
              </button>
            )}
            {kind === 'sealed' && (
              <>
                <label className="block min-w-[16rem] flex-1 text-[13px] font-semibold text-[#f7f8fa]">
                  Secret from the sender
                  <input type="password" autoComplete="off" autoCorrect="off" autoCapitalize="none" disabled={!!busy} value={secretInput} onChange={(event) => setSecretInput(event.target.value)} spellCheck={false} className={field} />
                </label>
                <ClaimFileInput onRead={value=>{setSecretInput(value);setPendingSpend(null);}} disabled={!!busy}/>
                <button type="button" disabled={!!busy} onClick={() => run('claim')} className={`self-end ${mint}`}>Open it with the secret</button>
                <button type="button" disabled={!!busy} onClick={() => run('refund')} className={`self-end ${quiet}`}>Take it back</button>
              </>
            )}
            {kind === 'agree' && (
              <>
                <label className="block min-w-[16rem] flex-1 text-[13px] font-semibold text-[#f7f8fa]">
                  Pay the coin to
                  <input disabled={!!busy} value={payTo} onChange={(event) => setPayTo(event.target.value)} placeholder={address || 'kaspa:q...'} spellCheck={false} className={field} />
                </label>
                <button type="button" disabled={!!busy} onClick={() => run('agree')} className={`self-end ${mint}`}>Review release</button>
                <button type="button" disabled={!!busy} onClick={() => run('refund')} className={`self-end ${quiet}`}>Take it back after the score</button>
              </>
            )}
          </div>
          ) : null}
          {emptyLock && held && <button type="button" className="mt-3 min-h-11 text-sm text-kaspa-green underline" disabled={!!busy} onClick={()=>{setStatus('');startAnother(true);}}>Create a separate lock</button>}
          </>}
          {pendingSpend ? (
            <div className="mx-auto max-w-lg" data-lock-receipt="1">
              <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-[#49eacb]">Mainnet · {pendingSpend.intent.branch || 'Unlock'}</p>
              <h3 tabIndex={-1} ref={reviewTitle} className={heading+" mt-2 scroll-mt-24 focus:outline-none"}>
                {pendingSpend.first ? 'Second signature for this release' : pendingSpend.cooperative ? 'Release together' :
                  pendingSpend.next ? 'Renew this lock' : 'Review the payment'}
              </h3>
              <dl className="my-4 grid min-w-0 gap-3 text-sm text-gray-300 [grid-template-columns:minmax(0,1fr)]">
                <div className="flex flex-wrap justify-between gap-x-3">
                  <dt>Locked</dt>
                  <dd className="tabular-nums text-white">{exactKasFromSompi(pendingSpend.prep.spend_plan.input.amount_sompi)} KAS</dd>
                </div>
                <div className="flex flex-wrap justify-between gap-x-3">
                  <dt>Network fee</dt>
                  <dd className="tabular-nums text-white">{exactKasFromSompi(pendingSpend.prep.spend_plan.fee_sompi)} KAS</dd>
                </div>
                <div className="border-t border-white/10 pt-3">
                  <dt>{pendingSpend.next ? 'New lock receives' : sameRecipient ? 'Your connected account receives' : 'Recipient receives'}</dt>
                  <dd className="mt-1 text-lg font-semibold tabular-nums text-kaspa-green">{exactKasFromSompi(pendingSpend.prep.spend_plan.output_amount_sompi)} KAS</dd>
                  <dd className="mt-1 break-all font-mono text-[13px] text-white">{pendingSpend.intent.intendedDest}</dd>
                </div>
                {pendingSpend.next && <div><dt>New heir access score</dt><dd>{pendingSpend.next.lockDaa} DAA</dd></div>}
                {!sameRecipient && <div>
                  <dt>Connected account</dt>
                  <dd className="mt-1 break-all font-mono text-[13px] text-white">{address || 'Disconnected'}</dd>
                </div>}
                <div><dt>Previous output</dt>
                  <dd className="mt-1 break-all font-mono text-[13px] text-white">{pendingSpend.intent.transactionId}:{pendingSpend.intent.index}</dd>
                </div>
              </dl>
              {pendingSpend.intent.branch==='claim' && <p className="text-sm leading-relaxed text-amber-200">Submission reveals the secret publicly. Never reuse it for another payment.</p>}
              {pendingSpend.cooperative && <p className="text-sm leading-relaxed text-gray-200">Both accounts approve in this tab. The review expires at {new Date(pendingSpend.expires).toLocaleTimeString()} local time.</p>}
              {staleWallet && <p role="alert">Your account changed. Go back to review with the current account.</p>}
              <div className="mt-4 flex flex-wrap gap-2">
                <button type="button" disabled={!!busy || !address || staleWallet} onClick={() => run('confirm-spend')} className={mint}>
                  {busy ? 'Waiting for the wallet' : pendingSpend.first ? 'Add the second signature' : 'Review in your wallet'}
                </button>
                <button type="button" disabled={!!busy} onClick={() => { setPendingSpend(null); setStatus(''); }} className={quiet}>
                  Back
                </button>
              </div>
            </div>
          ) : null}
          {busy && busy!=='create' && busy!=='connect' && (
            <button type="button" className="min-h-11 underline" onClick={review.cancel}>Cancel request</button>
          )}
          {!pendingSpend && !busy && <PageLockUpdate pageId={pageId} proposal={pageUpdate} publish={publishLiveLock} />}
          {(!showCreate || pendingSpend) && notice}
        </section>}
      </div>
      {!embedded ? (
        <EventChrome
          covenant={pageRedeem ? {
            name: room.kicker,
            description: room.lead,
            network: 'mainnet',
            tx_id: pageTx,
            redeem_kind: pageKind,
            redeem_script_hex: pageRedeem,
            address: held?.address || covenant?.p2sh_address || covenant?.address || '',
          } : {
            name: room.kicker,
            description: `${room.lead} No coin is locked on this page until a wallet funds one.`,
            network: 'mainnet',
          }}
          indexedOnly={!pageRedeem}
          emptyCoin={!pageRedeem}
        />
      ) : null}
    </div>
  );
}
