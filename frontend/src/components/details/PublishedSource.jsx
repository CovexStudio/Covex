import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Copy, Download, Maximize, GitFork, ScanLine, ArrowUpRight, FileCode2, ChevronUp, ChevronDown } from 'lucide-react';
import { listOpcodes, listingText } from '../../lib/opcodeListing.js';
import { tokenizeLine, scriptChecks, utcText } from '../../lib/platform/eventDetails.js';
import { readTx } from '../../lib/platform/api.js';
import { publicFiles, publishedBytes, fingerprint, creatorProof, collectFiles, applicationArchive, remixIssue } from '../../lib/platform/publication.js';
import { createRemixDraft } from '../../lib/platform/remixDraft.js';
import { SOURCE_PAGE_SIZE, findInSource, sourceLocation } from '../../lib/platform/publishedSourceSearch.js';
import { publishedSourceFile } from '../../lib/covenantSpec/publishedFile.js';
import './publishedSource.css';

const tabs=['Overview','Covenant source','Compiled script','Opcodes','Website / UI source','Visual logic','Transactions','Verification','Recovery'];
const compactTabs=['Overview','Source','Script','Opcodes','Website','Logic','Activity','Verify','Recovery'];
function save(name,data,type='text/plain;charset=utf-8'){
  const url=URL.createObjectURL(new Blob([data],{type}));
  const a=document.createElement('a');
  a.href=url;
  a.download=name.replace(/[^\w.-]/g,'-');
  a.click();
  setTimeout(()=>URL.revokeObjectURL(url),2000);
}
const isId=x=>/^[a-f0-9]{64}$/i.test(x||'');
const check=(state)=>state===true?'Matched':state===false?'Mismatch':'Not verified';
function facts(rows){
  return <dl className="psrc-facts">{rows.map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v??'Unavailable'}</dd></div>)}</dl>;
}
function Snippet({name,text,hash,original,plain=false}){
  const [msg,note]=useState(''),[page,move]=useState(0);
  const dlg=useRef(null);
  const lines=useMemo(()=>text.split('\n'),[text]);
  const actual=useMemo(()=>fingerprint(text),[text]);
  const [expanded,expand]=useState(false);
  const [query,setQuery]=useState(''), [number,setNumber]=useState('');
  const [target,focusLine]=useState(null), [status,announce]=useState('');
  const code=useRef(null);
  const start=page*SOURCE_PAGE_SIZE;
  function navigate(hit,message){
    announce(message);
    focusLine(hit);
    if(hit)move(hit.page);
  }
  function search(reverse){
    const hit=findInSource(lines,query,target,reverse);
    navigate(hit,hit?'Match on line '+hit.line+', column '+(hit.offset+1):'No exact match in this file. Check capitalization.');
  }
  function jump(){
    const hit=sourceLocation(number,lines.length);
    navigate(hit,hit?'Line '+hit.line:'Enter a whole line number from 1 to '+lines.length+'.');
  }
  function turn(next){
    move(next);
    navigate(null,'');
    code.current.scrollTop=0;
  }
  useEffect(()=>{
    // Scroll only the code pane, leaving the search controls and page in place.
    const box=code.current;
    const el=box?.querySelector('mark')||box?.querySelector('[aria-current="location"]');
    if(!el)return;
    const rect=el.getBoundingClientRect();
    box.scrollTop+=rect.top-box.getBoundingClientRect().top-Math.max(0,(box.clientHeight-rect.height)/2);
  },[target,expanded]);
  const rows=useMemo(()=>lines.slice(start,start+SOURCE_PAGE_SIZE).map((line,i)=>{
    const active=start+i+1===target?.line;
    const end=active&&target.query?target.offset+target.query.length:0;
    return <div key={start+i} className="psrc-line" aria-current={active?'location':undefined}>
      <span aria-hidden="true">{start+i+1}</span>
      <code>{end?<>{line.slice(0,target.offset)}<mark>{line.slice(target.offset,end)}</mark>{line.slice(end)}</>:
        plain||line.length>2048?line:
        tokenizeLine(line).map(({c,t},j)=><span className={c?'ed-hl-'+c:/^(const|let|export|import|var|return|function|class|async|await)$/.test(t)?'ed-hl-kw':''} key={j}>{t}</span>)}</code>
    </div>;
  }),[lines,start,target,plain]);
  const body=<>
    <div className="psrc-actions">
      <strong>{name}</strong>
      <button onClick={async()=>{try{await navigator.clipboard.writeText(text);note('Copied');}catch{note('Select the text to copy it manually.');}}}><Copy/>Copy</button>
      <button onClick={()=>save(name.endsWith('.sil')||name.endsWith('.hex')?name:name+'.txt',original??text)}><Download/>Download source</button>
      {expanded?<button onClick={()=>dlg.current.close()}>Close</button>:<button aria-label="Fullscreen" onClick={()=>{expand(true);dlg.current.showModal();}}><Maximize/></button>}
    </div>
    {msg&&<p role="status">{msg}</p>}
    <div className="psrc-find" role="search" aria-label={'Search '+name}>
      <div>
        <input type="search" value={query} placeholder="Find in file" aria-label="Find in file, case sensitive"
          autoCapitalize="none" autoComplete="off" spellCheck={false}
          onChange={e=>{setQuery(e.target.value);navigate(null,'');}}
          onKeyDown={e=>{if(e.key==='Enter'&&!e.nativeEvent.isComposing){e.preventDefault();if(query)search(e.shiftKey);}}}/>
        <button type="button" disabled={!query} aria-label="Previous match" title="Previous match (Shift + Enter)" onClick={()=>search(true)}><ChevronUp/></button>
        <button type="button" disabled={!query} aria-label="Next match" title="Next match (Enter)" onClick={()=>search(false)}><ChevronDown/></button>
      </div>
      {lines.length>1&&<div>
        <input value={number} placeholder="Line" aria-label="Go to line" inputMode="numeric" autoComplete="off"
          onChange={e=>setNumber(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&!e.nativeEvent.isComposing){e.preventDefault();jump();}}}/>
        <button type="button" onClick={jump}>Go</button>
      </div>}
    </div>
    <div role="status" className="psrc-find-status">{status}</div>
    <div className="psrc-code" ref={code} aria-label={name+' contents'} tabIndex={0} dir="ltr">{rows}</div>
    {lines.length>SOURCE_PAGE_SIZE&&<div className="psrc-actions"><button disabled={!page} onClick={()=>turn(page-1)}>Previous</button>
      {start+1} to {Math.min(start+SOURCE_PAGE_SIZE,lines.length)} of {lines.length}
      <button disabled={start+SOURCE_PAGE_SIZE>=lines.length} onClick={()=>turn(page+1)}>Next</button></div>}
    <div className="psrc-hash">SHA-256 · {hash?check(actual===hash):'Local digest'}<code>{actual}</code></div></>;
  return <div>{expanded?null:body}<dialog className="psrc" ref={dlg} onClose={()=>expand(false)} aria-label={'Expanded '+name}>{expanded&&body}</dialog></div>;
}

function RemoteFile({project,file,source}){
  const [doc,show]=useState(null), [attempt,again]=useState(0);
  useEffect(()=>{
    const abort=new AbortController();
    const timer=setTimeout(()=>abort.abort(),15000);
    let active=true;
    async function read(){
      if(source){
        const text=await publishedSourceFile(source.source_url,source.source_sha256,abort.signal);
        return {text,name:source.file,hash:source.source_sha256};
      }
      const bytes=await publishedBytes(project,file.path,abort.signal);
      const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
      return {text,name:file.path,hash:file.sha256,original:bytes};
    }
    show(null);
    read().then(v=>{if(active)show(v);}).catch(e=>{if(active)show({error:abort.signal.aborted?'Timed out. Try again.':e.message});}).finally(()=>clearTimeout(timer));
    return ()=>{active=false;clearTimeout(timer);abort.abort();};
  },[project,file,source,attempt]);
  if(!doc)return <p role="status">Checking published bytes…</p>;
  if(doc.error)return <div role="alert">{doc.error}<button onClick={()=>again(x=>x+1)}>Retry</button></div>;
  return <Snippet {...doc}/>;
}
function Timeline({steps}){
  const [pick,set]=useState(''),[details,show]=useState(null);
  const keyOf=(s)=>s.txid+':'+s.index;
  const step=steps.find(s=>keyOf(s)===pick)||steps[0];
  const id=step?.txid;
  useEffect(()=>{
    if(!isId(id))return;
    const c=new AbortController();let alive=true;
    const timer=setTimeout(()=>c.abort(),12000);
    show(null);
    readTx(id,{fetchImpl:(url,options)=>fetch(url,{...options,signal:c.signal})}).then(x=>{if(alive)show(x);})
      .catch(()=>{if(alive)show({error:true});}).finally(()=>clearTimeout(timer));
    return ()=>{alive=false;clearTimeout(timer);c.abort();};
  },[id]);
  if(!step)return <p>No confirmed event outputs are available here.</p>;
  return <div><p>Recorded outpoints only. Missing intermediate transactions cannot be reconstructed from this list.</p>
    <div className="psrc-picker">{steps.map((s,i)=><button key={keyOf(s)} onClick={()=>set(keyOf(s))} aria-pressed={step===s}>{s.label} · {s.txid?.slice(0,8)||s.contract||i+1}:{s.index??'?'}</button>)}</div>
    {facts([['Transaction ID',id],['Output index',step.index],['Index status',details?.txid===id?(details.accepted?'Accepted by index':'Acceptance unverified'):details?.error||!isId(id)?'Unavailable':'Checking…']])}
    {step.script && facts([
      ['Output lock',step.script],['Amount',step.value!==null?step.value+' sompi':'Unknown'],
      ['Recorded fee',step.fee!==null?step.fee+' sompi':'Unknown without input amounts'],
      ['Previous event output',step.previous?step.previous.txid+':'+step.previous.index:'Not identified'],
    ])}
    {details?.txid===id&&<>
      {details.inputs.map((v,i)=><div className="psrc-step" key={i}>Previous output {i+1}<code>{v.txid}:{v.index}</code></div>)}
      {details.outputs.map((v,i)=><div className="psrc-step" key={i}>Output {i} · {v.amount} sompi<code>{v.script}</code></div>)}
    </>}
    <p>Determining the executed branch or the historical interface requires additional records.</p>
  </div>;
}
function checkRows(d,project,contract,legacy){
  if (legacy) return [
    ['Published source SHA-256',legacy.contract?.source_sha256],
    ['Compiler identity',legacy.compiler],
    ['Registry build',legacy.registryChecked?'Matched':'Not verified'],
    ['Individual event rebuild',legacy.checkedSource?'Matched the funding output':'No individual match recorded'],
    ['Program bytes',legacy.programMatched?'Matched':'Not verified'],
    ['Indexed output lock',legacy.lockMatched?'Matched':'Not verified'],
    ['Source and funded output',legacy.verified?'Matched for this instance':'Not verified'],
    ['Creator signature','Not recorded here'],
    ['External evidence','Check the event conditions'],
    ['Spend simulation','Not run'],
  ];
  const hash=contract?.recordSource?fingerprint(contract.recordSource):'';
  const ck=project&&contract?scriptChecks(project)[contract.name]:{};
  return [
    ['Recorded source SHA-256',check(hash&&contract?.sourceSha256?hash===contract.sourceSha256:null)],
    ['Redeem script digest',check(ck?.hashOk)],
    ['P2SH address',check(ck?.addressOk)],
    ['Compiler identity',contract?.compilerSha256||legacy?.compiler||'Not recorded'],
    ['Creator signature over record',check(creatorProof(project))],
    ['Source and funded output',legacy?.verified?'Matched for this instance':project?'See recompile and coin checks below':'Not verified'],
    ['External evidence',project?(d.attesters?.length?'Required by declared integration. Outcome not checked.':'No attester declared'):'Unknown'],
    ['Spend simulation','Not run'],
  ];
}

export default function PublishedSource({project,d,legacy}){
  const [tab,go]=useState(0),[choice,choose]=useState(0),[file,setFile]=useState('');
  const [remix,open]=useState(false),[busy,wait]=useState(false),[message,note]=useState(''),[matched,confirmFiles]=useState(false);
  const scope=useId(),nav=useRef(null),job=useRef(null);
  useEffect(()=>()=>{job.current?.abort();job.current=null;},[]);
  const ev=useMemo(()=>{
    if(!project)return {files:[],why:'No separate Studio interface was recorded for this event.'};
    try{
      const files=publicFiles(project);
      return {files,blocked:remixIssue(project),proof:creatorProof(project)};
    }catch(e){return {files:[],why:e.message};}
  },[project]);
  const contracts=d?.contracts||[], c=contracts[choice]||contracts[0];
  const script=legacy?.redeem||c?.scriptHex;
  const source=c?.recordSource;
  const filename=ev.files.find(f=>f.path===file)||ev.files[0];
  const revisions=d?.revisions||[];
  const steps=legacy?.steps||[
    ...(d?.roots||[]).map(r=>({...r,label:'Funding'})),
    ...(d?.coins||[]).filter(r=>!d.roots.some(t=>t.txid===r.txid&&t.index===r.index)).map(r=>({...r,label:'Tracked'})),
  ];
  const problem=ev.why||ev.blocked||(ev.proof!==true?'The publication signature and recorded digest could not be verified.':'');
  function select(i,keyboard=false){
    go(i);
    const el=nav.current?.children[i];
    if(keyboard)el?.focus();
    el?.scrollIntoView?.({block:'nearest',inline:'nearest'});
  }
  async function filesFor(mode){
    if(job.current || (mode==='remix'&&problem))return;
    const controller=new AbortController();job.current=controller;
    const timer=setTimeout(()=>controller.abort(),60000);
    wait(true);note('');confirmFiles(false);
    let checking='';
    try{
      const all=await collectFiles(project,controller.signal,(i,n,path)=>{
        checking=path;
        note('Checking file '+i+' of '+n+' · '+checking);
      });
      checking='';
      if(controller.signal.aborted||job.current!==controller)throw new Error('Cancelled.');
      confirmFiles(true);
      if(mode==='verify'){note('All '+ev.files.length+' published files match their recorded hashes.');return;}
      if(mode==='zip'){
        save('covex-'+project.id.slice(0,12)+'-r'+d.revision+'.zip',applicationArchive(project,all),'application/zip');
        note('Archive prepared. Review downloaded code before running it.');return;
      }
      const rec=project.record,first=rec.contracts[0];
      const id=createRemixDraft({contract:first.name,source:first.source,args:first.ctor_args||[],files:all,entry:rec.ui.entry,name:d.name,originId:project.id});
      window.location.assign('/studio/w/'+id);
    }catch(e){
      if(job.current===controller)note((checking?checking+' · ':'')+(controller.signal.aborted?'Stopped. Recheck the connection and try again.':e.message));
    }finally{
      clearTimeout(timer);
      if(job.current===controller){job.current=null;wait(false);}
    }
  }
  const shortName=c?.name||legacy?.contract?.contract||'Contract';
  const definedSteps=(d?.steps||[]).filter(s=>s.contract===shortName);
  const hasScript=script&&/^(?:[\da-f]{2})+$/i.test(script);
  const renderScript=()=>{
    if(!hasScript)return <p>No exact redeem bytes are recorded for this instance.</p>;
    if(tab===2)return <Snippet name="redeem-script.hex" text={script} plain/>;
    const listing=listOpcodes(script);
    if(!listing||listing.cut)return <p>The opcode list is incomplete. Inspect the original bytes.</p>;
    return <Snippet name="opcodes.txt" text={listingText(listing)}/>;
  };
  return <section className="psrc" data-testid="public-source" aria-label="Published code and verification">
    <div className="psrc-actions">
      <strong className="psrc-title"><FileCode2/> Inspect</strong>
      <button onClick={()=>select(5)} aria-label="Covenant X-Ray"><ScanLine/><span><span className="psrc-wide">Covenant </span>X-Ray</span></button>
      {project&&<button className="psrc-accent" aria-expanded={remix} onClick={()=>open(!remix)}><GitFork/>Remix</button>}
    </div>
    {remix&&<div className="psrc-box">
      <strong>Independent Studio draft</strong>
      {problem?<p>{problem}</p>:<>
        <p>Copy the published SilverScript, constructor values and interface into a new local draft. Source may contain the original participants and destinations. Review and replace them before funding.</p>
        <p>Creator identity, saved data, external settings, approvals, balances and live state stay with the original. Check reuse rights. No wallet request is sent.</p>
        {!!d.steps?.length&&<p>This application has {d.steps.length} automated steps. Rebuild and review those steps separately. The draft copies the code and design only.</p>}
        <button className="psrc-accent" disabled={busy} onClick={()=>filesFor('remix')}>Create local draft</button>
      </>}
    </div>}
    <div className="psrc-tabs" role="tablist" aria-label="Event inspector" ref={nav} onKeyDown={e=>{
      const to={ArrowLeft:(tab+tabs.length-1)%tabs.length,ArrowRight:(tab+1)%tabs.length,Home:0,End:tabs.length-1}[e.key];
      if(to!==undefined){e.preventDefault();select(to,true);}
    }}>
      {tabs.map((name,i)=><button role="tab" aria-label={name} title={name} aria-selected={tab===i} id={scope+'-tab'+i} aria-controls={scope+'-content'} tabIndex={tab===i?0:-1} key={i} onClick={()=>select(i)}>{compactTabs[i]}</button>)}
    </div>
    {busy&&<button onClick={()=>job.current?.abort()}>Cancel check</button>}
    {message&&<p role="status">{message}</p>}
    <div key={tab} role="tabpanel" id={scope+'-content'} aria-labelledby={scope+'-tab'+tab} className="psrc-pane">
      {contracts.length>1&&[1,2,3,5,7].includes(tab)&&<label>Contract<select value={choice} onChange={e=>choose(Number(e.target.value))}>{contracts.map((item,i)=><option value={i} key={i}>{item.name}</option>)}</select></label>}
      {tab===0&&<>
        <h4>{d?.name||shortName}</h4>
        <p>{project?'Inspect the recorded rules and interface separately. Kaspa checks the spending script. The interface controls how an action is presented.':ev.why}</p>
        {project&&facts([['Published revision',d.revision],['Contracts',contracts.length],['Interface files',ev.why||ev.files.length],['Creator signature',check(ev.proof)]])}
        <div className="psrc-actions">
          {ev.files.length>0&&<button disabled={busy} onClick={()=>filesFor('zip')}><Download/>Download application</button>}
          <a href="/studio?pick=1" target="_blank" rel="noopener">Open Studio <ArrowUpRight/></a>
        </div>
        {project&&<small>Remix opens a copy of eligible projects in Studio. The ZIP preserves public code and assets. It does not include signing material or hosted services.</small>}
        {revisions.length>0&&<details><summary>Publication history</summary>
          {revisions.map((r,i)=><div key={i} className="psrc-step">{utcText(r.at)} · {r.kind} {r.version??r.rev}<code>{r.digest}</code></div>)}
        </details>}
      </>}
      {tab===1&&(source?<Snippet key={shortName} name={c.file} text={source} hash={c.sourceSha256}/>:
        legacy?.contract?.source_url?<RemoteFile source={legacy.contract}/>:<p>The original covenant source is unavailable.</p>)}
      {(tab===2||tab===3)&&<div key={shortName}>{renderScript()}</div>}
      {tab===4&&(ev.why?<p>{ev.why}</p>:<>
        <label>Published interface · version {d.ui.version}
          <select aria-label="Website file" value={filename.path} onChange={e=>setFile(e.target.value)}>
            {ev.files.map(f=><option key={f.path} value={f.path}>{f.path} · {f.size} B</option>)}
          </select>
        </label>
        {filename.text?<RemoteFile key={filename.path} project={project} file={filename}/>:
          <p>Binary asset. Download the application to inspect it offline.<code>{filename.sha256}</code></p>}
      </>)}
      {tab===5&&<>
        <h4>What controls {shortName}?</h4>
        <p>These are the recorded actions. A visible button or action name cannot prove an enforceable spending condition.</p>
        {definedSteps.map((s,i)=><div key={i} className="psrc-step">
          <strong>{s.label||s.entry}</strong>
          <p>{s.when.join(' and ')||'No application condition recorded.'}</p>
          {s.pays.map((out,j)=><div key={j}>{out.value} → {out.to}</div>)}
          {s.lockTime&&<p>{s.lockTime}</p>}
        </div>)}
        {!definedSteps.length&&<p>No independent action map was published. Review the entry points and script.</p>}
        {facts([['Can the creator spend alone?','Unknown from this record'],['Can Covex spend alone?','Unknown from this record'],
          ['External attester',d?.attesters?.length?d.attesters.map(x=>x.label).join(', '):'None declared or unknown'],
          ['Refund and recovery timing','Check the spending branch and live coin state'],['Can an interface edit change a funded lock?','No. A successor requires a valid spend.']])}
      </>}
      {tab===6&&<>
        {steps.length>0&&<Timeline steps={steps}/>}
        {legacy?.loading&&<p role="status">Reading the indexed output…</p>}
        {legacy?.historyError&&<p>{legacy.historyError}</p>}
        {legacy?.showMore&&!legacy.loading&&!legacy.historyError&&<button type="button" onClick={legacy.showMore}>Load earlier outputs</button>}
        {!steps.length&&!legacy?.loading&&<p>No verified transaction history is available for this event.</p>}
        {legacy?.historyError&&!legacy.loading&&<button type="button" onClick={legacy.retry}>Check transactions again</button>}
      </>}
      {tab===7&&<>
        {facts([...checkRows(d,project,c,legacy),['Published interface',ev.why||(matched?'All file hashes matched':'File list matched. Check file contents separately.')]])}
        {!!ev.files.length&&<button disabled={busy} onClick={()=>filesFor('verify')}>Check all website files</button>}
        {legacy?.retry&&!legacy.loading&&!legacy.verified&&<button type="button" onClick={legacy.retry}>Retry verification</button>}
        <p>An output match establishes the lock at that transaction. Check the current unspent output, spending conditions and authorizations separately.</p>
      </>}
      {tab===8&&<><h4>Preserve the spending information</h4>
        <p>Save the original rules, locking bytes, constructor values and live outpoint. Keep keys, signatures and preimages private. Confirm required signers, deadlines and any external evidence before moving funds.</p>
        <p>Interface files alone cannot recover a locked coin. An independent spend for this exact state has not been demonstrated.</p>
        <a href="/recover" target="_blank" rel="noopener">Check recovery options <ArrowUpRight/></a>
      </>}
    </div>
  </section>;
}
