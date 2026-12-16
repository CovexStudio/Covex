// CosignPage.jsx (wallet stream, G2). /cosign#<share code>: a spend that needs more than one
// person's signature. Anyone with the link reads what the spend does in plain words, adds their
// own signatures in Covex Wallet, and passes the new link or file on. Once every signature is in,
// anyone can send it. The code stays after the # so it never reaches a server; Covex keeps no key.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useWallet } from '../components/WalletContext';
import { apiUrl } from '../lib/apiBase.js';
import { getProject } from '../lib/platform/api.js';
import { xonlyOfAddress } from '../lib/claim/claimModel.js';
import { openPartial, signMine, statusOf, storyOf } from '../lib/platform/cosign.js';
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
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState('');
  const [paste, setPaste] = useState('');
  const [project, setProject] = useState(null);
  const [waiting, setWaiting] = useState(null);
  const fileRef = useRef(null);
  const xonly = useMemo(() => (wallet?.address ? xonlyOfAddress(wallet.address) || '' : ''), [wallet?.address]);

  const show = useCallback(async (next) => {
    setR(next);
    const st = await statusOf(next, { origin: window.location.origin });
    setStatus(st);
    const here = next.slot ? `slot.${next.slot}` : st.code;
    if (window.location.hash.slice(1) !== here) window.history.replaceState(null, '', `#${here}`);
  }, []);

  useEffect(() => {
    window.scrollTo(0, 0);
    document.title = 'Covex';
    const code = window.location.hash.slice(1);
    if (!code) return;
    openPartial(code).then(show).catch((e) => setError(e.message));
  }, [show]);

  // Spends waiting on Covex for this wallet, so nothing has to be pasted.
  useEffect(() => {
    if (!xonly || r) { setWaiting(null); return undefined; }
    let on = true;
    listPending({ signer: xonly }).then((rows) => { if (on) setWaiting(rows); }).catch(() => { if (on) setWaiting([]); });
    return () => { on = false; };
  }, [xonly, r]);

  const putOnCovex = async () => {
    setError(''); setNote(''); setBusy('host');
    try {
      const out = await putPending(r);
      await show({ ...r, slot: r.id, expires_ms: out.expires_ms });
      setNote(`Waiting on Covex. The other signers can open it from the link, or find it after they connect Covex Wallet here. It disappears ${expiryWords(out.expires_ms)}.`);
    } catch (e) { setError(e.message); }
    setBusy('');
  };

  const closeIt = async () => {
    setError(''); setNote(''); setBusy('close');
    try {
      await closePending(r, { signMessage: (m, o) => wallet.signMessage(m, o), xonly });
      setNote('Closed. This spend no longer waits on Covex. Anyone who already has the link or file can still use it.');
      await show({ ...r, slot: null });
    } catch (e) { setError(e.message); }
    setBusy('');
  };

  const load = async (text) => {
    setError(''); setNote('');
    try {
      const next = await openPartial(text);
      await show(r && r.id === next.id ? mergePartials(r, next) : next);
      setPaste('');
      if (r && r.id === next.id) setNote('Joined the signatures of both copies.');
    } catch (e) { setError(e.message); }
  };

  const sign = async () => {
    setError(''); setNote(''); setBusy('sign');
    try {
      const { r: next, signedNow } = await signMine(r, { wallet, xonly, ask: null, project });
      let shared = false;
      if (signedNow && next.slot) {
        try { await putPending(next); shared = true; } catch (e) { setError(`Your signature is added here, but Covex could not keep it for the others: ${e.message}`); }
      }
      await show(next);
      setNote(signedNow ? `Added ${signedNow} signature${signedNow === 1 ? '' : 's'} from your wallet. ${shared ? 'It is kept on Covex for the others.' : 'Pass the new link or file on.'}` : 'Your wallet had nothing to add.');
    } catch (e) { setError(e.message); }
    setBusy('');
  };

  const send = async (checkOnly) => {
    setError(''); setNote(''); setBusy(checkOnly ? 'check' : 'send');
    try {
      const body = finalBody(r, { checkOnly });
      const res = await fetch(apiUrl('/covenant/broadcast'), { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body) });
      const out = await res.json().catch(() => null);
      if (!res.ok) throw new Error(out?.error || out?.message || `The network refused it (${res.status}).`);
      setNote(checkOnly ? 'The network accepts this spend as it is. Nothing was sent.' : `Sent. Transaction ${out?.tx_id || out?.transactionId || ''}`.trim());
    } catch (e) { setError(e.message); }
    setBusy('');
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
    f.text().then(load);
  };

  // The event's compiled contracts give names to the coins and keys in the story.
  const pid = r?.u.meta?.project_id || '';
  useEffect(() => {
    if (!pid) { setProject(null); return; }
    let on = true;
    getProject(pid).then((p) => { if (on) setProject(p || null); }).catch(() => {});
    return () => { on = false; };
  }, [pid]);
  const story = r ? storyOf(r, { xonly, project }) : null;
  const mineLeft = r && xonly ? requestFor(r, xonly) : null;

  return (
    <div className="relative pb-24 cosign-page">
      <div className="mx-auto w-full max-w-3xl px-5 sm:px-8">
        <header className="pt-10 sm:pt-14">
          <p className="mb-4 text-[11px] font-bold uppercase tracking-[0.22em] text-kaspa-green">Co-signed spend</p>
          <h1 className="h-display text-white">A spend more than one person signs</h1>
          <p className="mt-4 text-[16px] leading-[1.7] text-[#c9ced6]">
            Each person adds their own signature in Covex Wallet and passes the link or file on. The spend cannot be changed after the first signature, and Covex never holds a key.
          </p>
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
                  <button type="button" className="cs-btn cs-btn-ghost" onClick={() => load(`slot.${w.id}`)}>Open</button>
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
              <button type="button" className="cs-btn" disabled={!paste.trim()} onClick={() => load(paste)}>Open</button>
              <button type="button" className="cs-btn cs-btn-ghost" onClick={() => fileRef.current?.click()}>Open a file</button>
            </div>
          </section>
        ) : (
          <>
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
                {status?.complete ? 'Every signature is in. Anyone can send it now.' : `${status?.signed ?? 0} in, ${status?.still_needed ?? 0} still needed.`}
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
                        {s.param === 'funding' ? 'their coins' : `coin ${s.input + 1}, ${s.param}`}{words ? `, ${words.toLowerCase()}` : ''}{s.scheme === 'ecdsa' ? ', ECDSA' : ''}
                        {s.signed ? ', signed' : s.optional ? ', optional' : ', waiting'}
                      </span>
                    </div>
                  );
                })}
              </div>
            </section>

            <section className="mt-5 rounded-xl border border-white/10 bg-white/[0.03] p-5" aria-label="Actions">
              <div className="flex flex-wrap gap-2">
                {!wallet?.address ? <button type="button" className="cs-btn" onClick={openWallet}>Connect Covex Wallet</button> : null}
                {wallet?.address && mineLeft ? <button type="button" className="cs-btn" disabled={!!busy} onClick={sign}>{busy === 'sign' ? 'Waiting for Covex Wallet' : 'Sign in Covex Wallet'}</button> : null}
                {status?.complete ? <button type="button" className="cs-btn" disabled={!!busy} onClick={() => send(false)}>{busy === 'send' ? 'Sending' : 'Send to Kaspa'}</button> : null}
                {status?.complete ? <button type="button" className="cs-btn cs-btn-ghost" disabled={!!busy} onClick={() => send(true)}>Check without sending</button> : null}
                {!r.slot && Object.keys(r.sigs).length ? <button type="button" className="cs-btn cs-btn-ghost" disabled={!!busy} onClick={putOnCovex}>{busy === 'host' ? 'Putting it on Covex' : 'Keep it waiting on Covex'}</button> : null}
                {r.slot && xonly && r.slots.some((x) => x.scheme === 'schnorr' && x.signer === xonly) ? <button type="button" className="cs-btn cs-btn-ghost" disabled={!!busy} onClick={closeIt}>{busy === 'close' ? 'Waiting for Covex Wallet' : 'Close it on Covex'}</button> : null}
                <button type="button" className="cs-btn cs-btn-ghost" onClick={copy}>Copy link</button>
                <button type="button" className="cs-btn cs-btn-ghost" onClick={download}>Download file</button>
                <button type="button" className="cs-btn cs-btn-ghost" onClick={() => fileRef.current?.click()}>Join another copy</button>
              </div>
              {wallet?.address && !mineLeft && !status?.complete ? <p className="mt-3 text-[14px] text-[#c9ced6]">Your wallet has nothing to sign here. Pass the link on to the people still waiting.</p> : null}
              {r.slot ? <p className="mt-4 text-[14px] text-[#c9ced6]">This spend waits on Covex until {new Date(r.expires_ms || 0).toLocaleString()}. Covex keeps only the unsigned spend and signatures that verify, never a key.</p> : null}
              <label className="mt-4 block text-[13px] text-[#8b919a]" htmlFor="cosign-link">Link to pass on</label>
              <input id="cosign-link" readOnly className="mt-1 w-full rounded-lg border border-white/15 bg-black/40 p-2 font-mono text-[12px] text-white" value={status?.slot?.link || status?.link || ''} onFocus={(e) => e.target.select()} />
              <p className="mt-3 text-[13px] text-[#8b919a] break-all">Spend id {r.id}</p>
            </section>
          </>
        )}
        <input ref={fileRef} type="file" accept="application/json,.json" hidden onChange={onFile} />
        {note ? <p className="mt-4 text-[15px] text-kaspa-green" role="status">{note}</p> : null}
        {error ? <p className="mt-4 text-[15px] text-[#ff8a7a]" role="alert">{error}</p> : null}
      </div>
    </div>
  );
}
