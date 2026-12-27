import { useState } from 'react';
import { Link } from 'react-router-dom';
import { deviceEvents, participation } from '../lib/activityLibrary.js';

function SavedEvents() {
  const [items,setItems] = useState();
  const [count,more] = useState(8);
  const showing = items !== undefined;
  return <>
    <p>Saved Explore links are shared across wallets in this browser.</p>
    <button type="button" aria-controls="ac-saved-links" aria-expanded={showing}
      onClick={()=>{setItems(showing ? undefined : deviceEvents());more(8);}}>
      {showing?'Hide saved events':'Show saved events'}
    </button>
    <div id="ac-saved-links">
      {items === null && <p role="alert">Saved links are unavailable. Check this browser’s storage.</p>}
      {items?.length === 0 && <p role="status">No events saved here yet.</p>}
      {items?.slice(0,count).map(id => <div key={id} className="ac-line">
        <Link to={'/covenant/'+id}><code>{id}</code></Link>
      </div>)}
      {items?.length > count && <button type="button" onClick={()=>more(count+8)}>Show more saved events</button>}
    </div>
  </>;
}

export default function ActivityLibrary({account}) {
  const [records] = useState(()=>participation(account.signer));
  const [count,more] = useState(8);
  return <section className="ac-card">
    <h2>Events and recovery</h2>
    {account.signer && <>
      <p>Participation receipts saved for this account on this device. Check the original rules and current outputs before claiming.</p>
      {records === null && <p role="alert">Couldn’t read this account’s receipts.</p>}
      {records?.length === 0 && <p>No matching receipts here. Older files may have no account attached.</p>}
      {records?.slice(0,count).map(({contract,outpoint})=><div key={outpoint} className="ac-line">
        <div><h3>Event receipt</h3><code>{outpoint}</code></div>
        <Link to={'/covenant/'+contract}>Inspect event</Link>
      </div>)}
      {records?.length > count && <button type="button" onClick={()=>more(count+8)}>Show more receipts</button>}
    </>}
    <div className="ac-line">
      <Link to="/recover">Open a recovery file</Link>
      <Link to="/explore">Explore events</Link>
    </div>
    <SavedEvents />
  </section>;
}
