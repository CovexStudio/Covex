import { lazy, Suspense, useState, useRef, useEffect, useMemo, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft, Download, FolderPlus, RotateCcw } from '../../lib/routeIcons.js';

import { blankDesign, createLocalDesign, exportDesign, isLocalProject, loadDesign, projectPath } from '../../lib/platform/studioDraftProject.js';
import { loadSourceDraft, newSourceDraft, sourceLanguages } from '../../lib/sourceProject.js';
import { sourceVisible } from '../../lib/studioAssociation.js';
import './localStudio.css';
import { localFiles } from './ideApi.js';
import { sdkCompletions } from './ideSdk.js';
import { changeFile, protectedRegions, editableRegion, preflightFiles, undoReplacement } from './localEdits.js';
import { openTabDesign, releaseTabEdits, tabEditQueue } from './tabEdits.js';
import { download } from './ideCanvasExport.js';
import { CANVAS_FILE } from './ideCanvas.js';
import LifecycleControls from './LifecycleControls.jsx';
import { previewDocument } from './localPreview.js';
import LocalRehearsal from './LocalRehearsal.jsx';
import IdeNotice from './IdeNotice.jsx';

const LocalProgram = lazy(() => import('./LocalProgram.jsx'));
const suggestions = sdkCompletions();
const IdeCanvas = lazy(() => import('./IdeCanvas.jsx'));
const IdeEditor = lazy(() => import('./IdeEditor.jsx'));
const index = 'index.html';
const bridgeKey = id => 'covex.studio.build-copy.'+id;

function Shell({ children }) {
  return createPortal(<div className="ide-root studio-desk local-studio" data-testid="studio-ide">
    <IdeNotice/>
    <main id="workspace-main" tabIndex={-1}>{children}</main>
  </div>, document.body);
}

export default function LocalWorkspace({ id, phone, owner, network }) {
  const [record, setRecord] = useState();
  useEffect(() => {
    let active=true;
    openTabDesign(id).then(row=>{ if(active) setRecord(row || null); })
      .catch(()=>{ if(active) setRecord(null); });
    return ()=>{ active=false; };
  },[id]);
  return <Shell>
    {record ? <DesignEditor initial={record} phone={phone} owner={owner} network={network}/> :
      <div className="studio-restore">
        <h1>Local project</h1>
        <p role="status">{record===null?'Open the original browser profile, or import your saved project.':'Opening your project…'}</p>
        <Link className="ide-btn" to="/studio?pick=1">Back to Studio</Link>
      </div>}
  </Shell>;
}

// Opening a historic URL must never mutate its original records. An interrupted
// funding path stays with its original transaction and cannot create another.
export function LegacyDesign({id, draft, page, remote=false}) {
  const navigate = useNavigate();
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(false);
  async function copy() {
    setBusy(true);
    try {
      const design = blankDesign(page?.meta?.name || draft.contract);
      if (page?.files?.[index]) design.files = localFiles(page);
      design.program = {language:draft.artifact?.language || 'silverscript',source:draft.source};
      if (!Object.hasOwn(sourceLanguages,design.program.language)) throw Error('Open the original source in Build to check the language.');
      exportDesign(design);
      navigate(await createLocalDesign(design));
    } catch (reason) { setError(reason.message); setBusy(false); }
  }
  return <Shell><div className="studio-restore">
    <Link to="/studio?pick=1">Back to Studio</Link>
    <h1>{draft.contract || 'Saved draft'}</h1>
    <p>Make a local copy of the source and page files to design without funding. {remote?'Your signed-in workspace stays unchanged.':'Your original draft, arguments and review stay in Build.'}</p>
    <div className="ide-row">
      <button type="button" className="ide-btn ide-btn-mint" disabled={busy} onClick={copy}>Copy to Studio</button>
      {!remote && <Link to={'/build?draft='+id} className="ide-btn">Original in Build</Link>}
    </div>
    {error && <p role="alert">{error}</p>}
  </div></Shell>;
}

function buildCopy(id, owner, network) {
  try {
    const file = sessionStorage.getItem(bridgeKey(id));
    if (!isLocalProject(id) || network!=='mainnet' || !file || !sourceVisible(owner, network, file)) return null;
    const saved=loadSourceDraft(network,file);
    return {language:saved.active,source:saved.buffers[saved.active]};
  } catch { return null; }
}

const statusText = {
  saved:'Saved in this browser',saving:'Saving…',
  error:'Not saved. Check free space or export your edits.',
  missing:'The original project is no longer saved here. Save a copy to keep your edits.',
  unreadable:'Cannot read the saved project. Check browser storage or save a copy.',
  conflict:'Another tab saved changes. Save a copy or export your edits.',
};
function DesignEditor({ initial, phone, owner, network }) {
  const id = initial.id;
  const navigate = useNavigate();
  const [design,render] = useState(initial.design);
  const latest = useRef(design);
  const [state, report] = useState(initial.interrupted || 'saved');
  const [frozen,setFrozen] = useState(initial.review);
  const [copying,setCopying] = useState(false);
  const busyCopy = useRef(false);
  const [saves] = useState(()=>tabEditQueue(initial,report));
  const [mode,show] = useState('Design');
  const [active,select] = useState(index);
  const [scene,setScene] = useState('');
  const [screenRevision,setScreenRevision] = useState(0);
  const [page,setPage] = useState(index);
  const [width,setWidth] = useState('');
  const [notice,announce] = useState('');
  const [problem,warn] = useState('');
  const [conflicts,review] = useState({});
  const [undo,setUndo] = useState(null);
  const editorStates = useRef(new Map());
  const memory = useRef(null);
  const remember = useCallback(data=>{ memory.current=data; },[]);
  const assets = useRef(null);
  const protectedPaths = useRef(null);
  const {name, files, program} = design;
  const paths = Object.keys(files);
  const preview=useMemo(()=>mode==='Preview'?previewDocument(files,page,scene):null,[files,mode,page,scene]);
  const alive = useRef(true);
  useEffect(()=>{
    alive.current = true;
    function shortcut(e) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase()==='s') {
        e.preventDefault();
        if (!busyCopy.current) saves.retry();
      }
    }
    window.addEventListener('keydown',shortcut);
    return ()=>{
      alive.current = false;
      window.removeEventListener('keydown',shortcut);
    };
  },[saves]);

  function update(patch) {
    warn('');
    announce('');
    const next = {...latest.current,...patch};
    latest.current=next;
    render(next);
    saves.change(next);
  }
  function change(path,file) {
    update(changeFile(latest.current,path,file));
  }
  function replace(kind,patch,path) {
    const before=latest.current;
    update(patch);
    setUndo({kind,path,before,after:latest.current});
  }
  function restoreReplacement() {
    try {
      const restored=undoReplacement(latest.current,undo);
      const {kind,path}=undo;
      const question=kind==='file'?'Restore '+path+' to its previous state? Other edits will stay in place.'
        :kind==='program'?'Restore the previous source and inputs? Your page files will stay in place.'
        :'Restore the entire previous project, including the name, source, inputs and files?';
      if (!window.confirm(question)) return;
      update(restored);
      setUndo(null);
      if (kind==='program') { show('Source'); return; }
      if (kind==='project' || path===CANVAS_FILE) memory.current=null;
      if (kind==='project') { review({}); setPage(index); setScene(''); }
      else review(prev=>{const next={...prev};delete next[path];return next;});
      openFile(path && Object.hasOwn(restored.files,path)?path:index);
    } catch (reason) { warn(reason.message); }
  }
  function beforeWrite(changes) {
    try {
      preflightFiles(latest.current.files,changes.map(([path])=>path));
      return true;
    } catch (reason) { warn(reason.message); return false; }
  }
  function writeCanvasFile(path,text) {
    const old = latest.current.files;
    if (path===CANVAS_FILE) {
      // Canvas, HTML and CSS are emitted synchronously per gesture. An
      // independent removal or cover replacement must inspect the latest files.
      protectedPaths.current=protectedRegions(old);
      queueMicrotask(()=>{ protectedPaths.current=null; });
    }
    if (path!==CANVAS_FILE && (protectedPaths.current || protectedRegions(old)).includes(path)) {
      review(prev=>({...prev,[path]:{old:old[path]?.text, next:text}}));
      return false;
    }
    change(path,{text});
  }
  function resolve(path, apply) {
    const decision=conflicts[path];
    if (apply && latest.current.files[path]?.text===decision.old) {
      replace('file',changeFile(latest.current,path,{text:decision.next}),path);
    }
    review(prev=>{const next={...prev};delete next[path];return next;});
  }
  function openFile(path) { select(path); show('Code'); }
  function addFile(event) {
    event.preventDefault();
    const path = new FormData(event.currentTarget).get('path').trim();
    if (!projectPath(path) || !/\.(?:html|css|m?js|txt|json|md)$/i.test(path)) {
      return warn('Use a relative HTML, CSS, JS, JSON, TXT or Markdown filename.');
    }
    if (Object.hasOwn(latest.current.files,path)) return warn('A file with this name already exists.');
    if (!beforeWrite([[path]])) return;
    change(path,{text:''});
    event.currentTarget.reset();
    openFile(path);
  }
  function removeFile() {
    if (active===index || !Object.hasOwn(latest.current.files,active)) return;
    if (!window.confirm('Remove '+active+' from this copy? Links to the file will need updating. You can undo this change.')) return;
    const before=latest.current;
    const remaining={...before.files};
    delete remaining[active];
    if (active===page) { setPage(index);setScene(''); }
    if (active===CANVAS_FILE) memory.current=null;
    review(prev=>{const next={...prev};delete next[active];return next;});
    openFile(index);
    replace('file',{files:remaining},active);
  }
  function saveAsset(path,bytes) {
    const names=Object.keys(latest.current.files);
    if (!projectPath(path) || !path.startsWith('assets/') || !/\.(?:png|jpe?g|gif|webp|mp4|webm|woff2?|otf|ttf)$/i.test(path)) throw Error('Choose a supported image, video or font with a simple filename.');
    if (names.some(p=>p.toLowerCase()===path.toLowerCase()) || names.length>=256) throw Error('Use a unique asset name and keep up to 256 files.');
    if (!alive.current) return;
    const next=changeFile(latest.current,path,{bytes});
    exportDesign(next);
    update(next);
  }
  async function upload(e) {
    const file=e.target.files?.[0];
    e.target.value='';
    if (!file) return;
    try {
      if(file.size>12*1024*1024) throw Error('Use an asset up to 12 MiB.');
      saveAsset('assets/'+file.name,new Uint8Array(await file.arrayBuffer()));
      announce('Added '+file.name+' to assets.');
    } catch(error) { warn(error.message); }
  }
  async function restore() {
    const before=latest.current;
    try {
      const previous=await loadDesign(id,true);
      if (!previous) return announce('No earlier saved edit yet.');
      if (before!==latest.current || initial.id!==previous.id || !alive.current) return;
      if (!window.confirm('Restore the previous saved edit? You can undo this replacement.')) return;
      memory.current=null; review({}); replace('project',previous.design); openFile(index); setPage(index); setScene('');
    } catch { warn('Could not read the previous version. Your current edits are unchanged.'); }
  }
  const exportProject = () => {
    try {
      const file=exportDesign(latest.current);
      download('studio-project.json',file,'application/json');
      announce('Download requested. Check your saved project file and keep any recovery files separately.');
    } catch (reason) { warn(reason.message); }
  };
  const draftFromBuild = useMemo(()=>buildCopy(id,owner,network),[id,owner,network]);
  const changedSource = draftFromBuild && (draftFromBuild.source!==program.source || draftFromBuild.language!==program.language);
  const openBuild = () => {
    try {
      if (network!=='mainnet') throw Error('Select mainnet to open this project in Build.');
      const path=newSourceDraft(network,{network,name,...program});
      const file = new URLSearchParams(path.split('?')[1]).get('file');
      sessionStorage.setItem(bridgeKey(id),file);
      navigate(path+'&studio='+id);
    } catch (error) { warn(error.message); }
  };

  return <>
    <div className="local-bar">
      <Link className="local-button" to="/studio?pick=1" aria-label="All projects" title="All projects" onClick={e=>{
        if(saves.unsaved() && !window.confirm('Edits are not saved. Leave this project?')) e.preventDefault();
      }}><ArrowLeft size={19}/></Link>
      <input className="local-name" aria-label="Project name" value={name} maxLength={80}
        onChange={e=>update({name:e.target.value})} onBlur={()=>{if(!name.trim()) update({name:'Untitled design'});}}/>
      <span role="status" className="local-save">{statusText[state]}</span>
      <div className="local-tabs">
        {['Design','Code','Preview','Source'].map(tab=><button type="button" key={tab} aria-pressed={mode===tab} onClick={()=>show(tab)}>{tab}</button>)}
      </div>
      <button type="button" aria-label="Restore previous edit" className="local-button" title="Restore previous edit" disabled={state!=='saved'} onClick={restore}><RotateCcw size={17}/></button>
      <button type="button" className="local-button local-export" onClick={exportProject}><Download size={16}/>Export</button>
    </div>
    {['error','conflict','unreadable','missing'].includes(state) && <div role="alert" className="local-message">
      <span>Unsaved edits stay in this tab until it closes or reloads.</span>
      {(state==='error'||state==='unreadable') && <button disabled={copying} className="ide-btn" onClick={()=>saves.retry()}>Retry save</button>}
      <button className="ide-btn" disabled={copying} onClick={async()=>{
        if (busyCopy.current || saves.settled()) return;
        busyCopy.current=true;
        setCopying(true);
        const before=latest.current;
        try {
          const path=await createLocalDesign(before);
          if (before===latest.current && alive.current) {
            releaseTabEdits(id,before);
            navigate(path);
          }
        } catch { warn('Could not save another copy. Export before leaving.'); }
        finally {
          busyCopy.current=false;
          if (alive.current) setCopying(false);
        }
      }}>Save as copy</button>
      <button className="ide-btn" disabled={copying} onClick={()=>{
        if (busyCopy.current || saves.settled()) return;
        if (!window.confirm('Discard unsaved edits in this tab? The saved project will stay unchanged.')) return;
        if (releaseTabEdits(id,latest.current)) navigate('/studio?pick=1',{replace:true});
      }}>Discard unsaved edits</button>
    </div>}
    {undo && <div className="local-message">
      <button type="button" className="ide-btn" onClick={restoreReplacement}>Undo replacement</button>
      <button type="button" className="ide-btn" onClick={()=>{
        try { download('studio-before-edit.json',exportDesign(undo.before),'application/json'); }
        catch(reason) { warn(reason.message); }
      }}>Export earlier project</button>
      <button type="button" className="ide-btn" onClick={()=>setUndo(null)}>Keep changes</button>
    </div>}
    {!!Object.keys(conflicts).length && <div className="local-message local-conflicts" role="alert">
      {Object.entries(conflicts).map(([path,d])=><div key={path}>
        <strong>Custom edits in {path} were preserved.</strong>
        <details><summary>Compare changes</summary><div>
          <div>Your file<pre>{editableRegion(path,d.old)}</pre></div>
          <div>Canvas proposal<pre>{editableRegion(path,d.next)}</pre></div>
        </div></details>
        <button className="ide-btn" onClick={()=>resolve(path,false)}>Keep my code</button>
        <button className="ide-btn" disabled={files[path]?.text!==d.old} onClick={()=>resolve(path,true)}>Back up and use canvas</button>
      </div>)}
    </div>}
    {(notice||problem) && <div className="local-message" role={problem?'alert':'status'}>{problem||notice}<button className="ide-btn" onClick={()=>{warn('');announce('');}}>Dismiss</button></div>}
    <input type="file" hidden ref={assets} onChange={upload} accept=".png,.jpg,.jpeg,.gif,.webp,.mp4,.webm,.ttf,.woff,.woff2,.otf"/>
    <Suspense fallback={<p role="status">Opening editor…</p>}>
      {mode==='Design' && <IdeCanvas localOnly files={files} memory={memory} rememberDesign={remember}
        creator={id} onWrite={writeCanvasFile} beforeWrite={beforeWrite} phone={phone} openFile={openFile}
        openAssets={()=>assets.current.click()} onSaveAsset={saveAsset} setToast={announce} />}
      {mode==='Code' && <>
        <div className="local-tools">
          <select aria-label="Project files" value={active} onChange={e=>select(e.target.value)}>
            {paths.map(p=><option key={p}>{p}</option>)}
          </select>
          <form onSubmit={addFile}>
            <input aria-label="New filename" name="path" placeholder="about.html" maxLength={200} required/>
            <button type="submit" className="ide-btn">Add file</button>
          </form>
          <button type="button" className="ide-btn" onClick={()=>assets.current.click()}><FolderPlus size={16}/>Add asset</button>
          {active!==index && <button type="button" className="ide-btn" onClick={removeFile}>Remove file</button>}
        </div>
        {files[active]?.bytes ? <div className="local-message">{active} · {files[active].bytes.length} bytes
          <button className="ide-btn" onClick={()=>download(active.split('/').pop(),files[active].bytes,'application/octet-stream')}>Download asset</button></div>
          : <IdeEditor path={active} completions={suggestions} value={files[active]?.text || ''} states={editorStates} onChange={text=>change(active,{text})}/>}
      </>}
      {mode==='Preview' && <>
        <div className="local-tools">
          <select aria-label="Preview page" value={page} onChange={e=>{setPage(e.target.value); setScene('');}}>
            {paths.filter(p=>/\.html$/i.test(p)).map(p=><option key={p}>{p}</option>)}
          </select>
          <select aria-label="Preview width" value={width} onChange={e=>setWidth(e.target.value)}>
            <option value="">Fit to window</option><option value="390">Phone · 390</option>
            <option value="844">Landscape · 844</option><option value="768">Tablet · 768</option><option value="1440">Desktop · 1440</option>
          </select>
          <span>Static preview · scripts and network off</span>
          <LifecycleControls scene={scene} setScene={setScene} html={files[page]?.text||''}
            save={text=>{ change(page,{text}); setScreenRevision(n=>n+1); }}/>
        </div>
        <LocalRehearsal design={design} scene={scene} setScene={setScene} update={update} findings={preview.findings}/>
        <div className="local-stage">
        <iframe key={screenRevision} style={width?{width:Number(width)}:undefined} title="Local design preview" className="local-preview" sandbox="" referrerPolicy="no-referrer"
          srcDoc={preview.srcDoc}/>
        </div>
      </>}
      {mode==='Source' && <>
        <div className="local-tools">
          <select aria-label="Source language" value={program.language} onChange={e=>update({program:{...program,language:e.target.value}})}>
            {Object.entries(sourceLanguages).map(([key,title])=><option key={key} value={key}>{title}</option>)}
          </select>
          <button type="button" disabled={state!=='saved'} className="ide-btn ide-btn-mint" onClick={openBuild}>Open copy in Build</button>
          <span>Build opens a copy of the source. Your page and input values stay here. Compilation may send the source to the compiler.</span>
        </div>
        <LocalProgram id={id} design={design} update={update} state={state} saves={saves} review={frozen} setReview={setFrozen} network={network}/>
        {changedSource && <details className="local-message"><summary>Compare with your last Build copy</summary>
          <pre>{sourceLanguages[draftFromBuild.language]}{'\n'}{draftFromBuild.source}</pre>
          <button type="button" className="ide-btn" onClick={()=>replace('program',{program:{...program,...draftFromBuild}})}>Use Build source</button>
        </details>}
        <IdeEditor path={'program.'+({silverscript:'sil',argent:'arg',script:'asm'}[program.language])} value={program.source}
          states={editorStates} onChange={source=>update({program:{...program,source}})}/>
      </>}
    </Suspense>
  </>;
}
