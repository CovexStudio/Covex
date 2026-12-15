import { useLocation } from 'react-router-dom';
import { Check } from '../lib/icons.js';
import { useBuildStep, BUILD_STEPS, covenantIdFromPath } from '../lib/build-steps.js';

// Single source of truth: BUILD_STEPS. The rail only needs { n, label }.
const STEPS = BUILD_STEPS.map(({ n, label }) => ({ n, label }));

// Page Studio route. The rail used to render here as unlabeled circles to buy
// vertical space, which made step 4 of a 5-step flow unreadable even at 1440
// where the labels fit easily. The Studio now folds its own chrome into one
// toolbar instead, so the rail can say what the Build page says: same chips,
// same labels, one flow that reads the same everywhere. It stays slightly
// tighter here (denser padding) because the editor is below it.
const STUDIO_ROUTE = /^\/covenant\/[^/]+\/studio(\/|$)/;
// The Build page has the Studio's shape: an editor is the primary object and this rail sits
// directly above it. On a 375x667 phone the rail's py-3 plus its mb-6, stacked on the 76px nav
// and the page's own py-10, push the editor's action bar well below the fold, so /sandbox takes
// the tighter padding for exactly the reason the Studio does. STUDIO_ROUTE itself is left alone,
// because hideOnMobile still needs that narrower predicate.
const SANDBOX_ROUTE = /^\/sandbox(\/|$)/;

/**
 * BuildStepsRail
 * Sticky horizontal rail showing the 5 covenant build steps.
 * States are presentational only: the chips do not bind, sign, or broadcast
 * anything; they only navigate via the goTo() handler from useBuildStep().
 *
 * Honesty note: this is a UI breadcrumb, not an enforcement claim. The actual
 * consensus-enforced vs resolver co-signed reality is surfaced elsewhere.
 *
 * `compact` may be passed explicitly; if omitted, it auto-switches on the
 * Page Studio route. Mounted exactly once globally from App.jsx.
 */
export default function BuildStepsRail({ compact }) {
  const ctx = useBuildStep() || {};
  const { current, goTo, isDone } = ctx;
  const location = useLocation();

  if (current == null) return null;

  const onSandbox = SANDBOX_ROUTE.test(location.pathname);
  // Build is one screen. A lone "1 Script" chip does not navigate anywhere else,
  // so the rail stays off until a covenant id gives Site and Share a page.
  if (onSandbox) return null;
  const onStudioRoute = STUDIO_ROUTE.test(location.pathname);
  if (onStudioRoute) return null;
  const isStudio = compact === undefined
    ? onStudioRoute || onSandbox
    : compact;
  const covenantId = covenantIdFromPath(location.pathname);

  // On a covenant-detail route (step 5 "Share") the rail's snap-x scroller overflows
  // with no affordance and eats ~70px of vertical space on a phone, above content the
  // visitor actually came to use. Hide it below sm there; it returns at sm+ where it
  // fits. Studio and the sandbox build flow keep the rail at every width.
  const COVENANT_DETAIL_ROUTE = /^\/covenant\/[^/]+(\/|$)/;
  const hideOnMobile = COVENANT_DETAIL_ROUTE.test(location.pathname) && !STUDIO_ROUTE.test(location.pathname);

  const chipBase = 'inline-flex items-center gap-2 shrink-0 pl-1.5 py-2 rounded-full border text-xs font-bold transition-all snap-start';
  const dotSize = 'w-5 h-5 text-[10px]';

  return (
    <div
      className={`${hideOnMobile ? 'hidden sm:block' : ''} ${onSandbox ? 'build-rail-sandbox' : ''} ${onStudioRoute ? 'studio-rail-names' : ''} relative sm:sticky sm:top-16 z-30 ${isStudio ? 'py-1.5 mb-0' : 'py-3 mb-6'} bg-transparent`}
      role="navigation"
      aria-label="Covenant build steps"
    >
      {/* Centered container matches the nav header (max-w-6xl px-4) so the chips
          line up under the logo instead of bleeding off the viewport edge. The
          bar background/border stays full-bleed; only the chip row is inset.

          Below sm the row is COMPACT on every route except the Studio: only the
          current step carries its label. The Studio gate tells the visitor that
          Lock, Site, and Share are the steps above, and those three names fit
          in the 375px row, so that route keeps every label. Other routes still
          hide the inactive names below sm. At sm and up every chip keeps its
          label. */}
      <div className="max-w-6xl mx-auto px-4">
        <div
          className="build-rail-row flex items-center gap-2 overflow-x-auto snap-x snap-mandatory scrollbar-none py-1 -ml-1 pl-1 pr-1"
          style={{ scrollbarWidth: 'none' }}
        >
          {STEPS.map((s) => {
          // Site and Share open the studio and the public page. Without a
          // covenant id they have no panel, so the sandbox shows Script only.
          if (!covenantId && (s.n === 2 || s.n === 3)) return null;
          const active = current === s.n;
          const done = typeof isDone === 'function' ? isDone(s.n) : current > s.n;
          const canGo = typeof goTo === 'function' && (
            s.n === 1 || (!active && Boolean(covenantId) && (s.n === 2 || s.n === 3))
          );
          const showName = active || onStudioRoute;

          const stateClasses = active
            ? 'border-kaspa-green/60 bg-kaspa-green text-black'
            : done
            ? 'border-emerald-300/60 ring-1 ring-emerald-300/40 bg-kaspa-green/[0.06] text-emerald-300 light:text-emerald-700 light:ring-emerald-600/40 light:border-emerald-600/40'
            : 'border-white/10 bg-white/10 text-gray-400 hover:border-white/25 light:border-slate-200 light:bg-slate-100 light:text-slate-600';

          const dotClasses = active
            ? 'bg-black/15 text-black light:bg-slate-900/15 light:text-slate-900'
            : done
            ? 'bg-emerald-300/20 text-emerald-300 light:text-emerald-700'
            : 'bg-white/10 text-gray-400 light:bg-slate-200 light:text-slate-600';

          const commonProps = {
            'aria-current': active ? 'step' : undefined,
            'aria-label': `Step ${s.n}: ${s.label}${active ? ' (current)' : done ? ' (done)' : ''}`,
            title: `${s.n}. ${s.label}`,
            // A named chip keeps its right padding. A dot-only chip does not.
            className: `${chipBase} ${showName ? 'pr-3' : 'pr-1.5 sm:pr-3'} ${stateClasses}`,
          };

          // The label is always in the accessibility tree (aria-label above).
          // This span is what a sighted visitor reads.
          const inner = (
            <>
              <span className={`rounded-full flex items-center justify-center ${dotSize} ${dotClasses}`}>
                {done ? <Check size={11} /> : s.n}
              </span>
              <span className={showName ? 'inline' : 'hidden sm:inline'}>{s.label}</span>
            </>
          );

          if (!canGo) {
            return (
              <span key={s.n} {...commonProps}>
                {inner}
              </span>
            );
          }

          return (
            <button key={s.n} type="button" onClick={() => goTo(s.n)} {...commonProps}>
              {inner}
            </button>
          );
          })}
        </div>
      </div>
      {/* The trailing edge fade that used to live here is gone with the overflow
          it was covering. It faded whichever chip sat on the viewport edge, and
          at step 4 of 5 that was the current one, so the one chip that must
          always read was the one it dimmed. Nothing overflows below sm now. */}
    </div>
  );
}
