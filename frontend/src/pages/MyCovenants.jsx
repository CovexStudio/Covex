import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChainId } from '../components/ChainId.jsx';
import { useWallet } from '../components/WalletContext';
import { ExplorerLink } from '../components/ExplorerLink.jsx';
import { mainnetAddress, onMainnet, walletOnMainnet, timestamp, usePersonalDisplay } from '../lib/personalDisplay.js';
import PersonalDisplay, { ExactKas, Stamp } from './PersonalDisplay.jsx';
import { localCovenants, workspaceRows, findCovenants, savedScripts } from '../lib/savedCovenants.js';
import SavedScriptBalances from './SavedScriptBalances.jsx';
import { forgetMine, keyOf, studioPathOf } from '../lib/platform/myCovenants.js';
import { listWorkspaces, readSession } from './studio-ide/ideApi.js';
import './portfolio.css';
import './myCovenants.css';


export default function MyCovenants() {
  const { address, activeWalletId, appNetwork, networkMismatch, network:walletNetwork } = useWallet();
  const network = !networkMismatch && onMainnet(appNetwork) && (walletNetwork==null||walletOnMainnet(walletNetwork)) && (!address||mainnetAddress(address)) ? appNetwork : '';
  return <Library network={network} key={[address, activeWalletId, appNetwork, networkMismatch, network].join('/')} address={network ? address || '' : ''} />;
}

function Library({ address,network }) {
  const display=usePersonalDisplay();
  const [list,setList] = useState(()=>localCovenants(globalThis,address));
  const [term,search] = useState('');
  const [attempt,retry] = useState(0);
  const [saved,setSaved] = useState({state:'loading',rows:[]});
  const [notice,setNotice] = useState('');
  const reload = useCallback(() => {
    setSaved({state:'loading',rows:[]});
    retry(n=>n+1);
  },[]);
  useEffect(() => {
    const session = address && readSession(address);
    let live = true;
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      controller.abort();
      if (live) setSaved({state:'error',rows:[]});
    },12000);
    const read = session?.token ? listWorkspaces(session.token,controller.signal) : Promise.resolve(null);
    read.then(rows => {
      if (!live || controller.signal.aborted) return;
      if (!session?.token || readSession(address)?.token !== session.token) {
        setSaved({state:'signed-out',rows:[]});
        return;
      }
      setSaved({state:'ready',rows:workspaceRows(rows)});
    }).catch(() => { if (live) setSaved({ state:'error',rows:[] }); })
      .finally(() => clearTimeout(timeout));
    return () => { live=false; controller.abort(); clearTimeout(timeout); };
  },[address,attempt]);

  useEffect(() => {
    const update = event => {
      if (!event.key || event.key==='covex:my-covenants') setList(localCovenants(globalThis,address));
      if (!event.key || event.key==='covex:studio-session') reload();
    };
    window.addEventListener('storage', update);
    return () => window.removeEventListener('storage', update);
  },[address,reload]);

  const {localRows,remoteRows} = findCovenants(list||[], saved.rows, term);
  const scripts = savedScripts(localRows);
  function remove(row) {
    if (!window.confirm('Remove this entry from this browser? Keep a separate copy of the script and recovery information first. This cannot spend funds or remove the covenant from Kaspa.')) return;
    if (!localCovenants(globalThis,address)) { setNotice('Could not read browser storage. Nothing removed.'); return; }
    forgetMine(keyOf(row), undefined, row.unlinked ? '' : address);
    const remaining = localCovenants(globalThis,address);
    setList(remaining);
    window.dispatchEvent(new Event('covex:source-updated'));
    setNotice(!remaining || remaining.some(r => keyOf(r) === keyOf(row)) ? 'Could not update browser storage.' : 'Removed from this browser.');
  }
  // Match local and remote IDs before deciding if search adds anything.
  const count = new Set([...(list || []), ...saved.rows].map(row => row.id)).size;
  const matches = localRows.length + remoteRows.length;
  return <main className="cv-portfolio cx-mine-page" data-testid="my-covenants">
    <header className="mine-heading">
      <h1 className="h-display" data-title-plain>My covenants</h1>
      {count > 0 && <Link className="mine-build" to="/build"><span aria-hidden="true">+</span> Build</Link>}
    </header>
    {(count > 1 || term) && <div className="cv-filter">
      <input type="search" maxLength={128} autoComplete="off" value={term} onChange={e => search(e.target.value)} aria-label="Find a covenant" placeholder="Search by name, address or ID" />
      {term.trim() && matches > 0 && <>
        <span role="status">{display.count(matches)} matching</span>
        <button type="button" className="cv-text-action" onClick={()=>search('')}>Clear search</button>
      </>}
    </div>}
    {list===null&&<p role="alert">Browser records unavailable. Check storage access before making changes.</p>}
    {notice && <p role="status">{notice}</p>}
    {localRows.length > 0 && <ul className="mine-list" aria-label="Saved in this browser">
      {localRows.map(c => <li key={keyOf(c)} className="cv-record">
        <CovenantMark/>
        <div className="cv-record-main">
          <h2 data-title-plain>{c.contract || c.workspace?.name || 'Covenant'}</h2>
          <p>{c.amount===null?'Recorded amount unavailable':
            <>Recorded <span className="cv-exact"><ExactKas display={display} amount={c.amount}/></span></>}</p>
          {c.unlinked && !c.workspace && <p>Browser record without a linked account</p>}
        </div>
        {network && <OpenProject to={studioPathOf(c)} verify={c.unlinked && !c.workspace}/>}
        <details>
          <summary>Details</summary>
          <div>{c.claimed ? 'Imported' : 'Created here'}. Recorded amounts are historical.</div>
          {display.date(c.updated)&&<div>Saved here <Stamp display={display} at={c.updated}/></div>}
          {c.workspace&&<div>Saved on Covex{c.workspace.name&&c.workspace.name!==c.contract?' as '+c.workspace.name:''}
            {c.workspace.rev?<span> (revision {display.count(c.workspace.rev)})</span>:''}</div>}
          {timestamp(c.workspace?.updated)>0&&<div>Updated on Covex <Stamp display={display} at={timestamp(c.workspace.updated)}/></div>}
          <div>Studio ID <ChainId value={c.id}/></div>
          {c.address && <div>Address <ChainId value={c.address} kind="address" /></div>}
          {c.txid && <div>Transaction <ChainId value={c.txid} /> <ExplorerLink className="cv-text-action" kind="txid" value={c.txid} network={c.network ?? network} fallback={null}>Explorer</ExplorerLink></div>}
          <button type="button" className="cv-remove" onClick={()=>remove(c)}>Remove from list</button>
        </details>
      </li>)}
    </ul>}
    {remoteRows.length > 0 && <ul className="mine-list" aria-label="Saved on Covex" data-testid="my-covenants-saved">
      {remoteRows.map(w => <li key={w.id} className="cv-record">
        <CovenantMark/>
        <div className="cv-record-main">
          <h2 data-title-plain>{w.name || w.contract || 'Project'}</h2>
          <p>Saved on Covex</p>
        </div>
        <OpenProject to={'/studio/w/' + w.id}/>
        <details>
          <summary>Details</summary>
          {w.rev ? <div>Revision {display.count(w.rev)}</div> : null}
          <div><Stamp display={display} at={timestamp(w.updated)}/></div>
          <div>Studio ID <ChainId value={w.id}/></div>
        </details>
      </li>)}
    </ul>}
    {saved.state === 'loading' && <p role="status">Checking saved projects</p>}
    {saved.state === 'error' && <p role="alert">Couldn’t load projects saved on Covex. <button className="cv-text-action" onClick={reload}>Retry</button></p>}
    {list && !matches && (saved.state === 'ready' || (saved.state === 'signed-out' && term.trim())) && (term.trim()
      ? <div className="cv-empty"><h2 data-title-plain>No matches</h2><button className="cv-text-action" onClick={()=>search('')}>Clear search</button></div>
      : <div className="cv-empty">
        <CovenantMark/>
        <h2 data-title-plain>No saved covenants here yet</h2>
        <p>Build a covenant or claim one you created elsewhere.</p>
        <Link className="cv-primary" to="/build">Open Build</Link>
      </div>)}
    {saved.state === 'signed-out' && !network && <p className="cv-account-note">Select a matching Kaspa mainnet account to check balances and saved projects.</p>}
    {saved.state === 'signed-out' && network && <p className="cv-account-note">{address ? 'Sign in to Studio to see saved projects.' : 'Connect a wallet to see your saved projects.'}</p>}
    <div className="mine-tools">
      <nav aria-label="Covenant tools">
        <Link to="/studio?pick=1">Studio projects</Link>
        <Link to="/studio/manage">Manage events</Link>
        <Link to="/activity">My activity</Link>
        {address && <Link to={'/address/' + encodeURIComponent(address)}>My portfolio</Link>}
      </nav>
      {network&&scripts.length>0&&<SavedScriptBalances key={scripts.join(',')} addresses={scripts} network={network} display={display}/>}
      <PersonalDisplay display={display} section="mine"/>
    </div>
  </main>;
}

function OpenProject({to, verify}) {
  return <Link className="cv-primary" to={to}>{verify ? 'Verify in Studio' : 'Open in Studio'}
    <svg aria-hidden="true" width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 10h14m-6-6 6 6-6 6"/>
    </svg>
  </Link>;
}

function CovenantMark() {
  return <svg className="mine-mark" aria-hidden="true" width="76" height="76" viewBox="0 0 80 80" fill="none">
    <g strokeLinejoin="round" stroke="currentColor">
      <path d="M7 51 39 33 73 51 41 70Z" fill="#08786a" strokeOpacity=".43"/>
      <path d="M7 40 39 22 73 40 41 59Z" fill="#139886" strokeOpacity=".6"/>
      <path d="M7 29 39 11 73 29 41 48Z" fill="#4ddbc3"/>
      <path d="m7 29 34 1 32-1-32 19Z" fill="#24b39e" stroke="none"/>
      <path d="m7 29 32-18 2 19Z" fill="#9cf9e8" stroke="none"/>
      <path d="M41 48v22M7 29v22m66-22v22" strokeOpacity=".35"/>
    </g>
  </svg>;
}
