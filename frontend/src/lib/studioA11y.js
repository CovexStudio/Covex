// Names for the few editor controls that the page builder library renders without
// one (its zoom select, colour text inputs added later by fields). Runs on the
// Studio root and keeps up as panels open and close. Only adds aria-label where
// none exists; never renames a control that already has a name.

const RULES = [
  { match: (el) => el.tagName === 'SELECT' && /zoomSelect/i.test(String(el.className || '')), name: 'Preview zoom' },
  { match: (el) => el.tagName === 'SELECT' && /viewport/i.test(String(el.className || '')), name: 'Preview width' },
];

function hasName(el) {
  if (el.getAttribute('aria-label') || el.getAttribute('aria-labelledby')) return true;
  if (el.labels && el.labels.length) return true;
  return false;
}

export function labelStudioChrome(root) {
  if (!root || typeof root.querySelectorAll !== 'function') return 0;
  let named = 0;
  root.querySelectorAll('select, input:not([type=hidden]), textarea, button').forEach((el) => {
    if (hasName(el)) return;
    for (const rule of RULES) {
      if (rule.match(el)) { el.setAttribute('aria-label', rule.name); named += 1; return; }
    }
  });
  return named;
}

export function watchStudioChrome(root) {
  if (!root || typeof MutationObserver !== 'function') return () => {};
  labelStudioChrome(root);
  let queued = false;
  const mo = new MutationObserver(() => {
    if (queued) return;
    queued = true;
    setTimeout(() => { queued = false; labelStudioChrome(root); }, 50);
  });
  mo.observe(root, { childList: true, subtree: true });
  return () => mo.disconnect();
}

// Studio drawers that a deep link may open: /covenant/<id>/studio?panel=<id>
export const STUDIO_PANELS = Object.freeze(['preview', 'locks', 'command', 'settings', 'more', 'help', 'tokens', 'themes', 'code', 'smart', 'tools']);

export function panelFromSearch(search) {
  const p = new URLSearchParams(search || '').get('panel');
  return p && STUDIO_PANELS.includes(p) ? p : null;
}

export function searchWithPanel(search, panel) {
  const params = new URLSearchParams(search || '');
  if (panel && STUDIO_PANELS.includes(panel)) params.set('panel', panel);
  else params.delete('panel');
  const next = params.toString();
  return next ? `?${next}` : '';
}
