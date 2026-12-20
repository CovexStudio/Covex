import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChainId } from '../components/ChainId.jsx';
import { useWallet } from '../components/WalletContext';
import { explorerTxUrl } from '../lib/explorer.js';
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
  return <Library network={network} key={[address, activeWalletId, appNetwork, networkMismatch, network].join('/')} address={network ? address : ''} />;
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
    forgetMine(keyOf(row));
    const remaining = localCovenants(globalThis,address);
    setList(remaining);
    setNotice(!remaining || remaining.some(r => keyOf(r) === keyOf(row)) ? 'Could not update browser storage.' : 'Removed from this browser.');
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
    <PersonalDisplay display={display} section="mine"/>
    {!!(list?.length || saved.rows.length) && <div className="cv-filter">
      <input type="search" maxLength={128} autoComplete="off" value={term} onChange={e => search(e.target.value)} aria-label="Find a covenant" placeholder="Search by name, address or ID" />
      <Link className="cv-text-action" to="/sandbox">Build a covenant</Link>
    </div>}
    {term.trim()&&(localRows.length+remoteRows.length)>0&&<div className="cv-account-pager">
      <span role="status">{display.count(localRows.length+remoteRows.length)} matching</span>
      <button type="button" className="cv-text-action" onClick={()=>search('')}>Clear search</button>
    </div>}
    {list===null&&<p role="alert">Browser records unavailable. Check storage access before making changes.</p>}
    {!!list?.length&&<p className="cv-source">Recorded amounts are historical. Older browser records may have no linked account.</p>}
    {network&&scripts.length>0&&<SavedScriptBalances key={scripts.join(',')} addresses={scripts} network={network} display={display}/>}
    {notice && <p role="status">{notice}</p>}
    {!!localRows.length && <section>
      <div className="cv-list-header"><h2 data-title-plain>In this browser</h2><span>{display.count(localRows.length)} saved</span></div>
      <ul className="cv-contracts">
        {localRows.map(c => <li key={keyOf(c)} className="cv-record">
          <div className="cv-record-main">
            <h3 data-title-plain>{c.contract || 'Covenant'}</h3>
            <p>{c.claimed ? 'Imported' : 'Created here'}</p><p>{c.amount===null?'Recorded amount unavailable':
              <>Recorded <span className="cv-exact"><ExactKas display={display} amount={c.amount}/></span></>}</p>
            {c.workspace&&<p>Saved on Covex{c.workspace.name&&c.workspace.name!==c.contract?' as '+c.workspace.name:''}
              {c.workspace.rev?<span className="cv-exact"> Revision {display.count(c.workspace.rev)}</span>:''}</p>}
          </div>
          <Link className="cv-text-action" to={studioPathOf(c)}>Open in Studio</Link>
          <details>
            <summary>Details</summary>
            {display.date(c.updated)&&<div>Saved here <Stamp display={display} at={c.updated}/></div>}
            {timestamp(c.workspace?.updated)&&<div>Updated on Covex <Stamp display={display} at={timestamp(c.workspace.updated)}/></div>}
            <div>Studio ID <ChainId value={c.id}/></div>
            {c.address && <div>Address <ChainId value={c.address} kind="address" /></div>}
            {c.txid && <div>Transaction <ChainId value={c.txid} /> <a className="cv-text-action" href={explorerTxUrl(c.txid)} target="_blank" rel="noreferrer">Explorer</a></div>}
            <button type="button" className="cv-remove" onClick={()=>remove(c)}>Remove from list</button>
          </details>
        </li>)}
      </ul>
    </section>}
    {!!remoteRows.length && <section>
      <div className="cv-list-header"><h2 data-title-plain>Saved on Covex</h2><span>{display.count(remoteRows.length)} {remoteRows.length===1?'project':'projects'}</span></div>
      <ul className="cv-contracts" data-testid="my-covenants-saved">
        {remoteRows.map(w => <li key={w.id} className="cv-record">
          <div className="cv-record-main"><h3 data-title-plain>{w.name || w.contract || 'Project'}</h3>
            {w.rev ? <p>Revision {display.count(w.rev)}</p> : null}<Stamp display={display} at={timestamp(w.updated)}/><ChainId value={w.id}/></div>
          <Link className="cv-text-action" to={'/studio/w/' + w.id}>Open in Studio</Link>
        </li>)}
      </ul>
    </section>}
    {saved.state === 'loading' && <p role="status">Checking saved projects</p>}
    {saved.state === 'error' && <p role="alert">Couldn’t load projects saved on Covex. <button className="cv-text-action" onClick={reload}>Retry</button></p>}
    {list && !remoteRows.length && !localRows.length && ['signed-out','ready'].includes(saved.state) && (term.trim() ? <div className="cv-empty"><h3 data-title-plain>No matches</h3><button className="cv-text-action" onClick={()=>search('')}>Clear search</button></div>
      : <div className="cv-empty">
        <h2 data-title-plain>No saved covenants here yet</h2>
        <p>Build a covenant or claim one you created elsewhere. This list keeps your Studio links on this device.</p>
        <Link className="cv-primary" to="/sandbox">Open Build</Link>
      </div>)}
    {saved.state === 'signed-out' && !network && <p className="cv-account-note">Select a matching Kaspa mainnet account to check balances and saved projects.</p>}
    {saved.state === 'signed-out' && network && <p className="cv-account-note">Sign in to Studio with Covex Wallet to see projects saved on other devices.</p>}
  </main>;
}
