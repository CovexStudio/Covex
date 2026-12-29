// IdeCrowd.jsx (Studio). Crowd entry for pot style events: each person pays their own entry coin,
// so people who enter at the same moment never collide, and anyone merges up to 8 entries into the
// pot in one step. On by default for a covenant whose entries pay into the pot coin itself.
// Writes into covenant.sil only. Nothing here compiles, funds, signs or publishes.
import { useMemo, useState } from 'react';
import { CROWD_MAX, CROWD_RECEIPT_SOURCE, CROWD_TICKET_SOURCE, CROWD_MERGE_FEE_SOMPI, CROWD_RECEIPT_SOMPI, crowdTicketSompi, hasCrowd, potEntries, readCrowd, removeCrowd, stateFields, writeCrowd } from '../../lib/crowdEntry.js';
import { kasText } from './ideChain.js';
import { useStudioCopy } from './ideCanvasColor.js';
import ManualCopy from './ManualCopy.jsx';

function CompanionSource({ name, source }) {
  const { copy, copied, pending, blocked } = useStudioCopy(source);
  return (
    <details className="ide-crowd-src">
      <summary>{name}</summary>
      {blocked ? <ManualCopy text={source} label={name} />
        : <pre className="ide-code-inline ide-wrap">{source}</pre>}
      <button type="button" className="ide-btn ide-btn-sm" onClick={copy}
        aria-busy={pending} aria-live="polite">{copied ? 'Copied' : 'Copy'}</button>
    </details>
  );
}

export default function IdeCrowd({ source, hasSource, onWrite, onOpenSource, funded }) {
  const src = String(source ?? '');
  const pots = useMemo(() => potEntries(src), [src]);
  const now = useMemo(() => readCrowd(src), [src]);
  const ints = useMemo(() => stateFields(src).filter((f) => f.type === 'int').map((f) => f.name), [src]);
  const guess = ints.find((n) => /entr|ticket|count|player|joined/i.test(n)) || '';
  // Edits and feedback belong to exactly the source the creator reviewed.
  const [draft, setDraft] = useState(null);
  const form = draft?.src === src ? draft : { src, on: true, entryKas: now?.entryKas || '1', counter: now ? now.counter : guess };
  const { on, entryKas, counter, msg, err } = form;
  const update = changes => setDraft({ ...form, msg: '', err: '', ...changes });
  if (!hasSource || (!pots.length && !hasCrowd(src))) return null;
  const write = () => {
    if (!on) {
      const next = removeCrowd(src);
      if (next === src) { update({ msg: 'Nothing changed.' }); return; }
      onWrite(next);
      update({ src: next, msg: 'Crowd entry removed from covenant.sil. This edit has not been compiled or deployed.' });
      return;
    }
    const r = writeCrowd(src, { entryKas, counter });
    if (!r.ok) { update({ err: r.error }); return; }
    if (r.source === src) { update({ msg: 'Nothing changed.' }); return; }
    onWrite(r.source);
    update({ src: r.source, ...readCrowd(r.source), msg: 'Updated covenant.sil. This edit has not been compiled or deployed.' });
  };
  const total = crowdTicketSompi(entryKas);
  return (
    <section className="ide-settle ide-crowd" data-testid="ide-crowd" aria-labelledby="ide-crowd-h">
      <h3 className="ide-h3" id="ide-crowd-h">Crowd entry</h3>
      {!now ? <p className="ide-warn" data-testid="ide-crowd-warn">Direct contributions through {pots.join(', ')} spend the same output. If two people submit at once, only one transaction can spend it.</p> : null}
      <p className="ide-fine">Each participant funds a separate entry. Anyone can merge up to {CROWD_MAX} entries in one transaction. Each participant then receives a receipt.</p>
      <p className="ide-fine">If an entry remains unmerged when Kaspa reaches its reclaim DAA score, the owner can sign and submit a reclaim transaction while the entry is still unspent.</p>
      <label className="ide-row"><input type="checkbox" checked={on} onChange={(e) => update({ on: e.target.checked })} data-testid="ide-crowd-on" /> <span>Use crowd entry</span></label>
      {on ? (
        <>
          <label className="ide-fine" htmlFor="ide-crowd-kas">Contribution per participant (KAS)</label>
          <input id="ide-crowd-kas" className="rs-input" inputMode="decimal" value={entryKas} onChange={(e) => update({ entryKas: e.target.value })} data-testid="ide-crowd-kas" />
          <p className="ide-fine" aria-live="polite">{total === null ? 'Enter a valid contribution to see the total.' : <><strong>{kasText(total)} per entry.</strong> This includes the contribution, {kasText(CROWD_RECEIPT_SOMPI)} for the receipt and {kasText(CROWD_MERGE_FEE_SOMPI)} for the merge fee. The network fee to create the entry is separate.</>}</p>
          <label className="ide-fine" htmlFor="ide-crowd-count">Field that counts entries</label>
          <select id="ide-crowd-count" className="rs-input" value={counter} onChange={(e) => update({ counter: e.target.value })} data-testid="ide-crowd-count">
            <option value="">None</option>
            {ints.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
          <p className="ide-fine">Include both companion contracts when you publish. Use the receipt outputs to count merged entries.</p>
          <CompanionSource name="crowd_ticket.sil" source={CROWD_TICKET_SOURCE} />
          <CompanionSource name="crowd_receipt.sil" source={CROWD_RECEIPT_SOURCE} />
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
