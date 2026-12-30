// studioWorkspace.js. Layout and tool grouping for the Studio workspace.
export const PHONE_QUERY = '(max-width: 599px)';
export const COMPACT_QUERY = '(max-width: 1179px)';

export function shellOf(width) {
  if (width < 600) return 'phone';
  if (width < 900) return 'tablet';
  if (width < 1180) return 'compact';
  return 'desktop';
}

const canvasKey = (cid) => 'covex:studio-canvas-open:' + String(cid || 'new').slice(0, 64);
/** The canvas reopens only when the creator left it open for this covenant. */
export function canvasWasOpen(cid, store = globalThis.localStorage) {
  try { return store.getItem(canvasKey(cid)) === '1'; } catch { return false; }
}
export function rememberCanvasOpen(cid, open, store = globalThis.localStorage) {
  try { if (open) store.setItem(canvasKey(cid), '1'); else store.removeItem(canvasKey(cid)); } catch { /* Session only. */ }
}

export const DESIGN_TABS = [['colour', 'Colour'], ['type', 'Type'], ['media', 'Media'], ['shape', 'Shape'], ['data', 'Data']];
// Older tool ids open the matching section of the Design inspector.
export const DESIGN_OF = { look: 'colour', style: 'colour', design: 'colour', assets: 'media', data: 'data' };
export const COVENANT_TABS = [['covenant', 'Overview'], ['inspect', 'Inspector'], ['tx', 'Transactions'], ['sim', 'Simulate'], ['steps', 'Steps'], ['parts', 'Parts'], ['sdk', 'SDK']];
export const FILE_TABS = [['files', 'Files'], ['pages', 'Pages'], ['search', 'Search']];

export function groupOf(activity) {
  if (activity === 'canvas' || DESIGN_OF[activity]) return 'design';
  if (COVENANT_TABS.some(([id]) => id === activity)) return 'covenant';
  if (FILE_TABS.some(([id]) => id === activity)) return 'files';
  return activity;
}

export const RAIL = [
  [['files', 'Files'], ['search', 'Search'], ['pages', 'Pages']],
  [['look', 'Design'], ['canvas', 'Canvas']],
  [['covenant', 'Covenant']],
  [['versions', 'Versions'], ['publish', 'Publish']],
];
export function railOn(id, activity) {
  if (id === 'look') return !!DESIGN_OF[activity];
  if (id === 'covenant') return groupOf(activity) === 'covenant';
  return id === activity;
}

export const MODES = [['files', 'Files'], ['code', 'Code'], ['design', 'Design'], ['preview', 'Preview'], ['console', 'Terminal']];
export function modeOf(mTab, activity) {
  if (mTab !== 'side') return mTab;
  const g = groupOf(activity);
  return g === 'design' ? 'design' : g === 'files' ? 'files' : '';
}
