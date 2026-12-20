import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, ChevronRight, CodeXml, FileText, Search } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { useWallet } from '../../components/WalletContext';
import { listProjects } from '../../lib/platform/api.js';
import { listMine } from '../../lib/platform/myCovenants.js';
import { listDrafts } from '../../lib/platform/studioDrafts.js';
import { recentSources, sourcePath } from '../../lib/sourceProject.js';
import { buildClaimPath } from '../../lib/claim/publishHandoff.js';
import { pickerId, pickerRows, walletRows } from './projectRows.js';
import { listWorkspaces, readSession } from './ideApi.js';

const short = h => `${h.slice(0, 8)}…${h.slice(-6)}`;
const dateFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const when = ms => ms && Number.isFinite(new Date(ms).getTime()) ? dateFormat.format(ms) : '';

export default function IdePicker() {
  const navigate = useNavigate();
  const [raw, setRaw] = useState('');
  const [filter, setFilter] = useState('');
  const [err, setErr] = useState('');
  const [refresh, retry] = useState(0);
  const wallet = useWallet();
  const me = String(wallet?.address || '').trim();
  const network = wallet?.appNetwork;
  const [applicationError, warn] = useState('');
  const recentFiles = useMemo(()=>recentSources(network), [network]);
  const [applications, setRecent] = useState(null);
  const recent = applications?.network === network && applications ? applications.files : [];
  useEffect(() => {
    let live = true;
    import('../../lib/studioBundle.js').then(({ recentApplications }) => {
      if (live) setRecent({ network, files: recentApplications(network) });
    }).catch(() => { if (live) warn('Saved applications could not be opened. Reload to try again.'); });
    return () => { live = false; };
  },[network]);
  const [remote, setRemote] = useState(null);
  useEffect(() => {
    let live = true;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    const session = readSession(me);
    const lookups = [
      session ? listWorkspaces(session.token, controller.signal) : [],
      me ? listProjects({ owner: me }, { fetchImpl: (url, opts) => fetch(url, { ...opts, signal: controller.signal }) }) : [],
    ];
    Promise.allSettled(lookups).then(results => {
      clearTimeout(timer);
      if (!live) return;
      const [saved, published] = results.map(r => Array.isArray(r.value) ? r.value : []);
      const status = results.some(r => r.status === 'rejected') ? 'error' : 'done';
      setRemote({ me, network, refresh, status, rows: [...saved, ...walletRows(published, me)] });
    });
    return () => { live = false; clearTimeout(timer); controller.abort(); };
  }, [me, network, refresh]);
  const current = remote?.me === me && remote.network === network && remote.refresh === refresh ? remote : null;
  const rows = useMemo(() => pickerRows(listMine(), listDrafts(), current?.rows || []), [current]);
  const status = current?.status || 'loading';
  const query = filter.trim().toLowerCase();
  const sources = recentFiles.filter(r => [r.name, r.language, 'source'].some(t => t.toLowerCase().includes(query)));
  const designs = recent.filter(r => [r.name, 'application'].some(t => t.toLowerCase().includes(query)));
  const hasProjects = Boolean(rows.length || recentFiles.length || recent.length);
  const matches = rows.filter(r => [r.name, r.kind, r.id].some(t => t.toLowerCase().includes(query)));
  const open = e => {
    e.preventDefault();
    const id = pickerId(raw);
    if (!id) { setErr('Enter the complete 64-character hexadecimal ID from your deploy result or My covenants.'); return; }
    navigate('/studio/w/' + id);
  };

  return (
    <section className="studio-start funded-picker" data-recent="true" aria-labelledby="ide-picker-title" data-testid="ide-picker">
      <h1 id="ide-picker-title">Studio</h1>
      <p>Open a funded covenant to design and publish its page.</p>
      {applicationError && <p role="alert">{applicationError}</p>}
      <section className="start-projects" aria-labelledby="project-list-title">
          <h2 id="project-list-title">Workspaces</h2>
          {hasProjects && (
            <label className="start-search"><Search size={17} aria-hidden /><input type="search" value={filter} onChange={e => setFilter(e.target.value)} aria-label="Find a workspace" placeholder="Search by name, status or ID" /></label>
          )}
          {(sources.length>0 || designs.length>0) && <details className="saved-drafts"><summary>Continue in Build ({sources.length + designs.length})</summary>
          {sources.map(({id, name, language}) => <Link key={id} className="start-link" to={sourcePath(id)} title={language}><CodeXml size={16}/>{name}</Link>)}
          {designs.map(({id, name}) => <Link key={id} className="start-link" to={'/design?view=logic&project=' + id}><FileText size={16}/>{name}</Link>)}
          </details>}
          <div role="status">
            {status === 'loading' && <p>Checking saved workspaces…</p>}
            {status === 'error' && <p>Some workspaces could not load. <button onClick={() => retry(n => n + 1)}>Retry</button></p>}
            {status === 'done' && !hasProjects && <p>No workspaces found. <Link to="/build">Create a covenant in Build</Link></p>}
            {hasProjects && !matches.length && !designs.length && !sources.length && <p>No matching workspaces. <button onClick={() => setFilter('')}>Clear search</button></p>}
          </div>
          {matches.length > 0 && <ul aria-label="Your covenants and drafts">
            {matches.map(r => (
              <li key={r.id}>
                <Link to={'/studio/w/' + r.id} className="start-project">
                  <FileText size={18} aria-hidden />
                  <span><strong>{r.name}</strong><small>{[r.kind, r.detail, when(r.at)].filter(Boolean).join(' · ')}</small><code title={r.id}>{short(r.id)}</code></span>
                  <ChevronRight size={17} aria-hidden />
                </Link>
              </li>
            ))}
          </ul>}
          <details className="open-project-id"><summary>Open by covenant ID</summary><form onSubmit={open}>
            <label className="sr-only" htmlFor="ide-picker-id">Open by covenant ID</label>
            <div className="start-input">
              <input id="ide-picker-id" value={raw} onChange={e => { setRaw(e.target.value); setErr(''); }} placeholder="64 hex characters" spellCheck={false} autoComplete="off" autoCapitalize="none" aria-invalid={!!err} aria-describedby={err ? 'ide-picker-err' : undefined} />
              <button type="submit">Open</button>
            </div>
            {err && <p id="ide-picker-err" role="alert">{err}</p>}
          </form></details>
          <Link className="start-link" to={buildClaimPath()}>Claim a covenant built elsewhere <ArrowRight size={15} aria-hidden /></Link>
        </section>
          <Link className="start-link" to="/studio/my-covenants">My covenants <ArrowRight size={15}/></Link>
    </section>
  );
}
