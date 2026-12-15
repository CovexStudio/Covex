// badgeVariants: the cva class map for ui/Badge, extracted so Badge.jsx only
// exports components (react-refresh/only-export-components). Same variants,
// same classes - see Badge.jsx for the canonical enforcement-reality palette
// rationale (honesty palette is load-bearing brand).
import { cva } from 'class-variance-authority';

export const badgeVariants = cva(
  'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold transition-colors',
  {
    variants: {
      variant: {
        // Legacy-compatible variants.
        default: 'border-transparent bg-[#49EACB] text-black hover:bg-[#3cd8b6]',
        secondary: 'border-transparent bg-white/10 text-white hover:bg-white/20',
        destructive: 'border-transparent bg-red-500/80 text-white hover:bg-red-500',
        outline: 'text-white border-white/30',
        // COMMERCIAL tier chips. Their hues moved to lib/tierPalette.js's new
        // commercial set because the old ones WERE honesty hues: MAX purple reads
        // as a violet honesty chip and PRO Kaspa-gold is the same hue as the
        // resolver-attested amber chip. When a commercial colour collides with a
        // trust colour the commercial colour is the one that moves. The leading
        // dot stays: it makes a tier chip read as a tier marker at card-corner size.
        max: 'border-fuchsia-500/40 bg-fuchsia-500/15 text-fuchsia-300 light:border-fuchsia-600/60 light:bg-fuchsia-50 light:text-fuchsia-700',
        pro: 'border-rose-500/40 bg-rose-500/15 text-rose-300 light:border-rose-600/60 light:bg-rose-50 light:text-rose-700',
        builder: 'border-blue-500/40 bg-blue-500/15 text-blue-300 light:border-blue-600/60 light:bg-blue-50 light:text-blue-700',
        // Honest enforcement-reality chips. THREE WORDS, THREE HUES, defined in
        // lib/enforcement-palette.js; these literals exist only because Tailwind's
        // JIT needs to see the class strings in source, and the drift-guard test
        // (lib/__tests__/enforcement-palette.test.js) asserts each one carries the
        // hue the vocabulary module assigns.
        //   on-chain = emerald, resolver-attested = amber, metadata = slate
        // The alias keys below exist for back-compat with call sites that still pass
        // a classifier kind or a raw server reality. Every alias is byte-identical to
        // the word it collapses into, so an alias can never paint a fourth hue:
        //   hybrid, oracle -> resolver-attested   |   decorative -> metadata
        'on-chain': 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300 light:border-emerald-600/60 light:bg-emerald-50 light:text-emerald-700',
        'resolver-attested': 'border-amber-500/40 bg-amber-500/15 text-amber-300 light:border-amber-600/60 light:bg-amber-50 light:text-amber-700',
        oracle:    'border-amber-500/40 bg-amber-500/15 text-amber-300 light:border-amber-600/60 light:bg-amber-50 light:text-amber-700',
        hybrid:    'border-amber-500/40 bg-amber-500/15 text-amber-300 light:border-amber-600/60 light:bg-amber-50 light:text-amber-700',
        metadata:  'border-slate-400/30 bg-slate-400/10 text-slate-300 light:border-slate-300 light:bg-slate-100 light:text-slate-700',
        decorative:'border-slate-400/30 bg-slate-400/10 text-slate-300 light:border-slate-300 light:bg-slate-100 light:text-slate-700',
        gold:      'border-[#E8AF34]/40 bg-[#E8AF34]/15 text-[#E8AF34] light:border-amber-600/60 light:bg-amber-50 light:text-amber-700',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  }
);
