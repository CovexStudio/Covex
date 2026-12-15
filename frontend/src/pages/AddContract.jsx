// AddContract.jsx (creator platform). Adds one more contract to the event from its SilverScript
// source and constructor values. The coin is optional: a contract people start later has none.
// buildform G1: the values use the same fields and encoder as Build, so lists, structs, temporal,
// byte and string values are saved exactly as the compiler reads them.
import { useMemo, useState } from 'react';
import { parseContractSignature, buildConstructorArgs } from '../lib/silverContract.js';
import { valuesFromJson } from '../lib/ctorJson.js';
import { isBlank, shapeOf } from '../lib/ctorValues.js';
import CtorValueField from '../components/CtorValueField.jsx';

export default function AddContract({ onAdd, mains = [] }) {
  const [source, setSource] = useState('');
  const [vals, setVals] = useState({});
  const [json, setJson] = useState('');
  const [jsonNote, setJsonNote] = useState('');
  const [cid, setCid] = useState('');
  const [of, setOf] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const info = useMemo(() => {
    const sig = parseContractSignature(source);
    return sig ? { contract: sig.name, params: sig.params, unparsed: sig.unparsed || '' } : { contract: '', params: [], unparsed: '' };
  }, [source]);
  const pick = async (file) => {
    if (!file) return;
    setErr('');
    if (file.size > 200 * 1024) { setErr('A contract source is under 200 KB.'); return; }
    setSource(await file.text());
    setVals({});
  };
  const fillJson = () => {
    const r = valuesFromJson(info.params, json);
    const n = Object.keys(r.values).length;
    if (n) setVals((v) => ({ ...v, ...r.values }));
    setJsonNote(r.errors.length ? `${n ? `Set ${n} of ${info.params.length}. ` : ''}${r.errors.join(' ')}` : `Set ${n} of ${info.params.length} values.`);
  };
  const submit = async () => {
    setErr('');
    try {
      if (!info.contract) throw new Error('Paste a contract that starts with contract Name(...).');
      if (info.unparsed) throw new Error(`This parameter could not be read: ${info.unparsed}`);
      const built = buildConstructorArgs(info.params, vals, 'portable');
      if (built.errors) {
        const [name, msg] = Object.entries(built.errors)[0];
        throw new Error(`${name}: ${msg}.`);
      }
      const c = cid.trim().toLowerCase();
      if (c && !/^[0-9a-f]{64}$/.test(c)) throw new Error('A covenant id is 64 hex characters, or leave it empty.');
      setBusy(true);
      await onAdd({ source, args: built.args, cid: of ? '' : c, companionOf: of });
      setSource(''); setVals({}); setCid(''); setOf(''); setJson(''); setJsonNote('');
    } catch (e) { setErr(String(e.message || e).slice(0, 400)); }
    setBusy(false);
  };
  return (
    <div className="sp-card" data-testid="sp-add-contract">
      <label className="sp-field"><span>Contract source</span>
        <textarea className="sp-input sp-json" rows={8} value={source} spellCheck={false} aria-label="Contract source" onChange={(e) => { setSource(e.target.value); setVals({}); }} />
      </label>
      <label className="sp-file">
        <span className="cs-btn cs-btn-ghost cs-btn-sm">Choose a .sil file</span>
        <input type="file" accept=".sil,text/plain" aria-label="Choose a .sil file" onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ''; }} />
      </label>
      {info.contract ? <p className="ps-fine">{info.contract} takes {info.params.length} constructor {info.params.length === 1 ? 'value' : 'values'}.</p> : null}
      {info.params.length ? (
        <div className="covex-field-grid" data-testid="sp-add-values">
          {info.params.map((p) => {
            const shape = p.shape || shapeOf(p.type);
            const v = vals[p.name];
            let live = '';
            if (!isBlank(v)) { const b = buildConstructorArgs([p], { [p.name]: v }, 'portable'); live = b.errors ? b.errors[p.name] : ''; }
            return (
              <CtorValueField key={p.name} param={p} shape={shape} value={v} error={live} testPrefix="sp-add" onChange={(nv) => setVals((cur) => ({ ...cur, [p.name]: nv }))} />
            );
          })}
        </div>
      ) : null}
      {info.params.length ? (
        <details className="sp-field" data-testid="sp-add-json">
          <summary>Write the values as JSON</summary>
          <textarea className="sp-input sp-json" rows={5} value={json} spellCheck={false} aria-label="Constructor values as JSON" onChange={(e) => setJson(e.target.value)} />
          <button type="button" className="cs-btn cs-btn-ghost cs-btn-sm" disabled={!json.trim()} onClick={fillJson}>Fill the values</button>
          {jsonNote ? <span className="ps-fine" role="status">{jsonNote}</span> : null}
        </details>
      ) : null}
      {mains.length ? (
        <label className="sp-field"><span>Its coins</span>
          <select className="sp-input" data-testid="sp-add-companion-of" value={of} onChange={(e) => setOf(e.target.value)}>
            <option value="">Coins of its own</option>
            {mains.map((m) => <option key={m} value={m}>Made by {m}, never listed on their own (companion)</option>)}
          </select>
        </label>
      ) : null}
      {of ? <p className="ps-fine">Its coins come from {of} and share or name its covenant id. Covex shows its code in the details and gives it to your interface through the toolkit.</p> : (
        <label className="sp-field"><span>Covenant id of its open coin, empty if it has none yet</span>
          <input className="sp-input" value={cid} spellCheck={false} onChange={(e) => setCid(e.target.value)} />
        </label>
      )}
      {err ? <span className="sp-err" role="alert">{err}</span> : null}
      <button type="button" className="cs-btn cs-btn-sm" disabled={busy || !info.contract} onClick={submit}>{busy ? 'Compiling' : 'Add this contract'}</button>
    </div>
  );
}
