import { personalFormat } from '../lib/personalDisplay.js';
import { describe, it, expect, beforeAll } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement as e, Component } from 'react';
import { installBrowserEnvStub } from './helpers/browserEnvStub.js';
import { eagerClosure, relFromSrc } from './helpers/eagerGraphWalker.js';

// ── RUNTIME SMOKE ORACLE (incident f3923364 class) ──────────────────────────
//
// Incident: commit f3923364 used `useCallback` inside WalletButton.jsx without
// importing it. Every browser crashed app-wide at first render, yet all gates
// stayed green because no test ever EXECUTED the real WalletButton render path
// through its real import graph (existing tests mocked it or pinned source
// text), and the net lint ratchet absorbed the one new no-undef error.
//
// This suite makes that class of failure impossible to pass green again:
// it SSR-renders (renderToStaticMarkup) the app's REAL eager components with
// their REAL imports - no src/ module is mocked, only environment boundaries
// (network / storage / window shell, see helpers/browserEnvStub.js). An
// identifier that is used but not imported throws a ReferenceError during
// render and fails the suite, naming the component.
//
// Server rendering does not run error boundaries (getDerivedStateFromError is
// client-only), so nothing inside App can swallow the throw - proven below in
// the "verify the verifier" block.

installBrowserEnvStub();

// Providers / router, loaded AFTER the env stub is installed (dynamic imports
// keep module-evaluation order explicit; static imports of src/ modules would
// hoist above the stub installation).
const P = {};
beforeAll(async () => {
  P.router = await import('react-router-dom');
  P.theme = await import('../components/ThemeProvider.jsx');
  P.toast = await import('../components/ToastProvider.jsx');
  P.wallet = await import('../components/WalletContext.jsx');
}, 30000);

// Wrap a component the way App does: theme + toast + wallet providers and a
// real (memory) router. All four are REAL src/ or react-router modules.
const wrapAll = (node, initialEntries = ['/']) =>
  e(P.theme.ThemeProvider, null,
    e(P.toast.ToastProvider, null,
      e(P.wallet.WalletProvider, null,
        e(P.router.MemoryRouter, { initialEntries }, node))));

// ── Coverage table ───────────────────────────────────────────────────────────
// Every component module in the eager static closure (main.jsx -> App.jsx ->
// eager pages/components, per the same walker eagerEntryGraph.lazyChess.test.js
// pins) MUST have an entry here, plus the explicitly-required StickyActionRail
// (lazy-route component, rendered by covenant pages). The completeness test
// below goes red if a new eager component ships without smoke coverage.
//
// mode 'ssr'    = real renderToStaticMarkup of the real component.
// mode 'import' = real dynamic import + export-shape check, for modules that
//                 export no renderable component (reason documented per entry).
const COVERAGE = [
  {
    file: 'components/details/DetailsSheet.jsx', mode: 'ssr',
    note: 'closed inspector has an explicit dialog owner and accessible name',
    load: () => import('../components/details/DetailsSheet.jsx'),
    element: m => e(m.default, {icon:true}),
    check: html => {
      expect(html).toContain('aria-label="Details"');
      expect(html).toContain('aria-controls="covex-details-sheet"');
      expect(html).toContain('aria-expanded="false"');
    },
  },
  {
    file: 'components/details/PageDetails.jsx', mode: 'ssr',
    note: 'a public page without an open event offers no inspector or empty slot',
    load: () => import('../components/details/PageDetails.jsx'),
    element: m => wrapAll(e(m.DetailsProvider,null,e(m.PageDetails,{path:'/pricing'}))),
    check: html => expect(html).not.toMatch(/data-covex-details-control=|cx-details-slot/),
  },
  {
    file: 'components/StudioProjects.jsx',
    mode: 'ssr',
    note: 'disconnected Studio eligibility with the site router and wallet',
    load: async () => ({...await import('../components/StudioProjects.jsx'), ...await import('../components/studioProjectContext.js')}),
    element: (m) => wrapAll(e(m.StudioProjectsProvider,null,e(()=>e('span',null,m.useStudioProjects().eligible?'shown':'hidden')))),
    check: (html) => expect(html).toContain('hidden'),
  },
  {
    file: 'components/LocalLockReview.jsx', mode: 'ssr',
    note: 'local signing review displays exact rows and explicit refusal',
    load: () => import('../components/LocalLockReview.jsx'),
    element: m => e(m.default, {quote:{title:'Review payment', action:'Approve', rows:[['Fee','0.01 KAS']]}}),
    check: html => {
      expect(html).toContain('Cancel');
      expect(html).toContain('Approve');
      expect(html).toContain('0.01 KAS');
    },
  },
  {
    file: 'pages/PersonalDisplay.jsx', mode: 'ssr',
    note: 'regional display offers time zone and number controls',
    load: () => import('../pages/PersonalDisplay.jsx'),
    element: m => e(P.router.MemoryRouter, null, e(m.default, {display:personalFormat({}), section:'explore'})),
    check: html => {
      expect(html).toContain('Regional display');
      expect(html).toContain('Time zone');
    },
  },
  {
    file: 'pages/DiscoveryTools.jsx',
    mode: 'ssr',
    note: 'directory exposes the full public search and precise result count',
    load: () => import('../pages/DiscoveryTools.jsx'),
    element: (m) => e(P.router.MemoryRouter, null, e(m.DiscoveryTools, {
      ready: true, directory: { display:personalFormat({}), mutes:{ids:new Set()}, filters: { query: '', creator: '', saved: false },
        rows: [], total: 0, saved: true, savedHere: 0 }, enforcementLabels: {},
    })),
    check: (html) => {
      expect(html).toContain('Explore listings');
      expect(html).toContain('0 live events');
      expect(html).not.toContain('<select');
      expect(html).toContain('data-listed-count="0"');
      expect(html).not.toMatch(/Search all listings|Saved · 0|Regional display|Copy filter link/);
    },
  },
  {
    file: 'App.jsx',
    mode: 'ssr',
    note: 'first paint is the shell plus a dismissible terms notice',
    load: () => import('../App.jsx'),
    element: (m) => {
      localStorage.removeItem('covex.welcome.v1');
      return e(m.default);
    },
    check: (html) => {
      expect(html).toContain('data-welcome-notice="1"');
      expect(html).toContain('Spending rules locked on Kaspa');
      expect(html).toContain('covex-wordmark.svg');
      expect(html).toContain('Connect wallet');
      expect(html).not.toContain('Welcome to COVEX');
    },
  },
  {
    file: 'pages/Explorer.jsx',
    mode: 'ssr',
    note: 'eager homepage route, wrapped in real providers + MemoryRouter',
    load: () => import('../pages/Explorer.jsx'),
    element: (m) => wrapAll(e(m.default)),
    check: (html) => expect(html.length).toBeGreaterThan(500),
  },
  {
    file: 'components/WalletButton.jsx',
    mode: 'ssr',
    note: 'the incident component, rendered standalone through real WalletProvider',
    load: () => import('../components/WalletButton.jsx'),
    element: (m) => wrapAll(e(m.default)),
    check: (html) => expect(html).toContain('Connect wallet'),
  },
  {
    file: 'components/StickyActionRail.jsx',
    mode: 'ssr',
    note: 'explicitly required; Review in your wallet + Share. Connect lives in the page header.',
    load: () => import('../components/StickyActionRail.jsx'),
    element: (m) => wrapAll(e(m.default, { covenant: { id: 'smoke' }, primaryLabel: 'Stake' })),
    check: (html) => {
      expect(html).toContain('Stake');
      expect(html).toContain('Share');
      expect(html).not.toContain('CONNECT');
    },
  },
  {
    file: 'components/WalletContext.jsx',
    mode: 'ssr',
    note: 'WalletProvider itself with a child probe',
    load: () => import('../components/WalletContext.jsx'),
    element: (m) => e(m.WalletProvider, null, e('div', null, 'wallet-provider-probe')),
    check: (html) => expect(html).toContain('wallet-provider-probe'),
  },
  {
    file: 'components/BuildStepsRail.jsx',
    mode: 'ssr',
    note: 'returns null off the build flow; render must still not throw',
    load: () => import('../components/BuildStepsRail.jsx'),
    element: (m) => wrapAll(e(m.default)),
    check: (html) => expect(typeof html).toBe('string'),
  },
  {
    file: 'components/CopyButton.jsx',
    mode: 'ssr',
    load: () => import('../components/CopyButton.jsx'),
    element: (m) => e(m.default, { value: 'kaspa:smoke', label: 'Copy smoke' }),
    check: (html) => expect(html).toContain('button'),
  },
  {
    file: 'components/CovexLogo.jsx',
    mode: 'ssr',
    load: () => import('../components/CovexLogo.jsx'),
    element: (m) => e(m.default, { size: 30 }),
    check: (html) => expect(html).toContain('covex-wordmark.svg'),
  },
  {
    file: 'components/HeaderTierMark.jsx',
    mode: 'ssr',
    note: 'paid-tier Membership row in the account panel',
    load: () => import('../components/HeaderTierMark.jsx'),
    element: (m) => wrapAll(e(m.default)),
    check: (html) => expect(typeof html).toBe('string'),
  },

  {
    file: 'components/SiteTerminalInspectButton.jsx',
    mode: 'import',
    why: 'Explore-bar Details control; SSR without the hosted chrome host is empty',
    load: () => import('../components/SiteTerminalInspectButton.jsx'),
    verify: (m) => expect(m.default || m.SiteTerminalInspectButton).toBeTypeOf('function'),
  },
  {
    file: 'components/EventStudioCard.jsx',
    mode: 'ssr',
    load: () => import('../components/EventStudioCard.jsx'),
    element: (m) => e(P.router.MemoryRouter, null, e(m.default, {
      to: '/raffle',
      name: 'Smoke draw',
      hook: 'Open the page',
      status: 'Open',
      foot: 'Open',
    })),
    check: (html) => expect(html).toContain('Smoke draw'),
  },
  {
    file: 'lib/studioCover.jsx',
    mode: 'ssr',
    note: 'Explore draws a Coin cover on a card; the art renders from a list row alone',
    load: () => import('../lib/studioCover.jsx'),
    element: (m) => e(m.CoverArt, { art: 'ledger', facts: m.coverFactsFromRow({ block_daa_score: 600229588 }, 600240000, 1), compact: true }),
    check: (html) => expect(html).toContain('600,240,000'),
  },
  {
    file: 'components/FooterRecoveryCard.jsx',
    mode: 'ssr',
    note: 'the Offline footer column: the HTML download has to survive Covex being gone',
    load: () => import('../components/FooterRecoveryCard.jsx'),
    element: (m) => wrapAll(e(m.default)),
    check: (html) => {
      expect(html).toContain('/tools/cold-recovery/20261220-r2/covex-cold-recovery.html');
      expect(html).toContain('download');
      expect(html).toContain('/tool');
    },
  },
  {
    file: 'components/DagBackground.jsx',
    mode: 'ssr',
    note: 'live-DAG backdrop; iframe layers only mount in effects',
    load: () => import('../components/DagBackground.jsx'),
    element: (m) => e(m.default),
    check: (html) => expect(typeof html).toBe('string'),
  },
  {
    file: 'components/DagPowCue.jsx',
    mode: 'ssr',
    note: 'home DAG Fastest proof of work cue. Pause lives in the header.',
    load: () => import('../components/DagPowCue.jsx'),
    element: (m) => e(m.default),
    check: (html) => {
      expect(html).toContain('Fastest proof of work');
      expect(html).toContain('data-testid="dag-pow-cue"');
      expect(html).not.toContain('data-testid="dag-pause-toggle"');
    },
  },
  {
    file: 'components/KaspaDagEater.jsx',
    mode: 'ssr',
    note: 'Kaspa lockup stays out of the document until the live DAG is moving',
    load: () => import('../components/KaspaDagEater.jsx'),
    element: (m) => wrapAll(e(m.default)),
    check: (html) => {
      expect(html).not.toContain('data-testid="kaspa-eater"');
      expect(html).not.toContain('kaspa-disc.png');
    },
  },
  {
    file: 'components/DagLiveToggle.jsx',
    mode: 'ssr',
    note: 'Explore control that pauses backdrop motion. Default is playing, so the smoke test asserts Pause, a released pressed state, and no third-party host',
    load: () => import('../components/DagLiveToggle.jsx'),
    element: (m) => e(m.default),
    check: (html) => {
      expect(html).toContain('Pause');
      expect(html).toContain('data-testid="dag-pause-toggle"');
      expect(html).toContain('aria-pressed="false"');
      expect(html).not.toContain('Still DAG');
      expect(html).not.toContain('kgi.kaspad.net');
    },
  },
  {
    file: 'components/SiteUpdateNotice.jsx',
    mode: 'ssr',
    note: 'Reload is offered only after a stale controller is detected in this document.',
    load: () => import('../components/SiteUpdateNotice.jsx'),
    element: (m) => e(m.default),
    check: (html) => expect(html).toBe(''),
  },
  {
    file: 'components/ErrorBoundary.jsx',
    mode: 'ssr',
    load: () => import('../components/ErrorBoundary.jsx'),
    element: (m) => e(m.default, null, e('div', null, 'boundary-child-probe')),
    check: (html) => expect(html).toContain('boundary-child-probe'),
  },
  {
    file: 'components/LazyQRCode.jsx',
    mode: 'ssr',
    note: 'Suspense-gated qrcode.react wrapper: SSR renders the sized QrFallback placeholder (the lazy chunk stays out of the eager graph)',
    load: () => import('../components/LazyQRCode.jsx'),
    element: (m) => e(m.default, { value: 'kaspa:smoke', size: 64 }),
    check: (html) => expect(html).toContain('animate-pulse'),
  },
  {
    file: 'components/MotionStaggerGrid.jsx',
    mode: 'ssr',
    note: 'framer-motion stays behind React.lazy; prefersReduced renders the dependency-free PlainGrid directly',
    load: () => import('../components/MotionStaggerGrid.jsx'),
    element: (m) => e(m.default, { className: 'smoke-grid', items: ['a'], renderItem: () => e('div', null, 'stagger-probe'), keyFor: (_it, i) => i, prefersReduced: true }),
    check: (html) => expect(html).toContain('stagger-probe'),
  },
  {
    file: 'components/RouteMeta.jsx',
    mode: 'import',
    why: 'reads useLocation() from react-router and mutates document head in effects; SSR without a Router provider throws by design. The real import still executes the module top-level.',
    load: () => import('../components/RouteMeta.jsx'),
    verify: (m) => expect(typeof m.default).toBe('function'),
  },
  {
    file: 'components/LegalModal.jsx',
    mode: 'ssr',
    load: () => import('../components/LegalModal.jsx'),
    element: (m) => e(m.default, { onAccept: () => {} }),
    check: (html) => expect(html).toMatch(/legal/i),
  },
  {
    file: 'components/LegalGateHost.jsx',
    mode: 'ssr',
    note: 'the action-triggered gate host renders NOTHING until requireAcceptance() fires - empty markup IS the pass',
    load: () => import('../components/LegalGateHost.jsx'),
    element: (m) => e(m.default),
    check: (html) => expect(html).toBe(''),
  },
  {
    file: 'components/ExplorerLink.jsx',
    mode: 'ssr',
    load: () => import('../components/ExplorerLink.jsx'),
    element: (m) => e(m.ExplorerLink, { kind: 'txid', value: 'bb'.repeat(32), network: 'mainnet' }, 'Check transaction'),
    check: (html) => {
      expect(html).toContain('href="https://kaspa.stream/transactions/' + 'bb'.repeat(32) + '"');
      expect(html).toContain('rel="noopener noreferrer"');
    },
  },
  {
    file: 'components/ExploreGameCards.jsx',
    mode: 'ssr',
    note: 'template cards render before gameplay, transactions and approval code load',
    load: () => import('../components/ExploreGameCards.jsx'),
    element: m => wrapAll(e(m.GameTemplateCard, { game: { key: 'chess', art: 'chessboard', title: 'Chess', waiting: [], active: [] } })),
    check: html => {
      expect(html).toContain('/studio/games/chess');
      expect(html).toContain('cgp-chess-art');
      expect(html).toContain('Play now');
    },
  },
  {
    file: 'components/ExploreCovenantGames.jsx',
    mode: 'ssr',
    note: 'covenant game cards inside the Explore list; no chain coin, no card',
    load: () => import('../components/ExploreCovenantGames.jsx'),
    element: (m) => wrapAll(e(m.default)),
    check: (html) => {
      expect(html).not.toContain('cg-card');
    },
  },
  {
    file: 'components/SpendApproval.jsx',
    mode: 'ssr',
    note: 'an unknown spend can be checked without requesting another signature',
    load: () => import('../components/SpendApproval.jsx'),
    element: (m) => wrapAll(e(m.SpendFeedback, {flow:{txid:'23'.repeat(32),error:'Unknown submission',retry:'sign'},retry:()=>{}})),
    check: (html) => {
      expect(html).toContain('Check confirmation');
      expect(html).not.toContain('Retry Sign');
    },
  },
  {
    file: 'components/EventRoundImport.jsx',
    mode: 'ssr',
    note: 'public evidence can be supplied before a transaction is prepared',
    load: () => import('../components/EventRoundImport.jsx'),
    element: (m) => e(m.default, {kind:'price_event',entry:'propose',row:{},busy:false}),
    check: (html) => {
      expect(html).toContain('Import a signed round');
      expect(html).toContain('Verify pasted round');
      expect(html).toContain('type="file"');
      expect(html).not.toContain('Prepare transaction');
    },
  },
  {
    file: 'components/GamePlay.jsx',
    mode: 'import',
    why: 'tic tac toe play panel and create signing; rendered inside the game sheet only',
    load: () => import('../components/GamePlay.jsx'),
    verify: (m) => expect(m.TicPlayPanel).toBeTypeOf('function'),
  },
  {
    file: 'components/CovexGamePlay.jsx',
    mode: 'import',
    why: 'Connect 4, checkers and dead mans switch panels (NG worker); rendered inside the game sheet only for a chain row',
    load: () => import('../components/CovexGamePlay.jsx'),
    verify: (m) => expect(m.default).toBeTypeOf('function'),
  },
  {
    file: 'components/IntentPaths.jsx',
    mode: 'ssr',
    note: 'homepage intent doors; router Links need the MemoryRouter wrapper',
    load: () => import('../components/IntentPaths.jsx'),
    element: (m) => wrapAll(e(m.default)),
    check: (html) => {
      expect(html).toContain('Build a covenant');
      expect((html.match(/<a\b/g) ?? []).length).toBe(4);
    },
  },
  {
    file: 'components/ThemeProvider.jsx',
    mode: 'ssr',
    load: () => import('../components/ThemeProvider.jsx'),
    element: (m) => e(m.ThemeProvider, null, e('div', null, 'theme-probe')),
    check: (html) => expect(html).toContain('theme-probe'),
  },
  {
    file: 'components/ThemeToggle.tsx',
    mode: 'ssr',
    load: () => import('../components/ThemeToggle.tsx'),
    element: (m) => e(m.default),
    check: (html) => expect(html).toContain('button'),
  },
  {
    file: 'components/ToastContext.jsx',
    mode: 'import',
    why: 'exports the toast singleton + context only, no component to render; its real module top-level still executes here',
    load: () => import('../components/ToastContext.jsx'),
    verify: (m) => {
      expect(typeof m.toast.error).toBe('function');
      expect(typeof m._registerToastEnqueue).toBe('function');
    },
  },
  {
    file: 'components/ToastProvider.jsx',
    mode: 'ssr',
    load: () => import('../components/ToastProvider.jsx'),
    element: (m) => e(m.ToastProvider, null, e('div', null, 'toast-probe')),
    check: (html) => expect(html).toContain('toast-probe'),
  },
  {
    file: 'components/TransparencyModal.jsx',
    mode: 'import',
    why: 'unconditionally renders through createPortal(document.body), which the React server renderer rejects by design; real import still executes the module top-level, and its child content is exercised by TrustBadge/Explorer imports',
    load: () => import('../components/TransparencyModal.jsx'),
    verify: (m) => expect(typeof m.default).toBe('function'),
  },
  {
    file: 'components/TrustBadge.jsx',
    mode: 'ssr',
    load: () => import('../components/TrustBadge.jsx'),
    element: (m) => wrapAll(e(m.default, { covenant: { id: 'smoke', enforcement_reality: 'on-chain' } })),
    check: (html) => expect(typeof html).toBe('string'),
  },
  {
    file: 'components/ui/Button.jsx',
    mode: 'ssr',
    load: () => import('../components/ui/Button.jsx'),
    element: (m) => e(m.Button, null, 'button-probe'),
    check: (html) => expect(html).toContain('button-probe'),
  },
  {
    file: 'components/ui/CovenantCardSkeleton.jsx',
    mode: 'ssr',
    load: () => import('../components/ui/CovenantCardSkeleton.jsx'),
    element: (m) => e(m.default ?? Object.values(m)[0]),
    check: (html) => expect(typeof html).toBe('string'),
  },
  {
    file: 'components/ui/Skeleton.jsx',
    mode: 'ssr',
    load: () => import('../components/ui/Skeleton.jsx'),
    element: (m) => e(m.default ?? m.Skeleton),
    check: (html) => expect(typeof html).toBe('string'),
  },
  {
    file: 'components/ui/Spinner.jsx',
    mode: 'ssr',
    load: () => import('../components/ui/Spinner.jsx'),
    element: (m) => e(m.default ?? m.Spinner),
    check: (html) => expect(typeof html).toBe('string'),
  },
  {
    file: 'components/EventCreatorMark.jsx',
    mode: 'ssr',
    note: 'creator address on an event card, with the paid tier word when the subscription is in force',
    load: () => import('../components/EventCreatorMark.jsx'),
    element: (m) => e(m.default, {
      address: 'kaspa:qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqkxh6y6k',
      tier: 'PRO',
    }),
    check: (html) => {
      expect(html).toContain('PRO');
      expect(html).toContain('kaspa:qqqqq');
    },
  },
  {
    file: 'components/AutoLoadSentinel.jsx',
    mode: 'ssr',
    note: 'Explore infinite scroll sentinel',
    load: () => import('../components/AutoLoadSentinel.jsx'),
    element: (m) => e(m.default, { hasMore: true, loading: true, onLoad: () => {} }),
    check: (html) => {
      expect(html).toContain('data-auto-load="1"');
      expect(html).not.toContain('Load more');
    },
  },
  {
    file: 'components/RemovedPageGate.jsx',
    mode: 'ssr',
    note: 'a spent covenant route shows the not found page; before the server answers the page shows as before',
    load: () => import('../components/RemovedPageGate.jsx'),
    element: (m) => e(P.router.MemoryRouter, { initialEntries: ['/covenant/' + 'ab'.repeat(32)] },
      e(P.router.Routes, {}, e(P.router.Route, { path: '/covenant/:id', element: e(m.default, { params: ['id'] }, e('p', {}, 'live page')) }))),
    check: (html) => {
      expect(html).toContain('live page');
    },
  },
  {
    file: 'components/CoinNote.jsx',
    mode: 'ssr',
    note: 'note on a coin that is not a Studio publish and still holds KAS; renders nothing without a server note',
    load: () => import('../components/CoinNote.jsx'),
    element: (m) => e(m.default, { ids: ['ab'.repeat(32)] }),
    check: (html) => {
      expect(html).toBe('');
    },
  },
  {
    file: 'components/HouseCovenantGate.jsx',
    mode: 'ssr',
    note: 'plain record for a Covex house covenant (owner rule t55u)',
    load: () => import('../components/HouseCovenantGate.jsx'),
    element: (m) => e(P.router.MemoryRouter, {}, e(m.HouseRecord, { id: 'ab'.repeat(32) })),
    check: (html) => {
      expect(html).toContain('data-house-record="1"');
      expect(html).toContain('href="/sandbox#claim"');
      expect(html).toContain('href="/recover"');
    },
  },
  {
    file: 'components/ExploreReturn.jsx',
    mode: 'ssr',
    note: 'the way back to Explore on a public event route',
    load: () => import('../components/ExploreReturn.jsx'),
    element: (m) => e(P.router.MemoryRouter, { initialEntries: ['/raffle'] }, e(m.default)),
    check: (html) => {
      expect(html).toContain('Back to Explore');
      expect(html).toContain('href="/"');
    },
  },
  {
    file: 'components/BlockDagViz.jsx',
    mode: 'ssr',
    note: 'eager module, rendered through the real providers',
    load: () => import('../components/BlockDagViz.jsx'),
    element: (m) => wrapAll(e(m.default, {})),
    check: (html) => expect(html).toContain('<svg'),
  },
  {
    file: 'components/ClaimSite.jsx',
    mode: 'ssr',
    note: 'eager module, rendered through the real providers',
    load: () => import('../components/ClaimSite.jsx'),
    element: (m) => wrapAll(e(m.default, {})),
    check: (html) => expect(html).toContain('Page for this lock'),
  },
  {
    file: 'components/CosignRequestPanel.jsx',
    mode: 'ssr',
    note: 'eager module, rendered through the real providers',
    load: () => import('../components/CosignRequestPanel.jsx'),
    element: (m) => wrapAll(e(m.default, {})),
    check: (html) => expect(html).toContain('Co-sign a spend request'),
  },
  {
    file: 'sites/SiteExploreCard.jsx',
    mode: 'ssr',
    note: 'eager through ExploreCovenantGames: one Explore card per covenant interface',
    load: () => import('../sites/SiteExploreCard.jsx'),
    element: (m) => wrapAll(e(m.default, { game: { key: 'connect4', title: 'Connect 4', waiting: [], active: [] } })),
    check: (html) => { expect(html).toContain('cs-xcard'); expect(html).toContain('/studio/c/connect4'); expect(html).not.toContain('cs-live-dot'); },
  },
  {
    file: 'sites/ShortSiteRedirect.jsx',
    mode: 'ssr',
    note: 'eager route: /c/<kind>/<id> goes to /studio/c/ with its search and hash (gb3final); it renders nothing itself',
    load: () => import('../sites/ShortSiteRedirect.jsx'),
    element: (m) => e(P.router.MemoryRouter, { initialEntries: ['/c/raffle/abc#tickets'] }, e(P.router.Routes, null, e(P.router.Route, { path: '/c/:kind/:covenantId', element: e(m.default) }))),
    check: (html) => expect(html).toBe(''),
  },
  {
    file: 'sites/EventShareRedirect.jsx',
    mode: 'ssr',
    note: 'eager route: a shared event address /covenant/e/<id> goes to the event page with its search (runtime stream increment 2); it renders nothing itself',
    load: () => import('../sites/EventShareRedirect.jsx'),
    element: (m) => e(P.router.MemoryRouter, { initialEntries: [`/covenant/e/${'a'.repeat(64)}?page=rules`] }, e(P.router.Routes, null, e(P.router.Route, { path: '/covenant/e/:id', element: e(m.default) }))),
    check: (html) => expect(html).toBe(''),
  },
  {
    file: 'sites/SiteHeroArt.jsx',
    mode: 'ssr',
    note: 'eager through SiteExploreCard: the cover art of each covenant interface',
    load: () => import('../sites/SiteHeroArt.jsx'),
    element: (m) => e(m.default, { kind: 'connect4' }),
    check: (html) => expect(html).toContain('<svg'),
  },
  {
    file: 'components/DeployDisclosure.jsx',
    mode: 'ssr',
    note: 'eager module, rendered through the real providers',
    load: () => import('../components/DeployDisclosure.jsx'),
    element: (m) => wrapAll(e(m.default, {})),
    check: (html) => expect(html).toContain('Consensus-enforced on Kaspa'),
  },
  {
    file: 'components/DeveloperPath.jsx',
    mode: 'ssr',
    note: 'eager module, rendered through the real providers',
    load: () => import('../components/DeveloperPath.jsx'),
    element: (m) => wrapAll(e(m.default, {})),
    check: (html) => expect(html).toContain('From script to interface, step by step'),
  },
  {
    file: 'components/GreenWord.jsx',
    mode: 'ssr',
    note: 'eager module, rendered through the real providers',
    load: () => import('../components/GreenWord.jsx'),
    element: (m) => wrapAll(e(m.default, { text: 'Build a covenant' })),
    check: (html) => expect(html).toContain('covenant'),
  },
  {
    file: 'components/MultisigCosignPanel.jsx',
    mode: 'ssr',
    note: 'eager module, rendered through the real providers',
    load: () => import('../components/MultisigCosignPanel.jsx'),
    element: (m) => wrapAll(e(m.default, {})),
    check: (html) => expect(html).toContain('Collect member signatures'),
  },
  {
    file: 'components/ShareEmbedModal.jsx',
    mode: 'ssr',
    note: 'eager module, rendered through the real providers',
    load: () => import('../components/ShareEmbedModal.jsx'),
    element: (m) => wrapAll(e(m.default, { open: true, id: 'ab'.repeat(32), network: 'mainnet', name: 'x', reality: 'on-chain' })),
    check: (html) => expect(html).toContain('Direct link'),
  },
  {
    file: 'components/TierTransparency.jsx',
    mode: 'ssr',
    note: 'eager module, rendered through the real providers',
    load: () => import('../components/TierTransparency.jsx'),
    element: (m) => wrapAll(e(m.default, {})),
    check: (html) => expect(html).toContain('How reusable storage and expiry work.'),
  },
  {
    file: 'components/TierPaySheet.jsx',
    mode: 'ssr',
    note: 'eager module, rendered through the real providers',
    load: () => import('../components/TierPaySheet.jsx'),
    element: (m) => wrapAll(e(m.default, { tier: { id: 'BUILDER', name: 'Builder', price: 50 }, validitySpan: '30 days', onCancel: () => {} })),
    check: (html) => expect(html).toContain('Placement for'),
  },
  {
    file: 'components/ToccataStatus.jsx',
    mode: 'ssr',
    note: 'eager module, rendered through the real providers',
    load: () => import('../components/ToccataStatus.jsx'),
    element: (m) => wrapAll(e(m.default, {})),
    check: (html) => expect(html).toContain('Covenant spending rules run on Kaspa'),
  },
  {
    file: 'pages/About.jsx',
    mode: 'ssr',
    note: 'eager module, rendered through the real providers',
    load: () => import('../pages/About.jsx'),
    element: (m) => wrapAll(e(m.default, {})),
    check: (html) => expect(html).toContain('Build and fund a covenant'),
  },
  {
    file: 'pages/Atlas.jsx',
    mode: 'ssr',
    note: 'eager module, rendered through the real providers',
    load: () => import('../pages/Atlas.jsx'),
    element: (m) => wrapAll(e(m.default, {})),
    check: (html) => expect(html).toContain('Covenant kinds'),
  },
  {
    file: 'pages/Developers.jsx',
    mode: 'ssr',
    note: 'eager module, rendered through the real providers',
    load: () => import('../pages/Developers.jsx'),
    element: (m) => wrapAll(e(m.default, {})),
    check: (html) => { expect(html).toContain('Public reads need no key'); expect(html.length).toBeGreaterThan(2000); },
  },
  {
    file: 'pages/EnforcedDeploy.jsx',
    mode: 'ssr',
    note: 'eager module, rendered through the real providers',
    load: () => import('../pages/EnforcedDeploy.jsx'),
    element: (m) => wrapAll(e(m.default, {})),
    check: (html) => { expect(html).toContain('These covenants are enforced by Kaspa consensus'); expect(html.length).toBeGreaterThan(2000); },
  },
  {
    file: 'pages/OpcodeCookbook.jsx',
    mode: 'ssr',
    note: 'eager module, rendered through the real providers',
    load: () => import('../pages/OpcodeCookbook.jsx'),
    element: (m) => wrapAll(e(m.default, {})),
    check: (html) => { expect(html).toContain('Ten compiling locks'); expect(html).not.toContain('Covenant kinds on Kaspa'); },
  },
  {
    file: 'components/learn/LearnNav.jsx',
    mode: 'ssr',
    note: 'eager module; reading progress on docs routes, no in-page link bar',
    load: () => import('../components/learn/LearnNav.jsx'),
    element: (m) => wrapAll(e(m.default, {})),
    check: (html) => { expect(typeof html).toBe('string'); expect(html).not.toContain('lx-learnbar'); },
  },
  {
    file: 'components/LearnMenu.jsx',
    mode: 'ssr',
    note: 'eager module; header Docs disclosure, closed by default',
    load: () => import('../components/LearnMenu.jsx'),
    element: (m) => wrapAll(e(m.default, {})),
    check: (html) => { expect(html).toContain('Docs'); expect(html).not.toContain('lx-learnbar'); },
  },
  {
    file: 'components/ExploreCardFacts.jsx',
    mode: 'ssr',
    note: 'eager module, ExploreCardBadges is a no-op',
    load: () => import('../components/ExploreCardFacts.jsx'),
    element: (m) => wrapAll(e('div', {}, e(m.ExploreCardBadges, { tier: 'MAX', sompi: 250000000 }))),
    check: (html) => { expect(html).not.toContain('Max'); expect(html).not.toContain('2.5 KAS'); expect(html).not.toContain('cx-xbadge'); },
  },
  {
    file: 'components/learn/SilverCode.jsx',
    mode: 'ssr',
    note: 'eager module, highlighted SilverScript with a copy button',
    load: () => import('../components/learn/SilverCode.jsx'),
    element: (m) => wrapAll(e(m.default, { source: 'contract A() {\n  entry spend(sig s) { require(checkSig(s, k)); }\n}' })),
    check: (html) => { expect(html).toContain('lx-tok-keyword'); expect(html).toContain('Copy'); },
  },
  {
    file: 'pages/Pricing.jsx',
    mode: 'ssr',
    note: 'eager module, rendered through the real providers',
    load: () => import('../pages/Pricing.jsx'),
    element: (m) => wrapAll(e(m.default, {})),
    check: (html) => expect(html).toContain('Pricing'),
  },
  {
    file: 'pages/Privacy.jsx',
    mode: 'ssr',
    note: 'eager module, rendered through the real providers',
    load: () => import('../pages/Privacy.jsx'),
    element: (m) => wrapAll(e(m.default, {})),
    check: (html) => { expect(html).toContain('Covex has no accounts'); expect(html.length).toBeGreaterThan(500); },
  },
  {
    file: 'pages/Readme.jsx',
    mode: 'ssr',
    note: 'eager module, rendered through the real providers',
    load: () => import('../pages/Readme.jsx'),
    element: (m) => wrapAll(e(m.default, {})),
    check: (html) => expect(html).toContain('How Covex works'),
  },
  {
    file: 'pages/Recover.jsx',
    mode: 'ssr',
    note: 'eager module, rendered through the real providers',
    load: () => import('../pages/Recover.jsx'),
    element: (m) => wrapAll(e(m.default, {})),
    check: (html) => expect(html).toContain('Recover'),
  },
  {
    file: 'pages/Risk.jsx',
    mode: 'ssr',
    note: 'eager module, rendered through the real providers',
    load: () => import('../pages/Risk.jsx'),
    element: (m) => wrapAll(e(m.default, {})),
    check: (html) => { expect(html).toContain('Risk'); expect(html).toContain('2026-12-10'); expect(html.length).toBeGreaterThan(500); },
  },
  {
    file: 'pages/Terms.jsx',
    mode: 'ssr',
    note: 'eager module, rendered through the real providers',
    load: () => import('../pages/Terms.jsx'),
    element: (m) => wrapAll(e(m.default, {})),
    check: (html) => expect(html).toContain('Terms'),
  },
  {
    file: 'pages/Treasury.jsx',
    mode: 'ssr',
    note: 'eager module, rendered through the real providers',
    load: () => import('../pages/Treasury.jsx'),
    element: (m) => wrapAll(e(m.default, {})),
    check: (html) => expect(html).toContain('Treasury'),
  },
  {
    file: 'pages/WhatIsKaspa.jsx',
    mode: 'ssr',
    note: 'eager module, rendered through the real providers',
    load: () => import('../pages/WhatIsKaspa.jsx'),
    element: (m) => wrapAll(e(m.default, {})),
    check: (html) => { expect(html).toContain('Kaspa is proof of work'); expect(html.length).toBeGreaterThan(2000); },
  },
  {
    file: 'pages/Whitepaper.jsx',
    mode: 'ssr',
    note: 'eager module, rendered through the real providers',
    load: () => import('../pages/Whitepaper.jsx'),
    element: (m) => wrapAll(e(m.default, {})),
    check: (html) => { expect(html).toContain('Covex on mainnet after Toccata'); expect(html.length).toBeGreaterThan(2000); },
  },
  {
    file: 'components/MintTitles.jsx',
    mode: 'import',
    why: 'sets the document title from the route; renders nothing',
    load: () => import('../components/MintTitles.jsx'),
    verify: (m) => expect(m.default).toBeTypeOf('function'),
  },
  {
    file: 'components/RenewalPrompt.jsx',
    mode: 'import',
    why: 'renders only when a paid tier is near expiry; props come from the server',
    load: () => import('../components/RenewalPrompt.jsx'),
    verify: (m) => expect(m.default).toBeTypeOf('function'),
  },
  {
    file: 'components/TierStatusNotice.jsx',
    mode: 'import',
    why: 'renders only with a server tier status',
    load: () => import('../components/TierStatusNotice.jsx'),
    verify: (m) => expect(m.default).toBeTypeOf('function'),
  },
  {
    file: 'components/LearnShell.jsx',
    mode: 'ssr',
    note: 'learn page hero and panel',
    load: () => import('../components/LearnShell.jsx'),
    element: (m) => wrapAll(e(m.LearnHero, { kicker: 'Learn', title: 'Shell title', lede: 'Shell lede' }, e(m.LearnPanel, null, 'Panel body'))),
    check: (html) => { expect(html).toContain('Shell title'); expect(html).toContain('Shell lede'); },
  },
  {
    file: 'components/ui/Badge.jsx',
    mode: 'ssr',
    note: 'badge primitive',
    load: () => import('../components/ui/Badge.jsx'),
    element: (m) => e(m.Badge, null, 'Badge text'),
    check: (html) => expect(html).toContain('Badge text'),
  },
  {
    file: 'components/ui/Card.jsx',
    mode: 'ssr',
    note: 'card primitives',
    load: () => import('../components/ui/Card.jsx'),
    element: (m) => e(m.Card, null, e(m.CardHeader, null, e(m.CardTitle, null, 'Card title')), e(m.CardContent, null, 'Card body')),
    check: (html) => { expect(html).toContain('Card title'); expect(html).toContain('Card body'); },
  },
  {
    file: 'components/ui/Input.tsx',
    mode: 'ssr',
    note: 'input primitive, 44px tall',
    load: () => import('../components/ui/Input.tsx'),
    element: (m) => e(m.Input, { 'aria-label': 'Probe' }),
    check: (html) => { expect(html).toContain('aria-label="Probe"'); expect(html).toContain('h-11'); },
  },

  {
    file: 'components/ChainId.jsx',
    mode: 'ssr',
    note: 'short id with a copy control, used on halls and cards',
    load: () => import('../components/ChainId.jsx'),
    element: (m) => wrapAll(e(m.ChainId, { value: 'ab'.repeat(32), kind: 'id' })),
    check: (html) => expect(html).toContain('data-kind="id"'),
  },
  {
    file: 'sites/CreatorEventCard.jsx',
    mode: 'ssr',
    note: 'an event deployed from Studio, one card in the one Explore grid',
    load: () => import('../sites/CreatorEventCard.jsx'),
    element: (m) => wrapAll(e(m.default, { row: { kind: 'creator_event', project: { id: 'ab'.repeat(32), record: { name: 'Board', summary: 'Two players' } }, counts: { open: 1, live: 0, done: 0 }, sompi: 100000000 } })),
    check: (html) => { expect(html).toContain('cs-xcard'); expect(html).toContain(`/studio/c/${'ab'.repeat(32)}`); expect(html).not.toContain('kaspa:'); },
  },
  {
    file: 'components/startBoards/DrawReveal.jsx',
    mode: 'ssr',
    note: 'commit reveal of side or first mover, idle stage has no motion',
    load: () => import('../components/startBoards/DrawReveal.jsx'),
    element: (m) => e(m.default, { stage: 'idle' }),
    check: (html) => expect(typeof html).toBe('string'),
  },
  {
    file: 'sites/raffle/RaffleArt.jsx',
    mode: 'ssr',
    note: 'raffle identity art on the interface and the Explore card',
    load: () => import('../sites/raffle/RaffleArt.jsx'),
    element: (m) => e(m.default, { compact: true }),
    check: (html) => expect(typeof html).toBe('string'),
  },
  {
    file: 'sites/raffle/RaffleExploreCard.jsx',
    mode: 'ssr',
    note: 'Explore raffle card, empty body renders nothing',
    load: () => import('../sites/raffle/RaffleExploreCard.jsx'),
    element: (m) => wrapAll(e(m.default, { body: { templates: [] } })),
    check: (html) => expect(typeof html).toBe('string'),
  },
  {
    file: 'lib/platform/VectorCover.jsx',
    mode: 'ssr',
    note: 'a vector cover is a span the browser fills with its shadow root',
    load: () => import('../lib/platform/VectorCover.jsx'),
    element: (m) => e(m.default, { svg: '<svg viewBox="0 0 16 10"></svg>' }),
    check: (html) => expect(html).toContain('data-vector-cover'),
  },

];

describe('runtime smoke oracle: real eager components render with real imports', () => {
  for (const entry of COVERAGE) {
    if (entry.mode === 'ssr') {
      it(`SSR ${entry.file}${entry.note ? ` (${entry.note})` : ''}`, async () => {
        const m = await entry.load();
        const html = renderToStaticMarkup(entry.element(m));
        entry.check(html);
      }, 30000);
    } else {
      it(`import ${entry.file} (${entry.why})`, async () => {
        const m = await entry.load();
        entry.verify(m);
      }, 30000);
    }
  }
});

describe('the shell behind Welcome still renders the real wallet control', () => {
  it('SSR App after the welcome marker reaches Connect wallet', async () => {
    localStorage.setItem('covex.welcome.v1', JSON.stringify({
      terms: '1.3',
      risk: '1.3',
      privacyAck: '1.3',
      acceptedAt: '2026-09-21T00:00:00.000Z',
    }));
    const m = await import('../App.jsx');
    const html = renderToStaticMarkup(e(m.default));
    // Same sentinels the welcome entry used to demand of first paint: the nav
    // (WalletButton's real render path, the f3923364 incident), Explore, the
    // brand mark, and the footer legal copy. Proceed is what reveals them.
    expect(html).toContain('Connect wallet');
    expect(html).toContain('Explore');
    expect(html).toContain('covex-wordmark.svg');
    expect(html).toContain('Kaspa enforces each covenant’s spending rules.');
    expect(html).not.toContain('Welcome to COVEX');
    expect(html).toContain('data-testid="dag-pow-cue"');
    expect(html).toContain('Fastest proof of work');
    expect(html).toContain('data-testid="dag-pause-toggle"');
    expect(html).toContain('Pause the live BlockDAG');
    expect(html).not.toContain('Too fast? Pause it.');
    expect(html).not.toContain('Still DAG');
    expect(html).not.toContain('Live DAG');
    expect(html).not.toContain('dag-live-toggle');
    const afterCustody = html.slice(html.indexOf('Kaspa enforces each covenant’s spending rules.'));
    expect(afterCustody).not.toContain('dag-pow-cue');
    expect(html.length).toBeGreaterThan(5000);
  }, 30000);
});

describe('coverage completeness: every eager component module has a smoke entry', () => {
  const { files } = eagerClosure();
  const eagerRel = [...files].map(relFromSrc);

  it('sanity: the walker still walks the real shell (non-vacuous)', () => {
    expect(eagerRel).toContain('main.jsx');
    expect(eagerRel).toContain('App.jsx');
    expect(eagerRel).toContain('pages/Explorer.jsx');
    expect(eagerRel).toContain('components/WalletButton.jsx');
    expect(files.size).toBeGreaterThanOrEqual(20);
  });

  it('renders discovery cards without loading event execution or gameplay', () => {
    expect(eagerRel).toContain('components/ExploreGameCards.jsx');
    for (const file of ['lib/eventBoard.js', 'components/GamePlay.jsx', 'components/CovexGamePlay.jsx']) {
      expect(eagerRel).not.toContain(file);
    }
  });

  it('every eager component/page module is in the COVERAGE table', () => {
    // Component-shaped modules:.jsx/.tsx under components/ or pages/, plus
    // App.jsx. main.jsx is the browser bootstrap (createRoot at top level, no
    // component export) - it is walked here and its entire import graph IS
    // this suite, so it needs no render entry.
    const componentish = eagerRel
      .filter((f) => /\.(jsx|tsx)$/.test(f))
      .filter((f) => f !== 'main.jsx')
      .sort();
    const covered = new Set(COVERAGE.map((c) => c.file));
    const missing = componentish.filter((f) => !covered.has(f));
    expect(
      missing,
      `eager component(s) without smoke coverage - add COVERAGE entries in eagerSmoke.render.test.jsx: ${missing.join(', ')}`,
    ).toEqual([]);
  });

  it('every COVERAGE file exists on disk or is the explicit lazy extra', () => {
    // Guard the table against typos/renames: each entry must be an eager file
    // or the explicitly-required lazy-route extra (StickyActionRail).
    const eager = new Set(eagerRel);
    const LAZY_EXTRAS = new Set([
      'components/ExploreCovenantGames.jsx',
      'components/ExplorerLink.jsx',
      'components/SpendApproval.jsx',
      'components/EventRoundImport.jsx',
      'components/GamePlay.jsx',
      'components/CovexGamePlay.jsx',
      'components/startBoards/DrawReveal.jsx',
      // Keep direct render coverage when splitting the secondary sections.
      'pages/About.jsx',
      'pages/Developers.jsx',
      'pages/Pricing.jsx',
      'pages/Privacy.jsx',
      'pages/Readme.jsx',
      'pages/Recover.jsx',
      'pages/Risk.jsx',
      'pages/Terms.jsx',
      'pages/Treasury.jsx',
      'pages/WhatIsKaspa.jsx',
      'pages/Whitepaper.jsx',
      'components/CopyButton.jsx',
      'components/BlockDagViz.jsx',
      'components/CosignRequestPanel.jsx',
      'components/MultisigCosignPanel.jsx',
      'components/TierTransparency.jsx',
      'components/TierPaySheet.jsx',
      'components/ToccataStatus.jsx',
      'components/RenewalPrompt.jsx',
      'components/TierStatusNotice.jsx',
      'components/LearnShell.jsx',
      'components/ui/Card.jsx',
      'components/GreenWord.jsx',
      'components/LocalLockReview.jsx',
      'components/ClaimSite.jsx',
      'components/DeployDisclosure.jsx',
      'components/ShareEmbedModal.jsx',
      'components/learn/SilverCode.jsx',
      'components/ui/Badge.jsx',
      'components/ui/Input.tsx',
      'pages/Atlas.jsx',
      'pages/PersonalDisplay.jsx', // shared by lazy portfolio, My Covenants and activity pages
      'pages/EnforcedDeploy.jsx',
      'pages/OpcodeCookbook.jsx',
      'components/StickyActionRail.jsx',
      'components/LazyQRCode.jsx',
      'components/ThemeToggle.tsx',
      'components/IntentPaths.jsx',
      'components/FooterRecoveryCard.jsx',
      'components/DeveloperPath.jsx',
      'components/CoinNote.jsx', // lazy through the event site pages
      // Retain full render coverage after moving these outside the homepage import graph.
      'components/TransparencyModal.jsx',
      'components/TrustBadge.jsx',
      'components/EventCreatorMark.jsx',
    ]);
    const stray = COVERAGE.map((c) => c.file).filter((f) => !eager.has(f) && !LAZY_EXTRAS.has(f));
    expect(stray, `COVERAGE entries that are neither eager nor known lazy extras: ${stray.join(', ')}`).toEqual([]);
  });
});

describe('verify the verifier: a render-time ReferenceError cannot pass green', () => {
  // The f3923364 incident surfaced as `ReferenceError: useCallback is not
  // defined` thrown from the component body during render. Prove that this
  // harness propagates exactly that failure shape - including through the
  // same provider stack and an ErrorBoundary, which is client-only and MUST
  // NOT swallow throws during server rendering.
  const Broken = () => {
    throw new ReferenceError('useCallback is not defined');
  };

  it('a bare broken component fails the render', () => {
    expect(() => renderToStaticMarkup(e(Broken))).toThrow(ReferenceError);
  });

  it('providers + router do not swallow the throw', () => {
    expect(() => renderToStaticMarkup(wrapAll(e(Broken)))).toThrow(/useCallback is not defined/);
  });

  it('an ErrorBoundary does not swallow the throw in SSR', async () => {
    const { default: ErrorBoundary } = await import('../components/ErrorBoundary.jsx');
    expect(() =>
      renderToStaticMarkup(wrapAll(e(ErrorBoundary, null, e(Broken)))),
    ).toThrow(/useCallback is not defined/);
  });

  it('a class-component render throw also propagates', () => {
    class BrokenClass extends Component {
      render() { throw new ReferenceError('smoke: undefined identifier'); }
    }
    expect(() => renderToStaticMarkup(e(BrokenClass))).toThrow(/undefined identifier/);
  });
});
