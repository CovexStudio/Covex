import { createContext } from 'react';

export const DetailsPlacement = createContext(null);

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
