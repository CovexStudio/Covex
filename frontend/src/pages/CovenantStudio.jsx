import { useState, useEffect, useCallback, useMemo, useRef, createContext, useContext } from 'react';
import { COVENANT_LAYOUTS, covenantLayout } from '../lib/studioLayout.js';
import { setStudioLockNames, STUDIO_TOOL_ROWS } from '../lib/studioTools.jsx';
import { createPortal } from 'react-dom';
import { useParams, Link, useSearchParams } from 'react-router-dom';
import { panelFromSearch, searchWithPanel, watchStudioChrome } from '../lib/studioA11y.js';
import StudioSideBySide from '../components/StudioSideBySide.jsx';
import { Puck, Render as PuckRender, usePuck } from '@measured/puck';
import '@measured/puck/puck.css';
import { ArrowLeft, ArrowRight, Save, Globe, Undo2, Redo2, Eye, Search, X, Check, Settings, Coins, MoreHorizontal, Copy, Wrench, Lock, PanelLeft, PanelRight, Share2, AlertTriangle, RotateCcw, ShieldCheck, Info, Code2, Download, Upload, Layers, Zap } from '../lib/routeIcons.js';
import { resolveTokens } from '../lib/puckShared.jsx';
import { safePuckData } from '../lib/puckSafe.js';
import { useWallet } from '../components/WalletContext';
import { toast } from '../components/ToastContext';
import { signCovenantOwnership } from '../lib/ownership';
import { studioPublishDecision } from '../lib/studioPublish.js';
import LiveCoinPanel from '../components/LiveCoinPanel.jsx';
import StateFundingPanel from '../components/StateFundingPanel.jsx';
import puckConfig, { LIVE_TOKENS } from '../lib/puckConfig';
import StudioEssentials from '../components/StudioEssentials';
// Same funding truth the live page uses, so the Studio preview cannot show the creator a number
// their visitors will never see. See lib/covenantFunding.js.
import { displayBalanceKas, deployTimeKas, fundingState } from '../lib/covenantFunding.js';
import { buildReviewedEventIndex, eventForCovenant, overlayStatusOnStudioLive, pageStatusForRecord } from '../lib/eventLifecycle.js';
import ToolsPalette from '../components/ToolsPalette.jsx';
import StudioCommandPalette from '../components/StudioCommandPalette.jsx';
import StudioLayersDrawer from '../components/StudioLayersDrawer.jsx';
import GreenWord from '../components/GreenWord.jsx';
import MobileStudioEditor, { studioSaveState } from '../components/MobileStudioEditor.jsx';
import { opcodeKit } from '../lib/studioOpcodeKit.js';
import { publishedRaffleKit, raffleViewFromPublished, walkRaffleLive } from '../lib/rafflePageBuy.js';
import { xonlyToAddress } from '../lib/switchPage.js';
import { fetchAddressTransactions, fetchAddressUtxos, fetchTransaction } from '../lib/kaspaPublicApi';
import { fetchNowDaa } from '../lib/composer/nowDaa.js';
import { indexedLockOpensHolding } from '../lib/lockHash.js';
import {
  absoluteProgress,
  csvBlocksFromCovenant,
  csvProgress,
  lockDaaFromCovenant,
  projectedTipDaa,
  refundAgeBlocks,
} from '../lib/liveTrackers.js';
import Spinner from '../components/ui/Spinner';
import { Button } from '../components/ui/Button';
import { apiUrl } from '../lib/apiBase';
// THE display-name contract, the same one the explorer card and the public covenant page
// call. The Studio used to read `covenant.name` raw, which is why its preview rendered
// `p2sh-hashlock` into every {{name}} token while the public page rendered `Hashlock`:
// the backend list serializer sets "name" to covenant_type verbatim. See lib/covenantName.js.
import { covenantDisplayName, humanCovenantName, creatorConfig } from '../lib/covenantName.js';
import { linkedCovenantIds } from '../lib/linkedCovenants.js';
// The covenant profile classifies from the redeem script bytes, falling back to
// the indexed type where needed. Creation tools use that profile for suggestions.
import { covenantProfile } from '../lib/covenantProfile.js';
import { loadDraft, saveDraft, clearDraft, pageDiffers, draftAge, createStudioDraftExport, parseStudioDraftExport, snapshotPublishedRevision } from '../lib/studioDraft.js';
import { validateStudioBindings } from '../lib/studioBindings.js';
import { studioQuality } from '../lib/studioBuildSync.js';
import StudioQualityDrawer from '../components/StudioQualityDrawer.jsx';
import { gradeDisclosure, BAND_LABEL } from '../lib/covenantDisclosure.js';
import { STUDIO_AI_PROMPT, STUDIO_TOOL_GROUPS } from '../lib/studioToolReference.js';
import { suggestedRecipeId } from '../lib/studioRecipes.js';
import { addLockToPage, pageLockRows } from '../lib/covenantPage.js';

import { studioAgentSpec } from '../lib/studioAgent.js';
import { buttonActionBrief } from '../lib/opcodeSpend.js';
import { isLiveBoardId, liveBoardAllowed } from '../lib/studioLiveBoards.js';
import ShareEmbedModal from '../components/ShareEmbedModal.jsx';
import SiteTerminal from '../components/SiteTerminal.jsx';
import WalletButton from '../components/WalletButton.jsx';
import { siteUrl } from '../lib/siteOrigin.js';
import { CREATOR_FRAME_SRC, sendCreatorDocument } from '../lib/creatorFrame.js';
import { covenantIsCompiled, puckHasSpendControls } from '../lib/covenantOrigin.js';
import { listClaimSites, loadClaimSite, localCovenantFromClaim, saveClaimSite } from '../lib/claimSite.js';
import { COVENANT_ACTION_EVENT } from '../lib/studioAction.js';
import { isRecoveryAction } from '../lib/recoveryIntent.js';
import ScriptWitnessSheet from '../components/ScriptWitnessSheet.jsx';

// Random-id helper matching the convention puckConfig.blk() uses so blocks added
// from the ToolsPalette are uniquely keyed inside the Puck content tree.
const newBlockId = (type) => `${type}-${Math.random().toString(36).slice(2, 9)}`;

const EMPTY_PAGE = { content: [], root: { props: {} } };

// Address truncation, identical to CovenantInteractive's TRUNC. Kept as its own function
// with the same rule (head n, ellipsis, last 4, and only past a length threshold) so the
// {{creator}} token resolves to the SAME string in the preview and on the published page.
const truncMiddle = (s, n = 6) => (s && s.length > n * 2 + 3 ? `${s.slice(0, n)}...${s.slice(-4)}` : s);

// Puck fires onChange per keystroke. Writing the draft synchronously on each one would put a
// JSON.stringify of the whole tree plus a localStorage write in the typing path, so coalesce.
const DRAFT_DEBOUNCE_MS = 800;

// Mirrors MAX_CUSTOM_UI_BYTES in backend/src/main.rs. The backend refuses anything past it
// with a 413, so the terminal shows the number rather than letting a creator discover it by
// losing a save.
const MAX_CODE_BYTES = 256 * 1024;
const MAX_CODE_DRAFT_BYTES = 1024 * 1024;
const codeDraftKey = (id) => `covex.studio.code-draft.${id}`;
const readCodeDraft = (id) => {
  try { return localStorage.getItem(codeDraftKey(id)); } catch { return null; }
};
const writeCodeDraft = (id, code) => {
  if (!id || new TextEncoder().encode(code).length > MAX_CODE_DRAFT_BYTES) return;
  try { localStorage.setItem(codeDraftKey(id), code); } catch { /* Storage may be unavailable. */ }
};
const clearCodeDraft = (id) => {
  try { localStorage.removeItem(codeDraftKey(id)); } catch { /* Storage may be unavailable. */ }
};

// This tab already had the unpublished page open. A reload should show that
// page. A new visit has no session marker, so the restore dialog still asks.
const sessionDraftKey = (covenantId) => `covex.studio.session.${covenantId}`;
const markStudioSession = (covenantId) => {
  if (!covenantId) return;
  try { sessionStorage.setItem(sessionDraftKey(covenantId), '1'); } catch { /* private mode */ }
};
const forgetStudioSession = (covenantId) => {
  if (!covenantId) return;
  try { sessionStorage.removeItem(sessionDraftKey(covenantId)); } catch { /* private mode */ }
};
const studioSessionOpen = (covenantId) => {
  if (!covenantId) return false;
  try { return sessionStorage.getItem(sessionDraftKey(covenantId)) === '1'; } catch { return false; }
};

// How long to wait for WalletContext to restore a remembered wallet before concluding nobody
// is connected. Its restore runs in a mount effect, so `address` is null on the first render
// even for the creator who never disconnected, and rendering the creator-only lockout on that
// frame flashes a "not yours" screen at the person who owns the covenant.
const WALLET_RESTORE_GRACE_MS = 2500;

// Human-readable label for a Puck content block, drawn from the catalog's own
// component `label` (e.g. HeroImage -> "Hero (image)") so the transparency list
// the user reads matches the editor's own naming. Falls back to the raw type.
const blockLabel = (type) => (puckConfig.components?.[type]?.label) || type || 'Block';

// Simple focus trap: while `active`, scopes Tab / Shift+Tab cycling to focusable
// elements inside `ref.current`, restoring focus to the previously-focused element
// on deactivate. Used by every Studio drawer so a keyboard user cannot tab into
// the canvas behind an open dialog. No new dep, no portal contract assumed.
// Hoisted to module scope so it never remounts. Reduced-motion-safe (no animation).
const FOCUSABLE_SELECTOR = 'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';
function useFocusTrap(ref, active) {
  useEffect(() => {
    if (!active) return undefined;
    const root = ref.current;
    if (!root) return undefined;
    const previouslyFocused = typeof document !== 'undefined' ? document.activeElement : null;
    // Focus the first focusable element inside the drawer on open. If none, focus
    // the container itself so subsequent Tab presses can be intercepted.
    const focusables = () => Array.from(root.querySelectorAll(FOCUSABLE_SELECTOR)).filter((el) => el.offsetParent !== null || el === document.activeElement);
    const first = focusables()[0];
    if (first && typeof first.focus === 'function') {
      first.focus();
    } else if (root.tabIndex < 0) {
      root.setAttribute('tabindex', '-1');
      root.focus();
    }
    const onKey = (e) => {
      if (e.key !== 'Tab') return;
      const items = focusables();
      if (items.length === 0) { e.preventDefault(); return; }
      const firstEl = items[0];
      const lastEl = items[items.length - 1];
      const activeEl = document.activeElement;
      // Focus outside the dialog (a stray Tab, a click on the backdrop, the browser chrome
      // handing focus back to the body) is pulled straight back in. This branch was
      // unreachable while the listener lived on the root.
      if (!root.contains(activeEl)) {
        e.preventDefault();
        (e.shiftKey ? lastEl : firstEl).focus();
        return;
      }
      if (e.shiftKey) {
        if (activeEl === firstEl) { e.preventDefault(); lastEl.focus(); }
      } else if (activeEl === lastEl) {
        e.preventDefault(); firstEl.focus();
      }
    };
    // BOUND TO THE DOCUMENT, not to the dialog root. A keydown listener on the root only
    // fires while focus is already inside it, so the moment anything moved focus out (and
    // the empty-dialog `preventDefault` branch above did exactly that) the trap went
    // permanently inert and Tab walked freely into the canvas behind the modal. Capture
    // phase, so the trap sees Tab before any component that stops propagation.
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      if (previouslyFocused && typeof previouslyFocused.focus === 'function') {
        try { previouslyFocused.focus(); } catch { /* no-op */ }
      }
    };
  }, [ref, active]);
}

// Track viewport <md so we can swap the desktop drag canvas for the phone editor.
// md = 768px in Tailwind v4 defaults. Hoisted to module
// scope so it never remounts and is SSR-safe.
function useIsMobile(maxPx = 767) {
  const [isMobile, setIsMobile] = useState(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia(`(max-width: ${maxPx}px)`).matches;
  });
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return undefined;
    const mql = window.matchMedia(`(max-width: ${maxPx}px)`);
    const onChange = (e) => setIsMobile(e.matches);
    if (mql.addEventListener) mql.addEventListener('change', onChange);
    else mql.addListener(onChange);
    return () => {
      if (mql.removeEventListener) mql.removeEventListener('change', onChange);
      else mql.removeListener(onChange);
    };
  }, [maxPx]);
  return isMobile;
}

// Device-preview viewports for Puck's built-in toolbar toggle (mobile / desktop).
const VIEWPORTS = [
  { width: 375, height: 'auto', label: 'Phone', icon: 'Smartphone' },
  { width: 768, height: 'auto', label: 'Tablet', icon: 'Tablet' },
  { width: 1280, height: 'auto', label: 'Desktop', icon: 'Monitor' },
];

// Blocks whose `title` prop IS the page's own headline, in the order the toolbar
// should prefer them. Used by pageHeadline() so the toolbar names the page the
// visitor will actually read instead of disagreeing with the canvas hero.
const HEADLINE_BLOCKS = ['CoverStage', 'HeroImage', 'Hero', 'SplitHero'];

// The page's own headline: the title of the first hero block on the canvas, or
// '' when the page has none (then the toolbar falls back to the covenant name).
// Pure and cheap: one pass over the top-level content array, no allocation.
function pageHeadline(data) {
  for (const item of (data?.content || [])) {
    if (!HEADLINE_BLOCKS.includes(item?.type)) continue;
    const t = item?.props?.title;
    if (typeof t === 'string' && t.trim()) return t.trim();
  }
  return '';
}

// ── Studio chrome context ────────────────────────────────────────────────────
// The Covex toolbar renders in TWO places: inside Puck (as the editor's ONE and
// only header, via overrides.header) on desktop, and standalone above the mobile
// interstitial. Both need the same handlers and covenant state. Passing them
// through a context lets the override components live at MODULE scope with a
// stable identity, which matters: Puck reads `overrides` into its store, so a
// freshly-built override function on every render would remount the header and
// the block list (dropping the search query and any open menu) on every 20s
// live-refresh tick.
// eslint-disable-next-line react-refresh/only-export-components -- the Studio's chrome contract (context + overrides map) lives with the Studio; the file's only component export is still the default page
export const StudioChromeContext = createContext(null);

// One toolbar, one Publish. Everything Puck's stock header offered (undo, redo,
// the page title, publish, the two sidebar toggles) lives here, so the editor
// never shows a second bar.
// `history` and `panels` are supplied only by the Puck header override; on the
// phone editor there is no Puck history or panels to collapse, so
// both groups are simply absent.
function StudioToolbar({ history, panels }) {
  const ctx = useContext(StudioChromeContext);
  if (!ctx) return null;
  const {
    covenantId, title, saving, dirty, draftState, revision, detailsComplete, disclosureGrade, activeDrawer,
    openDrawer, closeDrawer, setActiveDrawer, onPublish, confirmLeave, onCopyPage, openCodeDrawer,
    toolsBtnRef, moreBtnRef, starting, lock, blockCount,
    visitorOpen, wideStudio, toggleVisitor,
  } = ctx;
  const saveState = studioSaveState({ saving, dirty, draftState, revision });
  // One row: Layout, Blocks, Opcodes, Preview, More, Publish.
  // Theme, code, layers, and the rest stay in More at every width.
  // Literal class strings (Tailwind scans the raw source).
  const barMint = 'inline-flex shrink-0 items-center gap-1.5 text-[12px] font-medium px-3 h-11 md:h-9 rounded-full border border-white/15 bg-white/[0.04] text-[#f7f8fa] hover:border-white/40 hover:bg-white/[0.08] transition-colors';
  const barQuiet = 'hidden md:inline-flex shrink-0 items-center gap-1.5 text-[12px] font-medium px-3 h-9 rounded-full border border-white/10 bg-white/[0.03] text-[#f5f5f7] hover:bg-white/[0.08] hover:border-white/20 transition-colors';
  const iconOnly = 'inline-flex items-center justify-center h-9 w-9 rounded-full border border-white/10 text-[#f7f8fa] hover:bg-white/[0.06] hover:text-white transition-colors disabled:opacity-35 disabled:cursor-not-allowed';
  return (
    <div className="cvx-studio-toolbar relative flex flex-col border-b border-white/[0.08] light:border-slate-200 bg-[#0c0c0e] light:bg-white">
      <div className="flex flex-wrap items-center justify-between gap-2 md:gap-3 px-3 md:px-5 py-3">
      {/* The one in-app exit from the Studio, so it is where the unsaved-work guard belongs.
          Without it this link silently discarded everything since the last Publish. */}
      <Link
        to={`/covenant/${encodeURIComponent(covenantId)}`}
        aria-label="Back to covenant"
        onClick={(e) => { if (confirmLeave && !confirmLeave()) e.preventDefault(); }}
        className="flex items-center justify-center md:justify-start gap-1.5 text-xs text-[#f7f8fa] light:text-slate-600 hover:text-white light:hover:text-slate-900 shrink-0 whitespace-nowrap h-11 w-11 md:w-auto md:h-9 md:px-1"
      >
        <ArrowLeft size={16} /> <span className="hidden lg:inline">Back to covenant</span>
      </Link>
      <div className="flex-1 min-w-0 flex items-center gap-2 px-1 md:px-2">
        <div className="min-w-0">
          <p className="text-[11px] md:text-xs font-bold text-white light:text-slate-900 truncate">{title}</p>
          {lock?.kind ? (
            <p className="truncate text-[10px] font-semibold text-[#f3f5f8] md:hidden">{lock.kind}{lock.amount ? `, ${lock.amount}` : ''}{lock.opcode ? `, ${lock.opcode}` : ''}</p>
          ) : null}
        </div>
        {/* Local and live state are different guarantees. Keep the distinction visible so a
            creator never has to infer whether the current canvas exists only on this device or
            is the revision visitors can see. */}
        <span
          role="status"
          aria-live="polite"
          className={`hidden sm:inline-flex items-center gap-1 shrink-0 text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded border ${saveState.tone}`}
        >
          <span className="cvx-dot" aria-hidden="true" /> {saveState.label}
        </span>
        {/* The transparency nudge. It names the NUMBER of questions a visitor needs answered,
            because "add more detail" is ignorable and "3 questions a visitor needs" is not.
            It is never shown as an error: the page is publishable without it, and the real
            incentive is that the published page states which questions went unanswered. */}
        {!starting && !dirty && disclosureGrade && disclosureGrade.criticalMissing.length > 0 && (
          <button
            type="button"
            onClick={() => openDrawer('disclosure')}
            title="Questions a visitor needs answered before trusting this covenant with funds"
            className="hidden lg:inline-flex items-center gap-1 shrink-0 text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded border bg-amber-500/15 border-amber-500/40 text-amber-300 light:bg-amber-50 light:text-amber-800 light:border-amber-300 hover:brightness-110 transition-all"
          >
            {disclosureGrade.criticalMissing.length} unanswered
          </button>
        )}
        {/* The publish gate, stated BEFORE the creator hits it. It used to surface only as a
            red toast at the moment they pressed Publish. */}
        {!starting && !dirty && detailsComplete === false && (
          <button
            type="button"
            onClick={() => openDrawer('settings')}
            className="hidden md:inline-flex items-center gap-1 shrink-0 text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded border bg-sky-500/15 border-sky-500/40 text-sky-300 light:bg-sky-50 light:text-sky-800 light:border-sky-300 hover:brightness-110 transition-all"
          >
            Name this page
          </button>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-end gap-1.5 md:gap-2 max-w-full">
        {/* Undo / redo, folded in from the editor library's own bar so the Studio
            keeps ONE toolbar. Disabled (not hidden) when there is no history, so
            the control set never shifts under the cursor. The empty-canvas start
            screen keeps the title and Publish, and leaves the rest until a page exists. */}
        {!starting && history && (
          <div className="hidden md:flex items-center gap-1 pr-1.5 mr-0.5 border-r border-white/10 light:border-slate-200">
            <button type="button" onClick={history.back} disabled={!history.hasPast} aria-label="Undo" title="Undo" className={iconOnly}>
              <Undo2 size={15} />
            </button>
            <button type="button" onClick={history.forward} disabled={!history.hasFuture} aria-label="Redo" title="Redo" className={iconOnly}>
              <Redo2 size={15} />
            </button>
          </div>
        )}
        {/* Panel collapse. Replacing the library header removed its two panel
            toggles and nothing took their place, so the canvas was locked at
            813 of 1440px with 579px of permanent panel and no keyboard path.
            These are the same controls, on the toolbar that replaced them:
            the library's documented UI action (see StudioPuckHeader) drives the
            same `leftSideBarVisible` / `rightSideBarVisible` state its own
            header drove, so the layout grid collapses the column to 0 and the
            canvas takes the width. `aria-pressed` states which way the toggle
            is currently set, and the label says what the click will do. */}
        {!starting && panels && (
          <div className="hidden md:flex items-center gap-1 pr-1.5 mr-0.5 border-r border-white/10 light:border-slate-200">
            <button
              type="button"
              onClick={panels.toggleLeft}
              aria-pressed={panels.leftVisible}
              aria-label={panels.leftVisible ? 'Hide the blocks panel' : 'Show the blocks panel'}
              title={panels.leftVisible ? 'Hide the blocks panel (wider canvas)' : 'Show the blocks panel'}
              className={iconOnly}
            >
              <PanelLeft size={15} />
            </button>
            <button
              type="button"
              onClick={panels.toggleRight}
              aria-pressed={panels.rightVisible}
              aria-label={panels.rightVisible ? 'Hide the page panel' : 'Show the page panel'}
              title={panels.rightVisible ? 'Hide the page panel (wider canvas)' : 'Show the page panel'}
              className={iconOnly}
            >
              <PanelRight size={15} />
            </button>
          </div>
        )}
        <button type="button" onClick={() => openDrawer('locks')} data-testid="studio-locks" aria-label="Locks on this page" title="Add another saved lock beside this one. Each lock keeps its own script and its own coin." className={barMint}>
          <Lock size={14} /> Locks
        </button>
        <button type="button" onClick={() => openDrawer('command')} data-testid="studio-blocks" aria-label="Blocks" title="Insert a block. Ctrl+K does the same." className={barMint}>
          <Search size={14} /> Blocks
        </button>
        <button type="button" onClick={() => openDrawer('preview')} data-testid="studio-preview" aria-label="Preview page" title="Full-size visitor preview." className={barMint}>
          <Eye size={14} /> Preview
        </button>
        <button
          type="button"
          onClick={onCopyPage}
          data-testid="studio-copy-page"
          title="Writes a layout file. It holds the page only, never wallet keys. There is no account."
          className={barQuiet}
        >
          <Download size={14} /> Copy page
        </button>
        <button
          ref={(node) => { moreBtnRef.current = node; toolsBtnRef.current = node; }}
          onClick={() => setActiveDrawer((cur) => (cur === 'more' ? null : 'more'))}
          aria-label="More page tools"
          data-testid="studio-more"
          aria-haspopup="dialog"
          aria-controls="studio-more-tools"
          aria-expanded={activeDrawer === 'more'}
          title="Code, theme, settings, and the rest"
          className="inline-flex items-center justify-center h-11 w-11 sm:h-9 sm:w-9 rounded-full border border-white/15 text-[#f5f5f7] hover:bg-white/5 transition-colors"
        >
          <MoreHorizontal size={18} />
        </button>
        {/* No aria-label here on purpose. "Publish page" masked the visible text, so a screen
            reader announced "Publish page" while the button read "Publishing..." and the state
            change was inaudible. The visible label IS the accessible name now, and aria-busy
            carries the in-flight state. */}
        <Button
          shimmer
          data-cvx-publish=""
          data-testid="studio-publish"
          onClick={detailsComplete === false ? () => openDrawer('settings') : onPublish}
          disabled={saving}
          aria-busy={saving || undefined}
          className="gap-1.5 text-[11px] h-11 px-3.5 md:h-8 font-bold"
        >
          <Globe size={15} />
          <span>{saving ? 'Publishing...' : (detailsComplete === false ? 'Name this page' : 'Publish')}</span>
        </Button>
      </div>
      </div>
      {/* A PERMANENT live region. A region created together with its text is frequently not
          announced at all, because assistive tech has nothing to diff against; this one is
          mounted empty from the start so the publish result is spoken when it lands. */}
      <p role="status" aria-live="polite" className="sr-only">
        {saving ? 'Publishing your page.' : ''}
      </p>

      {activeDrawer === 'more' && (
        <MoreMenu openDrawer={openDrawer} closeDrawer={closeDrawer} hasEditor={!!panels} blockCount={blockCount || 0} visitorOpen={!!visitorOpen} canVisitor={!!wideStudio} onToggleVisitor={toggleVisitor} onCopyPage={onCopyPage} onOpenCode={openCodeDrawer} onRevealBlocks={() => { if (panels && panels.leftVisible === false) panels.toggleLeft(); }} />
      )}
    </div>
  );
}

// overrides.header: replaces the editor library's ENTIRE default header (its own
// blue Publish, its centered "Page" label, its stranded undo/redo, its sidebar
// toggles) with the Covex toolbar. Neither `children` (the stock header) nor
// `actions` (the stock Publish) is rendered, which is what makes exactly one
// toolbar and exactly one Publish control exist on the surface.
function StudioPuckHeader() {
  const { history, appState, dispatch } = usePuck();
  // Panel visibility is ordinary editor UI state on the library's own store, and
  // `setUi` is the action its stock header dispatched from the very toggles this
  // toolbar replaced (@measured/puck 0.20.2: the header's toggleSidebars callback
  // dispatches { type: 'setUi', ui: { <side>SideBarVisible: !visible } }, and the
  // layout keys its grid columns off exactly those two flags). Reading and writing
  // them through usePuck() is therefore the supported path, not a private hook:
  // no internal module is imported and no DOM is reached into.
  //
  // The library additionally forces the OPPOSITE panel shut below 638px so both
  // cannot be open on a phone. That branch is unreachable here - the Studio swaps
  // to its phone editor at 767px - so a creator can never end up with a
  // panel hidden by a rule these buttons did not apply.
  const ui = appState?.ui;
  const setPanel = (key, value) => dispatch({ type: 'setUi', ui: { [key]: value } });
  const panels = ui
    ? {
        leftVisible: ui.leftSideBarVisible !== false,
        rightVisible: ui.rightSideBarVisible !== false,
        toggleLeft: () => setPanel('leftSideBarVisible', ui.leftSideBarVisible === false),
        toggleRight: () => setPanel('rightSideBarVisible', ui.rightSideBarVisible === false),
      }
    : null;
  return <StudioToolbar history={history} panels={panels} />;
}

// overrides.drawer: the sidebar block list, wrapped in the live search filter and
// followed by the docked live-token sheet (it used to float over this column and
// hide the last block row).
function StudioPuckFields({ children }) {
  const { selectedItem } = usePuck();
  const ctx = useContext(StudioChromeContext);
  const brief = buttonActionBrief(selectedItem, { address: ctx?.lock?.address || '' });
  const spendBrief = brief.lines[0] !== 'This block is page content. It does not spend.'
    && brief.lines[0] !== 'Select a button to read who signs and what the wallet will be asked.';
  return (
    <div>
      {spendBrief ? (
        <section aria-label="What this button does" className="cvx-button-brief">
          <p className="cvx-button-brief-title">{brief.title}</p>
          {brief.lines.map((line) => (
            <p key={line}>{line}</p>
          ))}
        </section>
      ) : null}
      {children}
    </div>
  );
}

function StudioPuckDrawer({ children }) {
  const ctx = useContext(StudioChromeContext);
  return (
    <>
      <BlockSearch
        paletteOpen={ctx?.activeDrawer === 'tools'}
        onClosePalette={ctx?.closeDrawer}
        onAddBlock={ctx?.onAddBlock}
      >
        {children}
      </BlockSearch>
      {/* Outside BlockSearch on purpose: its filter walks every <li> under its
          own root, and the token list is not a block list. */}
      <TokenCheatSheet liveData={ctx?.liveData} />
    </>
  );
}

// Module-scope and frozen: Puck copies `overrides` into its store, so a stable
// identity is what keeps the header and block list from remounting on every
// parent render. Exported so a test can mount the real editor and count the
// Publish controls it renders.
// eslint-disable-next-line react-refresh/only-export-components -- see StudioChromeContext above
export const STUDIO_PUCK_OVERRIDES = Object.freeze({
  header: StudioPuckHeader,
  drawer: StudioPuckDrawer,
  fields: StudioPuckFields,
});

/**
 * Drag and drop page builder for a covenant. Creators compose from the platform
 * component catalog only; the result is stored as JSON next to the covenant's
 * terminal config and rendered read-only on the public page. The transparency
 * panel on the public page is never part of this canvas.
 *
 * UX layer: covenant-aware creation tools, a one-click page-theme chooser,
 * a sidebar block-search, the
 * built-in device-preview toggle, and a click-to-insert live-token cheat-sheet.
 */
// The external resolver key a covenant is bound to, read only from the covenant's own record:
// the explicit oracle_pubkey_hex the deployer supplied at deploy, else the first 32-byte data push
// (0x20 + 32 bytes) in its redeem script - which for the resolver-bound kinds IS the resolver key
// the on-chain P2SH hash commits to. Returns '' when the covenant binds no resolver. Covex has no
// key of its own to fall back to, so an unbound covenant honestly resolves to nothing.
function boundResolverKey(covenant) {
  const explicit = String(covenant?.oracle_pubkey_hex || '').toLowerCase();
  if (/^[0-9a-f]{64}$/.test(explicit)) return explicit;
  const kind = String(covenant?.redeem_kind || '').toLowerCase();
  if (!/^oracle/.test(kind)) return '';
  const h = String(covenant?.redeem_script_hex || '').toLowerCase().replace(/[^0-9a-f]/g, '');
  for (let p = 0; p < h.length - 1; p += 2) {
    if (h.slice(p, p + 2) === '20' && p + 2 + 64 <= h.length) return h.slice(p + 2, p + 2 + 64);
  }
  return '';
}

export default function CovenantStudio() {
  const { id } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const isFresh = searchParams.get('fresh') === '1';
  const { address, signMessage, prepareWalletWindow } = useWallet();
  // The visitor pane is the clickable page beside the editor. It stays closed
  // until asked for, so the canvas keeps the width. Wide screens only.
  const wideStudio = !useIsMobile(1279);
  const [visitorOpen, setVisitorOpen] = useState(false);
  const showLivePane = wideStudio && visitorOpen;
  const toggleVisitor = useCallback(() => setVisitorOpen((open) => !open), []);
  const [covenant, setCovenant] = useState(null);
  const [stateOutpoint, setStateOutpoint] = useState(null);
  const [initialData, setInitialData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [revision, setRevision] = useState(0);
  // One-time "deploy succeeded" banner controlled by ?fresh=1 in the URL.
  // Dismiss strips the query param so a refresh never resurfaces it.
  const [showFreshBanner, setShowFreshBanner] = useState(isFresh);
  const [scriptWitnessOpen, setScriptWitnessOpen] = useState(false);
  // Single source of truth for every Studio drawer / overlay. Only one is open at
  // a time, which removes the prior "Esc closed only the topmost" ambiguity and
  // lets a single page-level Escape handler and one focus trap own the contract.
  // Drawer ids include 'tools', 'smart', 'themes', 'settings', 'more', 'tokens', 'help' and 'preview'.
  // Page settings drawer absorbs the only unique controls the old Fix page had
  // (stake / name / description), persisted via the SAME terminal-config POST.
  // The 'more' overflow menu collapses Settings / Theme / Create / Tokens behind
  // a single icon on <md so row 1 stays Back + Title + Publish (44px touch targets).
  const puckDataRef = useRef(EMPTY_PAGE);
  const [previewData, setPreviewData] = useState(EMPTY_PAGE);
  const [activeDrawer, setActiveDrawer] = useState(null);
  const openDrawer = useCallback((drawerId) => {
    setActiveDrawer(drawerId);
  }, []);
  const closeDrawer = useCallback(() => setActiveDrawer(null), []);
  // Deep link: ?panel=preview (or locks, command, settings, more, help, code...) opens that
  // drawer on load, and the open drawer stays in the address for sharing and for agents.
  useEffect(() => {
    const p = panelFromSearch(typeof window === 'undefined' ? '' : window.location.search);
    if (p) setActiveDrawer(p);
  }, []);
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const next = searchWithPanel(window.location.search, activeDrawer);
    if (next !== window.location.search) {
      try { window.history.replaceState(window.history.state, '', `${window.location.pathname}${next}${window.location.hash}`); } catch { /* sandboxed frame */ }
    }
  }, [activeDrawer]);
  useEffect(() => (typeof document === 'undefined' ? undefined : watchStudioChrome(document.body)), []);
  const openCodeDrawer = useCallback(() => openDrawer('code'), [openDrawer]);
  // Toolbar trigger refs for focus restore. The modal drawers (smart / themes /
  // settings / help) restore focus via useFocusTrap, but the inline 'tools' panel
  // and the 'more' overflow menu do not use the trap, so Escape / X close drops
  // focus to <body>. These refs let a small effect put focus back where it came
  // from, mirroring WalletButton's drawerWasOpen pattern.
  const toolsBtnRef = useRef(null);
  const moreBtnRef = useRef(null);
  // Bump this to force the Puck tree to re-mount with fresh data (tools / theme apply).
  const [dataKey, setDataKey] = useState(0);
  // ── UNSAVED WORK ──
  // The canvas lives in puckDataRef until Publish, and Publish costs a wallet signature, so
  // there can be no server autosave. Before this, that meant no dirty flag, no beforeunload
  // and no draft: closing the tab or following the toolbar's own "Back to covenant" link
  // destroyed the work silently. publishedRef is the last tree the SERVER has, so `dirty` is
  // a real comparison rather than a "something changed once" latch.
  const publishedRef = useRef(EMPTY_PAGE);
  const [dirty, setDirty] = useState(false);
  // `dirty` means the public page differs. `draftState` says whether that unpublished tree is
  // actually durable in localStorage. Keeping them separate prevents the toolbar from claiming
  // “saved on this device” during the debounce window or when private mode rejects the write.
  const [draftState, setDraftState] = useState('clean');
  // A draft found on this device that the server does not have. Offered for recovery rather
  // than applied silently: overwriting the published page without asking would be the same
  // class of surprise as losing the work.
  const [recoveredDraft, setRecoveredDraft] = useState(null);
  const recoveryPendingRef = useRef(false);
  const recoveryTrapRef = useRef(null);
  useFocusTrap(recoveryTrapRef, !!recoveredDraft);
  const draftTimer = useRef(null);
  const pendingDraft = useRef(null);
  const persistDraft = useCallback((data) => {
    if (draftTimer.current) clearTimeout(draftTimer.current);
    pendingDraft.current = null;
    const stored = saveDraft(id, data);
    if (stored) markStudioSession(id);
    setDraftState(stored ? 'saved' : 'unavailable');
    return stored;
  }, [id]);

  // Flush any pending debounced draft write on unmount, so navigating away inside the app
  // during the debounce window does not drop the last edits.
  useEffect(() => () => {
    if (draftTimer.current) clearTimeout(draftTimer.current);
    if (pendingDraft.current && saveDraft(id, pendingDraft.current)) markStudioSession(id);
  }, [id]);

  // The browser-level guard. Only armed while there is genuinely unsaved work, so it never
  // nags on a clean editor. Browsers ignore custom text here and show their own wording.
  useEffect(() => {
    if (!dirty) return undefined;
    const onBeforeUnload = (e) => {
      if (pendingDraft.current && saveDraft(id, pendingDraft.current)) markStudioSession(id);
      e.preventDefault();
      e.returnValue = '';
      return '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty, id]);
  // On phones the desktop drag canvas is replaced by touch-sized editing controls.
  const isMobile = useIsMobile();

  // Page-level Escape closes whichever drawer is open. One listener owns the
  // contract for the whole Studio so per-drawer Escape handlers are not needed.
  useEffect(() => {
    if (!activeDrawer) return undefined;
    // Panels that are NOT themselves modal dialogs. Everything else this owns renders as
    // role="dialog" aria-modal="true".
    // Tools is an inline panel, not a dialog, so any open dialog owns Escape.
    // More is itself a dialog: Escape closes it unless a second dialog is nested above it.
    const INLINE_PANELS = new Set(['tools']);
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      // ESCAPE BELONGS TO THE INNERMOST DIALOG.
      // This handler and lib/useDialog both listen on `window`, and stopPropagation does
      // nothing between two listeners on the SAME target; only stopImmediatePropagation
      // would, and even that depends on registration order, which favours this one because
      // the drawer always opens before anything nested inside it. The visible result was
      // that pressing Escape inside the palette's block-example dialog closed that dialog
      // AND tore down the entire Add-block panel behind it, so a creator lost the panel by
      // dismissing a tooltip-sized modal. Count the open modal dialogs instead: if one is
      // nested above the current drawer, it owns this keypress.
      const open = document.querySelectorAll('[role="dialog"][aria-modal="true"]').length;
      const nestedDialogOwnsIt = INLINE_PANELS.has(activeDrawer) ? open > 0 : open > 1;
      if (nestedDialogOwnsIt) return;
      closeDrawer();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeDrawer, closeDrawer]);

  useEffect(() => {
    const onKey = (e) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      const key = e.key.toLowerCase();
      const inField = e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.isContentEditable);
      if (key === 'k') {
        e.preventDefault();
        setActiveDrawer((cur) => (cur === 'command' ? null : 'command'));
        return;
      }
      if (inField) return;
      if (key === 'l' && !e.shiftKey) {
        e.preventDefault();
        setActiveDrawer((cur) => (cur === 'layers' ? null : 'layers'));
        return;
      }
      if (key === '/' || (key === '?' && e.shiftKey)) {
        e.preventDefault();
        setActiveDrawer((cur) => (cur === 'shortcuts' ? null : 'shortcuts'));
        return;
      }
      if (key === 'p' && e.shiftKey) {
        e.preventDefault();
        setActiveDrawer((cur) => (cur === 'preview' ? null : 'preview'));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Restore focus to the originating toolbar button when the 'tools' or 'more'
  // drawer transitions from open to closed. Mirrors WalletButton's drawerWasOpen
  // ref + focus call. Other drawers (smart / themes / settings / help) get this
  // via useFocusTrap so they need no extra handling here.
  // Restore focus ONLY when the panel closed to nothing. Every row of the overflow menu swaps
  // activeDrawer straight from 'more' to another drawer id, and this effect used to treat that
  // as a close and pull focus back to the overflow trigger, out of the modal that had just
  // opened and had just placed focus inside itself. The `=== null` test is the whole fix: a
  // handover to another drawer leaves focus where the new drawer's trap put it.
  const toolsWasOpen = useRef(false);
  useEffect(() => {
    if (activeDrawer === 'tools') { toolsWasOpen.current = true; return; }
    if (toolsWasOpen.current && activeDrawer === null && toolsBtnRef.current) toolsBtnRef.current.focus();
    toolsWasOpen.current = false;
  }, [activeDrawer]);
  const moreWasOpen = useRef(false);
  useEffect(() => {
    if (activeDrawer === 'more') { moreWasOpen.current = true; return; }
    if (moreWasOpen.current && activeDrawer === null && moreBtnRef.current) moreBtnRef.current.focus();
    moreWasOpen.current = false;
  }, [activeDrawer]);

  // ── HAS THE WALLET HAD ITS CHANCE? ──
  // WalletContext restores a remembered wallet inside a mount effect (and the extension arm
  // is asynchronous on top of that), so `address` is null on the first render for a creator
  // who never disconnected. The creator-only screen keyed straight off that, so returning to
  // your own Studio flashed a lockout before the wallet arrived. Wait only when there IS a
  // remembered choice to wait for: with none, no address is coming and the connect screen is
  // the honest thing to show immediately.
  const [walletSettled, setWalletSettled] = useState(() => {
    try {
      return typeof localStorage === 'undefined' || !localStorage.getItem('covex_connected_wallet');
    } catch {
      return true;
    }
  });
  useEffect(() => {
    if (walletSettled) return undefined;
    if (address) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional state sync inside this effect (the wallet restore we were waiting for has landed); React Compiler perf advisory, not a render-loop bug
      setWalletSettled(true);
      return undefined;
    }
    const t = setTimeout(() => setWalletSettled(true), WALLET_RESTORE_GRACE_MS);
    return () => clearTimeout(t);
  }, [address, walletSettled]);

  // Retry nonce: the ?fresh=1 post-deploy handoff must not dead-end on one
  // transient API blip, so the fetch below retries twice with a short backoff
  // and the not-found screen offers a manual Retry that bumps this nonce.
  const [fetchNonce, setFetchNonce] = useState(0);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional state sync/reset inside this effect (data-fetch loading reset, dependency-change reset, or external-event handler); React Compiler perf advisory, not a render-loop bug; tests cover the behavior
    setLoading(true);
    let cancelled = false;
    // A covenant saved on this device opens before the index answers. An indexed
    // record still replaces it when both reads succeed. A miss leaves this page.
    const known = localCovenantFromClaim(loadClaimSite(id));
    if (known) {
      const publishedLocal = EMPTY_PAGE;
      const stored = loadDraft(id);
      const openedLocal = stored?.data || publishedLocal;
      recoveryPendingRef.current = false;
      setCovenant(known);
      setRevision(0);
      setInitialData(openedLocal);
      puckDataRef.current = openedLocal;
      publishedRef.current = publishedLocal;
      setDirty(pageDiffers(openedLocal, publishedLocal));
      setDraftState(stored ? 'saved' : 'clean');
      setRecoveredDraft(null);
      setLoading(false);
    }
    const attempt = (triesLeft, delayMs) =>
      fetch(apiUrl(`/covenants/${encodeURIComponent(id)}`))
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
        .catch((e) => {
          if (cancelled || triesLeft <= 0) throw e;
          return new Promise((res) => setTimeout(res, delayMs)).then(() => attempt(triesLeft - 1, delayMs * 3));
        });
    const terminalConfig = () => fetch(apiUrl(`/terminal-config/${encodeURIComponent(id)}`))
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((d) => (d.success ? d : Promise.reject(new Error(d.error || 'Config unavailable'))));
    Promise.all([attempt(known ? 0 : 2, 300), terminalConfig()])
      .then(([d, terminal]) => {
        if (cancelled) return;
        const base = d.covenant || null;
        if (!base) {
          if (!known) setCovenant(null);
          return;
        }
        const c = {
          ...base,
          custom_ui_config: terminal.config || {},
          custom_ui_html: terminal.ui_html || '',
        };
        setCovenant(c);
        setRevision(Number.isSafeInteger(terminal.revision) && terminal.revision >= 0 ? terminal.revision : 0);
        const existing = c?.custom_ui_config?.puck_data;
        const isEmpty = !(existing && existing.content && existing.content.length);
        const published = isEmpty ? EMPTY_PAGE : existing;
        // Read the old local draft before mounting the empty editor. A creator's
        // unpublished work must remain recoverable across visits.
        const draft = loadDraft(id);
        const recoverable = !!(draft && pageDiffers(draft.data, published));
        // The recovery dialog blocks editing until Restore or Discard. Fresh
        // covenants start blank, then open the creation tools after compilation.
        // A reload of the tab that was already editing opens that draft directly.
        const data = published;
        const sameTab = recoverable && studioSessionOpen(id);
        const opened = sameTab ? draft.data : data;
        recoveryPendingRef.current = recoverable && !sameTab;
        setInitialData(opened);
        puckDataRef.current = opened;
        publishedRef.current = published;
        setDirty(pageDiffers(opened, published));
        setDraftState(sameTab ? 'saved' : 'clean');
        setRecoveredDraft(recoverable && !sameTab ? draft : null);
        if (draft && !recoverable) {
          clearDraft(id);
          forgetStudioSession(id);
        }
      })
      .catch(() => {
        if (cancelled || known) return;
        const local = localCovenantFromClaim(loadClaimSite(id));
        if (!local) {
          setCovenant(null);
          return;
        }
        setCovenant(local);
        setRevision(0);
        const published = EMPTY_PAGE;
        const draft = loadDraft(id);
        const opened = draft?.data || published;
        recoveryPendingRef.current = false;
        setInitialData(opened);
        puckDataRef.current = opened;
        publishedRef.current = published;
        setDirty(pageDiffers(opened, published));
        setDraftState(draft ? 'saved' : 'clean');
        setRecoveredDraft(null);
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [id, fetchNonce]);

  // On-chain action log: declared before the live-refresh effect below so the
  // tick handler's setActions reference is in scope at definition order.
  const [actions, setActions] = useState([]);
  const [actionsLoading, setActionsLoading] = useState(true);

  // Live refresh: keep the studio preview's on-chain figures current while the
  // creator designs. Merges ONLY volatile fields, never the canvas.
  useEffect(() => {
    if (!id) return undefined;
    const tick = () => {
      fetch(apiUrl(`/covenants/${encodeURIComponent(id)}`))
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          const f = d && d.covenant;
          if (!f) return;
          setCovenant((c) => (c ? { ...c, amount_kaspa: f.amount_kaspa, is_active: f.is_active, block_daa_score: f.block_daa_score, timestamp: f.timestamp, tx_count: f.tx_count } : c));
        })
        .catch(() => {});
      fetch(apiUrl(`/covenants/${encodeURIComponent(id)}/actions`))
        .then((r) => r.json())
        .then((d) => setActions(Array.isArray(d.actions) ? d.actions : []))
        .catch(() => {});
    };
    const iv = setInterval(tick, 20000);
    return () => clearInterval(iv);
  }, [id]);

  // On-chain action log + external resolver key, so the Studio PREVIEW shows EXACTLY what a
  // visitor sees: ActivityFeed / Leaderboard / PoolChart populate from real indexed actions,
  // and {{oracle_pubkey}} resolves to the resolver key this covenant commits to instead of the literal
  // token. Mirrors CovenantInteractive verbatim so the preview is faithful, not a hollow shell.
  // (the `actions`/`actionsLoading` state is declared above, before the live-refresh effect.)
  useEffect(() => {
    if (!id) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional state sync/reset inside this effect (data-fetch loading reset, dependency-change reset, or external-event handler); React Compiler perf advisory, not a render-loop bug; tests cover the behavior
    setActionsLoading(true);
    fetch(apiUrl(`/covenants/${encodeURIComponent(id)}/actions`))
      .then((r) => r.json())
      .then((d) => setActions(Array.isArray(d.actions) ? d.actions : []))
      .catch(() => {})
      .finally(() => setActionsLoading(false));
  }, [id]);

  // The EXTERNAL resolver key this covenant is actually bound to, surfaced to designed pages as
  // {{oracle_pubkey}}. MVP CUT: this used to come from GET /api/oracle/pubkey - "the Covex resolver
  // key". Covex holds no oracle key, that endpoint is gone, and there is no platform resolver
  // identity to publish. The only honest source is the covenant's OWN record: the external key the
  // deployer bound at deploy (oracle_pubkey_hex), else the first 32-byte push actually committed in
  // its redeem script. Resolves to '' (rendered hidden) when the covenant binds no resolver, so a
  // designed page shows an empty state rather than a borrowed identity.
  const oraclePubkey = useMemo(() => boundResolverKey(covenant), [covenant]);

  // The terminal-config signature gate recognizes only the indexed deployer.
  // A later owner claim does not grant publishing authority on the backend.
  const walletCreator = !!(address && covenant?.creator_addr && address === covenant.creator_addr);
  const onDevice = covenant?.local_only === true || searchParams.get('device') === '1';
  const isCreator = walletCreator || onDevice;
  // What this covenant actually is, read from its own script where one is on record.
  const profile = useMemo(() => covenantProfile(covenant), [covenant]);
  const kit = useMemo(() => opcodeKit(covenant), [covenant]);
  const [raffleLive, setRaffleLive] = useState(null);
  useEffect(() => {
    const kind = profile?.kind;
    if (kind !== 'raffle_lucky' && kind !== 'raffle_ten') {
      setRaffleLive(null);
      return undefined;
    }
    const seeded = raffleViewFromPublished({
      kind,
      config: covenant?.custom_ui_config,
      viewerAddress: address,
    });
    if (seeded) setRaffleLive(seeded);
    if (!covenant?.address || !covenant?.redeem_script_hex) return undefined;
    let stop = false;
    walkRaffleLive({
      kind,
      originTxId: String(id || '').split(':')[0],
      originAddress: covenant.address,
      originRedeemHex: covenant.redeem_script_hex,
      publishedKit: publishedRaffleKit(covenant?.custom_ui_config),
      fetchUtxos: (addr) => fetchAddressUtxos(addr, 'mainnet'),
      fetchTxs: (addr) => fetchAddressTransactions(addr, 'mainnet'),
      fetchTx: (txId) => fetchTransaction(txId, 'mainnet'),
      viewerAddress: address,
    }).then((walked) => {
      if (!stop && walked?.view) setRaffleLive(walked.view);
    }).catch(() => {});
    return () => { stop = true; };
  }, [profile?.kind, covenant, address, id]);

  const [tipReading, setTipReading] = useState(null);
  const [clockMs, setClockMs] = useState(() => Date.now());
  const [utxoDaa, setUtxoDaa] = useState(null);
  useEffect(() => {
    let cancelled = false;
    const tick = async () => {
      const reading = await fetchNowDaa('mainnet');
      if (!cancelled && reading.state === 'live') setTipReading(reading);
    };
    tick();
    const iv = setInterval(tick, 5000);
    const clock = setInterval(() => setClockMs(Date.now()), 250);
    return () => {
      cancelled = true;
      clearInterval(iv);
      clearInterval(clock);
    };
  }, []);
  useEffect(() => {
    const addr = covenant?.address;
    if (!addr) {
      setUtxoDaa(null);
      return undefined;
    }
    let cancelled = false;
    const ac = new AbortController();
    const tick = () => {
      fetchAddressUtxos(addr, covenant?.network || 'mainnet', ac.signal, { fallback: false })
        .then((rows) => {
          if (cancelled) return;
          const scores = (Array.isArray(rows) ? rows : []).map((u) => Number(u.daaScore)).filter((n) => Number.isFinite(n) && n > 0);
          setUtxoDaa(scores.length ? Math.min(...scores) : null);
        })
        .catch(() => {});
    };
    tick();
    const iv = setInterval(tick, 8000);
    return () => { cancelled = true; ac.abort(); clearInterval(iv); };
  }, [covenant?.address, covenant?.network]);
  const tipDaa = projectedTipDaa(tipReading?.nowDaa, tipReading?.fetchedAtMs, clockMs);
  const opensIndexed = indexedLockOpensHolding(covenant, covenant?.address);
  const liveProgress = useMemo(() => {
    const csv = csvBlocksFromCovenant(covenant, profile)
      || (opensIndexed ? refundAgeBlocks(profile) : null);
    if (csv) return csvProgress({ tipDaa, utxoDaa, csvBlocks: csv });
    const lock = lockDaaFromCovenant(covenant, profile);
    if (lock) return absoluteProgress({ tipDaa, lockDaa: lock, deployedDaa: covenant?.block_daa_score });
    return null;
  }, [covenant, profile, tipDaa, utxoDaa, opensIndexed]);

  // ── THE PAGE DETAILS, read from where the creator actually wrote them ──
  // A creator name/description lives in the SAVED CONFIG (custom_ui_config), never in the
  // covenant record: GET /api/covenants/:id serializes "name" as covenant_type and
  // "description" as the deploy-time summary, and nothing writes the config values back to
  // those columns. Reading the record here is what made publishing destructive: save() posted
  // `name: covenant.name`, so the first publish after a reload overwrote the creator's real
  // name with the machine id `p2sh-hashlock`.
  const creatorName = useMemo(() => humanCovenantName(covenant), [covenant]);
  const creatorDescription = useMemo(() => {
    const d = creatorConfig(covenant)?.description;
    return typeof d === 'string' ? d.trim() : '';
  }, [covenant]);
  // A covenant page is only VALID once a person has written both. The old gate tested
  // `covenant.name` / `covenant.description`, which a deploy ALWAYS fills with machine values
  // ("p2sh-hashlock", "Script-enforced hashlock covenant, 250 KAS locked"), so it never once
  // fired for a Covex-deployed covenant and pages shipped titled with a type slug.
  const detailsComplete = !!(creatorName && creatorDescription);
  const suggestedRecipe = useMemo(
    () => suggestedRecipeId({
      profile,
      redeemKind: covenant?.redeem_kind || '',
      text: `${creatorName} ${creatorDescription}`,
    }),
    [profile, covenant, creatorName, creatorDescription],
  );
  const lockStrip = useMemo(() => {
    const verified = covenant ? displayBalanceKas(covenant) : null;
    const amountKas = verified == null && covenant ? deployTimeKas(covenant) : verified;
    const amount = amountKas == null || Number.isNaN(Number(amountKas)) ? '' : `${Number(amountKas).toLocaleString()} KAS`;
    return {
      kind: profile?.title || covenant?.redeem_kind || '',
      amount,
      address: covenant?.address || covenant?.p2sh_address || '',
      opcode: (kit?.opcodes || []).find((op) => op && !op.push)?.name || '',
    };
  }, [profile, covenant, kit]);
  const agentSpecJson = useMemo(() => JSON.stringify(studioAgentSpec({
    allowedRecipeId: suggestedRecipe,
    address: covenant?.address || covenant?.p2sh_address || '',
    kind: profile?.kind || covenant?.redeem_kind || '',
    opcodes: (kit?.opcodes || []).map((op) => op.name),
  })), [suggestedRecipe, covenant, profile, kit]);

  // Live preview data so the creator sees EXACTLY what a visitor sees while designing. This
  // mirrors CovenantInteractive's liveData (same fields, same honesty rules) so the Studio
  // preview is faithful: ActivityFeed / Leaderboard / PoolChart populate from the real indexed
  // action log, {{oracle_pubkey}} resolves to the covenant's bound resolver key (or '' when it
  // binds none), and loading drives skeletons.
  const eventIndex = useMemo(() => buildReviewedEventIndex([]), []);
  const eventProjection = eventForCovenant(covenant, eventIndex);
  const liveData = useMemo(() => {
    if (!covenant) return { loading: actionsLoading };
    // The VERIFIED balance, not amount_kaspa. The old line fed the deploy-time figure into every
    // {{amount_kaspa}} / {{total_locked}} token on a creator's published page, so a drained
    // covenant advertised its original locked total to visitors forever.
    const verified = displayBalanceKas(covenant);
    const raffleLocked = raffleLive && Number.isFinite(Number(raffleLive.lockedKas))
      ? Number(raffleLive.lockedKas)
      : null;
    const locked = raffleLocked != null
      ? raffleLocked
      : (verified === null ? deployTimeKas(covenant) : verified);

    // Normalize the indexed on-chain action log into stable rows for the read-only blocks.
    // Same shape CovenantInteractive uses; no row is synthesized.
    const acts = (Array.isArray(actions) ? actions : []).map((a) => ({
      label: a.label || a.action || a.type || 'Action',
      detail: a.detail || '',
      address: a.address || a.from || a.creator || a.bettor_addr || '',
      amount_kaspa: Number(a.amount_kaspa ?? a.amount ?? 0) || 0,
      timestamp: a.timestamp != null ? Number(a.timestamp) : null,
      daa_score: a.daa_score != null ? Number(a.daa_score) : (covenant.block_daa_score || null),
    }));

    const poolA = covenant.funded_pool_a_kas != null ? Number(covenant.funded_pool_a_kas)
      : (covenant.pool_yes != null ? Number(covenant.pool_yes) : null);
    const poolB = covenant.funded_pool_b_kas != null ? Number(covenant.funded_pool_b_kas)
      : (covenant.pool_no != null ? Number(covenant.pool_no) : null);
    const hasSides = Number.isFinite(poolA) && Number.isFinite(poolB) && (poolA + poolB) > 0;
    const feeF = covenant.fee_pct != null ? Number(covenant.fee_pct) / 100 : null;
    const rebateF = covenant.rebate_pct != null ? Number(covenant.rebate_pct) / 100 : null;
    const haveFees = Number.isFinite(feeF) && Number.isFinite(rebateF);
    const winMult = (your, opp) => {
      if (!(your > 0)) return 0;
      return haveFees ? (1 - feeF) + (1 - feeF - rebateF) * (opp / your) : (your + opp) / your;
    };
    const payload = {
      loading: actionsLoading,
      // THE SAME call the public page makes (CovenantInteractive's covenantDisplayTitle), so
      // {{name}} resolves identically in the preview and on the live page. Reading
      // `covenant.name` here rendered the machine type id into the creator's own hero.
      name: covenantDisplayName(covenant),
      // From the chain, not from the 30-day archival flag. "Unverified" is its own status rather
      // than being rounded to either of the other two.
      status: pageStatusForRecord(covenant, fundingState(covenant), eventIndex),
      network: covenant.network || 'mainnet',
      amount_kaspa: locked,
      total_locked: `${locked.toLocaleString()} KAS`,
      tx_count: actions.length,
      raffle: raffleLive || null,
      raffle_filled: raffleLive ? String(raffleLive.filled) : (profile?.kind === 'raffle_lucky' || profile?.kind === 'raffle_ten' ? '0' : ''),
      raffle_tickets: raffleLive ? String(raffleLive.tickets) : (profile?.kind === 'raffle_lucky' ? '50' : profile?.kind === 'raffle_ten' ? '10' : ''),
      raffle_open: raffleLive ? String(raffleLive.open) : (profile?.kind === 'raffle_lucky' ? '50' : profile?.kind === 'raffle_ten' ? '10' : ''),
      raffle_yours: raffleLive?.yours?.length
        ? raffleLive.yours.map((n) => `#${n}`).join(', ')
        : (profile?.kind === 'raffle_lucky' || profile?.kind === 'raffle_ten' ? 'none' : ''),
      switch_heir: xonlyToAddress(profile?.params?.heir),
      switch_lock_daa: profile?.params?.lockDaa || '',
      lock_daa: profile?.params?.lockDaa || '',
      fee_pct: covenant.fee_pct != null ? covenant.fee_pct : '',
      rebate_pct: covenant.rebate_pct != null ? covenant.rebate_pct : '',
      // The SAME truncation the public page applies (CovenantInteractive's TRUNC at 8), not a
      // 12-char prefix. This is the `name` bug in miniature: the creator designed a page
      // against `kaspa:qz9x8w7v6u` and every visitor saw `kaspa:qz...32a1`, so the one
      // surface promising fidelity disagreed with the live page about a rendered value.
      creator: truncMiddle(covenant.creator_addr || covenant.address || '', 8),
      creator_addr: covenant.creator_addr || '',
      has_names_board: Array.isArray(covenant?.custom_ui_config?.puck_data?.content)
        && covenant.custom_ui_config.puck_data.content.some((block) => block?.type === 'NamesBoard'),
      daa_score: tipDaa || covenant.block_daa_score || 0,
      tip_daa: tipDaa || '',
      utxo_daa: utxoDaa || '',
      blocks_aged: liveProgress && Number.isFinite(liveProgress.aged) ? liveProgress.aged : '',
      blocks_remaining: liveProgress && Number.isFinite(liveProgress.remaining) ? liveProgress.remaining : '',
      csv_blocks: csvBlocksFromCovenant(covenant, profile) || '',
      lock_elapsed: liveProgress ? liveProgress.elapsed : '',
      verified_tier: covenant.verified_tier || 'FREE',
      // Structured live data the read-only blocks consume off metadata.live.
      actions: acts,
      pool: { total: locked, ...(hasSides ? { yes: poolA, no: poolB } : {}) },
      odds: hasSides ? { yes: winMult(poolA, poolB), no: winMult(poolB, poolA), basis: haveFees ? 'net-after-fee-rebate' : 'gross-before-fees' } : {},
      pool_total: locked,
      pool_yes: hasSides ? poolA : '',
      pool_no: hasSides ? poolB : '',
      odds_yes: hasSides && poolA > 0 ? winMult(poolA, poolB).toFixed(2) : '',
      odds_no: hasSides && poolB > 0 ? winMult(poolB, poolA).toFixed(2) : '',
      kickoff: covenant.kickoff_utc || covenant.kickoff || '',
      settle_at: covenant.settle_at || covenant.settle_utc || covenant.resolved_at || '',
      timelock: covenant.lock_daa != null ? covenant.lock_daa : (covenant.timelock_daa != null ? covenant.timelock_daa : ''),
      // external resolver identity (BIP340 x-only key) + outcome commitments, when present, so
      // a resolver-signer display shows the REAL bound key instead of the literal {{oracle_pubkey}}.
      // '' when this covenant binds no resolver: Covex has no key of its own to substitute.
      oracle_pubkey: oraclePubkey || '',
      commitment_a: covenant.h_a || '',
      commitment_b: covenant.h_b || '',
      // Static honesty label for the EnforcementBadge block (never a fund flow).
      enforcement_reality: covenant.enforcement_reality || '',
      // ── What the covenant says about ITSELF ──
      // The profile is read from the redeem script where one is on record, so the
      // ReleaseCondition and TimelockProgress blocks describe the lock consensus actually
      // enforces rather than whatever the creator typed. The disclosure grade carries the
      // creator's own answers AND the questions they have not answered, because a panel that
      // hides the unanswered ones is a badge that quietly means nothing.
      profile,
      disclosure: gradeDisclosure(profile, creatorConfig(covenant)?.disclosure || {}),
      // Verification inputs. A visitor can only check the page against the chain if the page
      // hands them the two values the check needs.
      p2sh_address: covenant.p2sh_address || covenant.address || '',
      // The tool blocks read this. Lock 0 is this covenant. An amount appears only when the
      // node returned a verified balance for this coin; an empty read stays empty.
      page_locks: pageLockRows(covenant, { amountKas: verified, covenantId: covenant.covenant_id || '' }),
      device_locks: Array.isArray(covenant.locks)
        ? covenant.locks.map((lock) => ({
          name: String(lock?.name || 'Script'),
          address: String(lock?.address || ''),
        })).filter((lock) => lock.address)
        : [],
      redeem_script_hex: covenant.redeem_script_hex || '',
      deployed_daa: covenant.block_daa_score || 0,
      opcodeKit: opcodeKit(covenant),
      event_lifecycle: eventProjection?.event_lifecycle || '',
      publication_section: eventProjection?.publication_section || '',
      deadline_daa: eventProjection?.deadline_daa ?? '',
      observed_daa: eventProjection?.observed_daa ?? '',
      ...(eventProjection ? { buy_actions_enabled: eventProjection.buy_actions_enabled === true } : {}),
    };
    return eventProjection ? overlayStatusOnStudioLive(payload, eventProjection) : payload;
  }, [covenant, actions, actionsLoading, oraclePubkey, profile, eventProjection, eventIndex, raffleLive, tipDaa, utxoDaa, liveProgress]);
  // The Lock field in each tool lists every lock on this page. There is no cap.
  useEffect(() => {
    setStudioLockNames((liveData?.page_locks || []).map((row) => row?.name || ''));
  }, [liveData]);

  // Dismiss the post-deploy success banner by stripping ?fresh=1 from the URL,
  // so a refresh never resurfaces it. Preserves any other query params present.
  const dismissFresh = useCallback(() => {
    setShowFreshBanner(false);
    const next = new URLSearchParams(searchParams);
    next.delete('fresh');
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);

  // Append a block to the active Puck tree from the ToolsPalette. Validates the
  // componentId against the puckConfig.components registry; an unknown id is a
  // no-op. The data is replaced via the same setInitialData + dataKey-bump pattern
  // applySmartTools / applyLook use, so Puck cleanly remounts with the new
  // tree. The block id matches the convention puckConfig.blk() uses.
  const onAddBlock = useCallback((componentId) => {
    if (!componentId || !puckConfig.components || !Object.prototype.hasOwnProperty.call(puckConfig.components, componentId)) {
      return;
    }
    const cur = puckDataRef.current || EMPTY_PAGE;
    const defaults = (puckConfig.components[componentId] && puckConfig.components[componentId].defaultProps) || {};
    const block = { type: componentId, props: { id: newBlockId(componentId), ...defaults } };
    const next = { ...cur, content: [...(cur.content || []), block], root: cur.root || { props: {} } };
    setInitialData(next);
    puckDataRef.current = next;
    setDataKey((k) => k + 1);
    // Explicit, because a dataKey remount does not guarantee the editor fires onChange, and
    // an added block that never marked the page dirty was a block the guards could not protect.
    setDirty(pageDiffers(next, publishedRef.current));
    persistDraft(next);
    toast.success(`Added "${blockLabel(componentId)}" block.`);
  }, [persistDraft]);

  const applyCanvasChange = useCallback((next) => {
    if (!next || !Array.isArray(next.content)) return;
    setInitialData(next);
    puckDataRef.current = next;
    setPreviewData(next);
    setDataKey((k) => k + 1);
    setDirty(pageDiffers(next, publishedRef.current));
    persistDraft(next);
  }, [persistDraft]);

  const onCopyToken = useCallback((token) => {
    const text = `{{${token}}}`;
    try { navigator.clipboard?.writeText(text); } catch { /* clipboard may be unavailable */ }
    toast.success(`Copied ${text}`);
  }, []);


  // Single POST to the protected terminal-config endpoint, reused by both the Puck
  // publish (page design) and the Page settings drawer (stake / name / description).
  // `overrides` lets the settings drawer change name / description / theme without a
  // separate endpoint or backend change. Stake round-trips inside theme.default_stake,
  // exactly like the old Fix page, so it reads back via GET /api/terminal-config/:id.
  const postConfig = useCallback(async ({ name, description, theme, puck_data, disclosure, custom_ui_code, surface, successMsg }) => {
    const ownsIndexed = !!(address && covenant?.creator_addr && address === covenant.creator_addr);
    const deviceOnly = covenant?.local_only === true || searchParams.get('device') === '1';
    if (deviceOnly && !ownsIndexed) {
      const page = puck_data || puckDataRef.current;
      if (page) persistDraft(page);
      toast.success('Saved on this device. This page is not published. Copy page off this device to take the layout with you. There is no account.');
      return false;
    }
    // Open the hosted wallet's named top-level window or mobile tab before fetching the
    // ownership challenge. Signing then uses that independent surface for explicit
    // approval. This is a no-op for wallets that are not hosted.
    if (!prepareWalletWindow()) {
      toast.error('Your browser blocked the wallet window. Allow pop-ups for Covex, then publish again.');
      return false;
    }
    setSaving(true);
    try {
      const payload = { name, description, theme, puck_data, disclosure, custom_ui_code, surface };
      const proof = await signCovenantOwnership(id, address, signMessage, {
        payload,
        expectedRevision: revision,
      });
      const res = await fetch(apiUrl(`/terminal-config/${encodeURIComponent(id)}`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, ...proof }),
      });
      const d = await res.json().catch(() => ({}));
      if (res.ok && (d.success || d.ok)) {
        if (Number.isSafeInteger(d.revision) && d.revision > revision) setRevision(d.revision);
        toast.success(successMsg || 'Saved.');
        return true;
      }
      if (res.status === 409) {
        toast.error(d.error || 'This page changed elsewhere. Your local draft is safe; reload before publishing.');
        return false;
      }
      toast.error(d.error || 'Save failed. Check covenant ownership and try again.');
      return false;
    } catch (e) {
      toast.error(e?.message || 'Network error while saving.');
      return false;
    } finally {
      setSaving(false);
    }
  }, [id, address, signMessage, prepareWalletWindow, revision, covenant, searchParams, persistDraft]);

  // Puck publish: persists the page design. Name / description / theme carry forward
  // from the covenant record so a publish never clobbers the Page settings values.
  // A covenant page is only VALID once its details exist: publishing a design with
  // no name or description would put an anonymous, unexplained page on a money
  // surface, so the publish blocks and routes the creator to Page settings first.
  const save = useCallback(async (data) => {
    const devicePage = covenant?.local_only === true || searchParams.get('device') === '1';
    const publishDecision = studioPublishDecision({
      deviceOnly: devicePage,
      idKind: covenant?.id_kind,
      lockAddress: covenant?.address,
      stateOutpoint,
    });
    if (!devicePage && !publishDecision.network) {
      toast.error(publishDecision.reason);
      return false;
    }
    if (!covenantIsCompiled(covenant) && !devicePage) {
      toast.error('Compile this covenant first. Studio publishes a page only after the lock exists on Kaspa.');
      return false;
    }
    if (!detailsComplete) {
      toast.error('Name and describe this page first, so visitors know what they are funding. Opening Page settings.');
      openDrawer('settings');
      return false;
    }
    const bindingReport = validateStudioBindings(data, liveData, eventForCovenant(covenant, eventIndex));
    if (!bindingReport.ok) {
      const first = bindingReport.stale[0] || bindingReport.authored[0];
      toast.error(first?.reason || 'Fix invalid or stale live bindings before publishing.');
      return false;
    }
    // Post the CREATOR's values, read from the saved config. Posting covenant.name here is
    // what overwrote a real name with the covenant type on the first publish after a reload.
    let publishedData = JSON.parse(JSON.stringify(data));
    if ((kit?.tools || []).length > 0 && !puckHasSpendControls(publishedData)) {
      const content = [
        {
          type: 'OpcodeActionBar',
          props: {
            id: newBlockId('OpcodeActionBar'),
            heading: 'What this lock can do',
            emptyText: 'No spend button is offered because no supporting opcode was found on the redeem script.',
          },
        },
        ...(publishedData.content || []),
      ];
      publishedData = { ...publishedData, content };
      setInitialData(publishedData);
      puckDataRef.current = publishedData;
      toast.info('Added lock actions from this redeem script so visitors can spend from the page.');
    }
    const ok = await postConfig({
      name: creatorName,
      description: creatorDescription,
      theme: covenant?.custom_ui_config?.theme || null,
      puck_data: publishedData,
      surface: 'puck',
      successMsg: 'The submitted page version is live.',
    });
    if (ok) {
      snapshotPublishedRevision(id, revision + 1, publishedData);
      // The submitted tree becomes the baseline. Edits made during the wallet
      // signature or request stay local and still need another Publish.
      publishedRef.current = publishedData;
      const current = puckDataRef.current;
      const changedWhileSaving = pageDiffers(current, publishedData);
      setDirty(changedWhileSaving);
      if (changedWhileSaving) persistDraft(current);
      else {
        if (draftTimer.current) clearTimeout(draftTimer.current);
        pendingDraft.current = null;
        clearDraft(id);
        forgetStudioSession(id);
        setDraftState('clean');
      }
      setRecoveredDraft(null);
      setCovenant((c) => (c ? {
        ...c,
        custom_ui_config: { ...(c.custom_ui_config || {}), puck_data: publishedData, surface: 'puck' },
      } : c));
      if (changedWhileSaving) {
        toast.info('Edits made while publishing are still unpublished. Publish again when ready.');
      } else {
        setActiveDrawer('published');
      }
    }
    return ok;
  }, [postConfig, covenant, openDrawer, detailsComplete, creatorName, creatorDescription, id, persistDraft, setActiveDrawer, liveData, eventIndex, revision, kit, searchParams, stateOutpoint]);

  // Page settings: stake amount + name / description override. Preserves the current
  // page design (puckDataRef) and merges stake into theme so neither is lost.
  const saveSettings = useCallback(async ({ name, description, stake, linked }) => {
    // The details ARE the validity: a claimed covenant page must carry a real name and
    // description before anything else about it can be trusted. Both are graded against what
    // a PERSON wrote, never against the record's machine-generated name/description, and
    // humanCovenantName rejects a machine id, so pasting the type slug back in does not pass.
    const nextName = (name || creatorName || '').trim();
    const nextDescription = (description || creatorDescription || '').trim();
    if (!nextName || !nextDescription) {
      toast.error('A name and a description are required to make this covenant page valid.');
      return false;
    }
    const baseTheme = covenant?.custom_ui_config?.theme || {};
    const theme = {
      ...baseTheme,
      default_stake: stake,
      linked_covenants: linkedCovenantIds({ linked_covenants: String(linked || '').split(/[\s,]+/) }, id),
    };
    const ok = await postConfig({
      name: nextName,
      description: nextDescription,
      theme,
      successMsg: 'Page settings saved. Amount, name and description updated.',
    });
    if (ok) {
      // Merge into custom_ui_config, which is where every reader (this page included) looks
      // for creator-written details. Writing them to `covenant.name` instead left the next
      // render reading the machine id straight back out of the record.
      setCovenant((c) => (c ? {
        ...c,
        custom_ui_config: { ...(c.custom_ui_config || {}), name: nextName, description: nextDescription, theme },
      } : c));
      closeDrawer();
    }
    return ok;
  }, [postConfig, covenant, closeDrawer, creatorName, creatorDescription, id]);

  // Save the transparency answers. Same protected endpoint, same ownership signature; the
  // backend merges by field, so writing answers cannot disturb the page, the theme or the
  // economics the Terminal owns.
  const saveDisclosure = useCallback(async (answers) => {
    const ok = await postConfig({
      name: creatorName,
      description: creatorDescription,
      theme: covenant?.custom_ui_config?.theme || null,
      disclosure: answers,
      successMsg: 'Transparency answers saved. Visitors see them on your page.',
    });
    if (ok) {
      setCovenant((c) => (c ? { ...c, custom_ui_config: { ...(c.custom_ui_config || {}), disclosure: answers } } : c));
      closeDrawer();
    }
    return ok;
  }, [postConfig, covenant, closeDrawer, creatorName, creatorDescription]);

  // Save the terminal code. Goes through the SAME merge-aware endpoint, so writing code
  // cannot disturb the page design, the theme or the economics the Terminal owns. `surface`
  // records which creator view the covenant page should render, because it renders exactly one.
  const saveCode = useCallback(async ({ code, makeLive, eventTheme }) => {
    const devicePage = covenant?.local_only === true || searchParams.get('device') === '1';
    if (!covenantIsCompiled(covenant) && !devicePage) {
      toast.error('Compile this covenant first. Studio publishes a page only after the lock exists on Kaspa.');
      return false;
    }
    const hasPublishedPage = !!(covenant?.custom_ui_config?.puck_data?.content || []).length;
    if (!makeLive && !hasPublishedPage) {
      toast.error('Publish a designed page before making it the public view.');
      return false;
    }
    let pageCode = code || '';
    if (pageCode.includes('<head>') && !/<base\s/i.test(pageCode)) {
      pageCode = pageCode.replace('<head>', `<head>\n<base href="${siteUrl('/')}"/>`);
    }
    const ok = await postConfig({
      name: creatorName,
      description: creatorDescription,
      theme: { ...(covenant?.custom_ui_config?.theme || {}), ...(eventTheme || {}) },
      custom_ui_code: pageCode,
      surface: makeLive ? 'code' : 'puck',
      successMsg: makeLive
        ? 'Code saved and published. Visitors now see your code.'
        : 'Code saved. Your designed page is still what visitors see.',
    });
    if (ok) {
      clearCodeDraft(id);
      setCovenant((c) => (c ? {
        ...c,
        custom_ui_html: pageCode,
        custom_ui_source: 'creator',
        custom_ui_config: {
          ...(c.custom_ui_config || {}),
          theme: { ...(c.custom_ui_config?.theme || {}), ...(eventTheme || {}) },
          surface: makeLive ? 'code' : 'puck',
        },
      } : c));
      closeDrawer();
    }
    return ok;
  }, [postConfig, covenant, closeDrawer, creatorName, creatorDescription, id, searchParams]);

  // The toolbar used to read the covenant record while the canvas hero read the
  // page's own headline, so one viewport showed two names for one page. The
  // toolbar now names the page: the hero block's title (tokens resolved against
  // the same live data the canvas uses), falling back to the covenant name when
  // the page has no hero yet.
  const [pageTitle, setPageTitle] = useState(() => pageHeadline(initialData));
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional state sync/reset inside this effect (the canvas tree was replaced by a load, tools or a theme apply, so the derived headline must resync); React Compiler perf advisory, not a render-loop bug
    setPageTitle(pageHeadline(initialData));
    if (initialData) setPreviewData(initialData);
  }, [initialData]);
  // Puck fires this on every data change. It writes the ref (as before) and only
  // touches state when the derived headline actually changed, so typing in a
  // field does not re-render the Studio shell.
  const onPuckChange = useCallback((d) => {
    if (recoveryPendingRef.current) return;
    puckDataRef.current = d;
    setPreviewData(d);
    const next = pageHeadline(d);
    setPageTitle((cur) => (cur === next ? cur : next));
    // Dirty is a comparison against what the server holds, so undoing back to the published
    // state correctly clears it instead of leaving a permanent "unsaved" badge.
    const changed = pageDiffers(d, publishedRef.current);
    setDirty((cur) => (cur === changed ? cur : changed));
    // Draft writes are debounced: Puck fires onChange on every keystroke, and a synchronous
    // localStorage write per keystroke is a jank source on a large tree.
    if (draftTimer.current) clearTimeout(draftTimer.current);
    if (changed) {
      setDraftState('saving');
      pendingDraft.current = d;
      draftTimer.current = setTimeout(() => {
        if (pendingDraft.current) {
          const stored = saveDraft(id, pendingDraft.current);
          if (stored) markStudioSession(id);
          setDraftState(stored ? 'saved' : 'unavailable');
        }
        pendingDraft.current = null;
      }, DRAFT_DEBOUNCE_MS);
    } else {
      pendingDraft.current = null;
      clearDraft(id);
      forgetStudioSession(id);
      setDraftState('clean');
    }
  }, [id]);
  // The phone editor uses the same page tree, dirty comparison, draft debounce and
  // Publish handler as the desktop Puck canvas. Structural changes also persist
  // immediately so add/remove/reorder survives a quick tab close.
  const onMobileChange = useCallback((next, structural = false) => {
    setInitialData(next);
    puckDataRef.current = next;
    if (structural) setDataKey((key) => key + 1);
    onPuckChange(next);
    if (structural) persistDraft(next);
  }, [onPuckChange, persistDraft]);
  const toolbarTitle = useMemo(() => {
    // The fallback is the SHARED display name, not the raw record field, so an unnamed page
    // reads "Hashlock" rather than "p2sh-hashlock".
    const raw = pageTitle || covenantDisplayName(covenant);
    return `${resolveTokens(raw, liveData) || 'Covenant'}, Covenant Studio`;
  }, [pageTitle, covenant, liveData]);

  // Everything the toolbar needs, in one memoized value so the Puck header does
  // not re-render on unrelated parent updates.
  // Reads the ref at CLICK time on purpose: the live editor tree is written on
  // every Puck change, so capturing it in the closure would publish a stale page.
  const publish = useCallback(() => {
    save(puckDataRef.current);
  }, [save]);
  useEffect(() => {
    const onAction = (event) => {
      const detail = event?.detail;
      if (!detail || detail.type !== 'COVENANT_ACTION') return;
      event.preventDefault();
      const action = typeof detail.action === 'string' ? detail.action : 'interact';
      if (isRecoveryAction(action) && covenant?.redeem_script_hex) {
        const parts = String(covenant.tx_id || id || '').split(':');
        sessionStorage.setItem('redeem_covenant', JSON.stringify({
          redeem_script_hex: covenant.redeem_script_hex,
          tx: parts[0],
          outpoint: parts[1] || '0',
          kind: covenant.redeem_kind,
          lock_daa: null,
          preimage: '',
        }));
        window.open('/sandbox#claim', '_blank', 'noopener,noreferrer');
        toast.success('Visitor spend opened in Claim so you can try the action.');
        return;
      }
      if (action === 'script_witness') {
        if (!covenant?.redeem_script_hex) {
          toast.error('No redeem script is recorded for this covenant.');
          return;
        }
        setScriptWitnessOpen(true);
        return;
      }
      if (action === 'interact') {
        toast.success('Visitor click opens the interact panel on the public page.');
        return;
      }
      toast.success(`Visitor click: ${action}.`);
    };
    const onFrameAction = (event) => {
      const data = event?.data;
      if (!data || data.type !== 'COVENANT_ACTION' || data.action !== 'script_witness') return;
      if (event.origin !== window.location.origin && event.origin !== 'null') return;
      if (!covenant?.redeem_script_hex) return;
      setScriptWitnessOpen(true);
    };
    window.addEventListener(COVENANT_ACTION_EVENT, onAction);
    window.addEventListener('message', onFrameAction);
    return () => {
      window.removeEventListener(COVENANT_ACTION_EVENT, onAction);
      window.removeEventListener('message', onFrameAction);
    };
  }, [covenant, id]);
  // Leaving the Studio with unsaved work used to be a silent loss, so the toolbar's own Back
  // link asks first. The draft is already on disk by then, so a creator who confirms can still
  // recover it on the next visit; the confirm exists to stop the surprise, not to be the
  // only safety net.
  const confirmLeave = useCallback(() => {
    if (!dirty) return true;
    if (pendingDraft.current) {
      if (saveDraft(id, pendingDraft.current)) markStudioSession(id);
      pendingDraft.current = null;
    }
    return window.confirm('You have unsaved page changes. Leave the Studio anyway? Your draft is kept on this device and offered again next time.');
  }, [dirty, id]);

  const exportStudioBackup = useCallback(() => {
    try {
      const body = createStudioDraftExport(id, revision, puckDataRef.current || EMPTY_PAGE);
      const url = URL.createObjectURL(new Blob([body], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = `covex-studio-${String(id).slice(0, 16)}-revision-${revision}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      // Safari and some mobile browsers start the download asynchronously. Revoking
      // in the same task can invalidate the blob before the browser consumes it.
      setTimeout(() => URL.revokeObjectURL(url), 1_000);
      toast.success('Studio backup exported. It contains page layout only, never wallet keys.');
    } catch (error) {
      toast.error(error?.message || 'Could not export this Studio page.');
    }
  }, [id, revision]);

  // Ask before a restore throws the current canvas away. Only asks when there is something
  // to lose: an empty canvas, or one identical to what is published, needs no question.
  const confirmReplaceCanvas = useCallback((what) => {
    const cur = puckDataRef.current;
    if (!(cur && cur.content && cur.content.length)) return true;
    if (!pageDiffers(cur, publishedRef.current)) return true;
    return window.confirm(`${what} Your unpublished changes would be lost. Continue?`);
  }, []);

  const importStudioBackup = useCallback(async (file) => {
    try {
      const parsed = parseStudioDraftExport(await file.text(), id);
      if (!confirmReplaceCanvas('Restoring this file replaces the canvas.')) return;
      const next = parsed.data;
      const changed = pageDiffers(next, publishedRef.current);
      setInitialData(next);
      puckDataRef.current = next;
      setDataKey((key) => key + 1);
      setDirty(changed);
      if (changed) persistDraft(next);
      else {
        clearDraft(id);
        forgetStudioSession(id);
      }
      closeDrawer();
      toast.success(parsed.baseRevision === revision
        ? 'Studio backup restored. Review it, then publish when ready.'
        : `Studio backup restored from revision ${parsed.baseRevision}. Review it against current revision ${revision} before publishing.`);
    } catch (error) {
      toast.error(error?.message || 'Could not import this Studio backup.');
    }
  }, [closeDrawer, confirmReplaceCanvas, id, persistDraft, revision]);

  // Graded against the answers ALREADY SAVED, not the drawer's in-progress draft, so the
  // toolbar nudge reflects what a visitor would see on the published page right now.
  const disclosureGrade = useMemo(
    () => gradeDisclosure(profile, creatorConfig(covenant)?.disclosure || {}),
    [profile, covenant],
  );

  const showStart = !((initialData?.content) || []).length && !recoveredDraft;

  const chrome = useMemo(() => ({
    covenantId: id,
    title: toolbarTitle,
    saving,
    dirty,
    draftState,
    revision,
    detailsComplete,
    disclosureGrade,
    activeDrawer,
    openDrawer,
    closeDrawer,
    setActiveDrawer,
    onAddBlock,
    opcodeKit: kit,
    onPublish: publish,
    onCopyPage: exportStudioBackup,
    openCodeDrawer,
    confirmLeave,
    toolsBtnRef,
    moreBtnRef,
    liveData,
    starting: false,
    lock: lockStrip,
    blockCount: (initialData?.content || []).length,
    allowedRecipeId: suggestedRecipe,
    visitorOpen: showLivePane,
    wideStudio,
    toggleVisitor,
  }), [id, toolbarTitle, saving, dirty, draftState, revision, detailsComplete, disclosureGrade, activeDrawer, openDrawer, closeDrawer, openCodeDrawer, onAddBlock, kit, publish, exportStudioBackup, confirmLeave, liveData, showStart, lockStrip, initialData, suggestedRecipe, showLivePane, wideStudio, toggleVisitor]);

  if (loading) {
    return <div className="flex justify-center py-32" role="status" aria-busy="true" aria-label="Loading studio"><Spinner size="lg" label="Loading studio" /></div>;
  }
  if (!covenant) {
    return (
      <div className="max-w-xl mx-auto px-4 sm:px-6 py-24 text-center">
        <p className="text-white font-bold mb-2">Covenant not found</p>
        <p className="text-sm text-[#f7f8fa] mb-4">A just-deployed covenant can take a moment to appear. Retry, or head back to the Explorer.</p>
        <div className="flex items-center justify-center gap-4">
          <button type="button" onClick={() => setFetchNonce((n) => n + 1)} className="inline-flex min-h-11 items-center text-kaspa-green text-sm underline">Retry</button>
          <Link to="/" className="inline-flex min-h-11 items-center text-kaspa-green text-sm underline">Back to Explorer</Link>
        </div>
      </div>
    );
  }
  // A remembered wallet is still being restored: show the wait, not a lockout.
  if (!isCreator && !walletSettled) {
    return (
      <div className="flex flex-col items-center justify-center py-32 gap-3" role="status" aria-busy="true">
        <Spinner size="lg" label="Reconnecting your wallet" />
        <p className="text-[12px] text-[#f7f8fa] light:text-slate-500">Reconnecting your wallet...</p>
      </div>
    );
  }
  if (!isCreator) {
    // Two DIFFERENT situations that used to render the same dead end. Neither offered a way
    // to connect, so a creator arriving from a bookmark could only leave.
    const connected = !!address;
    const claimedOwner = !!(connected && covenant?.owner_addr && address === covenant.owner_addr);
    const gateName = covenantDisplayName(covenant);
    const gateState = fundingState(covenant);
    const gateBalance = displayBalanceKas(covenant);
    // funding_state can still say funded after the UTXO is spent. spendable is the
    // same flag the editor uses, so this gate must not print a locked balance then.
    const gateHeld = covenant?.spendable === false
      ? 'This covenant is already spent. Nothing is locked on chain right now.'
      : gateState === 'empty'
        ? 'Nothing is locked on chain right now.'
        : gateState === 'funded' && gateBalance != null
          ? `${new Intl.NumberFormat('en-US', { maximumFractionDigits: 3 }).format(gateBalance)} KAS locked on chain.`
          : 'The chain balance has not been checked yet.';
    const gateHeadline = claimedOwner
      ? 'The deployer wallet publishes this page'
      : connected
        ? 'This covenant belongs to another wallet'
        : 'Connect your wallet to open the Studio';
    const gateDetail = claimedOwner
      ? 'Your wallet claimed this covenant, but page publishing requires a signature from its indexed deployer. Connect that wallet to edit the Studio page.'
      : connected
        ? 'The Studio accepts the wallet recorded as this covenant\'s deployer. Switch to that wallet to edit its page.'
        : 'Connect the wallet that deployed this covenant to open its page builder.';
    return (
      <div className="no-reading-column mx-auto flex min-h-0 max-w-3xl items-start px-4 py-3 sm:min-h-[72vh] sm:items-center sm:px-6 sm:py-16">
        <section aria-label="Open the Studio" className="w-full rounded-[28px] border border-white/10 bg-[#12161e] p-3 shadow-[0_40px_90px_-48px_rgba(0,0,0,0.9)] light:border-slate-200 light:bg-white sm:p-10">
          <p className="text-[11px] font-bold uppercase tracking-[0.18em] text-[#f3f5f8]">Studio</p>
          <p className="mt-2 text-[13px] leading-snug text-[#f7f8fa] light:text-slate-700 sm:text-[14px]">Studio builds the interface for this saved covenant. The build steps are not on this screen. This screen waits for the deployer wallet.</p>
          <h1 className="mt-1 text-3xl font-black tracking-tight text-white light:text-slate-900 sm:mt-3 sm:text-4xl"><GreenWord text={gateName} /></h1>
          <p className="mt-1 font-mono text-[12px] text-[#c5cdd6] light:text-slate-600 sm:mt-2">{truncMiddle(String(id || ''), 8)}</p>
          <p className="mt-1.5 text-[13px] leading-snug text-[#f7f8fa] light:text-slate-700 sm:mt-3 sm:text-[14px] sm:leading-relaxed">{gateHeld}</p>
          <div className="mt-3 flex items-start gap-2.5 rounded-2xl border border-white/10 bg-black/30 p-3 light:border-slate-200 light:bg-slate-50 sm:mt-8 sm:gap-3 sm:p-4">
            <Lock size={18} className="mt-0.5 shrink-0 text-[#49eacb] sm:hidden" aria-hidden="true" />
            <Lock size={20} className="mt-0.5 hidden shrink-0 text-[#49eacb] sm:block" aria-hidden="true" />
            <div className="min-w-0">
              <h2 className="text-[15px] font-bold leading-snug text-white light:text-slate-900 sm:text-[17px]">{gateHeadline}</h2>
              <p className="mt-1 text-[13px] leading-snug text-[#f7f8fa] light:text-slate-700 sm:mt-2 sm:text-[14px] sm:leading-relaxed">{gateDetail}</p>
            </div>
          </div>
          <p className="mt-3 text-[14px] leading-relaxed text-white sm:mt-6">Studio changes the page. The redeem script stays the one Kaspa already holds.</p>
          <ul className="studio-gate-actions mt-2 grid grid-cols-3 gap-1.5 sm:mt-3 sm:gap-2">
            <li>
              {connected ? (
                <span className="block rounded-2xl border border-white/10 bg-white/[0.03] px-2 py-2 text-[12px] font-semibold leading-snug text-white light:border-slate-200 light:bg-slate-50 light:text-slate-900 sm:px-3 sm:py-3 sm:text-[13px]">Use the deployer wallet</span>
              ) : (
                <button
                  type="button"
                  onClick={() => document.getElementById('studio-gate-connect')?.querySelector('button')?.click()}
                  className="block h-full w-full rounded-2xl border border-white/70 bg-white/[0.06] px-2 py-2 text-left text-[12px] font-semibold leading-snug text-white outline-none hover:border-white focus-visible:ring-2 focus-visible:ring-white/50 light:text-slate-900 sm:px-3 sm:py-3 sm:text-[13px]"
                >
                  Connect the wallet that deployed this covenant
                </button>
              )}
            </li>
            <li className="rounded-2xl border border-white/10 bg-white/[0.03] px-2 py-2 light:border-slate-200 light:bg-slate-50 sm:px-3 sm:py-3">
              <span className="block text-[12px] font-semibold leading-snug text-[#c5cdd6] light:text-slate-600 sm:text-[13px]">Design the public page</span>
            </li>
            <li className="rounded-2xl border border-white/10 bg-white/[0.03] px-2 py-2 light:border-slate-200 light:bg-slate-50 sm:px-3 sm:py-3">
              <span className="block text-[12px] font-semibold leading-snug text-[#c5cdd6] light:text-slate-600 sm:text-[13px]">Publish when it is ready</span>
            </li>
          </ul>
          <div id="studio-gate-connect" className="mt-3 sm:mt-8">
            <WalletButton fullLabel prominent />
          </div>
          <Link to={`/covenant/${encodeURIComponent(id)}`} className="mt-2 inline-flex min-h-11 items-center text-[14px] font-semibold text-[#49eacb] underline underline-offset-4 sm:mt-5">View the covenant instead</Link>
        </section>
      </div>
    );
  }

  return (
    <div className="covex-studio relative flex min-h-0 flex-1 flex-col overflow-hidden bg-transparent">
      <section className="mx-4 mt-3 rounded-2xl border border-white/15 bg-[#12161e] px-4 py-3 light:border-slate-200 light:bg-white" aria-label="Studio page rules">
        <h2 className="text-[15px] font-semibold text-white light:text-slate-900">The page and the script are separate</h2>
        <p className="pt-2 text-[14px] leading-relaxed text-white light:text-slate-800">Studio changes the page. The redeem script stays the one Kaspa already holds. Add a section, then publish with the wallet that deployed the lock.</p>
        {onDevice && !walletCreator ? (
          <p className="pt-2 text-[14px] leading-relaxed text-white light:text-slate-800" data-testid="studio-on-device">
            This page stays on this device. Copy page off this device writes a layout file. There is no account. A hosted page still needs the wallet that deployed the indexed lock.
          </p>
        ) : null}
        {covenant?.id_kind === 'program' ? (
          <div data-testid="studio-program-page">
            <p className="pt-2 text-[14px] leading-relaxed text-white light:text-slate-800">
              This program has no lock address. The state coin is a different output. This page describes the program.
            </p>
            <StateFundingPanel redeemHex={covenant.redeem_script_hex || ''} onPlan={setStateOutpoint} />
            <LiveCoinPanel />
          </div>
        ) : null}
        {covenant?.id_kind === 'script' ? (
          <p className="pt-2 text-[14px] leading-relaxed text-white light:text-slate-800" data-testid="studio-script-page">
            This id is the hash of the redeem. It is not a funding transaction. The address is the lock.
          </p>
        ) : null}
        {onDevice && covenant?.address ? (
          <p className="pt-2 break-all font-mono text-[13px] leading-relaxed text-white light:text-slate-800" data-testid="studio-lock-address">
            {covenant.address} Sending KAS to this address locks it to the script.
          </p>
        ) : null}
        {Array.isArray(covenant?.locks) && covenant.locks.length > 0 ? (
          <p className="pt-2 text-[14px] leading-relaxed text-white light:text-slate-800" data-testid="studio-many-locks">
            This page lists {covenant.locks.length === 1 ? 'another lock' : `${covenant.locks.length} other locks`}. Each lock keeps its own script. This page does not spend one lock to pay another.
          </p>
        ) : null}
      </section>
      {/* BuildStepsRail returns null on this route. The connect screen does not
          name Lock, Site, and Share, and this editor does not mount that rail. */}

      {showFreshBanner && (
        <div className="cvx-notice flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3 px-3 md:px-5 py-3 border-b border-white/[0.08] light:border-slate-200">
          <div className="flex items-center gap-2 flex-1 min-w-0">
            <span className="flex items-center justify-center h-6 w-6 rounded-full bg-emerald-500/20 light:bg-emerald-600/15 text-emerald-300 light:text-emerald-700 shrink-0">
              <Check size={13} />
            </span>
            <p className="text-[12.5px] font-bold text-white light:text-slate-900 truncate">
              Your covenant is live. Now design its public page.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={dismissFresh}
              className="inline-flex min-h-11 items-center gap-1.5 px-3 rounded-xl bg-kaspa-green text-black text-[12px] font-bold hover:brightness-110 transition-all"
            >
              Start from the empty canvas <ArrowRight size={12} />
            </button>
            <button
              type="button"
              onClick={dismissFresh}
              aria-label="Dismiss success banner"
              className="flex items-center justify-center h-11 w-11 sm:h-9 sm:w-9 rounded-xl text-[#f7f8fa] light:text-slate-600 hover:text-white light:hover:text-slate-900 hover:bg-white/5 light:hover:bg-slate-100 transition-colors"
            >
              <X size={15} />
            </button>
          </div>
        </div>
      )}

      {/* ── UNSAVED WORK FOUND ON THIS DEVICE ──
          Offered, never applied silently: restoring over the live page without asking is the
          same kind of surprise as losing the work in the first place. */}
      {recoveredDraft && (
        <div className="fixed inset-0 z-[140] flex items-center justify-center bg-black/75 p-3 sm:p-5 backdrop-blur-sm">
          <div ref={recoveryTrapRef} role="dialog" aria-modal="true" aria-label="Restore unfinished page" className="cvx-notice cvx-notice--warn w-full max-w-xl flex flex-col gap-4 p-5 rounded-2xl border border-amber-500/35 bg-surface-dialog light:bg-white shadow-ambient">
          <div className="flex items-center gap-2 flex-1 min-w-0">
            <span className="flex items-center justify-center h-6 w-6 rounded-full bg-amber-500/20 light:bg-amber-600/15 text-amber-300 light:text-amber-800 shrink-0">
              <AlertTriangle size={13} />
            </span>
            <p className="text-[12px] text-[#f7f8fa] light:text-slate-700 min-w-0">
              <span className="font-bold">Unpublished changes from {draftAge(recoveredDraft.savedAt)}</span>
              <span> are saved on this device. Restore them or discard them before editing.</span>
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                const d = recoveredDraft.data;
                recoveryPendingRef.current = false;
                setInitialData(d);
                puckDataRef.current = d;
                setDataKey((k) => k + 1);
                setDirty(pageDiffers(d, publishedRef.current));
                setDraftState('saved');
                setRecoveredDraft(null);
                toast.success('Draft restored. Publish when you are ready.');
              }}
              className="inline-flex items-center gap-1.5 px-3 h-9 rounded-xl bg-amber-500 text-black text-[12px] font-bold hover:brightness-110 transition-all"
            >
              <RotateCcw size={13} /> Restore draft
            </button>
            <button
              type="button"
              onClick={() => {
                recoveryPendingRef.current = false;
                clearDraft(id);
                forgetStudioSession(id);
                setDraftState('clean');
                setRecoveredDraft(null);
              }}
              className="inline-flex items-center px-3 h-9 rounded-xl text-[12px] font-semibold text-amber-200 light:text-amber-900 hover:bg-amber-500/10 transition-colors"
            >
              Discard draft
            </button>
          </div>
          </div>
        </div>
      )}

      {/* ── THIS COVENANT CAN NO LONGER TAKE FUNDS ──
          The Studio published pages carrying Action Button and staking blocks for covenants
          whose UTXO was already spent, so a visitor could be walked into a payment to a
          settled covenant. The creator is told once, here, where they are designing it. */}
      {covenant && covenant.spendable === false && (
        <div className="cvx-notice cvx-notice--danger flex items-start gap-2 px-3 md:px-5 py-3 border-b border-white/[0.08] light:border-slate-200">
          <AlertTriangle size={14} className="text-rose-300 light:text-rose-700 shrink-0 mt-0.5" />
          <p className="text-[12px] text-[#f7f8fa] light:text-slate-700 leading-relaxed">
            <span className="font-bold">This covenant is already spent.</span> You can still design and
            publish its page as a record, but remove any deposit or action blocks: they would invite a
            visitor to fund a covenant that can no longer pay out.
          </p>
        </div>
      )}

      <StudioChromeContext.Provider value={chrome}>
        {/* Desktop uses Puck's canvas. Phones use the same data and publish path
            through touch-sized controls, with one shared toolbar. An empty canvas
            starts blank. There is no page template. */}
        {isMobile ? (
          <>
            <StudioToolbar />
            <MobileStudioEditor
              data={initialData || EMPTY_PAGE}
              liveData={liveData}
              saving={saving}
              dirty={dirty}
              draftState={draftState}
              revision={revision}
              onChange={onMobileChange}
              onOpenDrawer={openDrawer}
              showStart={false}
            />
          </>
        ) : showLivePane ? (
          <div className="covex-studio-split">
            <div className="covex-studio-edit">
              <Puck
                key={dataKey}
                config={puckConfig}
                data={initialData || EMPTY_PAGE}
                metadata={{ live: liveData }}
                viewports={VIEWPORTS}
                onChange={onPuckChange}
                onPublish={save}
                overrides={STUDIO_PUCK_OVERRIDES}
              />
            </div>
            <LiveSitePane data={previewData} liveData={liveData} covenantId={id} covenant={covenant} onClose={() => setVisitorOpen(false)} />
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col">
            {showStart ? (
              <div className="flex flex-wrap items-center gap-2 px-4 py-2" data-layout-from-covenant>
                <p className="min-w-0 basis-full text-[13px] leading-relaxed text-[#f7f8fa] light:text-slate-600 sm:basis-auto sm:flex-1">
                  This page is empty. Lay it out from this covenant, or drag a tool from the Tools list onto the canvas.
                </p>
                {COVENANT_LAYOUTS.map((l) => (
                  <button
                    key={l.id}
                    type="button"
                    data-layout={l.id}
                    className="inline-flex min-h-11 items-center rounded-xl border border-white/15 px-3 text-[13px] font-semibold text-[#49eacb] hover:bg-white/5"
                    onClick={() => {
                      const made = covenantLayout(liveData?.page_locks || [], { layout: l.id, title: covenant?.custom_ui_config?.name || covenant?.name || '' });
                      applyCanvasChange({ content: made.content, zones: made.zones, root: { props: { ...(puckConfig.root?.defaultProps || {}), ...made.root.props } } });
                    }}
                  >
                    {l.label}
                  </button>
                ))}
              </div>
            ) : null}
            <Puck
              key={dataKey}
              config={puckConfig}
              data={initialData || EMPTY_PAGE}
              metadata={{ live: liveData }}
              viewports={VIEWPORTS}
              onChange={onPuckChange}
              onPublish={save}
              overrides={STUDIO_PUCK_OVERRIDES}
            />
          </div>
        )}
      </StudioChromeContext.Provider>

      {/* ToolsPalette and the live-token sheet both dock into the editor's own
          sidebar column via overrides.drawer (see STUDIO_PUCK_OVERRIDES), so
          neither floats over the block list or the field editor any more. */}
      {activeDrawer === 'tokens' && (
        <TokenCheatSheetModal onClose={closeDrawer} liveData={liveData} />
      )}

      {activeDrawer === 'locks' && (
        <LocksDrawer
          pageId={id}
          covenant={covenant}
          onAdded={(locks) => setCovenant((cur) => (cur ? { ...cur, locks } : cur))}
          onClose={closeDrawer}
        />
      )}
      {scriptWitnessOpen && covenant?.redeem_script_hex ? (
        <div className="fixed inset-0 z-[160] overflow-y-auto bg-black/75 p-4 sm:p-8" onClick={() => setScriptWitnessOpen(false)}>
          <div className="mx-auto max-w-xl" onClick={(event) => event.stopPropagation()}>
            <ScriptWitnessSheet redeemHex={covenant.redeem_script_hex} onClose={() => setScriptWitnessOpen(false)} />
          </div>
        </div>
      ) : null}
      {activeDrawer === 'preview' && createPortal(
        <PagePreviewModal
          // eslint-disable-next-line react-hooks/refs -- intentional latest-value ref: written/read during render to keep a callback or the live editor data fresh without a stale closure; moving it to an effect would change update timing for the consumers that depend on the current value
          data={puckDataRef.current || initialData || EMPTY_PAGE}
          liveData={liveData}
          covenantId={id}
          onClose={closeDrawer}
        />,
        document.body,
      )}
      {activeDrawer === 'settings' && (
        <PageSettingsModal
          covenant={covenant}
          selfId={id}
          initialName={creatorName}
          initialDescription={creatorDescription}
          fallbackName={covenantDisplayName(covenant)}
          saving={saving}
          onSave={saveSettings}
          onClose={closeDrawer}
        />
      )}
      {/* Publishing used to end in a toast and nothing else, so the creator was left on an
          editor with no route to the thing they had just made public. This is step 3 of the
          build flow: see it, copy it, share it. */}
      {activeDrawer === 'published' && (
        <PublishedModal
          covenantId={id}
          network={covenant?.network}
          name={liveData.name}
          onShare={() => setActiveDrawer('share')}
          onClose={closeDrawer}
        />
      )}
      {activeDrawer === 'share' && (
        <ShareEmbedModal
          open
          onClose={closeDrawer}
          id={id}
          network={covenant?.network}
          name={liveData.name}
          reality={covenant?.enforcement_reality}
        />
      )}
      {activeDrawer === 'help' && (
        <StudioHelpDrawer
          onClose={closeDrawer}
          onExport={exportStudioBackup}
          onImport={importStudioBackup}
        />
      )}
      {activeDrawer === 'quality' && (
        <StudioQualityDrawer
          report={studioQuality({
            data: puckDataRef.current || initialData,
            live: liveData,
            projection: eventProjection,
            kit,
            detailsComplete,
          })}
          onAddBlock={onAddBlock}
          onInsertLockTools={() => onAddBlock('WalletRequest')}
          onOpenSettings={() => openDrawer('settings')}
          onClose={closeDrawer}
        />
      )}
      <StudioCommandPalette
        open={activeDrawer === 'command'}
        onClose={closeDrawer}
        onAddBlock={onAddBlock}
        onInsertSection={() => toast.info('Studio has no sections. Place tools one at a time.')}
        onCopyToken={onCopyToken}
        allowedRecipeId={suggestedRecipe}
        onRunAction={(actionId) => openDrawer(actionId)}
        recommendedIds={(kit?.recommendedBlocks || []).map((b) => b.id)}
      />
      <script type="application/json" id="covex-studio-agent" dangerouslySetInnerHTML={{ __html: agentSpecJson }} />
      {activeDrawer === 'layers' && (
        <StudioLayersDrawer
          data={puckDataRef.current || initialData}
          onChange={applyCanvasChange}
          onClose={closeDrawer}
        />
      )}
      {activeDrawer === 'shortcuts' && (
        <StudioShortcutsDrawer onClose={closeDrawer} />
      )}
      {activeDrawer === 'code' && createPortal(
        <CodeTerminalDrawer
          covenantId={id}
          initialCode={covenant?.custom_ui_source === 'creator' ? (covenant?.custom_ui_html || '') : ''}
          liveData={liveData}
          surface={covenant?.custom_ui_config?.surface}
          hasPublishedPage={!!(covenant?.custom_ui_config?.puck_data?.content || []).length}
          byteCap={MAX_CODE_BYTES}
          saving={saving}
          onSave={saveCode}
          onClose={closeDrawer}
          initialTheme={covenant?.custom_ui_config?.theme || {}}
        />,
        document.body,
      )}
      {activeDrawer === 'disclosure' && (
        <DisclosureDrawer
          profile={profile}
          answers={creatorConfig(covenant)?.disclosure || {}}
          saving={saving}
          onSave={saveDisclosure}
          onClose={closeDrawer}
        />
      )}
      {/* Toasts render app-wide top-right via ToastProvider (ToastContext singleton). */}
    </div>
  );
}

// Add another saved lock beside this one. Eight locks at most, this one included. Each lock
// keeps its own script and its own coin; the page does not spend one lock to pay another.
// Nothing is placed on the canvas: a creator shows a lock with the Coin value, Entry form,
// and Wallet request tools, choosing the lock in each block.
function LocksDrawer({ pageId, covenant, onAdded, onClose }) {
  const trapRef = useRef(null);
  useFocusTrap(trapRef, true);
  const [pick, setPick] = useState('');
  const [note, setNote] = useState('');
  const current = Array.isArray(covenant?.locks) ? covenant.locks : [];
  const saved = useMemo(() => listClaimSites()
    .filter((row) => row.tx !== pageId && !current.some((lock) => lock.id === row.tx))
    .sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0)), [pageId, current]);
  const add = () => {
    const target = pick || saved[0]?.tx || '';
    if (!target) return;
    if (!loadClaimSite(pageId) && covenant) {
      saveClaimSite({
        tx: pageId,
        idKind: covenant.id_kind === 'program' ? 'program' : (covenant.id_kind === 'script' ? 'script' : 'lock'),
        name: covenant?.custom_ui_config?.name || covenant.name || '',
        description: covenant?.custom_ui_config?.description || '',
        redeemHex: covenant.redeem_script_hex || '',
        locks: current,
        entries: covenant.entries,
      });
    }
    const result = addLockToPage(pageId, target);
    if (!result.ok) {
      setNote(result.reason);
      return;
    }
    setNote('Added. Pick it in a Coin value, Entry form, or Wallet request block.');
    setPick('');
    onAdded?.(result.locks);
  };
  const rows = pageLockRows(covenant);
  return (
    <div className="fixed inset-0 z-[120] flex items-end justify-center bg-black/75 p-0 sm:items-center sm:p-4" onClick={onClose}>
      <div
        ref={trapRef}
        role="dialog"
        aria-modal="true"
        aria-label="Locks on this page"
        className="cvx-sheet max-h-[92vh] w-full max-w-xl overflow-y-auto rounded-t-3xl border border-white/10 bg-[#0c0c0e] p-5 sm:rounded-3xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-[#49eacb]">Locks on this page</p>
            <h2 className="mt-1 text-[17px] font-bold text-white">{rows.length} {rows.length === 1 ? 'lock' : 'locks'}</h2>
          </div>
          <button type="button" onClick={onClose} className="inline-flex h-11 items-center rounded-full px-4 text-[14px] font-semibold text-white hover:bg-white/5">Close</button>
        </div>
        <p className="mt-3 text-[14px] leading-relaxed text-[#f7f8fa]">Each lock keeps its own script and its own coin.</p>
        <ol className="mt-4 space-y-2">
          {rows.map((row, index) => (
            <li key={row.id || index} className="rounded-xl border border-white/10 p-3">
              <p className="text-[13px] font-semibold text-white">{index === 0 ? 'This lock' : `Saved lock ${index + 1}`}{row.name ? `: ${row.name}` : ''}</p>
              <p className="mt-1 break-all font-mono text-[12px] text-[#c9d1dc]">{row.address || 'No lock address. A program describes a state coin.'}</p>
            </li>
          ))}
        </ol>
        {saved.length ? (
          <div className="mt-4 grid gap-2 sm:grid-cols-[1fr_auto]">
            <label className="block min-w-0">
              <span className="sr-only">Saved lock to add</span>
              <select value={pick || saved[0].tx} onChange={(event) => setPick(event.target.value)} className="h-11 w-full rounded-xl border border-white/15 bg-[#05050a] px-3 text-[14px] text-white">
                {saved.map((row) => <option key={row.tx} value={row.tx}>{row.name || row.tx.slice(0, 12)} {row.address ? `(${row.address.slice(0, 18)}...)` : ''}</option>)}
              </select>
            </label>
            <button type="button" onClick={add} className="inline-flex h-11 items-center justify-center rounded-xl bg-[#49eacb] px-4 text-[14px] font-bold text-black">Add beside this lock</button>
          </div>
        ) : (
          <p className="mt-4 text-[14px] text-[#f7f8fa]">No other lock is saved on this device. Compile one on <Link to="/sandbox" className="text-[#49eacb] underline">Build</Link> and keep its page, then add it here.</p>
        )}
        {note ? <p role="status" className="mt-3 text-[13px] text-[#f7f8fa]">{note}</p> : null}
      </div>
    </div>
  );
}

// Mobile overflow menu (Settings / Theme / Create / Live tokens). Hoisted so
// it never remounts. Wears a focus trap because Tab inside the menu must stay in
// the menu while it is open. Tapping a row swaps activeDrawer to the target id
// in one shot through openDrawer, so closeDrawer-then-openDrawer is not needed.
function MoreMenu({ openDrawer, closeDrawer, hasEditor = false, blockCount = 0, visitorOpen = false, canVisitor = false, onToggleVisitor, onCopyPage, onOpenCode, onRevealBlocks }) {
  const trapRef = useRef(null);
  useFocusTrap(trapRef, true);
  return (
    <>
      <button
        type="button"
        aria-label="Close menu"
        onClick={closeDrawer}
        className="fixed inset-0 z-[95] bg-black/30"
      />
      <div id="studio-more-tools" ref={trapRef} role="dialog" aria-modal="true" aria-label="More page tools" className="absolute right-3 top-[calc(100%+6px)] z-[96] min-w-[220px] max-h-[calc(100vh-12rem)] overflow-y-auto rounded-xl border border-white/[0.12] light:border-slate-200 bg-surface-panel/98 light:bg-white/98 backdrop-blur shadow-ambient p-1.5">
        <p className="px-3 pb-1 pt-2 text-[10px] font-bold uppercase tracking-[0.16em] text-[#f3f5f8]">Interface</p>
        <button onClick={() => openDrawer('command')} className="w-full flex items-center gap-2.5 text-[12px] font-semibold px-3 h-11 rounded-xl text-[#f7f8fa] light:text-slate-700 hover:bg-white/5 light:hover:bg-slate-100 transition-colors">
          <Search size={15} /> Insert block
        </button>
        <button onClick={() => openDrawer('locks')} className="w-full flex items-center gap-2.5 text-[12px] font-bold px-3 h-11 rounded-xl text-kaspa-green bg-kaspa-green/[0.08] hover:bg-kaspa-green/[0.14] transition-colors">
          <Lock size={15} /> Locks on this page
        </button>
        {hasEditor && (
          <button onClick={() => { onRevealBlocks?.(); openDrawer('tools'); }} className="w-full flex items-center gap-2.5 text-[12px] font-semibold px-3 h-11 rounded-xl text-[#f7f8fa] light:text-slate-700 hover:bg-white/5 light:hover:bg-slate-100 transition-colors">
            <Wrench size={15} /> Tools
          </button>
        )}
        <button onClick={() => openDrawer('preview')} className="w-full flex items-center gap-2.5 text-[12px] font-semibold px-3 h-11 rounded-xl text-[#f7f8fa] light:text-slate-700 hover:bg-white/5 light:hover:bg-slate-100 transition-colors">
          <Eye size={15} /> Preview page
        </button>
        {canVisitor && (
          <button type="button" onClick={() => { onToggleVisitor?.(); closeDrawer(); }} className="w-full flex items-center gap-2.5 text-[12px] font-semibold px-3 h-11 rounded-xl text-[#f7f8fa] light:text-slate-700 hover:bg-white/5 light:hover:bg-slate-100 transition-colors">
            <PanelRight size={15} /> {visitorOpen ? 'Hide visitor page' : 'Visitor page'}
          </button>
        )}
        <button onClick={() => openDrawer('quality')} className="w-full flex items-center gap-2.5 text-[12px] font-semibold px-3 h-11 rounded-xl text-[#f7f8fa] light:text-slate-700 hover:bg-white/5 light:hover:bg-slate-100 transition-colors">
          <ShieldCheck size={15} /> Page quality
        </button>
        {blockCount > 1 && (
          <button onClick={() => openDrawer('layers')} className="w-full flex items-center gap-2.5 text-[12px] font-semibold px-3 h-11 rounded-xl text-[#f7f8fa] light:text-slate-700 hover:bg-white/5 light:hover:bg-slate-100 transition-colors">
            <Layers size={15} /> Layers
          </button>
        )}
        <p className="px-3 pb-1 pt-2 text-[10px] font-bold uppercase tracking-[0.16em] text-[#f3f5f8]">Page</p>
        <button onClick={() => openDrawer('settings')} className="w-full flex items-center gap-2.5 text-[12px] font-semibold px-3 h-11 rounded-xl text-[#f7f8fa] light:text-slate-700 hover:bg-white/5 light:hover:bg-slate-100 transition-colors">
          <Settings size={15} /> Page settings
        </button>
        <button onClick={() => openDrawer('tokens')} className="w-full flex items-center gap-2.5 text-[12px] font-semibold px-3 h-11 rounded-xl text-kaspa-green hover:bg-kaspa-green/[0.08] light:hover:bg-teal-50 transition-colors">
          <Coins size={15} /> Live data tokens
        </button>
        <button onClick={() => openDrawer('shortcuts')} className="w-full flex items-center gap-2.5 text-[12px] font-semibold px-3 h-11 rounded-xl text-[#f7f8fa] light:text-slate-700 hover:bg-white/5 light:hover:bg-slate-100 transition-colors">
          Keyboard shortcuts
        </button>
        <button onClick={() => openDrawer('disclosure')} className="w-full flex items-center gap-2.5 text-[12px] font-semibold px-3 h-11 rounded-xl text-[#f7f8fa] light:text-slate-700 hover:bg-white/5 light:hover:bg-slate-100 transition-colors">
          <ShieldCheck size={15} /> Transparency
        </button>
        <p className="px-3 pb-1 pt-2 text-[10px] font-bold uppercase tracking-[0.16em] text-[#f3f5f8]">Lock</p>
        <button onClick={onOpenCode} className="w-full flex items-center gap-2.5 text-[12px] font-bold px-3 h-11 rounded-xl text-kaspa-green bg-kaspa-green/[0.08] hover:bg-kaspa-green/[0.14] transition-colors">
          <Code2 size={15} /> Code terminal
        </button>
        <p className="px-3 pb-1 pt-2 text-[10px] font-bold uppercase tracking-[0.16em] text-[#f3f5f8]">This device</p>
        {typeof onCopyPage === 'function' && (
          <button
            type="button"
            data-testid="studio-copy-off-device"
            onClick={() => { onCopyPage(); closeDrawer(); }}
            title="Writes a layout file. It holds the page only, never wallet keys. There is no account."
            className="w-full flex items-center gap-2.5 text-[12px] font-semibold px-3 h-11 rounded-xl text-[#f7f8fa] light:text-slate-700 hover:bg-white/5 light:hover:bg-slate-100 transition-colors"
          >
            <Download size={15} /> Copy page off this device
          </button>
        )}
        <button onClick={() => openDrawer('help')} className="w-full flex items-center gap-2.5 text-[12px] font-semibold px-3 h-11 rounded-xl text-[#f7f8fa] light:text-slate-700 hover:bg-white/5 light:hover:bg-slate-100 transition-colors">
          <Info size={15} /> How the Studio works
        </button>
      </div>
    </>
  );
}

// Slide-over that groups Studio explainers (creation tools, theme, page settings,
// publish surface, live tokens, enforcement reality). Opened by the single
// "How the Studio works" link so the canvas+toolbar stay the visual primary.
// Hoisted to module scope so it never remounts when the parent re-renders.
function StudioHelpDrawer({ onClose, onExport, onImport }) {
  // Page-level Escape handler in CovenantStudio owns dismissal; this drawer only
  // needs the focus trap so Tab stays inside the dialog while it is open.
  const trapRef = useRef(null);
  const importRef = useRef(null);
  useFocusTrap(trapRef, true);
  const sections = [
    {
      title: 'Layouts',
      body: <p>Place the blocks for the lock you have. There is no ready-made page. A singlesig page gets Review in your wallet. A vault gets the deadline. A seat list gets seats on that lock. The catalog lists interface blocks, kinds, and opcode buttons. It does not list other people's pages.</p>,
    },
    {
      title: 'Opcode buttons',
      body: <p>Open Opcodes and press Place on any opcode in this script. If that opcode wires a spend, the button opens your wallet on the same click. If it does not, the button stays on the page and does not move the coin. The code iframe cannot open the wallet.</p>,
    },
    {
      title: 'Create with tools',
      body: <p>Describe what visitors should see. The composer uses your covenant profile and your choices to assemble editable page blocks. Review the preview, then add to the current page or replace it. Publishing requires a separate action.</p>,
    },
    {
      title: 'Theme',
      body: <p>Four looks. Each one changes the accent and the background. Copy, proof, and the spend button stay. Publish the page to make the look public.</p>,
    },
    {
      title: 'Page settings',
      body: <p>Amount, name and description. Saved with your page. The fund destination is always derived from the indexed covenant record, never from page settings, so a typo here cannot redirect funds.</p>,
    },
    {
      title: 'What can I publish?',
      body: <p>Blocks are platform-authored and editable. The Code terminal also accepts HTML, CSS and JavaScript in a sandboxed frame. EnforcementBadge reads the server-derived reality.</p>,
    },
    {
      title: 'How do live tokens work?',
      body: <p>Open the TokenCheatSheet and click any of the 18 tokens to copy it. In visual blocks, tokens like <code>{'{{total_locked}}'}</code> update with current covenant state. In a Code page, token values are captured when the page loads so live polling does not restart your app.</p>,
    },
    {
      title: 'How is enforcement displayed?',
      body: <p>EnforcementBadge shows the server&apos;s enforcement_reality for this covenant. You cannot override it on the page. The Kaspa script holds the funds at a P2SH commitment. Where the script alone can settle, payouts are consensus-enforced; otherwise release may need the committed secret or configured signature named by the exact record. Inspect the provider, operator relationship, status, and timeout path. The fund destination is derived from the indexed covenant record, not from this field.</p>,
    },
    {
      title: 'Lock tools',
      body: <p>Open Opcodes to see every opcode in the redeem script and place each one as a button. A spend stays on the host page. Who signs, and what the wallet will be asked, comes from the script. The page cannot move the coin itself.</p>,
    },
  ];
  return (
    <>
      <button
        type="button"
        aria-label="Close help"
        onClick={onClose}
        className="fixed inset-0 z-[120] bg-black/50"
      />
      <aside
        ref={trapRef}
        role="dialog"
        aria-modal="true"
        aria-label="How the Studio works"
        className="fixed right-0 top-0 bottom-0 z-[121] w-full sm:w-[420px] max-w-full overflow-y-auto bg-surface-panel light:bg-white border-l border-white/[0.12] light:border-slate-200 shadow-ambient"
      >
        <div className="sticky top-0 flex items-center justify-between px-5 py-3 border-b border-white/[0.08] light:border-slate-200 bg-surface-panel light:bg-white">
          <p className="text-[13px] font-bold text-white light:text-slate-900">How the Studio works</p>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="flex h-11 w-11 items-center justify-center rounded-xl text-[#f7f8fa] light:text-slate-600 hover:bg-white/5 light:hover:bg-slate-100 transition-colors"
          >
            <X size={16} />
          </button>
        </div>
        <div className="px-5 py-4 space-y-4">
          <section className="rounded-xl border border-white/[0.12] light:border-slate-200 bg-white/[0.03] light:bg-slate-50 p-3">
            <h3 className="text-[12px] font-bold text-white light:text-slate-900 mb-1">Portable backup</h3>
            <p className="text-[12px] leading-relaxed text-[#f7f8fa] light:text-slate-600 mb-3">
              Export the current visual page before a large edit or restore a backup for this covenant. Copy page off this device is also in the More menu. The file holds the page only. There is no account. A page that was not copied is still lost if this browser storage is cleared. Publishing still requires the deployer wallet and checks the current server revision.
            </p>
            <div className="grid grid-cols-2 gap-2">
              <button type="button" onClick={onExport} className="h-10 rounded-xl border border-white/15 light:border-slate-300 text-[12px] font-bold text-gray-100 light:text-slate-800 hover:bg-white/5 light:hover:bg-white flex items-center justify-center gap-2">
                <Download size={14} /> Export
              </button>
              <button type="button" onClick={() => importRef.current?.click()} className="h-10 rounded-xl border border-kaspa-green/40 bg-kaspa-green/[0.08] text-[12px] font-bold text-kaspa-green hover:bg-kaspa-green/[0.14] flex items-center justify-center gap-2">
                <Upload size={14} /> Import
              </button>
            </div>
            <input
              ref={importRef}
              type="file"
              accept="application/json,.json"
              className="sr-only"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) onImport(file);
                event.target.value = '';
              }}
            />
          </section>
          {sections.map((s) => (
            <section key={s.title}>
              <h3 className="text-[12px] font-bold text-kaspa-green mb-1">{s.title}</h3>
              <div className="text-[12px] leading-relaxed text-[#f7f8fa] light:text-slate-600">
                {s.body}
              </div>
            </section>
          ))}
        </div>
      </aside>
    </>
  );
}

// ── Sidebar block search: filters Puck's component list by label text. The list
// items render the label as text, so we hide non-matching draggables via a data
// attribute the user-supplied query drives. Hoisted so it never remounts.
// When paletteOpen is true, ToolsPalette docks above the search bar so the
// one-click "Add block" UI lives in the same column as the drag list. ──
function BlockSearch({ children, paletteOpen = false, onClosePalette, onAddBlock }) {
  const chrome = useContext(StudioChromeContext);
  const allowedRecipeId = chrome?.allowedRecipeId || '';
  const [q, setQ] = useState('');
  const [matches, setMatches] = useState(null);
  const ref = useRef(null);
  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    const t = q.trim().toLowerCase();
    // THE SELECTOR IS THE WHOLE FEATURE, and the old one matched nothing.
    // It looked for `[class*="ComponentList-item"]` and `[data-rfd-draggable-id]`:
    // 0.20.2 emits neither (its CSS module ships _ComponentList_1rrlt, -content,
    // -title, -titleIcon and no -item at all, and the drag layer is no longer
    // react-beautiful-dnd, so no data-rfd-* attribute exists). The bare `li`
    // fallback matched nothing either, because the drawer renders divs. So the
    // search box accepted text, filtered zero rows, and looked broken to every
    // creator who typed in it. `data-puck-drawer-item` is the attribute 0.20.2
    // actually puts on each draggable row. The legacy selectors stay as a
    // fallback for a future version that reinstates them, and the count below is
    // what makes a silent selector break visible instead of invisible.
    const items = root.querySelectorAll(
      '[data-puck-drawer-item], [class*="DrawerItem_"], [class*="ComponentList-item"], [data-rfd-draggable-id]'
    );
    if (t) {
      // A search has to open the group that holds the match. Categories start
      // closed so the sidebar is the website tools, not every block at once.
      root.querySelectorAll('button[title^="Expand "]').forEach((btn) => btn.click());
    }
    if (!items.length) {
      // Nothing to filter. Report "unknown" rather than "0 matches", which would
      // wrongly tell the creator their query found nothing.
      setMatches(null);
      return;
    }
    const hiddenLabels = Object.keys(puckConfig.components || {})
      .filter((id) => isLiveBoardId(id) && !liveBoardAllowed(id, allowedRecipeId))
      .map((id) => String(puckConfig.components[id]?.label || id).toLowerCase())
      .filter((label) => label.length > 6);
    // covexbot 2026-11-23 v4: the Tools chips above already place these blocks,
    // so the block list below does not repeat them until the creator searches.
    const toolLabels = new Set(STUDIO_TOOL_ROWS.map((row) => String(puckConfig.components?.[row.id]?.label || row.id).trim().toLowerCase()));
    let hits = 0;
    items.forEach((el) => {
      const text = (el.textContent || '').toLowerCase();
      const banned = hiddenLabels.some((label) => text.includes(label))
        || (!t && toolLabels.has(text.trim()));
      if (!t && !banned) {
        el.style.removeProperty('display');
        el.removeAttribute('aria-hidden');
        hits += 1;
        return;
      }
      const show = !banned && (!t || text.includes(t));
      el.style.display = show ? '' : 'none';
      // Hiding with display alone leaves the row reachable to a screen reader
      // reading the accessibility tree, so a filtered-out block was still
      // announced and still focusable.
      if (show) el.removeAttribute('aria-hidden');
      else el.setAttribute('aria-hidden', 'true');
      if (show) hits += 1;
    });
    // A category whose every row is a Tools chip would show an empty heading.
    root.querySelectorAll('[class*="ComponentList_"]').forEach((group) => {
      if (!/(^|\s)_?ComponentList_[A-Za-z0-9]+(\s|$)/.test(String(group.className || ''))) return;
      const rows = group.querySelectorAll('[data-puck-drawer-item], [class*="DrawerItem_"]');
      const empty = rows.length > 0 && [...rows].every((row) => row.style.display === 'none');
      if (empty) group.style.display = 'none';
      else group.style.removeProperty('display');
    });
    setMatches(t ? hits : null);
  }, [q, children, allowedRecipeId]);
  return (
    <div ref={ref} className="cvx-block-search">
      <StudioEssentials onAdd={onAddBlock} />
      {paletteOpen && (
        <div id="cvx-add-block-panel" className="mb-2 rounded-xl border border-kaspa-green/30 bg-kaspa-green/[0.04] light:bg-kaspa-green/[0.06]">
          <div className="flex items-center justify-between px-3 py-2 border-b border-kaspa-green/20">
            <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-kaspa-green">
              <Wrench size={12} /> Add block
            </p>
            {onClosePalette && (
              <button
                type="button"
                aria-label="Close add-block panel"
                onClick={onClosePalette}
                className="flex items-center justify-center h-6 w-6 rounded text-[#f7f8fa] light:text-slate-600 hover:text-white light:hover:text-slate-900 hover:bg-white/5 light:hover:bg-slate-100 transition-colors"
              >
                <X size={12} />
              </button>
            )}
          </div>
          <div className="p-2 max-h-[42vh] overflow-y-auto">
            <ToolsPalette context="blocks" onAddBlock={onAddBlock} allowedRecipeId={allowedRecipeId} />
          </div>
        </div>
      )}
      <div className="cvx-block-search-bar">
        <Search size={14} />
        <input
          type="text"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search blocks..."
          aria-label="Search blocks"
          spellCheck={false}
        />
        {q && <button type="button" aria-label="Clear the block search" onClick={() => setQ('')}><X size={13} /></button>}
      </div>
      {/* The result count, announced. A filter with no feedback is how the broken
          selector above stayed unnoticed: typing simply did nothing and there was
          nothing on screen to contradict that. */}
      <p role="status" aria-live="polite" className="px-1 pb-1 text-[10px] text-[#f7f8fa] light:text-slate-500">
        {matches === null ? '' : matches === 0 ? 'No blocks match that search.' : `${matches} block${matches === 1 ? '' : 's'} match.`}
      </p>
      {children}
    </div>
  );
}

function LiveSitePane({ data, liveData, covenantId, covenant, onClose }) {
  const [device, setDevice] = useState('desktop');
  const hasContent = !!(data && data.content && data.content.length);
  const publicUrl = covenantId ? `/covenant/${encodeURIComponent(covenantId)}` : null;
  return (
    <aside className="covex-studio-live" aria-label="Live page">
      <div className="flex shrink-0 flex-col gap-2 border-b border-white/10 px-3 py-2">
        <div className="flex items-center justify-between gap-2">
          <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-[#f3f5f8]">Live page</p>
          {onClose ? (
            <button type="button" onClick={onClose} aria-label="Hide visitor page" className="h-8 rounded-full px-2.5 text-[10px] font-bold uppercase tracking-wider text-[#f7f8fa]/80 hover:text-white">Hide</button>
          ) : null}
        </div>
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1">
            {[['phone', 'Phone'], ['tablet', 'Tablet'], ['desktop', 'Desktop']].map(([id, label]) => (
              <button
                key={id}
                type="button"
                aria-pressed={device === id}
                onClick={() => setDevice(id)}
                className={`h-8 rounded-full border px-2.5 text-[10px] font-bold uppercase tracking-wider ${device === id ? 'border-white/70 bg-white/[0.06] text-[#f3f5f8]' : 'border-transparent text-[#f7f8fa]/70 hover:text-white'}`}
              >
                {label}
              </button>
            ))}
          </div>
          {publicUrl ? (
            <a
              href={publicUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="shrink-0 text-[11px] font-semibold text-[#f7f8fa]/80 hover:text-white"
            >
              Public page
            </a>
          ) : (
            <p className="truncate text-[11px] text-[#f7f8fa]/60">Updates after every edit</p>
          )}
        </div>
      </div>
      <p className="shrink-0 border-b border-white/10 px-3 py-2 text-[11px] leading-relaxed text-[#f7f8fa]/70">
        This is the visitor page. Spend buttons work. Publish is still a separate action.
      </p>
      <div className="relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden bg-[#05050a]">
        {hasContent ? (
          <div className="cvx-live-frame" data-device={device}>
            <PuckRender config={puckConfig} data={safePuckData(data, puckConfig)} metadata={{ live: liveData }} />
          </div>
        ) : (
          <p className="px-4 py-12 text-center text-[13px] leading-relaxed text-[#f7f8fa]/70">
            Add a block. This pane shows how the interface looks and functions after each edit.
          </p>
        )}
        {covenant ? (
          <SiteTerminal
            covenant={covenant}
            kit={liveData?.opcodeKit}
            disclosure={liveData?.disclosure}
            lockedKas={liveData?.amount_kaspa}
            lockedVerified={liveData?.amount_kaspa != null}
            mode="preview"
            variant="embedded"
          />
        ) : null}
      </div>
    </aside>
  );
}

function StudioShortcutsDrawer({ onClose }) {
  const trapRef = useRef(null);
  useFocusTrap(trapRef, true);
  const rows = [
    ['Ctrl K', 'Insert a block, section, token, or Studio action'],
    ['Ctrl L', 'Layers: reorder, duplicate, remove'],
    ['Ctrl Shift P', 'Full visitor preview'],
    ['Ctrl /', 'This shortcut list'],
    ['Esc', 'Close the open drawer'],
  ];
  return (
    <>
      <button type="button" aria-label="Close shortcuts" onClick={onClose} className="fixed inset-0 z-[120] bg-black/50" />
      <aside
        ref={trapRef}
        role="dialog"
        aria-modal="true"
        aria-label="Keyboard shortcuts"
        className="fixed right-0 top-0 bottom-0 z-[121] w-full sm:w-[380px] overflow-y-auto bg-surface-panel light:bg-white border-l border-white/[0.12] light:border-slate-200 shadow-ambient"
      >
        <div className="flex items-center justify-between px-5 py-3 border-b border-white/[0.08]">
          <h2 className="text-sm font-bold text-white light:text-slate-900">Keyboard shortcuts</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="h-11 w-11 rounded-xl text-[#f7f8fa] hover:bg-white/5">×</button>
        </div>
        <ul className="px-5 py-4 space-y-3">
          {rows.map(([key, detail]) => (
            <li key={key} className="flex items-start justify-between gap-3">
              <p className="text-sm text-[#f7f8fa] light:text-slate-700">{detail}</p>
              <kbd className="shrink-0 rounded-lg border border-white/15 px-2 py-1 font-mono text-[11px] text-[#f3f5f8]">{key}</kbd>
            </li>
          ))}
        </ul>
      </aside>
    </>
  );
}

// ── "Preview page" overlay: the CLEAN public render, no editor chrome. ──
// Uses the SAME PuckRender + puckConfig + live metadata the public page uses, so
// it is exactly what a visitor sees, not a separate mock. Read-only by nature
// (PuckRender emits no drag handles), and pointer-events stay live so the user can
// scroll the page; only publishing is gated behind the Publish button. Also offers
// a direct link to the real /covenant/:id page in a new tab. Hoisted so it never
// remounts; wears the same focus trap as the other Studio dialogs.
function PagePreviewModal({ data, liveData, covenantId, onClose }) {
  const trapRef = useRef(null);
  useFocusTrap(trapRef, true);
  const hasContent = !!(data && data.content && data.content.length);
  const publicUrl = covenantId ? `/covenant/${encodeURIComponent(covenantId)}` : null;
  // Phone and desktop side by side on a wide screen; one view on a phone.
  const [split, setSplit] = useState(() => typeof window !== 'undefined' && window.innerWidth >= 1024);
  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center p-2 sm:p-4 bg-black/75 light:bg-slate-900/50 backdrop-blur-sm" onClick={onClose}>
      <div ref={trapRef} role="dialog" aria-modal="true" aria-label="Page preview" data-testid="studio-preview-dialog" className={`cvx-sheet w-full ${split ? 'max-w-[1400px]' : 'max-w-4xl'} max-h-[92vh] flex flex-col rounded-2xl border border-white/10 light:border-slate-200 bg-surface-preview light:bg-white overflow-hidden`} onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between gap-3 px-4 sm:px-5 py-3 border-b border-white/[0.08] light:border-slate-200 shrink-0">
          <div className="min-w-0">
            <p className="text-sm font-black text-white light:text-slate-900 flex items-center gap-2"><Eye size={15} className="text-kaspa-green shrink-0" /> Preview page</p>
            <p className="text-[11px] text-[#f7f8fa] light:text-slate-500 mt-0.5 truncate">Preview these designed blocks. Publish them to make this view public.</p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setSplit((v) => !v)}
              aria-pressed={split}
              data-testid="studio-preview-split"
              className="hidden lg:inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 h-9 rounded-xl border border-white/15 text-[#f7f8fa] hover:border-white/35"
            >
              {split ? 'One view' : 'Phone and desktop'}
            </button>
            {publicUrl && (
              <a
                href={publicUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="hidden sm:inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 h-9 rounded-xl border border-white/15 light:border-slate-300 text-[#f7f8fa] light:text-slate-700 hover:bg-white/5 light:hover:bg-slate-100 transition-colors"
              >
                Open public page
              </a>
            )}
            <button onClick={onClose} aria-label="Close" className="inline-flex min-h-11 min-w-11 sm:min-h-0 sm:min-w-0 sm:h-9 sm:w-9 items-center justify-center rounded-xl text-[#f7f8fa] hover:text-white hover:bg-white/5 light:hover:bg-slate-100 light:hover:text-slate-900"><X size={18} /></button>
          </div>
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden">
          {hasContent ? (
            split ? (
              <StudioSideBySide render={() => <PuckRender config={puckConfig} data={safePuckData(data, puckConfig)} metadata={{ live: liveData }} />} />
            ) : (
              <PuckRender config={puckConfig} data={safePuckData(data, puckConfig)} metadata={{ live: liveData }} />
            )
          ) : (
            <div className="px-5 py-16 text-center">
              <Wrench size={20} className="text-kaspa-green mx-auto mb-2" aria-hidden="true" />
              <p className="text-[13px] font-semibold text-white light:text-slate-900">Nothing to preview yet</p>
              <p className="text-[11px] text-[#f7f8fa] light:text-slate-500 mt-1 leading-relaxed">Create with tools or add a block, then preview.</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ── The transparency drawer. ──
// The whole point of the Studio is that a stranger can decide whether to trust a covenant
// with money. The chain proves the amount, the address and the script; it cannot say who
// holds the secret, what the waiting period is for, or what happens if nobody ever claims.
// So this asks, and it asks only the questions THIS covenant raises: a hashlock is asked
// about its secret, a timelock is not.
//
// It never writes an answer for the creator. Placeholders describe the SHAPE of a good
// answer, because a prefilled one is the fastest route to a page that says something untrue.
function DisclosureDrawer({ profile, answers, saving, onSave, onClose }) {
  const trapRef = useRef(null);
  useFocusTrap(trapRef, true);
  const [draft, setDraft] = useState(() => ({ ...(answers || {}) }));
  const grade = useMemo(() => gradeDisclosure(profile, draft), [profile, draft]);
  const set = useCallback((id, v) => setDraft((d) => ({ ...d, [id]: v })), []);

  // Criticals first: the ordering IS the advice.
  const ordered = useMemo(() => {
    const rank = { critical: 0, important: 1, helpful: 2 };
    return [...grade.fields].sort((a, b) => (rank[a.severity] ?? 9) - (rank[b.severity] ?? 9));
  }, [grade.fields]);

  const SEV_CHIP = {
    critical: 'bg-rose-500/15 border-rose-500/40 text-rose-300 light:bg-rose-50 light:text-rose-800 light:border-rose-300',
    important: 'bg-amber-500/15 border-amber-500/40 text-amber-300 light:bg-amber-50 light:text-amber-800 light:border-amber-300',
    helpful: 'bg-white/[0.06] border-white/15 text-[#f7f8fa] light:bg-slate-100 light:text-slate-600 light:border-slate-300',
  };
  const SEV_WORD = { critical: 'Needed', important: 'Important', helpful: 'Nice to have' };

  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center p-4 bg-black/70 light:bg-slate-900/40 backdrop-blur-sm" onClick={onClose}>
      <div ref={trapRef} role="dialog" aria-modal="true" aria-label="Transparency" className="cvx-sheet w-full max-w-2xl max-h-[88vh] flex flex-col rounded-2xl border border-white/10 light:border-slate-200 bg-surface-dialog light:bg-white overflow-hidden" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-white/[0.08] light:border-slate-200 shrink-0">
          <div className="min-w-0">
            <p className="text-sm font-black text-white light:text-slate-900">Disclosure</p>
            {/* What the covenant was READ as, and how sure that reading is, so the creator
                knows why these particular questions are being asked. */}
            <p className="text-[12px] text-[#c8c8cc] light:text-slate-500 mt-1 leading-relaxed">
              Same questions Details shows visitors. Read as <span className="font-semibold text-[#f7f8fa] light:text-slate-700">{profile.title}</span>
              {profile.confidence === 'script' ? ' from its redeem script.' : ' from the indexed record.'}
            </p>
          </div>
          <button onClick={onClose} aria-label="Close" className="inline-flex min-h-11 min-w-11 sm:min-h-0 sm:min-w-0 sm:h-9 sm:w-9 items-center justify-center rounded-xl text-[#f7f8fa] light:text-slate-600 hover:text-white hover:bg-white/5 light:hover:bg-slate-100 light:hover:text-slate-900 shrink-0"><X size={18} /></button>
        </div>

        {/* The score, stated with what it is missing rather than as a bare number. */}
        <div className="px-5 py-3 border-b border-white/[0.08] light:border-slate-200 shrink-0">
          <div className="flex items-center justify-between gap-3 mb-1.5">
            <p className="text-[12px] font-bold text-white light:text-slate-900">{BAND_LABEL[grade.band]}</p>
            <p className="text-[11px] text-[#f7f8fa] light:text-slate-500">{grade.answered.length} of {grade.fields.length} answered</p>
          </div>
          <div className="cvx-track h-2 w-full rounded-full overflow-hidden">
            <div className="h-full transition-all duration-500" style={{ width: `${grade.score}%`, background: grade.criticalMissing.length ? 'var(--grade-warn)' : 'var(--color-kaspa-green)' }} />
          </div>
          {grade.criticalMissing.length > 0 && (
            <p className="text-[11px] text-amber-300 light:text-amber-800 mt-1.5 leading-relaxed">
              {grade.criticalMissing.length} question{grade.criticalMissing.length === 1 ? '' : 's'} a visitor needs answered before trusting this covenant with funds.
            </p>
          )}
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4 space-y-5">
          {ordered.map((f) => (
            <div key={f.id}>
              <div className="flex items-start justify-between gap-2 mb-1">
                <label htmlFor={`disc-${f.id}`} className="text-[13px] font-bold text-white light:text-slate-900 leading-snug">{f.question}</label>
                <span className={`shrink-0 text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded border ${SEV_CHIP[f.severity]}`}>
                  {SEV_WORD[f.severity]}
                </span>
              </div>
              {/* Why a VISITOR needs it. The creator is likelier to answer a question whose
                  cost of going unanswered is stated than one that is merely required. */}
              <p className="text-[11.5px] text-[#86868b] light:text-slate-600 leading-relaxed mb-1.5">{f.why}</p>
              <textarea
                id={`disc-${f.id}`}
                rows={3}
                value={draft[f.id] || ''}
                onChange={(e) => set(f.id, e.target.value)}
                placeholder={f.placeholder}
                className="w-full resize-none rounded-xl bg-black/40 light:bg-slate-50 border border-white/10 light:border-slate-300 px-3.5 py-2.5 text-sm text-white light:text-slate-900 placeholder:text-[#f7f8fa]/60 light:placeholder:text-slate-500 focus:outline-none focus:border-kaspa-green/50"
              />
            </div>
          ))}
        </div>

        <div className="flex items-center justify-between gap-3 px-5 py-4 border-t border-white/[0.08] light:border-slate-200 shrink-0">
          <p className="text-[11px] text-[#f7f8fa] light:text-slate-500 leading-relaxed max-w-[60%]">
            Details shows unanswered items as not written. Kaspa does not store these answers.
          </p>
          <Button onClick={() => onSave(draft)} disabled={saving}>
            <Save size={15} /> {saving ? 'Saving...' : 'Save answers'}
          </Button>
        </div>
      </div>
    </div>
  );
}

// ── The code terminal. ──
// Blocks and creation tools cover common shapes. This is the escape hatch: a creator writes or
// pastes HTML, CSS and JS, and sees it rendered as they type. Nothing about the page is limited
// to what the block catalog happens to contain.
//
// THE SANDBOX IS THE WHOLE SAFETY STORY, AND IT IS NOT NEGOTIABLE.
// The preview below is an iframe with `sandbox="allow-scripts"` and deliberately WITHOUT
// `allow-same-origin`. That combination puts the framed document in an OPAQUE ORIGIN: its
// scripts run, but they cannot read this page's cookies, its localStorage, or the injected
// wallet provider. Adding allow-same-origin would turn any pasted snippet into full account
// takeover on a surface that holds money, which is why frontend/scripts/check-sandbox.mjs
// fails the build for exactly that pairing, and why creator HTML may never be rendered through
// dangerouslySetInnerHTML. The public covenant page frames the same document the same way, so
// what the creator sees here is what a visitor gets.
//
// Code tokens resolve before the frame loads. The public page keeps that snapshot stable
// during live polling so a game or form does not restart on each data update.
function CodeTerminalDrawer({ covenantId, initialCode, liveData, surface, hasPublishedPage, byteCap, saving, onSave, onClose, initialTheme }) {
  const trapRef = useRef(null);
  useFocusTrap(trapRef, true);
  const [code, setCode] = useState(() => readCodeDraft(covenantId) ?? initialCode ?? '');
  const codeRef = useRef(code);
  const editorRef = useRef(null);
  const gutterRef = useRef(null);
  const findInputRef = useRef(null);
  const updateCode = useCallback((next) => { codeRef.current = next; setCode(next); }, []);
  const saveAttemptRef = useRef(false);
  const [preview, setPreview] = useState('');
  const [makeLive, setMakeLive] = useState(surface === 'code' || !hasPublishedPage);
  const [findOpen, setFindOpen] = useState(false);
  const [findText, setFindText] = useState('');
  const [replaceText, setReplaceText] = useState('');
  const timer = useRef(null);
  useEffect(() => {
    const flush = () => {
      if (!saveAttemptRef.current && codeRef.current !== (initialCode || '')) {
        writeCodeDraft(covenantId, codeRef.current);
      }
    };
    window.addEventListener('beforeunload', flush);
    return () => { window.removeEventListener('beforeunload', flush); flush(); };
  }, [covenantId, initialCode]);
  useEffect(() => {
    if (code === (initialCode || '')) return undefined;
    const draftTimer = setTimeout(() => writeCodeDraft(covenantId, code), 500);
    return () => clearTimeout(draftTimer);
  }, [code, covenantId, initialCode]);

  // Debounced, because re-creating the frame document on every keystroke makes typing lurch.
  useEffect(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setPreview(resolveTokens(code, liveData)), 350);
    return () => { if (timer.current) clearTimeout(timer.current); };
  }, [code, liveData]);

  // The backend refuses anything past its cap with a 413, so the number is shown here rather
  // than discovered by a failed save.
  const bytes = useMemo(() => new TextEncoder().encode(code).length, [code]);
  const overCap = bytes > byteCap;
  const overDraftCap = bytes > MAX_CODE_DRAFT_BYTES;
  const lineNumbers = useMemo(
    () => Array.from({ length: Math.max(1, code.split('\n').length) }, (_, index) => index + 1).join('\n'),
    [code],
  );

  const openFind = useCallback(() => {
    setFindOpen(true);
    requestAnimationFrame(() => findInputRef.current?.focus());
  }, []);

  const findNext = useCallback(() => {
    const editor = editorRef.current;
    if (!editor || !findText) return;
    const start = editor.selectionEnd || 0;
    let index = code.indexOf(findText, start);
    if (index < 0 && start > 0) index = code.indexOf(findText);
    if (index < 0) {
      toast.info('No match in this document.');
      return;
    }
    editor.focus();
    editor.setSelectionRange(index, index + findText.length);
  }, [code, findText]);

  const replaceCurrent = useCallback(() => {
    const editor = editorRef.current;
    if (!editor || !findText) return;
    const { selectionStart, selectionEnd } = editor;
    if (code.slice(selectionStart, selectionEnd) !== findText) {
      findNext();
      return;
    }
    const next = `${code.slice(0, selectionStart)}${replaceText}${code.slice(selectionEnd)}`;
    updateCode(next);
    requestAnimationFrame(() => {
      editor.focus();
      editor.setSelectionRange(selectionStart, selectionStart + replaceText.length);
    });
  }, [code, findNext, findText, replaceText, updateCode]);

  const replaceAll = useCallback(() => {
    if (!findText) return;
    const count = code.split(findText).length - 1;
    if (!count) {
      toast.info('No match in this document.');
      return;
    }
    updateCode(code.split(findText).join(replaceText));
    toast.success(`Replaced ${count} match${count === 1 ? '' : 'es'}.`);
  }, [code, findText, replaceText, updateCode]);

  // Tab should indent, not leave the editor. Without this the only way out of a code box is a
  // mouse, which makes it unusable for anyone working from the keyboard.
  const onKeyDown = useCallback((e) => {
    if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 'f' || e.key.toLowerCase() === 'h')) {
      e.preventDefault();
      openFind();
      return;
    }
    if (e.key !== 'Tab') return;
    e.preventDefault();
    const el = e.target;
    const { selectionStart: s, selectionEnd: t } = el;
    const next = `${code.slice(0, s)}  ${code.slice(t)}`;
    updateCode(next);
    requestAnimationFrame(() => { el.selectionStart = el.selectionEnd = s + 2; });
  }, [code, openFind, updateCode]);

  const theme0 = initialTheme || {};
  const [eventKind, setEventKind] = useState(theme0.seats ? 'seats' : theme0.market ? 'market' : 'page');
  const [whiteLabel, setWhiteLabel] = useState(theme0.seats?.white_label || 'White');
  const [blackLabel, setBlackLabel] = useState(theme0.seats?.black_label || 'Black');
  const [potAddr, setPotAddr] = useState(theme0.seats?.pot_address || '');
  const [whiteAddr, setWhiteAddr] = useState(theme0.seats?.white_address || '');
  const [blackAddr, setBlackAddr] = useState(theme0.seats?.black_address || '');
  const [yesLabel, setYesLabel] = useState(theme0.market?.yes_label || 'YES');
  const [noLabel, setNoLabel] = useState(theme0.market?.no_label || 'NO');
  const [yesAddr, setYesAddr] = useState(theme0.market?.yes_address || '');
  const [noAddr, setNoAddr] = useState(theme0.market?.no_address || '');
  const [noTx, setNoTx] = useState(theme0.market?.no_txid || '');
  const [feedSymbol, setFeedSymbol] = useState(theme0.feed?.symbol || '');
  const [feedSource, setFeedSource] = useState(theme0.feed?.source || '');
  const [feedUrl, setFeedUrl] = useState(theme0.feed?.url || '');
  const [feedPath, setFeedPath] = useState(theme0.feed?.path || '');
  const [feedStrike, setFeedStrike] = useState(theme0.feed?.strike != null ? String(theme0.feed.strike) : '');
  const [bgImage, setBgImage] = useState(theme0.background_image || theme0.backgroundImage || '');
  const [previewMode, setPreviewMode] = useState('explorer'); // explorer | full
  const cardRef = useRef(null);
  const [cardScale, setCardScale] = useState(0.45);
  useEffect(() => {
    if (previewMode !== 'explorer') return undefined;
    const el = cardRef.current;
    if (!el) return undefined;
    const fit = () => {
      const w = el.getBoundingClientRect().width;
      if (w > 0) setCardScale(w / 860);
    };
    fit();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [previewMode, preview]);
  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center p-2 sm:p-4 bg-black/75 light:bg-slate-900/50 backdrop-blur-sm" onClick={onClose}>
      <div ref={trapRef} role="dialog" aria-modal="true" aria-label="Code terminal" className="cvx-sheet cvx-code-terminal w-full max-w-[1360px] h-[92vh] flex flex-col rounded-2xl border border-white/[0.08] overflow-hidden" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between gap-3 px-4 py-2.5 border-b border-white/[0.07] shrink-0 bg-[#0c0d12]">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex items-center gap-1.5" aria-hidden="true">
            </div>
            <span className="text-[12px] font-bold text-white tracking-tight">Code terminal</span>
            <span className="hidden sm:inline-flex items-center h-6 px-2 rounded-md bg-white/[0.05] border border-white/[0.08] font-mono text-[10px] text-[#f7f8fa]">page.html</span>
            <span className="hidden md:inline text-[10px] uppercase tracking-widest font-bold text-kaspa-green">Sandboxed preview, no wallet access</span>
          </div>
          <button onClick={onClose} aria-label="Close" className="h-11 w-11 md:h-8 md:w-8 inline-flex items-center justify-center rounded-lg text-[#f7f8fa] hover:text-white hover:bg-white/[0.06] shrink-0"><X size={16} /></button>
        </div>

        <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-[220px_minmax(0,1fr)_minmax(0,1fr)]">
          <aside className="flex flex-col min-h-0 max-h-[36vh] lg:max-h-none border-b lg:border-b-0 lg:border-r border-white/[0.08] bg-[#090a10] overflow-auto">
            <div className="px-3 py-2 border-b border-white/[0.06]">
              <p className="text-[10px] uppercase tracking-widest font-bold text-kaspa-green">Studio tools</p>
              <p className="text-[11px] text-[#f7f8fa] mt-1 leading-snug">Write the page in this terminal. There is no starter page. Wallet approval is required for publishing and transaction requests.</p>
            </div>
            <div className="p-2 space-y-3">
              {STUDIO_TOOL_GROUPS.map((g) => (
                <div key={g.title}>
                  <p className="px-1.5 text-[10px] uppercase tracking-widest font-bold text-[#f7f8fa] mb-1">{g.title}</p>
                  <ul className="space-y-0.5">
                    {g.items.map((it) => (
                      <li key={it.name} className="px-1.5 py-1 rounded-lg hover:bg-white/[0.04]">
                        <p className="font-mono text-[11px] text-kaspa-green leading-tight">{it.name}</p>
                        <p className="text-[10px] text-[#f7f8fa] leading-snug">{it.blurb}</p>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
              <div className="mt-3 pt-3 border-t border-white/[0.08] space-y-2 px-1.5">
                <p className="text-[10px] uppercase tracking-widest font-bold text-kaspa-green">Explorer event</p>
                <p className="text-[10px] text-[#f7f8fa] leading-snug">This is what featured cards, volume chips, and YES/NO vs White/Black read. Publish with the HTML.</p>
                <label className="block text-[10px] uppercase tracking-widest text-[#f7f8fa]">Kind</label>
                <select value={eventKind} onChange={(e) => setEventKind(e.target.value)} className="w-full rounded-lg bg-black/40 border border-white/10 text-[12px] text-white px-2 py-1.5">
                  <option value="page">Page only</option>
                  <option value="seats">Equal amount (White / Black)</option>
                  <option value="market">Two outcomes (A / B)</option>
                </select>
                {eventKind === 'seats' && (
                  <div className="space-y-1.5">
                    <input value={whiteLabel} onChange={(e) => setWhiteLabel(e.target.value)} placeholder="White label" className="w-full rounded-lg bg-black/40 border border-white/10 text-[12px] text-white px-2 py-1.5" />
                    <input value={blackLabel} onChange={(e) => setBlackLabel(e.target.value)} placeholder="Black label" className="w-full rounded-lg bg-black/40 border border-white/10 text-[12px] text-white px-2 py-1.5" />
                    <input value={potAddr} onChange={(e) => setPotAddr(e.target.value)} placeholder="Covenant P2SH (or leave empty)" className="w-full rounded-lg bg-black/40 border border-white/10 text-[11px] text-white px-2 py-1.5" />
                    <input value={whiteAddr} onChange={(e) => setWhiteAddr(e.target.value)} placeholder="White address (optional)" className="w-full rounded-lg bg-black/40 border border-white/10 text-[11px] text-white px-2 py-1.5" />
                    <input value={blackAddr} onChange={(e) => setBlackAddr(e.target.value)} placeholder="Black address (optional)" className="w-full rounded-lg bg-black/40 border border-white/10 text-[11px] text-white px-2 py-1.5" />
                  </div>
                )}
                {eventKind === 'market' && (
                  <div className="space-y-1.5">
                    <input value={yesLabel} onChange={(e) => setYesLabel(e.target.value)} placeholder="YES label" className="w-full rounded-lg bg-black/40 border border-white/10 text-[12px] text-white px-2 py-1.5" />
                    <input value={noLabel} onChange={(e) => setNoLabel(e.target.value)} placeholder="NO label" className="w-full rounded-lg bg-black/40 border border-white/10 text-[12px] text-white px-2 py-1.5" />
                    <input value={yesAddr} onChange={(e) => setYesAddr(e.target.value)} placeholder="YES kaspa: address" className="w-full rounded-lg bg-black/40 border border-white/10 text-[11px] text-white px-2 py-1.5" />
                    <input value={noAddr} onChange={(e) => setNoAddr(e.target.value)} placeholder="NO kaspa: address" className="w-full rounded-lg bg-black/40 border border-white/10 text-[11px] text-white px-2 py-1.5" />
                    <input value={noTx} onChange={(e) => setNoTx(e.target.value)} placeholder="NO ticket tx (hide on explorer)" className="w-full rounded-lg bg-black/40 border border-white/10 text-[11px] text-white px-2 py-1.5" />
                  </div>
                )}
                <label className="block text-[10px] uppercase tracking-widest text-[#f7f8fa] pt-1">Oracle (optional)</label>
                <select value={feedSource} onChange={(e) => setFeedSource(e.target.value)} className="w-full rounded-lg bg-black/40 border border-white/10 text-[12px] text-white px-2 py-1.5">
                  <option value="">None</option>
                  <option value="http">HTTPS JSON</option>
                  {feedSource && feedSource !== 'none' && feedSource !== 'http' && feedSource !== 'kaspa' ? <option value={feedSource}>Named attestor (from this covenant)</option> : null}
                </select>
                <input value={feedSymbol} onChange={(e) => setFeedSymbol(e.target.value)} placeholder="BTC-USD or KAS-USD" className="w-full rounded-lg bg-black/40 border border-white/10 text-[12px] text-white px-2 py-1.5" />
                <input value={feedStrike} onChange={(e) => setFeedStrike(e.target.value)} placeholder="Strike (optional)" className="w-full rounded-lg bg-black/40 border border-white/10 text-[12px] text-white px-2 py-1.5" />
                <label className="block text-[10px] uppercase tracking-widest text-[#f7f8fa] pt-1">Background image</label>
                <input
                  value={bgImage}
                  onChange={(e) => setBgImage(e.target.value)}
                  placeholder="/bg-eth.jpg"
                  aria-label="Background image"
                  className="w-full rounded-lg bg-black/40 border border-white/10 text-[11px] text-white px-2 py-1.5"
                />
                <p className="text-[10px] text-[#f7f8fa] leading-snug">Same-origin path only, e.g. /bg-chess.jpg. Explorer posters and the event chrome use this.</p>
                {feedSource === 'http' && (
                  <>
                    <input value={feedUrl} onChange={(e) => setFeedUrl(e.target.value)} placeholder="https://…" className="w-full rounded-lg bg-black/40 border border-white/10 text-[11px] text-white px-2 py-1.5" />
                    <input value={feedPath} onChange={(e) => setFeedPath(e.target.value)} placeholder="JSON path e.g. price" className="w-full rounded-lg bg-black/40 border border-white/10 text-[11px] text-white px-2 py-1.5" />
                  </>
                )}
              </div>
            </div>
          </aside>
          {/* Editor */}
          <div className="flex flex-col min-h-0 border-b lg:border-b-0 lg:border-r border-white/[0.08] light:border-slate-200">
            <div className="flex items-center justify-between gap-2 px-3 py-1.5 border-b border-white/[0.06] shrink-0 bg-[#0a0b10]">
              <span className="text-[10px] uppercase tracking-widest font-bold text-[#f7f8fa]">Source</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={openFind}
                  className="text-[11px] font-semibold text-[#f7f8fa] hover:text-white light:text-slate-600 light:hover:text-slate-900"
                >
                  Find / replace
                </button>
                <button
                  type="button"
                  onClick={() => {
                    try { navigator.clipboard.writeText(STUDIO_AI_PROMPT); toast.success('AI prompt copied. Paste it into any model.'); }
                    catch { toast.info('Copy failed'); }
                  }}
                  className="text-[11px] font-semibold text-[#f7f8fa] hover:text-[#f7f8fa]"
                >
                  Copy AI prompt
                </button>
                <span className={`text-[10px] font-mono ${overCap ? 'text-rose-400' : 'text-[#f7f8fa] light:text-slate-500'}`}>
                  {(bytes / 1024).toFixed(1)}KB / {Math.round(byteCap / 1024)}KB
                </span>
              </div>
            </div>
            {findOpen && (
              <div className="flex flex-wrap items-center gap-2 border-b border-white/[0.06] bg-[#0a0b10] px-3 py-2">
                <input
                  ref={findInputRef}
                  value={findText}
                  onChange={(event) => setFindText(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') { event.preventDefault(); findNext(); }
                    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setFindOpen(false); editorRef.current?.focus(); }
                  }}
                  aria-label="Find in page code"
                  placeholder="Find"
                  className="h-11 md:h-8 min-w-36 flex-1 rounded-lg border border-white/10 bg-black/30 px-2.5 font-mono text-[11px] text-white outline-none focus:border-kaspa-green/50"
                />
                <input
                  value={replaceText}
                  onChange={(event) => setReplaceText(event.target.value)}
                  aria-label="Replace in page code"
                  placeholder="Replace"
                  className="h-11 md:h-8 min-w-36 flex-1 rounded-lg border border-white/10 bg-black/30 px-2.5 font-mono text-[11px] text-white outline-none focus:border-kaspa-green/50"
                />
                <button type="button" onClick={findNext} disabled={!findText} className="h-11 md:h-8 rounded-lg border border-white/10 px-2.5 text-[10px] font-bold text-[#f7f8fa] hover:bg-white/5 disabled:opacity-40">Next</button>
                <button type="button" onClick={replaceCurrent} disabled={!findText} className="h-11 md:h-8 rounded-lg border border-white/10 px-2.5 text-[10px] font-bold text-[#f7f8fa] hover:bg-white/5 disabled:opacity-40">Replace</button>
                <button type="button" onClick={replaceAll} disabled={!findText} className="h-11 md:h-8 rounded-lg border border-white/10 px-2.5 text-[10px] font-bold text-[#f7f8fa] hover:bg-white/5 disabled:opacity-40">All</button>
                <button type="button" onClick={() => { setFindOpen(false); editorRef.current?.focus(); }} aria-label="Close find and replace" className="h-11 w-11 md:h-8 md:w-8 rounded-lg text-[#f7f8fa] hover:bg-white/5 hover:text-white"><X size={13} /></button>
              </div>
            )}
            <div className="flex flex-1 min-h-0 bg-[#07080c]">
              <pre
                ref={gutterRef}
                aria-hidden="true"
                className="m-0 w-12 shrink-0 select-none overflow-hidden border-r border-white/[0.06] px-2 py-4 text-right font-mono text-[12.5px] leading-[1.65] text-[#f7f8fa]/55"
              >{lineNumbers}</pre>
              <textarea
                ref={editorRef}
                value={code}
                onChange={(e) => updateCode(e.target.value)}
                onKeyDown={onKeyDown}
                onScroll={(event) => { if (gutterRef.current) gutterRef.current.scrollTop = event.currentTarget.scrollTop; }}
                spellCheck={false}
                aria-label="Page code"
                placeholder="Write the page in HTML. There is no starter page. Ctrl or Cmd F finds text."
                className="flex-1 min-h-0 w-full resize-none bg-transparent text-[#d7f8ef] font-mono text-[12.5px] leading-[1.65] p-4 outline-none border-0"
              />
            </div>
          </div>

          <div className="flex flex-col min-h-0">
            <div className="flex items-center justify-between gap-2 px-3 py-1.5 border-b border-white/[0.06] light:border-slate-100 shrink-0">
              <div className="cvx-code-seg" role="tablist" aria-label="Preview surface">
                <button
                  type="button"
                  role="tab"
                  aria-selected={previewMode === 'explorer'}
                  onClick={() => setPreviewMode('explorer')}
                  className={`px-2.5 h-11 md:h-7 rounded-md text-[10px] font-bold uppercase tracking-wider ${previewMode === 'explorer' ? 'bg-kaspa-green/15 text-kaspa-green' : 'text-[#f7f8fa] hover:text-white'}`}
                >
                  Explorer card
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={previewMode === 'full'}
                  onClick={() => setPreviewMode('full')}
                  className={`px-2.5 h-11 md:h-7 rounded-md text-[10px] font-bold uppercase tracking-wider ${previewMode === 'full' ? 'bg-kaspa-green/15 text-kaspa-green' : 'text-[#f7f8fa] hover:text-white'}`}
                >
                  Full page
                </button>
              </div>
              <span className="text-[10px] text-[#f7f8fa] light:text-slate-500 hidden sm:inline">
                {previewMode === 'explorer' ? 'How it looks in the grid' : 'How it looks when opened'}
              </span>
            </div>
            <div className="flex-1 min-h-0 bg-surface-deep">
              {!preview.trim() ? (
                <div className="h-full flex items-center justify-center px-6 text-center">
                  <p className="text-[12px] text-[#f7f8fa] light:text-slate-500 leading-relaxed">
                    Nothing to preview yet. Write some HTML on the left, or insert a starting point.
                  </p>
                </div>
              ) : previewMode === 'explorer' ? (
                <div className="h-full overflow-auto p-4 flex items-start justify-center">
                  <div className="w-full max-w-[440px]">
                    <p className="text-[10px] uppercase tracking-widest font-bold text-[#f7f8fa] mb-2">Two of these fit on one explorer row</p>
                    <div
                      ref={cardRef}
                      className="relative h-[280px] overflow-hidden rounded-2xl border border-white/10 bg-[#05070b]"
                    >
                      <iframe
                        srcDoc={preview}
                        title="Explorer card preview"
                        tabIndex={-1}
                        scrolling="no"
                        sandbox=""
                        className="absolute top-0 left-0 border-0 pointer-events-none origin-top-left"
                        style={{
                          width: '860px',
                          height: `${Math.round(860 * 1.6)}px`,
                          transform: `scale(${cardScale})`,
                        }}
                      />
                      <div className="absolute inset-x-0 bottom-0 z-10 bg-gradient-to-t from-black via-black/85 to-transparent px-4 pb-4 pt-16">
                        <h3 className="text-[20px] font-black leading-tight tracking-[-0.03em] text-white">
                          {liveData?.name || 'Your event'}
                        </h3>
                        <div className="mt-2 flex items-center justify-between gap-3">
                          <span className="font-mono text-[15px] font-bold tabular-nums text-kaspa-green">
                            {liveData?.total_locked || '0 KAS'}
                          </span>
                          <span className="text-[11px] font-bold uppercase tracking-wider text-white/80">Open</span>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              ) : (
                <iframe
                  src={CREATOR_FRAME_SRC}
                  onLoad={(event) => sendCreatorDocument(event.currentTarget, preview)}
                  title="Full page preview"
                  className="w-full h-full border-0 bg-surface-deep block"
                  sandbox="allow-scripts"
                />
              )}
            </div>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 border-t border-white/[0.07] shrink-0 bg-[#0c0d12]">
          {/* WHICH SURFACE IS LIVE. The covenant page renders exactly ONE creator surface, and
              a designed page has always won over code. Without this control a creator could
              write a page here, publish it, and never understand why visitors still saw the
              designed blocks. */}
          <label className="flex items-start gap-2 cursor-pointer min-w-0">
            <input
              type="checkbox"
              checked={makeLive}
              disabled={!hasPublishedPage}
              onChange={(e) => setMakeLive(e.target.checked)}
              className="mt-0.5 accent-kaspa-green shrink-0"
            />
            <span className="text-[11.5px] text-[#f7f8fa] light:text-slate-700 leading-relaxed">
              Show this code to visitors instead of the designed page.
              <span className="block text-[10.5px] text-[#f7f8fa] light:text-slate-500">
                {hasPublishedPage
                  ? 'The covenant page renders one creator surface. Leave this off and your published blocks stay live.'
                  : 'Publish a designed page before switching back to blocks. This code is the public view until then.'}
              </span>
            </span>
          </label>
          <div className="flex items-center gap-2 shrink-0">
            {overCap && <span className="text-[11px] text-rose-400">Too large to publish.</span>}
            {overDraftCap && <span className="text-[11px] text-rose-400">Too large for a local draft. Copy it before leaving.</span>}
            <Button onClick={async () => {
              const eventTheme = { ...(initialTheme || {}) };
              if (eventKind === 'seats') {
                eventTheme.seats = {
                  white_label: whiteLabel || 'White',
                  black_label: blackLabel || 'Black',
                  pot_address: potAddr.trim() || undefined,
                  white_address: whiteAddr.trim() || undefined,
                  black_address: blackAddr.trim() || undefined,
                };
                delete eventTheme.market;
              } else if (eventKind === 'market') {
                eventTheme.market = {
                  yes_label: yesLabel || 'YES',
                  no_label: noLabel || 'NO',
                  yes_address: yesAddr.trim() || undefined,
                  no_address: noAddr.trim() || undefined,
                  no_txid: noTx.trim() || undefined,
                };
                delete eventTheme.seats;
              }
              if (feedSymbol || feedUrl) {
                eventTheme.feed = {
                  source: feedSource || 'kaspa',
                  symbol: feedSymbol.trim() || undefined,
                  url: feedUrl.trim() || undefined,
                  path: feedPath.trim() || undefined,
                  strike: feedStrike !== '' ? Number(feedStrike) : undefined,
                };
              }
              const bg = bgImage.trim();
              if (bg.startsWith('/') && !bg.startsWith('//')) eventTheme.background_image = bg;
              else delete eventTheme.background_image;
              writeCodeDraft(covenantId, code);
              saveAttemptRef.current = true;
              const ok = await onSave({ code, makeLive, eventTheme });
              if (!ok) saveAttemptRef.current = false;
            }} disabled={saving || overCap}>
              <Save size={15} /> {saving ? 'Saving...' : 'Save code'}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ── The step AFTER publish. ──
// Publishing used to end in a toast and leave the creator on the editor: the 3-step build
// rail promises a Share step and nothing ever offered it. This is that step, and it is the
// first surface in the flow that shows the creator their page as a visitor reaches it.
function PublishedModal({ covenantId, network, name, onShare, onClose }) {
  const trapRef = useRef(null);
  useFocusTrap(trapRef, true);
  const [copied, setCopied] = useState(false);
  const url = useMemo(() => {
    if (typeof window === 'undefined' || !covenantId) return '';
    const net = network && network !== 'mainnet' ? `?network=${encodeURIComponent(network)}` : '';
    return `${window.location.origin}/covenant/${encodeURIComponent(covenantId)}${net}`;
  }, [covenantId, network]);
  const copy = useCallback(() => {
    try {
      if (navigator.clipboard) navigator.clipboard.writeText(url);
    } catch { /* no-op: the field below is selectable */ }
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  }, [url]);
  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center p-4 bg-black/70 light:bg-slate-900/40 backdrop-blur-sm" onClick={onClose}>
      <div ref={trapRef} role="dialog" aria-modal="true" aria-label="Your page is live" className="cvx-sheet cvx-celebrate w-full max-w-md rounded-2xl border border-kaspa-green/30 light:border-emerald-600/30 bg-surface-dialog light:bg-white overflow-hidden" onClick={(e) => e.stopPropagation()}>
        <div className="px-5 py-5 text-center border-b border-white/[0.08] light:border-slate-200">
          <span className="cvx-celebrate-badge inline-flex items-center justify-center h-14 w-14 rounded-full text-kaspa-green mb-3">
            <Check size={22} />
          </span>
          <p className="text-base font-black text-white light:text-slate-900">Your page is live</p>
          <p className="text-[12px] text-[#f7f8fa] light:text-slate-600 mt-1 leading-relaxed">
            The submitted page version is live with current covenant data and Covex safety controls{name ? ` for "${name}"` : ''}.
          </p>
        </div>
        <div className="p-5 space-y-3">
          <div className="flex items-center gap-2 rounded-xl bg-black/40 light:bg-slate-50 border border-white/10 light:border-slate-300 px-3 py-2.5">
            <code className="flex-1 min-w-0 truncate font-mono text-[11px] text-[#f7f8fa] light:text-slate-800" title={url}>{url}</code>
            <button
              type="button"
              onClick={copy}
              className="shrink-0 inline-flex items-center gap-1.5 px-2.5 h-8 rounded-xl text-[11px] font-bold bg-kaspa-green/15 border border-kaspa-green/30 text-kaspa-green hover:bg-kaspa-green/25 transition-colors"
            >
              {copied ? <><Check size={12} /> Copied</> : <><Copy size={12} /> Copy</>}
            </button>
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <a
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center justify-center gap-1.5 h-11 rounded-xl border border-white/15 light:border-slate-300 text-[12px] font-semibold text-gray-100 light:text-slate-800 hover:bg-white/5 light:hover:bg-slate-100 transition-colors"
            >
              <Eye size={14} /> View live page
            </a>
            <button
              type="button"
              onClick={onShare}
              className="inline-flex items-center justify-center gap-1.5 h-11 rounded-xl border border-white/15 light:border-slate-300 text-[12px] font-semibold text-gray-100 light:text-slate-800 hover:bg-white/5 light:hover:bg-slate-100 transition-colors"
            >
              <Share2 size={14} /> Share and embed
            </button>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-full h-11 rounded-xl text-[12px] font-semibold text-[#f7f8fa] light:text-slate-500 hover:text-white light:hover:text-slate-900 transition-colors"
          >
            Keep editing
          </button>
        </div>
      </div>
    </div>
  );
}

// Four looks. Accent and background change. Copy, proof, and the spend button stay.
function PageSettingsModal({ covenant, selfId = '', initialName = '', initialDescription = '', fallbackName = '', saving, onSave, onClose }) {
  // Seeded from what a PERSON wrote, so the fields start EMPTY on a fresh covenant instead of
  // pre-filled with the machine type id (`p2sh-hashlock`) and the deploy-time summary the way
  // `covenant.name` / `covenant.description` did. A pre-filled machine id reads as a real
  // value, so creators saved it unchanged and shipped pages titled with a type slug.
  const [name, setName] = useState(initialName);
  const [description, setDescription] = useState(initialDescription);
  const [stake, setStake] = useState(() => {
    const s = covenant?.custom_ui_config?.theme?.default_stake;
    return Number.isFinite(Number(s)) && Number(s) > 0 ? Number(s) : 50;
  });
  const [linked, setLinked] = useState(() => {
    const raw = covenant?.custom_ui_config?.theme?.linked_covenants;
    return Array.isArray(raw) ? raw.join('\n') : '';
  });
  const trapRef = useRef(null);
  useFocusTrap(trapRef, true);
  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center p-4 bg-black/70 light:bg-slate-900/40 backdrop-blur-sm" onClick={onClose}>
      <div ref={trapRef} role="dialog" aria-modal="true" aria-label="Page settings" className="cvx-sheet w-full max-w-lg max-h-[88vh] overflow-y-auto rounded-2xl border border-white/10 light:border-slate-200 bg-surface-dialog light:bg-white" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 py-4 border-b border-white/[0.08] light:border-slate-200">
          <div>
            <p className="text-sm font-black text-white light:text-slate-900">Page settings</p>
            <p className="text-[11px] text-[#f7f8fa] light:text-slate-500 mt-0.5">Save name, description and amount here. Publish separately to update the page design.</p>
          </div>
          <button onClick={onClose} aria-label="Close" className="inline-flex h-11 w-11 items-center justify-center rounded-xl text-[#f7f8fa] hover:bg-white/5 hover:text-white light:hover:bg-slate-100 light:hover:text-slate-900"><X size={18} /></button>
        </div>

        <div className="p-5 space-y-5">
          <div>
            <label className="block text-[11px] uppercase tracking-widest text-[#f7f8fa] light:text-slate-500 mb-1.5">Name</label>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={fallbackName || 'Covenant name'}
              className="w-full rounded-xl bg-black/40 light:bg-slate-50 border border-white/10 light:border-slate-300 px-3.5 py-2.5 text-sm text-white light:text-slate-900 placeholder:text-[#f7f8fa]/60 light:placeholder:text-slate-500 focus:outline-none focus:border-kaspa-green/50"
            />
          </div>

          <div>
            <label className="block text-[11px] uppercase tracking-widest text-[#f7f8fa] light:text-slate-500 mb-1.5">Short description</label>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={3}
              placeholder="What this covenant does, in one sentence"
              className="w-full resize-none rounded-xl bg-black/40 light:bg-slate-50 border border-white/10 light:border-slate-300 px-3.5 py-2.5 text-sm text-white light:text-slate-900 placeholder:text-[#f7f8fa]/60 light:placeholder:text-slate-500 focus:outline-none focus:border-kaspa-green/50"
            />
          </div>

          <div>
            <label className="block text-[11px] uppercase tracking-widest text-[#f7f8fa] light:text-slate-500 mb-1.5">Default amount (KAS)</label>
            <div className="flex items-center gap-2 rounded-xl bg-black/40 light:bg-slate-50 border border-white/10 light:border-slate-300 px-3.5 py-2.5 focus-within:border-kaspa-green/50">
              <Coins size={16} className="text-kaspa-green shrink-0" />
              <input
                type="number"
                min={1}
                value={stake}
                onChange={(e) => {
                  // parseInt('') and parseInt('abc') both produce NaN, and Math.max(1, NaN) is
                  // NaN - which would make the input uncontrolled and save NaN. Guard to a
                  // finite >= 1 integer.
                  const n = parseInt(e.target.value, 10);
                  setStake(Number.isFinite(n) ? Math.max(1, n) : 1);
                }}
                className="w-full bg-transparent text-sm text-white light:text-slate-900 focus:outline-none"
              />
            </div>
            <p className="text-[11px] text-[#f7f8fa] light:text-slate-500 mt-1.5 leading-relaxed">
              This is the suggested amount shown on the public page. It never sets a fund destination, which is always derived from the indexed covenant record. The exact script may settle from on-chain conditions alone or require a committed secret or configured signature; inspect the disclosed provider and timeout path.
            </p>
          </div>

          <div>
            <label className="block text-[11px] uppercase tracking-widest text-[#f7f8fa] light:text-slate-500 mb-1.5">Other covenants on this page</label>
            <textarea
              value={linked}
              onChange={(e) => setLinked(e.target.value)}
              rows={4}
              spellCheck={false}
              placeholder="One transaction id per line"
              className="w-full resize-none rounded-xl bg-black/40 light:bg-slate-50 border border-white/10 light:border-slate-300 px-3.5 py-2.5 font-mono text-sm text-white light:text-slate-900 placeholder:text-[#f7f8fa]/60 light:placeholder:text-slate-500 focus:outline-none focus:border-kaspa-green/50"
            />
            <p className="text-[11px] text-[#f7f8fa] light:text-slate-500 mt-1.5 leading-relaxed">
              This page stays the covenant you are editing{selfId ? ` (${String(selfId).slice(0, 12)})` : ''}. Add other compiled covenants only when the interface needs more than one lock. Up to 8.
            </p>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2.5 px-5 py-4 border-t border-white/[0.08] light:border-slate-200">
          <button onClick={onClose} className="px-4 py-2.5 rounded-xl text-xs font-semibold text-[#f7f8fa] light:text-slate-500 hover:text-white light:hover:text-slate-900 transition-colors">Cancel</button>
          <Button
            onClick={() => onSave({ name: name.trim(), description: description.trim(), stake, linked })}
            disabled={saving}
          >
            <Save size={15} /> {saving ? 'Saving...' : 'Save settings'}
          </Button>
        </div>
      </div>
    </div>
  );
}

function LiveTokenRows({ liveData, copied, onCopy }) {
  return (
    <ul className="space-y-1">
      {LIVE_TOKENS.map((t) => {
        const raw = liveData ? liveData[t.token] : undefined;
        const bound = raw !== undefined && raw !== null && String(raw).trim() !== '';
        const tokenKey = t.token;
        const valueKey = `${t.token}:value`;
        return (
          <li key={t.token} className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => onCopy(`{{${t.token}}}`, tokenKey)}
              className="min-w-0 flex-1 rounded-xl px-2 py-1.5 text-left text-[11px] hover:bg-kaspa-green/[0.08] transition-colors"
              title="Copy the token"
            >
              <code className="text-kaspa-green font-mono">{copied === tokenKey ? 'Copied token' : `{{${t.token}}}`}</code>
            </button>
            <button
              type="button"
              disabled={!bound}
              onClick={() => onCopy(String(raw), valueKey)}
              title={bound ? 'Copy the live value' : t.desc}
              className="max-w-[48%] truncate rounded-xl px-2 py-1.5 text-right text-[11px] text-[#f7f8fa] hover:bg-kaspa-green/[0.08] disabled:cursor-default disabled:opacity-60"
            >
              {copied === valueKey ? 'Copied value' : (bound ? String(raw) : 'unavailable')}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

// ── Live-token cheat sheet: click a token to copy it for pasting into a field. ──
// Docked into the editor's own sidebar column (below the block list) rather than
// floating: as a fixed panel it sat on top of the last block row and hid it.
function TokenCheatSheet({ liveData }) {
  const [copied, setCopied] = useState('');
  const copy = (text, key) => {
    try {
      if (navigator.clipboard) navigator.clipboard.writeText(text);
    } catch { /* no-op */ }
    setCopied(key);
    setTimeout(() => setCopied((c) => (c === key ? '' : c)), 1200);
  };
  return (
    <details className="cvx-cheatsheet cvx-cheatsheet-docked">
      <summary className="flex items-center gap-2 px-3 py-2.5 cursor-pointer text-[11px] font-bold text-kaspa-green list-none">
        <Zap size={13} /> Live data tokens
      </summary>
      <div className="px-3 pb-3 max-h-64 overflow-y-auto">
        <p className="text-[11px] text-[#f7f8fa] mb-2 leading-relaxed">Copy a token into a field, or copy the live value. Bound values come from verified chain data. Unavailable values stay empty on the page.</p>
        <LiveTokenRows liveData={liveData} copied={copied} onCopy={copy} />
      </div>
    </details>
  );
}

// ── Mobile token cheat sheet: same content as TokenCheatSheet, centered modal.
// Surfaced from the toolbar overflow menu on <md so the floating panel does not
// crowd the small canvas. ──
function TokenCheatSheetModal({ onClose, liveData }) {
  const [copied, setCopied] = useState('');
  const trapRef = useRef(null);
  useFocusTrap(trapRef, true);
  const copy = (text, key) => {
    try {
      if (navigator.clipboard) navigator.clipboard.writeText(text);
    } catch { /* no-op */ }
    setCopied(key);
    setTimeout(() => setCopied((c) => (c === key ? '' : c)), 1200);
  };
  return (
    <div className="fixed inset-0 z-[100] flex items-end md:items-center justify-center bg-black/60 backdrop-blur-sm" onClick={onClose}>
      <div ref={trapRef} role="dialog" aria-modal="true" aria-label="Live data tokens" className="w-full sm:max-w-md sm:mx-4 rounded-t-2xl sm:rounded-2xl border border-white/[0.1] light:border-slate-200 bg-surface-panel/98 light:bg-white/98 pb-[env(safe-area-inset-bottom)] shadow-ambient" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between px-4 py-3 border-b border-white/[0.08] light:border-slate-200">
          <p className="flex items-center gap-2 text-xs font-bold text-kaspa-green">
            <Zap size={13} /> Live data tokens
          </p>
          <button type="button" aria-label="Close" onClick={onClose} className="flex h-11 w-11 items-center justify-center rounded-xl text-[#f7f8fa] hover:text-white hover:bg-white/5 light:hover:bg-slate-100 transition-colors">
            <X size={16} />
          </button>
        </div>
        <div className="px-4 py-3 max-h-[60vh] overflow-y-auto">
          <p className="text-[11px] text-[#f7f8fa] light:text-slate-500 mb-2 leading-relaxed">Tap a token to copy it into a field, or tap the live value to copy the number. It updates from the DAG.</p>
          <LiveTokenRows liveData={liveData} copied={copied} onCopy={copy} />
        </div>
      </div>
    </div>
  );
}
