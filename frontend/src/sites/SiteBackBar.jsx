// Shared back control for every event site and instance page (owner t98u, t104u).
// Rendered by the event site shell so current and future events get it automatically.
import { useLayoutEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import DetailsSheet from '../components/details/DetailsSheet.jsx';
import './SiteBackBar.css';

// `details` is the page's Details content. Covex always draws the Details control next to the back
// control, at the top right, so every event page has it whether or not its creator wrote anything.
// `label` (optional) sits between them: the integrated event shell names the event and its creator there.
export default function SiteBackBar({ details = null, detailsTitle = 'Details', label = null }) {
  const ref = useRef(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const root = el.closest('.cs-site, .sg-page, .rf-site, main') || el.parentElement;
    const apply = () => {
      const header = document.querySelector('.site-header');
      const cs = header ? getComputedStyle(header) : null;
      const top = header && cs && (cs.position === 'fixed' || cs.position === 'sticky')
        ? Math.round(header.getBoundingClientRect().height)
        : 0;
      el.style.top = `${top}px`;
      if (root) {
        if (!root.style.getPropertyValue('--cs-top')) root.style.setProperty('--cs-top', `${top}px`);
        const backH = Math.max(el.offsetHeight || 0, 52);
        root.style.setProperty('--cs-back-h', `${backH}px`);
      }
    };
    apply();
    const later = window.requestAnimationFrame(apply);
    window.addEventListener('resize', apply);
    return () => {
      window.cancelAnimationFrame(later);
      window.removeEventListener('resize', apply);
    };
  }, []);

  return (
    <div ref={ref} className="cs-backbar" data-site-back="">
      <Link to="/" className="cs-back" aria-label="Back to Explore">
        <svg className="cs-back-arrow" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
          <path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" strokeWidth="2.15" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </Link>
      {label ? <div className="cs-backbar-label">{label}</div> : null}
      <DetailsSheet title={detailsTitle}>{details}</DetailsSheet>
    </div>
  );
}
