import { useEffect, useRef, useState } from 'react';
import { decodeSavedFiles, fileChanges } from './studioSync.js';

function when(at) {
  try { return new Date(at * 1000).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); } catch { return ''; }
}

function lineDiff(a, b) {
  if ((a?.length || 0) + (b?.length || 0) > 2_000_000) return [{ t: 'note', s: 'This file is too long to compare here.' }];
  const x = String(a || '').split('\n');
  const y = String(b || '').split('\n');
  const n = x.length; const m = y.length;
  if (n + m > 50_000 || n * m > 4_000_000) return [{ t: 'note', s: 'This file is too long to compare here.' }];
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

  const [loadError, setLoadError] = useState('');
  const active = useRef(null);
  const [refresh, setRefresh] = useState(0);
  const load = () => setRefresh(previous => previous + 1);
  useEffect(() => {
    if (!session) return;
    const controller = new AbortController();
    active.current = controller;
    api.listVersions(session.token, cid, controller.signal).then(versions => {
      if (active.current === controller) { setLoadError(''); setList(versions); }
    }, e => {
      if (active.current === controller) setLoadError(String(e.message || e));
    });
    return () => { active.current = null; controller.abort(); };
  }, [session, cid, api, refresh]);

  if (!session) return <p className="ide-fine ide-pad">Sign in with Covex Wallet to keep versions on Covex.</p>;

  const run = async (id, task) => {
    const controller = active.current;
    if (busy || !controller) return;
    setBusy(id);
    try { await task(controller); }
    catch (error) {
      if (active.current === controller) {
        const message = String(error.message || error);
        setToast(message);
        log('error', message);
      }
    } finally { if (active.current === controller) setBusy(''); }
  };

  const save = event => {
    event.preventDefault();
    return run('save', async controller => {
      const result = await api.snapshot(label.trim() || 'Saved by hand');
      if (active.current !== controller) return;
      if (!Number.isSafeInteger(result?.version) || result.version < 1) throw new Error('Review the saved version list before trying again.');
      setLabel('');
      log('ok', 'Saved version ' + result.version + '.');
      load();
    });
  };
  const show = n => run('open', async controller => {
    const v = await api.getVersion(session.token, cid, n, controller.signal);
    if (active.current !== controller) return;
    const decoded = decodeSavedFiles(v);
    setOpen({ ...v, decoded });
    setFile(fileChanges(decoded, files)[0] || Object.keys(decoded)[0] || '');
  });
  const restoreOpen = () => run('restore', async controller => {
    if (!await restore(open, files) || active.current !== controller) return;
    log('ok', 'Restored the files from version ' + open.n + '.');
    setOpen(null);
    load();
  });

  if (open) {
    const paths = [...new Set([...Object.keys(open.decoded), ...Object.keys(files)])].sort();
    const changed = fileChanges(open.decoded, files).sort();
    const shown = changed.length ? changed : paths;
    const current = shown.includes(file) ? file : shown[0] || '';
    const before = open.decoded[current];
    const after = files[current];
    const binary = Boolean(before?.bytes || after?.bytes);
    const diff = binary ? [] : lineDiff(before?.text ?? '', after?.text ?? '');
    return (
      <div className="ide-pad ide-stack">
        <div className="ide-row"><button type="button" className="ide-btn ide-btn-sm" disabled={!!busy} onClick={() => setOpen(null)}>All versions</button>
          <span className="ide-grow" />
          <button type="button" className="ide-btn ide-btn-mint ide-btn-sm" disabled={!!busy || !changed.length} onClick={restoreOpen}>
            {busy === 'restore' ? 'Restoring' : 'Restore these files'}
          </button>
        </div>
        <p className="ide-fine">Version {open.n}, {when(open.at)}. {open.label}</p>
        <p className="ide-fine">{changed.length ? changed.length + (changed.length === 1 ? ' file differs.' : ' files differ.') : 'All files match.'}</p>
        <div className="ide-seg ide-seg-scroll" role="tablist" aria-label="Files">
          {shown.map(p => <button key={p} type="button" role="tab" aria-selected={current === p} className={'ide-seg-btn' + (current === p ? ' is-on' : '')} onClick={() => setFile(p)}>{p}</button>)}
        </div>
        {!before && after ? <p className="ide-fine">Restoring will remove this file.</p> : null}
        {before && !after ? <p className="ide-fine">Restoring will add this file.</p> : null}
        {binary ? <p className="ide-fine">Saved version {before?.bytes ? before.bytes.length + ' bytes' : 'absent'}. Current draft {after?.bytes ? after.bytes.length + ' bytes' : 'absent'}.</p>
          : current ? <>
            <pre className="ide-diff" aria-label={'Changes in ' + current}>
              {diff.map((d, k) => <div key={k} className={'ide-diff-' + d.t}><span className="ide-diff-sign" aria-hidden="true">{d.t === 'add' ? '+' : d.t === 'del' ? '-' : ' '}</span>{d.s || ' '}</div>)}
            </pre>
            <p className="ide-fine">Red lines are in the saved version. Green lines are in your current files.</p>
          </> : null}
      </div>
    );
  }

  return (
    <div className="ide-pad ide-stack">
      <form className="ide-row" onSubmit={save}>
        <input className="ide-input ide-grow" aria-label="Version name" placeholder="Name this version" maxLength={80} value={label} onChange={(e) => setLabel(e.target.value)} />
        <button type="submit" className="ide-btn ide-btn-mint ide-btn-sm" disabled={!!busy}>{busy === 'save' ? 'Saving' : 'Save'}</button>
      </form>
      <p className="ide-fine">Studio keeps the latest 60 versions for this workspace.</p>
      {loadError ? <p className="ide-fine" role="alert">{loadError} <button type="button" className="ide-btn ide-btn-sm" onClick={load}>Try again</button></p> : list === null ? <p className="ide-fine">Loading</p> : list.length ? (
        <ul className="ide-vlist">
          {list.map((v) => (
            <li key={v.n}>
              <button type="button" className="ide-vitem" onClick={() => show(v.n)} disabled={!!busy}>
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
  return null;
}
