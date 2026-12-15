import { useEffect, useState } from 'react';
import { useWallet } from '../components/WalletContext';
import { apiUrl } from '../lib/apiBase';
import { fundingKeyXonly, intendedDeployRedeemHex } from '../lib/redeemer/intendedDeployRedeem';
import { payerFromClick } from '../lib/walletClick.js';
import { buildMakerRedeem, nextSwitchAddress, parseStake, randomPreimageHex } from '../lib/studio/makers';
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
const mint = 'inline-flex min-h-11 items-center rounded-full bg-[#49eacb] px-5 text-[15px] font-semibold text-black disabled:opacity-50';
const quiet = 'inline-flex min-h-11 items-center rounded-full border border-white/15 px-5 text-[15px] font-semibold text-[#f7f8fa] disabled:opacity-50';
const panel = 'mt-8 rounded-2xl border border-white/[0.08] bg-[#0c0e14] p-5 sm:p-8';
const chipOn = 'inline-flex min-h-11 items-center rounded-full bg-[#49eacb] px-4 text-[14px] font-semibold text-black';
const chipOff = 'inline-flex min-h-11 items-center rounded-full border border-white/15 px-4 text-[14px] font-semibold text-[#f7f8fa]';

function ChipPick({ options, value, onChange, suffix, name }) {
  return (
    <div className="mt-2 flex flex-wrap gap-2" data-lock-chips={name}>
      {options.map((opt) => (
        <button
          key={opt}
          type="button"
          data-lock-chip={name}
          aria-pressed={String(value) === String(opt)}
          onClick={() => onChange(String(opt))}
          className={String(value) === String(opt) ? chipOn : chipOff}
        >
          {opt}{suffix ? ` ${suffix}` : ''}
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

async function tipDaa() {
  const response = await fetch('https://api.kaspa.org/info/blockdag');
  if (!response.ok) throw new Error('Kaspa did not return the current DAA score.');
  const body = await response.json();
  const tip = Number(body.virtualDaaScore);
  if (!Number.isSafeInteger(tip)) throw new Error('The network DAA score was not usable.');
  return tip;
}

function remember(lock) {
  try {
    const raw = JSON.parse(localStorage.getItem('covex.lockroom.v1') || '[]');
    const list = Array.isArray(raw) ? raw : [];
    const next = [lock, ...list.filter((item) => item.txId !== lock.txId)].slice(0, 8);
    localStorage.setItem('covex.lockroom.v1', JSON.stringify(next));
  } catch { /* a private browser can still use the lock on this page */ }
}

export default function LockRoom({ kind = 'vault', covenant = null, embedded = false, pageId = '' }) {
  const room = ROOMS[kind] || ROOMS.vault;
  const { address, canSignCovenant, covenantSignReason, prepareWalletWindow, signCovenantDeploy, signCovenantSpend, signMessage, connect } = useWallet();
  const emptyLock = lockIsEmpty(covenant);
  const [counterparty, setCounterparty] = useState('');
  const [days, setDays] = useState('7');
  const [stake, setStake] = useState('1');
  const [payTo, setPayTo] = useState('');
  const [secretInput, setSecretInput] = useState('');
  const [lookup, setLookup] = useState('');
  const [held, setHeld] = useState(null);
  const [partial, setPartial] = useState(null);
  const [shownSecret, setShownSecret] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState('');
  const [pendingSpend, setPendingSpend] = useState(null);
  const [liveTip, setLiveTip] = useState(null);
  const art = ROOM_ART[kind] || ROOM_ART.vault;
  const daaWindow = Number(days);
  const windowBlocks = Number.isInteger(daaWindow) && daaWindow >= 1 && daaWindow <= 365
    ? daaWindow * DAA_PER_DAY
    : null;

  useEffect(() => {
    let stop = false;
    const tick = async () => {
      try {
        const tip = await tipDaa();
        if (!stop) setLiveTip(tip);
      } catch { /* keep the last live score */ }
    };
    tick();
    const id = setInterval(tick, 4000);
    return () => { stop = true; clearInterval(id); };
  }, []);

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
    const { payer, owner } = await readyWallet();
    const stakeKas = parseStake(stake);
    const tip = await tipDaa();
    const preimageHex = kind === 'sealed' ? randomPreimageHex() : '';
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
    const prep = await fetch(apiUrl('/covenant/p2sh/prepare-deploy'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ network: 'mainnet', deployer_addr: payer, stake_kas: stakeKas, redeem: built.redeem }),
    }).then((response) => response.json());
    if (!prep.success) throw new Error(prep.error || 'The lock could not be prepared.');
    const signed = await signCovenantDeploy(prep, {
      signerXonly: prep.signer_xonly || owner,
      intendedRedeemHex: redeemHex,
      deployerAddress: payer,
      stakeSompi: Math.round(stakeKas * 1e8),
    });
    const submitted = await fetch(apiUrl('/covenant/p2sh/submit-deploy'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session_id: prep.session_id, signatures: signed.signatures }),
    }).then((response) => response.json());
    if (!submitted.success) throw new Error(submitted.error || 'The lock was not broadcast.');
    const txId = String(submitted.deploy_tx_id || '').split(':')[0];
    const lock = {
      txId,
      address: submitted.p2sh_address || '',
      redeemHex,
      redeemKind: kindMeta(kind, built.lockDaa).redeemKind,
      lockDaa: built.lockDaa,
      room: kind,
    };
    if (txId) {
      setHeld(lock);
      remember(lock);
    }
    if (preimageHex) setShownSecret(preimageHex);
    if (pageId && txId && typeof signMessage === 'function') {
      try {
        await publishLiveLock({
          covenantId: pageId,
          address: payer,
          signMessage,
          prepareWalletWindow,
          liveLock: liveLockRecord({
            txId,
            address: lock.address,
            redeemHex,
            redeemKind: lock.redeemKind,
          }),
        });
      } catch { /* the new coin is live even if the page update is later */ }
    }
    const where = lock.address ? ` at ${lock.address}` : '';
    const next = !txId
      ? ''
      : kind === 'vault'
        ? ' After the score, open it on this page with this wallet.'
        : kind === 'sealed'
          ? ' Give the secret to the receiver. They open it on this page.'
          : ` The other wallet can open /covenant/${txId}.`;
    setStatus(`Live${where}. It uses DAA ${built.lockDaa}.${next}`);
  }

  async function loadListed() {
    const id = lookup.trim().split('/').pop().split(':')[0].replace(/[^0-9a-f]/gi, '');
    if (!/^[0-9a-f]{64}$/i.test(id)) throw new Error('Paste the transaction id of the lock.');
    const response = await fetch(apiUrl(`/covenants/${id}`));
    if (!response.ok) throw new Error('That lock is not listed yet. Wait a moment and try the same id again.');
    const body = await response.json();
    const row = body.covenant || body;
    if (!row?.redeem_script_hex || !row?.redeem_kind) throw new Error('This record does not include the script, so this page will not spend it.');
    if (!lockMatchesRoom(kind, row.redeem_kind)) throw new Error('That lock is a different kind. Open the page that was made for it.');
    setHeld({
      txId: id,
      address: row.p2sh_address || row.address || '',
      redeemHex: row.redeem_script_hex,
      redeemKind: row.redeem_kind,
      lockDaa: Number(String(row.redeem_kind).split(':')[1]) || 0,
      room: kind,
    });
    setStatus(`Loaded ${id.slice(0, 12)}. Connect the wallet that this step names, then press the action.`);
  }

  async function spend({ branch, destination, preimageHex, approved = false }) {
    const { payer, owner } = await readyWallet();
    const dest = String(destination || payer).trim();
    if (!pageTx || !pageRedeem || !pageKind) throw new Error('Create a lock, or load one by its transaction id.');
    if (!/^kaspa:[a-z0-9]+$/i.test(dest)) throw new Error('The destination must be a kaspa address.');
    if (!approved) {
      setPendingSpend({ branch, destination: dest, preimageHex });
      setStatus('Review this spend, then sign. The script still decides whether Kaspa allows it.');
      return;
    }
    const prep = await fetch(apiUrl('/covenant/p2sh/prepare-spend'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        network: 'mainnet',
        deploy_tx_id: pageTx,
        destination_addr: dest,
        redeem_script_hex: pageRedeem,
        redeem_kind: pageKind,
        branch,
      }),
    }).then((response) => response.json());
    if (!prep.success) throw new Error(prep.error || 'The spend could not be prepared.');
    const roles = Array.isArray(prep.required_signers) ? prep.required_signers : [];
    const named = String(roles[0]?.xonly || prep.signer_xonly || '').toLowerCase();
    if (named && named !== owner) {
      throw new Error('This step belongs to the other wallet. Connect that wallet and press the button again.');
    }
    const signed = await signCovenantSpend(prep.spend_plan, {
      intendedDest: dest,
      signerXonly: owner,
    });
    const signature = signed.signatures?.[0]?.signature_hex;
    if (!signature) throw new Error('The wallet did not return a signature.');
    const submitted = await fetch(apiUrl('/covenant/p2sh/submit-signed'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        session_id: prep.session_id,
        signature_hex: signature,
        signatures: [{ signer_xonly: owner, signature_hex: signature }],
        preimage_hex: preimageHex || undefined,
      }),
    }).then((response) => response.json());
    if (!submitted.success) throw new Error(submitted.error || 'The spend was not broadcast.');
    setPendingSpend(null);
    setStatus(`Broadcast ${submitted.spend_tx_id || submitted.txid || ''}.`);
  }

  async function renew() {
    const { owner } = await readyWallet();
    if (!pageTx || !pageRedeem) throw new Error('Load the switch you armed.');
    const tip = await tipDaa();
    const built = buildMakerRedeem({
      maker: 'switch', ownerXonly: owner, counterparty, days, tipDaa: tip, network: 'mainnet',
    });
    const destination = nextSwitchAddress(owner, built.counterparty, built.lockDaa);
    const nextHex = deadmanRedeemHex(owner, built.counterparty, built.lockDaa);
    const prep = await fetch(apiUrl('/covenant/p2sh/prepare-spend'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        network: 'mainnet',
        deploy_tx_id: pageTx,
        destination_addr: destination,
        redeem_script_hex: pageRedeem,
        redeem_kind: pageKind,
        branch: 'owner',
      }),
    }).then((response) => response.json());
    if (!prep.success) throw new Error(prep.error || 'The restart could not be prepared.');
    const signed = await signCovenantSpend(prep.spend_plan, {
      intendedDest: destination,
      signerXonly: owner,
    });
    const submitted = await fetch(apiUrl('/covenant/p2sh/submit-signed'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        session_id: prep.session_id,
        signature_hex: signed.signatures[0].signature_hex,
        signatures: [{ signer_xonly: owner, signature_hex: signed.signatures[0].signature_hex }],
      }),
    }).then((response) => response.json());
    if (!submitted.success) throw new Error(submitted.error || 'The restart was not broadcast.');
    const txId = String(submitted.spend_tx_id || submitted.txid || '').split(':')[0];
    const lock = {
      txId,
      address: destination,
      redeemHex: nextHex,
      redeemKind: `deadman:${built.lockDaa}`,
      lockDaa: built.lockDaa,
      room: 'switch',
    };
    if (/^[0-9a-f]{64}$/.test(txId)) {
      setHeld(lock);
      remember(lock);
    }
    setStatus(`Window restarted at DAA ${built.lockDaa}. The heir was not paid.`);
  }

  async function startAgreement() {
    const { payer, owner } = await readyWallet();
    const destination = payTo.trim() || payer;
    if (!pageTx || !pageRedeem) throw new Error('Load the agreement first.');
    const prep = await fetch(apiUrl('/covenant/p2sh/prepare-spend'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        network: 'mainnet',
        deploy_tx_id: pageTx,
        destination_addr: destination,
        redeem_script_hex: pageRedeem,
        redeem_kind: pageKind,
        branch: 'close',
      }),
    }).then((response) => response.json());
    if (!prep.success) throw new Error(prep.error || 'The release could not be prepared.');
    const roles = (prep.required_signers || []).map((role) => String(role.xonly || '').toLowerCase());
    if (roles.length && !roles.includes(owner)) throw new Error('Connect one of the two wallets named in this agreement.');
    const signed = await signCovenantSpend(prep.spend_plan, {
      intendedDest: destination,
      signerXonly: owner,
    });
    setPartial({
      sessionId: prep.session_id,
      plan: prep.spend_plan,
      destination,
      roles,
      sigs: [{ signer_xonly: owner, signature_hex: signed.signatures[0].signature_hex }],
    });
    setStatus('First signature is in. Connect the other wallet on this page within 10 minutes and add the second signature.');
  }

  async function addAgreement() {
    const { owner } = await readyWallet();
    if (!partial?.plan) throw new Error('Start the release first.');
    if (partial.sigs.some((sig) => sig.signer_xonly === owner)) throw new Error('This wallet already signed. Connect the other one.');
    if (partial.roles.length && !partial.roles.includes(owner)) throw new Error('This wallet is not named in the agreement.');
    const signed = await signCovenantSpend(partial.plan, {
      intendedDest: partial.destination,
      signerXonly: owner,
    });
    const signatures = [...partial.sigs, { signer_xonly: owner, signature_hex: signed.signatures[0].signature_hex }];
    const submitted = await fetch(apiUrl('/covenant/p2sh/submit-signed'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session_id: partial.sessionId, signatures }),
    }).then((response) => response.json());
    if (!submitted.success) throw new Error(submitted.error || 'The release was not broadcast.');
    setPartial(null);
    setStatus(`Both wallets signed. Broadcast ${submitted.spend_tx_id || submitted.txid || ''}.`);
  }

  async function run(action) {
    setBusy(action);
    setStatus('');
    try {
      if (action === 'create') await createLock();
      else if (action === 'load') await loadListed();
      else if (action === 'open') await spend({ branch: undefined });
      else if (action === 'owner') await spend({ branch: 'owner' });
      else if (action === 'heir') await spend({ branch: 'heir' });
      else if (action === 'renew') await renew();
      else if (action === 'claim') await spend({ branch: 'claim', preimageHex: secretInput.trim() });
      else if (action === 'refund') await spend({ branch: 'refund' });
      else if (action === 'agree') await startAgreement();
      else if (action === 'second') await addAgreement();
      else if (action === 'confirm-spend' && pendingSpend) {
        const next = pendingSpend;
        await spend({ ...next, approved: true });
      }
    } catch (error) {
      setStatus(error?.message || String(error));
    } finally {
      setBusy('');
    }
  }

  return (
    <div className={embedded ? '' : 'relative z-10 min-h-[70vh]'}>
      <div className={`mx-auto max-w-5xl px-4 sm:px-6 ${embedded ? 'py-8' : 'py-12 sm:py-16'}`}>
        {!embedded && (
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

        {!embedded && (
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
        <section className={panel} data-lock-create="1">
          <h2 className="h-page text-white">Lock your amount for your <span className="text-kaspa-green">window</span></h2>
          <p className="mt-2 text-[15px] leading-relaxed text-[#c8c8cc]">Pick how much KAS and how many days. Your wallet funds a script that Kaspa will enforce. This page cannot move it later.</p>
          {needsParty && (
            <label className="mt-5 block text-[13px] font-semibold text-[#f7f8fa]">
              {kind === 'switch' ? 'Heir address' : kind === 'agree' ? 'Second wallet' : kind === 'gift' ? 'Recipient address' : 'Receiver address'}
              <input value={counterparty} onChange={(event) => setCounterparty(event.target.value)} placeholder="kaspa:q..." spellCheck={false} className={field} />
            </label>
          )}
          <div className="mt-6 grid gap-6 lg:grid-cols-2">
            <div>
              <p className="text-[13px] font-semibold text-[#f7f8fa]">Amount (KAS)</p>
              <ChipPick name="amount" options={AMOUNT_CHIPS} value={stake} onChange={setStake} suffix="KAS" />
              <label className="mt-3 block text-[12px] font-semibold text-[#86868b]">
                Custom amount
                <input
                  value={stake}
                  onChange={(event) => setStake(event.target.value)}
                  type="number"
                  min="1"
                  step="0.01"
                  inputMode="decimal"
                  data-lock-amount="1"
                  className={field}
                />
              </label>
            </div>
            <div>
              <p className="text-[13px] font-semibold text-[#f7f8fa]">Window (days)</p>
              <ChipPick name="days" options={DAY_CHIPS} value={days} onChange={setDays} suffix="days" />
              <label className="mt-3 block text-[12px] font-semibold text-[#86868b]">
                Custom days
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
          <div className="mt-6 rounded-2xl border border-[#49eacb]/25 bg-[#10131a] p-4">
            <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-[#49eacb]">What you are locking</p>
            <p className="mt-2 text-[17px] font-semibold text-[#f7f8fa]">
              {stake || '...'} KAS for {days || '...'} {days === '1' ? 'day' : 'days'}
            </p>
            <p className="mt-2 text-[14px] leading-relaxed text-[#c8c8cc]">
              {kind === 'vault'
                ? 'Before the score, Kaspa refuses every spend, including yours. After it, only this wallet can open it.'
                : kind === 'switch'
                  ? 'You can move it any time. If you stay quiet past the score, the heir can take it.'
                  : 'The script names the keys and the score. Kaspa, not this page, decides who can move it.'}
              {windowBlocks ? ` This window is about ${windowBlocks.toLocaleString()} DAA from the tip when you lock.` : ''}
              {liveTip ? ` Kaspa is at DAA ${liveTip.toLocaleString()} right now.` : ''}
            </p>
          </div>
          <button type="button" disabled={!!busy} onClick={() => run('create')} className={`mt-5 ${mint}`}>
            {busy === 'create' ? 'Waiting for the wallet' : 'Create this lock'}
          </button>
          {shownSecret && (
            <p className="mt-4 break-all rounded-2xl border border-[#49eacb]/40 bg-[#10131a] p-4 text-[14px] leading-relaxed text-[#49eacb]">
              Give this secret to the receiver, then close it. It is not saved on this page.
              <span className="mt-2 block font-mono">{shownSecret}</span>
            </p>
          )}
        </section>
        )}

        <section className="mt-6 rounded-2xl border border-white/[0.08] bg-[#0c0e14] p-5 sm:p-8">
          <h2 className="h-page text-white">{(EXISTING[kind] || EXISTING.vault)[0]}</h2>
          <p className="mt-2 text-[15px] leading-relaxed text-[#f7f8fa]">
            {pageTx ? `This page is using ${pageTx}.` : (EXISTING[kind] || EXISTING.vault)[1]}
            {held?.lockDaa ? ` The score in this record is ${held.lockDaa}.` : ''}
          </p>
          {!covenant && (
            <label className="mt-4 block text-[13px] font-semibold text-[#f7f8fa]">
              Transaction id
              <input value={lookup} onChange={(event) => setLookup(event.target.value)} spellCheck={false} className={field} />
            </label>
          )}
          {!covenant && (
            <button type="button" disabled={!!busy} onClick={() => run('load')} className={`mt-4 ${quiet}`}>
              {busy === 'load' ? 'Loading' : 'Load this lock'}
            </button>
          )}

          {pageTx ? (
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
                  <input value={secretInput} onChange={(event) => setSecretInput(event.target.value)} spellCheck={false} className={field} />
                </label>
                <button type="button" disabled={!!busy} onClick={() => run('claim')} className={`self-end ${mint}`}>Open it with the secret</button>
                <button type="button" disabled={!!busy} onClick={() => run('refund')} className={`self-end ${quiet}`}>Take it back</button>
              </>
            )}
            {kind === 'agree' && (
              <>
                <label className="block min-w-[16rem] flex-1 text-[13px] font-semibold text-[#f7f8fa]">
                  Pay the coin to
                  <input value={payTo} onChange={(event) => setPayTo(event.target.value)} placeholder={address || 'kaspa:q...'} spellCheck={false} className={field} />
                </label>
                <button type="button" disabled={!!busy} onClick={() => run('agree')} className={`self-end ${mint}`}>Sign the release</button>
                <button type="button" disabled={!!busy || !partial} onClick={() => run('second')} className={`self-end ${quiet}`}>Add the second signature</button>
                <button type="button" disabled={!!busy} onClick={() => run('refund')} className={`self-end ${quiet}`}>Take it back after the score</button>
              </>
            )}
          </div>
          ) : null}
          {pendingSpend ? (
            <div className="mt-5 rounded-2xl border border-[#49eacb]/30 bg-[#10131a] p-4" data-lock-receipt="1">
              <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-[#49eacb]">Review</p>
              <p className="mt-2 text-[17px] font-semibold text-[#f7f8fa]">Sign a spend to your wallet</p>
              <p className="mt-2 break-all font-mono text-[13px] leading-relaxed text-[#c8c8cc]">{pendingSpend.destination}</p>
              <p className="mt-2 text-[14px] leading-relaxed text-[#c8c8cc]">The script still decides whether Kaspa allows this spend. Your wallet signs it. The key never leaves that wallet.</p>
              <div className="mt-4 flex flex-wrap gap-2">
                <button type="button" disabled={!!busy} onClick={() => run('confirm-spend')} className={mint}>
                  {busy === 'confirm-spend' ? 'Waiting for the wallet' : 'Review in your wallet'}
                </button>
                <button type="button" disabled={!!busy} onClick={() => { setPendingSpend(null); setStatus(''); }} className={quiet}>
                  Back
                </button>
              </div>
            </div>
          ) : null}
          {status && <p className="mt-4 text-[15px] leading-relaxed text-[#f7f8fa]">{status}</p>}
        </section>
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
