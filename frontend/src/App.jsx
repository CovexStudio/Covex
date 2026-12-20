import { useStudioProjects } from './components/studioProjectContext.js';
import { StudioProjectsProvider } from './components/StudioProjects.jsx';
import { useState, useEffect, useRef, lazy, Suspense } from 'react';
import { BrowserRouter, Routes, Route, Link, NavLink, Navigate, useLocation, useParams } from 'react-router-dom';
import ShortSiteRedirect from './sites/ShortSiteRedirect.jsx';
import { barePath, sectionOpenPath } from './lib/sectionOpen.js';
import EventShareRedirect from './sites/EventShareRedirect.jsx';
import RouteMeta from './components/RouteMeta';
import MintTitles from './components/MintTitles.jsx';
import ErrorBoundary from './components/ErrorBoundary.jsx';
import { apiUrl } from './lib/apiBase';
import {
  WELCOME_DOCUMENTS,
  isWelcomeOpenPath,
  readWelcomeAcceptance,
  storageIsPrivate,
  welcomeNoticeDismissed,
  dismissWelcomeNotice,
} from './lib/welcomeConsent.js';


// Route-level boundary: catches a single page's render/chunk-load error (e.g. a stale
// dynamic import right after a redeploy) so it shows a graceful recovery instead of the
// root boundary nuking the whole shell; resets when the route changes.
function RouteErrorBoundary({ children }) {
  const location = useLocation();
  return <ErrorBoundary resetKey={location.pathname}>{children}</ErrorBoundary>;
}

// The covenant Fix page is consolidated into Page Studio (one create -> design ->
// preview -> deploy flow). /covenant/:id/fix redirects to that covenant's Studio,
// preserving the id. Bare /fix has no covenant context, so it falls back to the
// Sandbox builder where a creator starts a new covenant.
// The offline recovery tool is a static file (frontend/tools/cold-recovery/),
// not an SPA route, so the short link performs a real location change.
function ColdRecoveryRedirect() {
  useEffect(() => { window.location.replace('/tools/cold-recovery/'); }, []);
  return null;
}

// /c/chess/<table hash>/<game tx id> opens that board. Anything that is not two 64 character
// hex ids goes to the chess page, as /c/chess always did.
function ChessShortRedirect() {
  const { hash, gtx } = useParams();
  const ok = /^[0-9a-f]{64}$/i.test(hash || '') && /^[0-9a-f]{64}$/i.test(gtx || '');
  return <Navigate to={ok ? `/studio/games/chess/${hash}/${gtx}` : '/studio/games/chess'} replace />;
}

function FixToStudioRedirect() {
  const { id } = useParams();
  return id
    ? <Navigate to={`/covenant/${encodeURIComponent(id)}/studio`} replace />
    : <Navigate to="/sandbox" replace />;
}

// A bookmark that used to bounce into Build with no explanation. The page stays
// on the address the visitor opened and says what that address does not do.
function ClosedNotice({ title, detail }) {
  return (
    <div className="mx-auto max-w-3xl px-5 py-16 sm:px-8">
      <h1 className="h-display text-white light:text-slate-900"><GreenWord text={title} /></h1>
      <p className="lede mt-5 max-w-2xl">{detail}</p>
      <Link to="/sandbox" className="mt-6 inline-flex min-h-11 items-center text-sm font-semibold text-[#49eacb] light:text-teal-700">
        Open Build
      </Link>
    </div>
  );
}
import { WalletProvider, DEFAULT_NETWORK } from './components/WalletContext';
// Fail-closed kill switch for the experimental covenant composer. The helper is
// dependency-free, so this eager import adds nothing to the entry bundle.
import WalletButton from './components/WalletButton';

import DagBackground from './components/DagBackground';
import GreenWord from './components/GreenWord.jsx';
import DagPowCue from './components/DagPowCue';
import DagLiveToggle from './components/DagLiveToggle';
import KaspaDagEater from './components/KaspaDagEater';
import CovexLogo from './components/CovexLogo';
import LegalGateHost from './components/LegalGateHost';
import BuildStepsRail from './components/BuildStepsRail';
import ExploreReturn, { isEventRoute } from './components/ExploreReturn';
import { navSection } from './lib/navActive.js';

import HouseCovenantGate from './components/HouseCovenantGate.jsx';

import Explorer from './pages/Explorer';
import { HostedSiteChromeProvider, useHostedSiteChrome, covenantPublicSitePath } from './lib/hostedSiteChrome.js';

// Header, Learn, and footer sections are in this file so a press paints the
// page in the same turn. Games, Build, and Studio stay split. That split is
// what keeps the first load off the multi-megabyte builder.
import WhatIsKaspaPage from './pages/WhatIsKaspa';
import Pricing from './pages/Pricing';
import Terms from './pages/Terms';
import Privacy from './pages/Privacy';
import Risk from './pages/Risk';
import Whitepaper from './pages/Whitepaper';
const OpcodeCookbook = lazy(() => import('./pages/OpcodeCookbook'));
import LearnNav from './components/learn/LearnNav.jsx';
import LearnMenu from './components/LearnMenu.jsx';
import Treasury from './pages/Treasury';
import Developers from './pages/Developers';
import Readme from './pages/Readme';
import About from './pages/About';
import Recover from './pages/Recover';
import { buildClaimPath } from './lib/claim/publishHandoff.js';
const CovenantInteractive = lazy(() => import('./pages/CovenantInteractive'));
const AddressPortfolio = lazy(() => import('./pages/AddressPortfolio'));
const CovenantStudio = lazy(() => import('./pages/CovenantStudio'));
const StudioWorkspace = lazy(() => import('./pages/StudioWorkspace'));
const StudioGames = lazy(() => import('./pages/StudioGames.jsx'));
const CovenantSite = lazy(() => import('./sites/CovenantSite.jsx'));
const ClaimRoute = lazy(() => import('./sites/ClaimRoute.jsx')); //  claimed site, or its project
// there is no Claim page. Claiming a covenant made elsewhere is a
// small section in Build, so an old /claim link lands there, with ?q= filling its lookup.
function ClaimToBuild() {
  const { search } = useLocation();
  const q = new URLSearchParams(search).get('q') || '';
  return <Navigate to={buildClaimPath(q)} replace />;
}
const RaffleSite = lazy(() => import('./sites/raffle/RaffleSite.jsx')); // RAFFLE t70u
const StudioKindRoute = lazy(() => import('./sites/StudioKindRoute.jsx'));
const ProjectSite = lazy(() => import('./sites/ProjectSite.jsx')); // retired: redirects to the event page
const CreatorEventPage = lazy(() => import('./sites/CreatorEventPage.jsx')); // events deployed from Studio
// /studio/c/:kind serves every event: a built-in kind opens its site, a Covex assigned event id
// (64 hex, from the deploy) opens that event's page. A creator never chooses this path.
import RemovedPageGate from './components/RemovedPageGate.jsx';

function EventRoute() {
  const { kind } = useParams();
  if (/^[0-9a-f]{64}$/.test(String(kind || ''))) return <Suspense fallback={null}><CreatorEventPage /></Suspense>;
  return <Suspense fallback={null}><CovenantSite /></Suspense>;
}
const StudioPublish = lazy(() => import('./pages/StudioPublish.jsx')); // creator platform
function DeployRedirect() {
  const { search } = useLocation();
  const c = new URLSearchParams(search).get('claim') || '';
  return <Navigate to={/^[0-9a-f]{64}$/i.test(c) ? `/sandbox?claim=${c.toLowerCase()}#claim` : '/sandbox?step=fund'} replace />;
}
const MyCovenants = lazy(() => import('./pages/MyCovenants.jsx'));
const StudioManage = lazy(() => import('./pages/StudioManage.jsx')); // creator Close and withdraw, Unlist
const StudioLanding = lazy(() => import('./pages/studio-ide/StudioLanding.jsx'));
const StudioIDE = lazy(() => import('./pages/studio-ide/StudioIDE.jsx'));
function PublishRoute() {
  const { search } = useLocation();
  const q = new URLSearchParams(search);
  if (/^[0-9a-f]{64}$/i.test(q.get('update') || '')) return <Suspense fallback={null}><StudioPublish key={q.get('update')} /></Suspense>;
  if (/^[0-9a-f]{64}$/i.test(q.get('claim') || '')) return <Navigate to={`/sandbox?claim=${q.get('claim').toLowerCase()}#claim`} replace />;
  if (q.get('from') === 'build') return <Navigate to="/sandbox?step=fund" replace />;
  return <Navigate to="/studio/my-covenants" replace />;
}
const ChessGamePage = lazy(() => import('./components/ChessGamePage.jsx'));
const ChessPlayFixturePage = import.meta.env.DEV ? lazy(() => import('./pages/ChessPlayFixturePage.jsx')) : null;
const CovenantEmbed = lazy(() => import('./pages/CovenantEmbed'));
const LogicStudio = lazy(() => import('./pages/LogicStudio'));
const ActivityCenter = lazy(() => import('./pages/ActivityCenter'));

const BuildAlias = lazy(() => import('./components/BuildAlias.jsx'));
const CosignPage = lazy(() => import('./pages/CosignPage.jsx')); // wallet stream G2: co-signed spends
const NotFound = lazy(() => import('./pages/NotFound'));

// Load the editor on navigation intent. Home and read-only routes need neither compiler nor editor.
const warmBuild = () => Promise.all([import('./pages/studio-ide/StudioLanding.jsx'), import('./pages/SourceDesk.jsx')]);
const ROUTE_WARM = {
  '/build': warmBuild,
  '/sandbox': warmBuild,
  '/studio': () => import('./pages/studio-ide/StudioLanding.jsx'),
};
const warmedRoutes = new Set();
function warmRoute(path) {
  const key = barePath(path);
  const load = ROUTE_WARM[key];
  if (!load || warmedRoutes.has(key)) return;
  warmedRoutes.add(key);
  load().catch(() => { warmedRoutes.delete(key); });
}
import { ThemeProvider } from './components/ThemeProvider';
import { ToastProvider } from './components/ToastProvider';
import { Menu, X, ChevronDown } from './lib/icons.js';

// Active route is kaspa-green text. Inactive stays near-white. No bar under the label.
const NL = ({ isActive }) =>
  `cx-nav-link inline-flex min-h-11 items-center rounded-xl px-3 text-sm font-medium transition-colors ${
    isActive
      ? 'text-kaspa-green bg-white/[0.05]'
      : 'text-gray-200 hover:text-white hover:bg-white/[0.04] dark:text-gray-200 dark:hover:text-white'
  }`;

// Mobile drawer rows: full-width 44px tap targets (WCAG 2.5.5). The parent gap
// spacing was visual only; the clickable area was just the text. min-h-[44px]
// makes the whole row tappable. Active is green text, with no underline.
const NL_MOBILE = ({ isActive }) =>
  `flex items-center min-h-[44px] -mx-2 px-2 rounded-xl text-sm font-medium transition-colors ${
    isActive
      ? 'text-kaspa-green'
      : 'text-gray-200 hover:text-white hover:bg-white/[0.04] light:text-slate-700 light:hover:text-slate-900 light:hover:bg-slate-100'
  }`;

// Covex runs on Kaspa only. Testnet rows are preserved in the DATABASE and nowhere else: this
// comment used to say "query the API with ?network=testnet-* for them", and since 2026-09-07
// that is false, because /covenants answers network_unsupported for any non-mainnet filter and
// serves mainnet rows only. Testnets are not surfaced or selectable in the website UI either. On
// mount we migrate any stale stored testnet selection to Kaspa, so a returning visitor who was
// seeded onto a testnet before launch lands on the live network; every consumer (Explorer, Stats,
// wallet) then agrees on Kaspa via localStorage('kaspaNetwork') + the 'kaspa-network-change' event.
// RENDERS NOTHING ON PURPOSE. This was a nav badge reading "Kaspa" beside a teal dot, which said
// only what the whole site already says and read as decoration. The badge is gone; the migration
// below is the part that was ever load-bearing, so it stays and is mounted exactly once.
function NetworkMigration() {
  useEffect(() => {
    let stored;
    try { stored = localStorage.getItem('kaspaNetwork'); } catch { return; }
    if (!stored || !stored.startsWith('mainnet')) {
      try { localStorage.setItem('kaspaNetwork', DEFAULT_NETWORK); } catch { /* private mode */ }
      window.dispatchEvent(new CustomEvent('kaspa-network-change', { detail: DEFAULT_NETWORK }));
    }
  }, []);

  return null;
}

function LiveStatus() {
  // state.kind: 'live' (pulse green) | 'pending' (static amber) | 'none' (no mainnet text)
  // Paint the footer line on first frame. Waiting on /status used to leave a hole in the
  // footer until the COUNT-heavy payload returned (~0.5-0.8s), which read as a slow page
  // even though the explorer shell was already up. 'none' is the honest pre-fetch state.
  const [state, setState] = useState({ kind: 'none', git: '' });

  useEffect(() => {
    let mounted = true;
    const load = () => {
      const tryFetch = (url) => fetch(url).then(r => r.ok ? r.json() : null).catch(() => null);
      Promise.all([
        tryFetch(apiUrl('/status')),
      ])
        .then(([d]) => {
          if (!mounted || !d) return;
          const git = (d.git_commit || 'dev').slice(0, 7);
          // Honest mainnet signal:
          //   - pulse green ONLY when mainnet_ready (wRPC connected AND Toccata gate open
          //     AND indexed tip DAA is non-zero, i.e. we are actually seeing blocks).
          //   - static amber "mainnet node configured, sync pending" when the wRPC URL is
          //     set but we have not yet ingested a non-zero tip.
          //   - suppress all mainnet text otherwise.
          const mainnetTip = Number(d?.node_sync?.mainnet?.tip_daa || 0);
          let kind = 'none';
          if (d.mainnet_ready && mainnetTip > 0) {
            kind = 'live';
          } else if (d.mainnet_wrpc_configured) {
            kind = 'pending';
          }
          // The render below words the status from `kind`; no text is built here.
          setState({ kind, git });
        })
        .catch(() => { /* silent; keep the already-painted shell */ });
    };
    load();
    const id = setInterval(load, 90000); // light poll
    const onNet = () => load();
    window.addEventListener('kaspa-network-change', onNet);
    return () => { mounted = false; clearInterval(id); window.removeEventListener('kaspa-network-change', onNet); };
  }, []);


  if (state.kind === 'none') return null;
  return (
    <div className="text-[11px] tracking-wide flex flex-wrap items-center gap-x-2 gap-y-1 text-gray-400 light:text-slate-500" title={`build ${state.git}`}>
      <span>{state.kind === 'live' ? 'Mainnet' : 'Mainnet syncing'}</span>
    </div>
  );
}

// The acknowledgment gate is ACTION-TRIGGERED since 2026-08-12 (owner-approved
// rework of the design review's top finding): browsing is read-only and free,
// and LegalGateHost mounts the LegalModal only when a transactional entry
// point (wallet connect / sign / deploy) calls lib/legalGate's
// requireAcceptance(). Acceptance persists under the same localStorage key the
// old first-visit wall used, so returning visitors are never re-asked. The old
// /embed skip is obsolete: nothing auto-blocks any route anymore.

function WelcomeNotice({ onDismiss }) {
  const privateWindow = storageIsPrivate();
  const ref = useRef(null);
  const timer = useRef(0);
  const [closing, setClosing] = useState(false);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  // Collapse the card and the space it takes together, so the page below glides up instead of jumping
  // (owner 2026-12-09 09:02). Reduced motion skips the glide.
  const close = () => {
    const el = ref.current;
    const reduce = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!el || reduce) { onDismiss(); return; }
    el.style.height = `${el.getBoundingClientRect().height}px`;
    void el.offsetHeight;
    setClosing(true);
    timer.current = window.setTimeout(onDismiss, 260);
  };
  // One slim notice card under the header: a solid dark surface, the sentence, and a close icon
  // button with the accessible name Dismiss (owner 2026-12-09 09:02).
  return (
    <div
      data-welcome-notice="1"
      role="region"
      aria-label="Terms notice"
      className={`welcome-notice relative z-30${closing ? ' welcome-notice-closing' : ''}`}
      ref={ref}
    >
      <div className="welcome-notice-card">
        <p className="welcome-notice-text">
          Spending rules locked on Kaspa. Connecting a wallet, signing, or deploying means you accept the{' '}
          <a href={WELCOME_DOCUMENTS.terms.href}>Terms</a>
          {' '}and{' '}
          <a href={WELCOME_DOCUMENTS.risk.href}>Risk Disclosure</a>.
          {privateWindow ? ' A private window remembers this for this visit only.' : ''}
        </p>
        <button
          type="button"
          className="welcome-notice-dismiss"
          aria-label="Dismiss"
          title="Dismiss"
          onClick={close}
        >
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
        </button>
      </div>
    </div>
  );
}

function ShellOrWelcome({ children }) {
  const location = useLocation();
  const [acceptance] = useState(() => readWelcomeAcceptance());
  const [noticeOpen, setNoticeOpen] = useState(() => !welcomeNoticeDismissed());
  const embed = String(location.pathname || '').startsWith('/embed/');
  const showNotice = noticeOpen && !acceptance && !embed && !isWelcomeOpenPath(location.pathname);
  useEffect(() => {
    const root = document.documentElement;
    if (showNotice) root.dataset.welcomeNoticeOpen = '1';
    else delete root.dataset.welcomeNoticeOpen;
    return () => { delete root.dataset.welcomeNoticeOpen; };
  }, [showNotice]);
  return (
    <>
      {showNotice ? (
        <WelcomeNotice
          onDismiss={() => {
            dismissWelcomeNotice();
            setNoticeOpen(false);
          }}
        />
      ) : null}
      {children}
    </>
  );
}

const LEARN_LINKS = [
  ['/readme', 'How Covex works'],
  ['/about', 'About Covex'],
  ['/whitepaper', 'Whitepaper'],
  ['/opcodes', 'Opcodes'],
  ['/kaspa', 'What is Kaspa'],
  ['/treasury', 'Placement payments'],
  ['/developers', 'Developer API'],
];

// Terms, Privacy and Risk read as Learn chapters (glass cards over the DAG) without joining the Learn strip.
const LEGAL_PATHS = new Set(['/terms', '/privacy', '/risk']);

function learnPage(pathname) {
  return LEARN_LINKS.some(([to]) => pathname === to);
}

function instrumentPage(pathname) {
  if (pathname.startsWith('/studio/c/')) return false; // covenant sites are not instrument pages
  if (pathname === '/' || pathname === '/pricing' || pathname === '/build' || pathname === '/sandbox') return true;
  if (learnPage(pathname)) return true;
  if (pathname === '/studio' || pathname.startsWith('/studio/')) return true;
  return /^\/covenant\/[^/]+\/studio/.test(pathname);
}

function AppChrome() {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [drawerLearnOpen, setDrawerLearnOpen] = useState(false);
  const location = useLocation();
  const {eligible} = useStudioProjects();
  const navSec = navSection(location.pathname); // one table lights the nav item
  const { hosted, settled, pageChrome } = useHostedSiteChrome();
  const studioWork = (/\/studio(\/|$)/.test(location.pathname) && !location.pathname.startsWith('/studio/c/')) || location.pathname === '/build' || location.pathname === '/sandbox' || location.pathname.startsWith('/sandbox');
  // The page editor only. Sandbox shares studioWork (it hides the footer) but
  // it is a long build page and must keep the window scroll.
  const studioEditor = /^\/covenant\/[^/]+\/studio\/?$/.test(location.pathname)
    || location.pathname === '/studio' || location.pathname === '/build'
    || /^\/studio\/[^/]+\/?$/.test(location.pathname);
  const routeSeen = useRef(location.pathname);
  const pathRef = useRef(location.pathname);
  pathRef.current = location.pathname;
  const embed = String(location.pathname || '').startsWith('/embed/');
  const ideMode = /^\/studio\/w\/[0-9a-fA-F]{64}\/?$/.test(location.pathname);
  const siteMode = !pageChrome && (hosted
    || embed
    || (covenantPublicSitePath(location.pathname) && !settled)
    || isEventRoute(location.pathname));

  // Close mobile menu on route change or escape
  useEffect(() => {
    const close = () => setMobileMenuOpen(false);
    window.addEventListener('popstate', close);
    const onKey = (e) => { if (e.key === 'Escape') setMobileMenuOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('popstate', close);
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  // Scrolled header (owner 2026-12-10): once the page is scrolled, the shared header gets a solid
  // backdrop so no page content shows through it. At the top it stays as it is, so the live DAG
  // shows behind the front page hero.
  useEffect(() => {
    const root = document.documentElement;
    let raf = 0;
    const read = () => {
      raf = 0;
      const y = window.scrollY || root.scrollTop || document.body.scrollTop || 0;
      if (y > 4) root.dataset.headerScrolled = '1';
      else delete root.dataset.headerScrolled;
    };
    const onScroll = () => { if (!raf) raf = window.requestAnimationFrame(read); };
    read();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      if (raf) window.cancelAnimationFrame(raf);
      delete root.dataset.headerScrolled;
    };
  }, [location.pathname]);

  // The shared design layer (styles/covex-ds.css) styles the Covex chrome only while the
  // Covex header shows, so event sites keep their own look.
  useEffect(() => {
    const root = document.documentElement;
    if (siteMode) delete root.dataset.cxChrome;
    else root.dataset.cxChrome = '1';
    return () => { delete root.dataset.cxChrome; };
  }, [siteMode]);

  useEffect(() => {
    const root = document.documentElement;
    if (studioWork) root.dataset.studioWork = '1';
    else delete root.dataset.studioWork;
    if (studioEditor) root.dataset.studioEditor = '1';
    else delete root.dataset.studioEditor;
    return () => {
      delete root.dataset.studioWork;
      delete root.dataset.studioEditor;
    };
  }, [studioWork, studioEditor]);

  useEffect(() => {
    const warmFrom = (event) => {
      const node = event.target && event.target.closest ? event.target.closest('a[href]') : null;
      if (!node) return;
      let path = '';
      try { path = barePath(new URL(node.href, window.location.origin).pathname); } catch { return; }
      warmRoute(path);
    };
    const openFromClick = (event) => {
      const next = sectionOpenPath(event, pathRef.current, window.location.pathname, window.location.origin);
      if (!next) return;
      warmRoute(next);
      const node = event.target && event.target.closest ? event.target.closest('a[href]') : null;
      if (node && node.closest('#mobile-nav-drawer')) setMobileMenuOpen(false);
      window.requestAnimationFrame(() => {
        if (barePath(window.location.pathname) !== next) return;
        try { window.scrollTo(0, 0); } catch { /* the page can stay where it is */ }
      });
    };
    document.addEventListener('pointerover', warmFrom);
    document.addEventListener('focusin', warmFrom);
    document.addEventListener('touchstart', warmFrom, { passive: true });
    document.addEventListener('click', openFromClick, true);
    return () => {
      document.removeEventListener('pointerover', warmFrom);
      document.removeEventListener('focusin', warmFrom);
      document.removeEventListener('touchstart', warmFrom);
      document.removeEventListener('click', openFromClick, true);
    };
  }, []);

  useEffect(() => {
    if (routeSeen.current === location.pathname) return;
    routeSeen.current = location.pathname;
    const el = document.getElementById('main-content');
    if (!el) return;
    let reduce = false;
    try { reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { reduce = false; }
    if (reduce) {
      el.style.animation = 'none';
      return;
    }
    el.style.animation = 'none';
    void el.offsetWidth;
    el.style.animation = 'covex-route-in 120ms ease-out';
  }, [location.pathname]);

  return (
          <>
          {/* WCAG 2.4.1 bypass-blocks: the first focusable element is a skip link, visually hidden
              until focused, that jumps keyboard / screen-reader users straight to <main> past the
              fixed nav. */}
          <a
            href={ideMode || ['/build','/studio'].includes(location.pathname) ? '#workspace-main' : '#main-content'}
            className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-[100] focus:px-4 focus:py-2.5 focus:rounded-xl focus:bg-kaspa-green focus:text-black focus:font-bold focus:text-sm focus:shadow-lg focus:outline-none focus:ring-2 focus:ring-white/40"
          >
            Skip to content
          </a>
          <DagBackground />
          {location.pathname === '/' && !siteMode ? (
            <>
              <KaspaDagEater />
              <DagPowCue />
            </>
          ) : null}
          <LegalGateHost />
          {siteMode ? null : (
          <nav className="site-header fixed top-0 w-full z-40">
            <div className="flex h-16 w-full items-center px-3 sm:px-6">
              <Link to="/" aria-label="Covex home" className="site-logo group flex min-h-11 shrink-0 items-center">
                <CovexLogo size={40} fit />
              </Link>

              {/* Desktop links sit on the right, with the same gaps, and the wallet stays at the edge. */}
              <div className="ml-auto hidden md:flex items-center">
                <div className="flex items-center gap-1">
                  <NavLink to="/explore" className={() => NL({ isActive: navSec === 'explore' })} aria-current={navSec === 'explore' ? 'page' : undefined}>Explore</NavLink>
                  <NavLink to="/build" className={() => NL({ isActive: navSec === 'build' })} aria-current={navSec === 'build' ? 'page' : undefined} title="Write, test and fund a covenant" aria-label="Build covenants">Build</NavLink>
                  {eligible && <NavLink to="/studio" className={() => NL({ isActive: navSec === 'studio' })} aria-current={navSec === 'studio' ? 'page' : undefined} title="Design and publish a funded covenant interface">Studio</NavLink>}
                  <NavLink to="/pricing" className={() => NL({ isActive: navSec === 'pricing' })} aria-current={navSec === 'pricing' ? 'page' : undefined}>Pricing</NavLink>
                  <LearnMenu />
                </div>
                <div className="ml-8 lg:ml-10 flex shrink-0 items-center gap-4">
                  <DagLiveToggle variant="header" />
                  <NetworkMigration />
                  <WalletButton />
                </div>
              </div>

              {/* Mobile controls: pause, wallet, menu. Fixed tracks so a
                  connected address cannot shove the logo into the pause control. */}
              <div className="site-header-tools md:hidden ml-auto">
                <DagLiveToggle variant="header" labeled />
                <WalletButton />
                <button
                  onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
                  className="site-header-menu covex-look-5 inline-flex items-center justify-center rounded-2xl border border-white/10 text-gray-300 hover:text-white light:text-slate-700 light:hover:text-slate-900 light:border-slate-300"
                  aria-label={mobileMenuOpen ? 'Close menu' : 'Open menu'}
                  aria-expanded={mobileMenuOpen}
                  aria-controls="mobile-nav-drawer"
                >
                  {mobileMenuOpen ? <X size={20} /> : <Menu size={20} />}
                </button>
              </div>
            </div>

            {/* Mobile Menu Drawer */}
            {mobileMenuOpen && (
              <div id="mobile-nav-drawer" className="cx-drawer md:hidden overflow-hidden rounded-b-2xl shadow-[0_24px_48px_rgba(0,0,0,0.6)]">
                <div className="max-w-6xl mx-auto px-4 pt-4 pb-5 text-sm">
                  <div className="cx-drawer-main">
                    <NavLink to="/explore" className={() => NL_MOBILE({ isActive: navSec === 'explore' })} aria-current={navSec === 'explore' ? 'page' : undefined} onClick={() => setMobileMenuOpen(false)}>Explore</NavLink>
                    <NavLink to="/build" className={() => NL_MOBILE({ isActive: navSec === 'build' })} aria-current={navSec === 'build' ? 'page' : undefined} onClick={() => setMobileMenuOpen(false)} title="Write, test and fund a covenant" aria-label="Build covenants">Build</NavLink>
                  {eligible && <NavLink to="/studio" className={() => NL_MOBILE({ isActive: navSec === 'studio' })} aria-current={navSec === 'studio' ? 'page' : undefined} onClick={() => setMobileMenuOpen(false)} title="Design and publish a funded covenant interface">Studio</NavLink>}
                    <NavLink to="/pricing" className={() => NL_MOBILE({ isActive: navSec === 'pricing' })} aria-current={navSec === 'pricing' ? 'page' : undefined} onClick={() => setMobileMenuOpen(false)}>Pricing</NavLink>
                  </div>
                  <button
                    type="button"
                    className="cx-drawer-learn-toggle"
                    aria-expanded={drawerLearnOpen}
                    aria-controls="mobile-learn-list"
                    aria-label="Docs"
                    onClick={() => setDrawerLearnOpen((v) => !v)}
                  >
                    Docs <ChevronDown size={14} className={`transition-transform duration-200 ${drawerLearnOpen ? 'rotate-180' : ''}`} aria-hidden="true" />
                  </button>
                  {drawerLearnOpen ? (
                    <div className="cx-drawer-learn" id="mobile-learn-list">
                      <NavLink to="/about" className={NL_MOBILE} onClick={() => setMobileMenuOpen(false)}>About Covex</NavLink>
                      <NavLink to="/readme" className={NL_MOBILE} onClick={() => setMobileMenuOpen(false)}>How Covex works</NavLink>
                      <NavLink to="/kaspa" className={NL_MOBILE} onClick={() => setMobileMenuOpen(false)}>What is Kaspa</NavLink>
                      <NavLink to="/whitepaper" className={NL_MOBILE} onClick={() => setMobileMenuOpen(false)}>Whitepaper</NavLink>
                      <NavLink to="/opcodes" className={NL_MOBILE} onClick={() => setMobileMenuOpen(false)}>Opcodes</NavLink>
                      <NavLink to="/treasury" className={NL_MOBILE} onClick={() => setMobileMenuOpen(false)}>Placement payments</NavLink>
                      <NavLink to="/developers" className={NL_MOBILE} onClick={() => setMobileMenuOpen(false)}>Developer API</NavLink>
                      <NavLink to="/recover" className={NL_MOBILE} onClick={() => setMobileMenuOpen(false)}>Recover funds</NavLink>
                    </div>
                  ) : null}
                </div>
              </div>
            )}
          </nav>
          )}
          {!ideMode && siteMode && !isEventRoute(location.pathname) ? (
            <div className="fixed right-3 top-3 z-[45] pt-[env(safe-area-inset-top,0px)]">
              <DagLiveToggle variant="header" labeled />
            </div>
          ) : null}

          {/* Explore and Details are siblings of the header, not nested in the
              padded shell, so a hall page cannot bury the back control. Event
              routes hide the product header the same way a covenant site does. */}
          {ideMode ? null : <ExploreReturn headerHidden={siteMode} />}
          <div className={siteMode ? '' : 'pt-site-header'} data-site-mode={siteMode ? '1' : '0'}>
            {/* Build-steps rail lives in the content flow (not inside the fixed nav)
                so it occupies layout height and never overlaps the page heading.
                It sticks just below the 64px header on scroll. */}
            {siteMode ? null : <BuildStepsRail />}
            {/* Landmark target for the skip link. tabIndex={-1} lets the skip link move focus here
                without making <main> a tab stop in normal navigation. */}
            {/* Studio drawers are position:fixed inside this landmark. A z-10 here
                traps them under the site header (z-40), so their close control is dead. */}
            <main id="main-content" tabIndex={-1} className={`${studioWork ? 'relative outline-none' : 'relative z-10 outline-none'}${instrumentPage(location.pathname) ? ' instrument-page' : ''}${learnPage(location.pathname) ? ' learn-page' : ''}${LEGAL_PATHS.has(location.pathname) ? ' learn-page legal-page' : ''}`}>
            <MintTitles />
            {siteMode ? null : <LearnNav />}
            <RouteErrorBoundary>
            <Suspense key={location.pathname} fallback={location.pathname === '/design' ? <div style={{minHeight:'90dvh',padding:'8vh 6vw'}} role="status">Loading covenant editor…</div> :
              ['/build', '/sandbox'].includes(location.pathname) ? (
                <div id="build-desk" className="build-page max-w-[1440px] mx-auto px-4 sm:px-6 pt-6 pb-40" role="status">
                  <h1 className="desk-heading">Build a <span className="text-kaspa-green light:text-teal-700">covenant</span></h1>
                  <span className="sr-only">Loading the covenant editor…</span>
                  <div className="skeleton h-12 mt-3 rounded-xl" />
                  <div className="skeleton h-80 mt-4 rounded-xl" />
                </div>
              ) : (
              <div className="max-w-3xl mx-auto px-4 py-16 space-y-4" aria-hidden="true">
                <div className="skeleton h-9 w-2/5 rounded-xl" />
                <div className="skeleton h-4 w-3/4 rounded" />
                <div className="skeleton h-64 w-full rounded-2xl" />
                <div className="skeleton h-4 w-1/2 rounded" />
                <div className="skeleton h-4 w-2/3 rounded" />
              </div>
              )
            }>
            <Routes>
              <Route path="/" element={<Explorer />} />
              {/* Fix is consolidated into Page Studio; preserve the id where present. */}
              <Route path="/fix" element={<FixToStudioRedirect />} />
              {/* /covenant was leftover demo scaffolding ("Demo not found" with no param);
                  send it to the sandbox builder. */}
              <Route path="/covenant" element={<Navigate to="/sandbox" replace />} />
              <Route path="/covenant/:id" element={<RemovedPageGate params={["id"]}><HouseCovenantGate><CovenantInteractive /></HouseCovenantGate></RemovedPageGate>} />
              <Route path="/covenant/:id/fix" element={<FixToStudioRedirect />} />
              <Route path="/covenant/e/:id" element={<EventShareRedirect />} />
              <Route path="/covenant/e/:id/:covenantId" element={<EventShareRedirect />} />
              <Route path="/kaspa" element={<WhatIsKaspaPage />} />
              <Route path="/pricing" element={<Pricing />} />
              <Route path="/terms" element={<Terms />} />
              <Route path="/privacy" element={<Privacy />} />
              <Route path="/risk" element={<Risk />} />
              <Route path="/cosign" element={<Suspense fallback={null}><CosignPage /></Suspense>} />
              {/* no Claim page. /claim and /claim?q=... open Build's claim section. */}
              <Route path="/claim" element={<ClaimToBuild />} />
              <Route path="/studio/s/:hash" element={<Suspense fallback={null}><ClaimRoute /></Suspense>} />
              <Route path="/studio/p/:key" element={<Suspense fallback={null}><ProjectSite /></Suspense>} />
              <Route path="/studio/publish" element={<PublishRoute />} />
              <Route path="/studio/w/:cid" element={<Suspense fallback={null}><StudioIDE /></Suspense>} />
              <Route path="/studio/w/:cid/classic" element={<Suspense fallback={null}><StudioIDE /></Suspense>} />
              <Route path="/studio/my-covenants" element={<Suspense fallback={null}><MyCovenants /></Suspense>} />
              <Route path="/studio/manage" element={<Suspense fallback={null}><StudioManage /></Suspense>} />
              {/* Short link to the offline recovery tool (a static file outside the
                  SPA, so this is a hard location change, not a <Navigate>). */}
              <Route path="/tool" element={<ColdRecoveryRedirect />} />
              <Route path="/explore" element={<Explorer exploreOnly />} />
              <Route path="/deploy" element={<DeployRedirect />} />
              {/* The old spend form went with the Claim page; spending a lock you hold keys to is Recover. */}
              <Route path="/deploy/enforced" element={<Navigate to="/recover" replace />} />
              <Route path="/deploy/paid" element={<Navigate to="/recover" replace />} />
              {/* /paid-builder was an orphan duplicate; the live paid path is /premium. */}
              <Route path="/paid-builder" element={<Navigate to="/premium" replace />} />
              <Route path="/premium" element={<Navigate to="/sandbox?paid=1" replace />} />
              {/* Retired standalone routes keep old bookmarks working. Covenant pages are
                  designed with Studio tools at /covenant/:id/studio. */}
              {/* design stream: /studio is the workspace shell; with no covenant it shows the picker. */}
              <Route path="/studio" element={<Suspense fallback={null}><StudioLanding /></Suspense>} />
              <Route path="/studio/games" element={<StudioGames />} />
              <Route path="/studio/games/chess/:hash/:gtx" element={<RemovedPageGate params={["gtx"]}><ChessGamePage /></RemovedPageGate>} />
              {import.meta.env.DEV ? <Route path="/dev/chess-play" element={<ChessPlayFixturePage />} /> : null}
              <Route path="/studio/games/:kind" element={<StudioKindRoute />} />
              {/* the built-in raffle lobby is gone; single old raffles keep their page to settle. */}
              <Route path="/studio/c/raffle" element={<Navigate to="/explore" replace />} />
              <Route path="/studio/c/raffle/:covenantId" element={<RemovedPageGate params={["covenantId"]}><RaffleSite /></RemovedPageGate>} />
              <Route path="/c" element={<ShortSiteRedirect />} />
              <Route path="/c/chess/:hash/:gtx" element={<ChessShortRedirect />} />
              <Route path="/studio/c/chess/:hash/:gtx" element={<ChessShortRedirect />} />
              <Route path="/studio/c/:kind" element={<RemovedPageGate params={["kind"]}><EventRoute /></RemovedPageGate>} />
              <Route path="/studio/c/:kind/:covenantId" element={<RemovedPageGate params={["kind", "covenantId"]}><EventRoute /></RemovedPageGate>} />
              <Route path="/c/:kind" element={<ShortSiteRedirect />} />
              <Route path="/c/:kind/:covenantId" element={<ShortSiteRedirect />} />
              <Route path="/studio/:id" element={<StudioWorkspace />} />
              <Route path="/templates" element={<Navigate to="/sandbox" replace />} />
              <Route path="/learn" element={<Navigate to="/about" replace />} />
              <Route path="/markets" element={<Navigate to="/" replace />} />
              <Route path="/markets/:id" element={<Navigate to="/sandbox#claim" replace />} />
              <Route path="/pools" element={<Navigate to="/" replace />} />
              <Route path="/raffle" element={<Navigate to="/" replace />} />
              <Route path="/raffle-king" element={<Navigate to="/sandbox#claim" replace />} />
              <Route path="/raffle/:id" element={<Navigate to="/sandbox#claim" replace />} />
              <Route path="/vault" element={<Navigate to="/" replace />} />
              <Route path="/switch" element={<Navigate to="/" replace />} />
              <Route path="/sealed" element={<Navigate to="/" replace />} />
              <Route path="/gift" element={<Navigate to="/" replace />} />
              <Route path="/agree" element={<Navigate to="/" replace />} />
              <Route path="/predict" element={<Navigate to="/" replace />} />
              <Route path="/design" element={<LogicStudio />} />
              <Route path="/activity" element={<ActivityCenter />} />
              <Route path="/sandbox" element={<BuildAlias />} />
              {/* The nav says Build, so /build opens it with the same query (step, rule, s). */}
              <Route path="/build" element={<StudioLanding build />} />
              {/* Retired standalone routes redirect into Build so any bookmark/deep-link
                  lands somewhere real. */}
              <Route path="/zk-studio" element={<Navigate to="/sandbox" replace />} />
              <Route path="/zk" element={<Navigate to="/sandbox" replace />} />
              {/* /zk-market and /zk-market/job/:id were public and sitemapped. They
                  stay on their own address and say the market is closed. */}
              <Route path="/zk-market" element={<Navigate to="/" replace />} />
              <Route path="/zk-market/job/:id" element={<Navigate to="/" replace />} />
              {/* Experimental covenant composer, kill-switched OFF by default
                  (VITE_COVEX_COMPOSER). The flag-off path stays on this address
                  and says the composer is switched off. No nav or footer link
                  points here. */}
              <Route path="/composer" element={<Navigate to="/studio" replace />} />
              <Route path="/readme" element={<Readme />} />
              <Route path="/about" element={<About />} />
              <Route path="/recover" element={<Recover />} />
              <Route path="/advanced" element={<Navigate to="/sandbox?phase=logic" replace />} />
              <Route path="/address/:addr" element={<AddressPortfolio />} />
              <Route path="/whitepaper" element={<Whitepaper />} />
              <Route path="/guide" element={<Navigate to="/sandbox" replace />} />
              <Route path="/opcodes" element={<OpcodeCookbook />} />
              <Route path="/cookbook" element={<Navigate to="/opcodes" replace />} />
              <Route path="/atlas" element={<Navigate to="/opcodes" replace />} />
              <Route path="/chess" element={<Navigate to="/" replace />} />
              <Route path="/tictactoe" element={<Navigate to="/" replace />} />
              <Route path="/kaspa-chess-event" element={<Navigate to="/" replace />} />
              <Route path="/checkers" element={<Navigate to="/" replace />} />
              <Route path="/treasury" element={<Treasury />} />
              <Route path="/developers" element={<Developers />} />
              <Route path="/covenant/:id/studio" element={<RemovedPageGate params={["id"]}><HouseCovenantGate><CovenantStudio /></HouseCovenantGate></RemovedPageGate>} />
              {/* Embeddable read-only covenant widget for external sites (chrome-free fixed overlay).
                  Framing is allowed for /embed paths via nginx (CSP frame-ancestors *). */}
              <Route path="/embed/covenant/:id" element={<RemovedPageGate params={["id"]}><HouseCovenantGate><CovenantEmbed /></HouseCovenantGate></RemovedPageGate>} />
              {/* Catch-all: any unknown path (incl. removed stubs) -> branded 404, never a blank page. */}
              <Route path="*" element={<NotFound />} />
            </Routes>
            </Suspense>
            </RouteErrorBoundary>
            </main>
          </div>

          {siteMode || studioWork ? null : (
          <footer className="site-footer relative z-10 mt-16 text-xs text-white/80">
            {/* Same Covex lockup as the header, as a quiet brand block above the columns. No line or back-to-top button. */}
            <div className="site-footer-bg" aria-hidden="true" />
            <div className="relative max-w-6xl mx-auto px-5 sm:px-6 pt-14 pb-10 lg:pt-20 lg:pb-12">
              <Link to="/" aria-label="Covex home" className="site-footer-brand mb-8 lg:mb-10 inline-flex min-h-11 items-center">
                <CovexLogo size={32} />
              </Link>
              {/* Four groups, each a short list. Two columns on a phone, four on
                  a wide screen; headings in Kaspa teal. The offline tool sits with the other
                  ways to move coins, so there is no separate Offline column. */}
              <div className="site-footer-groups grid grid-cols-2 gap-x-6 gap-y-8 lg:grid-cols-4 lg:gap-x-10 text-left">
                {[
                  ['Use Covex', [
                    ['Explore', '/'],
                    ['Build', '/build'],
                    ...(eligible ? [['Studio', '/studio']] : []),
                    ['Pricing', '/pricing'],
                    ['Recover funds', '/recover'],
                    ['Offline tool', '/tool'],
                  ]],
                  ['Docs', [
                    ['About Covex', '/about'],
                    ['How Covex works', '/readme'],
                    ['What is Kaspa', '/kaspa'],
                    ['Whitepaper', '/whitepaper'],
                  ]],
                  ['Reference', [
                    ['Opcodes', '/opcodes'],
                    ['Developer API', '/developers'],
                    ['Placement payments', '/treasury'],
                  ]],
                  ['Legal', [
                    ['Terms', '/terms'],
                    ['Privacy', '/privacy'],
                    ['Risk disclosure', '/risk'],
                  ]],
                ].map(([group, links]) => (
                  <nav key={group} aria-label={group} className="min-w-0">
                    <p className="site-footer-heading mb-2 lg:mb-3 text-[11px] font-semibold uppercase tracking-[0.16em] text-[#70C7BA] light:text-teal-700">{group}</p>
                    <ul className="site-footer-links flex flex-col">
                      {links.map(([label, to]) => (
                        <li key={to + label}>
                          <Link
                            to={to}
                            className="inline-flex min-h-11 min-w-11 lg:min-h-9 lg:min-w-0 items-center text-[14px] lg:text-[13px] text-white/55 hover:text-white light:text-slate-500 light:hover:text-slate-900 transition-colors"
                          >
                            {label}
                          </Link>
                        </li>
                      ))}
                    </ul>
                  </nav>
                ))}
              </div>

              <div className="site-footer-base mt-12 lg:mt-16">
                <div className="min-w-0">
                  <p className="max-w-[48rem] text-[12px] leading-5 text-white/45 light:text-slate-500">
                    Funds sit in covenants on Kaspa, and each covenant settles by its own rules. Covex never holds your keys and never decides an outcome.
                  </p>
                  <p className="site-footer-meta mt-2.5 flex flex-wrap items-center gap-x-4 sm:gap-x-6 gap-y-0 text-[11px] leading-none text-white/35 light:text-slate-400">
                    <span className="inline-flex h-11 lg:h-9 items-center">© 2026 Covex</span>
                    <span className="inline-flex h-11 lg:h-9 items-center">
                      <a
                        href="https://x.com/covexstudio"
                        target="_blank"
                        rel="noreferrer"
                        aria-label="Covex on X"
                        className="inline-flex h-11 lg:h-9 items-center gap-1.5 whitespace-nowrap text-white/35 hover:text-white light:text-slate-400 light:hover:text-slate-900 transition-colors"
                      >
                        <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" fill="currentColor">
                          <path d="M18.901 1.153h3.68l-8.04 9.19L24 22.846h-7.406l-5.8-7.584-6.638 7.584H.474l8.6-9.83L0 1.154h7.594l5.243 6.932ZM17.61 20.644h2.039L6.486 3.24H4.298Z" />
                        </svg>
                        @covexstudio
                      </a>
                    </span>
                    <span className="inline-flex h-11 lg:h-9 items-center">
                      <a
                        href="https://github.com/CovexStudio/Covex"
                        target="_blank"
                        rel="noreferrer"
                        aria-label="Covex on GitHub"
                        className="inline-flex h-11 lg:h-9 items-center gap-1.5 whitespace-nowrap text-white/35 hover:text-white light:text-slate-400 light:hover:text-slate-900 transition-colors"
                      >
                        <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" fill="currentColor">
                          <path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" />
                        </svg>
                        GitHub
                      </a>
                    </span>
                  </p>
                </div>
              </div>
            </div>
          </footer>
          )}
          </>
  );
}

export default function App() {
  return (
    <ThemeProvider>
      <ToastProvider>
      <WalletProvider>
        {/* A transition keeps the previous page, including Build, mounted until
            the next file loads. Build keeps rendering, so Pricing never gets a
            turn. Sync updates show the pressed section immediately. */}
        <BrowserRouter useTransitions={false}>
          <HostedSiteChromeProvider>
            <RouteMeta />
            <ShellOrWelcome>
              <StudioProjectsProvider><AppChrome /></StudioProjectsProvider>
            </ShellOrWelcome>
          </HostedSiteChromeProvider>
        </BrowserRouter>
      </WalletProvider>
      </ToastProvider>
    </ThemeProvider>
  );
}
