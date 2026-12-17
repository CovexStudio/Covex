// IdeCrowd.jsx (Studio). Crowd entry for pot style events: each person pays their own entry coin,
// so people who enter at the same moment never collide, and anyone merges up to 8 entries into the
// pot in one step. On by default for a covenant whose entries pay into the pot coin itself.
// Writes into covenant.sil only. Nothing here compiles, funds, signs or publishes.
import { useEffect, useMemo, useState } from 'react';
import { CROWD_MAX, CROWD_RECEIPT_SOURCE, CROWD_TICKET_SOURCE, hasCrowd, potEntries, readCrowd, removeCrowd, stateFields, writeCrowd } from '../../lib/crowdEntry.js';

export default function IdeCrowd({ source, hasSource, onWrite, onOpenSource, funded }) {
  const src = String(source ?? '');
  const pots = useMemo(() => potEntries(src), [src]);
  const now = useMemo(() => readCrowd(src), [src]);
  const ints = useMemo(() => stateFields(src).filter((f) => f.type === 'int').map((f) => f.name), [src]);
  const guess = ints.find((n) => /entr|ticket|count|player|joined/i.test(n)) || '';
  const [on, setOn] = useState(true);
  const [entryKas, setEntryKas] = useState(now?.entryKas || '1');
  const [counter, setCounter] = useState(now ? now.counter : guess);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  useEffect(() => { if (now) { setEntryKas(now.entryKas); setCounter(now.counter); setOn(true); } }, [now?.entryKas, now?.counter]);
  if (!hasSource || (!pots.length && !hasCrowd(src))) return null;
  const write = () => {
    if (!on) {
      const next = removeCrowd(src);
      if (next === src) { setMsg('Nothing changed.'); setErr(''); return; }
      onWrite(next); setErr(''); setMsg('Crowd entry is removed from covenant.sil. Nothing is compiled or deployed.');
      return;
    }
    const r = writeCrowd(src, { entryKas, counter });
    if (!r.ok) { setErr(r.error); setMsg(''); return; }
    if (r.source === src) { setMsg('Nothing changed.'); setErr(''); return; }
    onWrite(r.source); setErr(''); setMsg('Written into covenant.sil. Nothing is compiled or deployed.');
  };
  const copy = (text) => { try { navigator.clipboard?.writeText(text); setMsg('Copied.'); } catch { /* clipboard blocked */ } };
  return (
    <section className="ide-settle ide-crowd" data-testid="ide-crowd" aria-labelledby="ide-crowd-h">
      <h3 className="ide-h3" id="ide-crowd-h">Crowd entry</h3>
      {!now ? <p className="ide-warn" data-testid="ide-crowd-warn">{pots.join(', ')} pays into this coin itself, so two people who enter at the same moment collide and one of them has to sign again.</p> : null}
      <p className="ide-fine">With crowd entry each person pays their own entry coin, so any number of people can enter at the same moment. Anyone can then add up to {CROWD_MAX} entries to this coin in one step, and each person gets a receipt coin of 1 KAS that proves their entry. An entry that is never added goes back to its owner after the reclaim height they chose.</p>
      <label className="ide-row"><input type="checkbox" checked={on} onChange={(e) => { setOn(e.target.checked); setMsg(''); setErr(''); }} data-testid="ide-crowd-on" /> <span>Use crowd entry</span></label>
      {on ? (
        <>
          <label className="ide-fine" htmlFor="ide-crowd-kas">Each person puts in (KAS)</label>
          <input id="ide-crowd-kas" className="rs-input" inputMode="decimal" value={entryKas} onChange={(e) => { setEntryKas(e.target.value); setMsg(''); setErr(''); }} data-testid="ide-crowd-kas" />
          <label className="ide-fine" htmlFor="ide-crowd-count">Field that counts entries</label>
          <select id="ide-crowd-count" className="rs-input" value={counter} onChange={(e) => setCounter(e.target.value)} data-testid="ide-crowd-count">
            <option value="">None</option>
            {ints.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
          <p className="ide-fine">Each entry coin holds the amount above plus the 1 KAS receipt and 0.02 KAS for the network fee of adding it. Add crowd_ticket and crowd_receipt below as companions of this contract when you publish. Your payout should count receipt coins as entries.</p>
          <details className="ide-crowd-src"><summary>crowd_ticket.sil</summary><pre className="ide-code-inline ide-wrap">{CROWD_TICKET_SOURCE}</pre><button type="button" className="ide-btn ide-btn-sm" onClick={() => copy(CROWD_TICKET_SOURCE)}>Copy</button></details>
          <details className="ide-crowd-src"><summary>crowd_receipt.sil</summary><pre className="ide-code-inline ide-wrap">{CROWD_RECEIPT_SOURCE}</pre><button type="button" className="ide-btn ide-btn-sm" onClick={() => copy(CROWD_RECEIPT_SOURCE)}>Copy</button></details>
        </>
      ) : null}
      <div className="ide-row ide-settle-acts">
        <button type="button" className="ide-btn ide-btn-sm ide-btn-primary" onClick={write} data-testid="ide-crowd-apply">{on ? 'Write into covenant.sil' : 'Remove from covenant.sil'}</button>
        <button type="button" className="ide-btn ide-btn-sm" onClick={onOpenSource}>Open covenant.sil</button>
      </div>
      {err ? <p className="ide-err" role="alert">{err}</p> : null}
      {msg ? <p className="ide-fine" role="status">{msg}</p> : null}
      {funded ? <p className="ide-fine">This covenant is already on chain. A change here is a new version of the source. The coin on chain keeps the rules it was funded with.</p> : null}
    </section>
  );
}
