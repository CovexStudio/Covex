import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, ChevronRight, CodeXml, FilePlus2, FileText, FileUp, Clock3, LockKeyhole, Users, Search } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { useWallet } from '../../components/WalletContext';
import { listProjects } from '../../lib/platform/api.js';
import { listMine } from '../../lib/platform/myCovenants.js';
import { listDrafts } from '../../lib/platform/studioDrafts.js';
import { buildClaimPath } from '../../lib/claim/publishHandoff.js';
import { plainName } from './projectName.js';
import { listWorkspaces, readSession } from './ideApi.js';

const HEX64 = /^[0-9a-f]{64}$/;
const short = h => `${h.slice(0, 8)}…${h.slice(-6)}`;
const dateFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const when = ms => ms && Number.isFinite(new Date(ms).getTime()) ? dateFormat.format(ms) : '';

export function pickerId(value) {
  const id = String(value || '').trim().toLowerCase().replace(/^0x/, '');
  return HEX64.test(id) ? id : '';
}

function kas(sompi) {
  if (!/^\d{1,20}$/.test(String(sompi)) || (typeof sompi === 'number' && !Number.isSafeInteger(sompi))) return '';
  const n = BigInt(sompi);
  const fraction = String(n % 100000000n).padStart(8, '0').replace(/0+$/, '');
  return (n / 100000000n).toLocaleString('en-US') + (fraction ? '.' + fraction : '') + ' KAS';
}

export function pickerRows(mine = [], drafts = [], saved = []) {
  const rows = new Map();
  function add(raw, kind, name, detail, at) {
    const id = pickerId(raw);
    if (!id) return;
    const time = Number(at) || 0;
    const existing = rows.get(id);
    if (existing) {
      // Local funding and draft records retain their identity. A newer saved
      // workspace can still supply the project's title and most recent edit.
      if (kind === 'Saved on Covex' && time > existing.at) {
        existing.at = time;
        if (name) existing.name = String(name);
      }
      return;
    }
    rows.set(id, { id, kind, name: String(name || 'Workspace'), detail, at: time });
  }
  for (const c of mine) if (c) add(c.covenant_id || c.txid, c.claimed ? 'Claimed' : 'Funded', plainName(c.contract) || 'Covenant', kas(c.sompi), c.saved_at);
  for (const d of drafts) if (d) add(d.id, 'Draft', plainName(d.contract) || 'Draft', 'Not funded yet', d.saved_at);
  for (const w of saved) {
    if (!w) continue;
    if (w.kind === 'On Covex') add(w.id, w.kind, w.name, '', w.at);
    else add(w.covenant || w.cid || w.id, 'Saved on Covex', w.name || plainName(w.contract), w.rev ? 'Revision ' + w.rev : '', w.updated * 1000);
  }
  return [...rows.values()].sort((a, b) => b.at - a.at);
}

export function walletRows(projects = [], address = '') {
  const me = String(address || '').trim();
  if (!me) return [];
  const out = [];
  for (const p of projects) {
    if (String(p?.owner_address || '').trim() !== me || !Array.isArray(p?.record?.roots)) continue;
    for (const root of p.record.roots) {
      const id = pickerId(root?.covenant_id);
      if (id) out.push({ id, kind: 'On Covex', name: p.record.name || plainName(root?.contract) || 'Covenant', detail: '', at: (p.updated_at || p.created_at || 0) * 1000 });
    }
  }
  return out;
}

const templates = [['vault', 'Family vault', Users], ['savings', 'Time-locked savings', Clock3], ['escrow', 'Conditional escrow', LockKeyhole]];

export default function IdePicker() {
  const navigate = useNavigate();
  const [showRecent, expand] = useState(false);
  const [raw, setRaw] = useState('');
  const [filter, setFilter] = useState('');
  const [err, setErr] = useState('');
  const [refresh, retry] = useState(0);
  const wallet = useWallet();
  const me = String(wallet?.address || '').trim();
  const network = wallet?.appNetwork;
  const [applicationError, warn] = useState('');
  const [recent, setRecent] = useState([]);
  useEffect(() => {
    let live = true;
    import('../../lib/studioBundle.js').then(({ recentApplications }) => {
      if (live) setRecent(recentApplications(network));
    }).catch(() => { if (live) warn('Saved applications could not be opened. Reload to try again.'); });
    return () => { live = false; };
  },[network]);
  async function importApplication(e) {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const { importBundle, exportBundle, saveApplication, newLocalId, maxBundle } = await import('../../lib/studioBundle.js');
      if (file.size > maxBundle) throw new Error('Select an application up to 800 KB.');
      const text = await file.text();
      let parsed;
      try { parsed = JSON.parse(text); } catch { throw new Error('Choose a Covex project or application JSON file.'); }
      const { project, pages } = parsed?.format === 'covex.application.v1'
        ? importBundle(text,network)
        : await import('../../lib/studioBundle.js').then(m => m.openProjectFile(text, network));
      const id = newLocalId();
      saveApplication(network,id,exportBundle(project,pages));
      navigate('/design?view=design&project=' + id);
    } catch (error) { warn(error.message); }
  }
  const [remote, setRemote] = useState(null);
  useEffect(() => {
    let live = true;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    const session = readSession(me);
    setRemote({ me, status: 'loading', rows: [] });
    const lookups = [
      session ? listWorkspaces(session.token, controller.signal) : [],
      me ? listProjects({ owner: me }, { fetchImpl: (url, opts) => fetch(url, { ...opts, signal: controller.signal }) }) : [],
    ];
    Promise.allSettled(lookups).then(results => {
      clearTimeout(timer);
      if (!live) return;
      const [saved, published] = results.map(r => Array.isArray(r.value) ? r.value : []);
      const status = results.some(r => r.status === 'rejected') ? 'error' : 'done';
      setRemote({ me, status, rows: [...saved, ...walletRows(published, me)] });
    });
    return () => { live = false; clearTimeout(timer); controller.abort(); };
  }, [me, refresh]);
  const rows = useMemo(() => pickerRows(listMine(), listDrafts(), remote?.me === me ? remote.rows : []), [me, remote]);
  const status = remote?.me === me ? remote.status : 'loading';
  const matches = rows.filter(r => [r.name, r.kind, r.id].some(t => t.toLowerCase().includes(filter.trim().toLowerCase())));
  const open = e => {
    e.preventDefault();
    const id = pickerId(raw);
    if (!id) { setErr('Enter the complete 64-character hexadecimal ID from your deploy result or My covenants.'); return; }
    navigate('/studio/w/' + id);
  };

  return (
    <section className="studio-start" data-recent={showRecent} aria-labelledby="ide-picker-title" data-testid="ide-picker">
      <div className="start-title">
        <h2 id="ide-picker-title" className="sr-only">Projects</h2>
        <div className="start-actions">
          <Link className="start-primary" to="/design?start=custom&view=logic"><FilePlus2 size={16}/>New project</Link>
          <label><FileUp size={16}/>Import project<input aria-label="Open a local file" type="file" accept=".json,application/json" onChange={importApplication}/></label>
          <Link to="/sandbox"><CodeXml size={16}/>SilverScript &amp; Argent</Link>
        </div>
        {applicationError && <p role="alert">{applicationError}</p>}
      </div>
      <nav className="start-templates" aria-label="Starter projects">
        <h2>Examples</h2>
        {templates.map(([id, name, Icon]) => <Link key={id} to={'/design?view=logic&start=' + id}><Icon size={16} />{name}<ChevronRight size={14}/></Link>)}
      </nav>
      <button type="button" className="start-more" aria-expanded={showRecent} onClick={()=>expand(!showRecent)}>Recent projects {showRecent?'−':'+'}</button>
        <section className="start-projects" aria-labelledby="project-list-title">
          <h2 id="project-list-title">Recent projects</h2>
          {recent.map(({id, name}) => <Link key={id} className="start-link" to={'/design?view=design&project=' + id}><FileText size={16}/>{name}</Link>)}
          {rows.length > 0 && (
            <label className="start-search"><Search size={17} aria-hidden /><input type="search" value={filter} onChange={e => setFilter(e.target.value)} aria-label="Find a workspace" placeholder="Search by name, status or ID" /></label>
          )}
          <div role="status">
            {status === 'loading' && <p>Checking saved workspaces…</p>}
            {status === 'error' && <p>Some workspaces could not load. <button onClick={() => retry(n => n + 1)}>Retry</button></p>}
            {status === 'done' && !rows.length && !recent.length && <p>Projects you save in this tab will appear here.</p>}
            {!!rows.length && !matches.length && <p>No matching workspaces. <button onClick={() => setFilter('')}>Clear search</button></p>}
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
