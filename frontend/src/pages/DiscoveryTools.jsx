import { lazy, Suspense, useState } from 'react';
import { Link } from 'react-router-dom';
import { Link2, Search } from '../lib/routeIcons.js';
import { eventFilterLink, eventFilters } from '../lib/eventDiscovery.js';
import PersonalDisplay, { ExactKas, Stamp } from './PersonalDisplay.jsx';
import { sampleOutputs } from '../lib/discoveryObservation.js';
import './discoveryTools.css';

const PublicCatalog = lazy(()=>import('./PublicCatalog.jsx'));
const short = address => address.slice(0,12)+'…'+address.slice(-7);

function ShareFilters({filters}) {
  const [status,setStatus] = useState('');
  const path = eventFilterLink(filters);
  if (!path) return <span>Private to this browser</span>;
  async function copy() {
    try {
      await navigator.clipboard.writeText(window.location.origin+path);
      setStatus('copied');
    } catch { setStatus('manual'); }
  }
  return <>
    <button type="button" onClick={copy} title={filters.catalog?"Include the search text and creator in a public link":"Include the search text, creator and sort order in a public link"}>
      <Link2 size={16} aria-hidden="true"/>{status==='copied'?'Link copied':'Copy filter link'}
    </button>
    {status==='manual' && <input readOnly aria-label="Filter link" onFocus={e=>e.target.select()} value={window.location.origin+path}/>}
  </>;
}

function MutedList({mutes,display}) {
  const {ids,message,setMute}=mutes;
  return <>
    <span role="status" className={message?'':'sr-only'}>{message}</span>
    {!!ids?.size&&<details className="ev-dir-order ev-muted">
      <summary>Muted in this browser · {display.count(ids.size)}</summary>
      <p>These event IDs are hidden from Explore cards and catalog results only. Direct links and saved IDs are unchanged. Filter links never include your mute list.</p>
      {[...ids].map(id=><div key={id} className="ev-dir-info">
        <code dir="ltr">{id}</code>
        <button type="button" aria-label={'Unmute '+id} onClick={e=>{
          const keyboard=e.detail===0;
          if(setMute(id,false)&&keyboard)requestAnimationFrame(()=>{
            (document.querySelector('.ev-muted summary')||document.querySelector('.ev-directory input'))?.focus();
          });
        }}>Unmute</button>
      </div>)}
    </details>}
  </>;
}

function MuteButton({mutes,id,name}) {
  return <button type="button" aria-label={'Mute '+name+' in Explore on this browser'}
    title="Hide in Explore on this browser" onClick={e=>{
      const keyboard=e.detail===0;
      if(mutes.setMute(id,true)&&keyboard)requestAnimationFrame(()=>{
        document.querySelector('.ev-muted summary')?.focus();
      });
    }}>Mute</button>;
}

export function DiscoveryTools({directory,enforcementLabels,ready,failed,alternative,onIndex,cardLimit,truncated,removed}) {
  const {edit,filters,saved,savedHere,rows,total,message}=directory;
  const {creator,order,query}=filters;
  const {mutes,hiddenHere,display}=directory;
  const filtered=Boolean(creator||query||filters.saved);
  const management=<><MutedList mutes={mutes} display={display}/><PersonalDisplay display={display} section="explore"/></>;
  if (filters.catalog) return <Suspense fallback={<p role="status">Opening the catalog…</p>}>
    <PublicCatalog key={eventFilterLink(filters)} initial={filters} removed={removed}
      back={()=>edit({catalog:false})} ShareFilters={ShareFilters}
      display={display} mutes={mutes} management={management} MuteButton={MuteButton}/>
  </Suspense>;
  return <section className="ev-directory" aria-label="Explore events">
    <div className="ev-dir-head">
      <h1 data-title-plain>Explore events</h1>
      <button type="button" onClick={onIndex}>Search by address or ID</button>
    </div>
    <div className="ev-dir-controls">
      <label>
        <Search size={17} aria-hidden="true"/>
        <input type="search" autoComplete="off" maxLength={96} aria-label="Filter listed events"
          placeholder="Title, text, creator or ID" value={query} onChange={e=>edit({query:e.target.value})}/>
      </label>
      <select aria-label="Sort events" value={order} onChange={e=>edit({order:e.target.value})}>
        <option value="listed">Listing order</option>
        <option value="recent">Newest first</option>
        <option value="name">Name, A to Z</option>
      </select>
      <button type="button" disabled={!saved} aria-pressed={filters.saved}
        onClick={()=>edit({saved:!filters.saved})}>{saved?'Saved · '+display.count(savedHere):'Save unavailable'}</button>
    </div>
    {creator && <div className="ev-dir-info">
      <Link to={'/address/'+encodeURIComponent(creator)}>Creator portfolio · {short(creator)}</Link>
      <button type="button" onClick={()=>edit({creator:''})}>All creators</button>
    </div>}
    <div className="ev-dir-info">
      <p role="status" data-listed-count={ready&&!failed?total:undefined}>{failed?'List update failed. Results may be stale.':!ready?'Reading listings…':
        (filtered||hiddenHere?display.count(rows.length)+' of ':'')+display.count(total)+' listed '+(total===1?'event':'events')}</p>
      {(filtered||order!=='listed')&&<button type="button" onClick={()=>edit(eventFilters())}>Reset</button>}
      <ShareFilters key={eventFilterLink(filters)} filters={filters}/>
    </div>
    <div className="ev-dir-info">
      {cardLimit&&<p>{truncated?'Card filters cover the first 200 projects loaded.':'Card filters cover up to 200 projects. Other listings may exist.'}</p>}
      {!filters.saved&&<button type="button" className="ev-open-catalog" onClick={()=>edit({catalog:true})}>Search all listings</button>}
    </div>
    {management}
    {order==='listed'&&total>1&&<details className="ev-dir-order">
      <summary>How are listings ordered?</summary>
      <p>Paid placement comes first, then reported KAS and creation time. Amounts may reflect an earlier reading.</p>
      <p>Enforcement labels ({enforcementLabels.join(', ')}) describe how rules work. Paid placement has no effect on them.</p>
    </details>}
    {filters.saved&&saved?.size>savedHere&&<p>Some saved events are outside the current list.</p>}
    <span className="sr-only" role="status">{message}</span>
    {message && !/^(Saved|Removed)/.test(message)&&<p role="alert">{message}</p>}
    {(ready||failed)&&!rows.length&&<div className="ev-dir-empty">
      <h2>{failed?'Listings unavailable':hiddenHere?'All matches are muted':filters.saved && !savedHere?'No saved events in this list':
        filtered?'No matching events':'No events listed yet'}</h2>
      <p>{failed?'Refresh this page to try again.':hiddenHere?'Open the muted list above to show an event again.':filters.saved&&!savedHere?'Save an event from the full list to find it here.':
        filtered?'Try fewer words or check the full index by address or ID.':alternative}</p>
    </div>}
  </section>;
}

function ObservedOutputs({item,display}) {
  const [open,setOpen]=useState(false);
  if(!item.snapshot)return null;
  if(item.snapshot.problem)return <p className="ev-snapshot">{item.snapshot.problem}</p>;
  const outputs=open?sampleOutputs(item):null;
  return <details className="ev-snapshot" onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary>Card estimate · output values</summary>
    {open&&<>
      <p>Listing received <Stamp display={display} at={item.snapshot.received}/></p>
      {outputs?<>
        <p>Up to {display.count(3)} individual outputs reported unspent by the node. Excludes child coins. This snapshot does not establish a current balance or a right to spend.</p>
        {outputs.map(({ref,amount})=><div key={ref}>
          <strong><ExactKas amount={amount} display={display}/></strong>
          <code dir="ltr">{ref}</code>
        </div>)}
      </>:<p>Exact output values unavailable. The card may show a rounded estimate.</p>}
    </>}
  </details>;
}

export function DiscoveryCard({directory,item,children}) {
  const {edit,filters,metadata,toggle,saved}=directory;
  const id=item.project.id;
  const {creator}=metadata.get(id);
  const name=String(item.project.record?.name||id).slice(0,80);
  const active=!!saved?.has(id);
  return <div className="ev-dir-card">
    {children}
    <div className="ev-dir-actions">
      <button type="button" aria-pressed={active} disabled={!saved} aria-label={'Save '+name}
        onClick={()=>toggle(id)}>{active?'Saved':'Save'}</button>
      <MuteButton mutes={directory.mutes} id={id} name={name}/>
      {creator&&<button type="button" onClick={()=>{
        edit({...eventFilters(),creator:filters.creator?'':creator});
        document.querySelector('.ev-directory input')?.focus();
      }}>{filters.creator?'All creators':'By this creator'}</button>}
    </div>
    <ObservedOutputs item={item} display={directory.display}/>
  </div>;
}
