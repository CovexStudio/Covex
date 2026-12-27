import TreasuryRehearsal from './TreasuryRehearsal.jsx';
import { addressHint } from '../lib/addressHint.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useWallet } from '../components/WalletContext.jsx';
import { Activity, ArrowRight, FileText, ListChecks, RefreshCw, Wallet } from '../lib/routeIcons.js';
import ReviewAlerts from './ReviewAlerts.jsx';
import { reminderLog, requestAlerts } from '../lib/activityReminders.js';
import ActivityLibrary from './ActivityLibrary.jsx';
import DeviceReceipts from './DeviceReceipts.jsx';
import { localDesigns } from '../lib/platform/studioDraftProject.js';
import { draftList, setDraftVisibility, useDraftVisibility } from '../lib/draftVisibility.js';
import { workspaceListings, refreshingActivity, activityResult, activityAccount, activityMatches, deviceDrafts, loadActivity, reviewSchedule, REVIEW_LIMIT } from '../lib/activityCenter.js';
import { usePersonalDisplay } from '../lib/personalDisplay.js';
import PersonalDisplay, { ExactKas, Stamp } from './PersonalDisplay.jsx';
import './activityCenter.css';

function Loading({part,what}) {
  return part?.failed?<p role="alert">{what} unavailable. Refresh to try again.</p>:<p role="status">Checking {what.toLowerCase()}</p>;
}
function Go({to,children,linkRef}) {
  return <Link ref={linkRef} className="ac-link" to={to}>{children}<ArrowRight size={16} aria-hidden="true"/></Link>;
}

function WalletCard({account,part,display}) {
  const {address}=account;
  return <section className="ac-card ac-wallet">
    <h2><Wallet size={19} aria-hidden="true"/>Wallet balance</h2>
    {!part?.at?<Loading part={part} what="Balance"/>:<>
      {(part.failed||part.refreshing)&&<p role={part.failed?'alert':'status'}>Stale balance. {part.failed?'Refresh failed.':'Checking for an update.'}</p>}
      <strong className="ac-amount"><ExactKas amount={part.data} display={display}/></strong>
      <p>Kaspa mainnet address balance from the Covex API, checked <Stamp display={display} at={part.at}/></p>
    </>}
    <details><summary><span className="sr-only">Wallet address </span>{addressHint(address)}</summary><code>{address}</code></details>
    <Go to={'/address/'+encodeURIComponent(address)}>Open address portfolio</Go>
    <div className="ac-balances">
      <h3>Contract balances</h3>
      <p>Check saved scripts separately. A balance alone does not establish a claim.</p>
      <Go to="/studio/my-covenants">My covenants</Go>
    </div>
  </section>;
}
function Drafts({drafts,display,address}) {
  const [saved,setDesigns]=useState();
  const [notice,setNotice]=useState('');
  const refresh=useDraftVisibility();
  useEffect(()=>{
    let active=true;
    localDesigns().then(rows=>{if(active)setDesigns(rows);},()=>{if(active)setDesigns(null);});
    return ()=>{active=false;};
  },[drafts]);
  const {logic}=drafts;
  const designRows=draftList('design',saved,address);
  const workspaces=draftList('workspace',workspaceListings(),address);
  const designs=saved===undefined?undefined:designRows?.length??null;
  const studio=workspaces?.length??null;
  const entries=[...(designRows??[]).map(row=>({...row,kind:'design'})),
    ...(workspaces??[]).map(row=>({...row,kind:'workspace'}))];
  function change(item,limited){
    try{
      setDraftVisibility(item.kind,item.id,address,limited);
      setNotice(limited?'Shown only for this account.':'Shown for everyone in this browser.');
    }catch{setNotice('Visibility could not be saved. Check this browser’s storage and refresh.');}
    refresh();
  }
  return <section className="ac-card ac-drafts">
    <h2><FileText size={19} aria-hidden="true"/>Local drafts</h2>
    <p>Studio drafts appear for everyone in this browser by default. Logic drafts stay in this tab.</p>
    {!!address && entries.length>0 && <details className="ac-visibility">
      <summary>Draft visibility</summary>
      <p>Choose which drafts appear only for this account in local lists. This does not encrypt your work. Anyone with browser access or a saved link on this device can still open it.</p>
      {entries.map((item,index)=>{
        const title=item.name || (item.kind==='design'?'Untitled design':'Untitled workspace');
        return <label key={item.kind+item.id}>
          <span className="ac-draft-name"><strong dir="auto">{title}</strong>
            <small id={'ac-draft-'+index}>{item.kind==='design'?'Studio design':'Workspace'} · {item.id.slice(-6)}</small>
          </span>
          <span>
            <input type="checkbox" checked={item.limited} aria-describedby={'ac-draft-'+index} aria-label={'Only this account for '+title}
              onChange={event=>change(item,event.target.checked)}/>
            Only this account
          </span>
        </label>;
      })}
      <p role="status">{notice}</p>
    </details>}
    {!address && <p>Connect an account to see drafts listed only for that account.</p>}
    <div className="ac-line">
      <div><h3>Studio designs</h3><span>{designs===undefined?'Checking storage':designs===null?'Storage unavailable':display.count(designs)+' local '+(designs===1?'project':'projects')}</span></div>
      <Go to="/studio">Open Studio</Go>
    </div>
    <div className="ac-line">
      <div><h3>Saved workspaces</h3><span>{studio===null?'Storage unavailable':display.count(studio)+' unfunded '+(studio===1?'draft':'drafts')}</span></div>
      <Go to="/studio?pick">Projects</Go>
    </div>
    <div className="ac-line">
      <div><h3>Logic Studio</h3><span>{logic===null?'Storage unavailable':logic?'One saved in this tab':'No draft in this tab'}</span></div>
      <Go to="/design">Open editor</Go>
    </div>
    {logic===1&&<p>Choose Restore in Logic Studio to reopen your saved rules.</p>}
  </section>;
}
function ReviewRows({data,display,alerts}) {
  const links=useRef(new Map());
  const [cutoff,setCutoff]=useState(()=>Date.now());
  const remind=display.options.lead;
  const {rows,next}=reviewSchedule(data.rows,cutoff,remind);
  useEffect(()=>{
    const update=()=>setCutoff(Date.now());
    const timer=next?setTimeout(update,Math.max(1,next-Date.now()+1)):null;
    document.addEventListener('visibilitychange',update);
    window.addEventListener('pageshow',update);
    window.addEventListener('focus',update);
    return ()=>{
      clearTimeout(timer);
      document.removeEventListener('visibilitychange',update);
      window.removeEventListener('pageshow',update);
      window.removeEventListener('focus',update);
    };
  },[next]);
  return <>
    {rows.length>0&&<p className="ac-reminder">{remind?
      'On-page reminder set for '+display.count(remind)+' minutes before expiry.':
      'For an on-page expiry alert, open Display & reminders.'}</p>}
    <ReviewAlerts alerts={alerts} onDismiss={id=>links.current.get(id)?.focus()} rows={rows} cutoff={cutoff} lead={remind} display={display}/>
    {rows.map(x=><div className="ac-line" key={x.id}>
      <div>
        <h3>{x.optional?'Optional signature':'Co-signature requested'}</h3>
        <code>{x.id}</code>
        {remind>0&&x.expiry-cutoff<=remind*60000&&<strong className="ac-soon">Expiring soon</strong>}
        <span>Expires <Stamp display={display} at={x.expiry} deadline/></span>
      </div>
      <Go to={x.href} linkRef={node=>{
        if(node) links.current.set(x.id,node);
        else links.current.delete(x.id);
      }}>Review spend</Go>
    </div>)}
    {data.unavailable?.map(id=><div key={id} className="ac-line">
      <div>
        <h3>Request needs a new copy</h3>
        <code>{id}</code>
        <span>Co-sign cannot review this version or its transaction details. Keep the original file and ask the sender to check the spend.</span>
      </div>
    </div>)}
    {data.incomplete?<p role="alert">Some requests could not be verified for review. Refresh to check again.</p>:
      rows.length===0&&<p className="ac-empty">No open signature requests found in this check.</p>}
  </>;
}

function Attention({account,part,display}) {
  // A refresh unmounts the rows while the next response is pending.
  // Keep the permission choice and in-memory dismissal log for this
  // account view, including when browser storage is unavailable.
  const [log] = useState(()=>reminderLog());
  const [permission,setPermission] = useState('off');
  const asking = useRef(false);
  async function toggle() {
    if (permission==='granted') return setPermission('off');
    if (asking.current) return;
    asking.current = true;
    setPermission('asking');
    try {
      setPermission(await requestAlerts());
    } finally {
      asking.current = false;
    }
  }
  const alerts = {log,permission,setPermission,toggle};
  return <section className="ac-card">
    <h2><ListChecks size={20} aria-hidden="true"/>For review</h2>
    {!account.signer?<p>This address has no Schnorr key to match against requests.</p>:<>
      <p>This check covers up to {display.count(REVIEW_LIMIT)} recent spends naming this key. Anyone can name a signer. Review the amounts and recipients before deciding.</p>
      {!part||part.failed?<Loading part={part} what="Signature requests"/>:<ReviewRows alerts={alerts} data={part.data} display={display}/>}
      <Go to="/cosign">Open co-signing</Go>
    </>}
  </section>;
}

function Recent({part,display}) {
  const [label,setLabel]=useState('');
  const [term,setTerm]=useState('');
  const [days,setDays]=useState(0);
  const rows=part?.data||[];
  const hits=activityMatches(rows,label,term,days,part?.at);
  const choices=[...new Set(rows.map(row=>row.label))];
  if(label && !choices.includes(label)) choices.push(label);
  return <section className="ac-card">
    <h2><Activity size={19} aria-hidden="true"/>Recent contract activity</h2>
    <p>Contracts created by this address.{(rows.length>1 || days>0) && ' Time filters exclude undated records.'}</p>
    {part?.at&&<p>Last checked <Stamp display={display} at={part.at}/></p>}
    {(rows.length>1 || term || label || days>0)&&<div className="ac-filters">
      <input value={term} type="search" autoComplete="off" maxLength={64} aria-label="Filter by contract ID"
        placeholder="Contract ID" onChange={e=>setTerm(e.target.value)}/>
      <select value={label} aria-label="Activity type" onChange={e=>setLabel(e.target.value)}>
        <option value="">All activity</option>
        {choices.map(option=><option key={option}>{option}</option>)}
      </select>
      <select value={days} aria-label="Activity period" onChange={e=>setDays(Number(e.target.value))}>
        <option value="0">All dates</option>
        <option value="1">Last {display.count(24)} hours</option>
        <option value="7">Last {display.count(7)} days</option>
        <option value="30">Last {display.count(30)} days</option>
      </select>
    </div>}
    {!!(term||label||days)&&<div className="ac-line">
      <span role="status">{display.count(hits.length)} of {display.count(rows.length)} records</span>
      <button type="button" onClick={()=>{setLabel('');setTerm('');setDays(0);}}>Clear filters</button>
    </div>}
    {!part||part.failed?<Loading part={part} what="Contract history"/>:
      part.data.length===0?<p className="ac-empty">No indexed events found for this address.</p>:
      hits.length===0?<p className="ac-empty">No matching records in this check.</p>:
      <ol>{hits.map(row=><li key={row.id} className="ac-line">
        <div><h3>{row.label}</h3>{row.at?<Stamp display={display} at={row.at}/>:<span>Time unavailable</span>}</div>
        <Go to={'/covenant/'+row.contract}><code>{row.contract}</code></Go>
      </li>)}</ol>}
  </section>;
}

function Snapshot({account,network,display}) {
  const [revision,setRevision]=useState(0);
  const [drafts,setDrafts]=useState(()=>deviceDrafts(network));
  const [parts,setParts]=useState({});
  const refresh=()=>{
    setParts(refreshingActivity);
    setDrafts(deviceDrafts(network));
    setRevision(n=>n+1);
  };
  const connected=account.state==='connected';
  const kinds=useMemo(()=>account.signer?['balance','events','reviews']:['balance','events'],[account.signer]);
  const pending=connected&&kinds.some(k=>!parts[k]||parts[k].refreshing);
  useEffect(()=>{
    if (!connected) return;
    const ctrl=new AbortController();
    const publish=(kind,part)=>{
      if (!ctrl.signal.aborted) setParts(old=>activityResult(old,kind,part));
    };
    for (const kind of kinds) {
      loadActivity(kind,account,{signal:ctrl.signal}).then(
        data=>publish(kind,{data,at:Date.now()}),
        ()=>publish(kind,{failed:true})
      );
    }
    return ()=>ctrl.abort();
  },[account,kinds,connected,revision]);
  return <div className="activity-center">
    <header>
      <h1>My activity</h1>
      <button type="button" disabled={pending} onClick={refresh}>
        <RefreshCw size={16} aria-hidden="true"/>{pending?'Checking':'Refresh'}
      </button>
    </header>
    <div className={connected ? "ac-grid" : "ac-grid ac-guest"}>
      <div className="ac-stack ac-main">
        {connected&&<DeviceReceipts display={display} address={account.address}/>}
        {connected?<><Attention key={display.options.lead} display={display} account={account} part={parts.reviews}/><Recent display={display} part={parts.events}/></>:
          <section className="ac-card ac-welcome">
            <Wallet size={26} aria-hidden="true"/>
            <h2>{account.state==='disconnected'?'See your wallet activity':'Check your wallet connection'}</h2>
            <p>{account.state==='disconnected'?'Connect to view your mainnet balance, co-signing requests and contract events. No signature is needed to view them.':
              'Reconnect with a valid Kaspa mainnet account and matching network to read activity.'}</p>
            {account.state==='disconnected'&&<button type="button" onClick={()=>window.dispatchEvent(new CustomEvent('covex:open-wallet-drawer'))}>Connect wallet</button>}
          </section>}
        {!connected&&<DeviceReceipts display={display}/>}
        <ActivityLibrary key={revision} account={account}/>
      </div>
      <div className="ac-stack">
        {connected?<WalletCard display={display} account={account} part={parts.balance}/>:null}
        <Drafts drafts={drafts} display={display} address={connected?account.address:null}/>
      </div>
    </div>
    <PersonalDisplay display={display} section="activity"/>
  </div>;
}

export default function ActivityCenter() {
  const {search} = useLocation();
  return new URLSearchParams(search).get('rehearsal') === 'treasury'
    ? <TreasuryRehearsal />
    : <WalletActivityCenter />;
}

function WalletActivityCenter() {
  const {address,appNetwork,activeWalletId,networkMismatch,network:walletNetwork}=useWallet();
  const display=usePersonalDisplay();
  const mismatch=Boolean(networkMismatch);
  const account=useMemo(()=>activityAccount({address,appNetwork,walletNetwork,networkMismatch:mismatch}),[address,appNetwork,walletNetwork,mismatch]);
  // New identity, new component. Old results disappear before the next paint.
  return <Snapshot key={[activeWalletId,address,appNetwork,account.state].join('/')}
    account={account} display={display} network={appNetwork}/>;
}
