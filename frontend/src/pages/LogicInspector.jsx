import { useMemo, useState } from 'react';
import { Braces, ChevronRight, Play } from 'lucide-react';
import { scriptTrace } from '../lib/logicChecks.js';
import { middleTruncate } from '../lib/opcodeListing.js';
import { normalizeScriptHex } from '../lib/kaspaScript.js';

const pageSize = 24;
const groups = ['All','Checks','Branches','Data','Other'];

export default function LogicInspector({project,view,onCode,onTest}) {
  const {rows,error} = useMemo(()=>{
    try { return {rows:scriptTrace(view.redeem || normalizeScriptHex(project.raw))}; }
    catch (e) { return {rows:[],error:view.error || e.message}; }
  },[project.raw,view]);
  const [filter,choose] = useState('All');
  const [page,go] = useState(0);
  const filtered = filter==='All'?rows:rows.filter(r=>r.category===filter);
  const pages = Math.ceil(filtered.length/pageSize);
  const offset = Math.min(page,Math.max(pages-1,0))*pageSize;
  const checks=rows.filter(r=>r.category==='Checks');
  const names=[...new Set(checks.map(r=>r.label))];
  return <section className="ls-inspect" aria-label="Script logic">
    <div className="ls-path-row">
      <div><h2>Instruction flow</h2><p>Read-only · {rows.length} instructions{view.redeem?' · '+view.redeem.length/2+' bytes':''}</p></div>
      <div className="ls-tools">
        <button onClick={onCode}><Braces size={16}/>Edit code</button>
        {!view.error&&<button onClick={onTest}><Play size={15}/>Test script</button>}
      </div>
    </div>
    {view.error&&<p role="alert">{view.error}</p>}
    {!error&&<>
      <p>{checks.length ? 'Checks in the script include '+names.join(', ')+'.' : 'No recognized signature, time or verification checks.'} A branch may skip a check. A returned value may be discarded. Only execution can test the result for a specific input.</p>
      <div className="ls-tools ls-graph-filters" aria-label="Instruction filters">
        {groups.map(name=>{
          const count=name==='All'?rows.length:rows.filter(r=>r.category===name).length;
          return count>0&&<button key={name} aria-pressed={name===filter} onClick={()=>{choose(name);go(0);}}>{name} {count}</button>;
        })}
      </div>
      <small>Positions are byte offsets. Pushed data stays inside its instruction.</small>
      <ol className="ls-flow">
        {filtered.slice(offset,offset+pageSize).map(r=><li key={r.index} data-category={r.category} style={{'--level':Math.min(4,r.depth)}}>
          <details>
            <summary><span>+{r.offset}</span><b>{r.label}</b><samp>{r.ref.name===r.label?'0x'+r.ref.hex:r.ref.name}</samp><ChevronRight size={14}/></summary>
            <p>{r.ref.text}</p>
            <small>Stack effect · top at right</small><code>{r.ref.stack}</code>
            <small>Encoded instruction · {r.length} {r.length===1?'byte':'bytes'}</small><code>{middleTruncate(r.hex,48)}</code>
            {!r.ref.usable&&<p className="ls-warn">Reference only. {r.ref.engine_executable?'Fails when reached.':'This byte is unsupported.'}</p>}
          </details>
        </li>)}
      </ol>
      {pages>1&&<div className="ls-tools">
        <button disabled={!offset} onClick={()=>go(page-1)}>Previous</button>
        <span>{offset+1}–{Math.min(filtered.length,offset+pageSize)} of {filtered.length}</span>
        <button disabled={offset+pageSize>=filtered.length} onClick={()=>go(page+1)}>Next</button>
      </div>}
    </>}
  </section>;
}
