import { useEffect, useRef } from 'react';
import { addressHint } from '../lib/addressHint.js';
import { Link } from 'react-router-dom';
import { eventFilterLink, listingCount } from '../lib/eventDiscovery.js';
import { activePlacementRank } from '../lib/explorerSort.js';
import { uint64 } from '../lib/exactUint.js';
import './discoveryTools.css';

function MutedList({mutes,display}) {
  const {ids,message,setMute}=mutes;
  return <>
    <span role="status" className={message?'':'sr-only'}>{message}</span>
    {!!ids?.size&&<details className="ev-dir-order ev-muted">
      <summary>Muted in this browser ({display.count(ids.size)})</summary>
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

function Bookmark({active}) {
  return <svg width="17" height="19" viewBox="0 0 18 20" fill={active?'currentColor':'none'} stroke="currentColor"
    strokeWidth="1.6" strokeLinejoin="round" aria-hidden="true"><path d="M3 3a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v15l-6-4-6 4Z"/></svg>;
}

function EndedEmpty({uncertain,hasActive,onActive}) {
  return <div className="ev-dir-empty ev-ended-empty">
    <svg aria-hidden="true" width="56" height="56" viewBox="0 0 56 56" fill="currentColor">
      <path opacity=".15" d="M12 7h32v9L30 28l14 12v9H12v-9l14-12-14-12Z"/>
      <path opacity=".55" d="M11 8h4v7l14 13-14 13v7h-4v-9l12-11-12-11Zm34 0h-4v7L27 28l14 13v7h4v-9L33 28l12-11Z"/>
      <path d="M7 4h42l-4 5H11Zm4 43h34l4 5H7Z"/>
      <path d="M19 15h18l-9 9Zm-2 32 11-11 11 11Z"/>
      <path opacity=".45" d="M28 15h9l-9 9Zm0 21 11 11H28Z" fill="var(--ed-panel)"/>
    </svg>
    <h2>{uncertain?'No events marked as ended':'No ended events yet'}</h2>
    <p>{uncertain?'Some event statuses are unavailable.':'After an event ends, check here for claim or refund options.'}</p>
    {hasActive&&<button type="button" className="ev-view-active" onClick={onActive}>
      View active events
      <svg aria-hidden="true" width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
        <path d="M3 10h14m-6-6 6 6-6 6"/>
      </svg>
    </button>}
  </div>;
}

export function DiscoveryTools({directory,ready,failed,children,lookup,home}) {
  const {edit,filters,saved,savedHere,rows,total,matches=rows.length,message,mutes,hiddenHere,display}=directory;
  const {creator,query,ended=false}=filters;
  const filtered=!!(query.trim()||creator||filters.saved||hiddenHere);
  const activeButton=useRef(null);
  const restored=useRef(null);
  const position=directory.position;
  useEffect(()=>{
    if (!ready || failed || lookup || !position || restored.current===position) return;
    const frame=requestAnimationFrame(()=>{
      restored.current=position;
      const card=document.querySelector('[data-event-id="'+position.id+'"]');
      const link=card?.querySelectorAll('a[href]')[position.link];
      if (!link) return;
      link.focus({preventScroll:true});
      window.scrollBy({top:link.getBoundingClientRect().top-position.top,behavior:'instant'});
    });
    return ()=>cancelAnimationFrame(frame);
  },[position,ready,failed,lookup]);
  function showActive() {
    edit({ended:false});
    activeButton.current?.focus();
  }
  const Heading=home?'h2':'h1';
  // Incomplete timing data can confirm a listing, but cannot establish it is live.
  const count=failed?'Count unavailable':!ready?'Loading listings'
    : !ended && directory.uncertain
      ? (filtered ? display.count(matches)+' of ' : '') + display.count(total)+(total===1?' listing':' listings')
      : listingCount(total,matches,filtered,display.count,ended);
  return <section className="ev-directory ev-discovery" aria-label="Public listings">
    <Heading className="sr-only" data-title-plain>Explore listings</Heading>
    <div className="ev-dir-controls">
      {children}
      {!lookup&&<div className="ev-listing-view">
        <div role="group" aria-label="Event status" className="ev-state-options">
          <button ref={activeButton} type="button" aria-pressed={!ended} onClick={()=>edit({ended:false})}>Active</button>
          <button type="button" aria-pressed={ended} onClick={()=>edit({ended:true})}>Ended</button>
        </div>
        <p className="ev-count" role="status" aria-atomic="true" data-listed-count={ready&&!failed?total:undefined}>
          {home && !filtered ? <Link className="community-directory" to={eventFilterLink({ended})}>
            {ready || failed ? <><span className="sr-only">Explore events </span>{count}</> :
              <>Explore events<span className="sr-only"> {count}</span></>}
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
              <path d="M3 12h17m-7-7 7 7-7 7"/>
            </svg>
          </Link> : count}
        </p>
      </div>}
    </div>
    {!lookup&&<>
      <details className="ev-dir-order">
        <summary>Listing status and ranking</summary>
        <p>Active includes listings with unknown schedules. Ended includes events waiting for a close transaction or a result. Open an event to check its rules.</p>
        <p>Sponsored listings come first in Max, Pro and Builder order. Within each tier and the free listings, higher estimated balances come first, then newer listings. A paid position does not verify an event.</p>
      </details>
      {creator&&<div className="ev-dir-info">
        <Link to={'/address/'+encodeURIComponent(creator)}>Creator portfolio {addressHint(creator)}</Link>
        <button type="button" onClick={()=>edit({creator:''})}>All creators</button>
      </div>}
      {!!mutes.ids?.size&&<MutedList mutes={mutes} display={display}/>}
      {failed&&!!rows.length&&<p role="alert">Listings could not refresh. Check current amounts before participating.</p>}
      {filters.saved&&saved?.size>savedHere&&<p>Some saved listings are outside the current list.</p>}
      <span className="sr-only" role="status">{message}</span>
      {message && !/^(Saved|Removed)/.test(message)&&<p role="alert">{message}</p>}
      {ended&&ready&&!failed&&rows.length>0&&<p className="ev-ended-note">
        Open an event to check its claim or refund rules.
      </p>}
      {ready&&!failed&&directory.otherMatches>0&&(filters.saved||creator||query.trim())&&
        <button type="button" className="ev-other-matches" onClick={()=>edit({ended:!ended})}>
          {ended?'Show active matches':'Show ended matches'} ({display.count(directory.otherMatches)})
        </button>}
      {ready&&!failed&&!rows.length&&(ended&&!filtered
        ? <EndedEmpty uncertain={directory.uncertain} hasActive={directory.otherMatches>0} onActive={showActive}/>
        : <div className="ev-dir-empty">
          <h2>{hiddenHere?'All matches are muted':filters.saved?'No saved listings match':query.trim()||creator?'No matching listings':directory.otherMatches?'No active events':'No listings yet'}</h2>
          {query&&!filters.saved&&!directory.otherMatches&&<p>Press Enter to look up an address, name or ID.</p>}
        </div>)}
    </>}
  </section>;
}

// Only present in the search field for browsers with saved items.
export function SavedFilter({directory}) {
  const {saved,filters,edit}=directory;
  if (!saved?.size&&!filters.saved) return null;
  return <button type="button" className="ev-saved" aria-pressed={filters.saved}
    aria-label="Saved listings" title={filters.saved?'Show all listings':'Show saved listings'}
    onClick={()=>edit({saved:!filters.saved})}><Bookmark active={filters.saved}/></button>;
}

export function DiscoveryCard({directory,item,children}) {
  const {toggle,saved}=directory;
  const id=item.project.id;
  const name=String(item.project.record?.name||id).slice(0,80);
  const active=!!saved?.has(id);
  const phase=directory.phases?.get(id);
  const sponsored=!!activePlacementRank(item,directory.placementNow);
  const stale=item.coinsUnread || item.snapshot?.problem;
  const reading=stale ? item.prior : {sompi:item.sompi,received:item.snapshot?.received};
  const amount=uint64(reading?.sompi);
  const at=directory.display?.date(reading?.received);
  return <div className="ev-dir-card" onClickCapture={event=>directory.leaving?.(id,event)}>
    {(phase?.label || sponsored)&&<p className="ev-event-phase" data-ended={phase?.ended}>
      {sponsored && 'Sponsored'}{sponsored && phase?.label && ' · '}{phase?.label}
      {phase?.label==='Refund phase' && !stale && amount > 0n && '. Check your receipt for eligibility.'}
      {phase?.label==='Awaiting closure' && '. A close transaction is still required.'}
    </p>}
    {children(saved&&<button type="button" className="ev-bookmark" aria-pressed={active} aria-label={'Save '+name}
      title={active?'Remove from saved listings':'Save listing'} onClick={()=>toggle(id)}><Bookmark active={active}/></button>)}
    {amount!==null && at && <details className="ev-balance-detail">
      <summary>{stale ? 'Stale balance · Last estimate' : 'Balance details'}</summary>
      <p>Covex index estimate at {at}</p>
      <p dir="ltr"><bdi lang={directory.display.lang}>{directory.display.kas(amount)}</bdi> KAS · {String(amount)} sompi</p>
    </details>}
  </div>;
}
