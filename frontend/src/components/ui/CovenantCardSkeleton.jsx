// CovenantCardSkeleton.jsx - structured loading placeholder for the Explorer covenant grid.
//
// Mirrors the real CovenantCard silhouette so the loading state reads as "cards
// arriving", not "a blank gray box", and so layout shift is near zero when the real
// cards swap in. The silhouette follows the card's blocks in order: meta row, the
// figure (the headline of an indexed lock), the identity line, the classification
// line, the footer rule. The old skeleton still drew a 3px accent bar, a 48px tinted
// header band and a 340px minimum height, none of which the card has any more, so it
// was promising a card that no longer arrives.
//
// Built from the shared `.skeleton` utility (the same brand-teal shimmer the rest of
// the app uses, auto-disabled under prefers-reduced-motion) over the card's own
// chrome, so it inherits light + dark + mobile parity for free.
//
// Honesty: this only signals "data is loading". The whole block is aria-hidden; the
// grid container owns the single role="status" / aria-busy announcement.

import { Skeleton } from './Skeleton';

export default function CovenantCardSkeleton({ face = 'record' } = {}) {
  if (face === 'event') {
    // Same shape as an Explore event card: the art, two badges, title, amount, status, action.
    return (
      <div aria-hidden="true" className="cx-xskel">
        <div className="cx-xskel-art">
          <span className="cx-skel cx-xskel-badge" />
          <span className="cx-skel cx-xskel-badge cx-xskel-badge-r" />
        </div>
        <div className="cx-xskel-body">
          <span className="cx-skel block h-6 w-3/5" />
          <span className="cx-skel block h-4 w-2/5" />
          <span className="cx-skel block h-3.5 w-4/5" />
          <span className="cx-skel block h-[46px] w-full rounded-[14px]" />
        </div>
      </div>
    );
  }
  return (
    <div
      aria-hidden="true"
      className="flex flex-col rounded-xl border p-4 sm:p-5 bg-[var(--ds-surface)] border-white/[0.07] light:bg-white light:border-slate-200 min-h-[196px]"
    >
      {/* Meta row: the enforcement chip, and on a paid row a short tier word. */}
      <div className="flex items-center justify-between gap-2 mb-3">
        <Skeleton className="h-4 w-20 rounded" />
        <Skeleton className="h-3 w-10 rounded" />
      </div>

      {/* The figure block: label above figure, state pill on the right. */}
      <div className="flex items-end justify-between gap-3 mb-3">
        <div className="space-y-1.5">
          <Skeleton className="h-2.5 w-16 rounded" />
          <Skeleton className="h-6 w-28 rounded-xl" />
        </div>
        <Skeleton className="h-5 w-16 rounded-full" />
      </div>

      {/* Identity line, then the classification line. */}
      <Skeleton className="h-3 w-3/4 rounded mb-2.5" />
      <Skeleton className="h-3 w-1/2 rounded" />

      {/* Footer rule: deployer on the left, destination word on the right. */}
      <div className="mt-auto pt-3 border-t border-white/5 light:border-slate-200 flex items-center justify-between gap-2">
        <Skeleton className="h-3 w-24 rounded" />
        <Skeleton className="h-3 w-12 rounded" />
      </div>
    </div>
  );
}
