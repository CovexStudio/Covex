import { useCallback, useEffect, useState } from 'react';
import { isText } from './ideFiles.js';

function when(at) {
  try { return new Date(at * 1000).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); } catch { return ''; }
}

function lineDiff(a, b) {
  const x = String(a || '').split('\n');
  const y = String(b || '').split('\n');
  const n = x.length; const m = y.length;
  if (n * m > 4_000_000) return [{ t: 'note', s: 'This file is too long to compare here.' }];
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i -= 1) for (let j = m - 1; j >= 0; j -= 1) dp[i][j] = x[i] === y[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out = [];
  let i = 0; let j = 0;
  while (i < n && j < m) {
    if (x[i] === y[j]) { out.push({ t: 'same', s: x[i] }); i += 1; j += 1; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push({ t: 'del', s: x[i] }); i += 1; }
    else { out.push({ t: 'add', s: y[j] }); j += 1; }
  }
  while (i < n) { out.push({ t: 'del', s: x[i] }); i += 1; }
  while (j < m) { out.push({ t: 'add', s: y[j] }); j += 1; }
  return out;
}

function Versions({ cid, session, files, restore, api, log, setToast }) {
  const [list, setList] = useState(null);
  const [open, setOpen] = useState(null);
  const [file, setFile] = useState('');
  const [busy, setBusy] = useState('');
  const [label, setLabel] = useState('');

  const load = useCallback(async () => {
    if (!session) return;
    try { setList(await api.listVersions(session.token, cid)); } catch (e) { setToast(String(e.message || e)); }
  }, [session, cid, api, setToast]);
  useEffect(() => { load(); }, [load]);

  if (!session) return <p className="ide-fine ide-pad">Sign in with Covex Wallet to keep versions on Covex.</p>;

  const save = async (e) => {
    e.preventDefault();
    setBusy('save');
    try { await api.snapshot(session.token, cid, label.trim() || 'Saved by hand'); setLabel(''); log('ok', 'Saved a version.'); await load(); } catch (er) { setToast(String(er.message || er)); } finally { setBusy(''); }
  };
  const show = async (n) => {
    setBusy(`open-${n}`);
    try {
      const v = await api.getVersion(session.token, cid, n);
      const decoded = {};
      for (const [p, b] of Object.entries(v.data || {})) { const bytes = api.fromBase64(b); decoded[p] = isText(p) ? { text: new TextDecoder().decode(bytes) } : { bytes }; }
      setOpen({ ...v, decoded });
      const changed = Object.keys({ ...decoded, ...files }).find((p) => (decoded[p]?.text ?? '') !== (files[p]?.text ?? ''));
      setFile(changed || 'app.js');
    } catch (er) { setToast(String(er.message || er)); } finally { setBusy(''); }
  };

  if (open) {
    const paths = [...new Set([...Object.keys(open.decoded), ...Object.keys(files)])].sort();
    const changed = paths.filter((p) => (open.decoded[p]?.text ?? (open.decoded[p] ? '[binary]' : '')) !== (files[p]?.text ?? (files[p] ? '[binary]' : '')));
    const diff = lineDiff(open.decoded[file]?.text ?? '', files[file]?.text ?? '');
    return (
      <div className="ide-pad ide-stack">
        <div className="ide-row"><button type="button" className="ide-btn ide-btn-sm" onClick={() => setOpen(null)}>All versions</button><span className="ide-grow" /><button type="button" className="ide-btn ide-btn-mint ide-btn-sm" onClick={() => { restore(open.decoded); log('ok', `Restored version ${open.n}.`); setOpen(null); }}>Restore this version</button></div>
        <p className="ide-fine">Version {open.n}, {when(open.at)}. {open.label}</p>
        <p className="ide-fine">{changed.length ? `${changed.length} files differ from now.` : 'Same as now.'}</p>
        <div className="ide-seg ide-seg-scroll" role="tablist" aria-label="Files">
          {(changed.length ? changed : paths).map((p) => <button key={p} type="button" role="tab" aria-selected={file === p} className={`ide-seg-btn${file === p ? ' is-on' : ''}`} onClick={() => setFile(p)}>{p}</button>)}
        </div>
        <pre className="ide-diff" aria-label={`Changes in ${file}`}>
          {diff.map((d, k) => <div key={k} className={`ide-diff-${d.t}`}><span className="ide-diff-sign" aria-hidden="true">{d.t === 'add' ? '+' : d.t === 'del' ? '-' : ' '}</span>{d.s || ' '}</div>)}
        </pre>
        <p className="ide-fine">Red lines are in the version, green lines are in your files now.</p>
      </div>
    );
  }

  return (
    <div className="ide-pad ide-stack">
      <form className="ide-row" onSubmit={save}>
        <input className="ide-input ide-grow" aria-label="Version name" placeholder="Name this version" maxLength={80} value={label} onChange={(e) => setLabel(e.target.value)} />
        <button type="submit" className="ide-btn ide-btn-mint ide-btn-sm" disabled={busy === 'save'}>{busy === 'save' ? 'Saving' : 'Save'}</button>
      </form>
      <p className="ide-fine">A version is kept on every deploy and every save by hand. Up to 60 are kept.</p>
      {list === null ? <p className="ide-fine">Loading</p> : list.length ? (
        <ul className="ide-vlist">
          {list.map((v) => (
            <li key={v.n}>
              <button type="button" className="ide-vitem" onClick={() => show(v.n)} disabled={busy === `open-${v.n}`}>
                <span className="ide-vname">{v.label || `Version ${v.n}`}</span>
                <span className="ide-fine">{when(v.at)}, {Object.keys(v.files || {}).length} files</span>
              </button>
            </li>
          ))}
        </ul>
      ) : <p className="ide-fine">No versions yet.</p>}
    </div>
  );
}

export default function IdeTools(props) {
  if (props.tool === 'versions') return <Versions {...props} />;
  return <p className="ide-fine ide-pad">Coming next.</p>;
}
