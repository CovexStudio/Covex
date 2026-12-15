import { useEffect, useState } from 'react';
import { Share2, ArrowRight } from '../lib/routeIcons.js';
import { Button } from './ui/Button';

/**
 * StickyActionRail
 *
 * Premium right-rail on desktop / bottom-sheet on mobile for covenant pages.
 *
 * - Desktop (lg+): fixed right-rail, sticky position via top-24, 280px wide.
 * - Mobile  (<lg): fixed bottom-sheet, full-width, safe-area-inset-bottom
 *   padding, slides up on scroll. prefers-reduced-motion drops the slide.
 *
 * Honesty: this rail does not assert that any action is "trustless". The
 * primary action label and any extraActions are supplied by the caller and
 * should already reflect the covenant's enforcement reality
 * (consensus-enforced vs oracle-cosigned vs metadata).
 *
 * `primaryNote` REPLACES the primary button with a sentence. It is how an indexed
 * covenant - one whose redeem script is not on record, which is most of them - gets
 * a rail that tells the truth. The alternative shapes were both worse: a disabled
 * button is the same claim with the affordance greyed out, and an enabled one sent
 * a visitor into a lock form for an address this site cannot help them unlock. The
 * rail keeps Share either way, because that still works. Connect lives in the site header.
 * `offerPrimary` keeps a real spend button next to a deposit-closed note. Default
 * still shows the button only for "Show the action".
 */
export default function StickyActionRail({
  covenant,
  onStake,
  onShare,
  primaryLabel = 'Deposit',
  primaryNote = null,
  extraActions = [],
  offerPrimary = null,
}) {
  // Mobile slide-up: hidden until the user has scrolled past the hero.
  // Disabled under prefers-reduced-motion (always visible, no transform).
  const [visible, setVisible] = useState(false);
  const [reduceMotion, setReduceMotion] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const apply = () => setReduceMotion(mq.matches);
    apply();
    if (mq.addEventListener) mq.addEventListener('change', apply);
    else if (mq.addListener) mq.addListener(apply);
    return () => {
      if (mq.removeEventListener) mq.removeEventListener('change', apply);
      else if (mq.removeListener) mq.removeListener(apply);
    };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    // Under reduced motion the sheet transform ignores `visible` entirely (see
    // sheetTransform below), so there is no state to sync -- skip the listener.
    if (reduceMotion) return;
    const onScroll = () => {
      setVisible(window.scrollY > 120);
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, [reduceMotion]);

  const handlePrimary = () => {
    if (typeof onStake === 'function') onStake(covenant);
  };
  const handleShare = () => {
    if (typeof onShare === 'function') onShare(covenant);
  };

  const showNoteButton = offerPrimary ?? primaryLabel === 'Show the action';
  const actionButton = (
    <Button type="button" shimmer={!primaryNote} onClick={handlePrimary} className="h-11 w-full px-4">
      <span>{primaryLabel}</span>
      <ArrowRight size={15} aria-hidden="true" />
    </Button>
  );
  const primaryBtn = primaryNote ? (
    <div className="space-y-2">
      <p className="text-[12px] leading-[1.45] text-gray-300 light:text-slate-600">{primaryNote}</p>
      {showNoteButton ? actionButton : null}
    </div>
  ) : actionButton;

  const shareBtn = (
    <button
      type="button"
      onClick={handleShare}
      className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border border-white/10 light:border-slate-200 bg-white/[0.03] light:bg-white text-gray-200 light:text-slate-700 hover:text-white light:hover:text-slate-900 hover:border-kaspa-green/40 hover:bg-kaspa-green/[0.06] light:hover:bg-kaspa-green/[0.08] text-sm font-medium transition-all"
    >
      <Share2 size={14} aria-hidden="true" />
      <span>Share</span>
    </button>
  );

  const renderExtras = () => {
    if (!Array.isArray(extraActions) || extraActions.length === 0) return null;
    return (
      <div className="flex flex-col gap-2">
        {extraActions.map((a, i) => {
          if (!a) return null;
          const { label, onClick, icon: Icon, disabled } = a;
          return (
            <button
              key={a.key || `${label || 'action'}-${i}`}
              type="button"
              onClick={onClick}
              disabled={disabled}
              className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 rounded-xl border border-transparent text-xs font-medium text-gray-300 light:text-slate-600 hover:text-white light:hover:text-slate-900 hover:bg-white/[0.04] light:hover:bg-slate-100 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              {Icon ? <Icon size={13} aria-hidden="true" /> : null}
              <span>{label}</span>
            </button>
          );
        })}
      </div>
    );
  };

  // ---------- Desktop rail (lg+) ----------
  const desktop = (
    <aside
      aria-label="Covenant actions"
      className="hidden xl:block fixed top-24 right-6 w-[280px] z-30"
    >
      <div className="sticky top-24 rounded-2xl border border-white/10 light:border-slate-200 bg-[#12161e] light:bg-white p-4 shadow-ambient">
        <div className="flex flex-col gap-3">
          {primaryBtn}
          {shareBtn}
          {renderExtras()}
        </div>
      </div>
    </aside>
  );

  // ---------- Mobile bottom-sheet (<lg) ----------
  const sheetTransform = reduceMotion
    ? 'translate-y-0'
    : visible
      ? 'translate-y-0'
      : 'translate-y-[120%]';

  const mobile = (
    <div
      aria-label="Covenant actions"
      role="region"
      className={`xl:hidden fixed inset-x-0 bottom-0 z-40 transform ${sheetTransform} ${
        reduceMotion ? '' : 'transition-transform duration-300 ease-out'
      }`}
      style={{ paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}
    >
      <div className="mx-3 mb-2 flex h-14 max-h-[72px] items-center gap-2 rounded-2xl border border-white/10 bg-[#0c0e14]/95 px-2 glass-panel">
        <div className="min-w-0 flex-1">
          {primaryNote && !showNoteButton ? (
            <p className="truncate px-2 text-[12px] leading-snug text-gray-300 light:text-slate-600">{primaryNote}</p>
          ) : actionButton}
        </div>
        <button
          type="button"
          onClick={handleShare}
          aria-label="Share covenant"
          className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-white/10 light:border-slate-200 bg-white/[0.03] light:bg-white text-gray-200 light:text-slate-700 hover:text-white light:hover:text-slate-900 hover:border-kaspa-green/40 hover:bg-kaspa-green/[0.06] light:hover:bg-kaspa-green/[0.08] transition-all"
        >
          <Share2 size={15} aria-hidden="true" />
        </button>
      </div>
    </div>
  );

  return (
    <>
      {desktop}
      {mobile}
    </>
  );
}
