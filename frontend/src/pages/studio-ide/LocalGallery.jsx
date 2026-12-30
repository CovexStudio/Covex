import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { archiveLimit, blankDesign, importDesign, localDesigns, createLocalDesign, projectLink } from '../../lib/platform/studioDraftProject.js';
import { useWallet } from '../../components/WalletContext.jsx';
import { draftList, draftViewer, useDraftVisibility } from '../../lib/draftVisibility.js';
import { pendingProjects, watchTabEdits } from './tabEdits.js';
import { watchDesignChange } from '../../lib/studioPresence.js';
import RemoveLocalDesign from './RemoveLocalDesign.jsx';
import './localStudio.css';

export default function LocalGallery({ empty }) {
  const navigate = useNavigate();
  const {state} = useLocation();
  const [params] = useSearchParams();
  const [removing,select]=useState(null);
  const start=useRef(null);
  const importButton=useRef(null);
  const removeTrigger=useRef(null);
  const returnFocus=useRef(null);
  const [pending,setPending] = useState(pendingProjects);
  const [saved, setRows] = useState([]);
  const viewer=draftViewer(useWallet());
  useDraftVisibility();
  // Apply the same draft visibility rules to recovery links. Avoid exposing
  // a project's unsaved name or files in the gallery or its storage index.
  const dirty = new Set(pending.map(item=>item.id));
  const listed=draftList('design',[...pending,...saved.filter(item=>!dirty.has(item.id))],viewer);
  const rows=listed??[];
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const dialog = useRef(null);
  const [requested, setMode] = useState('');
  const fromLink = params.has('new') ? 'new' : params.has('import') ? 'import' : '';
  useEffect(() => {
    let current = true;
    const update = () => localDesigns().then(all => { if (current) setRows(all); })
      .catch(() => { if (current) setError('Project storage is unavailable. Check your browser settings.'); });
    update();
    const unsubscribe = watchDesignChange(update);
    const stop=watchTabEdits(()=>{setPending(pendingProjects());update();});
    return () => { current = false; stop(); unsubscribe(); };
  }, []);
  const mode = requested || fromLink;
  // Restore focus with the closing render. A later animation frame can undo
  // the user's next Tab or direct their next Space to a different button.
  useLayoutEffect(() => {
    const target = returnFocus.current;
    returnFocus.current = null;
    if (!target || mode || removing) return;
    const button = target.isConnected ? target : start.current;
    // The deleted row can be far below the fallback action in a long library.
    if (button && document.activeElement !== button) button.focus();
  }, [mode, removing]);
  useEffect(() => {
    if (!mode) return;
    const d = dialog.current;
    d.showModal();
    return () => d.close();
  }, [mode]);

  async function create(e) {
    e.preventDefault();
    if (busy) return;
    const data = new FormData(e.currentTarget);
    setBusy(true);
    setError('');
    try {
      let design;
      if (mode === 'new') design = blankDesign(data.get('name'));
      else {
        const file = data.get('file');
        if (!file?.size || file.size > archiveLimit) throw Error('Choose a Studio project up to 24 MiB.');
        design = importDesign(new TextDecoder('utf-8', {fatal:true}).decode(await file.arrayBuffer()));
      }
      const path = await createLocalDesign(design);
      navigate(path, {replace:!!fromLink});
    } catch (reason) {
      setError(reason.name === 'QuotaExceededError' ? 'Storage is full. Existing projects are unchanged.' : reason.message);
    } finally { setBusy(false); }
  }
  function cancel() {
    if (!fromLink) returnFocus.current = (mode === 'new' ? start : importButton).current;
    setMode('');
    setError('');
    if (fromLink && state?.fromHome === true) navigate(-1);
    else if (fromLink) navigate('/studio?pick=1', {replace:true});
  }
  const first = empty && !rows.length;
  return <>
    <div className={first ? 'library-empty library-gate local-start' : 'local-start local-compact'}>
      <div className="library-empty-copy">
        {first && <div className="library-intro">
          <h2>Design your event page</h2>
          <p>Open a funded covenant by ID to work on its page. To publish, verify the funding output and approve the page with the owner’s wallet.</p>
          <Link className="open-work" to="/build">Build a covenant</Link>
        </div>}
        <div className="draft-entry">
          {first && <>
            <h3>Local drafts</h3>
            <p>Design and test before funding. Drafts stay in this browser.</p>
          </>}
          <div className="local-actions">
            <button ref={start} type="button" className="local-secondary" onClick={()=>setMode('new')}>New draft</button>
            <button ref={importButton} type="button" className="local-secondary" onClick={()=>setMode('import')}>Import project</button>
            {!first && <Link to="/build">Build a covenant</Link>}
          </div>
        </div>
      </div>
    </div>
    {!mode && error && <p role="alert">{error}</p>}
    {!mode && !error && !listed && <p role="alert">Cannot read draft visibility settings. Check your browser storage.</p>}
    {!!rows.length && <section className="local-list" aria-label="Local projects">
      <h2>In this browser</h2>
      {rows.map(item => <div key={item.id} className="local-item">
      <Link to={projectLink(item.id)}>
        {item.inTab ? <><span>Resume unsaved project</span><small>In this tab · {item.id.slice(-8)}</small></> : <>
          <span dir="auto">{item.name || 'Untitled design'}</span>
          <small>{new Date(item.modified).toLocaleString()} · {item.id.slice(-8)}</small>
        </>}
      </Link>
      {!item.inTab && <button type="button" aria-label={'Remove '+(item.name || 'Untitled design')+' · '+item.id.slice(-8)} onClick={e=>{removeTrigger.current=e.currentTarget;select(item);}}>Remove</button>}
      </div>)}
    </section>}
    {removing&&rows.some(item=>item.id===removing.id)&&<RemoveLocalDesign item={removing} onCancel={()=>{
      returnFocus.current = removeTrigger.current;
      select(null);
    }} onRemoved={(id,note)=>{
      if(note)setError(note);
      setRows(old=>old.filter(row=>row.id!==id));
      returnFocus.current = start.current;
      select(null);
    }}/>}
    {mode && <dialog ref={dialog} className="project-dialog local-dialog" aria-label={mode==='new'?'New project':'Import project'}
      onCancel={e=>{ e.preventDefault(); if (!busy) cancel(); }}>
      <h2>{mode==='new'?'New draft':'Import a local copy'}</h2>
      <form onSubmit={create}>
        {mode==='new' ? <label>Project name<input autoFocus name="name" maxLength={80} defaultValue="Untitled design" onFocus={e=>e.target.select()}/></label>
          : <label>Studio project (.json)<input autoFocus type="file" name="file" accept=".json" required /></label>}
        <p>{mode==='new'?'Design and test in this browser. Export a copy to use another device. Publishing requires a verified funded covenant.':'Import checks the saved contents. It does not verify the author. Scripts stay off and the original project is preserved.'}</p>
        {error && <p role="alert">{error}</p>}
        <div className="local-actions">
          <button type="submit" className="open-work" disabled={busy}>{mode==='new'?'Create project':'Import copy'}</button>
          <button type="button" onClick={cancel} disabled={busy}>Cancel</button>
        </div>
      </form>
    </dialog>}
  </>;
}
