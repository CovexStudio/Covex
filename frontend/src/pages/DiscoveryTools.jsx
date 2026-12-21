import { addressHint } from '../lib/addressHint.js';
import { Link } from 'react-router-dom';
import { listingCount } from '../lib/eventDiscovery.js';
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

export function DiscoveryTools({directory,ready,failed,children,lookup,home}) {
  const {edit,filters,saved,savedHere,rows,total,matches=rows.length,message,mutes,hiddenHere,display}=directory;
  const {creator,query,ended=false}=filters;
  const filtered=!!(query.trim()||creator||filters.saved||hiddenHere);
  const Heading=home?'h2':'h1';
  return <section className="ev-directory ev-discovery" aria-label="Public listings">
    <Heading className="sr-only" data-title-plain>Explore listings</Heading>
    <div className="ev-dir-controls">
      {children}
      {!lookup&&<div className="ev-listing-view">
        <div role="group" aria-label="Event status" className="ev-state-options">
          <button type="button" aria-pressed={!ended} onClick={()=>edit({ended:false})}>Active</button>
          <button type="button" aria-pressed={ended} onClick={()=>edit({ended:true})}>Ended</button>
        </div>
        <p className="ev-count" role="status" aria-atomic="true" data-listed-count={ready&&!failed?total:undefined}>
          {ready&&!failed?listingCount(total,matches,filtered,display.count):failed?'Count unavailable':'Loading listings'}
        </p>
      </div>}
    </div>
    {!lookup&&<>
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
      {ready&&!failed&&!rows.length&&<div className="ev-dir-empty">
        <h2>{hiddenHere?'All matches are muted':filters.saved?'No saved listings match':query||creator?'No matching listings':ended?'No confirmed ended events':directory.otherMatches?'No active events':'No listings yet'}</h2>
        {ended&&directory.uncertain&&!filtered&&<p>Some events still need a fresh status check.</p>}
        {query&&!filters.saved&&!directory.otherMatches&&<p>Press Enter to look up an address, name or ID.</p>}
      </div>}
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
  return <div className="ev-dir-card">
    {phase?.label&&<p className="ev-event-phase" data-ended={phase.ended}>{phase.label}</p>}
    {children(saved&&<button type="button" className="ev-bookmark" aria-pressed={active} aria-label={'Save '+name}
      title={active?'Remove from saved listings':'Save listing'} onClick={()=>toggle(id)}><Bookmark active={active}/></button>)}
  </div>;
}
