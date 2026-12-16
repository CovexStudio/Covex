// IdeSettle.jsx (Studio finish, 2026-12-16). Staged only.
// Settlement protections in the Studio workspace, the same options as Build under Add a rule:
// M of N signers, a challenge window before payout, and a full refund fallback. Shows what
// covenant.sil carries now and writes changes into covenant.sil with the same writer Build uses.
// Nothing here compiles, funds, signs or publishes.
import { useEffect, useMemo, useState } from 'react';
import ResultSettings from '../../components/ResultSettings.jsx';
import { readResolution } from '../../lib/resolutionRule.js';
import { describeResolution } from '../../lib/resolutionWords.js';
import { formOf, writeSettlement } from './ideSettle.js';

export default function IdeSettle({ source, hasSource, onWrite, onOpenSource, funded }) {
  const src = String(source ?? '');
  const read = useMemo(() => readResolution(src), [src]);
  const current = useMemo(() => JSON.stringify(formOf(read)), [read]);
  const [draft, setDraft] = useState(() => formOf(read));
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  useEffect(() => { setDraft(JSON.parse(current)); setMsg(''); setErr(''); }, [current]);
  const rows = useMemo(() => {
    if (!read) return [];
    try { return describeResolution(read.settings); } catch { return []; }
  }, [read]);
  const changed = JSON.stringify(draft) !== current;
  const locked = !!read && !read.matches;
  const apply = () => {
    const r = writeSettlement(src, draft);
    if (!r.ok) { setErr(r.error || 'The settings could not be written.'); setMsg(''); return; }
    if (r.source === src) { setMsg('Nothing changed.'); setErr(''); return; }
    onWrite(r.source);
    setErr('');
    setMsg(draft.attest === 'value' ? 'Written into covenant.sil. Nothing is compiled or deployed.' : 'The result settings are removed from covenant.sil. Nothing is compiled or deployed.');
  };
  return (
    <section className="ide-settle" data-testid="ide-settle" aria-labelledby="ide-settle-h">
      <h3 className="ide-h3" id="ide-settle-h">Settlement protections</h3>
      <p className="ide-fine">The same options as Build under Add a rule: M of N signers, a challenge window before payout, and a full refund fallback.</p>
      {!hasSource ? (
        <p className="ide-warn">This covenant has no source in this browser, so its settlement protections cannot be read or changed here.</p>
      ) : (
        <>
          <p className="ide-settle-now" data-testid="ide-settle-now">
            {read ? `Now in covenant.sil: ${read.settings.needed} of ${read.settings.signers} signers${Number(read.settings.window) > 0 ? `, a challenge window of ${read.settings.window} DAA` : ', no challenge window'}${Number(read.settings.refundDaa) > 0 ? `, refunds after DAA ${read.settings.refundDaa}` : ', no refund deadline'}.` : 'Now in covenant.sil: no result settings. The signers sign the spend itself.'}
          </p>
          {read && rows.length ? (
            <dl className="ide-settle-rows">{rows.map((r) => <div key={r.label} className="ide-settle-row"><dt>{r.label}</dt><dd>{r.text}</dd></div>)}</dl>
          ) : null}
          {locked ? <p className="ide-warn">The result settings in covenant.sil were edited by hand, so they can be read here but changed only in the source.</p> : null}
          <ResultSettings value={draft} onChange={(v) => { setDraft(v); setMsg(''); setErr(''); }} />
          <div className="ide-row ide-settle-acts">
            <button type="button" className="ide-btn ide-btn-sm ide-btn-primary" onClick={apply} disabled={!changed || locked || (!read && draft.attest !== 'value')} data-testid="ide-settle-apply">{draft.attest === 'value' ? 'Write into covenant.sil' : read ? 'Remove from covenant.sil' : 'Write into covenant.sil'}</button>
            <button type="button" className="ide-btn ide-btn-sm" onClick={onOpenSource}>Open covenant.sil</button>
          </div>
          {err ? <p className="ide-err" role="alert">{err}</p> : null}
          {msg ? <p className="ide-fine" role="status">{msg}</p> : null}
          {funded ? <p className="ide-fine">This covenant is already on chain. A change here is a new version of the source. The coin on chain keeps the rules it was funded with.</p> : null}
        </>
      )}
    </section>
  );
}
