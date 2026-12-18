// One word of each page title and section subtitle stays Kaspa green.
// Headings that already carry a green word are left alone. Event-card names,
// the studio canvas, and code stay as the page wrote them.

const ACCENT = 'text-kaspa-green light:text-teal-700';
const ALREADY = '.text-kaspa-green, .text-teal-700, .covex-community-cta-kaspa, [class*="49eacb"], [class*="kaspa-green"]';
// These surfaces replace individual text nodes as the selected rule, request or
// account changes. Wrapping a React-owned text node breaks later insertions.
const SKIP = 'nav, footer, pre, code, .silver-code, .covex-studio, #build-desk, .logic-studio, .activity-center, .psrc, dialog, [role="dialog"], [data-puck], #explorer-results, [data-event-face], [contenteditable="true"], .site-header';

const READING = '.cx-about, .cx-readme, .cx-paper, .cx-kaspa, .cx-doc';

export function lastWordParts(value) {
  const text = String(value ?? '');
  const match = text.match(/^(.*?)(\S+)(\s*)$/);
  if (!match) return null;
  const [, head, token, endSpace] = match;
  const split = token.match(/^([^.,!?;:]+)([.,!?;:]*)$/);
  const word = split ? split[1] : token;
  const punct = split ? split[2] : '';
  if (!word) return null;
  return { head, word, tail: `${punct}${endSpace}` };
}

function alreadyMinted(el) {
  if (el.hasAttribute('data-title-plain')) return true;
  if (el.classList.contains('text-kaspa-green') || el.classList.contains('text-teal-700')) return true;
  if (el.className && typeof el.className === 'string' && (el.className.includes('kaspa-green') || el.className.includes('49eacb'))) return true;
  return Boolean(el.querySelector(ALREADY));
}

export function accentHeading(el) {
  if (!el || el.nodeType !== 1) return false;
  if (el.closest(SKIP)) return false;
  if (alreadyMinted(el)) return false;
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let last = null;
  let node = walker.nextNode();
  while (node) {
    const parent = node.parentElement;
    const inCode = parent && parent.closest('pre, code, .silver-code');
    if (!inCode && node.nodeValue && /\S/.test(node.nodeValue)) last = node;
    node = walker.nextNode();
  }
  if (!last) return false;
  const parts = lastWordParts(last.nodeValue);
  if (!parts) return false;
  const span = document.createElement('span');
  span.className = ACCENT;
  span.dataset.mintWord = '1';
  span.textContent = parts.word;
  const frag = document.createDocumentFragment();
  if (parts.head) frag.append(document.createTextNode(parts.head));
  frag.append(span);
  if (parts.tail) frag.append(document.createTextNode(parts.tail));
  last.parentNode.replaceChild(frag, last);
  return true;
}

export function accentTitles(root) {
  if (!root || !root.querySelectorAll) return 0;
  const heads = root.querySelectorAll('h1, h2, h3');
  let changed = 0;
  heads.forEach((el) => {
    // Reading pages keep one green word per page and section title. Item titles stay plain.
    if (el.tagName === 'H3' && el.closest(READING)) return;
    if (accentHeading(el)) changed += 1;
  });
  return changed;
}
