import { useEffect, useRef, useState } from 'react';
import { ChainId } from '../components/ChainId.jsx';
import { checkSavedScripts, MAX_AGE_MS, MAX_BALANCES } from '../lib/savedCovenants.js';
import { ExactKas, Stamp } from './PersonalDisplay.jsx';

function Snapshot({result,display}) {
  const [expired,setExpired] = useState(false);
  useEffect(()=>{
    const refresh=()=>{
      const age=Date.now()-result.at;
      if(age>=MAX_AGE_MS||age<0) setExpired(true);
    };
    const timer=setTimeout(refresh,Math.max(1,result.at+MAX_AGE_MS-Date.now()+1));
    document.addEventListener('visibilitychange',refresh);
    window.addEventListener('pageshow',refresh);
    window.addEventListener('focus',refresh);
    return ()=>{
      clearTimeout(timer);
      document.removeEventListener('visibilitychange',refresh);
      window.removeEventListener('pageshow',refresh);
      window.removeEventListener('focus',refresh);
    };
  },[result]);
  if(expired) return <p role="status">Reading expired. Check again for current balances.</p>;
  return <div className="cv-script-reading">
    <p role="status">{result.total===null?'Some balances could not be verified. No total available.':
      <><strong><ExactKas display={display} amount={result.total}/></strong> across checked addresses</>} · Checked <Stamp display={display} at={result.at}/></p>
    <ul>{result.rows.map(row=><li key={row.address}>
      <ChainId kind="address" value={row.address}/><span>{row.amount===null?'Unavailable':<ExactKas display={display} amount={row.amount}/>}</span>
    </li>)}</ul>
  </div>;
}

export default function SavedScriptBalances({addresses,network,display}) {
  const current = useRef(null);
  const [state,setState] = useState({status:'idle'});
  useEffect(()=>()=>{current.current?.abort();},[]);
  const batch = addresses.slice(0,MAX_BALANCES);
  const loading = state.status==='loading';
  async function check() {
    if(current.current) return;
    const job = new AbortController();
    current.current=job;
    setState({status:'loading'});
    try {
      const result = await checkSavedScripts(batch,network,{signal:job.signal});
      if (!job.signal.aborted) setState({status:'ready',result});
    } catch {
      if (!job.signal.aborted) setState({status:'failed'});
    } finally { if(current.current===job) current.current=null; }
  }
  function cancel() {
    current.current?.abort();
    current.current=null;
    setState({status:'idle'});
  }
  return <details className="cv-script-check" onToggle={e=>{if(!e.currentTarget.open) cancel();}}>
    <summary>Script balances · {batch.length} {batch.length===1?'address':'addresses'}</summary>
    <p>Each mainnet script address is counted once, including all its outputs. These balances don’t establish ownership or claimable amounts.</p>
    {addresses.length>batch.length&&<p>Only the first {MAX_BALANCES} distinct addresses are included. Narrow your search to check others.</p>}
    <details>
      <summary>Review addresses</summary>
      {batch.map(address=><code key={address}>{address}</code>)}
    </details>
    <div className="cv-script-consent">
      <p>Checking sends these public addresses together in a Covex API request URL. Server logs may link them.</p>
      <button type="button" className="cv-text-action" onClick={loading?cancel:check}>{loading?'Cancel check':'Check balances'}</button>
    </div>
    {loading&&<p role="status">Checking script balances…</p>}
    {state.status==='failed'&&<p role="alert">Couldn’t verify script balances. Try again.</p>}
    {state.result&&<Snapshot display={display} result={state.result}/>}
  </details>;
}
