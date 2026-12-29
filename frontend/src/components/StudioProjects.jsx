import { useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useWallet } from './WalletContext';
import { visibleDesign, watchDesignChange } from '../lib/studioPresence.js';
import { empty, StudioProjects } from './studioProjectContext.js';

const none = {saved:[], published:[]};

function useLocalPresence(account) {
  const [present, set] = useState(null);
  useEffect(() => {
    let generation = 0;
    const update = () => {
      const current = ++generation;
      visibleDesign(account).catch(() => false).then(found => {
        if (current === generation) set(found ? account : null);
      });
    };
    const stop = watchDesignChange(update);
    window.addEventListener('covex:studio-edits',update);
    update();
    return () => {
      generation++;
      window.removeEventListener('covex:studio-edits',update);
      stop();
    };
  }, [account]);
  return present === account;
}

export function StudioProjectsProvider({children}) {
  const {address,appNetwork,network,networkMismatch,activeWalletId} = useWallet();
  const {pathname} = useLocation();
  // A new connection gets a fresh identity, including after A → B → A.
  const account = useMemo(() => ({address,appNetwork,network,networkMismatch,activeWalletId}),
    [address,appNetwork,network,networkMismatch,activeWalletId]);
  const local = useLocalPresence(account);
  const [state,set] = useState(null);
  const [refresh,tick] = useState(0);
  useEffect(() => {
    if (!account.address || account.networkMismatch) return;
    let active = true, controller, timer;
    function retry() { tick(n => n+1); }
    function changed() { set(previous => previous && {...previous}); }
    function projects() {
      // Compilation changes a local buffer. It should never cause an owner
      // request, or turn the header on before a real project exists.
      if (/^\/build\/?$/i.test(window.location.pathname)) changed();
      else retry();
    }
    function storage(e) {
      if (!e.key || e.key === 'covex:studio-session') retry();
      else if (e.key === 'covex:my-covenants') changed();
    }
    function pause() { clearTimeout(timer); controller?.abort(); }
    function resume() { if (!document.hidden) retry(); }

    // Only a connected creator can have an owner roster. Never open a
    // session, query a provider or download a project's files from a header.
    import('../pages/studio-ide/library.js').then(async api => {
      if (!active) return;
      const owner = api.connectedOwner(account);
      if (!owner) return;
      set({api,account,owner,remote:none,status:'checking',retry});
      if (document.hidden) return;
      controller = new AbortController();
      timer = setTimeout(() => controller.abort(),12000);
      const remote = await api.remoteRows(owner,controller.signal);
      clearTimeout(timer);
      if (!active) return;
      set({api,account,owner,remote,status:remote.error?'error':'ready',retry});
      if (remote.saved.length && remote.recheckAt) {
        timer = setTimeout(retry,Math.min(2147483647,Math.max(1,remote.recheckAt-Date.now())));
      }
    }).catch(() => {
      if (active) set({account,remote:none,status:'error',retry});
    });
    window.addEventListener('covex:source-updated',changed);
    window.addEventListener('covex:studio-projects',projects);
    window.addEventListener('storage',storage);
    window.addEventListener('covex:studio-session-changed',retry);
    window.addEventListener('online',retry);
    window.addEventListener('pagehide',pause);
    document.addEventListener('visibilitychange',resume);
    return () => {
      active = false;
      pause();
      window.removeEventListener('covex:source-updated',changed);
      window.removeEventListener('covex:studio-projects',projects);
      window.removeEventListener('storage',storage);
      window.removeEventListener('covex:studio-session-changed',retry);
      window.removeEventListener('online',retry);
      window.removeEventListener('pagehide',pause);
      document.removeEventListener('visibilitychange',resume);
    };
  }, [account,refresh]);

  const current = useMemo(() => {
    if (state?.account !== account) return {...empty,eligible:local};
    const {api,owner,remote,status,retry} = state;
    // Keep names, drafts and compiled buffers confined to the picker.
    const rows = /^\/studio\/?$/i.test(pathname) && api ? api.localRows(owner,appNetwork,remote) : [];
    const eligible = local || !!api?.creatorPresence(owner,appNetwork,remote);
    return {rows,eligible,status,retry};
  }, [account,appNetwork,pathname,local,state]);
  return <StudioProjects.Provider value={current}>{children}</StudioProjects.Provider>;
}
