import { addressHint } from '../lib/addressHint.js';
import { SITE_TAB_TITLE } from '../siteRules.js';
import { receiveSpend, spendScope } from '../lib/spendTransfer.js';
import RecoveryDownload from '../components/RecoveryDownload.jsx';
import { kas } from '../lib/platform/txSign.js';
// CosignPage.jsx (wallet stream, G2). /cosign#<share code>: a spend that needs more than one
// person's signature. Anyone with the link reads what the spend does in plain words, adds their
// own signatures in Covex Wallet, and passes the new link or file on. Once every signature is in,
// anyone can send it. The code stays after the # so it never reaches a server; Covex keeps no key.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useWallet } from '../components/WalletContext';
import { useSpendApproval } from '../lib/useSpendApproval.js';
import { SpendFeedback } from '../components/SpendApproval.jsx';
import { boundedApproval } from '../lib/signingRequest.js';
import { submitCovenantSpend } from '../lib/submitCovenantSpend.js';
import { getProject, postHintSoon } from '../lib/platform/api.js';
import { decodeCvx1, p2pkSpkHex } from '../lib/platform/codec.js';
import { xonlyOfAddress } from '../lib/claim/claimModel.js';
import { openPartial, partialSummary, signMine, statusOf, storyOf } from '../lib/platform/cosign.js';
import { cosignBody, inspectCosign, remainingRequest, signingCoverage, verifyCosignCoins } from '../lib/platform/cosignReview.js';
import { exchangeAccounts, exchangeSlots, signingRequestFile, signatureReplyFile, importSignatureReply } from '../lib/platform/cosignExchange.js';
import { isContractInput, mergePartials, slotIsFor, fileText, fileName } from '../lib/platform/partialSpend.js';
import { putPending, listPending, closePending } from '../lib/platform/pendingSlot.js';
import { addressFromScriptHex } from '../wallet/core/txReview.js';
import { sighashWords } from '../wallet/core/sighash.js';
import './cosignPage.css';

const openWallet = () => { if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('covex:open-wallet-drawer')); };

export function reportCosignHint(r, body, out, { checkOnly = false, postHint = postHintSoon } = {}) {
  if (checkOnly || !out?.txid) return false;
  const pid = r?.u?.meta?.project_id || r?.meta?.project_id || '';
  const ph = String(body?.transaction?.payload || '');
  if (!pid || !decodeCvx1(ph)) return false;
  Promise.resolve(postHint({ project_id: pid, txid: out.txid, payload_hex: ph })).catch(() => {});
  return true;
}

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

function saveJson(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type:'application/json' }));
  const a = document.createElement('a');
  a.href = url; a.download = name; a.rel = 'noopener';
  document.body.appendChild(a); a.click(); a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function FileExchange({ read, busy, connected, onExport, onImport }) {
  const [picked, setPicked] = useState('');
  const inputRef = useRef(null);
  const { waiting, signed } = exchangeAccounts(read);
  const accounts = [...new Set([...waiting, ...signed])];
  const account = [picked, connected].find(key => accounts.includes(key)) || accounts[0];
  if (!account || read.dropped?.length) return null;
  let coverage = [];
  let reason;
  let canReply = false;
  const keys = new Set();
  for (const [available, isSigned] of [[waiting,false],[signed,true]]) {
    if (!available.includes(account)) continue;
    try {
      const slots = exchangeSlots(read, account, isSigned);
      for (const slot of slots) if (slot.scheme === 'ecdsa') keys.add(slot.signer);
      if (isSigned) canReply = true;
      else coverage = signingCoverage(remainingRequest(read, account), read.u.tx.outputs.length);
    } catch (error) { reason = error.message; }
  }
  return <details className="mt-4 text-sm text-[#c9ced6]">
    <summary className="cursor-pointer py-3 font-medium text-white">Exchange signing files</summary>
    <p>Use a signer that supports Covex requests. Compare the spend ID and all inputs and outputs independently. A signature can authorize a spend. Share files privately.</p>
    <label className="mt-4 block">Participant
      <select value={account} onChange={event => setPicked(event.target.value)} disabled={busy}
        className="mt-1 block min-h-11 w-full rounded-lg border border-white/15 bg-[#15171a] px-3 text-white">
        {accounts.map((key,i) => <option value={key} key={key}>{i+1} {addressHint(keyAddress(key))}</option>)}
      </select>
    </label>
    <code className="mt-2 block break-all text-xs">{keyAddress(account)}</code>
    {[...keys].map(key => <code key={key} className="mt-2 block break-all text-xs">ECDSA key {key}</code>)}
    {coverage.length > 0 && <ul className="my-3 grid gap-2">
      {coverage.map(line => <li key={line}>{line}</li>)}
    </ul>}
    {reason && <p className="mt-2" role="alert">{reason}</p>}
    <div className="mt-3 flex flex-wrap gap-2">
      {coverage.length > 0 && <>
        <button type="button" className="cs-btn cs-btn-ghost" disabled={busy} onClick={() => onExport('request', account)}>Save signing request</button>
        <button type="button" className="cs-btn cs-btn-ghost" disabled={busy} onClick={() => inputRef.current?.click()}>Import signature reply</button>
      </>}
      {canReply && <button type="button" className="cs-btn cs-btn-ghost" disabled={busy} onClick={() => onExport('reply', account)}>Save signature reply</button>}
    </div>
    <input ref={inputRef} aria-label="Signature reply file" type="file" accept="application/json,.json" hidden onChange={event => onImport(event, account)} />
    <p className="mt-3 text-xs">Saving a request checks the coins online. Import a compact reply or an exact signedJson reply with its spend ID. Covex verifies the signatures locally. Keep a copy of the full Co-sign file to resume.</p>
  </details>;
}

export default function CosignPage() {
  const wallet = useWallet();
  const [initialScope] = useState(()=>spendScope(wallet));
  const [r, setR] = useState(null);
  const [status, setStatus] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const loadSequence = useRef(0);
  const [note, setNote] = useState('');
  const [paste, setPaste] = useState('');
  const [loadedProject, setProject] = useState(null);
  const [pending, setWaiting] = useState(null);
  const fileRef = useRef(null);
  const account = wallet?.address;
  const xonly = useMemo(() => (account ? xonlyOfAddress(account) || '' : ''), [account]);
  const waiting = pending?.signer === xonly ? pending.rows : null;

  const flow = useSpendApproval([wallet?.address, wallet?.activeWalletId, wallet?.appNetwork, wallet?.networkMismatch?.wallet, r?.id].join('/'), wallet);
  const busy = flow.busy || loading || !!flow.txid;
  const show = useCallback(async (next, signal, sequence) => {
    const details = inspectCosign(next);
    const st = await boundedApproval(() => statusOf(next, { origin: window.location.origin }),
      12000, 'Could not prepare the share file. Reopen this spend.', signal);
    signal?.throwIfAborted();
    if (sequence !== undefined && sequence !== loadSequence.current) return;
    // Keep an imported fragment intact for wallet return. Do not write added
    // signatures or a pasted file into the URL or browser history.
    setR(next);
    setStatus({ ...st, details });
  }, []);

  const load = useCallback(async (source, previous = null, signal, participant = null) => {
    const sequence = ++loadSequence.current;
    setError(''); setNote(''); setLoading(true);
    try {
      const text = typeof source === 'string' ? source :
        await boundedApproval(() => source.text(), 10000, 'Reading the file timed out.', signal);
      const next = participant ? importSignatureReply(previous, participant, text)
        : await boundedApproval(() => openPartial(text), 18000, 'Opening this spend timed out. Check your connection.', signal);
      const join = !!previous && !participant;
      if (sequence !== loadSequence.current) return;
      await show(join ? mergePartials(previous, next) : next, signal, sequence);
      if (sequence !== loadSequence.current) return;
      setPaste('');
      if (participant) setNote('Reply verified on this device. Download the updated file to share it.');
      if (join) setNote('Joined the signatures of both copies.');
    } catch (e) {
      if (!signal?.aborted && sequence === loadSequence.current) setError(e.message);
    } finally { if (!signal?.aborted && sequence === loadSequence.current) setLoading(false); }
  }, [show]);

  useEffect(() => {
    window.scrollTo(0, 0);
    document.title = SITE_TAB_TITLE;
    const code = window.location.hash.slice(1);
    const token = window.history.state?.usr?.spendTransfer;
    if (!token && !code) return;
    const controller = new AbortController();
    Promise.resolve().then(() => {
      if (controller.signal.aborted) return;
      const source = token ? receiveSpend(token, initialScope) : code;
      if (!source) setError('This transfer expired or the account changed. Reopen the original file.');
      else load(source, null, controller.signal);
    });
    return () => controller.abort();
  }, [load, initialScope]); // Initial link only. Adding a local signature must not reload the original link.

  useEffect(() => {
    if (!xonly || r) return undefined;
    let on = true;
    boundedApproval(() => listPending({ signer: xonly }), 15000, 'Reading pending spends timed out.')
      .then(rows => { if (on) setWaiting({ signer:xonly, rows }); })
      .catch(() => { if (on) setError('Could not read waiting spends. Open a file or retry when online.'); });
    return () => { on = false; };
  }, [xonly, r]);

  const doAction = (kind, participant) => {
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
      const route = window.location.href;
      const current = () => {
        signal.throwIfAborted();
        if (window.location.href !== route) throw new Error('The active page changed. Review the spend again.');
      };
      if (kind === 'request' || kind === 'reply') {
        if (kind === 'request') {
          await wait('Checking the selected coins against the node', () => verifyCosignCoins(r, { signal }));
        }
        current();
        const file = kind === 'request' ? signingRequestFile(r, participant) : signatureReplyFile(r, participant);
        saveJson(`covex-${kind}-${r.id.slice(0,12)}-${participant.slice(0,8)}.json`, JSON.stringify(file, null, 2));
        return { message:kind === 'request' ? 'Request prepared. No signatures were requested from this wallet.' : 'Verified signatures prepared for download.' };
      }
      const summary = partialSummary(r, xonly);
      const unrecognized = story.inputs.filter(x => x.kind === 'covenant' && !x.call);
      const reviewNote = unrecognized.length
        ? ` Verify the rules and arguments independently for ${unrecognized.length === 1 ? 'input' : 'inputs'} ${unrecognized.map(x => x.i + 1).join(', ')}.` : '';
      const reviewSpend = (action, purpose) => review({
        ...summary,
        reviewNote,
        walletInputs: summary.fromWallet,
        toWallet: summary.rows.filter(row => xonly && row.spk === p2pkSpkHex(xonly)).reduce((n, row) => n + row.sompi, 0n),
      }, action, wallet?.address, purpose);
      if (kind === 'sign') {
        const coverage = signingCoverage(remainingRequest(r, xonly), r.u.tx.outputs.length).join(' ');
        await reviewSpend('Continue to wallet', coverage + ' ' + (r.slot
          ? 'Your verified signatures will be shared with the other signers on Covex. Anyone can submit a complete spend.'
          : 'Signing does not submit the spend. Anyone with a complete signed copy can submit it.'));
        const signTransactionInputs = (tx, inputs, opts) => wallet.signTransactionInputs(tx, inputs, opts, signal);
        const { r: next, signedNow } = await wait('Checking the coins, then waiting for wallet approval', () =>
          signMine(r, { wallet: { signTransactionInputs }, xonly, ask: null, project, signal, current }), 205000);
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
      const body = cosignBody(r, { checkOnly });
      if (!checkOnly) await reviewSpend('Send to Kaspa', 'This spend is fully signed. Sending it submits the transaction to Kaspa.');
      current();
      await wait('Checking input amounts, locks and bindings against the node', () => verifyCosignCoins(r, { signal }));
      current();
      if (checkOnly) progress('Checking the spend without submitting');
      else {
        commit('Submitting to Kaspa. Keep this page open.');
      }
      const out = await submitCovenantSpend(body, { signal, accountAddress:account });
      reportCosignHint(r, body, out, { checkOnly });
      return checkOnly ? { message: 'The engine accepted this spend. Nothing was sent.' }
        : { txid: out.txid, message: 'Kaspa accepted the transaction. Confirmation is pending.' };
    });
  };

  const copy = async () => {
    try { await navigator.clipboard.writeText(status.slot?.link || status.link); setNote('Link copied.'); } catch { setError('This browser did not allow copying. Select the link and copy it.'); }
  };

  const download = () => saveJson(fileName(r), fileText(r));

  const onFile = (e, participant = null) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f || busy) return;
    if (participant && f.size > 65536) { setError('Choose a JSON signature reply under 64 KiB.'); return; }
    if (f.size > 1024 * 1024) { setError('That file is too large to be a Covex spend.'); return; }
    load(f, r, undefined, participant);
  };

  // The event's compiled contracts give names to the coins and keys in the story.
  const pid = r?.u.meta?.project_id || '';
  const project = loadedProject?.pid === pid ? loadedProject.data : null;
  useEffect(() => {
    if (!/^[a-f0-9]{64}$/.test(pid)) return;
    let on = true;
    boundedApproval(() => getProject(pid), 10000, 'Project lookup timed out.').then((p) => { if (on) setProject({ pid, data:p || null }); }).catch(() => {});
    return () => { on = false; };
  }, [pid]);
  const story = r ? storyOf(r, { xonly, project }) : null;
  const request = useMemo(() => {
    try { return { mineLeft: r && xonly ? remainingRequest(r, xonly) : null }; }
    catch (e) { return { error: e.message }; }
  }, [r, xonly]);
  const mineLeft = request.mineLeft;

  return (
    <div className="relative pb-24 cosign-page">
      <div className="mx-auto w-full max-w-3xl px-5 sm:px-8">
        <header className="pt-6 sm:pt-10">
          <h1 className="font-semibold text-white">Co-sign a spend</h1>
          <p className="mt-3 text-[15px] leading-relaxed text-[#c9ced6]">
            Compare the spend ID and check which inputs and outputs each signature covers. Each signer uses Covex Wallet and passes on the link or file.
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
                  <button type="button" className="cs-btn cs-btn-ghost" disabled={!!busy} onClick={() => load(`slot.${w.id}`)}>Open</button>
                </div>
              ))}
            </div>
          </section>
        ) : null}

        {!r ? (
          <section className="cosign-entry" aria-label="Open a spend">
            <label htmlFor="cosign-code" className="font-semibold text-white">Paste a link or code</label>
            <textarea id="cosign-code" aria-label="Link or code" autoComplete="off" spellCheck={false} className="mt-3 w-full rounded-lg border border-white/15 bg-black/40 p-3 font-mono text-[13px] text-white" rows={3} value={paste} onChange={(e) => setPaste(e.target.value)} />
            <div className="mt-3 cosign-open">
              <button type="button" className="cs-btn" disabled={!!busy || !paste.trim()} onClick={() => load(paste)}>Open</button>
              <button type="button" className="cs-btn cs-btn-ghost" disabled={!!busy} onClick={() => fileRef.current?.click()}>Open a file</button>
            </div>
            {!wallet?.address && <p className="cosign-connect"><button type="button" className="cs-btn cs-btn-ghost" onClick={openWallet}>Connect Covex Wallet</button> to see pending spends.</p>}
          </section>
        ) : (
          <>
            {r.dropped?.length ? <p role="alert">This copy contained signatures that did not verify. They were excluded. Ask the signers for a corrected copy.</p> : null}
            <section className="mt-8 rounded-xl border border-white/10 bg-white/[0.03] p-5" aria-label="What this spend does">
              <h2 className="text-lg font-semibold text-white">Review this spend</h2>
              <p className="mt-2 text-sm text-[#c9ced6]">Spend ID <code className="break-all">{r.id}</code></p>
              {r.u.meta?.project ? <p className="text-[13px] uppercase tracking-[0.14em] text-[#8b919a]">{r.u.meta.project}</p> : null}
              {r.u.meta?.note ? <p className="mt-2 text-[16px] text-white"><span className="text-[#8b919a]">Purpose: </span>{r.u.meta.note}</p> : null}
              <div className="mt-3 grid gap-2">
                {story.lines.map((line, i) => <p key={i} className="text-[15px] leading-[1.55] text-[#e6e8ed] break-words">{line}</p>)}
              </div>
              {status?.details && <details className="mt-4 border-t border-white/10 pt-2 text-sm text-[#c9ced6]">
                <summary className="cursor-pointer py-3 text-white">Inputs, locks and mass</summary>
                <p>These details come from the spend file. Covex checks the original coins against the node when you continue.</p>
                {status.details.inputs.map((coin, i) => <div key={coin.point} className="mt-3 grid gap-1">
                  <strong className="text-white">{coin.contract ? 'Contract' : 'Wallet'} input {i+1} <span className="ml-2">{kas(coin.value)}</span></strong>
                  <code className="break-all">{coin.point}</code>
                  <span className="break-all">{coin.address}</span>
                  {coin.covenant && <span className="break-all">Covenant ID <code>{coin.covenant}</code></span>}
                  <span>Sequence {r.u.tx.inputs[i].sequence}<br/>Budget {coin.compute_budget}</span>
                  {coin.contract && <details><summary className="cursor-pointer py-2">Arguments and redeem script</summary>
                    <code className="block break-all">{coin.signature_script_hex}</code>
                  </details>}
                </div>)}
                <p className="mt-4">Lock time {r.u.tx.lockTime}<br/>Relay mass {status.details.mass}<br/>Storage mass {status.details.storage}</p>
                <p>Network fee {kas(status.details.fee)}<br/>Estimated fee {kas(status.details.estimate)}</p>
              </details>}
            </section>

            <section className="mt-5 rounded-xl border border-white/10 bg-white/[0.03] p-5" aria-label="Signatures">
              <h2 className="text-lg font-semibold text-white">Signatures</h2>
              <p className="mt-1 text-[15px] text-[#c9ced6]">
                {flow.txid ? 'Signed. Check the transaction status below.' : status?.complete ? 'Signature requirements met. Check the spend before sending.' : `${status?.signed ?? 0} in, ${status?.still_needed ?? 0} still needed.`}
              </p>
              <div className="mt-3 grid gap-2">
                {r.slots.map((s) => {
                  const words = s.sighash !== 1 ? sighashWords(s.sighash, { inputIndex: s.input, outputCount: r.u.tx.outputs.length }).title : '';
                  return (
                    <div key={s.n} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-t border-white/10 pt-2">
                      <span className="min-w-0 break-all font-mono text-[13px] text-[#e6e8ed]" title={keyAddress(s.signer)}>
                        {xonly && slotIsFor(s, xonly) ? 'You' : <span className="break-all">{keyAddress(s.signer)}</span>}
                      </span>
                      <span className="text-[13px] text-[#c9ced6]">
                        {!isContractInput(r.u, s.input) ? `wallet input ${s.input + 1}` : `coin ${s.input + 1}, ${s.param}`}{words ? `, ${words.toLowerCase()}` : ''}{s.scheme === 'ecdsa' ? ', ECDSA' : ''}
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
                {wallet?.address && mineLeft ? <button type="button" className="cs-btn" disabled={!!busy} onClick={() => doAction('sign')}>{busy === 'sign' ? 'Signing' : 'Sign in Covex Wallet'}</button> : null}
                {status?.complete ? <button type="button" className="cs-btn" disabled={!!busy} onClick={() => doAction('send')}>{busy === 'send' ? 'Sending' : 'Send to Kaspa'}</button> : null}
                {status?.complete ? <button type="button" className="cs-btn cs-btn-ghost" disabled={!!busy} onClick={() => doAction('check')}>Check without sending</button> : null}
                {!r.slot && Object.keys(r.sigs).length ? <button type="button" className="cs-btn cs-btn-ghost" disabled={!!busy} onClick={() => doAction('host')}>{busy === 'host' ? 'Putting it on Covex' : 'Keep it waiting on Covex'}</button> : null}
                {r.slot && xonly && r.slots.some((x) => x.scheme === 'schnorr' && x.signer === xonly) ? <button type="button" className="cs-btn cs-btn-ghost" disabled={!!busy} onClick={() => doAction('close')}>{busy === 'close' ? 'Closing' : 'Close it on Covex'}</button> : null}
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
              {!flow.txid && <FileExchange key={r.id} read={r} connected={xonly} busy={!!busy} onExport={doAction} onImport={onFile} />}

            </section>
          </>
        )}
        <input ref={fileRef} type="file" accept="application/json,.json" hidden onChange={onFile} />
        {loading && <p role="status">Reading and verifying the spend</p>}
        {note ? <p className="mt-4 text-[15px] text-kaspa-green" role="status">{note}</p> : null}
        {error ? <p className="mt-4 text-[15px] text-[#ff8a7a]" role="alert">{error}{!r && ' Check the full link or open the original Co-sign file.'}</p> : null}
        <RecoveryDownload partial />
      </div>
    </div>
  );
}
