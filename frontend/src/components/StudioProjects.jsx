import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useWallet } from './WalletContext';

import { empty, StudioProjects } from './studioProjectContext.js';

export function StudioProjectsProvider({children}) {
  const {address,appNetwork,network,networkMismatch,activeWalletId}=useWallet();
  const {pathname}=useLocation();
  const scope=address && !networkMismatch ? JSON.stringify([address,appNetwork,network,activeWalletId]) : '';
  const [state,set]=useState(empty);
  const latest=useRef(null);
  const [refresh,tick]=useState(0);
  useEffect(()=>{
    if(!scope){latest.current=null;return;}
    let active=true,controller,timer,remote={saved:[],published:[]};
    const retry=()=>{latest.current=null;tick(n=>n+1);};
    let readLocal=()=>{};
    const local=()=>readLocal();
    const storage=e=>{ if(!e.key || ['covex:my-covenants','covex:studio-session'].includes(e.key)) retry(); };
    const pause=()=>{clearTimeout(timer);controller?.abort();};
    const resume=()=>{if(!document.hidden)retry();};
    const cache='covex.studio.exists.'+scope;
    import('../pages/studio-ide/library.js').then(async api=>{
      if(!active)return;
      const owner=api.connectedOwner({address,appNetwork,network,networkMismatch});
      if(!owner){set(empty);return;}
      const render=status=>{
        if(!active)return;
        const rows=api.localRows(owner,appNetwork,remote);
        let hint=false;
        try {
          if(status==='ready') {
            if(rows.some(r=>r.event || r.kind==='Saved workspace')) sessionStorage.setItem(cache,String(Date.now()));
            else sessionStorage.removeItem(cache);
          }
          hint=status!=='ready' && Date.now()-Number(sessionStorage.getItem(cache))<300000;
        }catch { /* The cache only avoids flashing navigation during revalidation. */ }
        set(previous=>{
          const retained=status!=='ready' && previous.scope===scope && previous.rows.some(r=>r.event);
          return {scope,rows:retained ? [...rows,...previous.rows.filter(r=>r.event&&!rows.some(x=>x.id===r.id))] : rows,
            eligible:rows.length>0 || hint || retained,status,retry};
        });
      };
      let status='checking';
      readLocal=()=>render(status);
      const cached=latest.current;
      if(cached?.scope===scope && !cached.remote.saved.length && Date.now()-cached.at<15000 && pathname!=='/studio'){
        remote=cached.remote;
        status='ready';
        render(status);
        return;
      }
      render('checking');
      if (document.hidden) return;
      controller=new AbortController();
      timer=setTimeout(()=>controller.abort(),12000);
      remote=await api.remoteRows(owner,controller.signal);
      clearTimeout(timer);
      status=remote.error?'error':'ready';
      if(active && !remote.error) latest.current={scope,at:Date.now(),remote};
      render(status);
    }).catch(()=>{if(active)set({scope,...empty,status:'error',retry});});
    window.addEventListener('covex:source-updated',local);
    window.addEventListener('storage',storage);
    window.addEventListener('online',retry);
    window.addEventListener('covex:studio-projects',retry);
    window.addEventListener('pagehide',pause);
    document.addEventListener('visibilitychange',resume);
    return ()=>{
      active=false;
      pause();
      window.removeEventListener('pagehide',pause);
      window.removeEventListener('covex:source-updated',local);
      window.removeEventListener('storage',storage);
      window.removeEventListener('online',retry);
      window.removeEventListener('covex:studio-projects',retry);
      document.removeEventListener('visibilitychange',resume);
    };
  },[scope,address,appNetwork,network,networkMismatch,pathname,refresh]);
  const current=scope && state.scope===scope ? state : empty;
  return <StudioProjects.Provider value={current}>{children}</StudioProjects.Provider>;
}
