import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { eventFilterLink } from '../lib/eventDiscovery.js';
import { eventPath } from '../lib/platform/creatorEvents.js';
import { searchCatalog, visibleCatalogItems } from '../lib/publicCatalog.js';
import { Stamp } from './PersonalDisplay.jsx';
import { timestamp } from '../lib/personalDisplay.js';
import './publicCatalog.css';

const short = value=>value.slice(0,12)+'…'+value.slice(-7);
const messages = {
  legacy:'This server only supports the card list, which covers up to 200 projects.',
  changed:'Listings changed. Search again to start with a fresh first page.',
  timeout:'The catalog took too long to answer. Try again.',
  incompatible:'This page could not be verified. Search again from the beginning.',
};

export default function PublicCatalog({initial,removed,back,ShareFilters,display,mutes,management,MuteButton}) {
  const [query,setQuery]=useState(initial.query);
  const [creator,setCreator]=useState(initial.creator);
  const [state,setState]=useState({status:'idle'});
  const request=useRef(null);
  const heading=useRef(null);
  const input=useRef(null);
  const filters={query,creator,catalog:true};
  const busy=state.status==='loading';
  const page=state.status==='ready'?state:null;
  const eligible=page?visibleCatalogItems(page,removed):[];
  const rows=eligible.filter(row=>!mutes.ids?.has(row.id));

  useEffect(()=>{
    input.current?.focus();
    return ()=>request.current?.abort();
  },[]);
  useEffect(()=>{
    if (state.status==='ready' || state.status==='failed') heading.current?.focus();
  },[state.status]);

  function reset() {
    request.current?.abort();
    request.current=null;
    setState({status:'idle'});
  }
  async function load(cursor=null,previous=[]) {
    if(request.current) return;
    const job=new AbortController();
    request.current=job;
    setState({status:'loading'});
    try {
      const result=await searchCatalog({...filters,cursor},{signal:job.signal});
      if(!job.signal.aborted) setState({status:'ready',...result,cursor,previous,received:Date.now()});
    } catch (error) {
      if(!job.signal.aborted) setState({status:'failed',error:messages[error.message]||'The public catalog is unavailable. Try again or return to cards.'});
    } finally { if(request.current===job) request.current=null; }
  }
  return <section className="ev-directory ev-catalog" aria-label="Public catalog">
    <div className="ev-dir-head">
      <h1 data-title-plain>Event catalog</h1>
      <button type="button" onClick={back}>Back to cards</button>
    </div>
    <p>Search public Studio events, newest first. Submitting sends your text and chosen creator to Covex. Saved events stay in this browser.</p>
    <form onSubmit={e=>{e.preventDefault();load();}}>
      <input ref={input} type="search" autoComplete="off" maxLength={96} aria-label="Search catalog listings"
        value={query} onChange={e=>{reset();setQuery(e.target.value);}} placeholder="Title, words or event ID"/>
      <button type="submit" disabled={busy}>Search catalog</button>
      {busy&&<button type="button" onClick={reset}>Cancel</button>}
    </form>
    <div className="ev-dir-info">
      {creator?<button type="button" onClick={()=>{reset();setCreator('');}}>Clear creator · {short(creator)}</button>:
        <span>Leave blank to browse all listings.</span>}
      <ShareFilters key={eventFilterLink(filters)} filters={filters}/>
    </div>
    {management}
    <div tabIndex={-1} ref={heading} className="ev-catalog-result">
      {busy&&<p role="status">Checking published listings…</p>}
      {state.status==='failed'&&<p role="alert">{state.error}</p>}
      {page&&<>
        <p role="status">Page {display.count(page.previous.length+1)} · {display.count(rows.length)} {rows.length===1?'listing':'listings'} shown
          <span> · Retrieved <Stamp display={display} at={page.received}/></span>
        </p>
        {rows.length!==eligible.length&&<p>Muted on this page · {display.count(eligible.length-rows.length)}</p>}
        {eligible.length!==page.items.length&&<p>Listings previously marked as retired are hidden on this device.</p>}
        {!page.items.length&&<p>No published events match. Try fewer words or another creator.</p>}
        <ol>
          {rows.map(row=><li key={row.id}>
            <div>
              <h2><Link to={eventPath(row.id)}>{row.name||'Event '+short(row.id)}</Link></h2>
              {row.summary&&<p>{row.summary}</p>}
              <div className="ev-dir-info"><button type="button" onClick={()=>{reset();setCreator(row.creator);input.current?.focus();}}>
                Filter by creator · {short(row.creator)}
              </button>
              <MuteButton mutes={mutes} id={row.id} name={row.name||short(row.id)}/></div>
            </div>
            <Stamp at={timestamp(row.created_at)} display={display}/>
          </li>)}
        </ol>
        <nav className="ev-dir-info" aria-label="Catalog pages">
          <button type="button" disabled={!page.previous.length}
            onClick={()=>load(page.previous.at(-1),page.previous.slice(0,-1))}>Previous</button>
          <button type="button" disabled={!page.next}
            onClick={()=>load(page.next,[...page.previous,page.cursor])}>Next</button>
        </nav>
      </>}
    </div>
  </section>;
}
