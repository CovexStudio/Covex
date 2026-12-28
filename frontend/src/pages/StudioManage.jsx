// /studio/manage: a creator's own events. Two general tools, for any event:
// 1. Close and withdraw: spend one of your event's coins through any entry its covenant has,
//    with the arguments and outputs you choose. The covenant on Kaspa decides whether the spend is
//    allowed; Covex checks it on the engine first and Covex Wallet signs it. Nothing is built for
// a particular event: entries, arguments and state come from your compiled contracts.
// Below the events: "Other open coins" lists coins this wallet opened on Covex tables that are not
// Studio events (the old chess tables), and spends them through the entries the table's covenant has.
// 2. On Explore: the wallet that published an event can take it off Explore, and put
//    it back, with one Covex Wallet message signature. No funds move. The server allows the hide only
//    while nobody else has put KAS into the event. Its page and Details stay up at its own link so
//    every coin can still settle, refund and claim.
import { addressHint } from '../lib/addressHint.js';
import { useSpendApproval } from '../lib/useSpendApproval.js';
import { SpendFeedback } from '../components/SpendApproval.jsx';
import { boundedApproval } from '../lib/signingRequest.js';
import { submitCovenantSpend } from '../lib/submitCovenantSpend.js';
import { useCallback, useEffect, useLayoutEffect, useMemo, useState, useRef } from 'react';
import { Link } from 'react-router-dom';
import { useWallet } from '../components/WalletContext';
import { ChainId } from '../components/ChainId.jsx';
import { apiUrl } from '../lib/apiBase.js';
import { listProjects, getProject, getInstancesFull, getCoin, hideCheck, setOnExplore, coverUrl } from '../lib/platform/api.js';
import { childSompi, observedBalance } from '../lib/platform/childCoins.js';
import { contractOf, planInput, planOutput, typeText } from '../lib/platform/covenantKit.js';
import { kasToSompi, lockOf, argsFrom, makeQueue, fetchJson, utcDate, listState, defaultExit, checkBody, CHECK_ONLY_NOTE } from '../lib/platform/manageHelpers.js';

// One queue for every background read on this page, so a creator with many events does not hit 429s.
const queueRead = makeQueue(2);
const queue = task => queueRead(() => boundedApproval(task, 18000, 'Reading the event timed out.'));
import { planFunding, reviewSpend } from '../lib/platform/spendIntent.js';
import { cleanPlan, keylessRequest, walletRequest, kas, feeFor, MIN_CHANGE_SOMPI } from '../lib/platform/txSign.js';
import { p2pkSpkHex } from '../lib/platform/codec.js';
import { addressFromScriptHex } from '../wallet/core/txReview.js';
import { outputScriptForAddress } from '../lib/redeemer/spendSighash.js';
import { xonlyOfAddress } from '../lib/claim/claimModel.js';
import { eventPath } from '../lib/platform/creatorEvents.js';
import { openedByMe, tableContract, openingCoin } from '../lib/tableCoins.js';
import './deployOnKaspa.css';
import './studioManage.css';

const openDrawer = () => window.dispatchEvent(new CustomEvent('covex:open-wallet-drawer'));

/** Wallet card: who signs, the address and the signing key, each on one row with its own Copy. */
function WalletCard() {
  const { address, walletMeta, wallets, activeWalletId, disconnect } = useWallet();
  const meta = wallets?.find((w) => w.id === activeWalletId) || walletMeta;
  const name = meta?.name || 'Covex Wallet';
  const key = address ? xonlyOfAddress(address) : '';
  const switchAccount = () => {
    Promise.resolve(typeof disconnect === 'function' ? disconnect() : null).catch(() => null).finally(() => setTimeout(openDrawer, 200));
  };
  return (
    <section className="me-card me-wallet" data-testid="connected-account" data-state={address ? 'connected' : 'none'} aria-labelledby="me-wallet-title">
      {!address ? (
        <>
          <h2 className="me-card-title" id="me-wallet-title">Wallet</h2>
          <p className="me-text">Connect the wallet you used to publish your events.</p>
          <div className="me-actions"><button type="button" className="me-btn me-btn-primary" onClick={openDrawer}>Connect Covex Wallet</button></div>
        </>
      ) : (
        <details className="me-wallet-details">
          <summary id="me-wallet-title">Signing with {name} <code dir="ltr"><span className="sr-only">Address </span>{addressHint(address)}</code></summary>
          <dl className="me-ids">
            <div className="me-id"><dt>Address</dt><dd><ChainId value={address} kind="address" /></dd></div>
            {key ? <div className="me-id" data-testid="connected-account-key"><dt>Public signing key</dt><dd><ChainId value={key} kind="pubkey" /></dd></div> : null}
          </dl>
          <div className="me-wallet-foot">
            <button type="button" className="me-btn me-btn-ghost" onClick={switchAccount} data-testid="connected-account-switch">Switch wallet or account</button>
            <p className="me-help">Covex Wallet keeps several wallets. Pick one under Wallets in its Settings tab, then connect again here.</p>
          </div>
        </details>
      )}
    </section>
  );
}

/** The event's cover, whole and never cropped. Shows a quiet Covex tile when the event has no passed cover. */
function CoverThumb({ project }) {
  const src = coverUrl(project);
  const [bad, setBad] = useState(false);
  return (
    <span className="me-thumb" aria-hidden="true">
      {src && !bad ? <img src={src} alt="" loading="lazy" decoding="async" onError={() => setBad(true)} /> : <span className="me-thumb-empty">Covex</span>}
    </span>
  );
}

function EmptyState({ title, text, children }) {
  return (
    <div className="me-empty" data-testid="manage-empty">
      <p className="me-empty-title">{title}</p>
      {text ? <p className="me-empty-text">{text}</p> : null}
      {children ? <div className="me-actions me-empty-actions">{children}</div> : null}
    </div>
  );
}

// A refresh from a completed spend can overtake an earlier dashboard read.
// Stop scheduling work for superseded reads. Never treat a failed read as zero.
function useCoinRead(read) {
  const request = useRef(0);
  const [snapshot, setSnapshot] = useState(null);
  const load = useCallback(async () => {
    const version = ++request.current;
    const current = () => version === request.current;
    try {
      const result = await read(current);
      if (current()) setSnapshot(result);
    } catch {
      if (current()) setSnapshot({ rows: [], incomplete: true });
    }
  }, [read]);
  useEffect(() => {
    load();
    return () => { request.current++; };
  }, [load]);
  return [snapshot, load];
}

function ReadWarning({ load }) {
  return <p role="alert" className="me-text">Some coins could not be checked. The list may be incomplete.{' '}
    <button type="button" className="me-btn me-btn-ghost" onClick={load}>Retry coin check</button>
  </p>;
}

/** Every coin of a project that is unspent right now, with its contract and redeem. */
async function liveCoins(project, inst, current) {
  const ids = [...new Set([...(inst || []).map((i) => i.covenant_id), ...((project.record?.roots || []).map((r) => r.covenant_id))].filter(Boolean))];
  const rows = [];
  let incomplete = ids.length > 60;
  for (const cid of ids.slice(0, 60)) {
    if (!current()) break;
    const r = await queue(() => getCoin(cid)).catch(() => { incomplete = true; return null; });
    const c = r?.coin;
    if (!c?.address || !c?.redeem_hex || !current()) continue;
    const utxos = await queue(() => fetchJson(apiUrl(`/address/${encodeURIComponent(c.address)}/utxos`), { headers: { accept: 'application/json' }, cache: 'no-store' })).catch(() => null);
    if (!Array.isArray(utxos)) { incomplete = true; continue; }
    const hit = utxos.find((u) => String(u?.outpoint?.transactionId) === c.txid && Number(u?.outpoint?.index ?? 0) === Number(c.index || 0));
    if (!hit) continue;
    rows.push({ covenant_id: cid, contract: c.contract, txid: c.txid, index: Number(c.index || 0), value: String(hit.utxoEntry?.amount ?? c.value ?? 0), daa_score: String(hit.utxoEntry?.blockDaaScore ?? 0), redeem_hex: c.redeem_hex, address: c.address });
  }
  return { rows, incomplete };
}

export function SpendForm({ project, coin, me, wallet, onDone, contract: given = null }) {
  const contract = useMemo(() => given || contractOf(project.compiled[coin.contract], coin.contract), [given, project, coin.contract]);
  const names = Object.keys(contract.entries);
  // The obvious exit (close, cancel, withdraw) when there is one; otherwise nothing is chosen for the person.
  const [entry, setEntry] = useState(() => defaultExit(Object.keys(contract.entries)));
  const [form, setForm] = useState({});
  const [budget, setBudget] = useState('40');
  const [outs, setOuts] = useState(() => [{ to: 'me', kas: BigInt(coin.value) > 2000000n ? kas(BigInt(coin.value) - 2000000n).split(' ')[0] : '' }]);
  const identity = [me.address, wallet.activeWalletId, wallet.appNetwork, wallet.networkMismatch?.wallet, coin.txid, coin.index].join('/');
  const state = useSpendApproval(identity, wallet);
  const previousOutputs = useRef([]);
  useLayoutEffect(() => { previousOutputs.current = []; }, [identity, entry]);
  const e = contract.entries[entry];

  const build = useCallback(() => {
    if (!/^\d+$/.test(budget) || !Number.isSafeInteger(Number(budget))) throw new Error('Use a whole number for the compute budget.');
    const args = argsFrom(e, form);
    for (const p of e.params) {
      const raw = String(form[p.name] ?? '').trim();
      // Keep integers as decimal strings up to the encoder. Preserve the case
      // and whitespace of a string argument rather than treating it as hex.
      if (p.type.kind === 'int') args[p.name] = raw;
      if (p.type.kind === 'string') args[p.name] = String(form[p.name] ?? '');
      if (p.type.kind === 'bool' && !['true', 'false', '1', '0'].includes(raw)) throw new Error(`Enter true or false for ${p.name}.`);
    }
    const input = planInput(contract, coin, entry, args, { budget: Number(budget), signer: me.xonly });
    const outputs = outs.map((o, index) => {
      const to = o.to.trim();
      if (!to) throw new Error(`Enter a recipient for output ${index + 1} or choose me.`);
      const spk = /^kaspa:/i.test(to) ? outputScriptForAddress(to).scriptHex : lockOf(to, me.xonly);
      if (!addressFromScriptHex(spk)) throw new Error(`Output ${index + 1} needs a valid mainnet Schnorr key or script hash address.`);
      const amount = kasToSompi(o.kas);
      if (!amount) throw new Error(`Output ${index + 1} needs a positive KAS amount.`);
      return planOutput(spk, amount);
    });
    return cleanPlan({ inputs: [input], outputs, entry }, me.xonly);
  }, [e, form, contract, coin, entry, budget, outs, me.xonly]);

  const run = kind => state.run(kind, async ({ signal, wait, review, commit, progress }) => {
    const send = kind === 'send';
    if (!e) throw new Error('Choose an entry first.');
    const plan = build();
    const funding = await wait('Checking the funding amount', () => planFunding(plan, me.address, me.xonly, signal));
    const excess = funding.fee - feeFor(plan, funding.coins.length);
    if (excess >= MIN_CHANGE_SOMPI) {
      throw new Error(`The network fee includes ${kas(excess)} of unallocated value. Add that amount to an output or return it to your wallet before signing.`);
    }
    const keyless = !funding.coins.length && !plan.inputs.some(i => i.sig_slots.length);
    const req = keyless ? keylessRequest(plan, funding, me.xonly) : walletRequest(plan, funding, me.xonly, { project: project.record?.name || '', ...(send ? {} : { note: CHECK_ONLY_NOTE }) });
    if (!keyless && !req.needsWallet) throw new Error('This spend needs another signer. Open Co-sign.');
    const proof = await wait('Checking the original input locks and balances', () =>
      reviewSpend({ plan, funding, request:req, address:me.address, xonly:me.xonly }, { signal }));
    const summary = proof.summary;
    const action = keyless ? (send ? 'Submit' : 'Check') : (send ? 'Sign and submit' : 'Sign for check');
    const purpose = keyless
      ? (send ? 'Submitting spends the coin without a wallet signature.' : 'The engine will check this spend without signing or sending.')
      : (send ? 'After wallet approval Covex will submit this spend.' : 'Only the engine will check this signature. Nothing will be sent to Kaspa.');
    // Compare explicit recipients only. Keep no signatures, automatic change or
    // history from another account, network, coin or contract entry.
    signal.throwIfAborted();
    const outputs = summary.rows.slice(0, plan.outputs.length);
    const amountChanges = outputs.flatMap(({ spk, sompi, n }, index) => {
      const prior = previousOutputs.current[index];
      return prior?.spk === spk && prior.sompi !== sompi ? [{ n, before: prior.sompi, after: sompi }] : [];
    });
    previousOutputs.current = outputs.map(({ spk, sompi }) => ({ spk, sompi }));
    await review({
      ...summary, amountChanges,
      walletInputs: funding.fromWallet + funding.change,
      toWallet: summary.rows.filter(row => row.spk === p2pkSpkHex(me.xonly)).reduce((n, row) => n + row.sompi, 0n),
    }, action, me.address, `The ${entry} entry spends ${kas(coin.value)} from ${coin.contract || 'the contract'}. ${purpose}`);
    await wait('Rechecking the selected coins', proof.recheck);
    const signed = req.needsWallet ? await wait('Review and approve in Covex Wallet', () =>
      wallet.signTransactionInputs(req.txJsonString, req.options.signInputs, { covexReview: req.options.covexReview }, signal), 185000) : null;
    progress('Verifying the signed spend');
    if (signed) await wait('Checking the coins after signing', proof.recheck);
    const built = proof.finish(signed);
    const body = send ? built : checkBody(built);
    if (send) commit('Submitting to Kaspa. Keep this page open.');
    else progress('Checking the spend without submitting');
    const reply = await submitCovenantSpend(body, { signal, accountAddress:keyless ? undefined : me.address });
    const txid = send ? reply.txid : '';
    if (send && onDone) Promise.resolve().then(onDone).catch(() => {});
    return { txid, message: send ? 'Kaspa accepted the transaction. Confirmation is pending.' : 'The engine accepted this spend. Nothing was sent. Review again to submit it.' };
  });

  return (
    <div className="dk-card" data-manage-spend={coin.covenant_id}>
      <fieldset className="cv-spend-form" disabled={!!state.busy || !!state.txid} style={{ minWidth: 0 }}>
        <label className="dk-line">Entry{' '}
          <select value={entry} onChange={(ev) => { setEntry(ev.target.value); setForm({}); }}>
            {entry === '' ? <option value="">Choose an entry</option> : null}
            {names.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
        {e ? e.params.map((p) => (
          <label key={p.name} className="dk-line">{p.name} ({typeText(p.type)}){' '}
            {p.type.kind === 'sig' ? <span className="dk-note">signed by your wallet</span> : <input value={form[p.name] ?? ''} onChange={(ev) => setForm((f) => ({ ...f, [p.name]: ev.target.value }))} />}
          </label>
        )) : null}
        <label className="dk-line">Compute budget <input inputMode="numeric" value={budget} onChange={(ev) => setBudget(ev.target.value)} /></label>
        <p className="dk-line">Use me for your wallet, a mainnet address, a 32 byte key or a script public key in hex.</p>
        {outs.map((o, i) => (
          <div key={i} className="dk-row">
            <label>Recipient {i + 1}<input aria-label={`Output ${i + 1} goes to`} value={o.to} onChange={(ev) => setOuts((xs) => xs.map((x, j) => (j === i ? { ...x, to: ev.target.value } : x)))} /></label>
            <label>Amount in KAS<input inputMode="decimal" aria-label={`Output ${i + 1} KAS`} value={o.kas} onChange={(ev) => setOuts((xs) => xs.map((x, j) => (j === i ? { ...x, kas: ev.target.value } : x)))} /></label>
            {outs.length > 1 ? <button type="button" className="cs-btn cs-btn-ghost" onClick={() => setOuts((xs) => xs.filter((_, j) => j !== i))}>Remove</button> : null}
          </div>
        ))}
        <div className="dk-choice">
          <button type="button" className="cs-btn cs-btn-ghost" onClick={() => setOuts((xs) => [...xs, { to: 'me', kas: '0' }])}>Add output</button>
          <button type="button" className="cs-btn cs-btn-ghost" disabled={!!state.busy || !e} onClick={() => run('check')}>Check, nothing is sent</button>
          <button type="button" className="cs-btn cs-btn-solid dk-primary" disabled={!!state.busy || !e} onClick={() => run('send')}>Sign and send</button>
        </div>
      </fieldset>
      <SpendFeedback flow={state} retry={run} reconnect={openDrawer} />
    </div>
  );
}

/**
 * take the event off Explore or put it back. Shown only to the wallet that published it.
 * The server decides whether a hide is allowed (nobody else has put KAS in) and checks the signature.
 */
function ExploreControl({ project, me, wallet, onChange, holdsKas }) {
  const [checked, setCheck] = useState(null);

  const hidden = project.creator_hidden_now === true;
  const mine = !!me.xonly && project.owner_xonly === me.xonly;
  // The check belongs to one event, record and state; an older answer is never shown for a newer one.
  const key = project.id + ':' + (project.digest || '') + ':' + (hidden ? 'off' : 'on');
  useEffect(() => {
    if (!mine || hidden || project.listed_now === false || holdsKas === false) return undefined;
    let live = true;
    queue(() => hideCheck(project.id)).then((c) => { if (live) setCheck({ ...c, key }); }).catch(() => { if (live) setCheck({ can_hide: false, reason: 'Covex could not check this event right now. Try again in a minute.', key }); });
    return () => { live = false; };
  }, [mine, hidden, key, project.id, project.listed_now, holdsKas]);
  const check = checked && checked.key === key ? checked : null;
  const state = useSpendApproval([me.address, key, wallet.activeWalletId, wallet.appNetwork, wallet.networkMismatch?.wallet].join('/'), wallet);
  if (!mine) return null;
  const sign = wallet?.signClaimMessage || wallet?.signMessage;
  const act = onExplore => state.run(onExplore ? 'show' : 'hide', async ({ signal, wait, fetchImpl, commit }) => {
    if (typeof sign !== 'function') throw new Error('Connect the Covex Wallet that published this event.');
    const signMessage = async message => {
      const sig = await wait('Sign the message in Covex Wallet. No KAS moves', () => sign(message, null, signal), 185000);
      commit('Saving listing changes');
      return sig;
    };
    const p = await wait('Requesting listing change', () => setOnExplore({ project, onExplore, address: me.address, signMessage, isCurrent: () => !signal.aborted }, { fetchImpl, signal }), 210000);
    onChange(p);
    return { message: onExplore ? 'Back on Explore.' : 'Taken off Explore. Its page still opens at its own link.' };
  });
  return (
    <div className="dk-explore" data-testid="manage-explore">
      {hidden ? (
        <>
          <p className="dk-note">You took this event off Explore. Its page still opens at its own link, and every coin can still settle, refund and claim.</p>
          <div className="dk-choice"><button type="button" className="cs-btn cs-btn-solid dk-primary" disabled={state.busy} onClick={() => act(true)} data-testid="manage-show">Put back on Explore</button></div>
        </>
      ) : project.listed_now === false || holdsKas === false ? null : check === null ? (
        <p className="dk-note">Checking who has put KAS into this event</p>
      ) : check.can_hide ? (
        <>
          <p className="dk-note">Only this wallet has put KAS into this event, so you can take it off Explore. Its page stays open at its own link and you can put it back any time. If somebody else puts KAS in later, it is back on Explore by itself.</p>
          <div className="dk-choice"><button type="button" className="cs-btn cs-btn-solid dk-primary" disabled={state.busy} onClick={() => act(false)} data-testid="manage-hide">Take off Explore</button></div>
        </>
      ) : (
        <p className="dk-note" data-testid="manage-hide-refused">{check.reason || 'This event stays on Explore.'}</p>
      )}
      <SpendFeedback flow={state} retry={action => act(action === 'show')} reconnect={openDrawer} />
    </div>
  );
}

function EventBlock({ id, first, me, wallet }) {
  const [open, setOpen] = useState('');
  const read = useCallback(async current => {
    const p = await queue(() => getProject(id));
    if (!current()) return;
    if (!p || p.id !== id) throw new Error('Could not match this event.');
    // Read the same snapshot for locked value and spendable coins.
    const got = await queue(() => getInstancesFull(p.id));
    if (!current()) return;
    const available = await liveCoins(p, got.instances, current);
    const locked = observedBalance(got, p);
    return {
      ...available, project: p, locked,
      child: locked === null ? null : childSompi(got),
      incomplete: available.incomplete || locked === null,
    };
  }, [id]);
  const [snapshot, load] = useCoinRead(read);
  const project = snapshot?.project || first;
  const coins = snapshot?.rows;
  const locked = !snapshot ? null : snapshot.locked ?? false;
  const holdsKas = coins?.length || locked > 0n ? true : !snapshot || snapshot.incomplete ? null : false;
  if (!project) return <li className="me-event me-reading">{snapshot?.incomplete ? <ReadWarning load={load} /> : 'Reading the event'}</li>;
  const state = listState(project, holdsKas);
  return (
    <li className="me-event" data-testid="manage-event">
      <div className="me-event-head">
        <CoverThumb project={project} />
        <div className="me-event-title">
          <h3 className="me-event-name" data-title-plain>{project.record?.name || 'Event'}</h3>
          <p className="me-event-state" data-testid="manage-event-state">{state}</p>
          <Link className="me-link me-event-open" to={eventPath(project.id)}>Event page</Link>
        </div>
        <div className="me-event-locked" data-testid="manage-event-locked">
          <span className="me-k">Value locked</span>
          <span className="me-v" title={snapshot?.child > 0n ? `Includes ${kas(snapshot.child)} in child outputs` : undefined}>
            {locked === null ? 'Reading' : locked === false ? 'Balance unavailable' : kas(locked)}
          </span>
        </div>
      </div>
      <details className="me-record">
        <summary>Event details</summary>
        <dl className="dk-facts" data-testid="manage-event-facts">
          <div className="dk-fact"><dt>Event id</dt><dd><ChainId value={project.id} /></dd></div>
          <div className="dk-fact"><dt>On Explore</dt><dd data-testid="manage-list-state">{state}</dd></div>
          <div className="dk-fact"><dt>Published</dt><dd>{utcDate(project.created_at) || 'Not known'}</dd></div>
          {Number(project.revision) > 1 && project.updated_at ? <div className="dk-fact"><dt>Last update</dt><dd>{utcDate(project.updated_at)}</dd></div> : null}
        </dl>
      </details>
      <ExploreControl project={project} me={me} wallet={wallet} holdsKas={holdsKas} onChange={load} />
      {snapshot?.incomplete && <ReadWarning load={load} />}
      {!coins ? <p className="dk-line">Reading its coins on Kaspa</p> : coins.length === 0 ? !snapshot.incomplete && (
        <p className="dk-line">{holdsKas ? 'This event holds KAS, but no coin is available to withdraw here.' : 'No coin of this event holds KAS right now.'}</p>
      ) : (
        <ul className="dk-mine">
          {coins.map((c) => (
            <li key={c.covenant_id}>
              <dl className="dk-facts">
                <div className="dk-fact"><dt>{c.contract}</dt><dd>{kas(BigInt(c.value))}</dd></div>
                <div className="dk-fact"><dt>Covenant id</dt><dd><ChainId value={c.covenant_id} /></dd></div>
              </dl>
              {open === c.covenant_id ? <SpendForm key={c.txid + ':' + c.index} project={project} coin={c} me={me} wallet={wallet} onDone={load} /> : (
                <div className="dk-choice"><button type="button" className="cs-btn cs-btn-solid dk-primary" onClick={() => setOpen(c.covenant_id)}>Close and withdraw</button></div>
              )}
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

/** Coins this wallet opened at a Covex table (chess openings) that nobody joined, spendable by the table's own entries. */
function OtherOpenCoins({ me, wallet }) {
  const [open, setOpen] = useState('');
  const read = useCallback(async current => {
    const body = await queue(() => fetchJson(apiUrl('/events/templates'), { headers: { accept: 'application/json' }, cache: 'no-store' }));
    if (!Array.isArray(body?.templates)) throw new Error('Could not read the open tables.');
    const mine = openedByMe(body, me.xonly);
    let incomplete = false;
    const out = [];
    const families = {};
    for (const m of mine) {
      if (!current()) break;
      if (!families[m.template_hash]) {
        const f = await queue(() => fetchJson(apiUrl(`/chess/table/${m.template_hash}`), { headers: { accept: 'application/json' }, cache: 'no-store' })).catch(() => null);
        families[m.template_hash] = f?.family?.open ? tableContract(f.family.open) : null;
      }
      if (!families[m.template_hash] || !current()) { incomplete = true; continue; }
      const utxos = await queue(() => fetchJson(apiUrl(`/address/${encodeURIComponent(m.coin.address)}/utxos`), { headers: { accept: 'application/json' }, cache: 'no-store' })).catch(() => null);
      if (!Array.isArray(utxos)) { incomplete = true; continue; }
      const hit = utxos.find((u) => String(u?.outpoint?.transactionId) === m.coin.tx_id && Number(u?.outpoint?.index ?? 0) === Number(m.coin.index || 0));
      if (!hit) continue;
      out.push({ ...m, contract: families[m.template_hash], coin: openingCoin(m, hit) });
    }
    return { rows:out, incomplete };
  }, [me.xonly]);
  const [snapshot, load] = useCoinRead(read);
  if (!snapshot) return <p className="me-text me-reading">Reading the open coins of this wallet</p>;
  const { rows, incomplete } = snapshot;
  if (rows.length === 0 && incomplete) return <ReadWarning load={load} />;
  if (rows.length === 0) return <p className="me-text">No open table coins for this wallet.</p>;
  return (
    <ul className="dk-mine me-coins" data-testid="manage-open-coins">
      <li className="me-text">These tables have no second player. Cancelling spends the opening coin through the covenant’s cancel entry and pays this wallet.</li>
      {incomplete && <li><ReadWarning load={load} /></li>}
      {rows.map((r) => (
        <li key={r.covenant_id}>
          <dl className="dk-facts">
            <div className="dk-fact"><dt>{r.title}</dt><dd>{kas(BigInt(r.coin.value))}</dd></div>
            <div className="dk-fact"><dt>Covenant id</dt><dd><ChainId value={r.covenant_id} /></dd></div>
            <div className="dk-fact"><dt>State</dt><dd>Opened by this wallet, nobody has joined</dd></div>
          </dl>
          {open === r.covenant_id ? <SpendForm key={r.coin.txid + ':' + r.coin.index} project={{ record: { name: r.title } }} contract={r.contract} coin={r.coin} me={me} wallet={wallet} onDone={load} /> : (
            <div className="dk-choice"><button type="button" className="cs-btn cs-btn-solid dk-primary" onClick={() => setOpen(r.covenant_id)}>Cancel and take it back</button></div>
          )}
        </li>
      ))}
    </ul>
  );
}

export default function StudioManage() {
  const wallet = useWallet();
  const address = wallet?.address || '';
  const mismatch = Boolean(wallet.networkMismatch);
  return <ManagedEvents key={[wallet.activeWalletId, wallet.appNetwork, address, mismatch].join('/')}
    address={address} wallet={wallet} mismatch={mismatch} />;
}

function ManagedEvents({ address, wallet, mismatch }) {
  const me = useMemo(() => ({ address, xonly: address ? xonlyOfAddress(address) : '' }), [address]);
  const [list, setList] = useState(null);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let alive = true;
    if (!address || mismatch) return;
    queue(() => listProjects({ owner: address })).then((ps) => {
      if (alive) setList([...ps].sort((a, b) => Number(b.created_at || 0) - Number(a.created_at || 0)));
    }).catch(() => { if (alive) setList(false); });
    return () => { alive = false; };
  }, [address, mismatch, attempt]);
  return (
    <main className="dk-page me-page" data-testid="studio-manage">
      <div className="dk-wrap me-wrap">
        <header className="me-hero">
          <h1 className="me-h1" data-title-plain>My events</h1>
          <details className="me-how" data-testid="manage-how">
            <summary>How this works</summary>
            <div className="me-how-body">
              <p>Review events published with this wallet. Each covenant determines who may spend its coins and under what conditions.</p>
              <p>You can take an event off Explore while nobody else has put KAS into it, and put it back any time. Its page stays open at its own link.</p>
              <p>Kaspa checks every spend against your covenant. Other people's KAS only moves the way your covenant lets it.</p>
            </div>
          </details>
        </header>

        <WalletCard />

        {address && mismatch && <p role="alert">Switch to the mainnet account that published your events.</p>}
        {address && !mismatch && <>
          <section className="me-list" aria-labelledby="me-events-title" data-testid="manage-events">
            <div className="me-card-head">
              <h2 className="sr-only" id="me-events-title">Your events</h2>
              {Array.isArray(list) && list.length > 1 ? <span className="me-card-meta">{list.length} events</span> : null}
            </div>
            {list === null ? <p role="status" className="me-text me-reading">Reading your events</p> : list === false ? (
              <p role="alert">Could not read your events. <button className="me-btn me-btn-ghost" onClick={() => {setList(null);retry(n => n + 1);}}>Retry</button></p>
            ) : list.length === 0 ? (
              <EmptyState title="No events listed" text="Events published with this wallet will appear here.">
                <Link className="me-btn me-btn-primary" to="/build">Build an event</Link>
                <Link className="me-btn me-btn-ghost" to="/studio">Open Studio</Link>
              </EmptyState>
            ) : (
              <ul className="me-events">{list.map((p) => <EventBlock key={p.id} id={p.id} first={p} me={me} wallet={wallet} />)}</ul>
            )}
          </section>

          <section className="me-card" aria-labelledby="me-coins-title" data-testid="manage-table-coins">
            <div className="me-card-head">
              <h2 className="me-card-title" id="me-coins-title" data-title-plain>Open table coins</h2>
            </div>
            <OtherOpenCoins key={address} me={me} wallet={wallet} />
          </section>
        </>}
      </div>
    </main>
  );
}
