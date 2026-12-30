import { useMemo } from 'react';
import { coverSvg, COVER_FILE } from './coverCode.js';
import { renderCover, sampleCoverValues, prefersReducedMotion } from '../../lib/platform/movingCover.js';
import { outsideSafe } from './designInspector.js';

const SAMPLE = { pot: '12.5 KAS', open: '2', live: '1', done: '7', coins: '3' };

/** The cover image Studio shows: cover.svg as written, else the chosen cover. */
function coverSource(files, cover) {
  const code = files?.[COVER_FILE]?.text;
  if (code && !(cover && cover.type !== 'image/svg+xml')) {
    const built = coverSvg(code, files);
    if (built.svg) return renderCover(built.svg, { ...sampleCoverValues(built.svg), ...SAMPLE }, { reduced: prefersReducedMotion() });
  }
  return cover?.preview || '';
}

export default function CoverCard({ files, cover, title, width = 320, safe = false }) {
  const src = useMemo(() => coverSource(files, cover), [files, cover]);
  const outside = useMemo(() => (safe ? outsideSafe(files || {}) : []), [files, safe]);
  return (
    <div className="sw-cover" data-testid="sw-cover-card">
      <div className="sw-cover-card" style={{ maxWidth: width }}>
        <div className="sw-cover-art">
          {src ? <img src={src} alt="Your cover" /> : <span className="sw-cover-empty">No cover yet</span>}
          {safe ? <span className="sw-cover-safe" aria-hidden="true" /> : null}
        </div>
        <div className="sw-cover-foot"><span>{title || 'Your event'}</span></div>
      </div>
      {safe ? <p className="ide-fine">Keep titles and key art inside the dashed safe area, 6 percent in from every edge.</p> : null}
      {outside.length ? <p className="sw-warn" role="status">Outside the safe area: {outside.join(', ')}.</p> : null}
    </div>
  );
}
