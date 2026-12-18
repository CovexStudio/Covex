import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChainId } from '../components/ChainId.jsx';
import { useWallet } from '../components/WalletContext';
import { explorerTxUrl } from '../lib/explorer.js';
import { kas } from '../lib/platform/txSign.js';
import { listMine, forgetMine, keyOf, studioPathOf } from '../lib/platform/myCovenants.js';
import { listWorkspaces, readSession } from './studio-ide/ideApi.js';
import './portfolio.css';

const HEX64 = /^[0-9a-f]{64}$/;
export default function MyCovenants() {
  const { address, activeWalletId, appNetwork, networkMismatch } = useWallet();
  return <Library key={[address, activeWalletId, appNetwork, networkMismatch].join('/')} address={networkMismatch ? '' : address} />;
}

function Library({ address }) {
  const [list, setList] = useState(listMine);
  const [attempt, retry] = useState(0);
  const [term, search] = useState('');
  const [saved, setSaved] = useState({ state: 'loading', rows: [] });
  const [notice, setNotice] = useState('');
  useEffect(() => {
    const s = address && readSession(address);
    if (!s?.token) { setSaved({ state: 'signed-out', rows: [] }); return; }
    let live = true;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    setSaved({ state: 'loading', rows: [] });
    listWorkspaces(s.token, controller.signal).then(rows => {
      if (!live) return;
      if (!Array.isArray(rows)) throw new Error('No workspace list');
      const items = new Map();
      for (const w of rows) {
        const id = String(w?.covenant || w?.cid || w?.id || '').toLowerCase();
        if (HEX64.test(id)) items.set(id, { ...w, id });
      }
      setSaved({ state: 'ready', rows: [...items.values()].sort((a,b) => b.updated - a.updated) });
    }).catch(() => { if (live) setSaved({ state: 'error', rows: [] }); })
      .finally(() => clearTimeout(timeout));
    return () => { live = false; controller.abort(); clearTimeout(timeout); };
  }, [address, attempt]);

  useEffect(() => {
    const update = () => setList(listMine());
    window.addEventListener('storage', update);
    return () => window.removeEventListener('storage', update);
  }, []);

  const here = new Set(list.map(keyOf));
  const remote = saved.rows.filter(row => !here.has(row.id));
  const match = row => [row.name, row.contract, row.id, row.covenant_id, row.txid, row.address]
    .some(field => String(field || '').toLowerCase().includes(term.trim().toLowerCase()));
  const localRows = list.filter(match);
  const remoteRows = remote.filter(match);
  function remove(row) {
    if (!window.confirm('Remove this entry from this browser? Keep a separate copy of the script and recovery information first. This cannot spend funds or remove the covenant from Kaspa.')) return;
    forgetMine(keyOf(row));
    const remaining = listMine();
    setList(remaining);
    setNotice(remaining.some(r => keyOf(r) === keyOf(row)) ? 'Could not update browser storage.' : 'Removed from this browser.');
  }
  return <main className="cv-portfolio cx-mine-page" data-testid="my-covenants">
    <header className="cv-account-head">
      <h1 className="h-display" data-title-plain>My covenants</h1>
      <Link className="cv-text-action" to="/studio/manage">Manage events</Link>
    </header>
    <nav className="cv-account-links" aria-label="Covenant tools">
      <Link to="/studio?pick=1">Studio projects</Link>
      <Link to="/activity">My activity</Link>
      {address && <Link to={'/address/' + encodeURIComponent(address)}>My portfolio</Link>}
    </nav>
    {!!(list.length || remote.length) && <div className="cv-filter">
      <input type="search" value={term} onChange={e => search(e.target.value)} aria-label="Find a covenant" placeholder="Search by name, address or ID" />
      <Link className="cv-text-action" to="/sandbox">Build a covenant</Link>
    </div>}
    {notice && <p role="status">{notice}</p>}
    {!!localRows.length && <section>
      <div className="cv-list-header"><h2 data-title-plain>In this browser</h2><span>{localRows.length} saved</span></div>
      <ul className="cv-contracts">
        {localRows.map(c => <li key={keyOf(c)} className="cv-record">
          <div className="cv-record-main">
            <h3 data-title-plain>{c.contract || 'Covenant'}</h3>
            <p>{c.claimed ? 'Claimed' : 'Created'}{typeof c.sompi === 'string' && /^\d{1,20}$/.test(c.sompi) ? ' · Recorded amount ' + kas(c.sompi) : ''}</p>
          </div>
          <Link className="cv-text-action" to={studioPathOf(c)}>Open in Studio</Link>
          <details>
            <summary>Details</summary>
            {c.address && <div>Address <ChainId value={c.address} kind="address" /></div>}
            {c.txid && <div>Transaction <ChainId value={c.txid} /> <a className="cv-text-action" href={explorerTxUrl(c.txid)} target="_blank" rel="noreferrer">Explorer</a></div>}
            <button type="button" className="cv-remove" onClick={()=>remove(c)}>Remove from list</button>
          </details>
        </li>)}
      </ul>
    </section>}
    {!!remoteRows.length && <section>
      <div className="cv-list-header"><h2 data-title-plain>Saved on Covex</h2><span>{remoteRows.length} projects</span></div>
      <ul className="cv-contracts" data-testid="my-covenants-saved">
        {remoteRows.map(w => <li key={w.id} className="cv-record">
          <div className="cv-record-main"><h3 data-title-plain>{w.name || w.contract || 'Project'}</h3>
            {w.rev ? <p>Revision {w.rev}</p> : null}<ChainId value={w.id}/></div>
          <Link className="cv-text-action" to={'/studio/w/' + w.id}>Open in Studio</Link>
        </li>)}
      </ul>
    </section>}
    {saved.state === 'loading' && <p role="status">Checking saved projects…</p>}
    {saved.state === 'error' && <p role="alert">Couldn’t load projects saved on Covex. <button className="cv-text-action" onClick={() => retry(x=>x+1)}>Retry</button></p>}
    {!remoteRows.length && !localRows.length && (term ? <div className="cv-empty"><h3 data-title-plain>No matches</h3><button className="cv-text-action" onClick={()=>search('')}>Clear search</button></div>
      : ['signed-out','ready'].includes(saved.state) && <div className="cv-empty">
        <h2 data-title-plain>No saved covenants here yet</h2>
        <p>Build a covenant or claim one you created elsewhere. This list keeps your Studio links on this device.</p>
        <Link className="cv-primary" to="/sandbox">Open Build</Link>
      </div>)}
    {saved.state === 'signed-out' && <p className="cv-account-note">Sign in to Studio with Covex Wallet to see projects saved on other devices.</p>}
  </main>;
}
