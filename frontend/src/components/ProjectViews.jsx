import { useRef, useState, useEffect, useLayoutEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import { initialPages, importBundle, exportBundle, maxBundle, newLocalId, applicationKey, saveApplication } from '../lib/studioBundle.js';
import { bindPathRecovery } from '../lib/pathRecovery.js';
import { WorkspaceBar } from './WorkspaceBar.jsx';
function restore(key, p) {
  try {
    const saved = sessionStorage.getItem(key);
    if (saved) {
      const current = importBundle(saved, p.network);
      if (exportBundle(p, current.pages) === saved) return current.pages;
    }
  } catch { /* Leave a damaged or previous draft alone. */ }
  return initialPages(p);
}

export default function ProjectViews({ inert, pendingCode, saveRequest, project, network, workspace, mode, testing, onLoad, onCode, onLogic, onTest, onTryPath }) {
  const [query, setQuery] = useSearchParams();
  const [id] = useState(() => query.get('project') || newLocalId());
  const key = applicationKey(network, id);
  const [pages, setPages] = useState(() => restore(key, project));
  const [message, setMessage] = useState('');
  const [failedSave, setFailedSave] = useState(false);
  const file = useRef(null);
  const at = useRef(null);
  const latest = useRef({});
  useLayoutEffect(() => { latest.current = { project, pages }; }, [project, pages]);
  const active = testing ? 'Test' : mode === 'Advanced' ? 'Code' : 'Logic';
  useEffect(() => {
    if (workspace || (!saveRequest && !query.has('project'))) return;
    try {
      saveApplication(network, id, exportBundle(project, pages));
      if (!query.has('project')) {
        const next = new URLSearchParams(query);
        if(!bindPathRecovery(project,query.get('start')||'',id))
          queueMicrotask(() => {
            if (latest.current.project === project) setMessage('Code edits could not move to this project. Reopen the original draft in this tab.');
          });
        next.set('project', id);
        setQuery(next, {replace:true,preventScrollReset:true});
      }
      queueMicrotask(() => { if (latest.current.project === project && latest.current.pages === pages) setFailedSave(false); });
    } catch {
      queueMicrotask(() => { if (latest.current.project === project && latest.current.pages === pages) setFailedSave(true); });
    }
  }, [saveRequest, pages, project, network, id, workspace, query, setQuery]);

  function select(name, i) {
    setMessage('');
    const menu = at.current?.querySelector('details');
    if (menu) menu.open = false;
    if (name === 'Code') onCode();
    if (name === 'Logic') onLogic();
    if (name === 'Test') {
      if (Number.isInteger(i)) onTryPath(i);
      else onTest();
    }
  }
  async function open(e) {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    const before = latest.current;
    try {
      if (f.size > maxBundle) throw new Error('Choose a public application up to 800 KB.');
      const next = importBundle(await f.text(), network);
      if (latest.current.project !== before.project || latest.current.pages !== before.pages)
        throw new Error('The project changed. Select the file again.');
      if (!window.confirm('Replace the current rules and page designs with “' + next.project.name + '”? Export the current application first to keep a copy.')) return;
      if (workspace) throw new Error('Open the application from Studio to keep this script copy separate.');
      onLoad(next.project);

      setPages(next.pages);


      select('Logic');
      setMessage('Project opened. Any saved layout is preserved for export.');
    } catch (error) { setMessage(error.message); }
  }
  function download() {
    try {
      const text = exportBundle(project, pages);
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([text], {type:'application/json'}));
      link.download = 'covex.application.json';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 5000);
      setMessage('Public rules and page designs exported. Keep signing material separate.');
    } catch (e) { setMessage(e.message); }
    at.current.querySelector('details').open = false;
  }
  return <div className="cv-project-views" inert={inert} ref={at}>
    <WorkspaceBar active={active} select={select}>
      {!workspace && <button type="button" onClick={() => file.current.click()}>Open application</button>}
      <button type="button" onClick={download}>Export application</button>
    </WorkspaceBar>
    {pendingCode&&<div className="ls-feedback" role="status">
      These views use the applied rules. Your Code edits are separate.
      <button onClick={()=>select('Code')}>Resume edits</button>
    </div>}
    <input hidden ref={file} type="file" accept=".json,application/json" aria-label="Open application file" onChange={open}/>
    {message && <div className="cv-project-problem" role="status">{message}</div>}
    {failedSave&&<p role="alert">This project could not be saved in the tab. Export to keep your changes.</p>}
  </div>;
}
