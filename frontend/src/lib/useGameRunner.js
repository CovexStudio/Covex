import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useWallet } from '../components/WalletContext.jsx';
import { shortId } from './covenantGames.js';
import { verdictOf } from './gamePlay.js';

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
  // Discard the previous signing callback before rendering a different
  // wallet. Returning to the original wallet must not revive that retry.
  if (retry && retry.identity !== identity) setRetry(null);
  useEffect(() => {
    if (current.current?.identity !== identity) stop('Wallet changed. Review the action again.');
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
      if (p.signing && !e?.outcomeUnknown && identity === currentIdentity.current) setRetry({ label, build, identity });
    }
  }, [autoSend, sendNow, identity, stop, showError, wallet.appNetwork, wallet.networkMismatch]);
  const send = useCallback(() => sendNow(pending), [pending, sendNow]);
  const say = useCallback((st, msg) => { setStage(st); setMessage(msg); }, []);
  const cancellable = ['building', 'signing', 'checking', 'ready'].includes(stage);
  return { stage, message, uncertainId: uncertainTx?.owner === identity ? uncertainTx.txid : '',
    busy: cancellable || stage === 'sending' || stage === 'waiting', ready: stage === 'ready', run, send, say,
    cancel: cancellable ? cancel : null, retry: retry ? () => run(retry.label, retry.build) : null };
}
