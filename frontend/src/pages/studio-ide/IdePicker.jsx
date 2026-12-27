import { useState, useMemo, useRef, useCallback, useEffect } from 'react';
import { Check, ChevronDown, Copy, Plus, Search, X } from '../../lib/routeIcons.js';
import { Link, useNavigate } from 'react-router-dom';
import { useWallet } from '../../components/WalletContext';
import { useStudioProjects } from '../../components/studioProjectContext.js';
import { buildClaimPath } from '../../lib/claim/publishHandoff.js';
import { eventPath } from '../../lib/platform/creatorEvents.js';
import { pickerId, kas } from './projectRows.js';
import { useObservedRead } from '../../components/useObservedRead.js';
import { readWorkspaceCoin } from './ideChain.js';
import { readDraft } from './ideApi.js';
import { pruneOldStudioDrafts, clearOldLocalDrafts } from '../../lib/storageQuota.js';
import { readArchive, changeArchive, selectProjects } from './projectGallery.js';
import LocalGallery from './LocalGallery.jsx';
import VprogPicker from './VprogPicker.jsx';
import ProjectPreview from './ProjectPreview.jsx';


// Decorative workspace sketch. Never loads a user's project files.
function WorkspacePreview() {
  const line = (w, c = '#2a3b44') => <span className="studio-ghost-line" style={{ width: w, background: c }} />;
  return <div className="studio-ghost" aria-hidden="true" data-testid="studio-workspace-preview">
    <div className="studio-ghost-bar">{line('38px', '#1f4a45')}{line('52px')}{line('44px')}<span className="studio-ghost-grow" />{line('46px', '#1f4a45')}</div>
    <div className="studio-ghost-main">
      <div className="studio-ghost-files">
        <small>Files</small>
        {[['index.html', '70%'], ['style.css', '58%'], ['app.js', '50%'], ['cover.svg', '62%']].map(([n, w]) => <span key={n} className="studio-ghost-file"><i />{line(w)}</span>)}
      </div>
      <div className="studio-ghost-code">
        <small>Code</small>
        {[['18%', '#2d6f66'], ['62%', '#2a3b44'], ['48%', '#3a4a2e'], ['74%', '#2a3b44'], ['40%', '#2d6f66'], ['66%', '#2a3b44'], ['30%', '#2a3b44'], ['56%', '#3a4a2e'], ['44%', '#2a3b44']].map(([w, c], i) => <span key={i} className="studio-ghost-row"><b>{i + 1}</b>{line(w, c)}</span>)}
      </div>
      <div className="studio-ghost-preview">
        <small>Live preview</small>
        <span className="studio-ghost-hero" />
        {line('64%', '#33454e')}{line('46%', '#2a3b44')}
        <span className="studio-ghost-btn" />
      </div>
    </div>
    <div className="studio-ghost-term">
      <small>Terminal</small>
      <span className="studio-ghost-row"><b>&gt;</b>{line('42%', '#2d6f66')}</span>
      <span className="studio-ghost-row"><b>&gt;</b>{line('58%', '#2a3b44')}</span>
    </div>
  </div>;
}

const size=12;
const dateFormat = new Intl.DateTimeFormat('en-GB',{day:'numeric',month:'long',year:'numeric'});
const editFormat = new Intl.DateTimeFormat('en-GB',{day:'numeric', month:'short',year:'numeric',hour:'2-digit',minute:'2-digit',timeZoneName:'short'});

function ProjectDate({label,stamp}) {
  const date = new Date(stamp);
  if (!Number.isFinite(date.getTime()) || date.getTime() <= 0) return null;
  const format = label==='Last updated' ? editFormat : dateFormat;
  return <p className="project-date">{label} <time title={date.toLocaleString()} dateTime={date.toISOString()}>{format.format(date)}</time></p>;
}

function Covenant({row,owner,single,archived,archive}) {
  const {draft,edited}=row;
  const [expanded,toggle]=useState(false);
  const read=useCallback(signal=>readWorkspaceCoin(row.id,row.address,false,signal),[row.id,row.address]);
  const observed=useObservedRead(read,(single || row.kind==="Pending confirmation" || expanded) && row.local && row.address ? row.id : false,15000,30000);
  const reading=observed?.status==='ok'?observed.value:null;
  const current=reading?.coin;
  const match=reading?.coins?.find(c=>c.txid===row.txid && c.index===row.index && (c.covenant_id || '')===(row.tx?'':row.id) &&
    (!row.lock || c.script==='aa20'+row.lock+'87') && c.daa);
  const bound=current?.observed && current.covenant_id===row.id && current.daa_score;
  const amount=bound?kas(current.value_sompi):match?kas(match.amount):'';
  const state=row.funding || row.kind;
  const stage=amount && state==='Pending confirmation'?'Funded':current?.unspent===false && !match?'Recorded output spent':state;
  const [copied,result]=useState('');
  const label=row.tx?'Transaction ID':'Covenant ID';
  async function copy(){
    try { await navigator.clipboard.writeText(row.id);result('Copied'); }
    catch { result('Select and copy the full ID');toggle(true); }
  }
  return <li className="studio-project">
    <ProjectPreview key={row.event || row.id} row={row} owner={owner} draft={draft}/>
    <div className="project-info">
      <div className="project-stage"><div>
        <span>{stage}</span>
        {row.event && stage!=='Published' && <span>Published</span>}
        {archived && <span>Archived</span>}
        </div>
        {!row.compiled && <button aria-expanded={expanded} onClick={()=>toggle(!expanded)} aria-label={'Details for '+row.name}>Details <ChevronDown size={16} aria-hidden="true"/></button>}
      </div>
      <h2 dir="auto">{row.name}</h2>
      {row.amount && <p className="initial-amount">{row.amount}<small>{row.funding==='Claimed'?'At claim':'At funding'}</small></p>}
      {amount && <p className="project-date">Current output {amount}</p>}
      <ProjectDate label={row.compiled?'Compiled':row.local?'Saved':'Created'} stamp={row.created}/>
      <ProjectDate label="Published" stamp={row.published}/>
      {edited>0 && edited!==row.published && edited!==row.created && <ProjectDate label="Last updated" stamp={edited}/>}
      {!row.compiled && <div className="project-identity">
        <span title={row.id}>{label} ending in <code>{row.id.slice(-6)}</code></span>
        <button type="button" aria-label={'Copy '+label.toLowerCase()} onClick={copy}>{copied==='Copied'?<Check size={16}/>:<Copy size={16}/>}</button>
        <span role="status">{copied}</span>
      </div>}
      {expanded && <div className="project-detail">{label}<code>{row.id}</code>
        {row.local && row.kind!=='Spent' && <Link to="/build?mode=spend">Inspect a spend</Link>}
        <Link to="/studio/my-covenants">Inspect saved covenants</Link>
        {row.event && <Link to="/studio/manage">Manage events</Link>}
        <button type="button" onClick={()=>archive(row.id,!archived)}>{archived?'Restore project':'Archive in this browser'}</button>
        <small>Archiving hides this card from the main list. The design, published event and receipts stay available.</small>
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

function Collection({owner,network,rows,status,retry}) {
  const [archived,setArchived] = useState(()=>readArchive(owner,network));
  // Read only this owner's local designs, and only on the gallery route.
  // Never send browser files through the shared navigation provider.
  const [draftEdits,setDraftEdits]=useState(()=>new Map());
  useEffect(()=>{
    const sync=event=>{
      if(!event.key) setDraftEdits(new Map());
      if(event.key?.startsWith('covex:studio-draft:')) {
        const id=event.key.slice('covex:studio-draft:'.length);
        if(rows.some(row=>row.local && row.id===id)) {
          const draft=readDraft(id,owner);
          setDraftEdits(current=>new Map(current).set(id,draft));
        }
      }
      if(!event.key || event.key.startsWith('covex.studio.archive.')) setArchived(readArchive(owner,network));
    };
    window.addEventListener('storage',sync);
    return ()=>window.removeEventListener('storage',sync);
  },[owner,network,rows]);
  const localRows=useMemo(()=>rows.map(row=>{
    if(!row.local)return row;
    const draft=draftEdits.has(row.id)?draftEdits.get(row.id):readDraft(row.id,owner);
    if(!draft)return row;
    const edited=Math.max(row.edited||0,Number(draft.at)||0);
    return {...row,draft,edited,at:Math.max(row.at||0,edited)};
  }),[rows,owner,draftEdits]);
  const [notice,announce] = useState('');
  const title=useRef(null);
  const archives=useRef(null);
  useEffect(() => {
    try { pruneOldStudioDrafts(globalThis.localStorage); } catch { /* Storage may be disabled. */ }
  }, []);
  function clearOldDrafts() {
    let result;
    try { result = clearOldLocalDrafts(globalThis.localStorage); }
    catch { announce('Browser storage is unavailable.'); return; }
    const { removedCount, freedChars } = result;
    if (removedCount > 0) {
      setDraftEdits(new Map());
      const kb = Math.max(1, Math.round(freedChars / 1024));
      announce(`Cleared ${removedCount} old local ${removedCount === 1 ? 'draft' : 'drafts'} (freed ~${kb} KB of browser storage).`);
    } else {
      announce('No old local drafts to clear.');
    }
  }
  function archive(id,value) {
    const next = changeArchive(owner,network,id,value);
    if (!next) return announce('Browser storage is unavailable. The project list is unchanged.');
    setArchived(next);
    if(!value){filter('');search('');go(0);}
    announce(value?'Archived in this browser.':'Restored to the list.');
    // The control that initiated this change just left the list.
    requestAnimationFrame(()=>{
      const target=value?archives.current:title.current;
      target?.focus({preventScroll:true});
      title.current?.scrollIntoView({block:'center',behavior:'instant'});
    });
  }
  const [term,search]=useState('');
  const [kind,filter]=useState('');
  const [sort,order]=useState('at');
  const [page,go]=useState(0);
  const kinds=[...new Set(rows.flatMap(r=>[r.kind,r.funding,archived.has(r.id)?'Archived':'']).filter(Boolean))];
  const activeKind=kinds.includes(kind)?kind:'';
  const hasArchive=kinds.includes('Archived');
  const matches=useMemo(()=>selectProjects(localRows,term,activeKind,sort,archived),[localRows,term,activeKind,sort,archived]);
  const last=Math.max(0,Math.ceil(matches.length/size)-1);
  const index=Math.min(page,last);
  const turn=n=>{go(n);document.querySelector('.library-title h1')?.focus();};
  return <section className="studio-library" aria-labelledby="ide-picker-title" data-testid="ide-picker">
    <div className="library-title"><h1 ref={title} id="ide-picker-title" tabIndex={-1}>
      <svg aria-hidden="true" className="w-7 h-7" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <rect x="3" y="3" width="18" height="18" rx="3"/>
        <path d="M3 9h18M10 9v12m4-8h3m-3 4h3"/>
      </svg>
      Studio</h1><ProjectAccess/></div>
    <VprogPicker>
      <Link className="inline-flex min-h-11 items-center text-kaspa-green" to="/roadmap#treasury">See the local vProg example</Link>
    </VprogPicker>
    {hasArchive && <div className="library-tools">
      <button ref={archives} type="button" className="ide-btn" onClick={()=>{search('');go(0);filter(activeKind==='Archived'?'':'Archived');}}>
        {activeKind==='Archived'?'Show current projects':'Show archived projects'}
      </button>
      <Link to="/activity">View receipts and recovery</Link>
    </div>}
    {rows.length>1 && <div className="library-tools">
      <label><Search size={17} aria-hidden/><input type="search" value={term} onChange={e=>{search(e.target.value);go(0);}} aria-label="Find a workspace" placeholder="Search projects"/></label>
      {kinds.length>1 && <select value={activeKind} aria-label="Project status" onChange={e=>{filter(e.target.value);go(0);}}>
        <option value="">All statuses</option>{kinds.map(k=><option key={k}>{k}</option>)}</select>}
      <select aria-label="Sort projects" value={sort} onChange={e=>{order(e.target.value);go(0);}}>
        <option value="at">Recent activity</option><option value="created">Newest first</option><option value="name">Name A to Z</option></select>
      <button type="button" className="ide-btn" onClick={clearOldDrafts}>Clear old local drafts</button>
    </div>}
    <div role="status">
      {notice && <p>{notice}</p>}
      {status==='checking' && !rows.length && <p>Checking your projects</p>}
      {status==='error' && <p>Some projects could not be refreshed. <button onClick={retry}>Retry</button></p>}
      {hasArchive && !matches.length && !term && !activeKind
        ? <p>Your projects are in the archive.</p>
        : !!rows.length && !matches.length && <p>No matching projects. <button onClick={()=>{search('');filter('');}}>Clear filters</button></p>}
    </div>
    <LocalGallery empty={!rows.length && status!=='checking'}><WorkspacePreview /></LocalGallery>
    {!!matches.length && <ul aria-label="Your projects" className={rows.length===1?'project-list single':'project-list'}>
      {matches.slice(index*size,index*size+size).map(r=><Covenant owner={owner} single={rows.length===1} row={r} key={r.id} archived={archived.has(r.id)} archive={archive}/>)}
    </ul>}
    {last>0 && <nav aria-label="Project pages"><button disabled={index===0} onClick={()=>turn(index-1)}>Previous</button>
      <span>{index+1} of {last+1}</span><button disabled={index===last} onClick={()=>turn(index+1)}>Next</button></nav>}
  </section>;
}

export default function IdePicker(){
  const {address,appNetwork,networkMismatch}=useWallet();
  const projects=useStudioProjects();
  return <Collection key={[address,appNetwork,networkMismatch].join('/')} owner={address} network={appNetwork} {...projects}/>;
}
