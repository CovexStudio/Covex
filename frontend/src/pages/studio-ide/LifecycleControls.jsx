import { useEffect, useRef, useState } from 'react';
import { readScreen, SCENES, setScreen } from './ideLifecycle.js';
import './ideLifecycle.css';

function EditScreen({ html, scene, save, close }) {
  const [data, setData] = useState(() => readScreen(html, scene));
  const [original] = useState(html);
  const dialog = useRef(null);
  useEffect(() => {
    const node = dialog.current;
    node?.showModal();
    return () => node?.close();
  }, []);

  const apply = next => { save(setScreen(html, scene, next)); close(); };
  return (
    <dialog ref={dialog} aria-labelledby="ide-screen-title" className="ide-screen-dialog" onKeyDown={e => e.stopPropagation()} onCancel={close}>
      <div className="ide-scene-bar">
        <h2 className="ide-grow" id="ide-screen-title">{SCENES[scene][0]} screen</h2>
        <button type="button" className="ide-btn" onClick={close}>Cancel</button>
      </div>
      {data.conflict || html !== original ? <p role="alert">This screen changed. Check index.html before editing.</p> : (
      <form className="ide-screen-form" onSubmit={e => { e.preventDefault(); apply(data); }}>
      <label>Heading<input className="ide-input" required maxLength={100} value={data.title} onChange={e => setData({ ...data, title: e.target.value })} /></label>
      <label>Message<textarea className="ide-input" rows={3} maxLength={420} value={data.message} onChange={e => setData({ ...data, message: e.target.value })} /></label>
      <label>Accent<select className="ide-input" value={data.tone} onChange={e => setData({ ...data, tone: e.target.value })}>
        <option value="mint">Mint</option><option value="neutral">Neutral</option><option value="amber">Amber</option>
      </select></label>
      <p>Saving adds an inactive section to index.html. Check the real state in your page code before showing it. No transaction or rule changes.</p>
      <div className="ide-row">
        <button type="submit" className="ide-btn ide-btn-mint" disabled={!data.title.trim()}>Save screen</button>
        {data.saved && <button type="button" className="ide-btn" onClick={() => apply(null)}>Remove section</button>}
      </div>
      </form>
      )}
    </dialog>
  );
}

export default function LifecycleControls({ scene, setScene, html, save }) {
  const [editing, setEditing] = useState(false);
  return (
    <div className="ide-scenes">
      <div className="ide-scene-bar">
        <label htmlFor="ide-scene">Screen</label>
        <select id="ide-scene" className="ide-input" value={scene} onChange={e => { setEditing(false); setScene(e.target.value); }}>
          <option value="">Normal preview</option>
          {Object.entries(SCENES).map(([id, [label]]) => <option key={id} value={id}>{label}</option>)}
        </select>
        {scene && <button type="button" aria-haspopup="dialog" className="ide-btn" onClick={() => setEditing(!editing)}>Edit screen</button>}
      </div>
      {scene && <p role="status">Design preview only. Scripts are off and live data is unavailable.</p>}
      {scene && editing && <EditScreen html={html} scene={scene} save={save} close={() => setEditing(false)} />}
    </div>
  );
}
