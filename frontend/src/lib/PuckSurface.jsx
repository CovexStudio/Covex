/* Lazy boundary for the heavy @measured/puck + puckConfig import (~115KB gz). Rendered only for
   covenants that actually carry creator puck_data, so the puck chunk loads exactly once on those
   pages instead of on every covenant view. */
import { useMemo } from 'react';
import { Render as PuckRender } from '@measured/puck';
import puckConfig from './puckConfig';
import { studioTokenStyle } from './studioTools.jsx';
import { isUploadedImg } from './uploadedImage.js';
import { siteFaceFromLive } from './exploreCardFace.js';
import { safePuckData } from './puckSafe.js';

// Lazy boundary for the creator-designed page: a single component switched by `mode` so the
// heavy @measured/puck runtime + puckConfig load exactly once (one chunk) when first needed.
//   mode='surface'    -> the full creator-designed Puck page (blocks resolve {{live}} tokens)
//   mode='background'  -> the page background from the root background token
export default function PuckSurface({ mode = 'surface', data, liveData }) {
  const metadata = useMemo(() => ({ live: liveData }), [liveData]);
  if (mode === 'background') {
    const image = data?.root?.props?.backgroundImage;
    if (isUploadedImg(image)) {
      return (
        <div className="fixed inset-0 -z-10 pointer-events-none bg-[#05050a]">
          <img src={image} alt="" className="h-full w-full object-cover" />
          <div className="absolute inset-0" style={{ background: 'linear-gradient(180deg, rgba(5,5,10,0.35) 0%, rgba(5,5,10,0.82) 70%, #05050a 100%)' }} />
        </div>
      );
    }
    // No named presets. The page background is the root background token.
    if (!data?.root?.props) return null;
    const tokens = studioTokenStyle(data.root.props);
    return (
      <div
        className="fixed inset-0 -z-10 pointer-events-none"
        style={{ background: tokens['--tok-bg'] }}
      />
    );
  }
  // Premium entrance: the creator-designed page gently rises + fades in on load (reduced-motion-safe
  // via the CSS guard on .covex-puck-enter). The animation ends at transform:none, so it leaves no
  // lingering containing block for any block; it is purely a load-in polish on the public render.
  return (
    <div className="covex-puck-enter" data-site-face={siteFaceFromLive(liveData || {})}>
      <PuckRender config={puckConfig} data={safePuckData(data, puckConfig)} metadata={metadata} />
    </div>
  );
}
