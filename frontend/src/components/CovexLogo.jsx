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
  return (
    <img
      src="/covex-wordmark.svg?v=brand5"
      fetchPriority="high"
      alt="Covex"
      width={width}
      height={height}
      decoding="async"
      className="mx-auto block h-auto w-auto max-w-full select-none"
      style={fit
        ? { width: `calc(${width}px * var(--cx-ui-scale, 1))`, maxWidth: 'min(100%, 52vw)', height: 'auto', maxHeight: `calc(${height}px * var(--cx-ui-scale, 1))` }
        : { height: `calc(${height}px * var(--cx-ui-scale, 1))`, width: 'auto' }}
    />
  );
}
