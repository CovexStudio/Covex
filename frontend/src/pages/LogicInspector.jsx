import { useMemo, useState, useLayoutEffect, useRef } from 'react';
import { Braces, ChevronRight, Play } from 'lucide-react';
import { PathXray, BranchXray } from './LogicXray.jsx';
import { instructionLocations } from '../lib/nativeInspection.js';
import { example, compileProject, explanation, witnessPlan } from '../lib/logicProject.js';
import { reconstructRules, exportRuleCopy } from '../lib/logicRecognition.js';
import { scriptTrace } from '../lib/logicChecks.js';
import { middleTruncate } from '../lib/opcodeListing.js';
import { normalizeScriptHex } from '../lib/kaspaScript.js';

const pageSize = 24;
const groups = ['All','Checks','Branches','Data','Other'];

function ruleDownload(text,name) {
  const link=document.createElement('a');
  link.href=URL.createObjectURL(new Blob([text],{type:'application/json'}));
  link.download=name;
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),30000);
}

export function CompiledInspector({hex,network,source,selection,reveal,onCode,onTest}) {
  const text=source.replace(/\r\n?/g,'\n');
  const prepared=useMemo(()=>{
    const project={...example('custom',network),raw:hex};
    try {
      const view=compileProject(project,network);
      if(view.redeem===hex.toLowerCase()) return {project,view};
    } catch { /* Keep syntax inspection even for programs outside the typed subset. */ }
    return {project,view:{redeem:hex}};
  },[hex,network]);
  const mapping=useMemo(()=>{
    const rows=text?instructionLocations(hex,{opaque:true,redeem:hex},text):[];
    return new Map(rows.filter(r=>Number.isInteger(r.start)).map(r=>[r.offset,r]));
  },[hex,text]);
  const target=selection&&Array.from(mapping.values()).find(row=>row.start<selection.to&&row.end>selection.from);
  return <LogicInspector {...prepared} download={ruleDownload} onCode={onCode} onTest={onTest}
    mappedSource={text} mapping={mapping} initialOffset={target?.offset} reveal={row=>reveal(text,row)}/>;
}

export default function LogicInspector({project,view,download,onCode,onTest,mapping,mappedSource,initialOffset,reveal}) {
  const {rows,error} = useMemo(()=>{
    try { return {rows:scriptTrace(view.redeem || normalizeScriptHex(project.raw))}; }
    catch (e) { return {rows:[],error:view.error || e.message}; }
  },[project.raw,view]);
  const match=useMemo(()=>{
    if(!view.opaque||view.error)return null;
    try{
      const copy=reconstructRules(view.redeem,project.network);
      return copy.program.lock===view.lock?copy:null;
    }catch{return null;}
  },[project.network,view]);
  const [message,tell]=useState('');
  const [selectedPath,path]=useState(()=>{
    const initial=match?.ranges.findIndex(path=>path.some(r=>r.from<=initialOffset&&r.to>initialOffset));
    return initial>=0?initial:0;
  });
  const active=match?.project.paths[selectedPath]?selectedPath:0;
  function copyFile(){
    if(!window.confirm('Export separate public rules with the same script and lock? Embedded public keys are preserved. The raw original stays open. Funding and signing are disabled for the copy.'))return;
    try{
      download(exportRuleCopy(project,view),'inspected-rules.json');
      tell('Open this copy with Import in a separate Studio tab. The raw script is unchanged.');
    }catch{tell('Could not confirm matching script bytes and lock. Keep the original raw file.');}
  }
  const [filter,choose] = useState('All');
  const first=Number.isInteger(initialOffset)?rows.findIndex(row=>row.offset===initialOffset):-1;
  const [page,go] = useState(()=>first<0?0:Math.floor(first/pageSize));
  const filtered = filter==='All'?rows:rows.filter(r=>r.category===filter);
  const pages = Math.ceil(filtered.length/pageSize);
  const offset = Math.min(page,Math.max(pages-1,0))*pageSize;
  const list=useRef(null);
  const [target,select]=useState(()=>first<0?null:{from:initialOffset});
  useLayoutEffect(()=>{
    if(!target)return;
    const element=list.current?.querySelector('[data-offset="'+target.from+'"] details');
    if(!element)return;
    element.open=true;
    element.querySelector('summary')?.focus();
    element.scrollIntoView({block:'nearest'});
  },[target]);
  function inspect({from}){
    choose('All');
    go(Math.floor(rows.findIndex(row=>row.offset===from)/pageSize));
    select({from});
  }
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
      {match?<details className="ls-swap ls-recognized">
        <summary>Exact rule match · {match.project.paths.length} {match.project.paths.length===1?'path':'paths'}</summary>
        <p>These conditions reproduce the script and lock exactly. Names are placeholders. Ownership, intent and spending safety remain unverified.</p>
        <h3>Covenant X-Ray</h3>
        <div className="ls-tools" role="group" aria-label="Recognized paths">
          {match.project.paths.map((t,i)=><button key={i} aria-pressed={i===active}
            onClick={()=>{path(i);select(null);}}>{t.label}</button>)}
        </div>
        <PathXray project={match.project} view={match.program} index={active} expanded/>
        <div className="ls-rule-offsets">
          {match.project.paths[active].rules.map((r,j)=>{
            const range=match.ranges[active][j];
            return <button key={j} aria-pressed={target?.from>=range.from&&target?.from<range.to} onClick={()=>inspect(range)}>
              <samp>+{range.from}</samp><span>{explanation(r,match.project)}</span><ChevronRight size={14} aria-hidden="true"/>
            </button>;
          })}
        </div>
        <small>First push to last · {witnessPlan(match.program.paths[active],match.project).join(' → ')}</small>
        <div className="ls-tools">
          <button onClick={copyFile}>Export rule copy</button>
          <small>Keeps fixed keys and commitments. Omits labels and raw witness hints.</small>
        </div>
        {message&&<p role="status">{message}</p>}
      </details>:<p>Unverified raw script. The original bytes are preserved. Test a specific spend to check which instructions run.</p>}
      {!match&&<BranchXray key={view.redeem} rows={rows} inspect={inspect} initialOffset={initialOffset}/>}
      {match&&checks.length>0&&<p>Checks · {names.join(', ')}. Branches may skip them.</p>}
      {new Set(rows.map(r=>r.category)).size>1&&<div className="ls-tools ls-graph-filters" aria-label="Instruction filters">
        {groups.map(name=>{
          const count=name==='All'?rows.length:rows.filter(r=>r.category===name).length;
          return count>0&&<button key={name} aria-pressed={name===filter} onClick={()=>{choose(name);go(0);}}>{name} {count}</button>;
        })}
      </div>}
      <small>Byte offsets include pushed data.</small>
      <ol className="ls-flow" ref={list}>
        {filtered.slice(offset,offset+pageSize).map(r=><li key={r.index} data-offset={r.offset} data-current={target?.from===r.offset} data-category={r.category} style={{'--level':Math.min(4,r.depth)}}>
          <details>
            <summary><span>+{r.offset}</span><b>{r.label}</b><samp>{r.ref.name===r.label?'0x'+r.ref.hex:r.ref.name}</samp><ChevronRight size={14}/></summary>
            {mapping?.has(r.offset)&&reveal&&<div className="ls-tools">
              {mappedSource&&<code className="lx-source"><mark>{middleTruncate(mappedSource.slice(mapping.get(r.offset).start,mapping.get(r.offset).end),72)}</mark></code>}
              <button type="button" onClick={()=>reveal(mapping.get(r.offset))}>Show in Code · {mapping.get(r.offset).location}</button>
            </div>}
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
