import { useEffect, useMemo, useState } from 'react';
import { readTx } from '../../lib/platform/api.js';
import { readCall, stateOfRedeem } from '../../lib/platform/covenantKit.js';
import { contractFrom, stateRows } from './ideTx.js';
import { kasText } from './ideChain.js';

const short = (h) => (h && h.length > 18 ? h.slice(0, 8) + '…' + h.slice(-8) : h || '');
const shown = (v) => (typeof v === 'bigint' ? v.toLocaleString('en-US') : typeof v === 'boolean' ? (v ? 'yes' : 'no') : Array.isArray(v) ? v.map(shown).join(', ') : String(v ?? ''));
const words = (s) => String(s || '').replace(/_/g, ' ');
// Show types the way the SilverScript source writes them (byte[32]), the same as the Covenant panel.
const silverType = (t) => String(t ?? '').replace(/\bfixed_bytes\((\d+)\)/g, 'byte[$1]').replace(/\bbyte\b(?!\[)/g, 'byte[1]').replace(/\bdynamic_array\((.+)\)/g, '$1[]');

export function readStep(contract, tx, coinNow) {
  const inputs = tx.inputs.map((i) => {
    let call = null; let before = null;
    if (contract && i.signature_script) {
      try { call = readCall(contract, i.signature_script); } catch { call = null; }
      if (call?.redeemHex && contract.fields.length) { try { before = stateOfRedeem(contract, call.redeemHex); } catch { before = null; } }
    }
    return { ...i, call, before };
  });
  const keeps = (o) => !!(o.covenant_id && coinNow?.covenant_id && o.covenant_id === String(coinNow.covenant_id).toLowerCase());
  const outputs = tx.outputs.map((o, n) => ({ ...o, n, keeps: keeps(o) }));
  let after = null;
  const nowTx = String(coinNow?.tx_id || coinNow?.txid || '').toLowerCase();
  if (contract && nowTx === tx.txid && coinNow?.redeem_hex && contract.fields.length) { try { after = stateOfRedeem(contract, coinNow.redeem_hex); } catch { after = null; } }
  return { ...tx, inputs, outputs, after };
}

export default function IdeInspector({ facts, coin, isDraft, onRefresh }) {
  const contract = useMemo(() => contractFrom(facts), [facts]);
  const redeem = coin?.redeem_hex || (isDraft ? facts?.scriptHex : '');
  const rows = useMemo(() => stateRows(facts, redeem), [facts, redeem]);
  const nowTx = String(coin?.tx_id || coin?.txid || '').toLowerCase();
  const [q, setQ] = useState('');
  const [trail, setTrail] = useState([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => { if (!q && nowTx) setQ(nowTx); }, [nowTx]);

  const look = async (id, push = false) => {
    const t = String(id || '').trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(t)) { setErr('A transaction id is 64 hex characters.'); return; }
    setBusy(true); setErr('');
    try {
      const tx = await readTx(t);
      const step = readStep(contract, tx, coin);
      setTrail((tr) => (push ? [...tr, step] : [step]));
      setQ(t);
    } catch (e) { setErr(String(e.message || e)); }
    setBusy(false);
  };
  const step = trail[trail.length - 1];

  return (
    <div className="ide-insp ide-inspector" data-testid="ide-inspector">
      <h4 className="ide-insp-h">State now</h4>
      {!facts ? <p className="ide-fine">The state opens once the covenant compiles.</p> : !redeem ? <p className="ide-fine">No coin on chain yet. Fund the covenant, or make a coin in Simulate to try your page.</p> : (
        <>
          <p className="ide-fine">{coin?.redeem_hex ? 'Read from the coin on chain' + (nowTx ? ', transaction ' + short(nowTx) : '') + (coin?.value_sompi != null ? ', holding ' + kasText(coin.value_sompi) : '') + '.' : 'Starting state of this draft, before it is funded.'}</p>
          {rows.ok && rows.rows.length ? (
            <table className="ide-insp-table"><thead><tr><th scope="col">Field</th><th scope="col">Type</th><th scope="col">Value</th></tr></thead>
              <tbody>{rows.rows.map((r) => <tr key={r.name}><td>{words(r.name)}</td><td className="ide-fine ide-insp-type">{silverType(r.type)}</td><td><code>{r.value}</code></td></tr>)}</tbody></table>
          ) : <p className="ide-fine">{rows.reason || 'This covenant keeps no state.'}</p>}
        </>
      )}
      <div className="ide-row"><button type="button" className="ide-btn ide-btn-sm" onClick={onRefresh}>Refresh</button></div>
      <h4 className="ide-insp-h">Read a transaction</h4>
      <form className="ide-insp-look" onSubmit={(ev) => { ev.preventDefault(); look(q); }}>
        <label className="ide-insp-f ide-insp-wide"><span>Transaction id</span><input className="ide-input" value={q} onChange={(ev) => setQ(ev.target.value)} placeholder="64 hex characters" spellCheck="false" data-testid="ide-inspector-q" /></label>
        <button type="submit" className="ide-btn ide-btn-mint ide-btn-sm" disabled={busy}>{busy ? 'Reading' : 'Read it'}</button>
      </form>
      {err ? <p className="ide-sil-out is-bad" role="alert">{err}</p> : null}
      {trail.length > 1 ? (
        <div className="ide-row" aria-label="Steps you walked back">{trail.map((s, i) => <button key={s.txid + i} type="button" className={'ide-btn ide-btn-sm' + (i === trail.length - 1 ? ' is-on' : '')} onClick={() => setTrail(trail.slice(0, i + 1))}>{i === 0 ? 'Start' : 'Back ' + i}</button>)}</div>
      ) : null}
      {step ? (
        <div className="ide-insp-step" data-testid="ide-inspector-step">
          <p className="ide-fine">{short(step.txid)}, {step.accepted ? 'accepted' : 'not accepted yet'}{step.block_time ? ', ' + new Date(step.block_time).toLocaleString() : ''}.</p>
          <h5 className="ide-insp-h5">Inputs</h5>
          <ul className="ide-insp-io">
            {step.inputs.map((i, n) => (
              <li key={n}>
                <span>{n + 1}. Spends {short(i.txid)} output {i.index}</span>
                {i.call ? <span className="ide-mint"> through {words(i.call.entry)}</span> : i.signature_script ? <span className="ide-fine"> (not this covenant, or a key spend)</span> : null}
                {i.call && Object.keys(i.call.args).length ? <ul className="ide-insp-args">{Object.entries(i.call.args).map(([k, v]) => <li key={k}>{words(k)}: <code>{short(shown(v))}</code></li>)}</ul> : null}
                {i.before ? <ul className="ide-insp-args">{Object.entries(i.before).map(([k, v]) => { const a = step.after ? shown(step.after[k]) : null; const b = shown(v); return <li key={k}>{words(k)}: <code>{short(b)}</code>{a !== null && a !== b ? <> to <code className="ide-mint">{short(a)}</code></> : null}</li>; })}</ul> : null}
                <button type="button" className="ide-btn ide-btn-sm" onClick={() => look(i.txid, true)} disabled={busy}>Read the step before</button>
              </li>
            ))}
          </ul>
          <h5 className="ide-insp-h5">Outputs</h5>
          <ul className="ide-insp-io">{step.outputs.map((o) => <li key={o.n}>{o.n + 1}. {kasText(o.amount)} {o.keeps ? <span className="ide-mint">keeps this covenant</span> : o.covenant_id ? <span>to covenant {short(o.covenant_id)}</span> : <span className="ide-fine">to script {short(o.script)}</span>}</li>)}</ul>
          {step.after ? <p className="ide-fine">This is the latest step: the state after it is the state now.</p> : null}
        </div>
      ) : null}
    </div>
  );
}
