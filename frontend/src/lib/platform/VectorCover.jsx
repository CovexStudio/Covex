// VectorCover.jsx (owner t263u): a moving SVG cover drawn as live vector artwork at the screen's full
// resolution. An SVG shown through <img> is rasterized with its filters at one device pixel per CSS
// pixel by WebKit (every iPhone), so shadows, glows and the text inside them turn soft. Here the
// reviewed SVG (no script, no outside loads, no event handlers) is drawn inline inside a shadow root:
// its own style and ids stay in the cover, and every filter renders at the real device scale.
// It pauses off screen and with a hidden tab. The caller passes the filled SVG text; live values
// change the text and the cover redraws only then.
import { useEffect, useLayoutEffect, useRef } from 'react';

const SHADOW_STYLE = '<style>:host{display:block;overflow:hidden}svg{display:block;width:100%;height:100%}:host(.cx-paused) *{animation-play-state:paused!important}</style>';

/** The SVG with its shape rule set: whole (meet) or filling the frame (slice). */
export function fitSvg(svg, slice = false) {
  const par = `preserveAspectRatio="${slice ? 'xMidYMid slice' : 'xMidYMid meet'}"`;
  return String(svg || '').replace(/^\s*<\?xml[\s\S]*?\?>/, '').replace(/<svg\b[^>]*>/i, (tag) => `${tag.replace(/\spreserveAspectRatio\s*=\s*(["'])[^"']*\1/i, '')
    .replace(/^<svg/i, `<svg ${par}`)}`);
}

export default function VectorCover({ svg, slice = false, className = '', style, still = false }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const h = ref.current;
    if (!h || typeof h.attachShadow !== 'function') return;
    const root = h.shadowRoot || h.attachShadow({ mode: 'open' });
    root.innerHTML = SHADOW_STYLE + fitSvg(svg, slice);
  }, [svg, slice]);
  useEffect(() => {
    const h = ref.current;
    if (!h || still) return undefined;
    let seen = typeof IntersectionObserver !== 'function';
    const apply = () => {
      const run = seen && !document.hidden;
      h.classList.toggle('cx-paused', !run);
      const el = h.shadowRoot?.querySelector('svg');
      try { if (run) el?.unpauseAnimations?.(); else el?.pauseAnimations?.(); } catch { /* old engine */ }
    };
    let io = null;
    if (!seen) { io = new IntersectionObserver((es) => { for (const e of es) seen = e.isIntersecting; apply(); }, { threshold: 0.05 }); io.observe(h); } else apply();
    document.addEventListener('visibilitychange', apply);
    return () => { io?.disconnect(); document.removeEventListener('visibilitychange', apply); };
  }, [svg, still]);
  return <span ref={ref} className={`cx-vector ${className}`.trim()} style={style} aria-hidden="true" data-vector-cover={still ? 'still' : '1'} />;
}
