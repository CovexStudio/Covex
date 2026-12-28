import { createContext } from 'react';

export const DetailsPlacement = createContext(null);

// A published view can render entirely from the creator's current version.
// Only report a local save when the editor actually has a local project.
export function studioSaveLabel({liveOnly, state, connected}) {
  if (liveOnly) return 'Viewing the published version';
  switch (state) {
    case 'local': return connected ? 'Saving' : 'Saved in this browser';
    case 'pending': return 'Editing';
    case 'saving': return 'Saving';
    case 'saved': return 'Saved';
    case 'error': return 'Not saved';
    default: return 'Save status unavailable';
  }
}

// Keep the priority of the preview branches in StudioIDE. Accept only flags
// and the revision number. Never display a private preview URL or file text.
export function studioPreviewLabel({scene, saved, revision, published, running, layout}) {
  if (scene) return 'Design scene';
  if (saved && Number.isSafeInteger(revision) && revision > 0) return 'Saved revision ' + revision;
  if (published) return 'Published event';
  if (running) return 'Local preview with scripts';
  if (!saved && layout) return 'Static layout with scripts off';
  return 'No preview loaded';
}

/** True when the address asks for Details: ?details, #details or an older ?tab=details link. */
export function wantsDetails(search = '', hash = '') {
  const q = new URLSearchParams(String(search || ''));
  const tab = q.get('tab');
  return q.has('details') || tab === 'details' || tab === 'terminal' || String(hash || '') === '#details';
}

/** The address with Details open or closed. Other parameters stay as they are. */
export function detailsHref(href, open) {
  const u = new URL(href);
  u.searchParams.delete('details');
  if (u.searchParams.get('tab') === 'details' || u.searchParams.get('tab') === 'terminal') u.searchParams.delete('tab');
  if (u.hash === '#details') u.hash = '';
  const rest = u.searchParams.toString();
  const q = open ? (rest ? `?${rest}&details` : '?details') : (rest ? `?${rest}` : '');
  return `${u.pathname}${q}${u.hash}`;
}
