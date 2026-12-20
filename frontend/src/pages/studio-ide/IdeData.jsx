// IdeData.jsx (runtime stream). Live data for the site and cover: any public HTTPS
// JSON API, fields picked by JSON path, a refresh interval, a test fetch through Covex, and
// bindings that show a value anywhere in the site with no code. Saved as covex-data.json.
// What the site shows from an API is information for visitors only. It never settles the covenant.
import { useMemo, useState } from 'react';
import { apiUrl } from '../../lib/apiBase.js';
import { DATA_FILE, DATA_NOTE, CHAIN_FEEDS, readDataConfig, writeDataConfig, pathProblem, urlProblem, pickPath, MIN_EVERY, MAX_EVERY } from '../../lib/platform/siteData.js';

const CHAIN_FIELDS = { 'chain.locked': ['kas', 'sompi'], 'chain.daa': ['daa', 'utc', 'bps'], 'chain.bps': ['bps'], 'chain.coins': ['count'],
  'chain.output': ['covenant','contract','transaction','index','state','sompi','kas'],
  'chain.activity': ['lastKind','lastTransaction'] };
const FORMATS = [['number', 'Number'], ['compact', 'Short number'], ['kas', 'KAS from sompi'], ['percent', 'Percent'], ['text', 'Text'], ['utc', 'Time in UTC'], ['local', "Time in the visitor's zone"]];

/** Every leaf path of a JSON answer with its value, for picking fields (at most 300). */
export function leafPaths(doc, max = 300) {
  const out = [];
  const walk = (v, p, depth) => {
    if (out.length >= max || depth > 12) return;
    if (Array.isArray(v)) { v.slice(0, 20).forEach((x, i) => walk(x, `${p}[${i}]`, depth + 1)); return; }
    if (v && typeof v === 'object') { for (const k of Object.keys(v).slice(0, 60)) walk(v[k], /^[A-Za-z_$][\w$-]*$/.test(k) ? (p ? `${p}.${k}` : k) : `${p}["${k}"]`, depth + 1); return; }
    out.push({ path: p, value: v });
  };
  walk(doc, '', 0);
  return out;
}

/** The binding element for a value, as HTML text. */
export function bindingHtml({ name, format, decimals, prefix, suffix, fallback, rate }) {
  const a = [`data-covex-value="${name}"`];
  if (format) a.push(`data-format="${format}"`);
  if (decimals !== '' && decimals !== undefined) a.push(`data-decimals="${decimals}"`);
  if (rate) a.push(`data-rate="${rate}"`);
  for (const [k, v] of [['prefix', prefix], ['suffix', suffix], ['fallback', fallback]]) if (v) a.push(`data-${k}="${String(v).replace(/"/g, '&quot;')}"`);
  return `<span ${a.join(' ')}></span>`;
}

const blank = () => ({ name: '', url: '', every: 60, fields: [['value', '']] });

export default function IdeData({ files, onWrite, onInsert }) {
  const text = files[DATA_FILE]?.text || '';
  const { sources, problems } = useMemo(() => (text ? readDataConfig(text) : { sources: [], problems: [] }), [text]);
  const [edit, setEdit] = useState(blank);
  const [editing, setEditing] = useState('');
  const [test, setTest] = useState(null);
  const [busy, setBusy] = useState(false);
  const [bind, setBind] = useState({ name: '', format: 'number', decimals: '2', prefix: '', suffix: '', fallback: '', rate: '' });
  const [daa, setDaa] = useState('');
  const [qr, setQr] = useState('');

  const formProblem = (() => {
    if (!/^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(edit.name) || /^chain/i.test(edit.name)) return 'A name is 1 to 32 letters, digits, dashes or underscores, starting with a letter (not chain).';
    if (sources.some((s) => s.name === edit.name) && editing !== edit.name) return `There is already a source named ${edit.name}.`;
    const u = urlProblem(edit.url); if (u) return u;
    if (!Number.isInteger(Number(edit.every)) || edit.every < MIN_EVERY || edit.every > MAX_EVERY) return `Refresh every ${MIN_EVERY} to ${MAX_EVERY} seconds.`;
    for (const [k, p] of edit.fields) { if (!/^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(k)) return `Field name ${k || '(empty)'}: 1 to 32 letters, digits, dashes or underscores.`; const pp = pathProblem(p); if (pp) return pp; }
    return '';
  })();

  const save = () => {
    if (formProblem) return;
    const next = sources.filter((s) => s.name !== editing && s.name !== edit.name);
    next.push({ name: edit.name, url: edit.url.trim(), every: Number(edit.every), fields: Object.fromEntries(edit.fields) });
    onWrite(DATA_FILE, writeDataConfig(next));
    setEditing(''); setEdit(blank()); setTest(null);
  };
  const remove = (name) => onWrite(DATA_FILE, writeDataConfig(sources.filter((s) => s.name !== name)));
  const open = (s) => { setEditing(s.name); setEdit({ name: s.name, url: s.url, every: s.every, fields: Object.entries(s.fields) }); setTest(null); };
  const runTest = async () => {
    const u = urlProblem(edit.url);
    if (u) { setTest({ error: u }); return; }
    setBusy(true);
    try {
      const fields = edit.fields.filter(([k]) => k).map(([k, p]) => `${k}=${p}`).join(',');
      const r = await fetch(apiUrl(`/site-data-test?url=${encodeURIComponent(edit.url.trim())}&fields=${encodeURIComponent(fields)}`), { headers: { accept: 'application/json' } });
      const j = await r.json().catch(() => ({ error: `Covex answered ${r.status}.` }));
      let doc = null;
      if (j.preview && !j.preview_cut) { try { doc = JSON.parse(j.preview); } catch { doc = null; } }
      setTest({ ...j, doc });
    } catch { setTest({ error: 'Covex could not run the test fetch.' }); } finally { setBusy(false); }
  };
  const names = [...sources.flatMap((s) => Object.keys(s.fields).map((f) => `${s.name}.${f}`)), ...Object.entries(CHAIN_FIELDS).flatMap(([n, fs]) => fs.map((f) => `${n}.${f}`))];
  const setField = (i, j, v) => setEdit((e) => ({ ...e, fields: e.fields.map((row, k) => (k === i ? (j === 0 ? [v, row[1]] : [row[0], v]) : row)) }));

  return (
    <div className="ide-pad ide-stack" data-ide-data="1">
      <p className="ide-fine">{DATA_NOTE} Values from an API are shown to visitors; the covenant checks only what its own rules say.</p>
      <h3 className="ide-h3">Data sources</h3>
      {problems.length ? <ul className="ide-list" role="alert">{problems.map((p) => <li key={p} className="ide-err">{p}</li>)}</ul> : null}
      {sources.length ? (
        <ul className="ide-list">{sources.map((s) => (
          <li key={s.name}>
            <span><strong>{s.name}</strong> every {s.every} s, {Object.keys(s.fields).join(', ')}</span>
            <span className="ide-row"><button type="button" className="ide-btn ide-btn-sm" onClick={() => open(s)}>Edit</button><button type="button" className="ide-btn ide-btn-sm" onClick={() => remove(s.name)}>Remove</button></span>
          </li>
        ))}</ul>
      ) : <p className="ide-fine">No sources yet. Add any public HTTPS API that answers JSON.</p>}

      <h3 className="ide-h3">{editing ? `Edit ${editing}` : 'Add a source'}</h3>
      <label className="ide-field"><span>Name</span><input className="ide-input" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value.trim() })} placeholder="price" spellCheck="false" /></label>
      <label className="ide-field"><span>API address</span><input className="ide-input" value={edit.url} onChange={(e) => setEdit({ ...edit, url: e.target.value })} placeholder="https://" spellCheck="false" inputMode="url" /></label>
      <label className="ide-field"><span>Refresh every (seconds)</span><input className="ide-input" type="number" min={MIN_EVERY} max={MAX_EVERY} value={edit.every} onChange={(e) => setEdit({ ...edit, every: Number(e.target.value) })} /></label>
      <div className="ide-field"><span>Fields (name and JSON path)</span>
        {edit.fields.map(([k, p], i) => (
          <div className="ide-row" key={i}>
            <input className="ide-input" value={k} onChange={(e) => setField(i, 0, e.target.value.trim())} aria-label="Field name" spellCheck="false" />
            <input className="ide-input" value={p} onChange={(e) => setField(i, 1, e.target.value)} aria-label="JSON path" placeholder="data.price" spellCheck="false" />
            <button type="button" className="ide-btn ide-btn-sm" onClick={() => setEdit((e) => ({ ...e, fields: e.fields.filter((_, j) => j !== i) }))} disabled={edit.fields.length < 2}>Remove</button>
          </div>
        ))}
        <button type="button" className="ide-btn ide-btn-sm" onClick={() => setEdit((e) => ({ ...e, fields: [...e.fields, [`field${e.fields.length + 1}`, '']] }))}>Add a field</button>
      </div>
      <div className="ide-row">
        <button type="button" className="ide-btn ide-btn-sm" onClick={runTest} disabled={busy}>{busy ? 'Fetching' : 'Test fetch'}</button>
        <button type="button" className="ide-btn ide-btn-sm" onClick={save} disabled={!!formProblem}>{editing ? 'Save source' : 'Add source'}</button>
        {editing ? <button type="button" className="ide-btn ide-btn-sm" onClick={() => { setEditing(''); setEdit(blank()); }}>Cancel</button> : null}
      </div>
      {formProblem && (edit.name || edit.url) ? <p className="ide-fine">{formProblem}</p> : null}
      {test ? (
        <div className="ide-stack" data-ide-data-test="1">
          {test.error ? <p className="ide-err" role="alert">{test.error}</p> : <p className="ide-fine">Answered in {test.took_ms} ms.</p>}
          {test.fields ? <ul className="ide-list">{Object.entries(test.fields).map(([k, v]) => <li key={k}><span>{k}</span><code className="ide-code-inline">{v === null ? 'not found' : JSON.stringify(v).slice(0, 120)}</code></li>)}</ul> : null}
          {test.doc ? (
            <details><summary>Pick a field from the answer</summary>
              <ul className="ide-list">{leafPaths(test.doc).map((l) => (
                <li key={l.path}><button type="button" className="ide-btn ide-btn-sm" onClick={() => setEdit((e) => ({ ...e, fields: e.fields.some(([, p]) => p === l.path) ? e.fields : [...e.fields.filter(([, p]) => p), [l.path.split(/[.[\]"]+/).filter(Boolean).pop().replace(/[^A-Za-z0-9_-]/g, '_').replace(/^[^A-Za-z]/, 'f') || 'value', l.path]] }))}>Use</button><code className="ide-code-inline">{l.path || '(whole answer)'}</code><span className="ide-fine">{JSON.stringify(l.value).slice(0, 60)}</span></li>
              ))}</ul>
            </details>
          ) : null}
          {test.preview ? <details><summary>Answer{test.preview_cut ? ' (first 16 KB)' : ''}</summary><pre className="ide-fine" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 320, overflow: 'auto', fontFamily: 'ui-monospace, monospace', fontSize: 12 }}>{test.preview}</pre></details> : null}
          {test.doc && edit.fields.some(([, p]) => p) ? <p className="ide-fine">Here: {edit.fields.map(([k, p]) => `${k} = ${JSON.stringify(pickPath(test.doc, p)) ?? 'not found'}`).join(', ')}</p> : null}
        </div>
      ) : null}

      <h3 className="ide-h3">Covex feeds</h3>
      <p className="ide-fine">Ready with no setup: {CHAIN_FEEDS.join(', ')}. Read them with Covex.data.get or show them with a binding.</p>

      <h3 className="ide-h3">Show a value</h3>
      <label className="ide-field"><span>Value</span>
        <select className="ide-input" value={bind.name} onChange={(e) => setBind({ ...bind, name: e.target.value,
          format:e.target.value.startsWith('chain.')?'text':'number',rate:'',decimals:'' })}>
          <option value="">Choose</option>{names.map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
      </label>
      {bind.name.startsWith('chain.output.') && <p className="ide-fine">Shown for one open event output. State is raw hexadecimal. Missing or multiple outputs use the fallback.</p>}
      {bind.name.startsWith('chain.activity.') && <p className="ide-fine">Latest update observed in this session. Check the transaction before treating it as final.</p>}
      <label className="ide-field"><span>Format</span><select className="ide-input" value={bind.format} onChange={(e) => setBind({ ...bind, format: e.target.value })}>{FORMATS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
      <div className="ide-row">
        <label className="ide-field"><span>Decimals</span><input className="ide-input" type="number" min="0" max="8" value={bind.decimals} onChange={(e) => setBind({ ...bind, decimals: e.target.value })} /></label>
        <label className="ide-field"><span>Before</span><input className="ide-input" value={bind.prefix} onChange={(e) => setBind({ ...bind, prefix: e.target.value })} placeholder="$" /></label>
        <label className="ide-field"><span>After</span><input className="ide-input" value={bind.suffix} onChange={(e) => setBind({ ...bind, suffix: e.target.value })} placeholder=" KAS" /></label>
      </div>
      <label className="ide-field"><span>When the value is missing or old</span><input className="ide-input" value={bind.fallback} onChange={(e) => setBind({ ...bind, fallback: e.target.value })} placeholder="Updating" /></label>
      <label className="ide-field"><span>Multiply by (for KAS in a currency)</span>
        <select className="ide-input" value={bind.rate} onChange={(e) => setBind({ ...bind, rate: e.target.value })}><option value="">Nothing</option>{names.map((n) => <option key={n} value={n}>{n}</option>)}</select>
      </label>
      {bind.name ? <><code className="ide-code-inline" data-ide-binding="1">{bindingHtml(bind)}</code><button type="button" className="ide-btn ide-btn-sm" onClick={() => onInsert(bindingHtml(bind))}>Insert in the open file</button></> : null}

      <h3 className="ide-h3">Countdown to a DAA score</h3>
      <div className="ide-row"><input className="ide-input" inputMode="numeric" value={daa} onChange={(e) => setDaa(e.target.value.replace(/\D/g, ''))} placeholder="DAA score" aria-label="DAA score" />
        <button type="button" className="ide-btn ide-btn-sm" disabled={!daa} onClick={() => onInsert(`<time data-covex-countdown="${daa}"></time>`)}>Insert</button></div>
      <p className="ide-fine">Shows the time left, the DAA and its UTC estimate. data-format="local" shows the estimate in the visitor's time zone, "short" only the time left.</p>

      <h3 className="ide-h3">QR code and wallet button</h3>
      <div className="ide-row"><input className="ide-input" value={qr} onChange={(e) => setQr(e.target.value.trim())} placeholder="kaspa:..." aria-label="Text for the QR code" spellCheck="false" />
        <button type="button" className="ide-btn ide-btn-sm" disabled={!qr} onClick={() => onInsert(`<div data-covex-qr="${qr.replace(/"/g, '&quot;')}" data-size="192"></div>`)}>Insert QR</button></div>
      <button type="button" className="ide-btn ide-btn-sm" onClick={() => onInsert('<button type="button" data-covex-connect="address">Connect Covex Wallet</button>')}>Insert a Covex Wallet button</button>
    </div>
  );
}
