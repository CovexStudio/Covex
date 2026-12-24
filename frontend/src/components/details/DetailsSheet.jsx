// The one Details control of every event page. Covex draws it, always in the same
// place: the top right of the back control's row, outside anything a creator wrote.
// It opens a sheet (the whole screen on a phone, a side panel on a wider screen) that holds the
// page's own Details content. ?details in the address opens it, so the view can be linked.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import './detailsSheet.css';
import sheetCss from './detailsSheet.css?inline';
import eventCss from './eventDetails.css?inline';
import covenantCss from './covenantDetails.css?inline';
import chainIdCss from '../ChainId.css?inline';
import fixedCss from './detailsFixed.css?inline';
import publishedCss from './publishedSource.css?inline';
import replayCss from './eventReplay.css?inline';

// The Details panel is Covex's own, the same on every event (owner 2026-12-09 08:38). It renders in
// a shadow root on document.body, so no page stylesheet and no event theme (body[data-ev-theme])
// can change its colours, fonts or background. Inherited properties are reset on the shadow host.
const SHADOW_CSS = [sheetCss, eventCss, covenantCss, chainIdCss, fixedCss, publishedCss, replayCss].join('\n');

function detailsShadowRoot() {
  if (typeof document === 'undefined' || !document.body) return null;
  let host = document.querySelector(':scope > body > [data-covex-details-host]');
  if (!host) {
    host = document.createElement('div');
    host.setAttribute('data-covex-details-host', '1');
    host.setAttribute('aria-live', 'off');
    document.body.appendChild(host);
  }
  if (host.shadowRoot) return host.shadowRoot;
  const root = host.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = SHADOW_CSS;
  root.appendChild(style);
  return root;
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

function headerBottom() {
  if (typeof document === 'undefined') return 0;
  const h = document.querySelector('.site-header');
  if (!h) return 0;
  const cs = getComputedStyle(h);
  if (cs.display === 'none' || cs.visibility === 'hidden' || (cs.position !== 'fixed' && cs.position !== 'sticky')) return 0;
  return Math.max(0, Math.round(h.getBoundingClientRect().bottom));
}

export default function DetailsSheet({ children, title = 'Details', icon = false, hideTrigger = false }) {
  const [open, setOpen] = useState(() => (typeof window !== 'undefined' ? wantsDetails(window.location.search, window.location.hash) : false));
  const [top, setTop] = useState(0);
  const btn = useRef(null);
  const panel = useRef(null);

  useLayoutEffect(() => {
    if (!open) return undefined;
    const apply = () => setTop(headerBottom());
    apply();
    window.addEventListener('resize', apply);
    return () => window.removeEventListener('resize', apply);
  }, [open]);

  const set = useCallback((next) => {
    setOpen(next);
    try { window.history.replaceState(window.history.state, '', detailsHref(window.location.href, next)); } catch { /* ignore */ }
  }, []);

  useEffect(() => {
    const onPop = () => setOpen(wantsDetails(window.location.search, window.location.hash));
    window.addEventListener('popstate', onPop);
    window.addEventListener('hashchange', onPop);
    return () => { window.removeEventListener('popstate', onPop); window.removeEventListener('hashchange', onPop); };
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') { set(false); btn.current?.focus(); } };
    document.addEventListener('keydown', onKey);
    document.documentElement.classList.add('cxd-lock');
    const t = window.setTimeout(() => panel.current?.focus(), 30);
    return () => { document.removeEventListener('keydown', onKey); document.documentElement.classList.remove('cxd-lock'); window.clearTimeout(t); };
  }, [open, set]);

  const sheet = open ? (
    <div className="cxd-layer" style={{ '--cxd-top': `${top}px` }}>
      <button type="button" className="cxd-scrim" aria-label="Close details" tabIndex={-1} onClick={() => set(false)} />
      <section
        ref={panel}
        id="covex-details-sheet"
        className="cxd-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="covex-details-title"
        tabIndex={-1}
        data-covex-details-sheet="1"
      >
        <header className="cxd-head">
          <h2 id="covex-details-title" className="cxd-title">{title}</h2>
          <button type="button" className="cxd-close" aria-label="Close details" onClick={() => { set(false); btn.current?.focus(); }}>
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
          </button>
        </header>
        <div className="cxd-body">
          {children || <p className="cxd-empty">This page has no covenant on chain yet.</p>}
        </div>
      </section>
    </div>
  ) : null;
  const portal = detailsShadowRoot();
  return (
    <>
      {hideTrigger ? null : <button
        ref={btn}
        type="button"
        aria-label={icon ? 'Details' : undefined}
        title={icon ? 'Details' : undefined}
        className={`cxd-btn${icon ? ' cxd-btn-icon' : ''}${open ? ' cxd-btn-on' : ''}`}
        data-covex-details-control="1"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls="covex-details-sheet"
        onClick={() => set(!open)}
      >
        <svg viewBox="0 0 24 24" width={icon ? 20 : 16} height={icon ? 20 : 16} aria-hidden="true"><path d="M8 7l-5 5 5 5M16 7l5 5-5 5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
        {icon ? null : <span>Details</span>}
      </button>}
      {sheet && portal ? createPortal(sheet, portal) : null}
    </>
  );
}
