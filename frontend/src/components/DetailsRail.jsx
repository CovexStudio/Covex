import { createPortal } from 'react-dom';
import { SiteTerminalInspectButton } from './SiteTerminalInspectButton.jsx';
import { useHostedSiteChrome } from '../lib/hostedSiteChrome.js';

// Details sits in the Explore bar, right side. It must not float over the site.
// Portaled onto document.body next to ExploreReturn so the bar cannot eat the tap.
// headerHidden matches ExploreReturn: covenant sites drop the 76px product header.
export default function DetailsRail({ headerHidden = false }) {
  const { siteDetails } = useHostedSiteChrome();
  if (!siteDetails) return null;
  const top = headerHidden ? 'top-0' : 'top-site-header';
  const pad = headerHidden ? 'pt-[env(safe-area-inset-top,0px)]' : '';
  const node = (
    <div
      data-details-rail="1"
      className={`pointer-events-none fixed inset-x-0 z-[10001] ${top} ${pad}`}
    >
      <div className="pointer-events-none flex h-14 items-center justify-end pr-4 sm:pr-6">
        <div className="pointer-events-auto">
          <SiteTerminalInspectButton inline={siteDetails.inline} open={!!siteDetails.open} onClick={siteDetails.onOpen} />
        </div>
      </div>
    </div>
  );
  const portal = typeof document !== 'undefined' && document.body;
  return portal ? createPortal(node, document.body) : node;
}
