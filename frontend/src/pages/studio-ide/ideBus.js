import { useEffect } from 'react';

const pending = {};
const EVT = 'covex-ide-pick';

export function pickTool(area, tool) {
  pending[area] = tool;
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(EVT, { detail: { area, tool } }));
}

export function usePick(area, set) {
  useEffect(() => {
    if (pending[area]) { set(pending[area]); delete pending[area]; }
    const on = (e) => { if (e.detail?.area === area) { set(e.detail.tool); delete pending[area]; } };
    window.addEventListener(EVT, on);
    return () => window.removeEventListener(EVT, on);
  }, [area, set]);
}
