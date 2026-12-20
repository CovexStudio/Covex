import { useState } from 'react';
import { Link } from 'react-router-dom';
import { leads, regions, zones } from '../lib/personalDisplay.js';
import './personalDisplay.css';

export function Stamp({at,display,deadline=false}){
  const text=display.date(at);
  if(!text)return null;
  const iso=new Date(at).toISOString();
  const utc=iso.slice(0,19).replace('T',' ')+' UTC';
  return <>
    <time dateTime={iso} title={utc} lang={display.lang} dir="auto">{text}</time>
    {deadline&&display.zone!=='UTC'&&<small className="pd-utc" dir="ltr">{utc}</small>}
  </>;
}

export function ExactKas({amount,display}){
  const number=display.kas(amount);
  if(!number)return <span>Amount unavailable</span>;
  return <bdi dir="ltr" className="pd-money"><bdi lang={display.lang}>{number}</bdi> <small>KAS</small></bdi>;
}

export default function PersonalDisplay({display,section}){
  const {options,change,temporary}=display;
  const [sample,preview]=useState(null);
  return <details className="pd-settings" onToggle={e=>preview(e.currentTarget.open?Date.now():null)}>
    <summary>{section==='explore'?'Regional display':'Display & reminders'}</summary>
    <div className="pd-controls">
      <label>Number and date format
        <select value={options.region} onChange={e=>change({region:e.target.value})}>
          {regions.map(([k,label])=><option key={k} value={k}>{label}</option>)}
        </select>
      </label>
      <label>Time zone
        <select value={options.zone} onChange={e=>change({zone:e.target.value})}>
          {zones.map(([k,label])=><option key={k} value={k}>{label}</option>)}
        </select>
      </label>
      <label>Signature expiry reminder
        <select value={options.lead} onChange={e=>change({lead:Number(e.target.value)})}>
          {leads.map(n=><option key={n} value={n}>{n?display.count(n)+' minutes before':'Off'}</option>)}
        </select>
      </label>
    </div>
    <div className="pd-sample" role="status" aria-atomic="true">
      {display.fallback&&<p>{display.fallback}</p>}
      <span>Format example</span> <bdi lang={display.lang}>{display.indexed('1234567.89000001')}</bdi>
      {sample&&<Stamp at={sample} display={display}/>}
      <bdi dir="ltr">{display.zone}</bdi>
    </div>
    <p>Changes the display only. Reminders appear while My activity is open. No push notifications.</p>
    <nav aria-label="Related views">
      {section!=='explore'&&<Link to="/explore">Explore</Link>}
      {section!=='activity'&&<Link to="/activity">My activity</Link>}
      {section!=='mine'&&<Link to="/studio/my-covenants">My covenants</Link>}
    </nav>
    <div>
      <span role="status">{temporary?'Storage unavailable. Changes last only in this view.':'Used by all wallets in this browser.'}</span>
      <button type="button" onClick={()=>change(null)}>Reset preferences</button>
    </div>
  </details>;
}
