// Shared render-time helpers for the Puck catalog, used by BOTH puckConfig.jsx
// (the block catalog) and puckBlocks.jsx (the hoisted stateful block
// bodies). Extracted into a leaf module so the two can share them without a
// circular import, and so puckConfig ends up exporting no components
// (react-refresh/only-export-components). Pure moves - identical behavior.
import * as React from 'react';

// Replace {{token}} occurrences in a string with live covenant values. Unknown
// tokens are left as typed (so a literal "{{foo}}" never silently vanishes).
export const resolveTokens = (str, live) => {
  if (typeof str !== 'string' || !live || str.indexOf('{{') === -1) return str;
  return str.replace(/\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g, (m, key) => {
    const v = key.split('.').reduce((o, k) => (o == null ? undefined : o[k]), live);
    return v === undefined || v === null || v === '' ? m : String(v);
  });
};

/** Empty when a live token has nothing to show. Chips hide instead of printing {{tip_daa}}. */
export function liveShown(value, live) {
  const shown = resolveTokens(String(value ?? ''), live);
  if (!shown.trim()) return '';
  if (/\{\{/.test(shown)) return '';
  return shown;
}

/** Bound live values are mint. Author copy stays the surrounding text. */
export function BoundText({ text, live }) {
  const str = String(text ?? '');
  if (!str.includes('{{')) return str;
  const parts = [];
  const re = /\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g;
  let last = 0;
  let match = re.exec(str);
  let key = 0;
  while (match) {
    if (match.index > last) {
      parts.push(<span key={`a${key}`} className="studio-authored-copy">{str.slice(last, match.index)}</span>);
      key += 1;
    }
    const resolved = resolveTokens(match[0], live);
    parts.push(
      <span key={`b${key}`} className="studio-bound-data text-[#49eacb]" data-bound-token={match[1]}>
        {resolved}
      </span>,
    );
    key += 1;
    last = match.index + match[0].length;
    match = re.exec(str);
  }
  if (last < str.length) {
    parts.push(<span key={`a${key}`} className="studio-authored-copy">{str.slice(last)}</span>);
  }
  return parts;
}

// Parse a token-or-literal into a number (strips KAS, %, commas, etc.).
export const toNum = (v, live) => {
  const resolved = resolveTokens(String(v == null ? '' : v), live);
  const n = parseFloat(resolved.replace(/[^0-9.-]/g, ''));
  return Number.isFinite(n) ? n : 0;
};

// The image rule lives in lib/uploadedImage.js (a leaf with no React) and is re-exported here
// for the block catalogue. Uploaded images only: see that file for what is accepted and why.
export { isUploadedImg } from './uploadedImage.js';

export const placeholder = (label) => (
  <div className="cvx-placeholder mx-4 mb-3 h-40 rounded-2xl flex items-center justify-center text-xs px-4 text-center">{label}</div>
);

// Count-up hook for AnimatedCounter: animates 0 -> target once on mount. Respects
// reduced motion by snapping to the final value.
export function useCountUp(target, ms = 1100) {
  const [val, setVal] = React.useState(0);
  // Reduced motion (or a non-positive target) means "no animation": the honest value is
  // simply the target, returned directly instead of written to state -- reduced-motion
  // users now see the real figure on the very first paint instead of a one-frame 0.
  const reduce = typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const animate = !reduce && target > 0;
  React.useEffect(() => {
    if (!animate) return undefined;
    let raf; const t0 = performance.now();
    const step = (t) => {
      const p = Math.min(1, (t - t0) / ms);
      const eased = 1 - Math.pow(1 - p, 3);
      setVal(target * eased);
      if (p < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [animate, target, ms]);
  return animate ? val : target;
}
