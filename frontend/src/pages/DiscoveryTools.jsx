import { lazy, Suspense, useState } from 'react';
import { Link } from 'react-router-dom';
import { Link2 } from '../lib/routeIcons.js';
import { eventFilterLink } from '../lib/eventDiscovery.js';
import PersonalDisplay from './PersonalDisplay.jsx';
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
        (document.querySelector('.ev-options-toggle')||document.querySelector('.ev-muted summary'))?.focus();
      });
    }}>Mute</button>;
}

function Bookmark({active}) {
  return <svg width="17" height="19" viewBox="0 0 18 20" fill={active?'currentColor':'none'} stroke="currentColor"
    strokeWidth="1.6" strokeLinejoin="round" aria-hidden="true"><path d="M3 3a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v15l-6-4-6 4Z"/></svg>;
}

export function DiscoveryTools({directory,ready,failed,removed,children,lookup,home,cardLimit}) {
  const {edit,filters,saved,savedHere,rows,total,message,mutes,hiddenHere,display}=directory;
  const {creator,order,query}=filters;
  const management=<><MutedList mutes={mutes} display={display}/><PersonalDisplay display={display} section="explore"/></>;
  if (filters.catalog) return <Suspense fallback={<p role="status">Opening the catalog…</p>}>
    <PublicCatalog key={eventFilterLink(filters)} initial={filters} removed={removed}
      back={()=>edit({catalog:false})} ShareFilters={ShareFilters}
      display={display} mutes={mutes} management={management} MuteButton={MuteButton}/>
  </Suspense>;
  const Heading=home?'h2':'h1';
  return <section className="ev-directory ev-discovery" aria-label="Explore events">
    <Heading data-title-plain>Explore events</Heading>
    <div className="ev-dir-controls">
      {children}
      {!lookup&&<>
        <select aria-label="Sort events" value={order} onChange={e=>edit({order:e.target.value})}>
          <option value="listed">Sort</option>
          <option value="recent">Newest first</option>
          <option value="name">Name, A to Z</option>
        </select>
        {(saved?.size>0||filters.saved)&&<button type="button" className="ev-saved" aria-pressed={filters.saved}
          aria-label="Saved events" title="Saved events" onClick={()=>edit({saved:!filters.saved})}><Bookmark active={filters.saved}/></button>}
      </>}
    </div>
    {!lookup&&<>
      <p className="sr-only" role="status" data-listed-count={ready&&!failed?total:undefined}>
        {ready&&!failed?display.count(rows.length)+' listed events':failed?'Listings unavailable':'Reading listings…'}
      </p>
      {creator&&<div className="ev-dir-info">
        <Link to={'/address/'+encodeURIComponent(creator)}>Creator portfolio · {short(creator)}</Link>
        <button type="button" onClick={()=>edit({creator:''})}>All creators</button>
      </div>}
      {!!mutes.ids?.size&&<MutedList mutes={mutes} display={display}/>}
      {failed&&!!rows.length&&<p role="alert">Listings could not refresh. Check current amounts before participating.</p>}
      {filters.saved&&saved?.size>savedHere&&<p>Some saved events are outside the current list.</p>}
      <span className="sr-only" role="status">{message}</span>
      {message && !/^(Saved|Removed)/.test(message)&&<p role="alert">{message}</p>}
      {ready&&!failed&&!rows.length&&<div className="ev-dir-empty">
        <h2>{hiddenHere?'All matches are muted':filters.saved?'No saved events match':query||creator?'No matching events':'No events listed yet'}</h2>
        {query&&!filters.saved&&<p>Press Enter to look up an address, name or ID.</p>}
      </div>}
      {cardLimit&&!filters.saved&&<button type="button" className="ev-open-catalog" onClick={()=>edit({catalog:true})}>Search beyond the first 200 projects</button>}
    </>}
  </section>;
}

export function DiscoveryCard({directory,item,children}) {
  const {toggle,saved}=directory;
  const id=item.project.id;
  const name=String(item.project.record?.name||id).slice(0,80);
  const active=!!saved?.has(id);
  return <div className="ev-dir-card">
    {children(saved&&<button type="button" className="ev-bookmark" aria-pressed={active} aria-label={'Save '+name}
      title={active?'Remove from saved events':'Save event'} onClick={()=>toggle(id)}><Bookmark active={active}/></button>)}
  </div>;
}
