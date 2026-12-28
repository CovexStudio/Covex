// A header or footer click used to change the address and leave the previous
// page on screen until the next file finished loading. These helpers decide
// which click should open a section now. They do not navigate.

export function barePath(value) {
  const raw = String(value || '');
  const cut = raw.split('?')[0].split('#')[0];
  if (cut.length > 1 && cut.endsWith('/')) return cut.slice(0, -1);
  return cut || '/';
}

const SECTION_LABELS = {
  '/': 'Explore',
  '/sandbox': 'Build',
  '/pricing': 'Pricing',
  '/about': 'About Covex',
  '/readme': 'How Covex works',
  '/kaspa': 'What is Kaspa',
  '/whitepaper': 'Whitepaper',
  '/opcodes': 'Opcodes',
  '/treasury': 'Placement payments',
  '/developers': 'Developer API',
  '/roadmap': 'Roadmap',
  '/recover': 'Recover funds',
  '/terms': 'Terms',
  '/privacy': 'Privacy',
  '/risk': 'Risk disclosure',
};

export function sectionOpeningLabel(path) {
  return SECTION_LABELS[barePath(path)] || 'this section';
}

// currentPath is the page still on screen. addressPath is the browser address,
// which a router link may already have changed before a bubble listener runs.
export function sectionOpenPath(event, currentPath, addressPath, origin) {
  if (!event || event.button !== 0) return '';
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return '';
  const target = event.target;
  const node = target && typeof target.closest === 'function' ? target.closest('a[href]') : null;
  if (!node || node.target === '_blank') return '';
  if (typeof node.hasAttribute === 'function' && node.hasAttribute('download')) return '';
  let url;
  try { url = new URL(node.href, origin); } catch { return ''; }
  if (!origin || url.origin !== origin) return '';
  const next = barePath(url.pathname);
  if (!next || next === barePath(currentPath)) return '';
  // preventDefault on its own is how a router link navigates. It is a cancel
  // only when the address stayed on the page that is still showing.
  if (event.defaultPrevented && barePath(addressPath) !== next) return '';
  return next;
}
