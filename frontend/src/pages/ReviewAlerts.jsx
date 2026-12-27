import { useEffect, useRef, useState } from 'react';
import { alertsDue, reminderLog, requestAlerts } from '../lib/activityReminders.js';

export default function ReviewAlerts({rows,cutoff,lead,display,onDismiss}) {
  const [log] = useState(()=>reminderLog());
  const [permission,setPermission] = useState('off');
  const asking = useRef(false);
  const [,refresh] = useState(0);
  const active = log.active(alertsDue(rows,cutoff,lead),cutoff);
  useEffect(()=>{
    const sync=()=>refresh(n=>n+1);
    window.addEventListener('storage',sync);
    return ()=>window.removeEventListener('storage',sync);
  },[]);
  useEffect(()=>{
    if (permission !== 'granted') return;
    let cancelled=false;
    queueMicrotask(()=>{
      if (cancelled) return;
      for (const row of active) {
        if (log.notify(row,Date.now()) === false) { setPermission('unavailable'); break; }
      }
    });
    return ()=>{cancelled=true;};
  },[active,log,permission]);
  async function toggle() {
    if (permission==='granted') return setPermission('off');
    if (asking.current) return;
    asking.current = true;
    setPermission('asking');
    try {
      setPermission(await requestAlerts());
    } finally {
      asking.current = false;
    }
  }
  if (!lead) return null;
  return <>
    <div role="status" aria-atomic="true">
      {active.length>0&&<p className="ac-soon">{display.count(active.length)} {active.length===1?'request expires':'requests expire'} within {display.count(lead)} minutes.</p>}
    </div>
    {active.map(row=><div className="ac-line" key={row.reminderKey}>
      <span>Request ending in <code dir="ltr">{row.id.slice(-10)}</code></span>
      <button type="button" aria-label={'Dismiss reminder for request ending in '+row.id.slice(-10)} onClick={()=>{
        log.dismiss(row,Date.now());
        refresh(n=>n+1);
        // The dismissed button disappears. Keep focus on the matching
        // review link so Enter opens only the request the user chose.
        onDismiss(row.id);
      }}>Dismiss reminder</button>
    </div>)}
    <button type="button" aria-busy={permission==='asking'} aria-disabled={permission==='asking'} onClick={toggle}>
      {permission==='granted'?'Turn off browser alerts':'Enable browser alerts for this view'}
    </button>
    <p role="status">{permission==='denied'?'Permission denied. Reminders stay on this page. ':
      permission==='unavailable'?'Browser alerts unavailable. Reminders stay on this page. ':
      permission==='granted'?'Browser alerts show a generic request to open My activity. ':''}
      Keep this view visible and refresh to check for changes. Background delivery and exact timing aren’t guaranteed.</p>
  </>;
}
