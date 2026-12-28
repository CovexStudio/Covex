import { useState } from 'react';

/**
 * The Covex lockup from the brand book: teal chevron plus the COVEX wordmark.
 * The master lockup is public/covex-wordmark.svg (vector letters, high-res mark).
 * The square mark is public/covex-mark.svg. Neither sits in a tile.
 */
export function CovexMark({ size = 30, decorative = false }) {
  return (
    <img
      src="/covex-mark.svg?v=brand5"
      alt={decorative ? '' : 'Covex'}
      width={size}
      height={size}
      decoding="async"
      className="shrink-0 object-contain"
      style={{ width: `calc(${size}px * var(--cx-ui-scale, 1))`, height: `calc(${size}px * var(--cx-ui-scale, 1))` }}
    />
  );
}

/** Full lockup. `size` is the rendered height in pixels. `fit` caps the width on a narrow header. */
export default function CovexLogo({ size = 56, fit = false }) {
  const height = size;
  const width = Math.round(height * (304 / 79));
  const [missing, setMissing] = useState(false);
  const geometry = {
    width, height,
    className: 'mx-auto block h-auto w-auto max-w-full select-none',
    style: fit
      ? { width: `calc(${width}px * var(--cx-ui-scale, 1))`, maxWidth: 'min(100%, 52vw)', height: 'auto', maxHeight: `calc(${height}px * var(--cx-ui-scale, 1))` }
      : { height: `calc(${height}px * var(--cx-ui-scale, 1))`, width: 'auto' },
  };
  // Keep the home link readable if the external lockup is unavailable.
  // Same letter outlines as public/covex-wordmark.svg, with a flat vector mark.
  if (missing) return (
    <svg {...geometry} viewBox="0 0 304 79" role="img" aria-label="Covex">
      <path fill="#16cbbd" d="M10 39 24 30l14 9zM29 27 58 10v25l-9 6v11l-3-2V30l-8 4z"/>
      <path fill="#078884" d="M10 39h28l-14 9zM29 51l9-6 10 6V40l3-2 7 6v25z"/>
      <path d="M 99 23 L 113 23 L 120 30 L 120 35 L 113 35 L 113 32 L 111 30 L 101 30 L 99 32 L 99 48 L 102 51 L 110 51 L 113 48 L 113 45 L 120 45 L 120 51 L 114 57 L 98 57 L 92 50 L 92 30 Z M 145 23 L 159 23 L 166 30 L 166 50 L 160 57 L 144 57 L 138 51 L 138 29 Z M 182 23 L 189 23 L 197.5 49.2727 L 206 23 L 213 23 L 202 57 L 193 57 Z M 147 30 L 157 30 L 159 32 L 159 48 L 157 51 L 147 51 L 145 49 L 145 32 Z" fill="#F4F6F8" fillRule="evenodd"/>
      <path d="M 231 23 L 254 23 L 254 24 L 255 24 L 255 28 L 254 28 L 254 30 L 238 30 L 238 37 L 252 37 L 252 43 L 238 43 L 238 51 L 254 51 L 254 54 L 255 54 L 255 56 L 254 56 L 254 57 L 231 57 Z M 272 23 L 279 23 L 286.5 34.5909 L 294 23 L 301 23 L 290 40 L 301 57 L 294 57 L 286.5 45.4091 L 279 57 L 272 57 L 283 40 Z" fill="#49EACB" fillRule="evenodd"/>
    </svg>
  );
  return (
    <img
      {...geometry}
      src="/covex-wordmark.svg?v=brand5"
      fetchPriority="high"
      alt="Covex"
      decoding="async"
      onError={() => setMissing(true)}
    />
  );
}
