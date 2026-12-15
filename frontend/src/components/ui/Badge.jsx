// Badge.jsx - premium, reusable Covex badge / chip primitive.
//
// API-compatible superset of the legacy ui/Badge.tsx: every existing variant
// (default, secondary, destructive, outline, max, pro, builder) keeps the same
// look, so current call sites keep working. Adds the honest enforcement-reality
// chips used across the app (on-chain, oracle, hybrid, metadata) plus a `dot`
// option for a small leading status dot. Reality labels stay accurate by design:
// on-chain = Kaspa consensus enforces it; oracle = the deployer-bound resolver
// attests (an external resolver, never Covex); metadata = label only.
//
// THE ENFORCEMENT-REALITY PALETTE IS DEFINED IN lib/enforcement-palette.js, not
// here. Three badge words, three hues, and this primitive only mirrors them because
// Tailwind's JIT needs literal class strings and cva needs its variant map inline:
//   on-chain          = emerald  (consensus-enforced, the strongest signal)
//   resolver-attested = amber    (an external resolver's co-signature, never Covex)
//   metadata          = slate    (label only, no enforcement)
// The `hybrid`, `oracle` and `decorative` variant keys are aliases kept for existing
// call sites; each is byte-identical to the word it collapses into. `hybrid` used to
// be sky, which was the same blue as the BUILDER tier chip sitting 8px away.
// A fourth word, full-zk (violet), and its on-chain-zk alias (once teal, the brand
// accent) went with the proof-settled covenant kinds on 2026-09-07. Nothing in the
// product verifies a proof any more, so neither variant had anything left to label.

import { cn } from '@/lib/utils';
// The cva variant map lives in badgeVariants.js so this file only exports
// components (react-refresh/only-export-components).
import { badgeVariants } from './badgeVariants';

// Light-mode 600-shade overrides on every honesty dot: the dark 400-shades sit
// at ~1.7:1 against the light 50 chip backgrounds, which inverts the honesty
// hierarchy (on-chain reads weakest). The 600-shade hits ~4.5:1 so on-chain
// stays the strongest signal in BOTH themes. Dot size stays 1.5px (set on the
// span) so light-mode weight matches dark.
const DOT = {
  'on-chain': 'bg-emerald-400 light:bg-emerald-600',
  'resolver-attested': 'bg-amber-400 light:bg-amber-600',
  oracle:     'bg-amber-400 light:bg-amber-600',
  hybrid:     'bg-amber-400 light:bg-amber-600',
  metadata:   'bg-slate-400 light:bg-slate-500',
  decorative: 'bg-slate-400 light:bg-slate-500',
  gold:       'bg-[#E8AF34]',
  pro:        'bg-rose-400 light:bg-rose-600',
  max:        'bg-fuchsia-400 light:bg-fuchsia-600',
  builder:    'bg-blue-400 light:bg-blue-600',
};

// Paid-tier chips ALWAYS render with a leading dot so they read as tier
// markers, not enforcement-reality chips. Without this, a top-right `PRO`
// chip and a top-left `oracle` honesty chip on the same Explorer card
// rendered as visually identical amber rectangles. Sacred honesty palette
// (resolver-attested = amber) stays unchanged; PRO moved out of the amber hue
// entirely, to the commercial rose in lib/tierPalette.js.
const FORCED_DOT_VARIANTS = new Set(['pro', 'max', 'builder']);

function Badge({ className, variant, dot = false, children, ...props }) {
  const showDot = dot || FORCED_DOT_VARIANTS.has(variant);
  return (
    <div className={cn(badgeVariants({ variant }), className)} {...props}>
      {children}
    </div>
  );
}

export { Badge };
export default Badge;
