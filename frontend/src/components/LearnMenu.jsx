import { useState, useEffect, useLayoutEffect, useRef } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { ChevronDown } from '../lib/icons.js';

// Desktop Docs list: one vertical column, right-aligned under the Docs trigger
// and shifted if needed so the panel stays on screen.
export const LEARN_ITEMS = [
  ['About Covex', '/about'],
  ['How Covex works', '/readme'],
  ['What is Kaspa', '/kaspa'],
  ['Whitepaper', '/whitepaper'],
  ['Opcodes', '/opcodes'],
  ['Placement payments', '/treasury'],
  ['Developer API', '/developers'],
  ['Roadmap', '/roadmap'],
  ['Recover funds', '/recover'],
  ['Offline tool', '/tool'],
  ['Terms', '/terms'],
  ['Privacy', '/privacy'],
  ['Risk disclosure', '/risk'],
];

export const EDGE = 16;

function boxWidth(el) {
  if (!el) return 0;
  const inner = (typeof el.querySelector === 'function' && el.querySelector('.cx-learn-panel')) || el;
  const drawn = inner.getBoundingClientRect?.().width || 0;
  // Prefer the painted width of the menu itself, never the anchor's scroll width,
  // which can be far wider and pulls the visible panel left of Docs.
  return Math.ceil(drawn || inner.offsetWidth || 0);
}

export function placeLearnPanel(trigger, anchor, viewportWidth = 0, originRect = null) {
  if (!trigger || !anchor) return { left: 0, maxWidth: 0 };
  const tr = trigger.getBoundingClientRect();
  const origin = originRect || tr;
  const vw = viewportWidth || (typeof window !== 'undefined' ? window.innerWidth : 0);
  const maxWidth = Math.max(160, vw - EDGE * 2);
  anchor.style.maxWidth = `${maxWidth}px`;
  // First paint with right edges together so we can measure the real panel width.
  anchor.style.left = 'auto';
  anchor.style.right = '0px';
  const natural = Math.min(maxWidth, Math.max(1, boxWidth(anchor)));
  // Anchor the panel's right edge to the Docs trigger's right edge, then clamp
  // to a 16px viewport margin.
  let panelLeft = tr.right - natural;
  if (panelLeft < EDGE) panelLeft = EDGE;
  if (panelLeft + natural > vw - EDGE) panelLeft = Math.max(EDGE, vw - EDGE - natural);
  const left = panelLeft - origin.left;
  anchor.style.right = 'auto';
  anchor.style.left = `${left}px`;
  return { left, maxWidth, panelLeft };
}

export default function LearnMenu() {
  const [open, setOpen] = useState(false);
  const { pathname } = useLocation();
  const rootRef = useRef(null);
  const anchorRef = useRef(null);
  const items = LEARN_ITEMS;
  const active = items.some(([, to]) => pathname === to || pathname.startsWith(`${to}/`));

  useEffect(() => {
    if (!open) return undefined;
    const onDoc = (event) => {
      if (!rootRef.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', onDoc);
    return () => document.removeEventListener('pointerdown', onDoc);
  }, [open]);

  useLayoutEffect(() => {
    if (!open) return undefined;
    const root = rootRef.current;
    const trigger = root?.querySelector('button');
    const place = () => placeLearnPanel(trigger, anchorRef.current, 0, root?.getBoundingClientRect());
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [open]);

  return (
    <div
      ref={rootRef}
      className="cx-learn relative"
      data-testid="learn-menu"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          e.preventDefault();
          setOpen(false);
          rootRef.current.querySelector('button').focus();
        }
        if (!open || !['ArrowUp','ArrowDown','Home','End'].includes(e.key)) return;
        const links = [...rootRef.current.querySelectorAll('a')];
        if (!links.length) return;
        e.preventDefault();
        const i = links.indexOf(e.target);
        const first = e.key==='Home' || (i<0 && e.key==='ArrowDown');
        const last = e.key==='End' || (i<0 && e.key==='ArrowUp');
        links[first ? 0 : last ? links.length-1 :
          (i+links.length+(e.key==='ArrowDown'?1:-1))%links.length].focus();
      }}
    >
      {/* Disclosure-pattern nav (button + aria-expanded + link panel), NOT a menu:
          the old haspopup=menu claim promised arrow-key menu semantics this panel
          never implemented, so screen readers announced abilities that were not
          there (design review P2). Plain disclosure is the honest contract. */}
      <button
        type="button"
        aria-expanded={open}
        aria-controls="docs-panel"
        aria-label="Docs"
        data-active={active ? '1' : undefined}
        onClick={(event) => {
          // Hover opens the list before this click arrives, and a toggle then
          // shut it in the same press. A press leaves the list open.
          if (event.detail === 0) setOpen((value) => !value);
          else setOpen(true);
        }}
        className={`cx-nav-link inline-flex min-h-11 items-center gap-1 rounded-xl px-3 text-sm font-medium transition-colors ${active ? 'text-kaspa-green bg-white/[0.05]' : 'text-gray-200 hover:text-white hover:bg-white/[0.04]'}`}
      >
        Docs <ChevronDown size={14} className={`transition-transform duration-200 ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div ref={anchorRef} className="cx-learn-anchor">
          <div id="docs-panel" className="cx-learn-panel" data-testid="docs-panel" role="navigation" aria-label="Docs">
            {items.map(([label, to]) => (
              <NavLink key={to} to={to} onClick={() => setOpen(false)} className="cx-learn-item">
                <span className="cx-learn-label">{label}</span>
              </NavLink>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
