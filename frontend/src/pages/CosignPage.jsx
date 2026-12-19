import RecoveryDownload from '../components/RecoveryDownload.jsx';
import { exactTiming } from '../lib/platform/txSign.js';
// CosignPage.jsx (wallet stream, G2). /cosign#<share code>: a spend that needs more than one
// person's signature. Anyone with the link reads what the spend does in plain words, adds their
// own signatures in Covex Wallet, and passes the new link or file on. Once every signature is in,
// anyone can send it. The code stays after the # so it never reaches a server; Covex keeps no key.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useWallet } from '../components/WalletContext';
import { SpendFeedback, useSpendApproval } from '../components/SpendApproval.jsx';
import { boundedApproval } from '../lib/signingRequest.js';
import { submitCovenantSpend } from '../lib/submitCovenantSpend.js';
import { getProject } from '../lib/platform/api.js';
import { p2pkSpkHex } from '../lib/platform/codec.js';
import { xonlyOfAddress } from '../lib/claim/claimModel.js';
import { openPartial, partialSummary, signMine, statusOf, storyOf } from '../lib/platform/cosign.js';
import { mergePartials, requestFor, slotIsFor, finalBody, fileText, fileName } from '../lib/platform/partialSpend.js';
import { putPending, listPending, closePending } from '../lib/platform/pendingSlot.js';
import { addressFromScriptHex } from '../wallet/core/txReview.js';
import { sighashWords } from '../wallet/core/sighash.js';
import './cosignPage.css';

const openWallet = () => { if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('covex:open-wallet-drawer')); };
const short = (a) => (a && a.length > 24 ? `${a.slice(0, 14)}…${a.slice(-8)}` : a || '');

function expiryWords(ms) {
  const left = Number(ms) - Date.now();
  if (!(left > 0)) return 'soon';
  const h = Math.round(left / 3600000);
  return h >= 48 ? `in about ${Math.round(h / 24)} days` : h >= 2 ? `in about ${h} hours` : 'within the hour';
}

function keyAddress(signer) {
  const x = signer.length === 66 ? signer.slice(2) : signer;
  return addressFromScriptHex(`20${x}ac`) || x;
}

export default function CosignPage() {
  const wallet = useWallet();
  const [r, setR] = useState(null);
  const [status, setStatus] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const loadSequence = useRef(0);
  const [note, setNote] = useState('');
  const [paste, setPaste] = useState('');
  const [project, setProject] = useState(null);
  const [waiting, setWaiting] = useState(null);
  const fileRef = useRef(null);
  const xonly = useMemo(() => (wallet?.address ? xonlyOfAddress(wallet.address) || '' : ''), [wallet?.address]);

  const flow = useSpendApproval([wallet?.address, wallet?.activeWalletId, wallet?.appNetwork, r?.id].join('/'));
  const busy = flow.busy || loading || !!flow.txid;
  const show = useCallback(async (next, signal, sequence) => {
    const st = await boundedApproval(() => statusOf(next, { origin: window.location.origin }),
      12000, 'Could not prepare the share file. Reopen this spend.', signal);
    signal?.throwIfAborted();
    if (sequence !== undefined && sequence !== loadSequence.current) return;
    // Keep an imported fragment intact for wallet return. Do not write added
    // signatures or a pasted file into the URL or browser history.
    setR(next);
    setStatus(st);
  }, []);

  const load = useCallback(async text => {
    const sequence = ++loadSequence.current;
    setError(''); setNote(''); setLoading(true);
    try {
      const next = await boundedApproval(() => openPartial(text), 18000, 'Opening this spend timed out. Check your connection.');
      const join = r && r.id === next.id;
      if (sequence !== loadSequence.current) return;
      await show(join ? mergePartials(r, next) : next, undefined, sequence);
      if (sequence !== loadSequence.current) return;
      setPaste('');
      if (join) setNote('Joined the signatures of both copies.');
    } catch (e) {
      if (sequence === loadSequence.current) setError(e.message);
    } finally { if (sequence === loadSequence.current) setLoading(false); }
  }, [r, show]);

  useEffect(() => {
    window.scrollTo(0, 0);
    document.title = 'Co-sign a spend | Covex';
    const code = window.location.hash.slice(1);
    if (code) load(code);
    return () => { loadSequence.current++; };
  }, []); // Initial link only. Adding a local signature must not reload the original link.

  useEffect(() => {
    setWaiting(null);
    if (!xonly || r) return undefined;
    let on = true;
    boundedApproval(() => listPending({ signer: xonly }), 15000, 'Reading pending spends timed out.')
      .then(rows => { if (on) setWaiting(rows); })
      .catch(() => { if (on) setError('Could not read waiting spends. Open a file or retry when online.'); });
    return () => { on = false; };
  }, [xonly, r]);

  const doAction = kind => {
    if (busy) return;
    setError(''); setNote('');
    return flow.run(kind, async ({ signal, wait, review, commit, progress, fetchImpl }) => {
      if (kind === 'host') {
        commit('Saving the signed copy');
        const out = await wait('Saving the signed copy', () => putPending(r, { fetchImpl }));
        if (out.refused) throw new Error('Covex refused one or more signatures. Check the signed copy.');
        await show({ ...r, slot: r.id, expires_ms: out.expires_ms }, signal);
        return { message: `Saved on Covex. The other signers can find it after connecting their wallet. It expires ${expiryWords(out.expires_ms)}.` };
      }
      if (kind === 'close') {
        const signMessage = async (m, opts) => {
          const signature = await wait('Approve closing this shared copy in Covex Wallet', () => wallet.signMessage(m, opts, signal), 185000);
          commit('Closing the shared copy');
          return signature;
        };
        await wait('Closing the shared copy', () => closePending(r, { signMessage, xonly, fetchImpl }), 205000);
        await show({ ...r, slot: null }, signal);
        return { message: 'Closed on Covex. Anyone who already has the link or file can still use it.' };
      }
      const summary = partialSummary(r, xonly);
      const totalIn = r.u.tx.inputs.reduce((n, input) => n + BigInt(input.utxo.amount), 0n);
      const totalOut = summary.rows.reduce((n, row) => n + row.sompi, 0n);
      if (totalOut > totalIn) throw new Error('The outputs exceed the available inputs. Request a corrected spend.');
      r.u.tx.inputs.forEach((input, i) => exactTiming(input.sequence, `Input ${i + 1} sequence`));
      exactTiming(r.u.tx.lockTime, 'The lock time');
      const reviewSpend = (action, purpose) => review({
        ...summary,
        walletInputs: summary.fromWallet,
        toWallet: summary.rows.filter(row => xonly && row.spk === p2pkSpkHex(xonly)).reduce((n, row) => n + row.sompi, 0n),
      }, action, wallet?.address, purpose);
      if (kind === 'sign') {
        await reviewSpend('Continue to wallet', r.slot
          ? 'Your verified signatures will be shared with the other signers on Covex. Anyone can submit a complete spend.'
          : 'Signing does not submit the spend. Anyone with a complete signed copy can submit it.');
        const signTransactionInputs = (tx, inputs, opts) => wallet.signTransactionInputs(tx, inputs, opts, signal);
        const { r: next, signedNow } = await wait('Review and approve in Covex Wallet', () =>
          signMine(r, { wallet: { signTransactionInputs }, xonly, ask: null, project }), 185000);
        if (!signedNow) throw new Error('No signature was added. Check the connected account.');
        progress('Preparing the verified copy');
        await show(next, signal);
        if (next.slot) {
          commit('Sharing your verified signatures');
          try {
            const out = await wait('Saving your signed copy', () => putPending(next, { fetchImpl }));
            if (out.refused) throw new Error('A signature was refused.');
          } catch {
            return { error: 'Your signature is verified locally. Sharing could not be confirmed. Download the file and pass it to the other signers.' };
          }
        }
        return { message: `Added ${signedNow} verified signature${signedNow === 1 ? '' : 's'}. ${next.slot ? 'Saved for the other signers.' : 'Pass the new link or file on.'}` };
      }
      const checkOnly = kind === 'check';
      const body = finalBody(r, { checkOnly });
      if (checkOnly) progress('Checking the spend without submitting');
      else {
        await reviewSpend('Send to Kaspa', 'This spend is fully signed. Sending it submits the transaction to Kaspa.');
        commit('Submitting to Kaspa. Keep this page open.');
      }
      const out = await submitCovenantSpend(body, { signal });
      return checkOnly ? { message: 'The engine accepted this spend. Nothing was sent.' }
        : { txid: out.txid, message: 'Kaspa accepted the transaction. Confirmation is pending.' };
    });
  };

  const copy = async () => {
    try { await navigator.clipboard.writeText(status.slot?.link || status.link); setNote('Link copied.'); } catch { setError('This browser did not allow copying. Select the link and copy it.'); }
  };

  const download = () => {
    const url = URL.createObjectURL(new Blob([fileText(r)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url; a.download = fileName(r); a.rel = 'noopener';
    document.body.appendChild(a); a.click(); a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);
  };

  const onFile = (e) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    if (f.size > 1024 * 1024) { setError('That file is too large to be a Covex spend.'); return; }
    boundedApproval(() => f.text(), 10000, 'Reading the file timed out.').then(load).catch(e => setError(e.message));
  };

  // The event's compiled contracts give names to the coins and keys in the story.
  const pid = r?.u.meta?.project_id || '';
  useEffect(() => {
    if (!pid) { setProject(null); return; }
    let on = true;
    setProject(null);
    boundedApproval(() => getProject(pid), 10000, 'Project lookup timed out.').then((p) => { if (on) setProject(p || null); }).catch(() => {});
    return () => { on = false; };
  }, [pid]);
  const story = r ? storyOf(r, { xonly, project }) : null;
  const request = useMemo(() => {
    try { return { mineLeft: r && xonly ? requestFor(r, xonly) : null }; }
    catch (e) { return { error: e.message }; }
  }, [r, xonly]);
  const mineLeft = request.mineLeft;

  return (
    <div className="relative pb-24 cosign-page">
      <div className="mx-auto w-full max-w-3xl px-5 sm:px-8">
        <header className="pt-10 sm:pt-14">
          <p className="mb-4 text-[11px] font-bold uppercase tracking-[0.22em] text-kaspa-green">Co-signed spend</p>
          <h1 className="h-display text-white">A spend more than one person signs</h1>
          <p className="mt-4 text-[16px] leading-[1.7] text-[#c9ced6]">
            Each person adds their own signature in Covex Wallet and passes the link or file on. The spend cannot be changed after the first signature, and Covex never holds a key.
          </p>
          <RecoveryDownload partial />
        </header>

        {!r && waiting && waiting.length ? (
          <section className="mt-8 rounded-xl border border-white/10 bg-white/[0.03] p-5" aria-label="Waiting for you">
            <h2 className="text-lg font-semibold text-white">Waiting for you</h2>
            <p className="mt-1 text-[15px] text-[#c9ced6]">These spends are kept on Covex until they expire. Open one to read what it does and sign your part.</p>
            <div className="mt-3 grid gap-2">
              {waiting.map((w) => (
                <div key={w.id} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-2 border-t border-white/10 pt-3">
                  <div className="min-w-0">
                    <p className="break-words text-[15px] text-white">{w.note || w.entry || 'A co-signed spend'}</p>
                    <p className="break-words text-[13px] text-[#8b919a]">{[w.project, `${w.signed} of ${w.slots} signatures in`, `gone ${expiryWords(w.expires_ms)}`].filter(Boolean).join(', ')}</p>
                  </div>
                  <button type="button" className="cs-btn cs-btn-ghost" disabled={!!busy} onClick={() => load(`slot.${w.id}`)}>Open</button>
                </div>
              ))}
            </div>
          </section>
        ) : null}

        {!r ? (
          <section className="mt-8 rounded-xl border border-white/10 bg-white/[0.03] p-5">
            <h2 className="text-lg font-semibold text-white">Open a spend</h2>
            <p className="mt-2 text-[15px] text-[#c9ced6]">Paste the link or code you were sent, or open the file.{!wallet?.address ? ' Connect Covex Wallet to see spends waiting for you.' : ''}</p>
            {!wallet?.address ? <div className="mt-3"><button type="button" className="cs-btn" onClick={openWallet}>Connect Covex Wallet</button></div> : null}
            <textarea aria-label="Link or code" className="mt-3 w-full rounded-lg border border-white/15 bg-black/40 p-3 font-mono text-[13px] text-white" rows={3} value={paste} onChange={(e) => setPaste(e.target.value)} />
            <div className="mt-3 flex flex-wrap gap-2">
              <button type="button" className="cs-btn" disabled={!!busy || !paste.trim()} onClick={() => load(paste)}>Open</button>
              <button type="button" className="cs-btn cs-btn-ghost" disabled={!!busy} onClick={() => fileRef.current?.click()}>Open a file</button>
            </div>
          </section>
        ) : (
          <>
            {r.dropped?.length ? <p role="alert">This copy contained signatures that did not verify. They were excluded. Ask the signers for a corrected copy.</p> : null}
            <section className="mt-8 rounded-xl border border-white/10 bg-white/[0.03] p-5" aria-label="What this spend does">
              {r.u.meta?.project ? <p className="text-[13px] uppercase tracking-[0.14em] text-[#8b919a]">{r.u.meta.project}</p> : null}
              {r.u.meta?.note ? <p className="mt-2 text-[16px] text-white"><span className="text-[#8b919a]">Purpose: </span>{r.u.meta.note}</p> : null}
              <div className="mt-3 grid gap-2">
                {story.lines.map((line, i) => <p key={i} className="text-[15px] leading-[1.55] text-[#e6e8ed] break-words">{line}</p>)}
              </div>
            </section>

            <section className="mt-5 rounded-xl border border-white/10 bg-white/[0.03] p-5" aria-label="Signatures">
              <h2 className="text-lg font-semibold text-white">Signatures</h2>
              <p className="mt-1 text-[15px] text-[#c9ced6]">
                {flow.txid ? 'Signed. Check the transaction status below.' : status?.complete ? 'Every signature is in. Anyone can send it now.' : `${status?.signed ?? 0} in, ${status?.still_needed ?? 0} still needed.`}
              </p>
              <div className="mt-3 grid gap-2">
                {r.slots.map((s) => {
                  const words = s.sighash !== 1 ? sighashWords(s.sighash, { inputIndex: s.input, outputCount: r.u.tx.outputs.length }).title : '';
                  return (
                    <div key={s.n} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-t border-white/10 pt-2">
                      <span className="min-w-0 break-all font-mono text-[13px] text-[#e6e8ed]" title={keyAddress(s.signer)}>
                        {xonly && slotIsFor(s, xonly) ? 'You' : short(keyAddress(s.signer))}
                      </span>
                      <span className="text-[13px] text-[#c9ced6]">
                        {s.param === 'funding' ? 'funding coin' : `coin ${s.input + 1}, ${s.param}`}{words ? `, ${words.toLowerCase()}` : ''}{s.scheme === 'ecdsa' ? ', ECDSA' : ''}
                        {s.signed ? ', signed' : s.optional ? ', optional' : ', waiting'}
                      </span>
                    </div>
                  );
                })}
              </div>
            </section>

            <section className="mt-5 rounded-xl border border-white/10 bg-white/[0.03] p-5" aria-label="Actions">
              {!flow.txid && <div className="flex flex-wrap gap-2">
                {!wallet?.address ? <button type="button" className="cs-btn" onClick={openWallet}>Connect Covex Wallet</button> : null}
                {wallet?.address && mineLeft ? <button type="button" className="cs-btn" disabled={!!busy} onClick={() => doAction('sign')}>{busy === 'sign' ? 'Signing…' : 'Sign in Covex Wallet'}</button> : null}
                {status?.complete ? <button type="button" className="cs-btn" disabled={!!busy} onClick={() => doAction('send')}>{busy === 'send' ? 'Sending' : 'Send to Kaspa'}</button> : null}
                {status?.complete ? <button type="button" className="cs-btn cs-btn-ghost" disabled={!!busy} onClick={() => doAction('check')}>Check without sending</button> : null}
                {!r.slot && Object.keys(r.sigs).length ? <button type="button" className="cs-btn cs-btn-ghost" disabled={!!busy} onClick={() => doAction('host')}>{busy === 'host' ? 'Putting it on Covex' : 'Keep it waiting on Covex'}</button> : null}
                {r.slot && xonly && r.slots.some((x) => x.scheme === 'schnorr' && x.signer === xonly) ? <button type="button" className="cs-btn cs-btn-ghost" disabled={!!busy} onClick={() => doAction('close')}>{busy === 'close' ? 'Closing…' : 'Close it on Covex'}</button> : null}
                <button type="button" className="cs-btn cs-btn-ghost" onClick={copy}>Copy link</button>
                <button type="button" className="cs-btn cs-btn-ghost" onClick={download}>Download file</button>
                <button type="button" className="cs-btn cs-btn-ghost" disabled={!!busy} onClick={() => fileRef.current?.click()}>Join another copy</button>
              </div>}
              <SpendFeedback flow={flow} retry={['sign','close'].includes(flow.retry) ? doAction : null} reconnect={openWallet} />
              {request.error ? <p role="alert">{request.error}</p> : null}
              {wallet?.address && !mineLeft && !request.error && !status?.complete ? <p className="mt-3 text-[14px] text-[#c9ced6]">Your wallet has nothing to sign here. Pass the link on to the people still waiting.</p> : null}
              {r.slot ? <p className="mt-4 text-[14px] text-[#c9ced6]">This spend waits on Covex until {new Date(r.expires_ms || 0).toLocaleString()}. Covex keeps only the unsigned spend and signatures that verify, never a key.</p> : null}
              {!flow.txid && <><label className="mt-4 block text-[13px] text-[#8b919a]" htmlFor="cosign-link">Link to pass on</label>
              <input id="cosign-link" readOnly className="mt-1 w-full rounded-lg border border-white/15 bg-black/40 p-2 font-mono text-[12px] text-white" value={status?.slot?.link || status?.link || ''} onFocus={(e) => e.target.select()} /></>}
              <p className="mt-3 text-[13px] text-[#8b919a] break-all">Spend id {r.id}</p>
            </section>
          </>
        )}
        <input ref={fileRef} type="file" accept="application/json,.json" hidden onChange={onFile} />
        {loading && <p role="status">Reading and verifying the spend…</p>}
        {note ? <p className="mt-4 text-[15px] text-kaspa-green" role="status">{note}</p> : null}
        {error ? <p className="mt-4 text-[15px] text-[#ff8a7a]" role="alert">{error}</p> : null}
      </div>
    </div>
  );
}
