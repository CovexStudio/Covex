import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { exportDesign, loadDesign, removeDesign } from '../../lib/platform/studioDraftProject.js';
import { kitKey } from './ideCanvasFx.js';
import { pendingChain } from '../../wallet/core/pendingChain.js';
import { hasTabEdits } from './tabEdits.js';
import { download } from './ideCanvasExport.js';

export default function RemoveLocalDesign({item,onCancel,onRemoved}) {
  const dialog=useRef(null);
  const [record,setRecord]=useState(null);
  const [error,warn]=useState('');
  const [busy,setBusy]=useState(false);
  const [accepted,confirm]=useState(false);
  const [uncertain]=useState(()=>{
    try { return pendingChain.unresolved().length>0; }
    catch { return true; }
  });
  useEffect(()=>{
    const modal=dialog.current;
    let active=true;
    modal.showModal();
    loadDesign(item.id).then(value=>{
      if(!active)return;
      if(hasTabEdits(item.id)) {
        warn('This tab has unsaved edits. Reopen this project to save them or make a copy before removing it.');
      } else if(value?.id!==item.id || value.revision!==item.revision || (value.review && !/^[a-f0-9]{64}$/.test(value.review.id))) {
        warn('This project changed. Reopen it before removing this copy.');
      } else setRecord(value);
    }).catch(()=>{if(active)warn('Cannot read this project. Check your browser storage.');});
    return ()=>{active=false;modal.close();};
  },[item]);
  function save() {
    try {
      download('studio-project.json',exportDesign(record.design),'application/json');
      warn('');
    } catch (reason) { warn(reason.message); }
  }
  async function remove() {
    if(!record || !accepted || busy)return;
    setBusy(true);
    try {
      await removeDesign(item.id,record.revision,record.review?.id ?? null);
      let note='';
      try { localStorage.removeItem(kitKey(item.id)); }
      catch { note='Project removed. Browser storage blocked removal of the local brand kit.'; }
      onRemoved(item.id,note);
    } catch(reason) {
      warn(reason.message);
      confirm(false);
      setBusy(false);
    }
  }
  return <dialog ref={dialog} className="project-dialog local-dialog local-delete" aria-label="Remove local project"
    onCancel={e=>{e.preventDefault();if(!busy)onCancel();}}>
    <h2>Remove <bdi>{item.name || 'Untitled design'}</bdi>?</h2>
    <p>Saved {new Date(item.modified).toLocaleString()} · {item.id.slice(-8)}</p>
    <p>This removes the design, its previous version and this project’s brand kit from this browser. Published pages, Build drafts, receipts and on-chain records stay unchanged. Keep your recovery files separately.</p>
      {uncertain&&<p role="alert">This browser may have unresolved payments. Check the original transaction and save your recovery files before removing a design.</p>}
    {record?.review&&<p>Keep a copy of the original review. Your <Link to={'/build?draft='+record.review.id}>Build record</Link> is separate from this project.</p>}
    <div className="local-actions">
      <button type="button" className="local-secondary" disabled={!record||busy} onClick={save}>Export first</button>
    </div>
    <label className="local-confirm">
      <input type="checkbox" checked={accepted} disabled={!record||busy} onChange={e=>confirm(e.target.checked)}/>
      I understand this copy can’t be restored here.
    </label>
    {error&&<p role="alert">{error}</p>}
    <div className="local-actions">
      <button type="button" autoFocus className="local-secondary" disabled={busy} onClick={onCancel}>Cancel</button>
      <button type="button" className="local-secondary" disabled={!record||!accepted||busy} onClick={remove}>Remove this copy</button>
    </div>
  </dialog>;
}
