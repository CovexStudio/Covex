import { useState } from 'react';
import { Link } from 'react-router-dom';
import { listLocal } from '../../lib/vprogProject.js';

export default function VprogPicker({children}) {
  const [drafts,setDrafts] = useState([]);
  const [error,warn] = useState('');
  function refresh(e) {
    if (!e.currentTarget.open) return;
    try { setDrafts(listLocal()); warn(''); } catch { warn('Browser storage is unavailable. You can still import a file.'); }
  }
  return <div className="vp-choices">
    {children}
    <details onToggle={refresh}>
      <summary>Local vProg projects</summary>
      <p>Model application history with fictional credits. No wallet or funding is needed.</p>
      <div>
        <Link to="/studio?vprog=blank">Blank vProg</Link>
        <Link to="/studio?vprog=treasury">Community treasury</Link>
      </div>
      {error&&<p role="alert">{error}</p>}
      {drafts.length>0&&<div aria-label="Saved vProg drafts">{drafts.map(row=>
        <Link key={row.id} to={'/studio?vprog='+row.id}>{row.title}</Link>)}</div>}
    </details>
  </div>;
}
