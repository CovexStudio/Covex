import { createContext, createElement, useCallback, useContext, useMemo, useState } from 'react';

const HostedSiteChromeContext = createContext({
  hosted: false,
  settled: false,
  setHostedSite: () => {},
  siteDetails: null,
  setSiteDetails: () => {},
  pageChrome: false,
  setPageChrome: () => {},
});

export function HostedSiteChromeProvider({ children }) {
  const [hosted, setHosted] = useState(false);
  const [settled, setSettled] = useState(false);
  const [siteDetails, setSiteDetails] = useState(null);
  // A /covenant/:id link that has no covenant to show ("Covenant not found")
  // gets the normal Covex nav bar and footer instead of the event chrome.
  const [pageChrome, setPageChrome] = useState(false);
  const setHostedSite = useCallback((next) => {
    setHosted(!!next);
    setSettled(true);
  }, []);
  const resetHostedSite = useCallback(() => {
    setHosted(false);
    setSettled(false);
    setSiteDetails(null);
  }, []);
  const value = useMemo(
    () => ({ hosted, settled, setHostedSite, resetHostedSite, siteDetails, setSiteDetails, pageChrome, setPageChrome }),
    [hosted, settled, setHostedSite, resetHostedSite, siteDetails, pageChrome],
  );
  return createElement(HostedSiteChromeContext.Provider, { value }, children);
}

export function useHostedSiteChrome() {
  return useContext(HostedSiteChromeContext);
}

export function covenantPublicSitePath(pathname) {
  const path = String(pathname || '').split('?')[0].split('#')[0];
  const bare = path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
  return /^\/covenant\/[^/]+$/.test(bare);
}

export function covenantHasCustomSurface(covenant) {
  if (!covenant) return false;
  const hasPuck = covenant?.custom_ui_config?.puck_data?.content?.length > 0;
  const hasCreatorUI = covenant?.custom_ui_source === 'creator'
    && typeof covenant?.custom_ui_html === 'string'
    && covenant.custom_ui_html.length > 10;
  const chosen = covenant?.custom_ui_config?.surface;
  if (chosen === 'code' && hasCreatorUI) return true;
  if (chosen === 'puck' && hasPuck) return true;
  if (hasPuck) return true;
  return !!hasCreatorUI;
}
