import { createPortal } from 'react-dom';
import { useLocation } from 'react-router-dom';
import { ArrowLeft } from '../lib/icons.js';
import { SiteTerminalInspectButton } from './SiteTerminalInspectButton.jsx';
import DagLiveToggle from './DagLiveToggle.jsx';
import { useHostedSiteChrome } from '../lib/hostedSiteChrome.js';

// Product chrome. Studio blocks can only store https links, so a creator page
// cannot author the way back to Explore. Every public event route renders this
// same control from the app shell.

const EVENT_ROOMS = new Set(['/vault', '/switch', '/sealed', '/gift', '/agree', '/predict']);

export function eventPathname(pathname) {
  const bare = String(pathname || '').split('?')[0].split('#')[0];
  if (bare.length > 1 && bare.endsWith('/')) return bare.slice(0, -1);
  return bare || '/';
}

export function isEventRoute(pathname) {
  const path = eventPathname(pathname);
  if (path === '/markets' || /^\/markets\/[^/]+$/.test(path)) return true;
  if (/^\/covenant\/[^/]+$/.test(path)) return true;
  if (path === '/raffle' || path === '/raffle-king' || /^\/raffle\/[^/]+$/.test(path)) return true;
  if (path === '/chess' || path === '/tictactoe' || path === '/checkers') return true;
  return EVENT_ROOMS.has(path);
}

// Header is 76px. This bar is 4.25rem plus a 1px border. Covenant title bars
// that stick should clear both.
export const EXPLORE_RETURN_STICKY_TOP = 'calc(76px + 4.25rem + 1px)';

function goExplore(event) {
  if (event.defaultPrevented) return;
  if (event.button !== 0) return;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  window.location.assign('/');
}

function ExploreBar({ headerHidden }) {
  const { siteDetails } = useHostedSiteChrome();
  const top = headerHidden ? 'top-0' : 'top-site-header';
  const pad = headerHidden ? 'pt-[env(safe-area-inset-top,0px)]' : '';
  return (
    <div
      id="covex-explore-return"
      className={`pointer-events-none fixed inset-x-0 ${top} ${pad} z-[10000] border-b border-white/[0.08] bg-[#05070b]`}
    >
      <div className="pointer-events-none flex min-h-[68px] items-center justify-between gap-3 pl-4 pr-4 sm:pl-6 sm:pr-6">
        <a
          href="/"
          aria-label="Back to Explore"
          onClick={goExplore}
          className="pointer-events-auto inline-flex min-h-12 items-center gap-2 rounded-full border border-white/20 bg-white/[0.12] px-5 text-[15px] font-semibold text-[#f7f8fa]"
        >
          <ArrowLeft size={16} aria-hidden="true" />
          Explore
        </a>
        <div className="pointer-events-auto flex items-center gap-2">
          <DagLiveToggle variant="header" />
          {typeof siteDetails?.onShare === 'function' ? (
            <button
              type="button"
              onClick={siteDetails.onShare}
              className="hidden min-h-12 items-center rounded-full border border-white/20 bg-white/[0.12] px-4 text-[15px] font-semibold text-[#f7f8fa] sm:inline-flex"
            >
              Share
            </button>
          ) : null}
          {siteDetails && <div data-details-rail="1">
              <SiteTerminalInspectButton inline={siteDetails?.inline} open={!!siteDetails?.open}
                onClick={siteDetails?.onOpen} record={siteDetails?.record} />
          </div>}
        </div>
      </div>
    </div>
  );
}

export default function ExploreReturn({ headerHidden = false }) {
  const { pathname } = useLocation();
  const { pageChrome } = useHostedSiteChrome();
  if (pageChrome || !isEventRoute(pathname)) return null;
  const spacer = headerHidden
    ? 'cx-return-spacer h-[calc(68px+env(safe-area-inset-top,0px))]'
    : 'h-[68px]';
  const bar = <ExploreBar headerHidden={headerHidden} />;
  const portal = typeof document !== 'undefined' && document.body && document.body.nodeType === 1;
  return (
    <>
      <div aria-hidden="true" className={`${spacer} shrink-0`} />
      {portal ? createPortal(bar, document.body) : bar}
    </>
  );
}
