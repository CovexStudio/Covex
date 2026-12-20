import { useLayoutEffect, useRef, useState } from 'react';
import { exampleCases, sourceExamples } from '../lib/sourceExamples.js';
import { runCases } from '../lib/scenarioLab.js';

function Exercise({item,network,open,download,blocked}) {
  const [results,setResults] = useState([]);
  const [busy,wait] = useState(false);
  const [note,report] = useState('');
  const current = useRef(null);
  const [sample] = useState(()=>{
    try { return exampleCases(item,network); }
    catch (error) { return {error:error.message}; }
  });
  useLayoutEffect(()=>()=>{current.current?.abort();current.current=null;},[]);
  if (sample.error) return <p role="alert">{sample.error}</p>;
  const {context,rows,costs} = sample;
  async function simulate() {
    if (current.current) return;
    const job = new AbortController();
    current.current=job;
    wait(true); report(''); setResults([]);
    try {
      const receipts = await runCases(context,rows,{signal:job.signal});
      if (current.current===job) setResults(receipts);
    } catch (error) {
      if (current.current===job) report(error.message);
    } finally {
      if (current.current===job) {current.current=null; wait(false);}
    }
  }
  return <>
    <p>{item.description}</p>
    <p>{item.requirement}</p>
    <details>
      <summary>View source</summary>
      <pre>{item.source}</pre>
      <div>
        <button type="button" onClick={async()=>{
          try {await navigator.clipboard.writeText(item.source);report('Source copied.');}
          catch {report('Clipboard unavailable. Select the source and copy it manually.');}
        }}>Copy source</button>
        <button type="button" onClick={()=>download(item.name+'.asm',item.source)}>Download</button>
      </div>
    </details>
    <p>{item.recovery}</p>
    <ul>{rows.map((row,i)=><li key={row.name}>
      <strong>{row.name}</strong> · Expect {row.expected==='accepted'?'acceptance':'rejection'}
      <small>Sample fee {(100000000n-BigInt(row.value)).toLocaleString('en-US')} sompi · Storage mass {String(costs[i].storage)}</small>
      {results[i] && <strong data-match={results[i].match}>Engine {results[i].verdict}{results[i].match?'':' · unexpected'}</strong>}
    </li>)}</ul>
    <p>Simulate sends only these public samples to the Covex reference engine. Each case uses a synthetic 1 KAS input and a temporary recipient. Fees and storage mass describe the sample transaction. No wallet or oracle is needed.</p>
    <div>
      <button type="button" disabled={busy} onClick={simulate}>{busy?'Simulating…':'Simulate'}</button>
      <button type="button" disabled={blocked||busy} onClick={()=>open(item)}>Open in editor</button>
    </div>
    <small>Opens a separate project. Your current draft stays in this tab.</small>
    <span role="status">{note || (results.length ? results.filter(r=>r.match).length+' of '+rows.length+' matched expectations.' : '')}</span>
  </>;
}

export default function SourceExamples({network,close,...props}) {
  const dialog=useRef(null);
  const [item,select] = useState(sourceExamples[0]);
  useLayoutEffect(()=>{
    const node=dialog.current;
    node.showModal();
    return ()=>node.close();
  },[]);
  return <dialog ref={dialog} className="source-examples" aria-label="Raw script examples" onCancel={close}>
    <div><h2>Raw script examples</h2><button type="button" onClick={close}>Close</button></div>
    <strong>For simulation only. Never fund these public scripts.</strong>
    <div>{sourceExamples.map(entry=><button type="button" key={entry.name} aria-pressed={entry===item}
      onClick={()=>select(entry)}>{entry.name}</button>)}</div>
    <Exercise key={item.name+network} item={item} network={network} {...props}/>
  </dialog>;
}
