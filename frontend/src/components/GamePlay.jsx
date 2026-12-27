import { participantTag } from '../lib/activityLibrary.js';
// GamePlay.jsx - play a covenant game coin with your own Covex Wallet.
//
// Every button: the backend builds the unsigned version 1 transaction, your wallet shows and
// signs it, the server engine replays the signed transaction (check only), and only then a
// Send button appears. The script decides every outcome; this page only shows it.
import { walletSignEntries } from '../lib/p2shSignInputs.js';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useWallet } from './WalletContext';
import { schnorrXonlyHexFromAddress } from '../lib/multiparty/kaspaAddress.js';
import {
  GAME_FUNDING_INPUTS, GAME_CREATE_SIGNING, CREATE_WAIT_REASON, NETWORK_FEE_SOMPI, FEE_COIN_MIN_SOMPI, SPLIT_MIN_CHANGE_SOMPI, estimateSpendFee, createFeeSompi, fetchWalletCoins, pickCoin, fundingFor, genesisRequest, genesisBroadcastBody,
  spendRequest, spendBroadcastBody, plainBroadcastBody, planNeedsSignature, postJson, verdictOf,
  ticBoard, ticSpendRequest, ticToMove, needsOwnCoin, planJoinCoins, splitRequest, splitBroadcastBody,
  eventDepositBody, depositCoin, usdToCents, usdToPips, kasToUnits, RECEIPT_VALUE_SOMPI,
} from '../lib/gamePlay.js';
import { afterRaffleGenesis, loadCommitSecret, randomHex32, tagCommitSecretTx } from '../lib/commitReveal.js';
import DrawReveal, { useDrawReveal } from './startBoards/DrawReveal.jsx';
import { drawResult } from '../lib/startBoard.js';
import { kasText, shortId } from '../lib/covenantGames.js';
import { ChainId } from './ChainId.jsx';
import { SpendFeedback } from './SpendApproval.jsx';
import { eventStepBody, availableSteps, stepNeedsFeeCoin, loadReceipts, saveReceipt, markReceiptSubmitted, stepNeedsReceipt, readReceipt } from '../lib/eventSteps.js';
import EventRoundImport from './EventRoundImport.jsx';
import { eventActionProof } from '../lib/eventActionProof.js';
import { verifyEventRound } from '../lib/eventRound.js';
import { requestJson } from '../lib/submitCovenantSpend.js';
import { apiUrl } from '../lib/apiBase';
import { keyHex } from '../lib/keyHex.js';
import { postUntilOnChain, receiptPath, syncSavedReceipts } from '../lib/receiptSync.js';
import { mergeCoinsOrThrow } from '../lib/coinMerge.js';

// a wallet action button is never dead when no wallet is connected; it opens the Covex Wallet drawer.
const openWalletDrawer = () => { if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('covex:open-wallet-drawer')); };

const WAIT_REASON = 'Joining and moving add your own coin for the network fee. This turns on once the server engine has replayed a signed join; until then the button waits.';

function txIdOf(body) {
  const b = body || {};
  return String(b.transaction_id || b.transactionId || b.tx_id || b.txid || b.submitted_tx_id || '');
}

/** One action at a time: build, sign, engine check, then Send on the player's tap. */
export function useGameRunner({ autoSend = false } = {}) {
  const wallet = useWallet();
  const identity = [wallet.activeWalletId, wallet.address, wallet.network, wallet.appNetwork, !!wallet.networkMismatch].join('|');
  const currentIdentity = useRef(identity);
  useLayoutEffect(() => { currentIdentity.current = identity; }, [identity]);
  const [stage, setStage] = useState('idle');
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState(null);
  const [retry, setRetry] = useState(null);
  const [uncertainTx, setUncertainTx] = useState(null);
  const current = useRef(null);
  const showError = useCallback((error, owner) => {
    setStage('error');
    if (error?.outcomeUnknown && /^[a-f0-9]{64}$/i.test(error.txid)) {
      setRetry(null);
      setUncertainTx({ txid: error.txid, owner });
      setMessage('This transaction may already have been sent. Check confirmation before taking another action.');
      return;
    }
    setMessage(String(error?.message || error));
  }, []);

  const stop = useCallback((reason) => {
    const active = current.current;
    if (!active || active.sent) return;
    current.current = null;
    clearTimeout(active.timer);
    active.controller.abort(new Error(reason));
    setPending(null);
    setRetry(null);
    setStage('error');
    setMessage(reason);
  }, []);
  useEffect(() => {
    if (current.current?.identity !== identity) stop('Wallet changed. Review the action again.');
    setRetry(null);
  }, [identity, stop]);
  useEffect(() => () => {
    const active = current.current;
    current.current = null;
    if (active) {
      clearTimeout(active.timer);
      if (!active.sent) active.controller.abort();
    }
  }, []);
  const cancel = useCallback(() => stop('Cancelled. No game transaction was sent.'), [stop]);

  const sendNow = useCallback(async (p) => {
    if (!p || current.current !== p || p.sent) return;
    if (p.identity !== currentIdentity.current || Date.now() >= p.deadline) {
      stop('Review expired or wallet changed. Build the transaction again.');
      return;
    }
    p.sent = true;
    p.sending = true;
    clearTimeout(p.timer);
    setPending(null);
    setStage('sending');
    setMessage(`${p.label}. Submitting to Kaspa`);
    try {
      const reply = await p.send(() => {
        if (current.current !== p || p.identity !== currentIdentity.current || Date.now() >= p.deadline) {
          throw new Error('Review expired or wallet changed. Build the transaction again.');
        }
      });
      const id = txIdOf(reply.body);
      if (!reply.ok || reply.body?.submitted !== true || reply.body?.accepted !== true || !/^[0-9a-f]{64}$/i.test(id)) {
        throw new Error(reply.body?.reason || reply.body?.error || 'No reliable submission result. Check your wallet before retrying.');
      }
      // Indexing is separate from network acceptance. A slow observer must
      // never convert a successful send into either a retry or a frozen page.
      p.sending = false;
      if (current.current === p) {
        setStage('sent');
        setMessage(`${p.label}. Accepted by the node, transaction ${shortId(id)}. Waiting for confirmation.`);
      }
      try {
        await p.after?.(id);
        if (current.current === p) await p.next?.(id);
      } catch {
        if (current.current === p) setMessage(`Transaction ${shortId(id)} was accepted. The index has not caught up. Refresh to check it before taking another action.`);
      }
    } catch (e) {
      if (current.current !== p) return;
      showError(e, p.identity);
    } finally { if (current.current === p) current.current = null; }
  }, [stop, showError]);
  const run = useCallback(async (label, build) => {
    if ((current.current && !current.current.sent) || current.current?.sending) return;
    setUncertainTx(null);
    if (wallet.networkMismatch || (wallet.appNetwork && wallet.appNetwork !== 'mainnet')) {
      setStage('error');
      setMessage('Switch your wallet and Covex to Kaspa mainnet first.');
      return;
    }
    const p = { identity, controller: new AbortController(), deadline: Date.now() + 180000 };
    current.current = p;
    const active = () => {
      if (current.current !== p || identity !== currentIdentity.current || Date.now() >= p.deadline) {
        throw new Error('Review expired or wallet changed. Build the transaction again.');
      }
    };
    p.timer = setTimeout(() => stop('This request expired. Review the action again.'), 180000);
    setPending(null);
    setRetry(null);
    setMessage(`${label}. Preparing the transaction`);
    setStage('building');
    try {
      const signing = () => { active(); p.signing = true; setStage('signing'); setMessage(`${label}. Review and sign in your wallet`); };
      signing.signal = p.controller.signal;
      const out = await build({
        signing,
        checking: () => { active(); p.signing = false; setStage('checking'); setMessage(`${label}. Checking the signed transaction`); },
      });
      active();
      const v = verdictOf(out.reply);
      if (!v.accepted) throw new Error(v.reason);
      Object.assign(p, { label: out.label || label, send: out.send, after: out.after, next: out.next });
      if (autoSend) { await sendNow(p); return; }
      setPending(p);
      setStage('ready');
      setMessage(`${p.label}. Engine check passed. Tap Send to submit.`);
    } catch (e) {
      if (current.current !== p) return;
      current.current = null;
      clearTimeout(p.timer);
      showError(e, p.identity);
      if (p.signing && !e?.outcomeUnknown && identity === currentIdentity.current) setRetry({ label, build });
    }
  }, [autoSend, sendNow, identity, stop, showError, wallet.appNetwork, wallet.networkMismatch]);
  const send = useCallback(() => sendNow(pending), [pending, sendNow]);
  const say = useCallback((st, msg) => { setStage(st); setMessage(msg); }, []);
  const cancellable = ['building', 'signing', 'checking', 'ready'].includes(stage);
  return { stage, message, uncertainId: uncertainTx?.owner === identity ? uncertainTx.txid : '',
    busy: cancellable || stage === 'sending' || stage === 'waiting', ready: stage === 'ready', run, send, say,
    cancel: cancellable ? cancel : null, retry: retry ? () => run(retry.label, retry.build) : null };
}

// The status check is read-only. It never grants permission to sign, resend,
// register a game or advance the board. Those still need their own evidence.
export function GameRunMessage({ runner }) {
  return <>
    <p>{runner.message}</p>
    {runner.uncertainId && <SpendFeedback flow={{ txid: runner.uncertainId }} />}
  </>;
}

function RunnerStatus({ runner }) {
  if (runner.stage === 'idle') return null;
  return (
    <div className={`cg-run cg-run-${runner.stage}`} role={runner.stage === 'error' ? 'alert' : 'status'} aria-live="polite">
      <GameRunMessage runner={runner} />
      {runner.cancel ? <button type="button" className="cg-btn cg-btn-ghost" onClick={runner.cancel}>Cancel</button> : null}
      {runner.retry ? <button type="button" className="cg-btn cg-btn-solid" onClick={runner.retry}>Retry Sign</button> : null}
      {runner.ready ? <button type="button" className="cg-btn cg-btn-solid cg-btn-wide" onClick={runner.send}>Send</button> : null}
    </div>
  );
}

function useMe() {
  const w = useWallet();
  const xonly = useMemo(() => {
    try { return w.address ? schnorrXonlyHexFromAddress(w.address) : ''; } catch { return ''; }
  }, [w.address]);
  return { ...w, xonly };
}

/** The ctor the /instances route takes: the request's named map. prep.ctor is the compiled argument array for price events (a 422). */
export function ctorMapOf(body, prep) {
  const isMap = (v) => v && typeof v === 'object' && !Array.isArray(v);
  if (isMap(body?.ctor)) return { ctor: body.ctor };
  if (isMap(prep?.ctor)) return { ctor: prep.ctor };
  return {};
}

/** Register a new instance; the node may not show the coin unspent for a few seconds (409), so retry. */
export async function registerInstance(kind, payload, { tries = 12, waitMs = 2500, post = postJson, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  let last = null;
  for (let i = 0; i < tries; i += 1) {
    last = await post(`/events/templates/${kind}/instances`, payload);
    if (last.ok || last.status !== 409) return last;
    await sleep(waitMs);
  }
  return last;
}

/** Sign + check + send for a create; the server builds the covenant, the wallet funds it. */
export function CommitSecretBackup({ commitHex = '', txId = '' }) {
  const [shown, setShown] = useState(false);
  const [copied, setCopied] = useState(false);
  const secret = useMemo(() => loadCommitSecret({ commitHex, txId }), [commitHex, txId]);
  if (!secret) return null;
  const copy = async () => {
    try { await navigator.clipboard?.writeText(secret); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch {}
  };
  return (
    <div className="cg-note" role="region" aria-label="Reveal secret backup" style={{ borderColor: 'rgba(73, 234, 203, 0.35)' }}>
      <p className="cg-note-title">Save your reveal secret</p>
      <p className="cg-fine">
        Stored in this browser only. You need it to reveal and draw who moves first once someone joins: losing it forfeits the match to the joiner automatically after the reveal window.
      </p>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
        <button type="button" className="cg-btn cg-btn-ghost" onClick={copy}>{copied ? 'Copied' : 'Copy secret'}</button>
        <button type="button" className="cg-btn cg-btn-ghost" onClick={() => setShown((v) => !v)}>{shown ? 'Hide secret' : 'Show secret'}</button>
      </div>
      {shown ? <p className="cg-mono" style={{ marginTop: 8, wordBreak: 'break-all', fontSize: 11 }}>{secret}</p> : null}
    </div>
  );
}

export function CreateSign({ kind, path, gameTitle, body, stakeSompi, commitHex = '', listingId = '' }) {
  const me = useMe();
  const runner = useGameRunner();
  const start = () => runner.run('Create', async ({ signing, checking }) => {
    if (!GAME_CREATE_SIGNING) throw new Error(CREATE_WAIT_REASON);
    if (!me.address || !me.xonly) throw new Error('Connect Covex Wallet first.');
    const coins = await fetchWalletCoins(me.address, me.xonly);
    let netFee = NETWORK_FEE_SOMPI;
    let coin = pickCoin(coins, BigInt(stakeSompi) + BigInt(netFee));
    if (!coin) await mergeCoinsOrThrow(me, coins, BigInt(stakeSompi) + BigInt(netFee), { what: 'Creating this game' });
    let funding = fundingFor(coin, stakeSompi, me.xonly, netFee);
    const ask = (f) => postJson(path || `/events/templates/${kind}/prepare-create`, { ...body, ...(listingId ? { listing_id_hex: listingId } : {}), funding: f });
    let r = await ask(funding);
    if (!r.ok || !r.body?.success) throw new Error(r.body?.error || 'The server did not build this covenant.');
    // v9: a start that spends the event listing coin is larger; build it again with the fee it needs.
    const need = createFeeSompi(r.body);
    if (need > netFee) {
      netFee = need;
      coin = pickCoin(coins, BigInt(stakeSompi) + BigInt(netFee));
      if (!coin) await mergeCoinsOrThrow(me, coins, BigInt(stakeSompi) + BigInt(netFee), { what: 'Creating this game' });
      funding = fundingFor(coin, stakeSompi, me.xonly, netFee);
      r = await ask(funding);
      if (!r.ok || !r.body?.success) throw new Error(r.body?.error || 'The server did not build this covenant.');
    }
    if (r.body.genesis_value_sompi != null && Number(r.body.genesis_value_sompi) !== Number(stakeSompi)) throw new Error('The game value changed while building. Build it again.');
    const prep = { ...r.body, funding };
    const req = genesisRequest(prep, coin, me.xonly, { game: gameTitle });
    signing();
    const signed = await me.signTransactionInputs(req.txJsonString, [0], { covexReview: req.options.covexReview }, signing.signal);
    checking();
    const check = genesisBroadcastBody(req.txJsonString, signed, { checkOnly: true, address: me.address, listingScript: req.listingScript });
    const reply = await postJson('/covenant/broadcast', check, undefined, { accountAddress: me.address });
    return {
      reply,
      send: () => postJson('/covenant/broadcast', { ...check, check_only: undefined }, undefined, { accountAddress: me.address }),
      after: async (txid) => {
        if (!txid) return;
        if (commitHex) tagCommitSecretTx(commitHex, txid);
        await registerInstance(kind, { genesis_tx_id: txid, outpoint_index: 0, redeem_hex: prep.redeem_hex, value_sompi: Number(stakeSompi), ...ctorMapOf(body, prep), ...(prep.listing_id_hex ? { listing_id_hex: prep.listing_id_hex } : {}) });
        await afterRaffleGenesis({ kind, txid, commitHex });
      },
    };
  });
  return (
    <div className="cg-play-actions">
      <button type="button" className="cg-btn cg-btn-solid cg-btn-wide" onClick={me.address ? start : openWalletDrawer} disabled={runner.busy || !GAME_CREATE_SIGNING}>
        {me.address ? 'Sign with your wallet' : 'Connect Covex Wallet to sign'}
      </button>
      {commitHex ? <CommitSecretBackup commitHex={commitHex} /> : null}
      {!GAME_CREATE_SIGNING ? <p className="cg-fine">{CREATE_WAIT_REASON}</p> : null}
      <p className="cg-fine">Your wallet shows the game, the amount kept in the covenant, the listed fee and the network fee before you sign. The server engine checks the signed transaction before you can send it.</p>
      <RunnerStatus runner={runner} />
    </div>
  );
}

/** Spend the game coin: prepare route, own coin if needed, wallet, engine check, send. */
function useTicAction(row, me, runner, entryClosed) {
  return useCallback((entry, label, opts = {}) => runner.run(label, async ({ signing, checking }) => {
    // Built-in join is retired. Even an alternate template must first return
    // an unsigned join plan before any fee-bearing wallet preparation.
    if (entry === 'join' && entryClosed) throw new Error('New joins are closed for this match.');
    const spec = ticSpendRequest(row, entry, { xonly: me.xonly, cell: opts.cell, secret: opts.secret, joinerSalt: opts.joinerSalt });
    const r = await postJson(`/events/templates/tic_match/${spec.path}`, spec.body);
    if (!r.ok || !r.body?.success) throw new Error(r.body?.message || r.body?.error || 'The server did not build this step.');
    const plan = r.body;
    const proof = entry === 'join' ? null :
      await eventActionProof('tic_match', row, spec.body, plan, {signal:signing.signal, xonly:me.xonly});
    let joinCoins = null;
    if (entry === 'join') {
      if (!GAME_FUNDING_INPUTS) throw new Error(WAIT_REASON);
      if (!me.address || !me.xonly) throw new Error('Connect Covex Wallet first.');
      const one = Number(row.state.amount) * 1000000;
      const jc = planJoinCoins(await fetchWalletCoins(me.address, me.xonly), one);
      if (!jc.ready) {
        if (!jc.split) throw new Error(`Joining needs one coin of at least ${kasText(Number(jc.need))} in your wallet: the amount, the network fee and change of at least 0.2 KAS.`);
        // Step 1 of 2: the wallet sends exactly the match amount back to itself, so the join has its exact coin.
        const sreq = splitRequest(jc.split, one, me.xonly, { game: 'Tic tac toe' });
        signing();
        const signed = await me.signTransactionInputs(sreq.txJsonString, [0], { covexReview: sreq.options.covexReview }, signing.signal);
        checking();
        const check = splitBroadcastBody(sreq.txJsonString, signed, { checkOnly: true, address: me.address });
        return {
          label: `Step 1 of 2, a coin of exactly ${kasText(one)} to your own wallet`,
          reply: await postJson('/covenant/broadcast', check, undefined, { accountAddress: me.address }),
          send: () => postJson('/covenant/broadcast', { ...check, check_only: undefined }, undefined, { accountAddress: me.address }),
          next: () => opts.afterSplit?.(one),
        };
      }
      joinCoins = [jc.exact, jc.fee];
    }
    let check;
    let accountAddress;
    if (!planNeedsSignature(plan) && !needsOwnCoin(entry)) {
      check = plainBroadcastBody(plan, { checkOnly: true });
    } else {
      if (!me.address || !me.xonly) throw new Error('Connect Covex Wallet first.');
      let coins = [];
      if (needsOwnCoin(entry)) {
        if (!GAME_FUNDING_INPUTS) throw new Error(WAIT_REASON);
        const mine = await fetchWalletCoins(me.address, me.xonly);
        if (entry === 'join') {
          coins = joinCoins.map(previous => {
            const found = mine.find(c => c.txid === previous.txid && c.index === previous.index && c.amount === previous.amount && c.daa === previous.daa);
            if (!found) throw new Error('Your selected coins changed. Refresh the wallet and review this match again.');
            return found;
          });
        } else {
          const feeNeed = estimateSpendFee(plan, { extraInputs: 1 });
          const fee = pickCoin(mine, FEE_COIN_MIN_SOMPI) || pickCoin(mine, feeNeed + SPLIT_MIN_CHANGE_SOMPI) || pickCoin(mine, feeNeed);
          if (!fee) await mergeCoinsOrThrow(me, mine, BigInt(feeNeed) + BigInt(SPLIT_MIN_CHANGE_SOMPI), { what: 'The network fee' });
          coins = [fee];
        }
      }
      const req = spendRequest(plan, { coins, xonly: me.xonly, coinCovenantId: row.covenant_id, coinDaaScore: proof?.score, game: 'Tic tac toe' });
      await proof?.recheck();
      signing();
      const idx = walletSignEntries(req.options.signInputs);
      const signed = await me.signTransactionInputs(req.txJsonString, idx, { covexReview: req.options.covexReview }, signing.signal);
      checking();
      await proof?.recheck();
      accountAddress = me.address;
      check = spendBroadcastBody(plan, signed, { txJsonString: req.txJsonString, xonly: me.xonly, address: me.address, checkOnly: true });
    }
    if (!planNeedsSignature(plan) && !needsOwnCoin(entry)) checking();
    const reply = await postJson('/covenant/broadcast', check, undefined, { accountAddress });
    const succ = plan.outputs?.[0]?.covenant ? plan.outputs[0] : null;
    return {
      reply,
      send: async active => {
        await proof?.recheck();
        active();
        return postJson('/covenant/broadcast', { ...check, check_only: undefined }, undefined, { accountAddress });
      },
      after: (txid) => (txid && succ ? postJson(`/events/templates/tic_match/instances/${row.covenant_id}/observe`, { tx_id: txid, index: 0, redeem_hex: succ.redeem_hex, value_sompi: Number(succ.value_sompi) }) : Promise.resolve()),
    };
  }), [row, me, runner, entryClosed]);
}

const EVENT_PHASE = { 0: 'Open for deposits', 1: 'Deposits closed, waiting for the price round', 2: 'A price round is proposed', 3: 'Final. Anyone can send each payout the script fixes.', 4: 'No round came in time. Each deposit goes back.' };
const GUESS_PHASE = { 0: 'Open for guesses', 1: 'Guesses closed, waiting for the price round', 2: 'The price is in. The closest guess is being found.', 3: 'Paid. Receipts go back to their owners.' };
const PIPS_PHASE = { 0: 'Open for guesses', 1: 'Guesses closed, waiting for the price round', 2: 'A price round is proposed', 3: 'The price is final. Next the closest guess is marked, by anyone.', 4: 'Paid. Receipts go back to their owners.', 5: 'Refunds open. Each guess goes back.' };

const usdOf = (e8) => (Number(e8) / 1e8).toLocaleString('en-US', { maximumFractionDigits: 4 });
/** pool_event: the four range names from the listing's three prices. */
export function poolNames(cv) {
  const [a, b, c] = [cv?.t1_e8, cv?.t2_e8, cv?.t3_e8].map(usdOf);
  return [`below $${a}`, `$${a} to below $${b}`, `$${b} to below $${c}`, `$${c} or higher`];
}

/** A live price_event, pool_event or guess_cent coin: the totals from the chain state and a deposit form. */
export function EventDepositPanel({ kind, title, row, daa, entryClosed = !!row?.kind }) {
  const effectiveKind = row?.kind || kind;
  const me = useMe();
  const runner = useGameRunner();
  const st = row?.state || {};
  const cv = row?.ctor_values || {};
  const isPips = effectiveKind === 'guess_pips';
  const isPool = effectiveKind === 'pool_event';
  const isPrice = effectiveKind === 'price_event' || isPool;
  const names = isPool ? poolNames(row?.ctor_values) : null;
  const [side, setSide] = useState(0);
  const [guess, setGuess] = useState('');
  const [amount, setAmount] = useState('1');
  const phase = Number(st.phase);
  const fixedUnits = isPips && cv.stake != null ? Number(cv.stake) : null;
  const unit = (u) => kasText(Number(u || 0) * 1000000);
  const deposit = () => runner.run(isPrice ? 'Deposit' : 'Guess', async ({ signing, checking }) => {
    if (entryClosed) throw new Error('New deposits are closed for this event.');
    if (!GAME_FUNDING_INPUTS) throw new Error(WAIT_REASON);
    if (!me.address || !me.xonly) throw new Error('Connect Covex Wallet first.');
    const units = fixedUnits != null ? fixedUnits : kasToUnits(amount);
    if (units == null || units < 100 || units > 10000000) throw new Error('The amount is 1 to 100,000 KAS, in steps of 0.01.');
    let choice = side;
    if (!isPrice) {
      choice = isPips ? usdToPips(guess) : usdToCents(guess);
      if (choice == null) throw new Error(isPips ? 'Enter the KAS price in US dollars to 0.0001, such as 0.0315.' : 'Enter the KAS price in US dollars, such as 0.12.');
    }
    const { coin, need } = depositCoin(await fetchWalletCoins(me.address, me.xonly), units);
    if (!coin) throw new Error(`Your wallet needs one coin of exactly ${kasText(Number(need))}, or of at least ${kasText(Number(need) + 20000000)}: the amount, the 0.5 KAS receipt and the network fee.`);
    const r = await postJson(`/events/templates/${effectiveKind}/prepare-deposit`, eventDepositBody(row, { choice, units, xonly: me.xonly }));
    if (!r.ok || !r.body?.success) throw new Error(r.body?.error || 'The server did not build this deposit.');
    const plan = r.body;
    const req = spendRequest(plan, { coins: [coin], xonly: me.xonly, coinCovenantId: row.covenant_id, game: title });
    signing();
    const signed = await me.signTransactionInputs(req.txJsonString, walletSignEntries(req.options.signInputs), { covexReview: req.options.covexReview }, signing.signal);
    checking();
    const check = spendBroadcastBody(plan, signed, { txJsonString: req.txJsonString, xonly: me.xonly, address: me.address, checkOnly: true });
    const succ = plan.outputs?.[0];
    return {
      reply: await postJson('/covenant/broadcast', check, undefined, { accountAddress: me.address }),
      send: () => postJson('/covenant/broadcast', { ...check, check_only: undefined }, undefined, { accountAddress: me.address }),
      after: async (txid) => {
        if (!txid) return;
        const rc = plan.outputs?.[1];
        if (rc?.redeem_hex) {
          const rec = { tx_id: txid, index: 1, value_sompi: Number(rc.value_sompi), redeem_hex: rc.redeem_hex };
          saveReceipt({ network: 'mainnet', participant: participantTag(me.xonly), kind: effectiveKind, covenant_id: row.covenant_id, ...rec });
          // The server takes a receipt only once its coin is unspent on chain, a few seconds after
          // broadcast; one early POST got 409 and the keeper never saw the receipt.
          postUntilOnChain(receiptPath(effectiveKind, row.covenant_id), rec).catch(() => {});
        }
        setReceiptsSeen((n) => n + 1);
        if (succ?.redeem_hex) postUntilOnChain(`/events/templates/${effectiveKind}/instances/${row.covenant_id}/observe`, { tx_id: txid, index: 0, redeem_hex: succ.redeem_hex, value_sompi: Number(succ.value_sompi) }).catch(() => {});
      },
    };
  });
  const [receiptsSeen, setReceiptsSeen] = useState(0);
  // Receipts this browser saved but the server does not list (lost to the early POST) are sent again.
  useEffect(() => {
    if (!row?.covenant_id) return;
    syncSavedReceipts(effectiveKind, row).catch(() => {});
  }, [effectiveKind, row?.covenant_id, (row?.receipts || []).length, receiptsSeen]);
  const receipts = useMemo(() => {
    const merged = new Map();
    const add = (r, local) => {
      if (!r?.tx_id || !r.redeem_hex) return;
      const submitted = local && /^[a-f0-9]{64}$/i.test(r.submitted_tx_id) ? r.submitted_tx_id : '';
      merged.set(`${r.tx_id}:${Number(r.index ?? 1)}`, { ...r, submitted_tx_id: submitted });
    };
    for (const r of row?.receipts || []) add(r, false);
    if (row?.covenant_id) for (const r of loadReceipts(row.covenant_id)) add(r, true);
    return [...merged.values()];
  }, [row?.covenant_id, row?.receipts, receiptsSeen]);
  return (
    <section className="cg-play" aria-label="This event">
      <div className="cg-play-head">
        <p className="cg-note-title">{phase === 0 && entryClosed ? 'New deposits are closed' : (isPips ? PIPS_PHASE : isPrice ? EVENT_PHASE : GUESS_PHASE)[phase] || 'Finished'}</p>
        <p className="cg-fine">
          {isPool
            ? names.map((nm, i) => `${nm}: ${unit(st[`p${i}`])}`).join(', ') + `, ${Number(st.n || 0)} deposits`
            : isPrice
            ? `Higher side ${unit(st.total_h)} from ${Number(st.n_h || 0)}, lower side ${unit(st.total_b)} from ${Number(st.n_b || 0)}`
            : isPips && fixedUnits != null
            ? `Pool ${unit(st.pool)}, ${unit(fixedUnits)} per guess`
            : `Pool ${unit(st.pool)}`}, Event value {kasText(Number(row.current_coin?.value_sompi || 0))} kept in the covenant.
        </p>
        <p className="cg-fine cg-id-line"><ChainId value={row.covenant_id} kind="id" /></p>
      </div>
      {phase === 0 && entryClosed ? (
        <p className="cg-fine">This older event accepts no new funds. Existing deposits can still settle or be refunded under the event rules.</p>
      ) : phase === 0 ? (
        <div className="cg-form">
          {isPool ? (
            <fieldset className="cg-field">
              <legend className="cg-label">Your range (KAS price in USD when the round settles)</legend>
              <div className="cg-seg" role="radiogroup">
                {names.map((nm, i) => (
                  <button key={nm} type="button" role="radio" aria-checked={side === i} className={`cg-btn ${side === i ? 'cg-btn-solid' : 'cg-btn-ghost'}`} onClick={() => setSide(i)}>{nm}</button>
                ))}
              </div>
            </fieldset>
          ) : isPrice ? (
            <fieldset className="cg-field">
              <legend className="cg-label">Your side</legend>
              <div className="cg-seg" role="radiogroup">
                <button type="button" role="radio" aria-checked={side === 0} className={`cg-btn ${side === 0 ? 'cg-btn-solid' : 'cg-btn-ghost'}`} onClick={() => setSide(0)}>At the line or higher</button>
                <button type="button" role="radio" aria-checked={side === 1} className={`cg-btn ${side === 1 ? 'cg-btn-solid' : 'cg-btn-ghost'}`} onClick={() => setSide(1)}>Below the line</button>
              </div>
            </fieldset>
          ) : (
            <label className="cg-field">
              <span className="cg-label">{isPips ? 'Your guess, KAS price in USD (to 0.0001)' : 'Your guess, KAS price in USD'}</span>
              <input className="cg-input" inputMode="decimal" placeholder={isPips ? '0.0315' : '0.12'} value={guess} onChange={(e) => setGuess(e.target.value)} />
            </label>
          )}
          {isPips && fixedUnits != null ? (
            <p className="cg-fine">Pool deposit: <b>{unit(fixedUnits)}</b> per guess (fixed by this pool).</p>
          ) : (
            <label className="cg-field">
              <span className="cg-label">Amount in KAS (1 to 100,000 KAS)</span>
              <input className="cg-input" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
            </label>
          )}
          <p className="cg-fine">Your wallet also places a {kasText(RECEIPT_VALUE_SOMPI)} receipt coin under the covenant; it comes back with your payout. The script alone decides who is paid.</p>
          <button type="button" className="cg-btn cg-btn-solid cg-btn-wide" disabled={runner.busy || !GAME_FUNDING_INPUTS} onClick={me.address ? deposit : openWalletDrawer}>
            {me.address ? (isPrice ? 'Sign the deposit with your wallet' : 'Sign the guess with your wallet') : 'Connect Covex Wallet to take part'}
          </button>
        </div>
      ) : null}
      <EventSteps kind={effectiveKind} title={title} row={row} daa={daa} me={me} runner={runner} receipts={receipts} onReceiptSpent={() => setReceiptsSeen((n) => n + 1)} />
      <RunnerStatus runner={runner} />
    </section>
  );
}

const STEP_LABEL = {
  price_event: { close: 'Close deposits', propose: 'Propose the signed price round', finalize: 'Make the result final', to_refund: 'Open refunds (no round came in time)', pay: 'Send payout' },
  pool_event: { close: 'Close deposits', propose: 'Propose the signed price round', finalize: 'Make the result final', to_refund: 'Open refunds (no round came in time)', pay: 'Send payout' },
  guess_cent: { seal: 'Close guesses', attest: 'Bring in the signed price round', improve: 'Mark as the closest guess', finalize: 'Pay the closest guess', release: 'Return the receipt coin', return_seed: 'Return the opening coin to the creator', sweep: 'Send the fee to the creator fee vault' },
  guess_pips: { seal: 'Close guesses', propose: 'Propose the signed price round', finalize: 'Make the result final', to_refund: 'Open refunds (no round came in time)', no_winner: 'Open refunds (no guess recorded)', improve: 'Mark as the closest guess', pay: 'Pay the closest guess', release: 'Return receipt / refund', return_seed: 'Return the opening coin to the creator' },
};

async function getJson(path) {
  const res = await fetch(apiUrl(path), { headers: { accept: 'application/json' }, cache: 'no-store' });
  return res.json().catch(() => null);
}

/** Build one event step from the chain row, sign only when the plan has a slot or a fee input, check, then Send. */
function useEventStep(kind, title, row, me, runner, onReceiptSpent, daa, context) {
  const latest = useRef(null);
  useLayoutEffect(() => {
    latest.current = { context, daa };
    return () => { latest.current = null; };
  }, [context, daa]);
  return useCallback((entry, label, opts = {}) => runner.run(label, async ({ signing, checking }) => {
    let round;
    const roundStep = entry === 'propose' || entry === 'attest';
    const assertCurrent = () => {
      signing.signal.throwIfAborted();
      if (latest.current?.context !== context || !availableSteps(kind, row, latest.current.daa).includes(entry)) {
        throw new Error('The event changed. Check the latest output and review this step again.');
      }
    };
    if (roundStep) {
      assertCurrent();
      let evidence = opts.round;
      if (!Object.hasOwn(opts, 'round')) {
        const cv = row.ctor_values || {};
        const path = `/koracle/kas-usd/first-at-or-after?ts=${Number(cv.resolve_ts)}&window=${Number(cv.resolve_window)}`;
        const response = await requestJson(path, { cache: 'no-store', headers: { accept: 'application/json' } },
          { timeoutMs: 15000, signal: signing.signal }).catch(() => null);
        const q = response?.ok ? response.body : null;
        if (!q || q.ok === false) throw new Error('Archive unavailable. You can import a signed round for this event.');
        if (!q.round || q.in_window === false) throw new Error('No signed price round is archived inside this event window yet.');
        evidence = q.round;
      }
      assertCurrent();
      round = verifyEventRound(kind, row, evidence, latest.current.daa).round;
    }
    const body = eventStepBody(kind, row, entry, { receipt: opts.receipt, round });
    const r = await postJson(`/events/templates/${kind}/prepare-move`, body);
    if (!r.ok || !r.body?.success) throw new Error(r.body?.error || 'The server did not build this step.');
    assertCurrent();
    const plan = r.body;
    const proof = await eventActionProof(kind, row, body, plan, {signal:signing.signal});
    assertCurrent();
    let check;
    let accountAddress;
    if (stepNeedsFeeCoin(kind, entry, row) || planNeedsSignature(plan)) {
      if (!me.address || !me.xonly) throw new Error('This step needs a small coin from your wallet for the network fee. Connect it first.');
      const coins = [];
      if (stepNeedsFeeCoin(kind, entry, row)) {
        const feeCoins = await fetchWalletCoins(me.address, me.xonly);
        assertCurrent();
        const feeNeed = estimateSpendFee(plan, { extraInputs: 1 });
        const fee = pickCoin(feeCoins, FEE_COIN_MIN_SOMPI) || pickCoin(feeCoins, feeNeed + SPLIT_MIN_CHANGE_SOMPI) || pickCoin(feeCoins, feeNeed);
        if (!fee) await mergeCoinsOrThrow(me, feeCoins, BigInt(feeNeed) + BigInt(SPLIT_MIN_CHANGE_SOMPI), { what: 'The network fee' });
        coins.push(fee);
      }
      const req = spendRequest(plan, { coins, xonly: me.xonly, coinCovenantId: row.covenant_id, coinDaaScore: proof.score, game: title });
      await proof.recheck();
      assertCurrent();
      signing();
      const signed = await me.signTransactionInputs(req.txJsonString, walletSignEntries(req.options.signInputs), { covexReview: req.options.covexReview }, signing.signal);
      assertCurrent();
      checking();
      await proof.recheck();
      assertCurrent();
      accountAddress = me.address;
      check = spendBroadcastBody(plan, signed, { txJsonString: req.txJsonString, xonly: me.xonly, address: me.address, checkOnly: true });
    } else {
      checking();
      check = plainBroadcastBody(plan, { checkOnly: true });
    }
    const succ = plan.outputs?.[0]?.covenant && plan.outputs[0].redeem_hex ? plan.outputs[0] : null;
    const reply = await postJson('/covenant/broadcast', check, undefined, { accountAddress });
    assertCurrent();
    return {
      reply,
      send: async active => {
        assertCurrent();
        await proof.recheck();
        active();
        assertCurrent();
        return postJson('/covenant/broadcast', { ...check, check_only: undefined }, undefined, { accountAddress });
      },
      after: async (txid) => {
        if (opts.receipt && markReceiptSubmitted(opts.receipt, txid)) onReceiptSpent?.();
        if (txid && succ) await postJson(`/events/templates/${kind}/instances/${row.covenant_id}/observe`, { tx_id: txid, index: 0, redeem_hex: succ.redeem_hex, value_sompi: Number(succ.value_sompi) });
      },
    };
  }), [kind, title, row, me, runner, onReceiptSpent, context]);
}

/** The creator fee withdraw or close (signed by the creator key; withdraw keeps at least 0.1 percent). */
function useOwnerClaim(path, body, title, me, runner, row) {
  return useCallback(() => runner.run('Owner fee claim', async ({ signing, checking }) => {
    if (!me.address || !me.xonly) throw new Error('Connect the owner wallet first.');
    const r = await postJson(path, typeof body === 'function' ? await body() : body);
    if (!r.ok || !r.body?.success) throw new Error(r.body?.error || 'The server did not build the owner claim.');
    const plan = r.body;
    const req = spendRequest(plan, { coins: [], xonly: me.xonly, coinCovenantId: row?.covenant_id, game: title });
    signing();
    const signed = await me.signTransactionInputs(req.txJsonString, walletSignEntries(req.options.signInputs), { covexReview: req.options.covexReview }, signing.signal);
    checking();
    const check = spendBroadcastBody(plan, signed, { txJsonString: req.txJsonString, xonly: me.xonly, address: me.address, checkOnly: true });
    const succ = row && plan.outputs?.[0]?.redeem_hex ? plan.outputs[0] : null;
    return {
      reply: await postJson('/covenant/broadcast', check, undefined, { accountAddress: me.address }),
      send: () => postJson('/covenant/broadcast', { ...check, check_only: undefined }, undefined, { accountAddress: me.address }),
      after: (txid) => (txid && succ ? postJson(`/events/templates/${row.kind || ''}/instances/${row.covenant_id}/observe`, { tx_id: txid, index: 0, redeem_hex: succ.redeem_hex, value_sompi: Number(succ.value_sompi) }) : Promise.resolve()),
    };
  }), [path, body, title, me, runner, row]);
}

/** Every step after the deposits: keeper steps anyone may send, payouts per receipt, and the owner fee claim. */
function EventSteps({ kind, title, row, daa, me, runner, receipts, onReceiptSpent }) {
  // An imported observation belongs to one event output and one proposal state.
  const context = JSON.stringify([kind, row?.covenant_id, row?.current_coin, row?.state, row?.ctor_values, row?.redeem_hex]);
  const step = useEventStep(kind, title, row, me, runner, onReceiptSpent, daa, context);
  const st = row?.state || {};
  const cv = row?.ctor_values || {};
  const isPool = kind === 'pool_event';
  const isPrice = kind === 'price_event' || isPool;
  const claimBody = useMemo(() => {
    const coin = row?.current_coin || {};
    return { covenant_id: row?.covenant_id, coin_tx_id: coin.tx_id, coin_index: Number(coin.index || 0), coin_value_sompi: Number(coin.value_sompi), redeem_hex: row?.redeem_hex, owner_pk: me.xonly };
  }, [row, me.xonly]);
  const ownerClaim = useOwnerClaim(`/events/templates/${kind}/prepare-owner-claim`, claimBody, title, me, runner, { ...row, kind });
  if (!row?.ctor_values) return null;
  const steps = availableSteps(kind, row, daa);
  const phase = Number(st.phase);
  const isOwner = !!me.xonly && keyHex(cv.init_owner) === keyHex(me.xonly);
  const label = (e) => STEP_LABEL[kind][e] || e;
  const describe = (r, entry) => {
    try {
      const rc = readReceipt(r.redeem_hex);
      const action = eventStepBody(kind, row, entry, {receipt:r});
      const net = action.outputs[0].value_sompi;
      const choice = isPool ? poolNames(cv)[rc.choice] || 'range'
        : isPrice ? (rc.choice === 0 ? 'higher side' : 'lower side')
        : kind === 'guess_pips' ? `guess $${(rc.choice / 10000).toFixed(4)} USD` : `guess $${(rc.choice / 100).toFixed(2)} USD`;
      return `${choice}, ${kasText(rc.amount * 1000000)}. Net payout ${kasText(net)} including the ${kasText(action.receipt.value_sompi)} receipt, after the ${kasText(NETWORK_FEE_SOMPI)} network fee.`;
    } catch { return ''; }
  };
  const closer = (r) => {
    try {
      const rc = readReceipt(r.redeem_hex);
      return Number(st.best_set) !== 1 || Math.abs(rc.choice - Number(st.settled)) < Number(st.best_distance);
    } catch { return false; }
  };
  const single = steps.filter((e) => !stepNeedsReceipt(kind, e));
  const roundEntry = single.find(e => e === 'propose' || e === 'attest');
  const perReceipt = steps.filter((e) => stepNeedsReceipt(kind, e));
  const ownerOpen = isPool ? ((phase === 3 || phase === 4) && Number(st.claimed) >= Number(st.n))
    : isPrice ? ((phase === 3 || phase === 4) && Number(st.claimed) >= Number(st.n_h || 0) + Number(st.n_b || 0))
    : kind === 'guess_pips' ? phase === 4
    : phase === 3;
  if (!single.length && !perReceipt.length && !(isOwner && ownerOpen)) return null;
  return (
    <div className="cg-play-actions" aria-label="Next steps">
      <p className="cg-fine">Anyone may send these steps. The script fixes every amount; a wrong one is refused by the engine before Send appears.</p>
      {single.map((e) => (
        <button key={e} type="button" className="cg-btn cg-btn-ghost cg-btn-wide" disabled={runner.busy} onClick={() => step(e, label(e))}>{label(e)}</button>
      ))}
      {roundEntry && <EventRoundImport key={context} kind={kind} row={row} entry={roundEntry} daa={daa}
        busy={runner.busy} onPrepare={round => step(roundEntry, label(roundEntry), { round })} />}
      {receipts.filter(r => r.submitted_tx_id).map(r => (
        <SpendFeedback key={`status-${r.tx_id}-${r.index}`} flow={{ txid:r.submitted_tx_id,
          message:`Receipt ${shortId(r.tx_id)} was submitted. Check confirmation before reviewing it again.` }} />
      ))}
      {perReceipt.length ? (receipts.length ? receipts.filter(r => !perReceipt.includes('improve') || closer(r)).map(r => perReceipt.map(e => {
        const description = describe(r,e);
        const key = `${e}-${r.tx_id}-${r.index}`;
        if (!description) return <p className="cg-fine" key={key}>Cannot verify receipt {shortId(r.tx_id)} against this event. Check the latest balance and receipt.</p>;
        return <button key={key} type="button" className="cg-btn cg-btn-solid cg-btn-wide" disabled={runner.busy} onClick={() => step(e, label(e), { receipt: r })}>
          {r.submitted_tx_id ? 'Review again · ' : ''}{label(e)}: {description}
        </button>;
      })) : <p className="cg-fine">Payouts go one receipt at a time. Receipts made in this browser show here. Anyone holding a receipt outpoint can send its payout.</p>) : null}
      {isOwner && ownerOpen && cv.init_fee_vault == null ? (
        <button type="button" className="cg-btn cg-btn-ghost cg-btn-wide" disabled={runner.busy} onClick={ownerClaim}>Withdraw the creator fee (the coin keeps a small part, event stays open)</button>
      ) : null}
    </div>
  );
}

/** The Covex fee vault owner claim: 1 to 8 vault coins, at least 1 percent stays (shown only to the owner key). */
export function FeeVaultClaim() {
  const me = useMe();
  const runner = useGameRunner();
  const [vault, setVault] = useState(null);
  useEffect(() => {
    getJson('/games/kinds').then((b) => setVault((b?.kinds || []).map((k) => k.vault).find((v) => v?.address) || null)).catch(() => {});
  }, []);
  const body = useCallback(async () => {
    const res = await fetch(apiUrl(`/address/${encodeURIComponent(vault.address)}/utxos`), { headers: { accept: 'application/json' }, cache: 'no-store' });
    const rows = await res.json().catch(() => []);
    const spk = String(vault.script_public_key_hex || '').toLowerCase();
    const coins = (Array.isArray(rows) ? rows : []).map((r) => ({ e: r?.utxoEntry || r?.entry || {}, o: r?.outpoint || {} }))
      .filter(({ e }) => String(e?.scriptPublicKey?.scriptPublicKey ?? e?.scriptPublicKey ?? '').toLowerCase().endsWith(spk.slice(-68)))
      .map(({ e, o }) => ({ tx_id: String(o.transactionId || '').toLowerCase(), index: Number(o.index || 0), value_sompi: Number(e.amount || 0) }))
      .sort((a, b) => b.value_sompi - a.value_sompi).slice(0, 8);
    if (!coins.length) throw new Error('The fee vault holds no coin yet.');
    return { coins };
  }, [vault]);
  const claim = useOwnerClaim('/games/fee-vault/prepare-owner-claim', body, 'Covex fee vault', me, runner, null);
  if (!vault || !me.xonly || String(vault.owner_pk_hex || '').toLowerCase() !== me.xonly) return null;
  return (
    <section className="cg-play" aria-label="Fee vault">
      <p className="cg-note-title">Covex fee vault</p>
      <p className="cg-fine">{vault.rule}</p>
      <button type="button" className="cg-btn cg-btn-ghost cg-btn-wide" disabled={runner.busy} onClick={claim}>Claim the vault fees (at least 1% stays)</button>
      <RunnerStatus runner={runner} />
    </section>
  );
}

const MARK = { 1: 'X', 2: 'O' };

/** A live tic tac toe coin: the board from the chain state, and every legal action. */
export function TicPlayPanel({ row, daa, entryClosed = !!row?.kind }) {
  const me = useMe();
  const runner = useGameRunner();
  const act = useTicAction(row, me, runner, entryClosed);
  const ticCoin = row?.current_coin || {};
  const ticOwnerClaim = useOwnerClaim('/events/templates/tic_match/prepare-owner-claim', {
    covenant_id: row?.covenant_id, coin_tx_id: ticCoin.tx_id, coin_index: Number(ticCoin.index || 0),
    coin_value_sompi: Number(ticCoin.value_sompi), redeem_hex: row?.redeem_hex, owner_pk: me.xonly,
  }, 'Tic tac toe fee', me, runner, { ...row, kind: 'tic_match' });
  // A split never authorizes a second signature. Return to Join once the coin confirms.
  const afterSplit = useCallback(async (one) => {
    runner.say('sent', `Waiting for your ${kasText(one)} coin to confirm. Tap Join again once it appears.`);
  }, [runner]);
  const st = row?.state || {};
  const isSeat = st.commit != null;
  const join = useCallback(() => act('join', 'Step 2 of 2, join', { afterSplit, joinerSalt: isSeat ? randomHex32() : undefined }), [act, afterSplit, isSeat]);
  const savedSecret = useMemo(() => loadCommitSecret({ commitHex: st.commit, txId: row?.genesis_tx_id }), [st.commit, row?.genesis_tx_id]);
  const [manualSecret, setManualSecret] = useState('');
  const secretToUse = String(manualSecret || savedSecret || '').trim().toLowerCase();
  const cells = ticBoard(st);
  const phase = Number(st.phase);
  const mine = me.xonly && (me.xonly === st.x_pk || me.xonly === st.o_pk);
  const myTurn = !!me.xonly && ticToMove(st) === me.xonly;
  const now = Number(daa || 0);
  const pastJoin = now && now >= Number(st.join_deadline);
  const pastPlay = now && now >= Number(st.play_deadline);
  const status = phase === 0 ? (entryClosed ? 'New joins are closed' : 'Waiting for a second player')
    : phase === 4 ? 'Seated. Reveal the opener secret to draw who moves first.'
      : phase === 1 ? (myTurn ? 'Your move' : `${MARK[Number(st.turn)]} to move`)
        : phase === 2 ? (Number(st.winner) === 3 ? 'Draw. Anyone can send the payout the script fixes.' : `${MARK[Number(st.winner)]} won. Anyone can send the payout the script fixes.`)
          : 'Finished';
  const ownCoinNote = !GAME_FUNDING_INPUTS ? <p className="cg-fine">{WAIT_REASON}</p> : null;
  const placed = cells.filter(Boolean).length;
  const myFirst = !!me.xonly && String(st.x_pk || '').toLowerCase() === me.xonly;
  const ticDraw = mine && phase === 1 && placed === 0 ? drawResult({ kind: 'tic_match', myFirst, you: true }) : null;
  const ticReveal = useDrawReveal({ id: row?.genesis_tx_id, ready: !!ticDraw, result: ticDraw, ply: placed });
  return (
    <section className="cg-play" aria-label="This match">
      <div className="cg-play-head">
        <p className="cg-note-title">{status}</p>
        <p className="cg-fine">Game value {kasText(Number(st.amount) * 1000000 * (phase === 0 ? 1 : 2))} kept in the covenant, <ChainId value={row.covenant_id} kind="id" /></p>
      </div>
      <div className="cg-board" role="grid" aria-label="Board">
        {cells.map((v, i) => {
          const can = phase === 1 && myTurn && v === 0 && !runner.busy && GAME_FUNDING_INPUTS;
          return (
            <button key={i} type="button" role="gridcell" className={`cg-cell${v ? ` cg-cell-${MARK[v].toLowerCase()}` : ''}`} disabled={!can}
              aria-label={v ? `Square ${i + 1}, ${MARK[v]}` : `Square ${i + 1}, empty${can ? ', play here' : ''}`}
              onClick={() => act('move', `Move to square ${i + 1}`, { cell: i })}>
              {v ? <span aria-hidden="true">{MARK[v]}</span> : null}
            </button>
          );
        })}
      </div>
      {phase === 4 || ticReveal.stage !== 'idle' ? <DrawReveal stage={ticReveal.stage} result={ticDraw} pending={phase === 4} onDone={ticReveal.finish} /> : phase === 0 && entryClosed ? (
        <p className="cg-fine">The creator can cancel. Anyone can return the deposit to the creator from DAA {st.join_deadline}.</p>
      ) : phase === 0 ? <p className="cg-fine">The empty grid is the starting position. Who places the first mark is drawn on Kaspa after a second player joins, by a commit and reveal.</p> : null}
      <div className="cg-play-actions">
        {phase === 0 && !entryClosed && me.xonly && me.xonly !== st.x_pk ? <button type="button" className="cg-btn cg-btn-solid cg-btn-wide" disabled={runner.busy || !GAME_FUNDING_INPUTS} onClick={join}>Join with {kasText(Number(st.amount) * 1000000)}</button> : null}
        {phase === 0 && isSeat && savedSecret ? <CommitSecretBackup commitHex={st.commit} txId={row?.genesis_tx_id} /> : null}
        {phase === 0 && me.xonly === st.x_pk ? <button type="button" className="cg-btn cg-btn-ghost cg-btn-wide" disabled={runner.busy} onClick={() => act('cancel', 'Cancel')}>Cancel and take my amount back</button> : null}
        {phase === 0 && pastJoin ? <button type="button" className="cg-btn cg-btn-ghost cg-btn-wide" disabled={runner.busy} onClick={() => act('refund', 'Return to creator')}>Return the amount to the creator</button> : null}
        {phase === 4 ? (
          <>
            <p className="cg-fine">Both players are seated. The opener reveals the saved secret to draw who moves first (X or O). With no reveal within 6,000 DAA (~10 min), the automatic payout sender forfeits the match to O (keyless).</p>
            {savedSecret ? <CommitSecretBackup commitHex={st.commit} txId={row?.genesis_tx_id} /> : (
              <label className="cg-field">
                <span className="cg-label">Opener reveal secret (64 hex chars)</span>
                <input className="cg-input cg-mono" autoComplete="off" spellCheck={false} placeholder="Paste secret hex if opened on another browser" value={manualSecret} onChange={(e) => setManualSecret(e.target.value)} />
              </label>
            )}
            <button type="button" className="cg-btn cg-btn-solid cg-btn-wide" disabled={runner.busy || !GAME_FUNDING_INPUTS || !secretToUse} onClick={() => act('reveal', 'Reveal first mover', { secret: secretToUse })}>
              Reveal first mover
            </button>
            <button type="button" className="cg-btn cg-btn-ghost cg-btn-wide" disabled={runner.busy} onClick={() => act('forfeit', 'Forfeit (no reveal)')}>
              Forfeit now (automatic after ~10 min)
            </button>
          </>
        ) : null}
        {phase === 1 && mine && myTurn ? <button type="button" className="cg-btn cg-btn-ghost cg-btn-wide" disabled={runner.busy || !GAME_FUNDING_INPUTS} onClick={() => act('resign', 'Resign')}>Resign</button> : null}
        {phase === 1 && pastPlay ? <button type="button" className="cg-btn cg-btn-ghost cg-btn-wide" disabled={runner.busy || !GAME_FUNDING_INPUTS} onClick={() => act('timeout', 'Timeout')}>Record a timeout win for {st.turn === 1 ? 'O' : 'X'}</button> : null}
        {phase === 2 ? <button type="button" className="cg-btn cg-btn-solid cg-btn-wide" disabled={runner.busy} onClick={() => act('claim', Number(st.winner) === 3 ? 'Return both amounts' : 'Claim winnings')}>{Number(st.winner) === 3 ? 'Return both amounts' : 'Claim winnings'}</button> : null}
        {phase === 3 && me.xonly && String(st.owner_pk || '').toLowerCase() === me.xonly ? <button type="button" className="cg-btn cg-btn-ghost cg-btn-wide" disabled={runner.busy} onClick={ticOwnerClaim}>Withdraw match fee (99.9%, coin stays)</button> : null}
        {!me.address ? <p className="cg-fine">Connect Covex Wallet to play.</p> : null}
        {(phase === 0 || phase === 1 || phase === 4) ? ownCoinNote : null}
      </div>
      <RunnerStatus runner={runner} />
    </section>
  );
}

// ── Event fee vault panel ────────────────────────────
// The event creator picked the fee once at publish. Every game of the event pays its fee as its
// own coin to the event's one fee vault. Only the event creator sees this panel: Withdraw takes
// up to 99.9% and the event stays open; Close event takes 100% and is offered only when the event
// has no live game and no locked amount (player money never sits in the vault).
const KAS = 100000000;
export function feeOwnerOf(kind, row) {
  const st = row?.state || {};
  const f = st.fields || {};
  return keyHex(st.owner_pk || f.owner_pk || row?.ctor_values?.init_owner);
}
/** A game of the event that still holds a live game, a locked amount or a fee not yet sent to the vault. */
export function stillOpen(row) {
  return !!row && row.current_coin?.unspent !== false && row.legacy !== true;
}
export function listingFor(listings, kind, tableHash) {
  const key = kind === 'chess' ? `chess:${String(tableHash || '').toLowerCase()}` : kind;
  return (listings || []).find((l) => l.kind === key) || null;
}
// KIP-9 storage mass (Beta rule, C = 10^12): the node refuses a spend over 500000, so a withdraw
// keeps the part that stays (and the part taken) large enough. Mirrors mass_safe_leave in the backend.
export const VAULT_NET_FEE_SOMPI = 2000000;
const SAFE_STORAGE_MASS = 450000;
export function kip9StorageMass(ins, outs) {
  const C = 1e12;
  if (!ins.length || outs.some((o) => !(o > 0))) return Infinity;
  const harm = outs.reduce((a, o) => a + Math.floor(C / o), 0);
  const relief = outs.length === 1 || ins.length === 1 || (outs.length === 2 && ins.length === 2)
    ? ins.reduce((a, i) => a + Math.floor(C / Math.max(1, i)), 0)
    : ins.length * Math.floor(C / Math.max(1, Math.floor(ins.reduce((a, i) => a + i, 0) / ins.length)));
  return Math.max(0, harm - relief);
}
/** The leave closest to `want` (at least ceil(total / 1000)) that the network accepts, or null. */
export function massSafeLeave(ins, want, fee = VAULT_NET_FEE_SOMPI) {
  const total = ins.reduce((a, i) => a + i, 0);
  const floor = Math.ceil(total / 1000);
  if (total <= fee + floor + 1) return null;
  const hiMax = total - fee - 1;
  const ok = (l) => l >= 1 && l <= hiMax && kip9StorageMass(ins, [l, total - fee - l]) <= SAFE_STORAGE_MASS;
  const w = Math.min(hiMax, Math.max(floor, Math.round(want)));
  if (ok(w)) return w;
  const mid = Math.min(hiMax, Math.max(floor, Math.floor((total - fee) / 2)));
  if (!ok(mid)) return null;
  let a = Math.min(w, mid); let b = Math.max(w, mid);
  if (w < mid) { while (a + 1 < b) { const m = a + Math.floor((b - a) / 2); if (ok(m)) b = m; else a = m; } return b; }
  while (a + 1 < b) { const m = a + Math.floor((b - a) / 2); if (ok(m)) a = m; else b = m; }
  return a;
}
export function vaultTakeBody(listing, utxos, { close = false, takeSompi = 0 } = {}) {
  const coins = (utxos || []).slice(0, 8).map((u) => ({ tx_id: u.tx_id, index: Number(u.index || 0), value_sompi: Number(u.value_sompi) }));
  const total = coins.reduce((a, c) => a + c.value_sompi, 0);
  const floor = Math.ceil(total / 1000);
  const body = { vault_hash_hex: listing.vault_hash_hex, coins, close };
  if (!close && takeSompi > 0) {
    const want = Math.max(floor, total - takeSompi);
    body.leave_sompi = massSafeLeave(coins.map((c) => c.value_sompi), want) ?? want;
  }
  return body;
}
function utxoOf(u) {
  const o = u?.outpoint || {};
  return { tx_id: String(o.transactionId || u?.tx_id || '').toLowerCase(), index: Number(o.index ?? u?.index ?? 0), value_sompi: Number(u?.utxoEntry?.amount ?? u?.value_sompi ?? u?.amount ?? 0) };
}
/** The listing key of a kind (chess tables are chess:<template hash>). */
export function listingKey(kind, tableHash) {
  if (kind === 'guess_cent') return 'guess_pips';
  return kind === 'chess' ? `chess:${String(tableHash || '').toLowerCase()}` : kind;
}

function eventUnit(kind, plural = false) {
  if (kind === 'dead_switch') return plural ? 'switches' : 'switch';
  if (kind === 'raffle') return plural ? 'raffles' : 'raffle';
  if (kind === 'tic_match' || kind === 'connect4' || kind === 'checkers' || kind === 'chess') return plural ? 'games' : 'game';
  return plural ? 'entries' : 'entry';
}

export function CreatorFeePanel({ kind, rows, tableHash }) {
  const me = useMe();
  const [listings, setListings] = useState([]);
  const [tick, setTick] = useState(0);
  const key = listingKey(kind, tableHash || rows?.[0]?.template_hash);
  useEffect(() => {
    let off = false;
    getJson(`/events/listings?kind=${encodeURIComponent(key)}`).then((d) => { if (!off) setListings(Array.isArray(d?.listings) ? d.listings : []); }).catch(() => {});
    return () => { off = true; };
  }, [key, tick]);
  if (!me.xonly) return null;
  const mine = listings.filter((l) => String(l.owner_pk_hex).toLowerCase() === me.xonly);
  if (!mine.length) return null;
  return <>{mine.map((l) => <EventVaultBox key={l.vault_hash_hex} listing={l} rows={rows} onChange={() => setTick((t) => t + 1)} />)}</>;
}

function EventVaultBox({ listing, rows, onChange }) {
  const kind = listing?.kind;
  const me = useMe();
  const runner = useGameRunner();
  const [utxos, setUtxos] = useState([]);
  const [tick, setTick] = useState(0);
  const [amount, setAmount] = useState('');
  useEffect(() => {
    if (!listing?.vault_address) return undefined;
    let off = false;
    getJson(`/address/${encodeURIComponent(listing.vault_address)}/utxos`).then((d) => { if (!off) setUtxos((Array.isArray(d) ? d : []).map(utxoOf).filter((u) => u.tx_id && u.value_sompi > 0).sort((a, b) => b.value_sompi - a.value_sompi)); }).catch(() => {});
    return () => { off = true; };
  }, [listing, tick]);
  const v8 = listing.on_chain_close === true;
  const closed = listing.status === 'closed';
  const open = useMemo(() => (v8 ? [] : (rows || []).filter(stillOpen)), [rows, v8]);
  const used = utxos.slice(0, 8);
  const total = used.reduce((a, u) => a + u.value_sompi, 0);
  const all = utxos.reduce((a, u) => a + u.value_sompi, 0);
  const floor = Math.ceil(total / 1000);
  // the most the vault lets go now: total minus the smallest leave the network accepts (at least 0.1%)
  const safeLeave = total > 0 ? massSafeLeave(used.map((u) => u.value_sompi), floor) : null;
  const maxTake = safeLeave == null ? 0 : Math.max(0, total - safeLeave);
  const take = Math.min(maxTake, Math.round(Number(amount || 0) * KAS));
  const ctx = useMemo(() => null, []);
  const withdraw = useOwnerClaim('/games/listing-vault/prepare-take', async () => vaultTakeBody(listing, used, { takeSompi: take > 0 ? take : maxTake }), 'Event fee withdraw', me, runner, ctx);
  const takeAll = useOwnerClaim('/games/listing-vault/prepare-take', async () => vaultTakeBody(listing, used, { close: true }), v8 ? 'Withdraw 100% (event closed)' : 'Close event', me, runner, ctx);
  const closeEvent = useCallback(() => runner.run('Close event', async ({ signing, checking }) => {
    if (!me.address || !me.xonly) throw new Error('Connect the event creator wallet first.');
    const r = await postJson('/events/listing/prepare-close', { kind: listing.kind, listing_id_hex: listing.listing_id_hex });
    if (!r.ok || !r.body?.success) throw new Error(r.body?.error || 'The server did not build the close.');
    const plan = r.body;
    const coins = await fetchWalletCoins(me.address, me.xonly);
    const fee = pickCoin(coins, FEE_COIN_MIN_SOMPI);
    if (!fee) throw new Error(`Your wallet needs one coin of at least ${kasText(FEE_COIN_MIN_SOMPI)} for the network fee.`);
    const req = spendRequest(plan, { coins: [fee], xonly: me.xonly, game: 'Close event' });
    signing();
    const signed = await me.signTransactionInputs(req.txJsonString, walletSignEntries(req.options.signInputs), { covexReview: req.options.covexReview }, signing.signal);
    checking();
    const check = spendBroadcastBody(plan, signed, { txJsonString: req.txJsonString, xonly: me.xonly, address: me.address, checkOnly: true });
    return { reply: await postJson('/covenant/broadcast', check, undefined, { accountAddress: me.address }), send: () => postJson('/covenant/broadcast', { ...check, check_only: undefined }, undefined, { accountAddress: me.address }), after: async () => { setTimeout(onChange, 4000); } };
  }), [listing, me, runner, onChange]);
  const canTakeAll = total > 0 && utxos.length <= 8 && (v8 ? closed : open.length === 0);
  const pct = `${(Number(listing.fee_bps) / 100).toString()}%`;
  const title = listing.legacy ? 'Earlier event fee vault' : 'Event fee vault';
  const refresh = () => setTimeout(() => setTick((t) => t + 1), 4000);
  return (
    <section className="cs-panel cg-creator-fee" aria-label={title} data-creator-fee="1" data-listing={listing.listing_id_hex}>
      <div className="cs-panel-head"><p className="cs-label">{title}</p><span className="cs-chip">Fee {pct}</span>{v8 ? <span className="cs-chip">{closed ? 'Event closed' : listing.status === 'open' ? 'Event open' : 'Event status unknown'}</span> : null}</div>
      <p className="cs-panel-lede">Only you, the event creator, see this. {listing.legacy ? 'Entries made before the on-chain close rule paid their fee here; it takes no new entries.' : `Every entry of this event pays its ${pct} fee into this one vault.`}</p>
      <div className="cg-fee-stats">
        <div><span className="cs-label">In the vault</span><b className="cs-mono">{kasText(all) || '0 KAS'}</b></div>
        <div><span className="cs-label">Vault coins</span><b className="cs-mono">{utxos.length}</b></div>
        {v8 ? null : <div><span className="cs-label">Live or locked entries</span><b className="cs-mono">{open.length}</b></div>}
      </div>
      <p className="cs-fine">Vault <ChainId value={listing.vault_address} kind="address" /></p>
      {total > 0 ? (
        <>
          <label className="cs-field"><span className="cs-field-label">Withdraw (KAS), up to {kasText(maxTake)}</span>
            <input className="cs-input cs-mono" inputMode="decimal" placeholder={(maxTake / KAS).toFixed(8).replace(/0+$/, '').replace(/\.$/, '')} value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ''))} />
            <span className="cs-field-hint">At most 99.9%. At least 0.1% stays in the vault, so the event stays open{safeLeave != null && safeLeave > floor ? `; on a small vault more stays (${kasText(safeLeave)}) because the network refuses tiny coins` : ''}. The network fee comes out of what you take.{safeLeave == null ? ' This vault is too small to split now: wait for more fees, or close the event and withdraw 100%.' : ''}{utxos.length > 8 ? ' One withdraw spends the 8 largest vault coins.' : ''}</span>
          </label>
          <button type="button" className="cg-btn cg-btn-solid cg-btn-wide" disabled={runner.busy || maxTake <= 0} onClick={() => Promise.resolve(withdraw()).finally(refresh)} data-action="creator-withdraw">Withdraw {kasText(take > 0 ? take : maxTake)} (event stays open)</button>
        </>
      ) : <p className="cs-fine">The vault is empty. Fees arrive here when {eventUnit(kind, true)} of this event are paid out.</p>}
      {v8 && !closed && !listing.legacy ? (
        <>
          <button type="button" className="cg-btn cg-btn-ghost cg-btn-wide" disabled={runner.busy || listing.status !== 'open'} onClick={closeEvent} data-action="creator-close-event">Close event on Kaspa</button>
          <p className="cs-fine">Closing is final: the event's listing coin on Kaspa moves to closed, no new {eventUnit(kind)} can start, and it never reopens. Open {eventUnit(kind, true)} finish normally and their fees still arrive here. Kaspa allows the 100% withdraw only after the close.</p>
        </>
      ) : null}
      {total > 0 && (closed || !v8) ? (
        <>
          <button type="button" className="cg-btn cg-btn-ghost cg-btn-wide" disabled={runner.busy || !canTakeAll} onClick={() => Promise.resolve(takeAll()).finally(refresh)} data-action="creator-close">{v8 ? 'Withdraw 100%' : 'Close event (take 100%)'}</button>
          <p className="cs-fine">{canTakeAll ? (v8 ? 'The event is closed on Kaspa, so the vault pays out everything.' : 'Close takes everything in the vault and closes the event.') : open.length ? `Close event is offered once the event has no live entries and no locked amount: ${open.length} of its ${eventUnit(kind, true)} are still open.` : 'Withdraw first: one 100% withdraw spends at most 8 vault coins.'}</p>
        </>
      ) : null}
      <RunnerStatus runner={runner} />
    </section>
  );
}
