import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, PanelsTopLeft, ChevronRight, CodeXml, FilePlus2, FileText, GitFork, ListChecks, Search } from 'lucide-react';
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

const modes = [
  ['/sandbox', CodeXml, 'Code', 'Write SilverScript, Argent or raw script.'],
  ['/design?view=logic', GitFork, 'Logic', 'Explore conditions and spending paths.'],
  ['/design?view=design', PanelsTopLeft, 'Design', 'Style a page for each application state.'],
  ['/design?view=test', ListChecks, 'Test', 'Rehearse a spend with sample participants.'],
];
const templates = [['vault', 'Family vault'], ['savings', 'Time-locked savings'], ['escrow', 'Conditional escrow']];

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
  const [latest] = useState(() => {
    try {
      const id = sessionStorage.getItem('covex.latest.application.' + network);
      return /^[a-f0-9]{32}$/.test(id || '') ? id : '';
    } catch { return ''; }
  });
  async function importApplication(e) {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const { importBundle, exportBundle, saveApplication, newLocalId, maxBundle } = await import('../../lib/studioBundle.js');
      if (file.size > maxBundle) throw new Error('Select an application up to 800 KB.');
      const { project, pages } = importBundle(await file.text(),network);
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
    <section className="studio-start" aria-labelledby="ide-picker-title" data-testid="ide-picker">
      <header className="start-title">
        <div>
          <h1 id="ide-picker-title">Covenant studio</h1>
          <p>Write the rules, design the interface and test a spend.</p>
        </div>
        <div className="start-actions">
          <label>Open application<input type="file" accept=".json,application/json" onChange={importApplication}/></label>
          <Link className="start-primary" to="/design?start=custom"><FilePlus2 size={18} aria-hidden />Blank project</Link>
        </div>
        {applicationError && <p role="alert">{applicationError}</p>}
      </header>
      <div className="start-grid">
        <div className="start-create">
          <h2>Workspace</h2>
          <nav className="start-options" aria-label="Choose an editor">
            {modes.map(([path, Icon, title, caption]) => (
              <Link to={path} key={path}>
                <Icon size={20} aria-hidden />
                <span><strong>{title}</strong><small>{caption}</small></span>
                <ChevronRight size={17} aria-hidden />
              </Link>
            ))}
          </nav>
        </div>
        <section className="start-projects" aria-labelledby="project-list-title">
          <div className="start-line">
            <h2 id="project-list-title">Your workspaces</h2>
            <Link to="/studio/my-covenants">My covenants <ArrowRight size={15} aria-hidden /></Link>
          </div>
          {rows.length > 0 && (
            <label className="start-search"><Search size={17} aria-hidden /><input type="search" value={filter} onChange={e => setFilter(e.target.value)} aria-label="Find a workspace" placeholder="Search by name, status or ID" /></label>
          )}
          {latest && <Link className="start-link" to={'/design?view=design&project=' + latest}>Resume the last design in this tab <ArrowRight size={15}/></Link>}
          <div role="status">
            {status === 'loading' && <p>Checking saved workspaces…</p>}
            {status === 'error' && <p>Some workspaces could not load. <button onClick={() => retry(n => n + 1)}>Retry</button></p>}
            {status === 'done' && !rows.length && <p>Drafts saved in this browser appear here. {me ? 'This wallet has no published covenants yet.' : 'Connect a wallet to see its published covenants.'}</p>}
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
        <nav className="start-templates" aria-label="Starter projects">
          <h2>Start with an example</h2>
          {templates.map(([id, name]) => <Link key={id} to={'/design?start=' + id}>{name}<ArrowRight size={15} aria-hidden /></Link>)}
        </nav>
      </div>
    </section>
  );
}
