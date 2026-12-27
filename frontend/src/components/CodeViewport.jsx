import { useEffect, useRef, useState } from 'react';

// Keep short examples out of the tab order. An overflowing example needs its
// own focus target so arrow keys can move through the full source or response.
export default function CodeViewport({ label, children, ...props }) {
  const box = useRef(null);
  const [canScroll, setCanScroll] = useState(false);
  useEffect(() => {
    const el = box.current;
    const measure = () => setCanScroll(el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight);
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    observer?.observe(el);
    if (!observer) window.addEventListener('resize', measure);
    document.fonts?.addEventListener?.('loadingdone', measure);
    measure();
    return () => {
      observer?.disconnect();
      if (!observer) window.removeEventListener('resize', measure);
      document.fonts?.removeEventListener?.('loadingdone', measure);
    };
  }, [children]);
  return <pre ref={box} {...props} tabIndex={canScroll ? 0 : undefined}
    role={canScroll ? 'region' : undefined} aria-label={canScroll ? label : undefined}>{children}</pre>;
}
