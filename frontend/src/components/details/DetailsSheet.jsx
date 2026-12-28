// The one Details control of every event page. Covex draws it, always in the same
// place: the trailing edge of the product header, outside anything a creator wrote.
// It opens a sheet (the whole screen on a phone, a side panel on a wider screen) that holds the
// page's own Details content. ?details in the address opens it, so the view can be linked.
import { DetailsPlacement, detailsHref, wantsDetails } from './detailsState.js';
import { useContext, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import './detailsSheet.css';
import detailsStyleUrl from './detailsShadow.css?url';

// The Details panel is Covex's own, the same on every event (owner 2026-12-09 08:38). It renders in
// a shadow root on document.body, so no page stylesheet and no event theme (body[data-ev-theme])
// can change its colours, fonts or background. Inherited properties are reset on the shadow host.
function detailsShadowRoot() {
  if (typeof document === 'undefined' || document.body?.nodeType !== 1) return null;
  let host = document.querySelector(':scope > body > [data-covex-details-host]');
  if (!host) {
    host = document.createElement('div');
    host.setAttribute('data-covex-details-host', '1');
    // The button and the accessible dialog owner must share a tree scope.
    host.id = 'covex-details-sheet';
    host.setAttribute('aria-live', 'off');
    document.body.appendChild(host);
  }
  if (host.shadowRoot) return host.shadowRoot;
  const root = host.attachShadow({ mode: 'open' });
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = detailsStyleUrl;
  root.appendChild(link);
  return root;
}

function headerBottom() {
  if (typeof document === 'undefined') return 0;
  const h = document.querySelector('.site-header');
  if (!h) return 0;
  const cs = getComputedStyle(h);
  if (cs.display === 'none' || cs.visibility === 'hidden' || (cs.position !== 'fixed' && cs.position !== 'sticky')) return 0;
  return Math.max(0, Math.round(h.getBoundingClientRect().bottom));
}

export default function DetailsSheet(props) {
  const placement = useContext(DetailsPlacement);
  const embedded = typeof window !== 'undefined' && window.self !== window.top;
  const register = !embedded && !props.fallback && !props.hideTrigger && placement?.slot ? placement.setContent : null;
  useLayoutEffect(() => {
    if (!register) return undefined;
    const contribution = {title:props.title,children:props.children};
    register(contribution);
    return () => register(current => current === contribution ? null : current);
  }, [register, props.title, props.children]);
  if (embedded || register) return null;
  return <Inspector {...props} />;
}

function Inspector({ children, title = 'Details', icon = false, hideTrigger = false, fallback = false, terminal = false }) {
  const placement = useContext(DetailsPlacement);
  const [open, setOpen] = useState(() => (typeof window !== 'undefined' ? wantsDetails(window.location.search, window.location.hash) : false));
  const [top, setTop] = useState(0);
  const btn = useRef(null);
  const panel = useRef(null);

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

  const portal = detailsShadowRoot();
  useLayoutEffect(() => {
    if (!open || !portal) return undefined;
    const host = portal.host;
    const trigger = btn.current;
    const inactive = new Set();
    const background = element =>
      element instanceof HTMLElement && element !== host && !element.inert &&
      !['SCRIPT','LINK','STYLE'].includes(element.tagName);
    host.setAttribute('role','dialog');
    host.setAttribute('aria-modal','true');
    host.setAttribute('aria-label',title);
    const apply = () => setTop(headerBottom());
    apply();
    window.addEventListener('resize',apply);
    const root = document.documentElement;
    const reserve = root.scrollHeight > root.clientHeight && window.innerWidth > root.clientWidth;
    if (reserve) root.classList.add('cxd-reserve');
    const locked = root.classList.contains('cxd-lock');
    root.classList.add('cxd-lock');
    // Editors can mount their body portals after the route has opened the
    // inspector. A nested review makes the host inert and owns focus itself.
    const isolate = nodes => {
      for (const element of nodes) {
        if (element.parentNode !== document.body || !background(element)) continue;
        if (host.inert && element.matches('.ps-sheet-back[role="dialog"][aria-modal="true"]')) continue;
        inactive.add(element);
        element.inert = true;
      }
    };
    isolate(document.body.children);
    const observer = new MutationObserver(records => {
      for (const record of records) isolate(record.addedNodes);
    });
    observer.observe(document.body, { childList: true });
    panel.current?.focus({preventScroll:true});
    function onKey(e) {
      // A separate trusted review may be active above this sheet.
      if (host.inert || e.defaultPrevented || (document.activeElement !== host && document.activeElement !== document.body)) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        set(false);
        return;
      }
      if (e.key !== 'Tab' || !panel.current) return;
      const options = [...panel.current.querySelectorAll('button,a[href],input,select,textarea,summary,[tabindex]')]
        .filter(el => el.tabIndex >= 0 && !el.matches(':disabled') && !el.closest('[inert]') &&
          el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden');
      const first = options[0], last = options.at(-1), active = portal.activeElement;
      // Firefox also tabs into native scroll regions without a tabindex.
      // Let the browser move from those regions to their child controls.
      const entering = active === panel.current || !panel.current.contains(active);
      if (!first || entering || (e.shiftKey ? active === first : active === last)) {
        e.preventDefault();
        ((e.shiftKey ? last : first) || panel.current).focus();
      }
    }
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize',apply);
      if (reserve) root.classList.remove('cxd-reserve');
      if (!locked) root.classList.remove('cxd-lock');
      observer.disconnect();
      inactive.forEach(element => { element.inert = false; });
      for (const attr of ['role','aria-modal','aria-label']) host.removeAttribute(attr);
      if (trigger?.isConnected) trigger.focus({preventScroll:true});
    };
  }, [open, portal, set, title]);

  const sheet = open ? (
    <div className="cxd-layer" style={{ '--cxd-top': `${top}px` }}>
      <div className="cxd-scrim" aria-hidden="true" onClick={() => set(false)} />
      <section
        ref={panel}
        className="cxd-sheet"
        aria-labelledby="covex-details-title"
        tabIndex={-1}
        data-covex-details-sheet="1"
      >
        <header className="cxd-head">
          <h2 id="covex-details-title" className="cxd-title">{title}</h2>
          <button type="button" className="cxd-close" aria-label="Close details" onClick={() => set(false)}>
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
          </button>
        </header>
        <div className="cxd-body">
          {typeof children === 'function' ? children(() => set(false)) : children || <p className="cxd-empty">The event record is unavailable. Check the original link before continuing.</p>}
        </div>
      </section>
    </div>
  ) : null;
  const trigger = hideTrigger ? null : <button
        ref={btn}
        type="button"
        aria-label="Details"
        title={icon ? 'Details' : undefined}
        className={`cxd-btn${icon ? ' cxd-btn-icon' : ''}${open ? ' cxd-btn-on' : ''}`}
        data-covex-details-control="1"
        data-site-terminal={terminal ? 'open' : undefined}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls="covex-details-sheet"
        onClick={() => set(!open)}
      >
        <svg viewBox="0 0 24 24" width={icon ? 20 : 16} height={icon ? 20 : 16} aria-hidden="true"><path d="M8 7l-5 5 5 5M16 7l5 5-5 5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
        {icon ? null : <span>Details</span>}
      </button>;
  return (
    <>
      {icon && fallback && placement?.workspace ? createPortal(trigger, placement.slot) : trigger}
      {sheet && portal ? createPortal(sheet, portal) : null}
    </>
  );
}
