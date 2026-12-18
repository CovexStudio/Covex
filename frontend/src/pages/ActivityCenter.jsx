import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useWallet } from '../components/WalletContext.jsx';
import { Activity, ArrowRight, FileText, ListChecks, RefreshCw, Wallet } from '../lib/routeIcons.js';
import { activityAccount, deviceDrafts, loadActivity, REVIEW_LIMIT } from '../lib/activityCenter.js';
import { kasText } from '../lib/platform/kindView.js';
import './activityCenter.css';

const short = text => text.slice(0,12)+'…'+text.slice(-7);
const format = new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short'});
function Stamp({at}) {
  return <time dateTime={new Date(at).toISOString()}>{format.format(at)}</time>;
}
function Loading({part,what}) {
  return part?.failed?<p role="alert">{what} unavailable. Refresh to try again.</p>:<p role="status">Checking {what.toLowerCase()}…</p>;
}
function Go({to,children}) {
  return <Link className="ac-link" to={to}>{children}<ArrowRight size={16} aria-hidden="true"/></Link>;
}

function WalletCard({account,part}) {
  const {address}=account;
  return <section className="ac-card ac-wallet">
    <h2><Wallet size={19} aria-hidden="true"/>Wallet balance</h2>
    {!part||part.failed?<Loading part={part} what="Balance"/>:<>
      <strong className="ac-amount">{kasText(part.data)}</strong>
      <p>Kaspa mainnet · Checked <Stamp at={part.at}/></p>
    </>}
    <details><summary>{short(address)}</summary><code>{address}</code></details>
    <Go to={'/address/'+encodeURIComponent(address)}>Open address portfolio</Go>
  </section>;
}
function Drafts({drafts}) {
  const {studio,logic}=drafts;
  return <section className="ac-card ac-drafts">
    <h2><FileText size={19} aria-hidden="true"/>Local drafts</h2>
    <p>Saved on this device. Drafts are shared across wallet connections.</p>
    <div className="ac-line">
      <div><h3>Studio</h3><span>{studio===null?'Storage unavailable':studio+' unfunded '+(studio===1?'draft':'drafts')}</span></div>
      <Go to="/studio?pick">Projects</Go>
    </div>
    <div className="ac-line">
      <div><h3>Logic Studio</h3><span>{logic===null?'Storage unavailable':logic?'One saved in this tab':'No draft in this tab'}</span></div>
      <Go to="/design">Open editor</Go>
    </div>
    {logic===1&&<p>Choose Restore in Logic Studio to reopen your saved rules.</p>}
  </section>;
}
function ReviewRows({data}) {
  const [cutoff,setCutoff]=useState(()=>Date.now());
  const rows=data.rows.filter(row=>row.expiry>cutoff);
  const next=rows.length?Math.min(...rows.map(row=>row.expiry)):0;
  useEffect(()=>{
    if (!next) return;
    const update=()=>setCutoff(Date.now());
    const timer=setTimeout(update,Math.max(1,next-Date.now()+1));
    document.addEventListener('visibilitychange',update);
    window.addEventListener('pageshow',update);
    return ()=>{
      clearTimeout(timer);
      document.removeEventListener('visibilitychange',update);
      window.removeEventListener('pageshow',update);
    };
  },[next]);
  return <>
    {rows.map(x=><div className="ac-line" key={x.id}>
      <div>
        <h3>{x.optional?'Optional signature':'Co-signature requested'}</h3>
        <code>{short(x.id)}</code>
        <span>Expires <Stamp at={x.expiry}/></span>
      </div>
      <Go to={x.href}>Review spend</Go>
    </div>)}
    {data.incomplete?<p role="alert">Some requests could not be verified and are hidden. Refresh to check again.</p>:
      rows.length===0&&<p className="ac-empty">No open signature requests found in this check.</p>}
  </>;
}

function Attention({account,part}) {
  return <section className="ac-card">
    <h2><ListChecks size={20} aria-hidden="true"/>For review</h2>
    {!account.signer?<p>This address has no Schnorr key to match against requests.</p>:<>
      <p>This check covers up to {REVIEW_LIMIT} recent spends naming this key. Anyone can name a signer. Review the amounts and recipients before deciding.</p>
      {!part||part.failed?<Loading part={part} what="Signature requests"/>:<ReviewRows data={part.data}/>}
      <Go to="/cosign">Open co-signing</Go>
    </>}
  </section>;
}

function Recent({part}) {
  return <section className="ac-card">
    <h2><Activity size={19} aria-hidden="true"/>Recent contract activity</h2>
    <p>Indexed events for contracts created by this address.</p>
    {!part||part.failed?<Loading part={part} what="Contract history"/>:
      part.data.length===0?<p className="ac-empty">No indexed events found for this address.</p>:
      <ol>{part.data.map(row=><li key={row.id} className="ac-line">
        <div><h3>{row.label}</h3>{row.at&&<Stamp at={row.at}/>}</div>
        <Go to={'/covenant/'+row.contract}><code>{short(row.contract)}</code></Go>
      </li>)}</ol>}
  </section>;
}

function Snapshot({account,network,refresh}) {
  const [drafts]=useState(()=>deviceDrafts(network));
  const [parts,setParts]=useState({});
  const connected=account.state==='connected';
  const kinds=useMemo(()=>account.signer?['balance','events','reviews']:['balance','events'],[account.signer]);
  const pending=connected&&kinds.some(k=>!parts[k]);
  useEffect(()=>{
    if (!connected) return;
    const ctrl=new AbortController();
    const publish=(kind,part)=>{
      if (!ctrl.signal.aborted) setParts(old=>({...old,[kind]:part}));
    };
    for (const kind of kinds) {
      loadActivity(kind,account,{signal:ctrl.signal}).then(
        data=>publish(kind,{data,at:Date.now()}),
        ()=>publish(kind,{failed:true})
      );
    }
    return ()=>ctrl.abort();
  },[account,kinds,connected]);
  return <div className="activity-center">
    <header>
      <h1>My activity</h1>
      <button type="button" disabled={pending} onClick={refresh}>
        <RefreshCw size={16} aria-hidden="true"/>{pending?'Checking…':'Refresh'}
      </button>
    </header>
    <div className="ac-grid">
      <div className="ac-stack">
        {connected?<WalletCard account={account} part={parts.balance}/>:null}
        <Drafts drafts={drafts}/>
      </div>
      <div className="ac-stack ac-main">
        {connected?<><Attention account={account} part={parts.reviews}/><Recent part={parts.events}/></>:
          <section className="ac-card ac-welcome">
            <Wallet size={26} aria-hidden="true"/>
            <h2>{account.state==='disconnected'?'See your wallet activity':'Check your wallet connection'}</h2>
            <p>{account.state==='disconnected'?'Connect to see your mainnet balance, co-signing requests and contract events. Opening this view never requests a signature.':
              'Reconnect with a valid Kaspa mainnet account and matching network to read activity.'}</p>
            {account.state==='disconnected'&&<button type="button" onClick={()=>window.dispatchEvent(new CustomEvent('covex:open-wallet-drawer'))}>Connect wallet</button>}
          </section>}
      </div>
    </div>
  </div>;
}

export default function ActivityCenter() {
  const {address,appNetwork,activeWalletId,networkMismatch}=useWallet();
  const [revision,setRevision]=useState(0);
  const mismatch=Boolean(networkMismatch);
  const account=useMemo(()=>activityAccount({address,appNetwork,networkMismatch:mismatch}),[address,appNetwork,mismatch]);
  // New identity, new component. Old results disappear before the next paint.
  return <Snapshot key={[activeWalletId,address,appNetwork,account.state,revision].join('/')}
    account={account} network={appNetwork} refresh={()=>setRevision(n=>n+1)}/>;
}
