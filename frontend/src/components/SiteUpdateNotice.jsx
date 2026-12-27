import { useState, useSyncExternalStore } from 'react';
import { siteNeedsReload, watchSiteUpdates } from '../lib/siteUpdate.js';

export default function SiteUpdateNotice() {
  const stale = useSyncExternalStore(watchSiteUpdates,siteNeedsReload,()=>false);
  const [expanded,setExpanded] = useState(true);
  if (!stale) return null;
  return <aside aria-label="Site update" className="fixed bottom-3 right-3 z-50 max-w-[min(26rem,calc(100vw-1.5rem))] overflow-auto max-h-[60dvh] rounded-2xl border border-[#49eacb]/40 bg-[#0c1118] px-4 py-2 text-sm text-white shadow-xl">
    <button type="button" className="min-h-11 font-bold text-[#49eacb]" aria-expanded={expanded}
      onClick={()=>setExpanded(value=>!value)}>{expanded ? 'Covex update · Minimize' : 'Update required · Show steps'}</button>
    {expanded && <div>
      <p role="status">New wallet requests are paused. Save your work and check any pending transfer in your wallet before reloading. Keep the transaction ID. If this notice returns, save any other open Covex projects, then close all Covex tabs and reopen the site.</p>
      <button type="button" className="mt-2 mb-1 min-h-11 rounded-xl bg-[#49eacb] px-4 font-bold text-[#071612]" onClick={()=>window.location.reload()}>Reload Covex</button>
    </div>}
  </aside>;
}
