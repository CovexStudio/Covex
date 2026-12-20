import { useState, useMemo, useRef } from 'react';
import { Check, Copy, Ellipsis, Plus, Search, X } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { useWallet } from '../../components/WalletContext';
import { useStudioProjects } from '../../components/studioProjectContext.js';
import { buildClaimPath } from '../../lib/claim/publishHandoff.js';
import { eventPath } from '../../lib/platform/creatorEvents.js';
import { pickerId } from './projectRows.js';
import { useObservedRead } from '../../components/useObservedRead.js';
import { useCallback } from 'react';
import { readWorkspaceCoin } from './ideChain.js';
import { kas } from './projectRows.js';
import ProjectPreview from './ProjectPreview.jsx';

const size=12;
const dateFormat = new Intl.DateTimeFormat('en-GB',{day:'numeric',month:'long',year:'numeric'});
const short = id=>id.slice(0,8)+'…'+id.slice(-6);

function Covenant({row,owner,single}) {
  const [expanded,toggle]=useState(false);
  const read=useCallback(signal=>readWorkspaceCoin(row.id,row.address,false,signal),[row.id,row.address]);
  const observed=useObservedRead(read,(single || row.kind==="Pending confirmation" || expanded) && row.local && row.address ? row.id : false,15000,30000);
  const reading=observed?.status==='ok'?observed.value:null;
  const current=reading?.coin;
  const match=reading?.coins?.find(c=>c.txid===row.txid && c.index===row.index && (c.covenant_id || '')===(row.tx?'':row.id) &&
    (!row.lock || c.script==='aa20'+row.lock+'87') && c.daa);
  const bound=current?.observed && current.covenant_id===row.id && current.daa_score;
  const amount=bound?kas(current.value_sompi):match?kas(match.amount):'';
  const stage=amount && row.kind==='Pending confirmation'?'Funded':current?.unspent===false && !match?'Recorded output spent':row.kind;
  const [copied,result]=useState('');
  const label=row.tx?'Transaction ID':'Covenant ID';
  const date=new Date(row.created);
  async function copy(){
    try { await navigator.clipboard.writeText(row.id);result('Copied'); }
    catch { result('Select and copy the full ID');toggle(true); }
  }
  return <li className="studio-project">
    <ProjectPreview key={row.event || row.id} row={row} owner={owner}/>
    <div className="project-info">
      <div className="project-stage"><span>{stage}</span>
        {!row.compiled && <button aria-expanded={expanded} onClick={()=>toggle(!expanded)} aria-label={'Details for '+row.name}><Ellipsis size={19}/></button>}
      </div>
      <h2 dir="auto">{row.name}</h2>
      {row.amount && <p className="initial-amount">{row.amount}<small>{row.kind==='Claimed'?'At claim':'At funding'}</small></p>}
      {amount && amount!==row.amount && <p className="project-date">Current output · {amount}</p>}
      {Number.isFinite(date.getTime()) && date.getTime()>0 &&
        <p className="project-date">{row.compiled?'Compiled':row.local?'Saved':row.event?'Published':'Created'} <time dateTime={date.toISOString()}>{dateFormat.format(date)}</time></p>}
      {!row.compiled && <div className="project-identity">
        <code title={row.id}>{short(row.id)}</code>
        <button type="button" aria-label={'Copy '+label.toLowerCase()} onClick={copy}>{copied==='Copied'?<Check size={16}/>:<Copy size={16}/>}</button>
        <span role="status">{copied}</span>
      </div>}
      {expanded && <div className="project-detail">{label}<code>{row.id}</code>
        {row.local && row.kind!=='Spent' && <Link to="/build?mode=spend">Inspect a spend</Link>}
        <Link to="/studio/my-covenants">Inspect saved covenants</Link>
        {row.event && <Link to="/studio/manage">Manage events</Link>}
      </div>}
      <div className="project-actions">
        <Link className="open-work" to={row.to || '/studio/w/'+row.id}>
          {row.compiled?'Continue in Build':row.event?'Edit interface':row.kind==='Spent'?'View workspace':'Open in Studio'}
        </Link>
        {row.event && <Link to={eventPath(row.event,row.id)}>View event</Link>}
      </div>
    </div>
  </li>;
}

function ProjectAccess() {
  const dialog=useRef(null);
  const [err,error]=useState('');
  const navigate=useNavigate();
  return <>
    <button className="studio-access" onClick={()=>dialog.current.showModal()}><Plus size={17} aria-hidden/>Add covenant</button>
    <dialog className="project-dialog" aria-label="Add covenant" ref={dialog}>
      <div><h2>Open a covenant</h2><button aria-label="Close" onClick={()=>dialog.current.close()}><X size={19}/></button></div>
      <form onSubmit={e=>{
        e.preventDefault();
        const id=pickerId(new FormData(e.target).get('id'));
        if(!id){error('Enter a complete 64-character hexadecimal covenant ID.');return;}
        dialog.current.close();
        navigate('/studio/w/'+id);
      }}>
        <label htmlFor="ide-picker-id">Covenant ID</label>
        <div><input id="ide-picker-id" name="id" spellCheck={false} autoComplete="off" autoCapitalize="none" aria-invalid={!!err} placeholder="64 hex characters" onChange={()=>error('')}/>
        <button className="open-work" type="submit">Open</button></div>
        {err && <p role="alert">{err}</p>}
      </form>
      <Link to={buildClaimPath()}>Claim a covenant built elsewhere</Link>
      <Link to="/studio/my-covenants">My covenants</Link>
      <Link to="/build">Create in Build</Link>
    </dialog>
  </>;
}

function Collection({owner,rows,status,retry}) {
  const [term,search]=useState('');
  const [kind,filter]=useState('');
  const [sort,order]=useState('at');
  const [page,go]=useState(0);
  const kinds=[...new Set(rows.map(r=>r.kind))];
  const activeKind=kinds.includes(kind)?kind:'';
  const matches=useMemo(()=>{
    const query=term.toLowerCase().trim();
    return rows.filter(r=>rows.length===1 || ((!activeKind||r.kind===activeKind)&&
      [r.name,r.id,r.kind].some(s=>s.toLowerCase().includes(query))))
      .sort((a,b)=>(b[sort]||b.at||0)-(a[sort]||a.at||0)||a.id.localeCompare(b.id));
  },[rows,term,activeKind,sort]);
  const last=Math.max(0,Math.ceil(matches.length/size)-1);
  const index=Math.min(page,last);
  const turn=n=>{go(n);document.querySelector('.library-title h1')?.focus();};
  return <section className="studio-library" aria-labelledby="ide-picker-title" data-testid="ide-picker">
    <div className="library-title"><h1 id="ide-picker-title" tabIndex={-1}>Studio</h1><ProjectAccess/></div>
    {rows.length>1 && <div className="library-tools">
      <label><Search size={17} aria-hidden/><input type="search" value={term} onChange={e=>{search(e.target.value);go(0);}} aria-label="Find a workspace" placeholder="Search projects"/></label>
      {kinds.length>1 && <select value={activeKind} aria-label="Project status" onChange={e=>{filter(e.target.value);go(0);}}>
        <option value="">All statuses</option>{kinds.map(k=><option key={k}>{k}</option>)}</select>}
      <select aria-label="Sort projects" value={sort} onChange={e=>{order(e.target.value);go(0);}}>
        <option value="at">Recent activity</option><option value="created">Newest first</option></select>
    </div>}
    <div role="status">
      {status==='checking' && !rows.length && <p>Checking your projects…</p>}
      {status==='error' && <p>Some projects could not be refreshed. <button onClick={retry}>Retry</button></p>}
      {!!rows.length && !matches.length && <p>No matching projects. <button onClick={()=>{search('');filter('');}}>Clear filters</button></p>}
    </div>
    {!rows.length && status!=='checking' && <div className="library-empty">
      <h2>{owner?'Start with a covenant':'Connect your wallet to open your projects'}</h2>
      <p>Compile in Build. After funding, design and publish here.</p>
      <Link to="/build" className="open-work">Open Build</Link>
    </div>}
    {!!matches.length && <ul aria-label="Your projects" className={rows.length===1?'project-list single':'project-list'}>
      {matches.slice(index*size,index*size+size).map(r=><Covenant owner={owner} single={rows.length===1} row={r} key={r.id}/>)}
    </ul>}
    {last>0 && <nav aria-label="Project pages"><button disabled={index===0} onClick={()=>turn(index-1)}>Previous</button>
      <span>{index+1} of {last+1}</span><button disabled={index===last} onClick={()=>turn(index+1)}>Next</button></nav>}
  </section>;
}

export default function IdePicker(){
  const {address,appNetwork,networkMismatch}=useWallet();
  const projects=useStudioProjects();
  return <Collection key={[address,appNetwork,networkMismatch].join('/')} owner={address} {...projects}/>;
}
